import test from 'node:test';
import assert from 'node:assert/strict';
import type { RecordHolder, RecordLeaderboard, RecordPosition } from '../src/domain/galacticRecords.ts';
import { RETRY_DELAYS_MS } from '../src/domain/recordPages.ts';
import { LeaderboardController, type ControllerClock, type LeaderboardQuery } from '../src/ui/leaderboardController.ts';

/**
 * Issue #162 F04: controller-level asynchronous regression tests. The fake
 * backend records the exact parameters of every request and resolves or
 * rejects them on demand; a manual clock drives retry timers.
 */
type Call = { metric: string; scope: string; planetClass: string | null; ascending: boolean; offset: number;
  resolve: (r: RecordLeaderboard) => void; reject: (e: unknown) => void };
function harness() {
  const calls: Call[] = [];
  const positions: { metric: string; systemAddress: string; bodyId: number;
    resolve: (position: RecordPosition) => void; reject: (cause: unknown) => void }[] = [];
  const timers: { at: number; run: () => void; id: number }[] = [];
  let now = 0, nextId = 1, changes = 0;
  const clock: ControllerClock = {
    now: () => now,
    setTimeout: (run, ms) => { const id = nextId++; timers.push({ at: now + ms, run, id }); return id; },
    clearTimeout: handle => { const i = timers.findIndex(t => t.id === handle); if (i >= 0) timers.splice(i, 1); }
  };
  const controller = new LeaderboardController((metric, scope, planetClass, ascending, offset) =>
    new Promise<RecordLeaderboard>((resolve, reject) => { calls.push({ metric, scope, planetClass, ascending, offset, resolve, reject }); }),
  () => { changes++; }, clock, (metric, _scope, _class, _ascending, systemAddress, bodyId) =>
    new Promise((resolve, reject) => positions.push({ metric, systemAddress, bodyId, resolve, reject })));
  const advance = async (ms: number) => {
    now += ms;
    for (const t of timers.filter(t => t.at <= now)) { timers.splice(timers.indexOf(t), 1); t.run(); }
    await flush();
  };
  return { controller, calls, positions, timers, advance, get changes() { return changes; } };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function page(metric: string, generation: number, offset: number, total = 300): RecordLeaderboard {
  const entries: RecordHolder[] = Array.from({ length: Math.min(100, total - offset) }, (_, i) => ({
    systemAddress: String(9007199254740993n + BigInt(offset + i)), systemName: metric, bodyId: offset + i,
    bodyName: metric + '@g' + generation, bodyScanned: true, value: 1000 - offset - i, bodyScope: 'planet',
    planetClass: null, rank: offset + i + 1, tied: false
  }));
  return { metric, qualifyingBodies: total, offset, generation, entries };
}
const A: LeaderboardQuery = { metric: 'world_temperature', scope: 'all', planetClass: null, ascending: false };
const B: LeaderboardQuery = { metric: 'world_radius', scope: 'moon', planetClass: 'Icy body', ascending: true };

test('F04: an obsolete completion pumps the NEW filter with the new parameters', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0, 1]);
  assert.equal(h.calls.length, 2, 'two A requests outstanding');
  assert.ok(h.calls.every(c => c.metric === A.metric));
  // Rapid filter change while both A requests are still running.
  h.controller.setQuery(B);
  h.controller.setWanted([0, 1]);
  assert.equal(h.calls.length, 2, 'no capacity: the running A requests still count');
  // The obsolete A completion schedules follow-up work...
  h.calls[0].resolve(page(A.metric, 1, 0));
  await flush();
  assert.equal(h.calls.length, 3);
  // ...which must carry B's parameters, never A's under B's population key.
  assert.deepEqual([h.calls[2].metric, h.calls[2].scope, h.calls[2].planetClass, h.calls[2].ascending, h.calls[2].offset],
    [B.metric, B.scope, B.planetClass, B.ascending, 0]);
  assert.equal(h.controller.store.row(0), undefined, 'the A rows never enter the B population');
  // The other obsolete A request FAILS: no error, failure or retry for B.
  h.calls[1].reject(new Error('A failed'));
  await flush();
  assert.equal(h.controller.error, null);
  assert.equal(h.controller.exhausted(), false);
  assert.equal(h.timers.length, 0, 'no retry timer from an obsolete failure');
  assert.deepEqual([h.calls[3].metric, h.calls[3].offset], [B.metric, 100]);
  h.calls[2].resolve(page(B.metric, 1, 0));
  h.calls[3].resolve(page(B.metric, 1, 100));
  await flush();
  assert.equal(h.controller.store.row(0)?.bodyName, B.metric + '@g1');
  assert.equal(h.controller.store.row(150)?.bodyName, B.metric + '@g1');
  assert.ok(h.calls.every(c => c.metric === A.metric ? c.offset <= 100 && c.scope === A.scope : c.scope === B.scope && c.ascending === B.ascending),
    'every request carried one consistent parameter set');
});

test('F04: a retry timer armed for one filter fires for the current filter only', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.calls[0].reject(new Error('transient'));
  await flush();
  assert.equal(h.timers.length, 1, 'backoff timer armed for A');
  assert.match(h.controller.error ?? '', /transient/);
  h.controller.setQuery(B); // cancels A's timer
  assert.equal(h.timers.length, 0);
  h.controller.setWanted([0]);
  const before = h.calls.length;
  await h.advance(RETRY_DELAYS_MS[0] + 10);
  assert.equal(h.calls.length, before, 'no stale A retry');
  assert.ok(h.calls.slice(1).every(c => c.metric === B.metric));
});

test('F02/F04: persistent failures stop after bounded retries and resume on manual Retry', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    assert.equal(h.calls.length, attempt + 1);
    h.calls[attempt].reject(new Error('down'));
    await flush();
    await h.advance((RETRY_DELAYS_MS[attempt] ?? 0) + 1);
  }
  assert.equal(h.calls.length, 1 + RETRY_DELAYS_MS.length, 'bounded');
  assert.ok(h.controller.exhausted());
  await h.advance(60_000);
  assert.equal(h.calls.length, 1 + RETRY_DELAYS_MS.length, 'nothing more without a manual retry');
  h.controller.retry();
  assert.equal(h.calls.length, 2 + RETRY_DELAYS_MS.length);
  h.calls.at(-1)!.resolve(page(A.metric, 3, 0));
  await flush();
  assert.equal(h.controller.exhausted(), false);
  assert.equal(h.controller.error, null);
  assert.equal(h.controller.store.row(0)?.bodyName, A.metric + '@g3');
});

test('F01/F04: a journal revision with two visible pages swaps atomically; pre-refresh replies are ignored', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0, 1]);
  h.calls[0].resolve(page(A.metric, 1, 0));
  h.calls[1].resolve(page(A.metric, 1, 100));
  await flush();
  // A page request is in flight when the journal update arrives.
  h.controller.setWanted([1, 2]);
  assert.equal(h.calls.length, 3);
  h.controller.refresh();
  // Visible pages 1 and 2 are re-read for the new generation; one slot is
  // still held by the pre-refresh request for page 2.
  assert.equal(h.calls.length, 4);
  h.calls[2].resolve(page(A.metric, 1, 200)); // pre-refresh reply: ignored
  await flush();
  const shown = () => new Set([150, 250].map(i => h.controller.store.row(i)?.bodyName));
  assert.equal(h.controller.store.row(250), undefined, 'the stale page 2 never appears');
  h.calls.slice(3).forEach(c => c.resolve(page(A.metric, 2, c.offset, 310)));
  await flush();
  h.calls.slice(5).forEach(c => c.resolve(page(A.metric, 2, c.offset, 310)));
  await flush();
  assert.deepEqual([...shown()], [A.metric + '@g2'], 'one generation after the swap');
  assert.equal(h.controller.store.total(), 310);
  assert.ok(h.controller.planner.active <= 2);
});

test('F05: setup/cleanup/setup keeps one live controller and ignores obsolete errors', async () => {
  const h = harness();
  const setup = () => { h.controller.resume(); h.controller.setQuery(A); h.controller.setWanted([0]); };
  setup();
  h.controller.dispose(); // React Strict Mode replays this effect on the same instance.
  setup();
  assert.equal(h.calls.length, 2);
  h.calls[1].resolve(page(A.metric, 2, 0));
  await flush();
  h.calls[0].reject(new Error('obsolete dev setup'));
  await flush();
  assert.equal(h.controller.store.generation, 2);
  assert.equal(h.controller.error, null);
  assert.equal(h.timers.length, 0);

  h.controller.refresh();
  h.calls.at(-1)!.reject(new Error('current failure'));
  await flush();
  assert.equal(h.timers.length, 1);
  h.controller.setWanted([0, 1]);
  h.controller.dispose();
  const changes = h.changes;
  h.calls.at(-1)!.resolve(page(A.metric, 3, 100));
  await h.advance(10_000);
  assert.equal(h.changes, changes, 'unmounted UI receives no updates');
  assert.equal(h.timers.length, 0);
  setup();
  h.calls.at(-1)!.resolve(page(A.metric, 3, 0));
  await flush();
  assert.equal(h.controller.store.generation, 3);
});

test('F05: a catalog revision can load after earlier retries were exhausted', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  for (const delay of [...RETRY_DELAYS_MS, 0]) {
    h.calls.at(-1)!.reject(new Error('earlier generation'));
    await flush();
    await h.advance(delay);
  }
  assert.equal(h.controller.exhausted(), true);
  h.controller.refresh();
  assert.equal(h.controller.error, null);
  assert.equal(h.controller.exhausted(), false);
  assert.equal(h.calls.length, RETRY_DELAYS_MS.length + 2);
  h.calls.at(-1)!.resolve(page(A.metric, 2, 0));
  await flush();
  assert.equal(h.controller.store.generation, 2);
});

const target = { systemAddress: '9007199254740994', bodyId: 1, nonce: 1 };
const position = (generation: number, index: number | null): RecordPosition => ({
  generation, index, total: 300, rank: index === null ? null : 1, tied: index !== null
});

test('F06: an intervening journal generation moves an exact holder to a different page within a tie', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.controller.setTarget(target);
  h.positions[0].resolve(position(1, 1));
  await flush();
  h.calls[0].resolve(page(A.metric, 2, 0));
  await flush();
  assert.equal(h.controller.targetResult?.verifiedIndex, null, 'cannot navigate using generation 1');
  h.positions[1].resolve(position(2, 101));
  await flush();
  assert.equal(h.calls[1].offset, 100, 'fetches only the target page beyond the viewport');
  const moved = page(A.metric, 2, 100);
  Object.assign(moved.entries[1], target, { rank: 1, tied: true });
  h.calls[1].resolve(moved);
  await flush();
  assert.equal(h.controller.targetResult?.verifiedIndex, 101);
  assert.equal(h.controller.store.row(101)?.rank, 1);
});

test('F06: rapid filters and badge activations discard old successes and failures', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.controller.setTarget(target);
  h.controller.setQuery(B);
  h.controller.setWanted([0]);
  h.controller.setTarget({ ...target, nonce: 2 });
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  const latest = { ...target, bodyId: 2, systemAddress: '9007199254740995', nonce: 3 };
  h.controller.setTarget(latest);
  assert.equal(h.positions.length, 1, 'only one position lookup can be outstanding');
  h.positions[0].reject(new Error('obsolete lookup'));
  await flush();
  assert.deepEqual(h.positions.slice(1).map(call => [call.metric, call.systemAddress, call.bodyId]),
    [[A.metric, latest.systemAddress, latest.bodyId]]);
  h.calls[0].resolve(page(A.metric, 1, 0));
  h.calls[1].resolve(page(B.metric, 1, 0));
  await flush();
  h.calls[2].resolve(page(A.metric, 2, 0));
  h.positions[1].resolve(position(2, 2));
  await flush();
  assert.equal(h.controller.targetResult?.notice, null);
  assert.equal(h.controller.targetResult?.verifiedIndex, 2);
});

test('F06: a row with the same BodyID but a different exact address is never verified', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.controller.setTarget({ ...target, systemAddress: '9007199254740993' });
  h.calls[0].resolve(page(A.metric, 1, 0));
  for (let attempt = 0; attempt < 3; attempt++) {
    h.positions[attempt].resolve(position(1, 1));
    await flush();
    assert.equal(h.controller.targetResult?.verifiedIndex, null);
  }
  assert.equal(h.positions.length, 3);
  assert.match(h.controller.targetResult?.notice ?? '', /again/);
});

test('F06: missing target is reported only once the leaderboard matches its generation', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.controller.setTarget(target);
  h.positions[0].resolve(position(2, null));
  h.calls[0].resolve(page(A.metric, 1, 0));
  await flush();
  assert.equal(h.controller.targetResult?.notice, null);
  h.calls[1].resolve(page(A.metric, 2, 0));
  await flush();
  assert.match(h.controller.targetResult?.notice ?? '', /no longer in this leaderboard/);
  assert.equal(h.controller.targetResult?.verifiedIndex, null);
});

test('F05/F06: a position error from before a catalog refresh is obsolete', async () => {
  const h = harness();
  h.controller.setQuery(A);
  h.controller.setWanted([0]);
  h.controller.setTarget(target);
  h.controller.refresh();
  h.positions[0].reject(new Error('obsolete position error'));
  await flush();
  assert.equal(h.controller.targetResult?.notice, null);
  h.positions[1].resolve(position(2, 1));
  h.calls[1].resolve(page(A.metric, 2, 0));
  h.calls[0].resolve(page(A.metric, 1, 0));
  await flush();
  assert.equal(h.controller.targetResult?.verifiedIndex, 1);
});
