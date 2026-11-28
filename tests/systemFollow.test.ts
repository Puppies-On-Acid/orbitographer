import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldFollowJournalSystem } from '../src/domain/systemFollow.ts';

import { SystemNavigation } from '../src/domain/systemNavigation.ts';

test('manual historical browsing pauses viewer following but not journal imports', () => {
  const current = '18446744073709551610';
  const old = '9007199254740993';
  assert.equal(shouldFollowJournalSystem(true, current, old), false);
  // CURRENT SYSTEM clears manual selection; a six-second refresh may now
  // switch to the journal's latest known exact 64-bit address.
  assert.equal(shouldFollowJournalSystem(false, current, old), true);
  assert.equal(shouldFollowJournalSystem(false, current, current), false);
});

test('missing journal location never becomes an invented system address', () => {
  assert.equal(shouldFollowJournalSystem(false, null, 'demo'), false);
  assert.equal(shouldFollowJournalSystem(false, '', 'demo'), false);
  assert.equal(shouldFollowJournalSystem(true, null, 'demo'), false);
});


function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('navigation commits only its latest intent, even when an earlier address matches', async () => {
  const navigation = new SystemNavigation<{ address: string; bodyId: number }>();
  let displayed = { address: 'old', bodyId: 0 };
  let following = true;
  async function select(address: string, load: () => Promise<typeof displayed>, follow = false) {
    const request = navigation.request(address, load);
    try {
      const next = await request.result;
      if (!navigation.isCurrent(request.revision)) return null;
      displayed = next;
      following = follow;
      return next;
    } catch (error) {
      if (navigation.isCurrent(request.revision)) throw error;
      return null;
    } finally {
      navigation.settle(request.revision);
    }
  }
  const oldA = deferred<typeof displayed>(), b = deferred<typeof displayed>(), newA = deferred<typeof displayed>();
  const a1 = select('A', () => oldA.promise, true);
  const b1 = select('B', () => b.promise);
  const a2 = select('A', () => newA.promise);
  const selectedRecord = select('A', () => { throw new Error('duplicate IPC read'); });
  oldA.resolve({ address: 'A', bodyId: 1 });
  assert.equal(await a1, null);
  assert.ok(navigation.busy);
  assert.deepEqual(displayed, { address: 'old', bodyId: 0 });
  newA.resolve({ address: 'A', bodyId: 3 });
  assert.equal(await a2, null);
  assert.deepEqual(await selectedRecord, { address: 'A', bodyId: 3 });
  b.reject(new Error('stale B failure'));
  assert.equal(await b1, null);
  assert.deepEqual(displayed, { address: 'A', bodyId: 3 });
  assert.equal(following, false);

  const failed = deferred<typeof displayed>();
  const failing = select('C', () => failed.promise);
  failed.reject(new Error('current failure'));
  await assert.rejects(failing, /current failure/);
  assert.deepEqual(displayed, { address: 'A', bodyId: 3 });
  assert.equal(following, false);

  const afterConnectionChange = deferred<typeof displayed>();
  const stale = select('D', () => afterConnectionChange.promise, true);
  navigation.invalidate();
  afterConnectionChange.resolve({ address: 'D', bodyId: 4 });
  assert.equal(await stale, null);
  assert.equal(navigation.busy, false);
  assert.deepEqual(displayed, { address: 'A', bodyId: 3 });
});
