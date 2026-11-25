import type { DisplayLightSet } from './lightingDisplay.ts';

export type PlanetDisplayMode = 'exploration' | 'physical';

/** An explicitly illustrative display cue, never radiometry or ambient
 * stellar energy. Logarithmic adaptation keeps faint environments ordered;
 * the C1 fade reaches exact zero at key 2 (normal daylight is untouched).
 * The bounded negative slope is < 1, so adding this cue to a neutral day
 * side cannot invert its physical brightness ordering. No temporal history,
 * camera, selection, class or visual-scale dependency, hence no pumping.
 * `key` is the DISPLAYED key (including the system's observer exposure) and
 * drives the fade: worlds the observer exposure already makes readable get
 * less assistance. The logarithmic level uses the unadapted ABSOLUTE key
 * (`key / observerGain`), so the approved cue of genuinely dark (e.g. Y
 * dwarf) environments is unchanged by the exposure. Defaults keep A = 1. */
export function visibilityStrength(key: number, mode: PlanetDisplayMode, absoluteKey = key): number {
  if (mode === 'physical') return 0;
  const k = Number.isFinite(key) && key > 0 ? key : 0;
  const absolute = Number.isFinite(absoluteKey) && absoluteKey > 0 ? Math.min(absoluteKey, k) : 0;
  const adaptation = Math.max(0, Math.log10(1e-18 + absolute) + 18);
  const level = 0.3 + 0.4 * adaptation / (adaptation + 8);
  const t = Math.min(1, k / 2);
  return level * (1 - t * t * (3 - 2 * t));
}

/** Preserve direct source colours, gain, flux and provenance byte-for-byte.
 * Only the shared surface shader consumes visibility: neither atmospheric
 * in-scattering nor ring illumination receives fictitious stellar energy. */
export function planetaryDisplay(set: DisplayLightSet, mode: PlanetDisplayMode): DisplayLightSet {
  const weights = set.lights.map(l => 0.2126 * l.color[0] + 0.7152 * l.color[1] + 0.0722 * l.color[2]);
  const total = weights.reduce((a, b) => a + b, 0);
  const observer = set.observerGain > 0 && Number.isFinite(set.observerGain) ? set.observerGain : 1;
  return { ...set, visibility: { strength: visibilityStrength(set.key, mode, set.key / observer),
    weights: weights.map(w => total > 0 ? w / total : 0) } };
}
