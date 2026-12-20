import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adaptiveRadiusFactor, adaptiveCameraLimit, clearanceFactors, spaciousRadiusFactor, spaciousClearanceFactors, adaptiveScaleCalibration, normalizeAdaptiveStrength, DEFAULT_ADAPTIVE_STRENGTH, MAX_ADAPTIVE_FACTOR, MAX_ADAPTIVE_BODIES } from '../src/domain/adaptiveBodyScale.ts';
import { focalLengthPx, projectedRadiusPx } from '../src/domain/projectedBodySize.ts';

test('projected radius uses CSS focal pixels and positive camera-space depth', () => {
  assert.equal(focalLengthPx(2, 800), 800);
  assert.equal(projectedRadiusPx(1, 80, 800), 10);
  assert.equal(projectedRadiusPx(1, -80, 800), 0);
  assert.equal(projectedRadiusPx(NaN, 80, 800), 0);
  assert.equal(focalLengthPx(Infinity, 800), 0);
});

test('NLIPS retains close-up baseline and has continuous monotonic radius and relative boost', () => {
  assert.equal(adaptiveRadiusFactor(1, 10, 800), 1);
  assert.equal(adaptiveRadiusFactor(1, 800 / 14, 800), 1);
  let lastPx = 0, lastFactor = MAX_ADAPTIVE_FACTOR;
  for (let i = 1; i <= 2000; i++) {
    const p = i / 100;
    const factor = adaptiveRadiusFactor(1, 800 / p, 800);
    assert.ok(factor <= lastFactor + 1e-12);
    assert.ok(p * factor >= lastPx - 1e-12);
    assert.ok(factor >= 1 && factor <= MAX_ADAPTIVE_FACTOR);
    lastPx = p * factor; lastFactor = factor;
  }
  assert.ok(adaptiveRadiusFactor(0.1, 1000, 800) > adaptiveRadiusFactor(1, 1000, 800));
  assert.equal(adaptiveRadiusFactor(1e-20, 1000, 800), MAX_ADAPTIVE_FACTOR);
  assert.ok(Math.abs(adaptiveRadiusFactor(1, 800 / 13.999, 800) - 1) < 1e-7);
});

test('invalid, behind-camera, and near/intersecting inputs preserve baseline', () => {
  for (const args of [[0, 10, 800], [1, -10, 800], [1, 0.5, 800], [1, 10, NaN], [Infinity, 10, 800]]) {
    assert.equal(adaptiveRadiusFactor(args[0], args[1], args[2]), 1);
  }
});

test('radial camera limit prevents growth around observer without shrinking baseline', () => {
  assert.equal(adaptiveCameraLimit(1, 100, 0.1), 50);
  assert.equal(adaptiveCameraLimit(1, 1.1, 0.2), 1);
  assert.equal(adaptiveCameraLimit(1, -100, 0.1), 1);
  assert.equal(adaptiveCameraLimit(1, 100, NaN), 1);
});

test('clearance is simultaneous, order independent and preserves baseline overlaps', () => {
  const a = { x: 0, y: 0, z: 0, extent: 2, requested: 4 };
  const b = { x: 5, y: 0, z: 0, extent: 1, requested: 8 };
  const c = { x: -5, y: 0, z: 0, extent: 1, requested: 1 };
  const [fa, fb, fc] = clearanceFactors([a, b, c]);
  assert.ok(fa > 1 && fb > 1 && fc === 1);
  assert.ok(a.extent * fa + b.extent * fb < 5);
  assert.deepEqual(clearanceFactors([c, b, a]), [fc, fb, fa]);
  assert.deepEqual(clearanceFactors([a, { ...b, x: 1 }]), [1, 1]);
  assert.deepEqual(clearanceFactors([a, { ...b, x: 100 }]), [4, 8]);
  assert.deepEqual(clearanceFactors([a, { ...b, x: 3, requested: 1 }]), [1, 1]);
  assert.ok(clearanceFactors(Array.from({ length: MAX_ADAPTIVE_BODIES + 1 }, () => a)).every(x => x === 1));
});

test('randomized clearance never worsens baseline overlaps and never exceeds requests', () => {
  let seed = 219;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let trial = 0; trial < 20; trial++) {
    const bodies = Array.from({ length: 32 }, () => ({
      x: random() * 50, y: random() * 50, z: random() * 50,
      extent: 0.1 + random() * 3, requested: 1 + random() * 12
    }));
    const factors = clearanceFactors(bodies);
    for (let i = 0; i < bodies.length; i++) {
      assert.ok(factors[i] >= 1 && factors[i] <= bodies[i].requested);
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const separation = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        const baseline = a.extent + b.extent;
        const displayed = a.extent * factors[i] + b.extent * factors[j];
        assert.ok(displayed <= Math.max(baseline, separation) + 1e-10);
      }
    }
  }
});

test('extreme finite extents and invalid requests do not produce nonfinite scales', () => {
  const big = { x: 1e308, y: 0, z: 0, extent: 1e308, requested: 4096 };
  const far = { ...big, x: -1e308 };
  assert.ok(clearanceFactors([big, far]).every(f => Number.isFinite(f) && f >= 1));
  assert.deepEqual(clearanceFactors([{ ...big, requested: NaN }]), [1]);
  assert.ok(Number.isFinite(adaptiveCameraLimit(1e-300, 1e300, 0.1)));
});

test('D1 calibration: stronger distant assistance retains the smooth baseline and factor cap', () => {
  for (const p of [0.01, 0.1, 1, 2, 4, 8, 12, 13]) {
    const factor = adaptiveRadiusFactor(1, 800 / p, 800);
    const expected = p + 6 * (1 - p / 14) ** 2;
    assert.ok(Math.abs(p * factor - expected) < 1e-10);
    const original = p >= 12 ? p : Math.min(4096 * p, p + 5 * (1 - p / 12) ** 2);
    assert.ok(p * factor > original);
  }
  assert.equal(adaptiveRadiusFactor(1, 800 / 14, 800), 1);
  assert.equal(adaptiveRadiusFactor(1, 800 / 0.001, 800), 4096);
});

test('E: spacious curve is monotone, bounded, stronger than nominal, and shares onset', () => {
  let last = 0;
  for (let i = 1; i <= 2000; i++) {
    const p = i / 100, d = 800 / p;
    const f = spaciousRadiusFactor(1, d, 800);
    assert.ok(f >= adaptiveRadiusFactor(1, d, 800) && f <= MAX_ADAPTIVE_FACTOR);
    assert.ok(p * f >= last - 1e-12);
    last = p * f;
  }
  assert.equal(spaciousRadiusFactor(1, 800 / 14, 800), 1);
  assert.ok(spaciousRadiusFactor(1, 800 / 13.999, 800) - 1 < 1e-5);
  assert.equal(spaciousRadiusFactor(1e-20, 800, 800), MAX_ADAPTIVE_FACTOR);
  assert.equal(spaciousRadiusFactor(1, -1, 800), 1);
  assert.ok(Math.abs(spaciousRadiusFactor(1, 8000, 800) * 0.1 - 9) < 0.01);
});

test('E3: aligned moon/planet and binary pairs retain available enlargement', () => {
  const planet = { x: 0, y: 0, z: 1000, extent: 5, requested: 3, maximum: 5 };
  const moon = { x: 0, y: 0, z: 1100, extent: 1, requested: 6, maximum: 9 };
  const binary = { ...planet, z: 1100 };
  assert.deepEqual(spaciousClearanceFactors([moon]), [9]);
  assert.deepEqual(spaciousClearanceFactors([planet, moon]), [5, 9]);
  assert.deepEqual(spaciousClearanceFactors([planet, binary]), [5, 5]);
  const foreground = { ...moon, z: 900 };
  assert.deepEqual(spaciousClearanceFactors([planet, foreground]), [5, 9]);
});

test('E: original world gap budget and nominal floor survive extra requests', () => {
  const a = { x: 0, y: 0, z: 1000, extent: 1, requested: 4, maximum: 20 };
  const b = { ...a, x: 15, requested: 2 };
  const nominal = clearanceFactors([a,b]);
  const result = spaciousClearanceFactors([a,b]);
  assert.ok(result[0] >= nominal[0] && result[1] >= nominal[1]);
  assert.ok(result[0] + result[1] <= 2 + 0.9 * 13 + 1e-10);
  const reversed = spaciousClearanceFactors([b,a]).reverse();
  assert.ok(reversed.every((f,i) => Math.abs(f-result[i]) < 1e-12));
  assert.deepEqual(spaciousClearanceFactors([a,{...b,x:1}]), [1,1]);
  assert.deepEqual(spaciousClearanceFactors([{...a,maximum:NaN}]), [4]);
  assert.ok(spaciousClearanceFactors(Array.from({length: MAX_ADAPTIVE_BODIES + 1}, () => a)).every(f => f === 1));
});

test('E3: rotating a constant-distance pair through alignment preserves scales', () => {
  const focal = 800;
  // A rigid rotation around the camera preserves radial distances and pair
  // separation, even when a body crosses the camera plane.
  for (const strength of [0,25,50,75,100]) {
    const c = adaptiveScaleCalibration(strength);
    const pair = (angle: number) => [1000,1100].map((distance,i) => {
      const extent = i === 0 ? 5 : 1;
      const limit = adaptiveCameraLimit(extent,distance,0.1);
      return { x: distance*Math.sin(angle), y: 0, z: distance*Math.cos(angle), extent,
        requested: Math.min(adaptiveRadiusFactor(extent,distance,focal,c),limit),
        maximum: Math.min(spaciousRadiusFactor(extent,distance,focal,c),limit) };
    });
    const reference = spaciousClearanceFactors(pair(0));
    for (let k=0;k<=360;k++) {
      const factors = spaciousClearanceFactors(pair(k*Math.PI/180));
      assert.ok(factors.every((f,i)=>Math.abs(f-reference[i]) < 1e-10));
    }
  }
});

test('E3: randomized views retain nominal and bound world growth', () => {
  let seed = 220;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let trial = 0; trial < 20; trial++) {
    const bodies = Array.from({ length: 32 }, () => {
      const x = (rand() - 0.5) * 50, y = (rand() - 0.5) * 50, z = (rand() - 0.5) * 50;
      const extent = 0.5 + rand() * 3, requested = 1 + rand() * 8;
      return { x, y, z, extent, requested, maximum: requested + rand() * 8 };
    });
    const nominal = clearanceFactors(bodies), factors = spaciousClearanceFactors(bodies);
    for (let i = 0; i < bodies.length; i++) {
      assert.ok(factors[i] >= nominal[i] && factors[i] <= bodies[i].maximum);
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j], baseline = a.extent + b.extent;
        const world = Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
        assert.ok(a.extent*factors[i]+b.extent*factors[j] <= baseline + 0.9 * Math.max(0, world-baseline) + 1e-9);
      }
    }
  }
});

test('E2: strength anchors reproduce E1 and implement the approved default and range', () => {
  assert.equal(DEFAULT_ADAPTIVE_STRENGTH, 50);
  for (const [strength, onset, nominal, spacious] of [[0,12,5,7.5], [25,14,6,9], [50,24,9,15], [75,32,12,20], [100,44,16,28]]) {
    assert.deepEqual(adaptiveScaleCalibration(strength), { onset, nominal, spacious });
  }
  const moderate = adaptiveScaleCalibration(25);
  for (const p of [0.001,0.1,1,8,13.999,14,44,100]) {
    assert.equal(adaptiveRadiusFactor(1,800/p,800,moderate), adaptiveRadiusFactor(1,800/p,800));
    assert.equal(spaciousRadiusFactor(1,800/p,800,moderate), spaciousRadiusFactor(1,800/p,800));
  }
  assert.deepEqual(adaptiveScaleCalibration(50), { onset: 24, nominal: 9, spacious: 15 });
  assert.deepEqual(adaptiveScaleCalibration(13), { onset: 13.04, nominal: 5.52, spacious: 8.28 });
});

test('E2: every strength has positive uncapped slope, bounded requests, and exact close-up recovery', () => {
  for (let strength = 0; strength <= 100; strength++) {
    const c = adaptiveScaleCalibration(strength);
    assert.ok(c.onset > 2*c.nominal && c.onset > 1.5*c.spacious && c.spacious >= c.nominal);
    let lastN = 0, lastS = 0;
    for (let i = 1; i <= 1000; i++) {
      const p = i / 20, depth = 800 / p;
      const n = adaptiveRadiusFactor(1, depth, 800, c), s = spaciousRadiusFactor(1, depth, 800, c);
      assert.ok(n >= 1 && s >= n && s <= MAX_ADAPTIVE_FACTOR);
      assert.ok(n*p >= lastN - 1e-10 && s*p >= lastS - 1e-10);
      lastN = n*p; lastS = s*p;
    }
    assert.equal(adaptiveRadiusFactor(1,800/c.onset,800,c), 1);
    assert.equal(spaciousRadiusFactor(1,800/c.onset,800,c), 1);
    assert.equal(spaciousRadiusFactor(1,800/0.00001,800,c), MAX_ADAPTIVE_FACTOR);
    assert.equal(adaptiveRadiusFactor(1,-1,800,c), 1);
  }
});

test('E2: requested sizes increase continuously with strength and invalid preferences fall back', () => {
  for (const bad of [undefined, null, '50', NaN, Infinity, -1, 101, 3.5, {}, true])
    assert.equal(normalizeAdaptiveStrength(bad), DEFAULT_ADAPTIVE_STRENGTH);
  for (const p of [0.1,1,5,12,24,43,50]) {
    let prevN = 1, prevS = 1;
    for (let strength = 0; strength <= 100; strength++) {
      assert.equal(normalizeAdaptiveStrength(strength), strength);
      const c = adaptiveScaleCalibration(strength), depth = 800 / p;
      const n = adaptiveRadiusFactor(1,depth,800,c), s = spaciousRadiusFactor(1,depth,800,c);
      assert.ok(n >= prevN - 1e-10 && s >= prevS - 1e-10);
      assert.ok((n-prevN)*p < 1 && (s-prevS)*p < 1 || strength === 0);
      prevN = n; prevS = s;
    }
  }
});

test('E2/E3: all slider strengths preserve the accepted world clearance budget', () => {
  const focal = 800;
  for (const strength of [0,25,50,75,100]) {
    const c = adaptiveScaleCalibration(strength);
    const bodies = [0,4,9,80].map(x => ({
      x, y: 0, z: 1000, extent: 1,
      requested: adaptiveRadiusFactor(1,1000,focal,c), maximum: spaciousRadiusFactor(1,1000,focal,c)
    }));
    const nominal = clearanceFactors(bodies), factors = spaciousClearanceFactors(bodies);
    assert.ok(factors[3] > nominal[3]);
    for (let i=0;i<bodies.length;i++) {
      assert.ok(factors[i] >= nominal[i] && factors[i] <= bodies[i].maximum);
      for (let j=i+1;j<bodies.length;j++) {
        const gap = Math.abs(bodies[i].x-bodies[j].x);
        assert.ok(factors[i]+factors[j] <= 2+0.9*Math.max(0,gap-2)+1e-10);
      }
    }
  }
});

test('E3: genuinely closer orbits limit enlargement, not projected conjunctions', () => {
  const a = {x:0,y:0,z:1000,extent:2,requested:3,maximum:8};
  const distant = {...a,z:1100};
  const close = {...a,z:1010};
  assert.deepEqual(spaciousClearanceFactors([a,distant]),[8,8]);
  const [f,g] = spaciousClearanceFactors([a,close]);
  assert.ok(f < 8 && g < 8 && 2*f+2*g <= 4+0.9*6+1e-10);
});

test('eligibility: planets with a recorded radius, including illustrative (schematic) positions (owner decision 2026-12-16)', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  const rule = scene.match(/const eligible = ([^;]+);/)?.[1];
  assert.ok(rule, 'the eligibility rule is found');
  assert.match(rule, /kind === 'Planet'/);
  assert.match(rule, /sourceRadiusMetres !== null/, 'missing radii stay locators');
  assert.match(rule, /!item\.symbolic/);
  assert.match(rule, /!item\.belts\.length/, 'belt hosts keep their baseline');
  assert.doesNotMatch(rule, /schematic/i, 'illustrative positions are eligible; clearance uses the drawn neighbours');
});
