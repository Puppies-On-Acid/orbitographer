// Independent plane-parallel Monte Carlo reference for the M3 Priority 5
// atmosphere approximation (calibration aid; NOT used at runtime).
//
// Homogeneous slab of vertical optical depth tau over a BLACK surface, sun at
// zenith (azimuthally symmetric), mixture of Rayleigh and Henyey-Greenstein
// aerosol scattering with single-scattering albedo omega. Returns the
// bidirectional reflectance R = pi I / (mu0 F) for exit directions binned in
// mu (azimuth-averaged), plus the single-scattering-only part.
//
//   node --experimental-strip-types scripts/m3/atmosphere-reference-mc.ts
//
// Deterministic (seeded xorshift).

export interface SlabCase { tau: number; rayleighFraction: number; omega: number; g: number }

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** Sample cos(theta) of the scattering angle. */
function sampleRayleigh(u: number): number {
  // Invert CDF of (3/8)(1+x^2) on [-1,1]: x^3 + 3x = 8u - 4 (Cardano).
  const q = 4 * u - 2, d = Math.cbrt(q + Math.sqrt(q * q + 1));
  return d - 1 / d;
}
function sampleHG(u: number, g: number): number {
  if (Math.abs(g) < 1e-6) return 2 * u - 1;
  const t = (1 - g * g) / (1 - g + 2 * g * u);
  return (1 + g * g - t * t) / (2 * g);
}

export function slabReflectance(c: SlabCase, photons = 400000, bins = [[0.9, 1.0], [0.45, 0.55]] as [number, number][], seed = 7) {
  const random = rng(seed);
  const total = bins.map(() => 0), single = bins.map(() => 0);
  for (let n = 0; n < photons; n++) {
    // State: optical depth from top (0..tau), direction cosine mu (positive = downward), plus full direction for azimuth.
    let depth = 0, dx = 0, dy = 0, dz = 1; // dz = cos with downward vertical
    let weight = 1, order = 0;
    for (;;) {
      const step = -Math.log(1 - random());
      depth += step * dz;
      if (depth < 0) { // escaped upward
        const mu = -dz;
        bins.forEach(([a, b], k) => { if (mu >= a && mu < b) { total[k] += weight; if (order === 1) single[k] += weight; } });
        break;
      }
      if (depth > c.tau) break; // absorbed by black surface
      weight *= c.omega;
      if (weight < 1e-4) break;
      order++;
      const cosT = random() < c.rayleighFraction ? sampleRayleigh(random()) : sampleHG(random(), c.g);
      const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT)), phi = 2 * Math.PI * random();
      // Rotate (dx,dy,dz) by scattering angle.
      if (Math.abs(dz) > 0.99999) {
        dx = sinT * Math.cos(phi); dy = sinT * Math.sin(phi); dz = cosT * Math.sign(dz);
      } else {
        const s = Math.sqrt(1 - dz * dz);
        const nx = sinT * (dx * dz * Math.cos(phi) - dy * Math.sin(phi)) / s + dx * cosT;
        const ny = sinT * (dy * dz * Math.cos(phi) + dx * Math.sin(phi)) / s + dy * cosT;
        const nz = -sinT * Math.cos(phi) * s + dz * cosT;
        dx = nx; dy = ny; dz = nz;
      }
    }
  }
  // R = (weight fraction in bin) / (2 * dmu * mu_mid)
  return bins.map(([a, b], k) => {
    const norm = 2 * (b - a) * (a + b) / 2 * photons;
    return { mu: [a, b], total: total[k] / norm, single: single[k] / norm };
  });
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('atmosphere-reference-mc.ts')) {
  for (const c of [
    { tau: 0.1, rayleighFraction: 1, omega: 1, g: 0 }, { tau: 0.3, rayleighFraction: 1, omega: 1, g: 0 },
    { tau: 1, rayleighFraction: 1, omega: 1, g: 0 }, { tau: 3, rayleighFraction: 1, omega: 1, g: 0 },
    { tau: 30, rayleighFraction: 1, omega: 1, g: 0 }, { tau: 30, rayleighFraction: 0, omega: 0.995, g: 0.72 }
  ]) console.log(JSON.stringify(c), JSON.stringify(slabReflectance(c, 200000)));
}
