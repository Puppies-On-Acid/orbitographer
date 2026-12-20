/**
 * Starspot brightness from the photosphere temperature.
 *
 * Spot-photosphere temperature difference dT follows the observed trend compiled by Berdyugina
 * (2005, Living Rev. Solar Phys. 2, 8, Fig. 7): about 2000 K at 6000 K, 1500 K at 5000 K, 500 K at
 * 4000 K and 200-400 K at 3000-3500 K (piecewise-linear through those anchors; an illustrative fit
 * of a scattered trend, not a per-star measurement). The umbral intensity is the Planck ratio
 * B(lambda, T - dT) / B(lambda, T) in each display band (R 680 nm, G 550 nm, B 440 nm), so spots are
 * darker AND redder by an amount set by the recorded temperature. The penumbra (F/G/K only) sits
 * at about T - 0.4 dT. Display only.
 */
export const STARSPOT_MODEL_VERSION = 'starspots-1';

const ANCHORS: readonly (readonly [number, number])[] = [[3000, 250], [3500, 350], [4000, 500], [4500, 1000], [5000, 1500], [6000, 2000], [7000, 2200]];
const BANDS_NM = [680, 550, 440] as const;
const C2 = 0.014387769; // m K

export function spotTemperatureDelta(temperatureK: number): number {
  if (temperatureK <= ANCHORS[0][0]) return ANCHORS[0][1] * temperatureK / ANCHORS[0][0];
  for (let i = 1; i < ANCHORS.length; i++) if (temperatureK <= ANCHORS[i][0]) {
    const [t0, d0] = ANCHORS[i - 1], [t1, d1] = ANCHORS[i];
    return d0 + (d1 - d0) * (temperatureK - t0) / (t1 - t0);
  }
  return ANCHORS[ANCHORS.length - 1][1];
}

/** Planck ratio B(lambda, T2) / B(lambda, T1) per display band. */
export function planckRatio(t2: number, t1: number): [number, number, number] {
  return BANDS_NM.map(nm => {
    const lambda = nm * 1e-9;
    return Math.expm1(C2 / (lambda * t1)) / Math.expm1(C2 / (lambda * t2));
  }) as [number, number, number];
}

/**
 * Third pass A5: d ln B / d ln T at 680/550/440 nm, normalised to the 550 nm (V) value. A surface
 * intensity factor g in V becomes g^slope per band (a temperature change, never a grey dimming).
 * Missing temperature: neutral (1, 1, 1). GLSL: stellarTempSlope.
 */
export function planckSlope(temperatureK: number | null): [number, number, number] {
  if (temperatureK === null || !(temperatureK > 0)) return [1, 1, 1];
  const s = (nm: number) => { const x = C2 / (nm * 1e-9 * temperatureK); return x / -Math.expm1(-x); };
  const v = s(550);
  return [s(680) / v, 1, s(440) / v];
}

export interface SpotContrast {
  readonly deltaK: number;
  /** Umbral intensity relative to the photosphere in R, G, B. */
  readonly umbra: readonly [number, number, number];
  /** Penumbral intensity (1, 1, 1 when no penumbra is drawn). */
  readonly penumbra: readonly [number, number, number];
  readonly penumbraDrawn: boolean;
}

/**
 * Spot contrast for a photosphere. `penumbra`: a short narrow penumbra only on F/G/K stars (never
 * observed as such on M dwarfs or T Tauri stars). `fixedVRatio` keeps an approved V-band contrast
 * (T Tauri spots: coverage and contrast accepted by the owner) by solving for the matching dT.
 */
export function spotContrast(temperatureK: number, penumbra: boolean, fixedVRatio: number | null = null): SpotContrast {
  let delta = spotTemperatureDelta(temperatureK);
  if (fixedVRatio !== null) {
    let lo = 0, hi = temperatureK * 0.9;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (planckRatio(temperatureK - mid, temperatureK)[1] > fixedVRatio) lo = mid; else hi = mid; }
    delta = (lo + hi) / 2;
  }
  const umbra = planckRatio(temperatureK - delta, temperatureK);
  return { deltaK: delta, umbra, penumbra: penumbra ? planckRatio(temperatureK - 0.4 * delta, temperatureK) : [1, 1, 1], penumbraDrawn: penumbra };
}
