import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import type { NeutronProfile } from './neutronProfiles.ts';
import type { StellarEffectProfile } from './materialCatalog.ts';

/**
 * Which plasma layers a star draws.
 *
 * When a star has an activity runtime, the runtime decides; the M5 seeded loop arcade and the
 * class-table shells are only the legacy path for callers without a runtime (old unit tests and
 * fixtures). No modeled regions means no loops. Shells follow the regime and individual profile:
 * ultracool, degenerate and lens objects draw none; quiet radiative stars none; quiescent neutron
 * stars no glow shells; convective (and magnetically active cool-giant) stars a chromosphere and
 * corona scaled by their individual magnetic profile. Pure and identical for every view.
 */
export interface PlasmaLayerPlan {
  /** Loops: GPU ribbons anchored to modeled regions, the legacy M5 arcade, or none. */
  loops: 'ribbons' | 'legacy' | 'none';
  /** Shell strengths (0 = not drawn): chromosphere edge, corona. */
  chromosphere: number;
  corona: number;
  /** Neutron magnetosphere glow shells (2.5 R and 8 R). */
  neutronShells: boolean;
  /** Why (inspector / QA). */
  basis: 'legacy-no-runtime' | 'runtime';
}

export function plasmaLayerPlan(legacy: Pick<StellarEffectProfile, 'chroma' | 'corona' | 'loops'>, family: string,
  profile: StellarActivityProfile | null, neutron: NeutronProfile | null): PlasmaLayerPlan {
  if (!profile) {
    return { loops: legacy.loops > 0 ? 'legacy' : 'none', chromosphere: family === 'N' ? legacy.chroma : legacy.chroma * 0.5,
      corona: family === 'N' ? 0 : legacy.corona, neutronShells: family === 'N', basis: 'legacy-no-runtime' };
  }
  const m = profile.magnetic;
  const loops = m.strands > 0 && profile.identity !== null ? 'ribbons' : 'none';
  switch (profile.regime) {
    case 'ultracool': case 'degenerate': case 'lens':
      return { loops: 'none', chromosphere: 0, corona: 0, neutronShells: false, basis: 'runtime' };
    case 'neutron': {
      const glow = !!neutron && neutron.kind !== 'quiescent';
      return { loops: 'none', chromosphere: glow ? legacy.chroma : 0, corona: 0, neutronShells: glow, basis: 'runtime' };
    }
    case 'radiative':
      // Quiet radiative envelopes (O/B/A dwarfs, Herbig Ae/Be): no solar-type chromosphere/corona.
      return { loops: 'none', chromosphere: 0, corona: 0, neutronShells: false, basis: 'runtime' };
    case 'convective':
      // Present only with a modeled dynamo; the shader couples them to the individual profile
      // (regions, corona strength), so hot F stars past the Kraft break stay faint.
      return { loops, chromosphere: m.chromosphere > 0 ? legacy.chroma * 0.5 : 0, corona: m.corona > 0 ? legacy.corona : 0, neutronShells: false, basis: 'runtime' };
    case 'evolved-cool':
      // Weak secondary magnetism where modeled (K giants, CH); otherwise the accepted faint giant edge.
      return { loops, chromosphere: legacy.chroma * 0.5, corona: legacy.corona * (m.corona > 0 ? Math.max(m.corona, 0.3) : 1), neutronShells: false, basis: 'runtime' };
    case 'evolved-hot': case 'wind':
      // Supergiant faint edge kept; Wolf-Rayet winds replace shells (their table strengths are 0).
      return { loops: 'none', chromosphere: legacy.chroma * 0.5, corona: legacy.corona, neutronShells: false, basis: 'runtime' };
  }
}
