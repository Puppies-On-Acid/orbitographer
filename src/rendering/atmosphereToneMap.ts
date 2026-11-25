/**
 * Highlight hue preservation for atmosphere materials (M3 Priority 5 Stage A,
 * round 2). Same renderer, same ACES Filmic curve and the SAME Priority 3.5
 * exposure; only the treatment of near-white highlights differs.
 *
 * Three's per-channel ACES drives every channel of a bright colour toward 1,
 * so a physically pale-yellow, optically thick haze (reflectance ~0.83 / 0.66
 * / 0.55 under a display key of ~8) is shown as neutral white (sRGB ~245 /
 * 242 / 240). For atmosphere-lit pixels whose standard tone-mapped peak
 * exceeds HIGHLIGHT_START, the output is blended toward a hue-preserving
 * variant: the peak channel goes through the same ACES curve and the other
 * channels keep their linear ratios to it. Below HIGHLIGHT_START the result
 * is bit-identical to standard ACES, so mid-tones (and the approved surface
 * art in them) do not change. Greys stay grey. Only the atmosphere surface,
 * cloud-deck and limb-shell materials use it; airless bodies, gas giants and
 * stars keep standard ACES.
 */
export const HIGHLIGHT_START = 0.75;
export const HIGHLIGHT_FULL = 0.97;

export const ATMOSPHERE_TONE_MAPPING = `
#if defined( TONE_MAPPING )
  {
    vec3 atmoStd = toneMapping( gl_FragColor.rgb );
    float atmoPeak = max( max( gl_FragColor.r, gl_FragColor.g ), gl_FragColor.b );
    vec3 atmoKeep = atmoPeak > 0.0 ? gl_FragColor.rgb * ( toneMapping( vec3( atmoPeak ) ).g / atmoPeak ) : vec3( 0.0 );
    float atmoW = smoothstep( ${HIGHLIGHT_START.toFixed(2)}, ${HIGHLIGHT_FULL.toFixed(2)}, max( max( atmoStd.r, atmoStd.g ), atmoStd.b ) );
    gl_FragColor.rgb = mix( atmoStd, atmoKeep, atmoW );
  }
#endif`;

// --- CPU mirror (Three.js ACESFilmicToneMapping, r181) --------------------------
const rrt = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
/** Three's ACES Filmic tone mapping of linear RGB (exposure already applied by the caller as in three: x * exposure / 0.6). */
export function acesFilmic(rgb: readonly number[], exposure: number): [number, number, number] {
  const v = rgb.map(x => x * exposure / 0.6);
  const a = [0.59719 * v[0] + 0.35458 * v[1] + 0.04823 * v[2], 0.07600 * v[0] + 0.90834 * v[1] + 0.01566 * v[2],
    0.02840 * v[0] + 0.13383 * v[1] + 0.83777 * v[2]].map(rrt);
  return [1.60475 * a[0] - 0.53108 * a[1] - 0.07367 * a[2], -0.10208 * a[0] + 1.10813 * a[1] - 0.00605 * a[2],
    -0.00327 * a[0] - 0.07276 * a[1] + 1.07602 * a[2]].map(x => Math.min(1, Math.max(0, x))) as [number, number, number];
}
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/** CPU mirror of ATMOSPHERE_TONE_MAPPING. */
export function atmosphereToneMap(rgb: readonly number[], exposure: number): [number, number, number] {
  const standard = acesFilmic(rgb, exposure);
  const peak = Math.max(rgb[0], rgb[1], rgb[2]);
  const keep = peak > 0 ? rgb.map(x => x * acesFilmic([peak, peak, peak], exposure)[1] / peak) : [0, 0, 0];
  const w = smoothstep(HIGHLIGHT_START, HIGHLIGHT_FULL, Math.max(...standard));
  return standard.map((s, c) => s + (keep[c] - s) * w) as [number, number, number];
}
