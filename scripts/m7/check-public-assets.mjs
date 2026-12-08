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
// Owner-supplied Beta showcase screenshots (reviewed 2026-11-29): documentation
// only, never application inputs. Each is pinned by exact path, byte length and
// SHA-256. They are permitted, not required, at these paths in the public
// source tree; their bytes are rejected at any other path, in Vite output and
// therefore in the installer's embedded payload. Adding or replacing one needs
// a reviewed pin here AND in the private synchronization policy.
export const DOCUMENTATION_IMAGES = Object.freeze([
  ['accretion-disk.webp', 50652, '264b0e52009be0eb8192450de1711559c983916c54fcf68949c7b25c6f57213d'],
  ['black-hole.webp', 163482, '5095294ab4574470d60377b595c84d69930e2341dbf6d75600f2432d0425defa'],
  ['earthlike-world.webp', 217640, '16ea336ca8470f184116be029e7e9a989a8b887dbf5d27780d9b89450f3bba0c'],
  ['galactic-records.webp', 196390, 'dc64302ffb5d975f731d8696ec05cb645daad0cd560b038b5da13e69e750f1f7'],
  ['hero-orrery.webp', 262250, 'b5de0a6f91ba499bc51f183ab53d1ae82377294851d53745b780d31ac08180b5'],
  ['nebula-environment.webp', 214780, '155c71bbc86b0f62caa2e0d04dd5622fd45647a972ed0bdcdcb173b650bf64a1'],
  ['planetary-family.webp', 78160, 'fe975e3b2abd9c17201b4530ff3fd9ca70e5ca6292cfbc4d32633aa38a448a35'],
  ['ringed-gas-giant.webp', 200924, 'f06f32f9bba9b0fbd661ffcaf12a10875166542f80fe8274a840438c9faa2e2e'],
  ['ringed-gas-giant2.webp', 97024, 'feca9f853dc809e748843990901aa9d701fa76552fe86b1f758db5adae6bd045'],
  ['system-map.webp', 198854, '0629e33654fe9d303c9b0dd2cc8ab67468d574a028a1930af3eddeda7454b0c7']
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
function gitTracked(root) {
  try {
    const output = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
    return output.toString('utf8').split('\0').filter(Boolean);
  } catch { fail('source phase must run inside the curated public Git checkout'); }
}
function checkGitSource(root) { return checkTrackedSource(root, gitTracked(root)); }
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
      if (!isWebp(bytes) || bytes.length !== documentationImage.bytes || sha256(bytes) !== documentationImage.sha256) {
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
