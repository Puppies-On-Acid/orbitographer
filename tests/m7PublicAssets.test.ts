import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARCHIVE_MARKER, DOCUMENTATION_IMAGES, auditPublicAssets, checkOutputFiles, checkTrackedSource,
  documentationImageFor, listSourceFiles } from '../scripts/m7/check-public-assets.mjs';

import { inspectReleasePrivacy, windowsReleasePathMappings } from '../scripts/m7/audit-beta-installer.mjs';

test('Windows release privacy detects native, escaped, linker and source-map disclosure', () => {
  const drive = 'Q:';
  const registry = [drive, 'fixture workspace', '.cargo', 'registry', 'src', 'example', 'lib.rs'];
  const fixtures = [
    [Buffer.from(registry.join('\\')), 'cargoRegistry'],
    [Buffer.from(registry.join('/'), 'utf16le'), 'cargoRegistry'],
    [Buffer.concat([Buffer.from([1]), Buffer.from(registry.join('\\'), 'utf16le')]), 'cargoRegistry'],
    [Buffer.from(registry.join('\\'), 'utf16le').swap16(), 'cargoRegistry'],
    [Buffer.from(registry.join('%255C')), 'cargoRegistry'],
    [Buffer.from(JSON.stringify(registry.join('\\'))), 'cargoRegistry'],
    [Buffer.from('RSDS\0\0' + [drive, 'external-tools', 'output.pdb'].join('\\')), 'windowsDrive'],
    [Buffer.from('\\\\example-host\\builds\\module.rs'), 'windowsNetwork'],
    [Buffer.from('//example-host/builds/module.rs'), 'windowsNetwork'],
    [Buffer.from('file://example-host/builds/module.rs'), 'fileUrl'],
    [Buffer.from('//# sourceMappingURL=data:application/json;base64,e30='), 'sourceMap'],
    [Buffer.from('/*# sourceMappingURL=entry.css.map */'), 'sourceMap']
  ] as const;
  for (const [fixture, rule] of fixtures) assert.ok(inspectReleasePrivacy(fixture)[rule] > 0, rule);
});

test('Windows release privacy keeps remapped Rust diagnostics and public URLs', () => {
  const acceptable = Buffer.from([
    'cargo/registry/src/index/example/src/lib.rs:18:2',
    '/cargo/registry/src/index/example/src/lib.rs:18:2',
    '/rustc/abcdef/library/core/src/result.rs',
    '/orbitographer/src-tauri/src/main.rs',
    '/build-output/out/generated.rs',
    'RSDS\0\0orbitographer_beta.pdb',
    'https://example.org/download/file',
    'system:///origin', 'tauri://localhost/index.html'
  ].join('\0'));
  assert.deepEqual(Object.values(inspectReleasePrivacy(acceptable)).filter(Boolean), []);
});

test('Windows packaging and privacy checks share logical and physical build roots', () => {
  const repo = 'Q:\\checkout alias';
  const targetDir = repo + '\\new output\\target';
  const userHome = 'Q:\\profile store';
  const sysroot = 'R:\\compiler tree\\pinned';
  const environment = {
    CARGO_HOME: '..\\cargo custom', RUSTUP_HOME: '\\\\fixture-host\\tool share\\réserve',
    HOME: 'R:\\alternate profile', USERPROFILE: 'Q:\\profile alias',
    VCToolsInstallDir: 'R:\\native compiler', VCINSTALLDIR: 'R:\\native root',
    VSINSTALLDIR: 'R:\\Visual Studio', WindowsSdkDir: 'R:\\SDK root',
    WindowsSdkBinPath: 'R:\\SDK binaries', UniversalCRTSdkDir: 'R:\\UCRT root',
    TEMP: 'Q:\\temporary output', TMP: 'Q:\\other temporary output'
  };
  const physical = new Map([
    [repo,'R:\\checkout physical'], ['Q:\\cargo custom','R:\\cargo physical'],
    [environment.RUSTUP_HOME,'R:\\rustup physical'], [sysroot,'R:\\toolchain physical'],
    [environment.WindowsSdkDir,'R:\\SDK physical']
  ]);
  const realpath = (file: string) => {
    if (file === targetDir || file === repo + '\\new output') throw Object.assign(new Error(),{code:'ENOENT'});
    return physical.get(file) ?? file;
  };
  const mappings = windowsReleasePathMappings({repo,targetDir,userHome,sysroot,environment,realpath});
  const known = mappings.map(({from})=>from);
  const pairs = new Map(mappings.map(({from,to})=>[from,to]));
  for (const [location,label] of [
    [repo,'orbitographer'], ['R:\\checkout physical','orbitographer'],
    ['R:\\checkout physical\\new output\\target','build-output'],
    ['Q:\\cargo custom','cargo'], ['R:\\cargo physical','cargo'],
    [environment.RUSTUP_HOME,'rustup'], ['R:\\rustup physical','rustup'],
    [sysroot,'rust-toolchain'], ['R:\\toolchain physical','rust-toolchain'],
    [userHome,'build-home'], [environment.HOME,'build-home'], [environment.USERPROFILE,'build-home'],
    [environment.VCToolsInstallDir,'msvc'], [environment.VCINSTALLDIR,'msvc'],
    [environment.WindowsSdkDir,'windows-sdk'], ['R:\\SDK physical','windows-sdk'],
    [environment.VSINSTALLDIR,'visual-studio'], [environment.WindowsSdkBinPath,'windows-sdk-bin'],
    [environment.UniversalCRTSdkDir,'ucrt'], [environment.TEMP,'build-temp'], [environment.TMP,'build-temp']
  ] as const) assert.equal(pairs.get(location),label,label);

  // An extensionless marker avoids matching the generic path signatures.
  for (const [i,from] of known.entries()) {
    assert.ok(inspectReleasePrivacy(Buffer.from(from+'\\fixture-marker'),known).knownBuildRoot, 'mapping '+i);
  }
  const unicodeUnc = '//?/UNC/fixture-host\\tool share/réserve\\fixture-marker';
  for (const fixture of [
    Buffer.from(encodeURIComponent(encodeURIComponent(unicodeUnc))),
    Buffer.concat([Buffer.from([1]), Buffer.from(JSON.stringify(unicodeUnc),'utf16le')]),
    Buffer.from('R:\\SDK\\u0020physical\\fixture-marker','utf16le').swap16(),
    new Uint8Array(Buffer.from('r:/checkout physical\\fixture-marker'))
  ]) assert.ok(inspectReleasePrivacy(fixture,known).knownBuildRoot);
  assert.equal(inspectReleasePrivacy(Buffer.from('R:\\SDK physical-other\\fixture-marker'),known).knownBuildRoot,undefined);
  assert.equal(inspectReleasePrivacy(Buffer.from('cargo/registry/src/fixture-marker'),known).knownBuildRoot,undefined);
  const defaults = windowsReleasePathMappings({repo,targetDir,userHome,sysroot,environment:{},realpath});
  assert.ok(defaults.some(({from,to})=>from===userHome+'\\.cargo' && to==='cargo'));
  assert.ok(defaults.some(({from,to})=>from===userHome+'\\.rustup' && to==='rustup'));
});

test('the standalone installer audit runs through a Windows checkout junction', { skip: process.platform !== 'win32' }, () => {
  withRoot(root => {
    const alias = path.join(root, 'audit checkout alias');
    symlinkSync(fileURLToPath(new URL('../scripts/m7/',import.meta.url)),alias,'junction');
    const run = spawnSync(process.execPath,[path.join(alias,'audit-beta-installer.mjs')],{encoding:'utf8'});
    assert.equal(run.status,1);
    assert.match(run.stderr,/all five arguments are required/);
  });
});

const pins = JSON.parse(readFileSync(new URL('../scripts/m7/approved-public-runtime-assets.v1.json', import.meta.url), 'utf8'));
const edgggBytes = readFileSync(new URL('../src/data/ggg/edggg-catalogue.v1.json', import.meta.url));

test('public runtime pins include only 30 approved composites and 29 detail PNGs', () => {
  assert.equal(pins.schema, 1);
  assert.equal(pins.maps.length, 30);
  assert.equal(pins.tiles.length, 29);
  const names = new Set<string>();
  for (const pin of [...pins.maps, ...pins.tiles]) {
    assert.match(pin.path, /^public\/textures\/m3-(?:preview|library)\/[a-z0-9_]+\.png$/);
    assert.ok(!names.has(pin.path), pin.path);
    names.add(pin.path);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(pin.bytes) && pin.bytes > 100);
  }
  assert.equal(pins.derived_nebula.path, 'src/data/nebulae/edastro-nebulae.v1.json');
  assert.equal(pins.derived_nebula.rows, 5875);
  assert.deepEqual(pins.derived_nebula.counts, { real: 182, procgen: 166, planetary: 5527 });
});

function withRoot(run: (root: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'orbitographer-m7-public-assets-'));
  try { run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('public source rejects missing approved derived assets', () => withRoot(root => {
  mkdirSync(path.join(root, 'public', 'textures'), { recursive: true });
  assert.throws(() => auditPublicAssets(root, 'source'), /missing approved derived PNG/);
}));

test('public build rejects unapproved extra raster files', () => withRoot(root => {
  const textureDir = path.join(root, 'dist', 'textures');
  mkdirSync(textureDir, { recursive: true });
  writeFileSync(path.join(textureDir, 'unapproved-source.png'), 'raw');
  assert.throws(() => auditPublicAssets(root, 'dist'), /unreviewed derived PNG/);
}));

test('public check only accepts source and dist phase', () => {
  assert.throws(() => auditPublicAssets('/unused', 'private'), /phase must be source or dist/);
});

// Owner-approved documentation screenshots (Beta showcase). The rules are
// exercised with synthetic image fixtures and test-only pins; the frozen real
// pins are checked for shape here and against real bytes where present.
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function webp(fill: string, length: number): Buffer {
  const bytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(length - 12, fill)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}
const shot = webp('s', 160);
const shotPath = 'docs/images/showcase/fixture-shot.webp';
const fixturePins = [{ path: shotPath, bytes: shot.length, sha256: sha256(shot) }];
const toFull = (root: string, rel: string) => path.join(root, ...rel.split('/'));
function sourceTree(root: string, files: Record<string, Buffer | string>) {
  const required: string[] = [pins.derived_nebula.path, 'public/textures/m3-preview/manifest.json',
    'public/textures/m3-library/manifest.json', 'scripts/m7/approved-public-runtime-assets.v1.json'];
  const edgggPath = 'src/data/ggg/edggg-catalogue.v1.json';
  const fixtures: Record<string, Buffer | string> = {
    ...Object.fromEntries(required.map(rel => [rel, '{}'])), [edgggPath]: edgggBytes, ...files
  };
  for (const [rel, bytes] of Object.entries(fixtures)) {
    mkdirSync(path.dirname(toFull(root, rel)), { recursive: true });
    writeFileSync(toFull(root, rel), bytes);
  }
  // Approved runtime PNGs are checked by name here (their bytes by checkPngs).
  return [...[...pins.maps, ...pins.tiles].map((pin: { path: string }) => pin.path), ...Object.keys(fixtures)];
}

test('EDGGG catalogue must be tracked at its reviewed path with exact bytes', () => withRoot(root => {
  const edgggPath = 'src/data/ggg/edggg-catalogue.v1.json';
  const paths = sourceTree(root, {});
  assert.deepEqual(pins.derived_edggg, { path: edgggPath, bytes: edgggBytes.length, sha256: sha256(edgggBytes) });
  assert.equal(checkTrackedSource(root, paths).trackedSourceFiles, paths.length);
  assert.throws(() => checkTrackedSource(root, paths.filter(rel => rel !== edgggPath)), /required public source file not tracked:.*edggg/);
  const modified = Buffer.from(edgggBytes);
  modified[0] ^= 1;
  writeFileSync(toFull(root, edgggPath), modified);
  assert.throws(() => checkTrackedSource(root, paths), /EDGGG runtime catalogue differs from pinned source/);
}));

test('documentation screenshot pins are exact showcase image paths with byte-level hashes', () => {
  assert.equal(DOCUMENTATION_IMAGES.length, 22);
  assert.ok(Object.isFrozen(DOCUMENTATION_IMAGES));
  const paths = new Set<string>(), hashes = new Set<string>();
  for (const pin of DOCUMENTATION_IMAGES) {
    assert.ok(Object.isFrozen(pin));
    assert.match(pin.path, /^docs\/images\/showcase\/[a-z0-9-]+\.png$/);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(pin.bytes) && pin.bytes > 1000, pin.path);
    assert.ok(!paths.has(pin.path) && !hashes.has(pin.sha256), pin.path);
    paths.add(pin.path); hashes.add(pin.sha256);
  }
});

test('approved documentation screenshots pass at their exact path and are optional', () => withRoot(root => {
  const paths = sourceTree(root, { [shotPath]: shot, 'docs/images/showcase/README.md': '# Showcase\n' });
  assert.deepEqual(checkTrackedSource(root, paths, fixturePins), { trackedSourceFiles: paths.length, documentationImages: 1 });
  const without = paths.filter(rel => rel !== shotPath);
  assert.equal(checkTrackedSource(root, without, fixturePins).documentationImages, 0);
}));

test('PNG, JPG, JPEG and WebP pins accept matching format only and reject moved bytes', () => {
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(152, 7)]);
  const jpeg = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(154, 8), Buffer.from([255, 217])]);
  for (const [ext, image] of [['png', png], ['jpg', jpeg], ['jpeg', jpeg], ['webp', shot]] as const) {
    withRoot(root => {
      const rel = 'docs/images/showcase/fixture.' + ext;
      const pin = { path: rel, bytes: image.length, sha256: sha256(image) };
      const paths = sourceTree(root, { [rel]: image });
      assert.equal(checkTrackedSource(root, paths, [pin]).documentationImages, 1);
      const other = ext === 'png' ? jpeg : png;
      writeFileSync(toFull(root, rel), other);
      assert.throws(() => checkTrackedSource(root, paths, [{ ...pin, bytes: other.length, sha256: sha256(other) }]), /not byte-identical/);
      const moved = 'public/fixture.bin';
      assert.throws(() => checkTrackedSource(root, sourceTree(root, { [moved]: image }), [pin]), /outside their documentation path/);
      assert.throws(() => checkOutputFiles(new Map([[moved, toFull(root, moved)]]), [pin]), /documentation screenshot in application output/);
      assert.throws(() => checkTrackedSource(root, sourceTree(root, { [rel]: image }), []), /unapproved documentation image path/);
    });
  }
});

test('changed documentation screenshot bytes are rejected', () => withRoot(root => {
  const flipped = Buffer.from(shot); flipped[40] ^= 1;
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: flipped }), fixturePins), /not byte-identical/);
  const longer = webp('s', shot.length + 2);
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: longer }), fixturePins), /not byte-identical/);
  const notWebp = Buffer.from(shot); notWebp.write('RIFX', 0);
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: notWebp }), [{ ...fixturePins[0], sha256: sha256(notWebp) }]),
    /not byte-identical/);
  // The frozen real pins reject any other bytes at an approved path.
  const real = DOCUMENTATION_IMAGES[0].path;
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [real]: shot })), /not byte-identical/);
}));

test('unauthorized documentation and other images are rejected', () => {
  for (const [rel, pattern] of [
    ['docs/images/showcase/unreviewed.webp', /unapproved documentation image path/],
    ['docs/images/showcase/notes.txt', /unapproved documentation image path/],
    ['docs/images/hero.svg', /unapproved documentation image path/],
    ['docs/screenshot.webp', /unapproved binary art/],
    ['docs/screenshot.png', /unapproved binary art/],
    ['docs/screenshot.avif', /unapproved binary art/],
    ['hero.jpg', /unapproved binary art/]
  ] as const) withRoot(root => {
    assert.throws(() => checkTrackedSource(root, sourceTree(root, { [rel]: webp('u', 96) }), fixturePins), pattern, rel);
  });
});

test('approved screenshot bytes are rejected at any runtime or other source path', () => {
  for (const rel of ['public/textures/m3-preview/hero.webp', 'public/showcase.bin', 'src/assets/hero.webp',
    'src-tauri/icons/hero.png', 'docs/SHOWCASE-copy.webp']) withRoot(root => {
    assert.throws(() => checkTrackedSource(root, sourceTree(root, { [rel]: shot }), fixturePins),
      /outside their documentation path/, rel);
  });
});

test('application output and installer payload reject documentation screenshots byte for byte', () => withRoot(root => {
  const output = (rel: string, bytes: Buffer | string) => {
    mkdirSync(path.dirname(toFull(root, rel)), { recursive: true });
    writeFileSync(toFull(root, rel), bytes);
    return [rel, toFull(root, rel)] as const;
  };
  const clean = new Map([output('index.html', '<!doctype html>'), output('assets/index-abc.js', 'export {};')]);
  assert.equal(checkOutputFiles(clean, fixturePins), 2);
  for (const rel of ['assets/hero.webp', 'assets/renamed-hero.bin', 'showcase/hero-orrery.txt']) {
    assert.throws(() => checkOutputFiles(new Map([...clean, output(rel, shot)]), fixturePins),
      /documentation screenshot in application output/, rel);
  }
}));

function writeTree(root: string, files: Record<string, string | Buffer>) {
  for (const [rel, bytes] of Object.entries(files)) {
    mkdirSync(path.dirname(toFull(root, rel)), { recursive: true });
    writeFileSync(toFull(root, rel), bytes);
  }
}
function git(root: string, ...args: string[]): Buffer {
  const run = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root });
  assert.equal(run.status, 0, 'git ' + args[0] + ': ' + run.stderr);
  return run.stdout;
}
// Source files, plus everything a build writes into the tree.
const builtTree = {
  'package.json': '{}', 'src/main.ts': '', 'src-tauri/src/main.rs': '',
  'node_modules/dep/index.js': '', 'dist/index.html': '', '.local/cargo-target/output': '',
  'src-tauri/target/output': '', 'src-tauri/gen/schemas/desktop-schema.json': '{}'
};
const builtSources = ['package.json', 'src-tauri/src/main.rs', 'src/main.ts'];
const filledMarker = '0123456789abcdef0123456789abcdef01234567\n';
const unidentified = /source phase cannot identify this source tree/;

test('a Git checkout lists tracked files only', () => withRoot(root => {
  writeTree(root, { 'package.json': '{}', 'untracked.txt': '' });
  git(root, 'init', '-q');
  git(root, 'add', 'package.json');
  assert.deepEqual(listSourceFiles(root), ['package.json']);
  // A filled marker never replaces the Git listing when .git is present.
  writeTree(root, { [ARCHIVE_MARKER]: filledMarker });
  assert.deepEqual(listSourceFiles(root), ['package.json']);
}));

test('a source download with a filled marker is scanned without build output', () => {
  for (const marker of [filledMarker, filledMarker.replace('\n', '\r\n')]) withRoot(root => {
    writeTree(root, { ...builtTree, [ARCHIVE_MARKER]: marker });
    assert.deepEqual(listSourceFiles(root), [...builtSources, ARCHIVE_MARKER].sort());
  });
});

test('a tree without .git and without a filled marker fails closed', () => {
  const markers = [undefined, '$Format:%H$\n', '', 'main\n', filledMarker.slice(8), 'x' + filledMarker,
    filledMarker + 'more\n'];
  for (const marker of markers) withRoot(root => {
    writeTree(root, marker === undefined ? builtTree : { ...builtTree, [ARCHIVE_MARKER]: marker });
    assert.throws(() => listSourceFiles(root), unidentified, JSON.stringify(marker));
  });
});

test('a Corresponding Source archive is scanned as before', () => withRoot(root => {
  writeTree(root, { ...builtTree, 'CORRESPONDING-SOURCE.json': '{}', [ARCHIVE_MARKER]: '$Format:%H$\n' });
  assert.deepEqual(listSourceFiles(root), ['CORRESPONDING-SOURCE.json', ...builtSources, ARCHIVE_MARKER].sort());
}));

// Reads one file out of an uncompressed tar stream.
function tarEntry(tar: Buffer, name: string): string | null {
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    const size = parseInt(header.subarray(124, 136).toString('latin1'), 8) || 0;
    if (header.subarray(0, 100).toString('latin1').replace(/\0.*$/s, '') === name) {
      return tar.subarray(at + 512, at + 512 + size).toString('utf8');
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

test('git archive fills in the marker through the attribute file beside it', () => withRoot(root => {
  const attributes = path.posix.join(path.posix.dirname(ARCHIVE_MARKER), '.gitattributes');
  writeTree(root, {
    [ARCHIVE_MARKER]: '$Format:%H$\n',
    [attributes]: readFileSync(new URL('../' + attributes, import.meta.url))
  });
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  const tree = git(root, 'write-tree').toString('utf8').trim();
  const commit = git(root, 'commit-tree', tree, '-m', 'fixture').toString('utf8').trim();
  assert.equal(tarEntry(git(root, 'archive', '--format=tar', commit), ARCHIVE_MARKER)?.trim(), commit);
}));

test('real public showcase screenshots match their pins where present', t => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!existsSync(toFull(repo, 'docs/images/showcase'))) {
    t.skip('public-only showcase screenshots are not part of the private checkout');
    return;
  }
  for (const pin of DOCUMENTATION_IMAGES) {
    const bytes = readFileSync(toFull(repo, pin.path));
    assert.equal(documentationImageFor(bytes), pin, pin.path);
  }
});
