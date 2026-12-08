import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RecordHolder } from '../src/domain/galacticRecords.ts';
import {
  LeaderboardStore, MAX_CONCURRENT_PAGES, PagePlanner, RETRY_DELAYS_MS, leaderboardKey, type PageResponse
} from '../src/domain/recordPages.ts';

/**
 * Issue #162 independent-review remediation (F01/F02): visible leaderboard
 * rows come from one record generation, obsolete responses never contaminate
 * the population, and page requests are bounded with backoff and manual retry.
 */
const PAGE = 100;
const POP = leaderboardKey({ metric: 'world_temperature', scope: 'all', planetClass: null, ascending: false });
const OTHER = leaderboardKey({ metric: 'world_radius', scope: 'all', planetClass: null, ascending: false });

/** A ranked page whose rows are tagged with the generation they came from. */
function page(generation: number, number: number, total = 300, ranks?: number[]): PageResponse {
  const entries: RecordHolder[] = Array.from({ length: Math.max(0, Math.min(PAGE, total - number * PAGE)) }, (_, i) => {
    const index = number * PAGE + i;
    return {
      systemAddress: (18446744073709551000n + BigInt(index)).toString(), systemName: 'S' + index, bodyId: index,
      bodyName: 'g' + generation, bodyScanned: true, value: 1000 - index, bodyScope: 'planet', planetClass: null,
      rank: ranks?.[i] ?? index + 1, tied: false
    };
  });
  return { generation, total, entries };
}
const generationsOnScreen = (store: LeaderboardStore, pages: number[]) =>
  new Set(pages.flatMap(p => Array.from({ length: PAGE }, (_, i) => store.row(p * PAGE + i)?.bodyName).filter(Boolean)));

test('F01: a revision with several visible pages replaces them atomically', () => {
  const store = new LeaderboardStore();
  store.setPopulation(POP);
  const wanted = [0, 1];
  let epoch = store.currentEpoch;
  assert.equal(store.accept(POP, epoch, 0, page(1, 0), wanted), 'stored');
  assert.equal(store.accept(POP, epoch, 1, page(1, 1), wanted), 'stored');
  assert.deepEqual([...generationsOnScreen(store, wanted)], ['g1']);
  store.refresh(); // journal update: new catalog revision
  epoch = store.currentEpoch;
  assert.ok(store.refreshing);
  assert.deepEqual(store.missing(wanted), [0, 1], 'every visible page is re-read');
  assert.equal(store.accept(POP, epoch, 0, page(2, 0, 301), wanted), 'stored');
  assert.deepEqual([...generationsOnScreen(store, wanted)], ['g1'], 'old rows stay until the new set is complete');
  assert.equal(store.total(), 300);
  assert.equal(store.accept(POP, epoch, 1, page(2, 1, 301), wanted), 'swapped');
  assert.deepEqual([...generationsOnScreen(store, wanted)], ['g2'], 'never a mixture');
  assert.equal(store.total(), 301);
  assert.equal(store.generation, 2);
});

test('F01/F03: a commit between page requests never mixes generations on screen', () => {
  const store = new LeaderboardStore();
  store.setPopulation(POP);
  const wanted = [0, 1];
  const epoch = store.currentEpoch;
  store.accept(POP, epoch, 0, page(5, 0), wanted);
  // Page 1 was read after a journal commit (generation 6) but before App noticed.
  assert.equal(store.accept(POP, epoch, 1, page(6, 1), wanted), 'stored');
  assert.equal(store.row(150), undefined, 'the newer page is not shown beside generation 5');
  assert.equal(store.row(10)?.bodyName, 'g5');
  assert.deepEqual(store.missing(wanted), [0], 'page 0 is re-read for generation 6');
  assert.equal(store.accept(POP, epoch, 0, page(6, 0), wanted), 'swapped');
  assert.deepEqual([...generationsOnScreen(store, wanted)], ['g6']);
});

test('F01: obsolete responses (old epoch, older generation, other population) are ignored', () => {
  const store = new LeaderboardStore();
  store.setPopulation(POP);
  const wanted = [0];
  const before = store.currentEpoch;
  store.accept(POP, before, 0, page(3, 0), wanted);
  store.refresh();
  assert.equal(store.accept(POP, before, 0, page(3, 0), wanted), 'stale', 'a request started before the refresh cannot fill it');
  assert.equal(store.accept(OTHER, store.currentEpoch, 0, page(4, 0), wanted), 'stale');
  assert.equal(store.accept(POP, store.currentEpoch, 0, page(4, 0), wanted), 'swapped');
  assert.equal(store.accept(POP, store.currentEpoch, 0, page(2, 0), wanted), 'older');
  assert.equal(store.row(0)?.bodyName, 'g4');
  // A filter change clears everything; late responses for the old filter are stale.
  assert.ok(store.setPopulation(OTHER));
  assert.equal(store.total(), null);
  assert.equal(store.accept(POP, store.currentEpoch, 0, page(4, 0), wanted), 'stale');
});

test('F01: ties crossing a page boundary keep the native full-population ranks', () => {
  const store = new LeaderboardStore();
  store.setPopulation(POP);
  const wanted = [0, 1];
  const ranks0 = Array.from({ length: PAGE }, (_, i) => (i >= 98 ? 99 : i + 1));
  const ranks1 = Array.from({ length: PAGE }, (_, i) => (i < 3 ? 99 : 101 + i));
  store.accept(POP, store.currentEpoch, 0, page(1, 0, 300, ranks0), wanted);
  store.accept(POP, store.currentEpoch, 1, page(1, 1, 300, ranks1), wanted);
  assert.deepEqual([98, 99, 100, 101, 102, 103].map(i => store.row(i)?.rank), [99, 99, 99, 99, 99, 104]);
});

test('F01: memory stays bounded and visible pages are never evicted', () => {
  const store = new LeaderboardStore(3);
  store.setPopulation(POP);
  for (let p = 0; p < 10; p++) store.accept(POP, store.currentEpoch, p, page(1, p, 2000), [9]);
  assert.ok(store.row(950), 'the wanted page is kept');
  assert.equal([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(p => store.row(p * PAGE)).length, 3);
});

test('F02: at most two requests are outstanding until they actually settle', () => {
  const planner = new PagePlanner();
  const first = planner.plan(POP, 1, [0, 1, 2, 3], 0);
  assert.deepEqual(first, [0, 1]);
  const tokens = first.map(p => planner.start(POP, 1, p));
  assert.deepEqual(planner.plan(POP, 1, [2, 3], 0), [], 'capacity used');
  // Rapid filter changes do not forget running requests.
  for (let i = 0; i < 20; i++) assert.deepEqual(planner.plan('filter' + i, 1, [0, 1, 2], 0), []);
  assert.equal(planner.active, MAX_CONCURRENT_PAGES);
  planner.finish(tokens[0], true, 0);
  assert.deepEqual(planner.plan(OTHER, 1, [0, 1], 0), [0], 'one slot freed');
  // The same page of the same population and epoch is never requested twice at once.
  const t = planner.start(OTHER, 1, 0);
  planner.finish(tokens[1], true, 0);
  assert.deepEqual(planner.plan(OTHER, 1, [0, 1], 0), [1]);
  planner.finish(t, true, 0);
});

test('F02: transient failures back off; persistent failures stop for a manual retry', () => {
  const planner = new PagePlanner();
  let now = 1000;
  const fail = () => { const [p] = planner.plan(POP, 1, [0], now); assert.equal(p, 0); planner.finish(planner.start(POP, 1, 0), false, now); };
  fail();
  assert.deepEqual(planner.plan(POP, 1, [0], now), [], 'no immediate re-request');
  assert.equal(planner.nextRetryAt(POP, [0], now), now + RETRY_DELAYS_MS[0]);
  now += RETRY_DELAYS_MS[0];
  // Transient: the retry succeeds and the failure history is cleared.
  planner.finish(planner.start(POP, 1, planner.plan(POP, 1, [0], now)[0]), true, now);
  assert.equal(planner.exhausted(POP, [0]), false);
  // Persistent: one attempt plus three delayed retries, then nothing.
  let attempts = 0;
  for (let i = 0; i < 10; i++) {
    const planned = planner.plan(POP, 1, [0], now);
    if (planned.length) { attempts++; planner.finish(planner.start(POP, 1, 0), false, now); }
    now += 10_000;
  }
  assert.equal(attempts, 1 + RETRY_DELAYS_MS.length, 'bounded attempts');
  assert.ok(planner.exhausted(POP, [0]));
  assert.equal(planner.nextRetryAt(POP, [0], now), null);
  planner.resetFailures(); // manual Retry
  assert.deepEqual(planner.plan(POP, 1, [0], now), [0]);
});

test('F01-F03: randomized commits, revisions, filter changes and failures never mix generations', () => {
  // Deterministic pseudo-random interleaving of a fake backend.
  let seed = 162;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let run = 0; run < 40; run++) {
    const store = new LeaderboardStore(6);
    const planner = new PagePlanner();
    let generation = 1, now = 0, maxActive = 0, population = POP;
    store.setPopulation(population);
    let wanted = [0, 1];
    const queue: { token: number; pop: string; epoch: number; page: number; gen: number; fails: boolean }[] = [];
    for (let step = 0; step < 300; step++) {
      const roll = random();
      if (roll < 0.08) generation++;                                   // journal commit
      else if (roll < 0.12) { generation++; store.refresh(); }         // commit noticed (revision)
      else if (roll < 0.15) { population = population === POP ? OTHER : POP; if (store.setPopulation(population)) planner.resetFailures(); }
      else if (roll < 0.2) wanted = [Math.floor(random() * 4), Math.floor(random() * 4) + 1].sort();
      for (const p of planner.plan(store.key, store.currentEpoch, store.missing(wanted), now)) {
        // The read snapshot is taken when the request runs (now).
        queue.push({ token: planner.start(store.key, store.currentEpoch, p), pop: store.key, epoch: store.currentEpoch, page: p, gen: generation, fails: random() < 0.1 });
      }
      maxActive = Math.max(maxActive, planner.active);
      if (queue.length && random() < 0.7) {
        const done = queue.splice(Math.floor(random() * queue.length), 1)[0];
        if (done.fails) planner.finish(done.token, false, now);
        else planner.finish(done.token, store.accept(done.pop, done.epoch, done.page, page(done.gen, done.page, 600), wanted) !== 'older', now);
      }
      const shown = generationsOnScreen(store, [0, 1, 2, 3, 4, 5]);
      assert.ok(shown.size <= 1, 'run ' + run + ' step ' + step + ': ' + [...shown].join(','));
      if (store.generation !== null && shown.size === 1) assert.equal([...shown][0], 'g' + store.generation);
      now += 100;
    }
    assert.ok(maxActive <= MAX_CONCURRENT_PAGES, 'run ' + run + ' concurrency ' + maxActive);
  }
});

test('the leaderboard component uses the generation-aware store, bounded planner and manual retry', () => {
  const view = readFileSync(new URL('../src/ui/RecordLeaderboard.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(view, /previous\.current\?\.cache|inflight\.current\.clear\(\)/, 'no per-row fallback, no forgotten requests');
  // F04: all request state lives in the controller (tests/leaderboardController.test.ts).
  assert.match(view, /const rowAt = \(index: number\): RecordHolder \| undefined => current \? board\.store\.row\(index\) : undefined;/);
  assert.match(view, /board\.setQuery\(\{ metric, scope, planetClass, ascending \}\);/);
  assert.match(view, /className="text-button records-retry" onClick=\{\(\) => board\.retry\(\)\}>Retry<\/button>/);
  assert.match(view, /board\.refresh\(\);/);
  const controller = readFileSync(new URL('../src/ui/leaderboardController.ts', import.meta.url), 'utf8');
  assert.match(controller, /this\.planner\.finish\(token, outcome !== 'older', this\.clock\.now\(\), current\(\)\)/);
  assert.match(controller, /const \{ metric, scope, planetClass, ascending \} = context\.query;/);
  const service = readFileSync(new URL('../src/services/catalog.ts', import.meta.url), 'utf8');
  assert.match(service, /generation: 0, entries: \[\]/);
  const records = readFileSync(new URL('../src-tauri/src/records.rs', import.meta.url), 'utf8');
  assert.match(records, /transaction_with_behavior\(TransactionBehavior::Deferred\)/);
  assert.match(records, /pub fn badges\([^\n]+\) -> Result<Vec<BodyRecordBadge>, String> \{[\s\S]*?read_snapshot\(path, \|conn\| badges_in\(conn, address, mode\)/);
});
