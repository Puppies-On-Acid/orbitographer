import { useBrownDwarfView, toggleBrownDwarfView } from '../rendering/brownDwarfView.ts';
export function BrownDwarfView() {
  const active = useBrownDwarfView();
  return <button type="button" className="scene-mode brown-dwarf-view" aria-pressed={active}
    title="L/T/Y only. Visible-light mode shows dim self-emission that is brighter and warmer where clouds thin over deeper, hotter layers (illustrative), not calibrated photometry. Enhanced exposure reveals illustrative clouds, not measured chemistry or infrared false color."
    onClick={toggleBrownDwarfView}>
    Brown dwarfs: {active ? 'Enhanced exposure (illustrative)' : 'Visible light (approximate)'}
  </button>;
}
