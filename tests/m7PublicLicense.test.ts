import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { noticesText } from '../scripts/m6/dependency-licenses.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name: string) => readFileSync(path.join(root, name), 'utf8');

test('curated public source uses canonical GPL-3.0-only and never private Alpha licence', () => {
  const licence = read('LICENSE');
  const npm = JSON.parse(read('package.json'));
  const cargo = read('src-tauri/Cargo.toml');
  assert.ok(licence.startsWith('GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007'));
  assert.match(licence, /TERMS AND CONDITIONS/);
  assert.ok(licence.length > 30000, 'complete GPLv3 text required');
  assert.equal(npm.license, 'GPL-3.0-only');
  assert.match(cargo, /^license = "GPL-3\.0-only"$/m);
  assert.doesNotMatch(cargo, /^license-file\s*=/m);
  assert.match(read('README.md'), /GPL-3\.0-only/);
});

test('public rights and credits are documented without relicensing third-party content', () => {
  const third = read('THIRD-PARTY.md');
  const requirements = read('docs/product/requirements.md');
  const catalogue = JSON.parse(read('src/data/nebulae/edastro-nebulae.v1.json'));
  for (const marker of ['Fab Standard License', '30 processed', '29 processed',
    'EDAstro', 'CMDR Orvidius', 'CMDR Marx', 'EDDiscovery',
    'EliteDangerousCore', 'Apache License 2.0', 'Frontier Developments']) {
    assert.ok(third.includes(marker), 'Missing public credit: ' + marker);
  }
  assert.ok(requirements.includes('30 approved processed'));
  assert.ok(existsSync(path.join(root,'public/textures/m3-preview/manifest.json')));
  assert.ok(existsSync(path.join(root,'public/textures/m3-library/manifest.json')));
  assert.equal(catalogue.rows?.length ?? 0, 5875);
  assert.match(catalogue.permission, /public Orbitographer Git source repository/);
  assert.doesNotMatch(third, /public Git (?:rights unresolved|permission pending)|pending owner (?:selection|approval)/i);
});

test('actual generated Beta notices embed full GPLv3 text and source credits', () => {
  const notice = noticesText([]);
  const licence = read('LICENSE');
  assert.match(notice, /THIRD-PARTY NOTICES \(public Beta\)/);
  assert.ok(notice.includes(licence.trim()), 'complete GPLv3 must be embedded in the installer notices');
  assert.ok(notice.includes('EDDiscovery / EliteDangerousCore'));
  assert.ok(notice.includes('EDAstro, CMDR Orvidius and CMDR Marx'));
  assert.ok(notice.includes('Quixel Megascans'));
  assert.doesNotMatch(notice, /components of this private Alpha remain proprietary|Private tester terms/);
});

test('public installer notices provide GPLv3 full text while keeping third-party notices', () => {
  const generator = read('scripts/m6/dependency-licenses.mjs');
  assert.match(generator, /THIRD-PARTY NOTICES \(public Beta\)/);
  assert.doesNotMatch(generator, /private Alpha remain proprietary|Private tester terms are supplied/);
  assert.match(generator, /PART 4 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE/);
  assert.match(generator, /path\.join\(repoRoot, 'LICENSE'\)/);
  assert.match(generator, /MPL-2\.0 covered-source access/);
});
