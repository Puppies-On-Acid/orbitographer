import * as THREE from 'three';
import type { EvolvedMorphology, EvolvedStarEnvironment } from '../domain/evolvedStarEnvironment.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import { createVolume } from './volumetric.ts';

const NO_LIMIT = 1e6;
type DrawnMorphology = Exclude<EvolvedMorphology, 'none'>;

/**
 * Per-morphology volume character (illustrative, not measured).
 * `density` multiplies the domain optical-depth scale; `extinction` is
 * absorption per unit density (soot strongly, S-star oxide dust less, the
 * emitting ejecta barely); `emission` 1 = glowing gas, 0 = scattering dust.
 */
export const ENVIRONMENT_VOLUME_STYLE: Record<DrawnMorphology,
  { density: number; extinction: number; emission: number; clump: number; filament: number; turbulence: number; aniso: number }> = {
  'thin-dust': { density: 7, extinction: 0.5, emission: 0, clump: 0.5, filament: 0.4, turbulence: 0.8, aniso: 0.7 },
  'detached-shell': { density: 2.4, extinction: 1, emission: 0, clump: 0.45, filament: 0.5, turbulence: 0.7, aniso: 0.7 },
  'dusty-envelope': { density: 1.1, extinction: 1.6, emission: 0, clump: 0.7, filament: 0.4, turbulence: 0.9, aniso: 0.55 },
  'dust-puffs': { density: 1.5, extinction: 1, emission: 0, clump: 0.6, filament: 0.3, turbulence: 0.5, aniso: 0.3 },
  'ejecta-nebula': { density: 0.07, extinction: 0.1, emission: 1, clump: 0.6, filament: 0.6, turbulence: 0.8, aniso: 0.85 },
  'dust-arcs': { density: 3, extinction: 1.2, emission: 0, clump: 0.6, filament: 0, turbulence: 0.5, aniso: 0 },
  // Supergiant layers: translucent (low extinction). The A atmosphere and F
  // haze mostly scatter starlight; the B wind glows faintly in emission.
  'extended-atmosphere': { density: 1, extinction: 0.15, emission: 0.6, clump: 0, filament: 0, turbulence: 0.4, aniso: 0.4 },
  'radiative-wind': { density: 1, extinction: 0.35, emission: 1, clump: 0.6, filament: 0.45, turbulence: 0.5, aniso: 0.15 },
  'atmospheric-haze': { density: 1, extinction: 0.3, emission: 0.35, clump: 0, filament: 0.6, turbulence: 0.6, aniso: 0.5 },
  // Cool-giant layers. `clump` doubles as the dust amount in the molecular
  // and plume kinds (0 = no dust drawn); molecules and dust absorb a little,
  // so material in front of the disc dims it slightly without a solid shell.
  'sparse-outflow': { density: 1, extinction: 0.1, emission: 0.7, clump: 0, filament: 1, turbulence: 0.5, aniso: 0.6 },
  'molecular-atmosphere': { density: 1, extinction: 0.5, emission: 0.4, clump: 0, filament: 0, turbulence: 0.6, aniso: 0.5 },
  'molecular-dust': { density: 1, extinction: 0.6, emission: 0.35, clump: 0.7, filament: 0, turbulence: 0.7, aniso: 0.6 },
  'supergiant-plumes': { density: 1, extinction: 0.45, emission: 0.45, clump: 0, filament: 0, turbulence: 0.8, aniso: 0.7 },
  'plumes-dust': { density: 1, extinction: 0.55, emission: 0.4, clump: 0.8, filament: 0, turbulence: 0.9, aniso: 0.7 },
  // O wind: emitting, nearly transparent, fine sparse clumps and radial streaks.
  'o-wind': { density: 1, extinction: 0.2, emission: 1, clump: 0.7, filament: 0.55, turbulence: 0.45, aniso: 0.35 }
};
/** Layers whose drift is fast enough to strobe under extreme time warp settle
 * like the Wolf–Rayet wind; slow dust keeps its exact absolute-UTC drift. */
const FAST_DRIFT: ReadonlySet<DrawnMorphology> = new Set(['radiative-wind', 'o-wind']);

/**
 * Illustrative circumstellar environment drawn as ONE bounded ray-marched
 * volume (see volumetric.ts): continuous 3D density with clumps, gaps, wisps
 * and directional asymmetry — no nested shells or fixed-radius layers. Dust
 * absorbs (can dim the star behind it) and scatters starlight; Wolf–Rayet
 * ejecta emit faintly. Oriented by the caller to the recorded pole, never
 * spun with the photosphere; drifts slowly on absolute UTC (repeatable).
 * Depth-tested, never writes depth.
 */
export function createEvolvedEnvironment(env: EvolvedStarEnvironment) {
  const group = new THREE.Group();
  const style = env.morphology === 'none' ? null : ENVIRONMENT_VOLUME_STYLE[env.morphology];
  const volume = style && env.morphology !== 'none' ? createVolume({ kind: env.morphology, outer: env.outerRadius, inner: env.innerRadius,
    seed: env.seed, density: env.density * style.density, emission: style.emission, extinction: style.extinction, clump: style.clump,
    filament: style.filament, turbulence: style.turbulence, anisotropy: style.aniso, colorInner: env.colors.inner, colorOuter: env.colors.outer }) : null;
  if (volume) group.add(volume.mesh);
  return {
    group,
    /** The volume's uniforms (hot-wind transport is driven per frame by the effects). */
    uniforms: volume ? volume.uniforms : null,
    meshes: volume ? [volume.mesh] : [],
    materials: volume ? [volume.material] : [],
    geometries: volume ? [volume.geometry] : [],
    extent: volume ? Math.max(1.32, env.outerRadius * 1.05) : 1.32,
    /** Same orrery fit contract as young-star disks (uniform compression,
     * trimming, explicit no-room, restrained veil while crossing orbits). */
    setFit(fit: EnvironmentFit | null) {
      const scale = fit?.status === 'compressed' || fit?.status === 'trimmed' ? fit.scale : 1;
      group.visible = fit?.status !== 'no-room';
      group.scale.setScalar(scale);
      if (volume) {
        volume.uniforms.volLimit.value = fit?.outerLimit ?? NO_LIMIT;
        volume.uniforms.volVeil.value = fit?.crossesOrbits ? 0.6 : 1;
      }
    },
    /** Absolute-UTC drift (60-day dust cycle: ~50 s even at 100,000x warp, so
     * it never flickers) plus per-frame camera/LOD for the ray march. A fast
     * supergiant wind settles to a fixed phase at extreme warp (`motion`). */
    update(utcMs: number, camera?: THREE.Camera, starWorldRadius = 1, starPixels = 100, motion = 1) {
      const fast = env.morphology !== 'none' && FAST_DRIFT.has(env.morphology);
      if (volume && camera) volume.update(camera, starWorldRadius, starPixels * env.outerRadius * group.scale.x, utcMs, fast ? motion : 1);
    }
  };
}
