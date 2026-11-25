import { useCompactStarEffects, toggleCompactStarEffects } from '../rendering/compactStarView.ts';
export function CompactStarView() {
  const active = useCompactStarEffects();
  return <button type="button" className="scene-mode compact-star-view" aria-pressed={active}
    title="O stars and variable white dwarfs (DAV, DBV, DOV, DCV) only. The journal records no wind, mass-loss rate, pulsation period or amplitude. Illustrative mode draws an original schematic O-star wind and a subtle, unmeasured white-dwarf brightness variation; nothing is detected or measured."
    onClick={toggleCompactStarEffects}>
    Hot &amp; compact stars: {active ? 'Illustrative effects' : 'Star only'}
  </button>;
}
