import { useEvolvedStarEnvironment, toggleEvolvedStarEnvironment } from '../rendering/evolvedStarView.ts';
export function EvolvedStarView() {
  const active = useEvolvedStarEnvironment();
  return <button type="button" className="scene-mode evolved-star-view" aria-pressed={active}
    title="S-type, Carbon, Wolf–Rayet, A/B/F supergiants and K/M giants only. The journal records no dust shell, envelope, nebula, extended atmosphere, molecular layer or wind measurement. Illustrative mode draws original, schematic environments chosen deterministically per star (often none); nothing is detected or measured."
    onClick={toggleEvolvedStarEnvironment}>
    Evolved stars: {active ? 'Illustrative environment' : 'Star only'}
  </button>;
}
