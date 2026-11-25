import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldFollowJournalSystem } from '../src/domain/systemFollow.ts';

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
