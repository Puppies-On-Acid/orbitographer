import test from 'node:test';
import assert from 'node:assert/strict';
import { beltDisplayMapping } from '../src/domain/asteroidBeltPlaceholder.ts';
import type { BeltScaleContext } from '../src/domain/asteroidBeltPlaceholder.ts';
import { ringDisplayMapping } from '../src/domain/displayScale.ts';

// M3 Priority 8: the recorded InnerRad/OuterRad bound the drawn belt EXACTLY
// in all four LOG/REAL distance x EXAG/REAL size combinations.
const family = (metres: number) => 8 + 6 * Math.asinh(metres / 3e10);
const star = (distanceMode: BeltScaleContext['distanceMode'], sizeMode: BeltScaleContext['sizeMode']): BeltScaleContext =>
  ({ hostKind: 'Star', distanceMode, sizeMode, hostDisplayRadius: 2.4, metresPerUnit: 1e10, hostRadiusM: 6e8, familyRadius: family });

test('REAL size keeps physical belt dimensions in both distance modes (unchanged contract)', () => {
  for (const distance of ['logarithmic', 'linear'] as const) {
    const real = beltDisplayMapping(7.3e8, 1.45e9, star(distance, 'real'))!;
    assert.equal(real.basis, 'physical');
    assert.equal(real.inner, 7.3e8 / 1e10);
    assert.equal(real.outer, 1.45e9 / 1e10);
    assert.ok(real.outer < 2.4); // REAL belts never inherit the artistic star radius
  }
});

test('LOG/EXAG star belts use the star planetary-family map; REAL distance uses the orbit conversion', () => {
  const log = beltDisplayMapping(7.3e8, 1.45e9, star('logarithmic', 'exaggerated'))!;
  assert.equal(log.basis, 'host-family');
  assert.equal(log.inner, family(7.3e8));
  assert.equal(log.outer, family(1.45e9));
  // REAL distance + EXAG size: the SAME metres/unit as this star's orbit
  // paths in that mode (previously the pre-V2 compressDistance illustration).
  const linear = beltDisplayMapping(3e10, 4.5e10, star('linear', 'exaggerated'))!;
  assert.equal(linear.basis, 'physical');
  assert.equal(linear.inner, 3);
  assert.equal(linear.outer, 4.5);
});

test('non-star hosts follow the P6 host-relative ring curve; invalid or missing bounds are never drawn', () => {
  const planet: BeltScaleContext = { hostKind: 'Planet', distanceMode: 'logarithmic', sizeMode: 'exaggerated',
    hostDisplayRadius: 0.8, metresPerUnit: 1e9, hostRadiusM: 6e7 };
  const mapping = beltDisplayMapping(9e7, 1.5e8, planet)!;
  const ring = ringDisplayMapping(9e7, 1.5e8, 0.8, 'exaggerated', 1e9, 6e7)!;
  assert.equal(mapping.basis, 'host-relative');
  assert.equal(mapping.inner, ring(9e7));
  assert.equal(mapping.outer, ring(1.5e8));
  assert.equal(beltDisplayMapping(9e7, 1.5e8, { ...planet, hostRadiusM: null })!.basis, 'legacy-illustrative');
  for (const [inner, outer] of [[-1, 1e9], [1e9, 1e9], [2e9, 1e9], [1e9, Number.NaN], [Number.NaN, 1e9], [0, 1e9], [1e9, Infinity]]) {
    assert.equal(beltDisplayMapping(inner, outer, star('logarithmic', 'exaggerated')), null);
    assert.equal(beltDisplayMapping(inner, outer, star('linear', 'real')), null);
  }
  assert.equal(beltDisplayMapping(1e9, 2e9, { ...star('linear', 'real'), metresPerUnit: 0 }), null);
});

test('LOG/EXAG clearance lifts only close-in belts out of the exaggerated star, monotone and below the first orbit', async () => {
  const { BELT_CLEARANCE, applyBeltClearance, beltClearance } = await import('../src/domain/asteroidBeltPlaceholder.ts');
  const starRadius = 3.15, firstOrbit = 8.2;
  const a = { inner: 1.0965e9, outer: 2.44e9 }, b = { inner: 8.7414e9, outer: 3.4738e11 };
  const family = (metres: number) => 1.1 + 6 * Math.asinh(metres / 3e9);
  const clearance = beltClearance(starRadius, [family(a.inner), family(b.inner)], firstOrbit)!;
  assert.ok(clearance);
  assert.equal(clearance.minimum, BELT_CLEARANCE.star * starRadius);
  assert.ok(clearance.to <= BELT_CLEARANCE.orbitMargin * firstOrbit + 1e-12);
  const context = { ...star('logarithmic', 'exaggerated'), familyRadius: family, clearance };
  const inner = beltDisplayMapping(a.inner, a.outer, context)!, outer = beltDisplayMapping(b.inner, b.outer, context)!;
  assert.equal(inner.basis, 'host-family-clearance');
  assert.ok(Math.abs(inner.inner - clearance.minimum) < 1e-12, 'innermost belt edge clears the star');
  assert.ok(inner.outer > inner.inner && inner.outer < clearance.to);
  // Belts already clear of the star keep the unmodified family map; order is preserved.
  assert.equal(outer.basis, 'host-family');
  assert.equal(outer.inner, family(b.inner));
  assert.ok(inner.outer < outer.inner);
  // Monotone and continuous at the ceiling.
  let previous = -Infinity;
  for (let x = clearance.from; x <= clearance.to * 1.5; x += 0.01) {
    const y = applyBeltClearance(x, clearance);
    assert.ok(y >= previous); previous = y;
  }
  assert.ok(Math.abs(applyBeltClearance(clearance.to - 1e-9, clearance) - clearance.to) < 1e-6);
  // No clearance when nothing reaches inside the star, or no room below the first orbit; REAL modes never use it.
  assert.equal(beltClearance(starRadius, [family(b.inner)], firstOrbit), null);
  assert.equal(beltClearance(starRadius, [family(a.inner)], 3.5), null);
  assert.equal(beltDisplayMapping(a.inner, a.outer, { ...star('logarithmic', 'real'), clearance })!.inner, a.inner / 1e10);
});
