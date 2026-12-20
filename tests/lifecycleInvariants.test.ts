import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * M5 Package F: static resource-lifecycle invariants (cheap guards that make
 * leaks visible in review; runtime behaviour is covered by the native
 * Package E resilience suite: context loss, failed loads, soak).
 */
const sources = new Map<string, string>();
const scan = (dir: string) => {
  for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
    const path = dir + entry.name;
    if (entry.isDirectory()) scan(path + '/');
    else if (/\.(ts|tsx)$/.test(entry.name)) sources.set(path.replace('../src/', ''), readFileSync(new URL(path, import.meta.url), 'utf8'));
  }
};
scan('../src/');

test('Web Workers are created only by their bounded resource owners', () => {
  const creators = [...sources].filter(([, text]) => /new Worker\(/.test(text)).map(([path]) => path).sort();
  assert.deepEqual(creators, [
    'data/nebulae/nebulaClientFactory.ts',
    'rendering/gasTextureCache.ts', 'rendering/skyInputs.ts', 'rendering/stellarTextureCache.ts',
    'rendering/terrestrialPersistence.ts', 'rendering/terrestrialTextureCache.ts'
  ]);
  // Package B-R: the Galactic sky input worker is ONE persistent worker,
  // terminated when idle (never one per request).
  const sky = sources.get('rendering/skyInputs.ts')!;
  assert.equal((sky.match(/new Worker\(/g) ?? []).length, 1);
  assert.match(sky, /let worker: Worker \| null = null/);
  assert.match(sky, /setTimeout\(\(\) => \{ idleTimer = null; if \(!posted && !queue\.length\) stopWorker\(\); \}, SKY_INPUT_IDLE_MS\)/);
  // The persistent material cache has one reader and one writer independent of synthesis.
  const persistence = sources.get('rendering/terrestrialPersistence.ts')!;
  assert.equal((persistence.match(/new Worker\(/g) ?? []).length, 1);
  assert.match(persistence, /const channels: Partial<Record<'read' \| 'write', Channel>>/);
  assert.match(persistence, /const existing = channels\[kind\];\s*if \(existing\) return existing/);
  assert.match(persistence, /channel\.worker\.terminate\(\)/);
  assert.match(persistence, /writer\.uploaded >= writerLifetimeBytes\) disconnect\('write', writer\)/);
  // Bake workers are spawned only through the shared scheduler (bounded,
  // prioritised, deduplicated, reused; ADR-0037), never ad hoc.
  for (const cache of ['gasTextureCache.ts', 'stellarTextureCache.ts', 'terrestrialTextureCache.ts']) {
    const text = sources.get('rendering/' + cache)!;
    assert.match(text, /scheduleBake[<(]/, cache + ' uses scheduleBake');
    assert.match(text, /spawn(?::|\s*=|\s*\()/, cache + ' gives the scheduler a spawn function');
  }
});

test('effect-owning modules remove every listener they add', () => {
  // Intentional, documented exceptions:
  // - bakeScheduler.ts: page-lifetime focus/visibility listeners of a module
  //   singleton, and a { once: true } abort listener per job signal;
  // - gas/stellarMaterial.ts: re-attach 'dispose' after disposing the
  //   placeholder storage of the same live texture.
  const exempt = new Set(['rendering/bakeScheduler.ts', 'rendering/gasMaterial.ts', 'rendering/stellarMaterial.ts']);
  const count = (text: string, verb: string) => {
    const out = new Map<string, number>();
    for (const m of text.matchAll(new RegExp(`\\.${verb}\\('([\\w-]+)'`, 'g'))) out.set(m[1], (out.get(m[1]) ?? 0) + 1);
    return out;
  };
  for (const [path, text] of sources) {
    if (exempt.has(path) || !text.includes('addEventListener(')) continue;
    const added = count(text, 'addEventListener'), removed = count(text, 'removeEventListener');
    for (const [event, n] of added) assert.equal(removed.get(event) ?? 0, n, `${path}: '${event}' listeners added ${n}x, removed ${removed.get(event) ?? 0}x`);
  }
});

test('render loops are cancelled on teardown', () => {
  for (const path of ['rendering/OrreryScene.tsx', 'rendering/BodyPreview3D.tsx']) {
    const text = sources.get(path)!;
    assert.match(text, /cancelAnimationFrame\(/, path);
    assert.match(text, /disposed = true/, path + ' marks its loop disposed');
  }
});
