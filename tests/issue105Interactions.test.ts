import test from 'node:test';
import assert from 'node:assert/strict';
import { causalTransportFrom, collidingWindGeometry, spiralPoints, STREAM_HISTORY_SAMPLES, DISK_MEMORY_ORBITS } from '../src/domain/interactionTransport.ts';

const P = 10 * 86400000, FLIGHT = 0.2;

test('causal stream: onset grows from L1 toward the accretor; material persists and drains after detachment', () => {
  const on = 1_000_000_000, off = on + 3 * P;
  const weight = (t: number) => (t >= on && t < off ? 1 : 0);
  const tau = FLIGHT * P;
  // Shortly after onset only the L1 end carries material.
  const early = causalTransportFrom(weight, P, FLIGHT, on + 0.3 * tau);
  assert.equal(early.stream[0], 1);
  assert.equal(early.stream[STREAM_HISTORY_SAMPLES - 1], 0, 'the head has not yet arrived');
  assert.equal(early.impact, 0);
  // Shortly after detachment the L1 end is empty but launched material is still in transit.
  const late = causalTransportFrom(weight, P, FLIGHT, off + 0.3 * tau);
  assert.equal(late.stream[0], 0, 'no new launches after detachment');
  assert.equal(late.stream[STREAM_HISTORY_SAMPLES - 1], 1, 'material launched before detachment still arrives');
  // After one full flight time the stream has drained completely.
  const drained = causalTransportFrom(weight, P, FLIGHT, off + 1.01 * tau);
  assert.ok(Array.from(drained.stream).every(v => v === 0));
  // The disk remembers arrivals over a bounded viscous time, then fades.
  assert.ok(drained.disk > 0.1, 'disk still bright just after the stream drained');
  const forgotten = causalTransportFrom(weight, P, FLIGHT, off + tau + 5 * DISK_MEMORY_ORBITS * P);
  assert.equal(forgotten.disk, 0);
});

test('causal stream is a pure function of UTC: seek/reverse/pause reproduce exactly', () => {
  const weight = (t: number) => 0.5 + 0.5 * Math.sin(2 * Math.PI * t / P);
  const times = Array.from({ length: 50 }, (_, i) => 1e12 + i * 0.37 * P);
  const forward = times.map(t => Array.from(causalTransportFrom(weight, P, FLIGHT, t).stream));
  const reverse = [...times].reverse().map(t => Array.from(causalTransportFrom(weight, P, FLIGHT, t).stream)).reverse();
  assert.deepEqual(forward, reverse);
});

test('colliding winds: momentum-balance stagnation point and bounded opening angle; no winds, no shock', () => {
  const equal = collidingWindGeometry(1, 1)!;
  assert.ok(Math.abs(equal.stagnationFromStar1 - 0.5) < 1e-12);
  const strong1 = collidingWindGeometry(100, 1)!;
  assert.ok(strong1.stagnationFromStar1 > 0.8, 'the shock wraps the weaker-wind star');
  assert.ok(Math.abs(strong1.stagnationFromStar1 - 1 / (1 + Math.sqrt(0.01))) < 1e-12);
  assert.ok(strong1.halfAngle > 0 && strong1.halfAngle < Math.PI / 2);
  assert.equal(collidingWindGeometry(0, 1), null);
});

test('binary-shaped spiral: Archimedean radius v * age at the emission-time orbital phase', () => {
  const out = new Float32Array(30);
  const n = spiralPoints(5e12, P, t => 2 * Math.PI * t / P, 1, 2, 10, () => 1, out);
  assert.equal(n, 10);
  for (let i = 0; i < n; i++) {
    const age = (i + 0.5) / n * 2 * P;
    assert.ok(Math.abs(Math.hypot(out[i * 3], out[i * 3 + 1]) - age) / age < 1e-5);
  }
});
