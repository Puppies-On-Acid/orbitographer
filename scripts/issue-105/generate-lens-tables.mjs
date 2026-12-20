#!/usr/bin/env node
// Offline Float64 reference generator for the Schwarzschild light-deflection
// table used by the black-hole lens. Independently authored; no third-party code.
//
// Exact null-geodesic deflection for a non-rotating hole (units G = c = M = 1, r_s = 2):
//   alpha(r0) = 2 * integral_0^{u0} du / sqrt(1/b^2 - u^2 (1 - 2u)) - pi,  b = r0 / sqrt(1 - 2/r0),
// with u = 1/r and u0 = 1/r0. The integrable endpoint singularity is removed with u = u0 (1 - t^2),
// then integrated by composite Gauss-Legendre on [0, 1] with geometric refinement toward t = 0.
// Table abscissa: x = ln(b / b_c - 1), b_c = 3 sqrt(3), uniform in x from X_MIN to X_MAX (covers the
// strong-field logarithmic divergence and the weak field), plus validation against the weak-field
// series (Keeton & Petters) far out and the Bozza (2002) strong-deflection limit near b_c.
//
// Usage: node scripts/issue-105/generate-lens-tables.mjs  (writes src/domain/schwarzschildDeflectionTable.ts)
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const SOLVER = 'gauss-legendre-substitution-1';
const VERSION = 'schwarzschild-deflection-1';
const N = 640, X_MIN = -16, X_MAX = 9;
const bc = 3 * Math.sqrt(3);

// 16-point Gauss-Legendre nodes/weights on [-1, 1].
const GL_X = [-0.9894009349916499, -0.9445750230732326, -0.8656312023878318, -0.7554044083550030, -0.6178762444026438, -0.4580167776572274,
  -0.2816035507792589, -0.0950125098376374, 0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
  0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499];
const GL_W = [0.0271524594117541, 0.0622535239386479, 0.0951585116824928, 0.1246289712555339, 0.1495959888165767, 0.1691565193950025,
  0.1826034150449236, 0.1894506104550685, 0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767,
  0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];

/** Closest approach r0 for impact parameter b > b_c (largest root of r^3 - b^2 r + 2 b^2 = 0). */
function closestApproach(b) {
  // Trigonometric solution of the depressed cubic.
  const p = -b * b, q = 2 * b * b;
  const m = 2 * Math.sqrt(-p / 3);
  const theta = Math.acos(Math.max(-1, Math.min(1, 3 * q / (p * m)))) / 3;
  return m * Math.cos(theta);
}
function deflection(b) {
  const r0 = closestApproach(b), u0 = 1 / r0;
  // Exact factorization (1/b^2 = u0^2 (1 - 2 u0)): 1/b^2 - u^2 (1 - 2u) = (u0 - u) h(u) with
  // h = (u0 + u) - 2 (u0^2 + u0 u + u^2); with u = u0 (1 - t^2) the t factors cancel exactly:
  // integrand = 2 sqrt(u0 / h). No endpoint singularity and no cancellation.
  const f = t => {
    const u = u0 * (1 - t * t);
    const h = (u0 + u) - 2 * (u0 * u0 + u0 * u + u * u);
    return 2 * Math.sqrt(u0 / h);
  };
  // Panels refined geometrically toward t = 0 (where the strong-field integrand is sharp).
  let sum = 0, a = 0;
  const edges = [0];
  for (let k = 40; k >= 0; k--) edges.push(Math.pow(0.5, k));
  for (let i = 1; i < edges.length; i++) {
    const lo = edges[i - 1], hi = edges[i];
    for (let s = 0; s < 4; s++) {
      const p0 = lo + (hi - lo) * s / 4, p1 = lo + (hi - lo) * (s + 1) / 4, h = (p1 - p0) / 2, c = (p1 + p0) / 2;
      for (let j = 0; j < 16; j++) sum += GL_W[j] * h * f(c + h * GL_X[j]);
    }
    a = hi;
  }
  void a;
  return 2 * sum - Math.PI;
}
const weak = b => 4 / b + 15 * Math.PI / (4 * b * b) + 128 / (3 * b * b * b);
const bozza = b => -Math.log(b / bc - 1) + Math.log(216 * (7 - 4 * Math.sqrt(3))) - Math.PI;

const xs = [], alphas = [];
for (let i = 0; i < N; i++) {
  const x = X_MIN + (X_MAX - X_MIN) * i / (N - 1);
  const b = bc * (1 + Math.exp(x));
  xs.push(x); alphas.push(deflection(b));
}
// Accuracy checks (reported in the manifest; failing checks abort).
const far = bc * (1 + Math.exp(X_MAX));
const weakError = Math.abs(deflection(far) - weak(far)) / weak(far);
const near = bc * (1 + Math.exp(X_MIN));
const strongError = Math.abs(deflection(near) - bozza(near));
// Interpolation error: midpoints vs direct quadrature.
let interp = 0;
for (let i = 0; i < N - 1; i += 7) {
  const x = (xs[i] + xs[i + 1]) / 2, b = bc * (1 + Math.exp(x));
  interp = Math.max(interp, Math.abs((alphas[i] + alphas[i + 1]) / 2 - deflection(b)));
}
if (!(weakError < 2e-4) || !(strongError < 1e-3)) throw new Error(`validation failed weak=${weakError} strong=${strongError}`);
const values = alphas.map(a => Number(a.toPrecision(12)));
const checksum = createHash('sha256').update(JSON.stringify(values)).digest('hex');
const manifest = { version: VERSION, solver: SOLVER, units: 'G=c=M=1; b_c = 3 sqrt(3)', abscissa: 'x = ln(b / b_c - 1)', xMin: X_MIN, xMax: X_MAX, samples: N,
  domain: `b / b_c in [1 + e^${X_MIN}, 1 + e^${X_MAX}]; beyond: weak-field series; below: Bozza strong limit`, checksum,
  accuracy: { weakFieldRelative: Number(weakError.toExponential(3)), strongLimitAbsolute: Number(strongError.toExponential(3)), linearInterpolationAbsolute: Number(interp.toExponential(3)) } };
const body = `/**
 * GENERATED by scripts/issue-105/generate-lens-tables.mjs — do not edit by hand.
 * Exact Schwarzschild light deflection alpha(b) (radians) sampled uniformly in x = ln(b / b_c - 1).
 * Float64 reference quadrature; see the manifest for domain, checksum and measured accuracy.
 */
export const SCHWARZSCHILD_DEFLECTION_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const;
export const SCHWARZSCHILD_DEFLECTION = Object.freeze([${values.join(', ')}]);
`;
writeFileSync('src/domain/schwarzschildDeflectionTable.ts', body);
console.log(JSON.stringify(manifest, null, 1));
