#!/usr/bin/env node
/**
 * Independent M7 public-source/runtime asset boundary.
 *
 * This is intentionally separate from the private Alpha's source-fingerprint
 * and installer audits. It uses only hashes of approved, derived application
 * assets and catalogues. It neither needs nor embeds original Quixel source fingerprints.
 *
 * Run in the curated public checkout:
 *   node scripts/m7/check-public-assets.mjs --phase source
 *   node scripts/m7/check-public-assets.mjs --phase dist
 *
 * This checks incorporated app inputs/outputs. It does not authorize release,
 * inspect the NSIS payload or certify third-party licences.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, '..', '..');
const pins = JSON.parse(readFileSync(path.join(scriptDir, 'approved-public-runtime-assets.v1.json'), 'utf8'));
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// Owner-supplied Beta 0.7.0 showcase screenshots (December 2026): documentation
// only, never application inputs. Each is pinned by exact path, byte length and
// SHA-256. They are permitted, not required, at these paths in the public
// source tree; their bytes are rejected at any other path, in Vite output and
// therefore in the installer's embedded payload. Adding or replacing one needs
// a reviewed pin here AND in the private synchronization policy.
export const DOCUMENTATION_IMAGES = Object.freeze([
  ['accretion-disk.png', 910879, 'b1e29bc3a15af906ef3328cc6f452e7c5406097118b5724c7ddbe529ece2f646'],
  ['ammonia-world.png', 1807214, '922b03e37df4a2bf78d64dcf7396e71933d167326afe2e8921e74588ac1a195a'],
  ['black-hole.png', 907274, 'c781f731eacfefffe683c3ced4f944fa9a2d05215d42c7bf426114f857f2070b'],
  ['body-inspector.png', 1117873, 'e7838f3e760432949b0f35a41c75a37f230e7f72a85da9c6d964b11583fcb6df'],
  ['carbon-dioxide-atmosphere.png', 2289777, '80874c8ae1c5184f62827e61819f587674834a19af8f980147c2178b8665ed63'],
  ['earthlike-world.png', 1934879, '5980700864860e48eb2ade789c8b225a234d3ba1b994a91c537652a6ea98214a'],
  ['galactic-records.png', 976712, 'f2ce8ad8e0f2e725eea3a93b2e437686d6af5b45e5438682160bd9bef863bd4e'],
  ['green-gas-giant.png', 790858, '05da8878a5ad9bcacd23cddab6ed518fae89abea49085bfce64f59b6fb94daa4'],
  ['hero-orrery.png', 1659715, '89f4f7e1094512dd477c619ce157c8f98070ebe78c844f6e826e3be60305637d'],
  ['icy-world.png', 2242150, 'b77c0671bb0f24d74472fd7b4a168ececeb82e632239ff78f6f2dbafa7aeffa4'],
  ['methane-atmosphere.png', 1127347, 'cdba28195fb99ce027bb83ca35c0e10d0985d09d617f23ba8cb3facade0feb3a'],
  ['milky-way.png', 1400828, '6d172b4e2bc58828bf548c516efb8714d6c2c8e33dc8691794bcad0710f466ab'],
  ['nebula-environment.png', 1669453, '7562cd1d809c7927101e8cd1121de37c51bc335f10b3dbe1df550f7a4165ee91'],
  ['neutron-star.png', 944870, '37bef6a5476f5c62ebc1cec44214be16c60d24c813350284e1d872815f10b814'],
  ['planetary-family.png', 1994644, '21a345b8a7ac48eedfc15dad22b696aa9c8ee72931c0b4aebb7d4b14c88fc2c6'],
  ['ringed-brown-dwarf.png', 2396930, '2c77684ade85efcfd377dc4e22633750cbc9252bd5f2d80eb27bf6f3c4f6d56d'],
  ['ringed-gas-giant.png', 1838068, '15b88b6be489eabe63f16446d00169eadf5a3863abaa7a4069e5388c6341dda2'],
  ['sulfur-dioxide-atmosphere.png', 1661456, 'f9b310f81c207df880528f0719c3edff820c8f492838f7a51fa342f5a1b480e8'],
  ['system-map.png', 617673, 'c86ab925e9f55c546765fc5e87ac319f0069bec845aa975b78284b732339b5cb'],
  ['volcanic-world.png', 2518327, '3853bdfd51d15765246d37994dc6af9c94f2a0e157914f4569b0778c039e9950'],
  ['water-world.png', 1120182, 'b494395d6ead5a5322e855bc0a946088697a8526a620ef4610e99e09e9e608bf'],
  ['wolf-rayet.png', 2716990, '209e65fe09cda44419fa8c8dd5a5137e466e50974e0669b7995a2701a787d0e8']
].map(([name, bytes, sha256]) => Object.freeze({ path: 'docs/images/showcase/' + name, bytes, sha256 })));
const documentationFolderFiles = new Set(['docs/images/showcase/README.md']);
const rasterExt = /\.(?:png|jpg|jpeg|webp|ico|ktx2|bmp|gif|dds|tga|avif|jxl|heic|heif)$/i;
function documentationIndex(images) {
  return { images, byPath: new Map(images.map(image => [image.path, image])), sizes: new Set(images.map(image => image.bytes)) };
}
const approvedDocumentation = documentationIndex(DOCUMENTATION_IMAGES);
function matchDocumentationImage(bytes, index) {
  if (!index.sizes.has(bytes.length)) return null;
  const hash = sha256(bytes);
  return index.images.find(image => image.bytes === bytes.length && image.sha256 === hash) ?? null;
}
/** The approved documentation screenshot these exact bytes reproduce, if any. */
export function documentationImageFor(bytes) { return matchDocumentationImage(bytes, approvedDocumentation); }
function isWebp(bytes) {
  return bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length;
}
// Format signatures must match the exact pinned path; they do not grant approval.
function matchesDocumentationFormat(rel, bytes) {
  switch (path.posix.extname(rel)) {
    case '.png': return bytes.subarray(0, 8).equals(pngSignature);
    case '.jpg':
    case '.jpeg': return bytes.length >= 5 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
      bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
    case '.webp': return isWebp(bytes);
    default: return false;
  }
}
const sourceExt = /\.(?:zip|zipx|7z|rar|tar|gz|fbx|obj|blend|psd|sbsar|exr|tif|tiff|uasset|csv|tsv)$/i;
const originals = /(?:^|\/)(?:docs\/reference|assets\/private|licensed-source|quixel-source)(?:\/|$)|(?:local-source-catalog|private-asset-fingerprints)\.(?:json|mjs)$/i;
const redFlags = [
  ['private key', /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/],
  ['GitHub access token', /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['live payment secret', /\bsk_live_[A-Za-z0-9]{16,}\b/]
];
function fail(message) { throw new Error('Public asset boundary: ' + message); }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { fail('missing or invalid JSON: ' + path.relative(defaultRoot, file)); }
}
function walk(root) {
  if (!existsSync(root)) fail('required folder missing: ' + root);
  const found = new Map();
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) fail('symlink not permitted: ' + path.relative(root, abs));
      if (st.isDirectory()) visit(abs);
      else if (st.isFile()) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (found.has(rel)) fail('duplicate path: ' + rel);
        found.set(rel, abs);
      } else fail('non-file asset: ' + path.relative(root, abs));
    }
  }
  visit(root);
  return found;
}
function ensureKeys(pinned, actual, label) {
  for (const p of actual.keys()) if (!pinned.has(p)) fail('unreviewed ' + label + ': ' + p);
  for (const p of pinned.keys()) if (!actual.has(p)) fail('missing approved ' + label + ': ' + p);
  if (pinned.size !== actual.size) fail('unexpected number of ' + label);
}
function checkPngs(root, prefix) {
  const expected = new Map([...pins.maps, ...pins.tiles].map(e => [e.path.replace(/^public\//, ''), e]));
  const folder = path.join(root, prefix, 'textures');
  const scanned = walk(folder);
  const rasters = new Map();
  for (const [rel, full] of scanned) {
    if (rel.endsWith('/manifest.json') || rel.endsWith('.svg')) continue; // 21 authored fallback SVGs are not derived PNGs
    const relative = 'textures/' + rel;
    rasters.set(relative, full);
  }
  ensureKeys(expected, rasters, 'derived PNG');
  for (const [name, full] of rasters) {
    const pin = expected.get(name);
    const bytes = readFileSync(full);
    if (!name.endsWith('.png') || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.length !== pin.bytes || sha256(bytes) !== pin.sha256) {
      fail('derived application texture is not byte-identical to approval: ' + name);
    }
  }
  const previewPath = path.join(folder, 'm3-preview', 'manifest.json');
  const libraryPath = path.join(folder, 'm3-library', 'manifest.json');
  const preview = readJson(previewPath);
  const library = readJson(libraryPath);
  if (preview.schema !== 1 || preview.catalog !== pins.preview_catalog ||
    !Array.isArray(preview.files) || preview.files.length !== 30 ||
    typeof preview.distribution !== 'string' || !/incorporated/i.test(preview.distribution) ||
    library.schema !== 1 || library.catalog !== pins.library_catalog ||
    !Array.isArray(library.materials) || library.materials.length !== 29) {
    fail('approved application texture manifest format/count mismatch');
  }
  const compare = (items, list) => {
    const allowed = new Map(list.map(x => [path.posix.basename(x.path), x]));
    for (const rec of items) {
      const pin = allowed.get(rec.filename);
      if (!pin || rec.bytes !== pin.bytes || rec.sha256 !== pin.sha256) {
        fail('manifest record does not match independent approved pin: ' + rec.filename);
      }
      allowed.delete(rec.filename);
    }
    if (allowed.size) fail('texture manifest has missing or duplicate records');
  };
  compare(preview.files, pins.maps);
  compare(library.materials, pins.tiles);
  return { derivedMaps: pins.maps.length, detailTiles: pins.tiles.length, manifests: 2 };
}
function checkNebulaJson(full) {
  const expected = pins.derived_nebula;
  const bytes = readFileSync(full);
  const gitBlobSha1 = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  if (bytes.length !== expected.bytes || gitBlobSha1 !== expected.git_blob_sha1) {
    fail('approved full derived EDAstro runtime JSON bytes differ from pinned source');
  }
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8')); }
  catch { fail('invalid derived nebula runtime JSON'); }
  if (doc.format !== expected.format || doc.formatVersion !== 1 ||
    doc.credit !== expected.credit || doc.source?.sha256 !== expected.source_sha256 ||
    doc.source?.rows !== expected.rows || !Array.isArray(doc.rows) || doc.rows.length !== expected.rows) {
    fail('full derived EDAstro catalogue format/provenance/count mismatch');
  }
  const names = new Set(), systems = new Set();
  const counts = { real: 0, procgen: 0, planetary: 0 };
  for (const row of doc.rows) {
    if (!Array.isArray(row) || row.length !== 7 ||
      typeof row[0] !== 'string' || !row[0].trim() ||
      typeof row[1] !== 'string' || !row[1].trim() ||
      names.has(row[0]) || systems.has(row[1]) ||
      row.slice(2, 5).some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 100_000) ||
      !Object.hasOwn(counts, row[5]) || !Number.isSafeInteger(row[6]) || row[6] < 0) {
      fail('malformed, duplicate or invalid EDAstro runtime row');
    }
    names.add(row[0]); systems.add(row[1]); counts[row[5]]++;
  }
  for (const [kind, count] of Object.entries(expected.counts)) {
    if (doc.counts?.[kind] !== count || counts[kind] !== count) {
      fail('unexpected derived EDAstro count: ' + kind);
    }
  }
  return expected.rows;
}
// GitHub's "Source code" zip and tar.gz downloads are made with `git archive`,
// which replaces this file's placeholder with the commit id (export-subst in
// the .gitattributes beside it). A checkout, or a plain copy of one, keeps the
// literal placeholder.
export const ARCHIVE_MARKER = 'scripts/source-archive/SOURCE-ARCHIVE.txt';
function isSourceArchive(root) {
  if (existsSync(path.join(root, 'CORRESPONDING-SOURCE.json'))) return true;
  const marker = path.join(root, ARCHIVE_MARKER);
  return existsSync(marker) && /^[a-f0-9]{40}\r?\n?$/.test(readFileSync(marker, 'utf8'));
}
/** The source files the public rules apply to; fails for an unrecognised tree. */
export function listSourceFiles(root) {
  if (!existsSync(path.join(root, '.git')) && isSourceArchive(root)) {
    // Extracted source download or GPL Corresponding Source archive (no .git):
    // enumerate all non-build source files on disk. A tree with `.git` never
    // takes this path.
    const skip = new Set(['node_modules', 'dist', '.local', 'target']);
    const out = [];
    (function scan(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel = path.relative(root, abs).split(path.sep).join('/');
        // src-tauri/gen holds schemas that a build writes into the tree.
        if (skip.has(entry.name) || rel === 'src-tauri/target' || rel === 'src-tauri/gen') continue;
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) fail('symlink not permitted: ' + rel);
        if (st.isDirectory()) scan(abs);
        else if (st.isFile()) out.push(rel);
      }
    })(root);
    return out.sort();
  }
  try {
    const output = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
    return output.toString('utf8').split('\0').filter(Boolean);
  } catch {
    fail('source phase cannot identify this source tree. Build from a Git clone of a release tag, ' +
      'from a release\'s "Source code" zip or tar.gz (releases after v0.9.0), or from an extracted ' +
      'Corresponding Source archive. A plain copy of a checkout without its .git folder is not supported.');
  }
}
function checkGitSource(root) { return checkTrackedSource(root, listSourceFiles(root)); }
/**
 * Path/content rules over an explicit tracked-file list. The CLI always uses
 * `git ls-files` and the frozen DOCUMENTATION_IMAGES; `images` exists only so
 * regression tests can exercise the rules with synthetic screenshot fixtures.
 */
export function checkTrackedSource(root, paths, images = DOCUMENTATION_IMAGES) {
  const documentation = images === DOCUMENTATION_IMAGES ? approvedDocumentation : documentationIndex(images);
  const approvedPngs = new Set([...pins.maps, ...pins.tiles].map(x => x.path));
  const manifestNames = new Set(['public/textures/m3-preview/manifest.json', 'public/textures/m3-library/manifest.json']);
  let documentationImages = 0;
  for (const name of paths) {
    const rel = name.replaceAll('\\', '/');
    if (name !== rel || name.includes('..') || originals.test(rel) || sourceExt.test(rel) ||
      rel.startsWith('assets/') || rel.startsWith('docs/reference/') ||
      rel.startsWith('.local/') || /(?:^|\/)\.env(?:\.|$)/.test(rel) ||
      /\.(?:pem|key|p12|pfx|p8|sqlite|sqlite3|db|kdbx|log)$/i.test(rel) ||
      /(?:^|\/)(?:id_rsa|id_ed25519|\.gitmodules)$/.test(rel)) {
      fail('unapproved public tracked file: ' + rel);
    }
    const documentationImage = documentation.byPath.get(rel);
    if (documentationImage) {
      const full = path.join(root, rel);
      if (!existsSync(full) || !lstatSync(full).isFile()) fail('tracked documentation screenshot missing: ' + rel);
      const bytes = readFileSync(full);
      if (!matchesDocumentationFormat(rel, bytes) || bytes.length !== documentationImage.bytes || sha256(bytes) !== documentationImage.sha256) {
        fail('documentation screenshot is not byte-identical to approval: ' + rel);
      }
      documentationImages++;
      continue;
    }
    if (rel.startsWith('docs/images/') && !documentationFolderFiles.has(rel)) {
      fail('unapproved documentation image path: ' + rel);
    }
    const tracked = path.join(root, rel);
    if (existsSync(tracked) && lstatSync(tracked).isFile() && documentation.sizes.has(statSync(tracked).size) &&
      matchDocumentationImage(readFileSync(tracked), documentation)) {
      fail('approved documentation screenshot bytes outside their documentation path: ' + rel);
    }
    if (rasterExt.test(rel) &&
      !approvedPngs.has(rel) && !/^src-tauri\/icons\/[a-zA-Z0-9_.-]+\.(?:png|ico)$/.test(rel)) {
      fail('unapproved binary art in public source: ' + rel);
    }
    if (rel.startsWith('public/textures/m3-') &&
      !approvedPngs.has(rel) && !manifestNames.has(rel)) {
      fail('unapproved derived asset path: ' + rel);
    }
    if (/^(?:src|scripts|tests|docs|public|licenses)\/.+\.(?:ts|tsx|js|mjs|json|txt|md|toml|ps1|svg)$/i.test(rel)) {
      const full = path.join(root, rel);
      if (!existsSync(full) || !statSync(full).isFile()) fail('tracked public file missing: ' + rel);
      if (statSync(full).size > 3_000_000) continue;
      const contents = readFileSync(full);
      if (contents.subarray(0, 100).toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1')) {
        fail('LFS pointer in public tree: ' + rel);
      }
      if (rel === pins.derived_nebula.path) continue;
      const text = contents.toString('utf8');
      for (const [label, regex] of redFlags) if (regex.test(text)) {
        fail('suspected ' + label + ' in ' + rel + ' (content suppressed)');
      }
    }
  }
  const edggg = pins.derived_edggg;
  for (const required of [pins.derived_nebula.path, edggg.path,
    ...approvedPngs, ...manifestNames, 'scripts/m7/approved-public-runtime-assets.v1.json']) {
    if (!paths.includes(required)) fail('required public source file not tracked: ' + required);
  }
  // Rust embeds this catalogue at compile time. It is a source input, not a Vite JSON chunk.
  const catalogue = path.join(root, edggg.path);
  if (!lstatSync(catalogue).isFile()) fail('EDGGG runtime catalogue must be a regular file');
  const bytes = readFileSync(catalogue);
  if (bytes.length !== edggg.bytes || sha256(bytes) !== edggg.sha256) {
    fail('approved EDGGG runtime catalogue differs from pinned source');
  }
  if (paths.includes('src-tauri/tauri.alpha.conf.json')) fail('private Alpha config tracked in public repository');
  return { trackedSourceFiles: paths.length, documentationImages };
}
/**
 * Per-file rules for built application output (`rel` -> absolute path). As
 * above, `images` is a test-only override of the frozen screenshot pins.
 */
export function checkOutputFiles(files, images = DOCUMENTATION_IMAGES) {
  const documentation = images === DOCUMENTATION_IMAGES ? approvedDocumentation : documentationIndex(images);
  for (const [rel, full] of files) {
    if (sourceExt.test(rel) || originals.test(rel)) fail('forbidden dist file: ' + rel);
    // Byte-level: a renamed or re-extensioned screenshot is still rejected.
    if (documentation.sizes.has(statSync(full).size) && matchDocumentationImage(readFileSync(full), documentation)) {
      fail('documentation screenshot in application output: ' + rel);
    }
    if (rasterExt.test(rel) &&
      ![...pins.maps, ...pins.tiles].some(e => e.path.slice(7) === rel)) {
      fail('unapproved raster in output: ' + rel);
    }
  }
  return files.size;
}
function checkDist(root) {
  const files = walk(path.join(root, 'dist'));
  checkOutputFiles(files);
  const matches = [...files.keys()].filter(rel => /^assets\/edastro-nebulae\.v1-[a-zA-Z0-9_-]+\.json$/.test(rel));
  if (matches.length !== 1) fail('dist must contain exactly one hashed complete derived nebula JSON');
  const rows = checkNebulaJson(files.get(matches[0]));
  return { outputFiles: files.size, nebulaRows: rows };
}
export function auditPublicAssets(root, phase) {
  if (!['source', 'dist'].includes(phase)) fail('phase must be source or dist');
  if (pins.schema !== 1 || pins.maps?.length !== 30 || pins.tiles?.length !== 29) {
    fail('unexpected public-safe derivative pin manifest');
  }
  const runtime = checkPngs(root, phase === 'source' ? 'public' : 'dist');
  if (phase === 'source') return {
    phase, ...runtime, nebulaRows: checkNebulaJson(path.join(root, pins.derived_nebula.path)),
    ...checkGitSource(root)
  };
  return { phase, ...runtime, ...checkDist(root) };
}
function main() {
  let root = defaultRoot, phase = 'source', json = false;
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--root' && process.argv[i + 1]) root = path.resolve(process.argv[++i]);
    else if (process.argv[i] === '--phase' && process.argv[i + 1]) phase = process.argv[++i];
    else if (process.argv[i] === '--json') json = true;
    else fail('usage: --phase source|dist [--root checkout] [--json]');
  }
  const result = auditPublicAssets(root, phase);
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log('M7 public asset boundary PASS:', JSON.stringify(result));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
