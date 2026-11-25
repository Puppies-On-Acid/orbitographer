import { useYoungStarEnvironment, toggleYoungStarEnvironment } from '../rendering/youngStarView.ts';
export function YoungStarView() {
  const active = useYoungStarEnvironment();
  return <button type="button" className="scene-mode young-star-view" aria-pressed={active}
    title="TTS/AeBe only. The journal does not record disks, accretion or outflows. Illustrative mode draws an original, schematic disk, funnels and outflow chosen deterministically per star; nothing is detected or measured."
    onClick={toggleYoungStarEnvironment}>
    Young stars: {active ? 'Illustrative environment' : 'Star only'}
  </button>;
}
