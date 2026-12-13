// Issue #166: experimental Linux Debian package configuration, tester versioning, notices and auditor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_CONTROL_MEMBERS, ICONS, LINUX_IDENTITY, checkControl, checkDataEntries, checkDesktopEntry,
  checkForbiddenText, checkNotices, compareDebianVersions, expectedDirectories, expectedFiles,
  maintainerHasEmail, maxGlibc, parseControl, parseTarListing, undeclaredDepends, unexpectedDepends,
  validateDebianVersion
} from '../scripts/linux/audit-deb.mjs';
import { PUBLIC_WORDING, debianCopyright, linuxNotices } from '../scripts/linux/linux-notices.mjs';
import { validatePersonalRust } from '../scripts/build-standalone.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (...parts: string[]) => readFileSync(path.join(repoRoot, ...parts), 'utf8');
const linux = JSON.parse(read('src-tauri', 'tauri.linux.conf.json'));
const debConfig = JSON.parse(read('src-tauri', 'tauri.linux.deb.conf.json'));
const base = JSON.parse(read('src-tauri', 'tauri.conf.json'));
const alphaPath = path.join(repoRoot, 'src-tauri', 'tauri.alpha.conf.json');
const alpha = existsSync(alphaPath) ? JSON.parse(readFileSync(alphaPath, 'utf8')) : null;
const gplPath = path.join(repoRoot, 'licenses', 'GPL-3.0-only.txt');
const gpl = existsSync(gplPath) ? readFileSync(gplPath, 'utf8') : read('LICENSE');

test('shared Linux config uses the Beta identity without requesting any bundles or generated resources', () => {
  assert.equal(linux.identifier, LINUX_IDENTITY.identifier);
  assert.equal(linux.productName, LINUX_IDENTITY.productName);
  assert.equal(linux.mainBinaryName, LINUX_IDENTITY.binary);
  assert.notEqual(linux.identifier, 'dev.orbitographer.app');
  assert.notEqual(linux.identifier, 'dev.orbitographer.alpha');
  assert.equal(linux.version, undefined);
  assert.equal(linux.app.security, undefined, 'the base CSP must remain in effect');
  assert.deepEqual(Object.keys(linux.bundle), ['icon']);
  // The window list mirrors the base config except for the Beta title (arrays are replaced on merge).
  assert.deepEqual({ ...linux.app.windows[0], title: base.app.windows[0].title }, base.app.windows[0]);
  assert.equal(linux.app.windows[0].title, 'Orbitographer Beta — The Living Atlas of Distant Worlds');
  // Codegen uses the first PNG as the Linux window icon and requires RGBA: icon.png.
  assert.equal(linux.bundle.icon[0], 'icons/icon.png');
  assert.deepEqual([...linux.bundle.icon].sort(), Object.values(ICONS).map(f => 'icons/' + f).sort());
});

test('the explicit Debian overlay adds only bundle metadata and both generated notices', () => {
  assert.deepEqual(Object.keys(debConfig).sort(), ['$schema', 'bundle']);
  assert.equal(debConfig.bundle.active, true);
  assert.deepEqual(debConfig.bundle.targets, ['deb']);
  assert.equal(debConfig.bundle.license, 'GPL-3.0-only');
  assert.equal(debConfig.bundle.publisher, 'Orbitographer <orbitographer@gmail.com>');
  assert.equal(maintainerHasEmail(debConfig.bundle.publisher), true);
  assert.equal(debConfig.bundle.icon, undefined, 'the shared Linux icons must remain in effect');
  assert.equal(debConfig.bundle.resources, undefined, 'notices ship in the Debian documentation directory');
  const deb = debConfig.bundle.linux.deb;
  for (const key of ['preInstallScript', 'postInstallScript', 'preRemoveScript', 'postRemoveScript', 'desktopTemplate']) {
    assert.equal(deb[key], undefined, key + ' must stay unset');
  }
  assert.deepEqual(deb.files, {
    '/usr/share/doc/orbitographer-beta/copyright': '../.local/linux-deb/copyright',
    '/usr/share/doc/orbitographer-beta/THIRD-PARTY-NOTICES.txt': '../.local/linux-deb/THIRD-PARTY-NOTICES.txt'
  });
  assert.ok(deb.depends.includes('libc6 (>= 2.35)'), 'GLIBC 2.35 baseline must be declared');
  assert.ok(deb.depends.some((d: string) => d.startsWith('libwebkit2gtk-4.1-0 (>=')));
});

test('Windows packaging is untouched by the Linux overlay', () => {
  assert.equal(base.bundle.active, false);
  if (alpha) {
    assert.deepEqual(alpha.bundle.targets, ['nsis']);
    assert.equal(alpha.bundle.linux, undefined);
  }
});

test('audit-deb.mjs has no static dependency on private-only packaging tooling', () => {
  const src = read('scripts', 'linux', 'audit-deb.mjs');
  for (const priv of [
    /^\s*import\b.*check-installer-payload\.mjs/m,
    /^\s*import\b.*check-asset-boundary\.mjs/m,
    /^\s*import\b.*private-asset-fingerprints\.mjs/m
  ]) {
    assert.doesNotMatch(src, priv);
  }
});

test('build script never runs as root, installs packages or publishes, and supports --deb-version', () => {
  const script = read('scripts', 'linux', 'build-deb.sh');
  assert.match(script, /refusing to build as root/);
  assert.match(script, /--locked/);
  assert.match(script, /--deb-version/);
  assert.match(script, /--maintainer/);
  assert.match(script, /--lifecycle-simulation/);
  assert.match(script, /dpkg --compare-versions/);
  assert.match(script, /CARGO_TARGET_DIR="\$out\/cargo-target"/);
  assert.match(script, /^deb_config=src-tauri\/tauri\.linux\.deb\.conf\.json$/m);
  assert.match(script, /configs=\(--config "\$deb_config"\)/);
  assert.match(script, /tauri build --bundles deb "\$\{configs\[@\]\}"/);
  for (const forbidden of [/\bsudo\b/, /\bapt(-get)?\s+install\b/, /\bdpkg\s+-i\b/, /\bgh\s+release\b/, /\bgit\s+push\b/, /\bcurl\b/]) {
    assert.doesNotMatch(script, forbidden);
  }
});

test('both standalone npm builds share the native unbundled release and licensing workflow', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['build:linux'], 'bash scripts/linux/build-standalone.sh');
  assert.match(read('scripts', 'linux', 'build-standalone.sh'), /build-standalone\.mjs" linux/);
  assert.equal(pkg.scripts['build:windows'], 'node scripts/build-standalone.mjs windows');
  const script = read('scripts', 'build-standalone.mjs');
  assert.match(script, /'build', '--no-bundle', '--target', target, '--', '--locked'/);
  assert.match(script, /'scripts\/linux\/linux-notices\.mjs', '--standalone'/);
  assert.match(script, /'scripts\/m6\/dependency-licenses\.mjs', 'notices'/);
  assert.match(script, /link-arg=\/Brepro/);
  assert.doesNotMatch(script, /build-deb|--config|dpkg|lifecycle-simulation/);
});

test('both native targets use the same stable Rust range and reject mismatched Cargo', () => {
  const targets = ['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc'];
  for (const target of targets) {
    const rustInfo = (version: string, host = target) => `rustc ${version} (fixture)\nrelease: ${version}\nhost: ${host}\n`;
    const cargoInfo = (version: string, host = target) => `cargo ${version} (fixture)\nrelease: ${version}\nhost: ${host}\n`;
    for (const version of ['1.97.1', '1.98.1', '1.99.1', '1.100.1']) {
      assert.deepEqual(validatePersonalRust(rustInfo(version), cargoInfo(version), target), {
        rustVersion: version, cargoVersion: version
      });
    }
    for (const version of ['1.97.0', '1.100.2', '1.98.1-nightly', '1.100.1-beta.1', '1.98.1-dev']) {
      assert.throws(() => validatePersonalRust(rustInfo(version), cargoInfo('1.98.1'), target), /use stable Rust/);
    }
    assert.throws(() => validatePersonalRust(rustInfo('1.98.1', 'aarch64-unknown-linux-gnu'), cargoInfo('1.98.1'), target), /native rustc/);
    assert.throws(() => validatePersonalRust(rustInfo('1.98.1'), cargoInfo('1.98.1', 'aarch64-unknown-linux-gnu'), target), /native Cargo/);
    for (const version of ['1.99.1', '1.98.1-nightly']) {
      assert.throws(() => validatePersonalRust(rustInfo('1.98.1'), cargoInfo(version), target), /stable Cargo/);
    }
  }
});

test('the lockfile declares the bounded personal-build ranges and the pinned lifecycle script', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual(pkg.engines, {
    node: '>=24.21.0 <=24.24.0 || >=26.7.0 <=26.15.0',
    npm: '>=11.19.0 <=11.21.3'
  });
  assert.deepEqual(lock.packages[''].engines, pkg.engines);
  assert.match(read('.npmrc'), /^engine-strict=true$/m);
  const esbuild = lock.packages['node_modules/esbuild'];
  assert.deepEqual(pkg.allowScripts, { [`esbuild@${esbuild.version}`]: true });
  assert.equal(esbuild.hasInstallScript, true);
});

test('release packaging consumes the exact toolchain pins independently of the personal-build ranges', () => {
  assert.equal(read('.node-version').trim(), '24.21.0');
  assert.equal(JSON.parse(read('package.json')).packageManager, 'npm@11.19.0');
  assert.match(read('rust-toolchain.toml'), /^channel = "1\.98\.1"$/m);
  for (const script of [
    read('scripts', 'linux', 'build-deb.sh'),
    read('scripts', 'm7', 'build-beta-installer.ps1'),
    ...(alpha ? [read('scripts', 'm6', 'build-alpha-installer.ps1')] : [])
  ]) {
    assert.match(script, /\.node-version/);
    assert.match(script, /packageManager/);
    assert.match(script, /rust-toolchain\.toml/);
    assert.doesNotMatch(script, /engines\.(node|npm)/);
  }
});

test('Debian tester version sequence validates and orders strictly before final release', () => {
  const seq = ['0.7.0', '0.8.0~test1', '0.8.0~test2', '0.8.0~test3', '0.8.0'];
  assert.equal(validateDebianVersion('0.8.0~test1').kind, 'tester');
  assert.equal(validateDebianVersion('0.8.0~test1').base, '0.8.0');
  assert.equal(validateDebianVersion('0.8.0~test1').testNumber, 1);
  assert.equal(validateDebianVersion('0.8.0').kind, 'release');

  for (let i = 0; i < seq.length; i++) {
    assert.equal(compareDebianVersions(seq[i], seq[i]), 0);
    for (let j = i + 1; j < seq.length; j++) {
      assert.equal(compareDebianVersions(seq[i], seq[j]), -1, `${seq[i]} < ${seq[j]}`);
      assert.equal(compareDebianVersions(seq[j], seq[i]), 1, `${seq[j]} > ${seq[i]}`);
    }
  }
  for (const bad of ['0.8.0-beta.1', '0.8.0-test1', '0.8.0~test0', '0.8.0~test01', '0.8.0~rc1', '1:0.8.0', '']) {
    assert.throws(() => validateDebianVersion(bad), /Debian/, bad);
  }
  if (process.platform === 'linux') {
    for (let i = 0; i < seq.length - 1; i++) {
      const r = spawnSync('dpkg', ['--compare-versions', seq[i], 'lt', seq[i + 1]], { encoding: 'utf8' });
      assert.equal(r.status, 0, `dpkg --compare-versions ${seq[i]} lt ${seq[i + 1]}`);
    }
    // Negative control confirming why SemVer hyphens are forbidden: dpkg sorts 0.8.0-beta.1 AFTER 0.8.0.
    const badOrder = spawnSync('dpkg', ['--compare-versions', '0.8.0-beta.1', 'gt', '0.8.0'], { encoding: 'utf8' });
    assert.equal(badOrder.status, 0);
  }
});

test('maintainer e-mail check requires a real non-placeholder address for distributable builds', () => {
  assert.equal(maintainerHasEmail('Orbitographer contributors'), false);
  assert.equal(maintainerHasEmail('Orbitographer <linux@example.org>'), false);
  assert.equal(maintainerHasEmail('Orbitographer <dev@orbitographer.invalid>'), false);
  assert.equal(maintainerHasEmail('Orbitographer <linux@localhost>'), false);
  assert.equal(maintainerHasEmail('Orbitographer <orbitographer@gmail.com>'), true);
});

test('Linux notices apply public-Beta GPL wording identically in private and public source checkouts', () => {
  const alphaLike = 'X\n' + PUBLIC_WORDING.map(([before]) => before).join('\nfiller\n') +
    '\nPART 3 - NATIVE\n\n\nTAURI NSIS INSTALLER TEMPLATE (Tauri CLI 2.12.4, MIT)\n\nMIT text\n';
  const outFromAlpha = linuxNotices(alphaLike, gpl);
  assert.ok(outFromAlpha.includes('Original Orbitographer application code is under GNU GPLv3 only'));
  assert.ok(outFromAlpha.includes('PART 4 - LINUX SYSTEM LIBRARIES USED BUT NOT INCLUDED'));
  assert.ok(outFromAlpha.includes('PART 5 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE\n' + gpl));
  assert.ok(!outFromAlpha.includes('NSIS INSTALLER TEMPLATE'));
  assert.ok(!outFromAlpha.includes('private Alpha'));

  // Curated public / Corresponding Source notices input produces byte-identical Linux notices.
  const publicLike = 'X\n' +
    'ORBITOGRAPHER - THIRD-PARTY NOTICES (public Beta)\n==================================================\n' +
    '\nfiller\n' +
    'Original Orbitographer application code is under GNU GPLv3 only;\nsee the complete GPL terms included in PART 4 below. Third-party\nrights and licences (including MPL-2.0) remain unchanged.' +
    '\nfiller\n' +
    'The approved full derived JSON is included as an app resource in\n    the public source repository and installer; the original CSV is private.' +
    '\nfiller\n' +
    '(see THIRD-PARTY.md in the public source repository).' +
    '\nPART 3 - NATIVE\n\n\nTAURI NSIS INSTALLER TEMPLATE (Tauri CLI 2.12.4, MIT)\n\nMIT text\n\n' +
    'PART 4 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE\n' + gpl;
  assert.equal(linuxNotices(publicLike, gpl), outFromAlpha);

  assert.throws(() => linuxNotices(alphaLike.replace('remain proprietary', 'remain closed'), gpl), /exactly one occurrence/);
  assert.throws(() => linuxNotices(alphaLike, 'MIT License'), /not the GNU GPL version 3/);
  const copyright = debianCopyright(gpl);
  assert.ok(copyright.startsWith('Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\n'));
  assert.match(copyright, /^Upstream-Contact: Orbitographer <orbitographer@gmail\.com>$/m);
  assert.match(copyright, /EDGGG-derived Green Gas Giant catalogue/);
  assert.match(copyright, /^Files: \*\nCopyright: Orbitographer contributors\nLicense: GPL-3.0-only$/m);
  const licence = copyright.split('\n');
  const body = licence.slice(licence.lastIndexOf('License: GPL-3.0-only') + 1);
  assert.ok(body.length > 100 && body.every(line => line === '' || line.startsWith(' ')), 'licence text lines are indented');
  assert.match(copyright, /Comment: Covers Orbitographer's own code/);
});

const goodControl = [
  'Package: orbitographer-beta', 'Version: 0.8.0~test1', 'Architecture: amd64', 'Installed-Size: 108412',
  'Maintainer: Orbitographer contributors', 'Section: utils', 'Priority: optional',
  'Depends: libc6 (>= 2.35), libwebkit2gtk-4.1-0 (>= 2.41.90), libgtk-3-0',
  'Description: Unofficial orrery', ' Long description.'
].join('\n') + '\n';

test('control metadata checks identity, architecture, tester version, maintainer email and required dependencies', () => {
  const fields = parseControl(goodControl);
  assert.equal(fields.Description, 'Unofficial orrery\nLong description.');
  assert.deepEqual(checkControl(fields, '0.8.0~test1'), ['libc6', 'libwebkit2gtk-4.1-0', 'libgtk-3-0']);
  assert.throws(() => checkControl(fields, '0.8.0~test1', LINUX_IDENTITY, { requireMaintainerEmail: true }), /e-mail/);
  const withEmail = parseControl(goodControl.replace(
    'Maintainer: Orbitographer contributors',
    'Maintainer: Orbitographer Maintainers <maintainers@orbitographer.dev>'
  ));
  assert.deepEqual(checkControl(withEmail, '0.8.0~test1', LINUX_IDENTITY, { requireMaintainerEmail: true }), ['libc6', 'libwebkit2gtk-4.1-0', 'libgtk-3-0']);
  assert.throws(() => checkControl(fields, '0.8.0'), /Version/);
  assert.throws(() => checkControl(parseControl(goodControl.replace('0.8.0~test1', '0.8.0-beta.1')), '0.8.0-beta.1'), /unsupported Debian/);
  assert.throws(() => checkControl(parseControl(goodControl.replace('amd64', 'arm64')), '0.8.0~test1'), /Architecture/);
  assert.throws(() => checkControl(parseControl(goodControl.replace(', libgtk-3-0', '')), '0.8.0~test1'), /libgtk-3-0/);
  assert.throws(() => checkControl(parseControl(goodControl + 'Pre-Depends: dpkg\n'), '0.8.0~test1'), /Pre-Depends/);
  assert.throws(() => checkControl(parseControl(goodControl + 'Recommends: foo\n'), '0.8.0~test1'), /Recommends/);
  assert.throws(() => parseControl(goodControl + 'package: other\n'), /duplicate/);
  assert.throws(() => parseControl(goodControl + 'Package: other\n'), /duplicate/);
  assert.deepEqual([...ALLOWED_CONTROL_MEMBERS], ['control', 'md5sums']);
});

test('Depends may hold only shlibdeps requirements and Tauri defaults', () => {
  const shlibs = 'libc6 (>= 2.35), libwebkit2gtk-4.1-0 (>= 2.41.90)';
  assert.deepEqual(unexpectedDepends('libc6 (>= 2.35), libwebkit2gtk-4.1-0 (>= 2.41.90), libwebkit2gtk-4.1-0, libgtk-3-0', shlibs), []);
  assert.deepEqual(unexpectedDepends('libc6 (>= 2.35), curl', shlibs), ['curl']);
});

test('local paths never ship in any payload byte', () => {
  checkForbiddenText('ok', Buffer.from('/cargo/registry/src/x.rs /orbitographer/src/main.rs'), ['/srv/build-tree']);
  assert.throws(() => checkForbiddenText('exe', Buffer.from('panic at /home/' + 'someone/.cargo/registry/src/x.rs')), /\/home\//);
  assert.throws(() => checkForbiddenText('exe', Buffer.from('/root/.cargo')), /\/root\//);
  assert.throws(() => checkForbiddenText('exe', Buffer.from('built in /srv/build-tree/src'), ['/srv/build-tree']), /build-tree/);
});

test('every dpkg-shlibdeps requirement must be declared verbatim', () => {
  const declared = 'libc6 (>= 2.35), libwebkit2gtk-4.1-0 (>=  2.41.90), libgtk-3-0';
  assert.deepEqual(undeclaredDepends(declared, 'libc6 (>= 2.35), libwebkit2gtk-4.1-0 (>= 2.41.90)'), []);
  assert.deepEqual(undeclaredDepends(declared, 'libc6 (>= 2.36), libsoup-3.0-0 (>= 3.0.3)'),
    ['libc6 (>= 2.36)', 'libsoup-3.0-0 (>= 3.0.3)']);
});

function listing(extra: string[] = [], override: Record<string, string> = {}) {
  const dirs = ['usr', 'usr/bin', 'usr/share', 'usr/share/applications'].map(d => 'drwxr-xr-x 0/0 0 2026-12-07 23:07 ' + d);
  const files = expectedFiles().map(f => (override[f] ?? (f.startsWith('usr/bin/') ? '-rwxr-xr-x 0/0' : '-rw-r--r-- 0/0')) + ' 10 2026-12-07 23:07 ' + f);
  return parseTarListing([...dirs, ...files, ...extra].join('\n'));
}

test('data archive allowlist rejects extra, missing, unsafe-mode, foreign-owner and link entries', () => {
  assert.deepEqual(checkDataEntries(listing()), expectedFiles());
  assert.ok(expectedFiles().includes('usr/share/applications/Orbitographer Beta.desktop'));
  assert.throws(() => checkDataEntries(listing(['-rw-r--r-- 0/0 5 2026-12-07 23:07 usr/lib/extra.so'])), /unexpected payload/);
  assert.throws(() => checkDataEntries(listing().filter(e => !e.name.endsWith('copyright'))), /missing payload/);
  assert.throws(() => checkDataEntries(listing([], { 'usr/bin/orbitographer-beta': '-rwsr-xr-x 0/0' })), /setuid/);
  assert.throws(() => checkDataEntries(listing([], { 'usr/bin/orbitographer-beta': '-rwxr-xrwx 0/0' })), /world-writable/);
  assert.throws(() => checkDataEntries(listing([], { 'usr/bin/orbitographer-beta': '-rwxr-xr-x 1000/1000' })), /uid\/gid 0/);
  assert.throws(() => checkDataEntries(listing(['lrwxrwxrwx 0/0 0 2026-12-07 23:07 usr/bin/ob -> /etc/passwd'])), /world-writable|non-regular/);
  assert.throws(() => checkDataEntries(listing([], { 'usr/share/doc/orbitographer-beta/copyright': '-rwxr-xr-x 0/0' })), /expected rw-r--r--/);
  assert.ok(expectedDirectories().includes('usr/share/icons/hicolor/128x128/apps'));
  assert.throws(() => checkDataEntries(listing(['drwxr-xr-x 0/0 0 2026-12-07 23:07 etc/xdg/autostart'])), /unexpected directory/);
  assert.throws(() => checkDataEntries(listing(['drwx------ 0/0 0 2026-12-07 23:07 usr/share/doc'])), /expected rwxr-xr-x/);
});

const desktop = [
  '[Desktop Entry]', 'Categories=Utility;', 'Comment=Unofficial orrery', 'Exec=orbitographer-beta',
  'StartupWMClass=orbitographer-beta', 'Icon=orbitographer-beta', 'Name=Orbitographer Beta', 'Terminal=false', 'Type=Application'
].join('\n') + '\n';

test('desktop entry launches the packaged binary directly as the current user', () => {
  assert.equal(checkDesktopEntry(desktop).Exec, 'orbitographer-beta');
  assert.throws(() => checkDesktopEntry(desktop.replace('Exec=orbitographer-beta', 'Exec=pkexec orbitographer-beta')), /Exec/);
  assert.throws(() => checkDesktopEntry(desktop.replace('Exec=orbitographer-beta', 'Exec=sh -c orbitographer-beta')), /Exec/);
  assert.throws(() => checkDesktopEntry(desktop.replace('Terminal=false', 'Terminal=true')), /Terminal/);
  assert.throws(() => checkDesktopEntry(desktop + 'X-GNOME-Autostart-enabled=true\n'), /unexpected/);
  assert.throws(() => checkDesktopEntry(desktop + 'Name[de]=Andere\n'), /unexpected/);
  assert.throws(() => checkDesktopEntry(desktop + 'MimeType=x-scheme-handler/foo;\n'), /unexpected/);
  assert.throws(() => checkDesktopEntry(desktop + '[Desktop Action root]\nExec=sudo x\n'), /only the \[Desktop Entry\]/);
});

test('GLIBC baseline parsing finds the highest required symbol version', () => {
  const info = '  0x0010: Name: GLIBC_2.2.5  Flags: none\n  0x0020: Name: GLIBC_2.35  Flags: none\n  0x0030: Name: GLIBC_2.34\n  Name: GCC_3.0';
  assert.deepEqual(maxGlibc(info), [2, 35, 0]);
  assert.deepEqual(maxGlibc('Name: GLIBC_2.38'), [2, 38, 0]);
  assert.equal(maxGlibc('Name: GCC_4.2.0'), null);
});

test('notices check requires the Linux GPL notices and rejects Windows or private wording', () => {
  const ok = [
    'ORBITOGRAPHER - THIRD-PARTY NOTICES (public Beta, experimental Linux x86-64)',
    'Original Orbitographer application code is under GNU GPLv3 only',
    'PART 3 - NATIVE (Rust/Cargo) CRATES LINKED INTO THE EXECUTABLE',
    'PART 4 - LINUX SYSTEM LIBRARIES USED BUT NOT INCLUDED',
    'PART 5 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE', 'Version 3, 29 June 2007',
    'EDAstro, CMDR Orvidius and CMDR Marx', 'The Rust standard library', '    webkit2gtk 2.0.2  (MIT)'
  ].join('\n');
  checkNotices(ok);
  assert.throws(() => checkNotices(ok + '\n    webview2-com 0.39.1'), /non-Linux/);
  assert.throws(() => checkNotices(ok.replace('PART 5', 'PART 6')), /lack/);
});
