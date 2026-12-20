// Synthetic demo stellar data must agree with its
// journal class AND with L = 4 pi R^2 sigma T^4. Broad literature ranges (main-sequence tables of
// Pecaut & Mamajek 2013; giant/supergiant, carbon, Wolf-Rayet (Hamann et al. 2019) and white-dwarf
// mass-radius ranges); a demo value outside them is a data error, not a style choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';

const R_SUN = 6.957e8, T_SUN = 5772;
type Range = { R: [number, number]; M: [number, number]; L?: [number, number]; T?: [number, number] };
const CLASS: Record<string, Range> = {
  O: { R: [6, 20], M: [15, 90], L: [3e4, 1e6] },
  B: { R: [2, 10], M: [2.5, 20], L: [40, 6e4] },
  A: { R: [1.4, 2.8], M: [1.4, 3.2], L: [5, 80] },
  F: { R: [1.0, 1.9], M: [1.0, 1.7], L: [1.4, 9] },
  G: { R: [0.8, 1.3], M: [0.8, 1.25], L: [0.4, 2.5] },
  K: { R: [0.55, 0.95], M: [0.5, 0.9], L: [0.06, 0.8] },
  M: { R: [0.08, 0.65], M: [0.08, 0.62], L: [5e-5, 0.08] },
  L: { R: [0.07, 0.16], M: [0.03, 0.09], T: [1200, 2400] },
  T: { R: [0.07, 0.14], M: [0.01, 0.08], T: [450, 1450] },
  Y: { R: [0.07, 0.13], M: [0.003, 0.04], T: [200, 750] },
  TTS: { R: [0.6, 5], M: [0.1, 2.5] }, AeBe: { R: [1.4, 7], M: [1.5, 10] },
  K_OrangeGiant: { R: [8, 60], M: [0.8, 4], L: [20, 2000] },
  M_RedGiant: { R: [35, 260], M: [0.8, 6], L: [200, 1e4] },
  M_RedSuperGiant: { R: [250, 1600], M: [8, 40], L: [1e4, 5e5] },
  A_BlueWhiteSuperGiant: { R: [15, 300], M: [5, 40], L: [5e3, 1e6] },
  B_BlueWhiteSuperGiant: { R: [10, 300], M: [6, 60], L: [1e4, 2e6] },
  F_WhiteSuperGiant: { R: [20, 400], M: [5, 30], L: [3e3, 5e5] },
  MS: { R: [50, 400], M: [1, 4], L: [800, 4e4] }, S: { R: [50, 400], M: [1, 4], L: [800, 4e4] },
  C: { R: [50, 450], M: [1, 4], L: [800, 4e4] }, CN: { R: [50, 450], M: [1, 4], L: [800, 4e4] },
  CJ: { R: [50, 450], M: [1, 4], L: [800, 4e4] }, CS: { R: [50, 450], M: [1, 4], L: [800, 4e4] },
  CH: { R: [8, 40], M: [0.6, 1.6], L: [30, 1500] }, CHd: { R: [25, 120], M: [0.5, 1.2], L: [1e3, 2e4] },
  W: { R: [0.6, 25], M: [8, 70], L: [6e4, 3e6] }, WN: { R: [0.6, 25], M: [8, 70], L: [6e4, 3e6] },
  WNC: { R: [0.6, 25], M: [8, 70], L: [6e4, 3e6] }, WC: { R: [0.6, 25], M: [8, 70], L: [6e4, 3e6] },
  WO: { R: [0.4, 10], M: [8, 70], L: [6e4, 3e6] },
};
const WD: Range = { R: [0.008, 0.03], M: [0.45, 1.2] };
// Main-sequence M-dwarf radius by subclass (Pecaut & Mamajek 2013 trend, generous).
const M_RADIUS_BY_SUBCLASS = (sub: number): [number, number] => sub <= 2 ? [0.4, 0.65] : sub <= 4 ? [0.22, 0.47] : sub <= 6 ? [0.11, 0.3] : [0.08, 0.16];
// AGENTS.md: the original Asterion fixture is retained unchanged (many pinned tests); excluded here.
const RETAINED = new Set(['Asterion Reach · DEMO']);

test('demo stellar data agree with their class and with 4 pi R^2 sigma T^4', () => {
  const problems: string[] = [];
  let checked = 0;
  for (const system of DEMO_SYSTEMS) {
    if (RETAINED.has(system.name)) continue;
    for (const body of system.bodies) {
      if (body.kind !== 'Star') continue;
      const s = body.scan as Record<string, number | string>;
      const type = String(s.StarType), R = Number(s.Radius) / R_SUN, M = Number(s.StellarMass), T = Number(s.SurfaceTemperature);
      const where = `${system.name} ${body.id} ${type}`;
      checked++;
      if (type === 'H' || type === 'SupermassiveBlackHole') {
        const rs = 2 * 6.6743e-11 * M * 1.98847e30 / 299792458 ** 2;
        if (Math.abs(Number(s.Radius) / rs - 1) > 0.01) problems.push(`${where}: radius ${s.Radius} m is not 2GM/c^2 (${rs.toFixed(0)} m)`);
        continue;
      }
      if (type === 'N') {
        const km = Number(s.Radius) / 1000;
        if (km < 9 || km > 16 || M < 1.1 || M > 2.3) problems.push(`${where}: R ${km} km / M ${M}`);
        continue;
      }
      const range: Range | undefined = type.startsWith('D') ? WD : CLASS[type];
      if (!range) { problems.push(`${where}: no class range`); continue; }
      const L = R * R * (T / T_SUN) ** 4;
      if (R < range.R[0] || R > range.R[1]) problems.push(`${where}: radius ${R.toPrecision(3)} Rsun outside ${range.R}`);
      if (M < range.M[0] || M > range.M[1]) problems.push(`${where}: mass ${M} Msun outside ${range.M}`);
      if (range.L && (L < range.L[0] || L > range.L[1])) problems.push(`${where}: 4 pi R^2 sigma T^4 = ${L.toPrecision(3)} Lsun outside ${range.L}`);
      if (range.T && (T < range.T[0] || T > range.T[1])) problems.push(`${where}: T ${T} K outside ${range.T}`);
      if (type === 'M' && typeof s.Subclass === 'number') {
        const [lo, hi] = M_RADIUS_BY_SUBCLASS(s.Subclass);
        if (R < lo || R > hi) problems.push(`${where}: M${s.Subclass} radius ${R.toPrecision(3)} Rsun outside ${lo}-${hi}`);
      }
    }
  }
  assert.ok(checked > 50, 'every demo star checked');
  assert.deepEqual(problems, []);
});
