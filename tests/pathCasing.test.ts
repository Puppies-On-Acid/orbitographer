import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPathCasing, auditTrackedPaths } from '../scripts/check-path-casing.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function withFixture(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'orbitographer-path-casing-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, ...rel.split('/'));
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('TypeScript explicitly enforces consistent filename casing', () => {
  const tsconfig = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8')) as {
    compilerOptions?: { forceConsistentCasingInFileNames?: boolean };
  };
  assert.equal(tsconfig.compilerOptions?.forceConsistentCasingInFileNames, true);
});

test('repository passes the cross-platform path casing and portability gate', () => {
  const result = auditPathCasing(REPO_ROOT);
  assert.equal(result.ok, true, result.problems.join('\n'));
  const expectedSource = existsSync(path.join(REPO_ROOT, '.git')) ? 'git' : 'fs';
  assert.equal(result.stats.trackedSource, expectedSource, 'Git checkouts enumerate via Git; non-Git archives via fs');
  assert.ok(result.stats.trackedPaths > 500, 'scans full tracked tree');
  assert.ok(result.stats.refsChecked > 1000, 'checks static source, config and manifest references');
});

test('positive fixture: valid mixed-case conventions, query/fragments, root-relative assets, directory URLs and lexer cases pass', () => {
  withFixture({
    'README.md': '# Example\n',
    'AGENTS.md': '# Agents\n',
    'LICENSE': 'Proprietary\n',
    'package.json': '{"version":"0.7.0"}\n',
    'index.html': '<!doctype html><link rel="icon" href="/icons/badge.svg?v=1#ring"><script type="module" src="/src/main.tsx?v=1"></script>\n',
    'public/textures/rocky-basalt.svg': '<svg/>\n',
    'public/icons/badge.svg': '<svg/>\n',
    'public/assets/palette.json': '{"ok":true}\n',
    'src/main.tsx': [
      "import {\n  AppShell\n} from '/src/ui/AppShell.tsx';",
      "const raw = () => import('/src/domain/helperModule.ts?raw');",
      'console.log(AppShell, raw);'
    ].join('\n'),
    'src/ui/AppShell.tsx': [
      "import { helperPath } from " + "'../domain/helperModule.ts';",
      "import './styles/AppShell.css';",
      'const quoteRegex = /[\'"\\\\]/g;',
      'const nested = `outer ${`inner ${quoteRegex.source}`} tail`;',
      "export const badge = '/icons/badge.svg?v=2#ring';",
      "export const palette = '/assets/palette.json?v=1';",
      "export const AppShell = helperPath + nested;"
    ].join('\n'),
    'src/ui/styles/AppShell.css': ".icon { background: url('/textures/rocky-basalt.svg?v=1#top'); }\n",
    'src/domain/helperModule.ts': "export const helperPath = '/textures/rocky-basalt.svg?v=1#main';\n",
    'src-tauri/Cargo.toml': '[package]\nname = "example"\nlicense-file = "../LICENSE"\n',
    'src-tauri/tauri.conf.json': '{"version":"../package.json","bundle":{"icon":["icons/32x32.png"]}}\n',
    'src-tauri/icons/32x32.png': 'png',
    'src-tauri/src/main.rs': [
      'mod data_storage;',
      '#[path = r#"catalog/journal_input.rs"#]',
      'mod journal_input;',
      'const _CFG: &str = include_str!(r#"../../package.json"#);'
    ].join('\n'),
    'src-tauri/src/data_storage.rs': 'pub fn ok() {}\n',
    'src-tauri/src/catalog/journal_input.rs': 'pub fn ok() {}\n',
    'tests/example.test.ts': [
      "import { helperPath } from " + "'../src/domain/helperModule.ts';",
      "import { existsSync } from 'node:fs';",
      "const domainDir = new URL('../src/domain/', import.meta.url);",
      "void existsSync(new URL('../src/domain/retiredFile.ts', import.meta.url));",
      'console.log(helperPath, domainDir);'
    ].join('\n')
  }, dir => {
    const result = auditPathCasing(dir);
    assert.equal(result.ok, true, result.problems.join('\n'));
    assert.equal(result.stats.trackedSource, 'fs', 'non-Git fixture tree uses filesystem scanning');
    assert.ok(result.stats.refsChecked >= 14);
  });
});

test('negative fixture: fails closed when Git-index enumeration fails in a Git checkout', () => {
  withFixture({
    '.git': 'gitdir: /nonexistent-orbitographer-gitdir-for-test\n',
    'src/alpha.ts': 'export const a = 1;\n'
  }, dir => {
    const failed = auditPathCasing(dir);
    assert.equal(failed.ok, false);
    assert.equal(failed.stats.trackedSource, 'git-error');
    assert.ok(failed.problems.some(p => p.includes('Git-index enumeration failed') && p.includes('refusing silent fallback')),
      failed.problems.join('\n'));

    const explicitFallback = auditPathCasing(dir, { allowFilesystemFallback: true });
    assert.equal(explicitFallback.ok, true, explicitFallback.problems.join('\n'));
    assert.equal(explicitFallback.stats.trackedSource, 'fs');
  });
});

test('git checkout fixture: enumerates tracked files via git ls-files', () => {
  withFixture({ 'src/helper.ts': 'export const ok = 1;\n' }, dir => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', 'src/helper.ts'], { cwd: dir });
    const result = auditPathCasing(dir);
    assert.equal(result.ok, true, result.problems.join('\n'));
    assert.equal(result.stats.trackedSource, 'git');
    assert.equal(result.stats.trackedPaths, 1);
  });
});

test('negative fixture: detects case-insensitive file and directory collisions in tracked paths', () => {
  withFixture({ 'src/alpha.ts': 'export const a = 1;\n' }, dir => {
    const fileCollision = auditTrackedPaths(dir, ['src/Alpha.ts', 'src/alpha.ts']);
    assert.ok(fileCollision.some(p => p.includes('case-insensitive path collision') && p.includes('src/Alpha.ts') && p.includes('src/alpha.ts')),
      fileCollision.join('\n'));

    const dirCollision = auditTrackedPaths(dir, ['src/Domain/a.ts', 'src/domain/b.ts']);
    assert.ok(dirCollision.some(p => p.includes('case-insensitive path collision') && p.includes('src/Domain') && p.includes('src/domain')),
      dirCollision.join('\n'));

    const indexDrift = auditTrackedPaths(dir, ['src/Alpha.ts']);
    assert.ok(indexDrift.some(p => p.includes('tracked path casing differs from disk')),
      indexDrift.join('\n'));

    const nonPortable = auditTrackedPaths(dir, ['src\\bad.ts', 'docs/CON.txt', 'docs/trailing.md ', 'docs/dot.']);
    assert.ok(nonPortable.some(p => p.includes('backslash')));
    assert.ok(nonPortable.some(p => p.includes('Windows-reserved')));
    assert.ok(nonPortable.some(p => p.includes('trailing space or dot') && p.includes('trailing.md ')));
    assert.ok(nonPortable.some(p => p.includes('trailing space or dot') && p.includes('dot.')));
  });
});

test('negative fixture: detects wrong-case TS/React imports, Vite root-relative refs, query/fragments, directory URLs and lexer edge cases', () => {
  withFixture({
    'public/assets/palette.json': '{}',
    'public/textures/rocky.svg': '<svg/>',
    'src/domain/helperModule.ts': 'export const x = 1;\n',
    'src/ui/App.tsx': [
      "import {\n  x\n} from " + "'../domain/HelperModule.ts?raw';",
      "const lazy = () => import('/src/Domain/helperModule.ts#part');",
      "const url = new URL('../domain/HELPERMODULE.ts?v=1', import.meta.url);",
      "const dirUrl = new URL('../Domain/', import.meta.url);",
      "const fileAsDir = new URL('../domain/helperModule.ts/', import.meta.url);",
      "import '../domain\\\\helperModule.ts';",
      'const re = /[\'"]/g;',
      "const afterRegexAsset = '/assets/Palette.json?v=2#frag';",
      'const tmpl = `a ${`b ${"/textures/Rocky.svg?v=3"}`} c`;',
      'void x; void lazy; void url; void dirUrl; void fileAsDir; void re; void afterRegexAsset; void tmpl;'
    ].join('\n')
  }, dir => {
    const result = auditPathCasing(dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(p => p.includes('HelperModule.ts?raw') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('/src/Domain/helperModule.ts#part') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('HELPERMODULE.ts?v=1') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('../Domain/') && p.includes('directory casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('helperModule.ts/') && p.includes('not a directory')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('backslash separator')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('/assets/Palette.json?v=2#frag') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('/textures/Rocky.svg?v=3') && p.includes('casing mismatch')), result.problems.join('\n'));
  });
});

test('negative fixture: detects wrong-case runtime textures, non-texture assets, HTML, CSS, Rust raw strings, Tauri config and manifests', () => {
  withFixture({
    'LICENSE': 'Proprietary\n',
    'index.html': '<script type="module" src="/src/Main.tsx?v=1"></script>\n',
    'public/textures/rocky.svg': '<svg/>\n',
    'public/shaders/sky.glsl': '// glsl\n',
    'src/main.tsx': "export const tex = '/textures/Rocky.svg#frag'; export const sh = '/shaders/Sky.glsl?v=1';\n",
    'src/ui/app.css': ".bg { background: url('/textures/ROCKY.svg?v=1#top'); }\n",
    'src-tauri/Cargo.toml': '[package]\nname = "x"\nlicense-file = "../license"\n',
    'src-tauri/tauri.conf.json': '{"bundle":{"icon":["icons/Icon.png"]}}\n',
    'src-tauri/icons/icon.png': 'png',
    'src-tauri/src/main.rs': 'mod DataStorage;\nconst _L: &str = include_str!(r#"../../License"#);\n',
    'src-tauri/src/data_storage.rs': 'pub fn ok() {}\n',
    'public/textures/m3-library/manifest.json': '{"materials":[{"filename":"Tile_A.png"}]}\n',
    'public/textures/m3-library/tile_a.png': 'png'
  }, dir => {
    const result = auditPathCasing(dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(p => p.includes('index.html') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('/textures/Rocky.svg#frag') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('/shaders/Sky.glsl?v=1') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('app.css') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('Cargo.toml') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('tauri.conf.json') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('main.rs') && p.includes('License') && p.includes('casing mismatch')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('mod DataStorage')), result.problems.join('\n'));
    assert.ok(result.problems.some(p => p.includes('manifest.json') && p.includes('casing mismatch')), result.problems.join('\n'));
  });
});

test('negative fixture: existsSync negative test still fails when a wrong-case file exists on disk', () => {
  withFixture({
    'src/domain/gasMotion.ts': 'export {};\n',
    'tests/check.test.ts': "import { existsSync } from 'node:fs';\nvoid existsSync(new URL('../src/domain/GasMotion.ts', import.meta.url));\n"
  }, dir => {
    const result = auditPathCasing(dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(p => p.includes('GasMotion.ts') && p.includes('casing mismatch')), result.problems.join('\n'));
  });
});

test('regression fixture: root-relative extensionless directory import detects wrong-case index filename', () => {
  withFixture({
    'src/goodWidget/index.ts': 'export const ok = 1;\n',
    'src/badWidget/Index.ts': 'export const bad = 1;\n',
    'src/main.tsx': "import { ok } from '/src/goodWidget';\nimport { bad } from '/src/badWidget';\nvoid ok; void bad;\n"
  }, dir => {
    const result = auditPathCasing(dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(p => p.includes('/src/badWidget') && p.includes('casing mismatch') && p.includes('src/badWidget/Index.ts')),
      result.problems.join('\n'));
    assert.ok(!result.problems.some(p => p.includes('/src/goodWidget')), result.problems.join('\n'));
  });
});
