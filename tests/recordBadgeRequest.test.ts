import test from 'node:test';
import assert from 'node:assert/strict';
import { beginBadgeRequest, visibleBadges } from '../src/ui/recordBadgeRequest.ts';
import type { BodyRecordBadge } from '../src/domain/galacticRecords.ts';
import { primaryBadge, sortBadges } from '../src/domain/recordPages.ts';

const address = '18446744073709551613';
const shared = { bodyId: 7, metric: 'world_temperature', rank: 1, value: 120, tied: true };
const unique = { bodyId: 7, metric: 'world_radius', rank: 3, value: 2, tied: false };

function deferredRows() {
  let resolve!: (rows: BodyRecordBadge[]) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<BodyRecordBadge[]>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  const calls: { address: string; mode: string; deferred: ReturnType<typeof deferredRows> }[] = [];
  const load = (address: string, mode: string) => {
    const deferred = deferredRows();
    calls.push({ address, mode, deferred });
    return deferred.promise;
  };
  let result: Parameters<typeof visibleBadges>[1] = null;
  return {
    calls,
    start: (request: Parameters<typeof beginBadgeRequest>[0]) => beginBadgeRequest(request, load, value => { result = value; }),
    visible: (request: Parameters<typeof visibleBadges>[0]) => visibleBadges(request, result),
  };
}

test('mode changes replace both primary and additional achievements and Off never loads', async () => {
  const badges = harness();
  const all = { address, mode: 'all', revision: 1 } as const;
  const stop = badges.start(all);
  assert.equal(badges.calls[0].address, address);
  badges.calls[0].deferred.resolve([unique, shared]);
  await Promise.resolve();
  assert.equal(primaryBadge(badges.visible(all)), shared);
  assert.equal(sortBadges(badges.visible(all)).length - 1, 1);

  const only = { ...all, mode: 'unique' } as const;
  assert.deepEqual(badges.visible(only), [], 'old badges disappear before the effect loads the new mode');
  stop?.();
  const stopOnly = badges.start(only);
  assert.equal(badges.calls[1].mode, 'unique');
  badges.calls[1].deferred.resolve([unique]);
  await Promise.resolve();
  assert.equal(primaryBadge(badges.visible(only)), unique);
  assert.equal(sortBadges(badges.visible(only)).length - 1, 0);

  stopOnly?.();
  const off = { ...all, mode: 'off' } as const;
  badges.start(off);
  badges.start({ ...all, address: null });
  assert.deepEqual(badges.visible(off), []);
  assert.equal(badges.calls.length, 2);
});

test('late system, revision and mode results cannot replace the current badges', async () => {
  const badges = harness();
  const first = { address, mode: 'notable', revision: 1 } as const;
  const next = { ...first, address: '18446744073709551612' };
  const revised = { ...next, revision: 2 };
  const returned = { ...first, revision: 2 };
  const changedMode = { ...returned, mode: 'all' } as const;
  const last = { ...returned };
  for (const request of [first, next, revised, returned, changedMode]) badges.start(request)?.();
  badges.start(last);
  badges.calls[5].deferred.resolve([unique]);
  await Promise.resolve();
  for (const [index, call] of badges.calls.slice(0, 5).entries()) {
    if (index % 2) call.deferred.reject(new Error('obsolete'));
    else call.deferred.resolve([shared]);
  }
  await Promise.resolve();
  assert.deepEqual(badges.visible(last), [unique]);
  assert.deepEqual(badges.visible({ ...last }), [], 'an identical request key can belong to a later lifetime');
});

test('Strict Mode cleanup fences the first setup even when the request identity is reused', async () => {
  const badges = harness();
  const request = { address, mode: 'notable', revision: 1 } as const;
  badges.start(request)?.();
  badges.start(request);
  badges.calls[1].deferred.resolve([unique]);
  await Promise.resolve();
  badges.calls[0].deferred.resolve([shared]);
  await Promise.resolve();
  assert.deepEqual(badges.visible(request), [unique]);
});
