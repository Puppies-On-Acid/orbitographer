import { setPlanetDisplayMode, usePlanetDisplayMode } from '../rendering/planetDisplayView.ts';

export function PlanetDisplayView() {
  const mode = usePlanetDisplayMode();
  return <button type="button" className="scene-mode planetary-display" aria-pressed={mode === 'exploration'}
    title="Exploration reveals dim planetary materials with adaptive neutral visibility assistance. Physical shows only calculated stellar light (no assistance), through an observer exposure that adapts partially and boundedly to dim systems; it adds no light. Both views share this setting; scientific values are unchanged."
    onClick={() => setPlanetDisplayMode(mode === 'exploration' ? 'physical' : 'exploration')}>
    Planets: {mode === 'exploration' ? 'Exploration' : 'Physical'}
  </button>;
}
