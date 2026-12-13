#!/usr/bin/env node
/**
 * Issue #166: fail-closed audit of the EXPERIMENTAL Linux Debian package.
 *
 * Public-safe by design: works in both the curated public / GPL Corresponding
 * Source checkout (using `scripts/m7/check-public-assets.mjs` and built-in
 * payload/secret/embedded-asset rules) AND the private development repository
 * (automatically adding private research fingerprints, Quixel source-archive
 * hashes, staged-tile checks and `check-asset-boundary.mjs`, or failing closed
 * when `--require-private-checks` is passed and private tooling is absent).
 *
 * Inspects what was actually built:
 * - Outer `ar` members, control archive (metadata only, no maintainer scripts),
 *   Debian tester/release version format and `dpkg --compare-versions` ordering,
 *   filename/control version agreement, and Maintainer e-mail readiness;
 * - Every data-archive entry (exact allowlist, root ownership, no
 *   setuid/setgid/world-writable/link/device entries), `md5sums`, desktop entry,
 *   approved icons, and generated GPL-3.0-only notices + DEP-5 copyright;
 * - Executable: ELF64 x86-64 PIE, GLIBC <= 2.35, no RPATH/RUNPATH, non-executable
 *   stack, RELRO/BIND_NOW, `dpkg-shlibdeps` coverage, Beta identity only, exact
 *   match with Cargo Release build apart from Tauri's 3-byte bundle stamp, exact
 *   match of embedded frontend against audited `dist/` (30 maps, 29 tiles, 1
 *   EDAstro catalogue), and zero `/home/`, `/root/`, build-path or private/secret leaks.
 *
 * It never certifies legal clearance.
 *
 * Usage (Linux only; needs dpkg-deb, dpkg, tar, readelf, dpkg-shlibdeps):
 *   node scripts/linux/audit-deb.mjs --deb <file.deb> --target-dir <cargo-target>
 *        --notices-dir <dir> --expect-version <version> [--dist-dir <dist>]
 *        [--work <dir>] [--report <file.json>] [--forbid-text <text>]
 *        [--require-private-checks] [--require-distributable]
 *        [--allow-lifecycle-version]
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { auditPublicAssets } from '../m7/check-public-assets.mjs';
import { serializeBetaIndexHtml } from '../m7/audit-beta-installer.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function reject(message) { throw new Error('Debian package audit: ' + message); }

export const LINUX_IDENTITY = Object.freeze({
  identifier: 'dev.orbitographer.beta',
  productName: 'Orbitographer Beta',
  binary: 'orbitographer-beta',
  package: 'orbitographer-beta'
});
const DEV_IDENTIFIER = 'dev.orbitographer.app';
const ALPHA_IDENTIFIER = 'dev.orbitographer.alpha';

/** Ubuntu 22.04 baseline: no symbol may require a newer GNU C Library. */
export const MAX_GLIBC = Object.freeze([2, 35]);
/** Runtime libraries the package must declare (WebKitGTK 4.1 + GTK 3). */
export const REQUIRED_DEPENDS = Object.freeze(['libwebkit2gtk-4.1-0', 'libgtk-3-0']);
/** Only package metadata: no preinst/postinst/prerm/postrm/config/triggers. */
export const ALLOWED_CONTROL_MEMBERS = Object.freeze(['control', 'md5sums']);
/** Unversioned duplicates Tauri always appends to Depends. */
export const TAURI_DEFAULT_DEPENDS = Object.freeze(['libwebkit2gtk-4.1-0', 'libgtk-3-0']);
/** Text that must never appear in any payload byte (local paths leak user names). */
export const FORBIDDEN_TEXT = Object.freeze(['/home/', '/root/']);
const DESKTOP_KEYS = new Set(['Type', 'Name', 'Comment', 'Exec', 'Icon', 'Terminal', 'Categories', 'StartupWMClass']);
/** Installed hicolor size -> approved source icon. The 128 px icon is icon.png, the
 * lossless RGBA copy of 128x128.png that Tauri also uses as the window icon. */
export const ICONS = Object.freeze({ '16x16': '16x16.png', '32x32': '32x32.png', '128x128': 'icon.png' });
export const ICON_SIZES = Object.freeze(Object.keys(ICONS));

/** Approved Debian package version patterns (independent of application SemVer). */
export const DEBIAN_RELEASE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
export const DEBIAN_TESTER_VERSION = /^(\d+)\.(\d+)\.(\d+)~test([1-9]\d*)$/;

const BLOCKED_NAMES = [
  /^Journal(Alpha|Beta)?\..*\.log$/i, /^(Status|NavRoute|Cargo|Market|Shipyard|Outfitting|Backpack|ModulesInfo)\.json$/i,
  /^\.env(\..*)?$/i, /^id_(rsa|dsa|ecdsa|ed25519)$/i, /^(credentials|secrets?)\.(json|ya?ml|toml|txt)$/i,
  /^orbitographer\.sqlite3?$/i, /^personal-fixtures$/i
];
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0');
const ARCHIVE_MAGICS = [
  ['ZIP', Buffer.from([0x50, 0x4b, 0x03, 0x04])], ['RAR', Buffer.from('Rar!\x1a\x07')],
  ['7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])], ['GZIP', Buffer.from([0x1f, 0x8b, 0x08])]
];
const SECRET_PATTERNS = [
  ['PEM private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Anthropic/OpenAI style key', /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/],
  ['Generic bearer/authorization header value', /Authorization:\s*(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{20,}/i]
];
const JOURNAL_LINE = /"timestamp"\s*:\s*"\d{4}-\d{2}-\d{2}T[^"]*"\s*,\s*"event"\s*:\s*"[A-Za-z]+"/;
const NEBULA_CSV_HEADER = 'Name,System,X,Y,Z,Type,RegionID';
const PRIVATE_TREE_PATTERNS = [
  /docs\/reference\//,
  /assets\/private-[A-Za-z0-9_-]+\//,
  /Reusable terrestrial visual-QA reference set/
];
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.json', '.html', '.css', '.txt', '.md', '.xml', '.svg']);

/**
 * Validates an approved Debian package version:
 * - Plain release: `X.Y.Z` (e.g. `0.8.0`)
 * - Experimental tester iteration: `X.Y.Z~testN` with N >= 1 (e.g. `0.8.0~test1`)
 * Rejects SemVer hyphens (`0.8.0-beta.1` sorts AFTER `0.8.0` in dpkg), `~test0`, etc.
 */
export function validateDebianVersion(version) {
  if (typeof version !== 'string' || !version) reject('Debian version must be non-empty');
  let m = DEBIAN_RELEASE_VERSION.exec(version);
  if (m) return { kind: 'release', base: version, major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), testNumber: null };
  m = DEBIAN_TESTER_VERSION.exec(version);
  if (m) {
    return {
      kind: 'tester',
      base: `${m[1]}.${m[2]}.${m[3]}`,
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: Number(m[3]),
      testNumber: Number(m[4])
    };
  }
  reject('unsupported Debian package version ' + JSON.stringify(version) + ' (expected X.Y.Z or X.Y.Z~testN where N >= 1)');
}

/**
 * Pure Debian dpkg-equivalent ordering for approved versions (`X.Y.Z` and `X.Y.Z~testN`).
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 * `~testN` always sorts strictly BEFORE its plain `X.Y.Z` release (`0.8.0~test1 < 0.8.0~test2 < 0.8.0`).
 */
export function compareDebianVersions(a, b) {
  const pa = validateDebianVersion(a);
  const pb = validateDebianVersion(b);
  for (const field of ['major', 'minor', 'patch']) {
    if (pa[field] !== pb[field]) return pa[field] < pb[field] ? -1 : 1;
  }
  if (pa.testNumber === pb.testNumber) return 0;
  if (pa.testNumber === null) return 1; // plain X.Y.Z sorts after X.Y.Z~testN
  if (pb.testNumber === null) return -1;
  return pa.testNumber < pb.testNumber ? -1 : 1;
}

/** True when `Maintainer` carries a real `Name <user@domain>` e-mail address (not a placeholder). */
export function maintainerHasEmail(value = '') {
  const m = /^[^<>]+\s+<([^<>\s@]+)@([^<>\s@]+\.[^<>\s@]+)>$/.exec(String(value).trim());
  if (!m) return false;
  const domain = m[2].toLowerCase();
  if (domain === 'localhost' || /(?:^|\.)(?:example\.(?:com|org|net)|invalid|local|test)$/.test(domain)) return false;
  return true;
}

/** Exactly the regular files the package may install. */
export function expectedFiles(id = LINUX_IDENTITY) {
  return [
    'usr/bin/' + id.binary,
    'usr/share/applications/' + id.productName + '.desktop',
    ...ICON_SIZES.map(size => 'usr/share/icons/hicolor/' + size + '/apps/' + id.binary + '.png'),
    'usr/share/doc/' + id.package + '/copyright',
    'usr/share/doc/' + id.package + '/THIRD-PARTY-NOTICES.txt'
  ].sort();
}

/** Every directory the package may create: exactly the parents of the expected files. */
export function expectedDirectories(id = LINUX_IDENTITY) {
  const dirs = new Set();
  for (const file of expectedFiles(id)) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  return [...dirs].sort();
}

/** Parses a Debian control paragraph (continuation lines folded with "\n"). */
export function parseControl(text) {
  const fields = {};
  let last = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (/^[ \t]/.test(line)) {
      if (!last) reject('control continuation line without a field');
      fields[last] += '\n' + line.trim();
      continue;
    }
    const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
    if (!m) reject('malformed control line: ' + line);
    if (Object.keys(fields).some(key => key.toLowerCase() === m[1].toLowerCase())) reject('duplicate control field: ' + m[1]);
    fields[m[1]] = m[2];
    last = m[1];
  }
  return fields;
}

/** Package names of a Depends field, ignoring version constraints and alternatives' order. */
export function dependsNames(value = '') {
  return value.split(',').map(s => s.trim()).filter(Boolean)
    .map(group => group.split('|').map(alt => alt.trim().split(/[\s(]/)[0]));
}

export function checkControl(fields, expectVersion, id = LINUX_IDENTITY, { allowLifecycleVersion = false, requireMaintainerEmail = false } = {}) {
  const want = { Package: id.package, Version: expectVersion, Architecture: 'amd64' };
  for (const [key, value] of Object.entries(want)) {
    if (fields[key] !== value) reject('control ' + key + ' is ' + JSON.stringify(fields[key]) + ', expected ' + JSON.stringify(value));
  }
  if (!allowLifecycleVersion) validateDebianVersion(expectVersion);
  for (const key of ['Maintainer', 'Description', 'Installed-Size']) {
    if (!fields[key]) reject('control field missing: ' + key);
  }
  if (requireMaintainerEmail && !maintainerHasEmail(fields.Maintainer)) {
    reject('Maintainer lacks a valid non-placeholder e-mail address required for distribution: ' + JSON.stringify(fields.Maintainer));
  }
  const allowed = new Set(['package', 'version', 'architecture', 'installed-size', 'maintainer', 'section', 'priority', 'depends', 'description']);
  for (const key of Object.keys(fields)) {
    if (!allowed.has(key.toLowerCase())) reject('unexpected control field: ' + key);
  }
  const groups = dependsNames(fields.Depends);
  for (const name of REQUIRED_DEPENDS) {
    if (!groups.some(alts => alts.includes(name))) reject('Depends lacks ' + name);
  }
  return groups.map(alts => alts.join(' | '));
}

/** Validates the desktop entry: launches the packaged binary directly as the user. */
export function checkDesktopEntry(text, id = LINUX_IDENTITY) {
  const lines = text.split('\n').map(line => line.trimEnd()).filter(line => line && !line.startsWith('#'));
  if (lines[0] !== '[Desktop Entry]') reject('desktop entry must start with [Desktop Entry]');
  if (lines.filter(line => line.startsWith('[')).length !== 1) reject('desktop entry must contain only the [Desktop Entry] group');
  const entry = {};
  for (const line of lines.slice(1)) {
    const at = line.indexOf('=');
    if (at <= 0) reject('malformed desktop entry line: ' + line);
    const key = line.slice(0, at);
    if (key in entry) reject('duplicate desktop entry key: ' + key);
    entry[key] = line.slice(at + 1);
  }
  const want = { Type: 'Application', Name: id.productName, Exec: id.binary, Icon: id.binary, Terminal: 'false' };
  for (const [key, value] of Object.entries(want)) {
    if (entry[key] !== value) reject('desktop entry ' + key + '=' + JSON.stringify(entry[key]) + ', expected ' + JSON.stringify(value));
  }
  for (const key of Object.keys(entry)) {
    if (!DESKTOP_KEYS.has(key)) reject('unexpected desktop entry key: ' + key);
  }
  if (!/(^|;)Utility;/.test(entry.Categories ?? '')) reject('desktop entry Categories must include Utility');
  return entry;
}

/** Normalizes one dependency expression ("name (>= 1.2)") for comparison. */
const normDep = dep => dep.trim().replace(/\s+/g, ' ').replace(/\(\s*/g, '(').replace(/\s*\)/g, ')');

/** Shared-library requirements (from dpkg-shlibdeps) that the declared Depends does not state verbatim. */
export function undeclaredDepends(declared = '', shlibs = '') {
  const have = new Set(declared.split(',').map(normDep).filter(Boolean));
  return shlibs.split(',').map(normDep).filter(Boolean).filter(dep => !have.has(dep));
}

/** Declared dependencies that neither dpkg-shlibdeps nor Tauri's defaults account for. */
export function unexpectedDepends(declared = '', shlibs = '') {
  const known = new Set([...shlibs.split(',').map(normDep).filter(Boolean), ...TAURI_DEFAULT_DEPENDS]);
  return declared.split(',').map(normDep).filter(Boolean).filter(dep => !known.has(dep));
}

/** Rejects local-path text in a payload file (including binaries). */
export function checkForbiddenText(name, bytes, extra = []) {
  for (const text of [...FORBIDDEN_TEXT, ...extra.filter(t => t && t.length >= 4)]) {
    if (bytes.includes(Buffer.from(text))) reject('local path text "' + text + '" in ' + name);
  }
}

function shlibsDepends(exePath, work) {
  const dir = path.join(work, 'shlibdeps');
  mkdirSync(path.join(dir, 'debian'), { recursive: true });
  writeFileSync(path.join(dir, 'debian', 'control'),
    ['Source: orbitographer', '', 'Package: orbitographer-beta', 'Architecture: amd64', ''].join('\n'));
  const out = spawnSync('dpkg-shlibdeps', ['-O', exePath], { cwd: dir, encoding: 'utf8' });
  if (out.error || out.status !== 0) reject('dpkg-shlibdeps failed (install dpkg-dev): ' + (out.error?.message ?? out.stderr));
  const m = /^shlibs:Depends=(.*)$/m.exec(out.stdout);
  if (!m) reject('dpkg-shlibdeps produced no shlibs:Depends');
  return m[1];
}

/** Highest GLIBC_x.y symbol version required, from `readelf --version-info` output. */
export function maxGlibc(versionInfo) {
  let max = null;
  for (const m of versionInfo.matchAll(/Name: GLIBC_(\d+)\.(\d+)(?:\.(\d+))?\b/g)) {
    const v = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
    if (!max || v[0] > max[0] || (v[0] === max[0] && (v[1] > max[1] || (v[1] === max[1] && v[2] > max[2])))) max = v;
  }
  return max;
}

function run(cmd, args, { encoding = 'utf8', input } = {}) {
  const result = spawnSync(cmd, args, { encoding, input, maxBuffer: 1 << 30 });
  if (result.error) reject(cmd + ' unavailable: ' + result.error.message);
  if (result.status !== 0) reject(cmd + ' ' + args.join(' ') + ' failed: ' + (result.stderr || '').toString().slice(0, 400));
  return result.stdout;
}

/** `tar -tv` listing: [mode, owner/group, size, date, time, name(, -> target)]. */
export function parseTarListing(text) {
  return text.split('\n').filter(Boolean).map(line => {
    const m = /^([-dlcbps])([rwxsStT-]{9})\s+(\S+)\/(\S+)\s+(\d+)\s+\S+\s+\S+\s+(.+)$/.exec(line);
    if (!m) reject('unparseable archive listing line: ' + line);
    return { type: m[1], perms: m[2], owner: m[3], group: m[4], size: Number(m[5]), name: m[6].replace(/^\.\//, '').replace(/\/$/, '') };
  });
}

export function checkDataEntries(entries, id = LINUX_IDENTITY) {
  const files = [];
  for (const e of entries) {
    const label = e.name || '.';
    if (e.owner !== '0' || e.group !== '0') reject('entry not owned by uid/gid 0: ' + label + ' (' + e.owner + '/' + e.group + ')');
    if (/[sStT]/.test(e.perms)) reject('setuid/setgid/sticky bit on ' + label);
    if (e.perms[7] === 'w') reject('world-writable entry: ' + label);
    if (e.perms[4] === 'w') reject('group-writable entry: ' + label);
    if (e.type === 'd') {
      if (e.perms !== 'rwxr-xr-x') reject('directory ' + label + ' has mode ' + e.perms + ', expected rwxr-xr-x');
      if (e.name && !expectedDirectories(id).includes(e.name)) reject('unexpected directory in data archive: ' + label);
      continue;
    }
    if (e.type !== '-') reject('non-regular entry (' + e.type + ') in data archive: ' + label);
    files.push(e);
  }
  const names = files.map(f => f.name).sort();
  const want = expectedFiles(id);
  const extra = names.filter(n => !want.includes(n));
  const missing = want.filter(n => !names.includes(n));
  if (extra.length) reject('unexpected payload file(s): ' + extra.join(', '));
  if (missing.length) reject('missing payload file(s): ' + missing.join(', '));
  for (const f of files) {
    const executable = f.name === 'usr/bin/' + id.binary;
    const wantMode = executable ? 'rwxr-xr-x' : 'rw-r--r--';
    if (f.perms !== wantMode) reject(f.name + ' has mode ' + f.perms + ', expected ' + wantMode);
  }
  return names;
}

export function checkNotices(text) {
  const required = [
    'ORBITOGRAPHER - THIRD-PARTY NOTICES (public Beta, experimental Linux x86-64)',
    'Original Orbitographer application code is under GNU GPLv3 only',
    'PART 3 - NATIVE (Rust/Cargo) CRATES LINKED INTO THE EXECUTABLE',
    'PART 4 - LINUX SYSTEM LIBRARIES USED BUT NOT INCLUDED',
    'PART 5 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE',
    'Version 3, 29 June 2007',
    'EDAstro, CMDR Orvidius and CMDR Marx',
    'The Rust standard library',
    'webkit2gtk '
  ];
  for (const s of required) if (!text.includes(s)) reject('notices lack: ' + s);
  for (const s of ['private Alpha', 'remain proprietary', 'NSIS INSTALLER TEMPLATE', 'webview2-com ']) {
    if (text.includes(s)) reject('notices contain non-Linux or private wording: ' + s);
  }
}

function listFiles(root) {
  const out = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (lstatSync(full).isSymbolicLink()) reject('symbolic link after extraction: ' + full);
      if (entry.isDirectory()) walk(full);
      else out.push({ absolute: full, relative: path.relative(root, full).split(path.sep).join('/') });
    }
  })(root);
  return out;
}

/** Public-safe byte rules applied to every payload and decoded embedded file. */
function auditPublicBytes(name, bytes, { scanText = true } = {}) {
  const lower = path.basename(name).toLowerCase();
  if (BLOCKED_NAMES.some(rule => rule.test(path.basename(name)))) reject('private/journal/database/secret file name in payload: ' + name);
  if (bytes.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) reject('SQLite database in payload: ' + name);
  for (const [label, magic] of ARCHIVE_MAGICS) {
    if (bytes.subarray(0, magic.length).equals(magic)) reject(label + ' archive in payload: ' + name);
  }
  if (!scanText) return;
  const ext = path.extname(lower);
  if (!TEXT_EXTENSIONS.has(ext)) return;
  const text = bytes.toString('utf8');
  for (const [label, pattern] of SECRET_PATTERNS) {
    if (pattern.test(text)) reject(label + ' pattern in payload file: ' + name);
  }
  if (JOURNAL_LINE.test(text)) reject('Elite Dangerous journal line in payload file: ' + name);
  if (text.includes(NEBULA_CSV_HEADER)) reject('raw EDAstro CSV text in payload file: ' + name);
  for (const pattern of PRIVATE_TREE_PATTERNS) {
    if (pattern.test(text)) reject('private research-tree marker in payload file: ' + name);
  }
}

function compareToCargoBuild(cargoExe, packagedExe) {
  if (cargoExe.equals(packagedExe)) return { identical: true, differingBytes: 0 };
  if (cargoExe.length !== packagedExe.length) reject('packaged executable has a different size from the Release build');
  const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_');
  const at = cargoExe.indexOf(marker);
  if (at < 0 || cargoExe.indexOf(marker, at + 1) >= 0) reject('Release executable lacks exactly one Tauri bundle-type marker');
  const stampStart = at + marker.length;
  const differing = [];
  for (let i = 0; i < cargoExe.length; i++) {
    if (cargoExe[i] !== packagedExe[i]) differing.push(i);
  }
  const inStamp = differing.every(i => i >= stampStart && i < stampStart + 3);
  if (!inStamp) reject('packaged executable differs from the Release build outside the Tauri bundle-type stamp (' + differing.length + ' bytes differ)');
  return {
    identical: false, differingBytes: differing.length,
    bundleTypeStamp: { release: cargoExe.subarray(stampStart, stampStart + 3).toString('latin1'), packaged: packagedExe.subarray(stampStart, stampStart + 3).toString('latin1') }
  };
}

function embeddedBlobDirs(targetDir) {
  const buildRoot = path.join(targetDir, 'release', 'build');
  if (!existsSync(buildRoot)) return [];
  return readdirSync(buildRoot)
    .filter(name => name.startsWith('orbitographer-'))
    .map(name => path.join(buildRoot, name, 'out', 'tauri-codegen-assets'))
    .filter(existsSync);
}

function decodeCandidates(bytes) {
  const out = [{ kind: 'raw', bytes }];
  for (const [kind, fn] of [['brotli', brotliDecompressSync], ['gzip', gunzipSync]]) {
    try { out.push({ kind, bytes: fn(bytes) }); } catch { /* not this encoding */ }
  }
  return out;
}

function serializedIndexHtml(bytes) {
  let html;
  try {
    html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { return null; }
  const lf = html.replaceAll('\r\n', '\n');
  const shell = /^<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" \/>\n    <meta name="viewport" content="width=device-width, initial-scale=1\.0" \/>\n    <meta name="theme-color" content="#101113" \/>\n    <title>Orbitographer — The Living Atlas of Distant Worlds<\/title>\n    <script type="module" crossorigin src="\/assets\/index-[A-Za-z0-9_-]+\.js"><\/script>\n    <link rel="stylesheet" crossorigin href="\/assets\/index-[A-Za-z0-9_-]+\.css">\n  <\/head>\n  <body>\n    <div id="root"><\/div>\n  <\/body>\n<\/html>\n(?![\s\S])/;
  if (!shell.test(lf)) return null;
  return Buffer.from(serializeBetaIndexHtml(html), 'utf8');
}

function auditEmbeddedAssets(distDir, targetDir, exePath, work) {
  if (!existsSync(distDir)) reject('dist/ missing (' + distDir + '); cannot relate the executable to its audited frontend');
  const distFiles = listFiles(distDir).map(file => ({ ...file, digest: sha256(readFileSync(file.absolute)) }));
  const index = distFiles.find(file => file.relative === 'index.html');
  const serializedIndex = index ? serializedIndexHtml(readFileSync(index.absolute)) : null;
  const exe = readFileSync(exePath);
  const decodedParent = path.join(work, '_embedded');
  const decodedRoot = path.join(decodedParent, 'dist');
  const problems = [];
  for (const dir of embeddedBlobDirs(targetDir)) {
    const pending = new Map();
    for (const file of distFiles) pending.set(file.digest, [...(pending.get(file.digest) ?? []), file]);
    const decodedFiles = [];
    const encoded = { raw: 0, brotli: 0, gzip: 0 };
    let failure = null;
    let reserializedIndex = false;
    for (const name of readdirSync(dir)) {
      const blobBytes = readFileSync(path.join(dir, name));
      const candidates = decodeCandidates(blobBytes);
      let hit = candidates.find(candidate => pending.get(sha256(candidate.bytes))?.length);
      let file;
      if (hit) {
        file = pending.get(sha256(hit.bytes)).shift();
      } else if (name.endsWith('.html') && index && serializedIndex) {
        const entries = pending.get(index.digest);
        const at = entries?.indexOf(index) ?? -1;
        if (at >= 0) {
          hit = candidates.find(candidate => candidate.bytes.equals(serializedIndex));
          if (hit) {
            file = entries.splice(at, 1)[0];
            reserializedIndex = true;
          }
        }
      }
      if (!hit || !file) { failure = 'embedded blob ' + name + ' matches no remaining dist/ file (stale or unaudited asset)'; break; }
      if (exe.indexOf(blobBytes) < 0) { failure = 'embedded blob ' + name + ' is not present in the executable'; break; }
      encoded[hit.kind]++;
      decodedFiles.push({ relative: file.relative, bytes: hit.bytes });
    }
    const leftover = [...pending.values()].flat();
    if (!failure && leftover.length) failure = leftover.length + ' dist/ file(s) have no embedded blob, e.g. ' + leftover[0].relative;
    if (failure) { problems.push(path.basename(path.dirname(path.dirname(dir))) + ': ' + failure); continue; }
    rmSync(decodedRoot, { recursive: true, force: true });
    for (const file of decodedFiles) {
      const target = path.join(decodedRoot, file.relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file.bytes);
    }
    return { decodedParent, decodedRoot, files: decodedFiles.length, encoded, dir, reserializedIndex };
  }
  return reject('the executable was not shown to embed exactly the audited dist/ frontend. ' + (problems.join(' | ') || 'No Tauri embedded-asset directory found under target/release/build.'));
}

/**
 * Loads private-repository audit helpers when present (or fails closed when
 * `--require-private-checks` is requested). Public/Corresponding Source checkouts
 * run without private fingerprint databases while keeping full public asset,
 * secret, embedded-asset and ELF verification.
 */
async function loadPrivateChecks(requirePrivate) {
  const fpPath = path.join(repoRoot, 'scripts', 'm6', 'private-asset-fingerprints.mjs');
  const abPath = path.join(repoRoot, 'scripts', 'check-asset-boundary.mjs');
  const ipPath = path.join(repoRoot, 'scripts', 'check-installer-payload.mjs');
  const available = existsSync(fpPath) && existsSync(abPath) && existsSync(ipPath);
  if (!available) {
    if (requirePrivate) reject('private audit tooling missing while --require-private-checks was set');
    return null;
  }
  const [fp, ab, ip] = await Promise.all([
    import(pathToFileURL(fpPath).href),
    import(pathToFileURL(abPath).href),
    import(pathToFileURL(ipPath).href)
  ]);
  return {
    auditAssetBoundary: ab.auditAssetBoundary,
    auditBytes: ip.auditBytes,
    ctx: {
      forbiddenHashes: fp.loadPrivateFingerprints(repoRoot),
      quixel: ab.sourceArchiveHashes(repoRoot),
      staged: ab.stagedLibraryTiles(repoRoot)
    }
  };
}

export async function auditDeb({
  deb, targetDir, noticesDir, expectVersion, work, distDir = path.join(repoRoot, 'dist'),
  forbidText = [], id = LINUX_IDENTITY,
  requirePrivateChecks = false, requireDistributable = false, allowLifecycleVersion = false
}) {
  if (process.platform !== 'linux') reject('run on Linux (dpkg-deb, tar and readelf are required)');
  if (!existsSync(deb)) reject('package not found: ' + deb);
  const wantFile = `${id.package}_${expectVersion}_amd64.deb`;
  if (path.basename(deb) !== wantFile) {
    reject('package filename ' + JSON.stringify(path.basename(deb)) + ' does not match expected ' + JSON.stringify(wantFile));
  }
  const versionInfo = allowLifecycleVersion ? { kind: 'lifecycle', base: expectVersion } : validateDebianVersion(expectVersion);
  if (versionInfo.kind === 'tester') {
    run('dpkg', ['--compare-versions', expectVersion, 'lt', versionInfo.base]);
  }
  const debBytes = readFileSync(deb);
  const priv = await loadPrivateChecks(requirePrivateChecks);
  const report = {
    auditMode: priv ? 'private' : 'public-source',
    versionKind: versionInfo.kind,
    package: { file: path.basename(deb), bytes: debBytes.length, sha256: sha256(debBytes) }
  };
  if (priv) report.privateHashesChecked = priv.ctx.forbiddenHashes.size;

  // Outer ar archive: exactly the three standard members.
  const members = run('ar', ['t', deb]).split(/\r?\n/).filter(Boolean);
  if (members.length !== 3 || members[0] !== 'debian-binary' || !/^control\.tar(\.(gz|xz|zst))?$/.test(members[1]) ||
      !/^data\.tar(\.(gz|xz|zst|bz2))?$/.test(members[2])) reject('unexpected ar members: ' + members.join(', '));
  report.arMembers = members;

  // Control archive: metadata only.
  const ctrlEntries = parseTarListing(run('sh', ['-c', 'dpkg-deb --ctrl-tarfile "$1" | tar --numeric-owner -tvf -', 'sh', deb]));
  for (const e of ctrlEntries) if (e.owner !== '0' || e.group !== '0') reject('control member not owned by uid/gid 0: ' + e.name);
  const ctrlNames = ctrlEntries.filter(e => e.type !== 'd').map(e => e.name).sort();
  const unexpectedCtrl = ctrlNames.filter(n => !ALLOWED_CONTROL_MEMBERS.includes(n));
  if (unexpectedCtrl.length) reject('control archive contains maintainer scripts or extra members: ' + unexpectedCtrl.join(', '));
  if (!ctrlNames.includes('control')) reject('control archive lacks control');
  const fields = parseControl(run('dpkg-deb', ['--field', deb]));
  const dependsGroups = checkControl(fields, expectVersion, id, {
    allowLifecycleVersion,
    requireMaintainerEmail: requireDistributable
  });
  report.control = { ...fields, maintainerHasEmail: maintainerHasEmail(fields.Maintainer), dependsGroups };
  report.controlMembers = ctrlNames;

  // Data archive: exact allowlist, safe ownership and modes.
  const dataEntries = parseTarListing(run('sh', ['-c', 'dpkg-deb --fsys-tarfile "$1" | tar --numeric-owner -tvf -', 'sh', deb]));
  report.files = checkDataEntries(dataEntries, id);

  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const root = path.join(work, 'root');
  run('dpkg-deb', ['-x', deb, root]);
  const extracted = listFiles(root).map(f => f.relative).sort();
  if (JSON.stringify(extracted) !== JSON.stringify(report.files)) reject('extracted files differ from the archive listing');
  const fileReport = {};
  for (const rel of report.files) {
    const bytes = readFileSync(path.join(root, rel));
    const isExe = rel === 'usr/bin/' + id.binary;
    if (priv) priv.auditBytes(rel, bytes, priv.ctx, { scanText: !isExe });
    else auditPublicBytes(rel, bytes, { scanText: !isExe });
    checkForbiddenText(rel, bytes, forbidText);
    fileReport[rel] = { bytes: bytes.length, sha256: sha256(bytes) };
  }
  report.fileHashes = fileReport;

  // md5sums must cover exactly the payload, with matching digests.
  const md5 = run('dpkg-deb', ['--info', deb, 'md5sums']);
  const md5Entries = md5.split('\n').filter(Boolean).map(line => {
    const m = /^([a-f0-9]{32})  (.+)$/.exec(line);
    if (!m) reject('malformed md5sums line: ' + line);
    return [m[2], m[1]];
  });
  const md5Names = md5Entries.map(([name]) => name).sort();
  if (JSON.stringify(md5Names) !== JSON.stringify(report.files)) reject('md5sums does not cover exactly the payload files');
  for (const [name, digest] of md5Entries) {
    if (createHash('md5').update(readFileSync(path.join(root, name))).digest('hex') !== digest) reject('md5sums mismatch for ' + name);
  }

  // Desktop integration.
  report.desktopEntry = checkDesktopEntry(readFileSync(path.join(root, 'usr/share/applications/' + id.productName + '.desktop'), 'utf8'), id);
  for (const [size, source] of Object.entries(ICONS)) {
    const packaged = readFileSync(path.join(root, 'usr/share/icons/hicolor/' + size + '/apps/' + id.binary + '.png'));
    const approved = readFileSync(path.join(repoRoot, 'src-tauri', 'icons', source));
    if (!packaged.equals(approved)) reject('icon ' + size + ' differs from the approved src-tauri/icons/' + source);
  }

  // Notices and copyright are exactly the generated Linux files.
  const docDir = path.join(root, 'usr/share/doc', id.package);
  for (const name of ['THIRD-PARTY-NOTICES.txt', 'copyright']) {
    const generated = path.join(noticesDir, name);
    if (!existsSync(generated)) reject('generated ' + name + ' missing from ' + noticesDir);
    if (!readFileSync(path.join(docDir, name)).equals(readFileSync(generated))) reject('packaged ' + name + ' differs from the generated file');
  }
  checkNotices(readFileSync(path.join(docDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8'));
  const copyright = readFileSync(path.join(docDir, 'copyright'), 'utf8');
  if (!copyright.startsWith('Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/') ||
      !copyright.includes('License: GPL-3.0-only')) reject('copyright is not the DEP-5 GPL-3.0-only file');

  // Executable.
  const exePath = path.join(root, 'usr/bin', id.binary);
  const exe = readFileSync(exePath);
  if (!exe.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || exe[4] !== 2 || exe.readUInt16LE(18) !== 62) {
    reject('executable is not an ELF64 x86-64 binary');
  }
  const header = run('readelf', ['-h', exePath]);
  if (!/Type:\s+DYN/.test(header)) reject('executable is not position-independent (PIE)');
  const dynamic = run('readelf', ['-d', exePath]);
  if (/\((?:RPATH|RUNPATH)\)/.test(dynamic)) reject('executable has an RPATH/RUNPATH');
  const needed = [...dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map(m => m[1]).sort();
  const glibc = maxGlibc(run('readelf', ['--version-info', '-W', exePath]));
  if (!glibc) reject('no GLIBC symbol versions found');
  if (glibc[0] > MAX_GLIBC[0] || (glibc[0] === MAX_GLIBC[0] && glibc[1] > MAX_GLIBC[1])) {
    reject('executable requires GLIBC ' + glibc.join('.') + ', newer than the ' + MAX_GLIBC.join('.') + ' baseline');
  }
  const sections = run('readelf', ['-S', '-W', exePath]);
  const stack = run('readelf', ['-l', '-W', exePath]);
  if (/GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RWE/.test(stack)) reject('executable stack');
  report.executable = {
    bytes: exe.length, sha256: sha256(exe), needed, maxGlibc: glibc.slice(0, 2).join('.'),
    debugInfo: /\.debug_info\b/.test(sections), symbolTable: /\.symtab\b/.test(sections),
    relro: /GNU_RELRO/.test(stack), bindNow: /\(FLAGS\).*BIND_NOW|\(FLAGS_1\).*NOW/.test(dynamic)
  };
  if (!exe.includes(Buffer.from(id.identifier))) reject('executable does not embed the identifier ' + id.identifier);
  for (const other of [DEV_IDENTIFIER, ALPHA_IDENTIFIER]) {
    if (exe.includes(Buffer.from(other))) reject('executable embeds a foreign identifier ' + other);
  }
  // Every shared-library dependency dpkg-shlibdeps derives from the binary must be declared.
  report.executable.shlibsDepends = shlibsDepends(exePath, work);
  const missingDeps = undeclaredDepends(report.control.Depends, report.executable.shlibsDepends);
  if (missingDeps.length) reject('Depends lacks dpkg-shlibdeps requirement(s): ' + missingDeps.join(', '));
  const extraDeps = unexpectedDepends(report.control.Depends, report.executable.shlibsDepends);
  if (extraDeps.length) reject('Depends has unexplained entries: ' + extraDeps.join(', '));

  const built = path.join(targetDir, 'release', id.binary);
  if (!existsSync(built)) reject('Release build output not found: ' + built);
  report.executable.vsCargoBuild = compareToCargoBuild(readFileSync(built), exe);

  const embedded = auditEmbeddedAssets(distDir, targetDir, exePath, work);
  let approvedM3Maps, approvedLibraryTiles, nebulaCatalogues;
  if (priv) {
    const boundary = priv.auditAssetBoundary(repoRoot, 'dist', { root: embedded.decodedRoot });
    approvedM3Maps = boundary.verifiedM3;
    approvedLibraryTiles = boundary.verifiedLibrary;
    nebulaCatalogues = boundary.nebulaCatalogues;
  } else {
    const pub = auditPublicAssets(embedded.decodedParent, 'dist');
    approvedM3Maps = pub.derivedMaps;
    approvedLibraryTiles = pub.detailTiles;
    nebulaCatalogues = pub.nebulaRows === 5875 ? 1 : 0;
  }
  for (const file of listFiles(embedded.decodedRoot)) {
    const bytes = readFileSync(file.absolute);
    if (priv) priv.auditBytes(file.relative, bytes, priv.ctx);
    else auditPublicBytes(file.relative, bytes);
    checkForbiddenText('embedded ' + file.relative, bytes, forbidText);
  }
  report.embedded = {
    files: embedded.files, encoding: embedded.encoded, reserializedIndex: embedded.reserializedIndex,
    approvedM3Maps, approvedLibraryTiles, nebulaCatalogues,
    externalDistDir: path.resolve(distDir) !== path.resolve(repoRoot, 'dist')
  };
  if (approvedM3Maps !== 30) reject('executable embeds ' + approvedM3Maps + ' approved 2K planetary maps (expected 30)');
  if (approvedLibraryTiles !== 29) reject('executable embeds ' + approvedLibraryTiles + ' terrestrial detail tiles (expected 29)');
  if (nebulaCatalogues !== 1) reject('executable embeds ' + nebulaCatalogues + ' EDAstro runtime catalogues (expected 1)');
  rmSync(embedded.decodedRoot, { recursive: true, force: true });
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = { forbidText: [], requirePrivateChecks: false, requireDistributable: false, allowLifecycleVersion: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--require-private-checks') { opt.requirePrivateChecks = true; continue; }
    if (flag === '--require-distributable') { opt.requireDistributable = true; continue; }
    if (flag === '--allow-lifecycle-version') { opt.allowLifecycleVersion = true; continue; }
    if (flag === '--forbid-text' && args[i + 1]) { opt.forbidText.push(args[++i]); continue; }
    const key = { '--deb': 'deb', '--dist-dir': 'distDir', '--target-dir': 'targetDir', '--notices-dir': 'noticesDir', '--expect-version': 'expectVersion', '--work': 'work', '--report': 'report' }[flag];
    if (!key || !args[i + 1]) {
      throw new Error('Usage: audit-deb.mjs --deb <file> --target-dir <dir> --notices-dir <dir> --expect-version <v> [--dist-dir <dir>] [--work <dir>] [--report <file>] [--forbid-text <text>] [--require-private-checks] [--require-distributable] [--allow-lifecycle-version]');
    }
    const val = args[++i];
    opt[key] = key === 'expectVersion' ? val : path.resolve(val);
  }
  for (const key of ['deb', 'targetDir', 'noticesDir', 'expectVersion']) if (!opt[key]) throw new Error('missing --' + key);
  opt.work ??= path.join(path.dirname(opt.deb), 'audit-work');
  const report = await auditDeb(opt);
  if (opt.report) writeFileSync(opt.report, JSON.stringify(report, null, 2) + '\n');
  rmSync(opt.work, { recursive: true, force: true });
  console.log('Debian package audit PASS [' + report.auditMode + ']: ' + report.package.file + ' (' + report.package.bytes + ' bytes, sha256 ' + report.package.sha256 + ')');
  console.log('  Depends: ' + report.control.Depends);
  console.log('  Executable: GLIBC <= ' + report.executable.maxGlibc + ', NEEDED ' + report.executable.needed.length + ' libraries, embedded assets ' + report.embedded.files);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
