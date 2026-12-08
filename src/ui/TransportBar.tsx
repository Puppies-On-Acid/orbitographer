import { formatWarp, WARP_STEPS } from '../domain/clock.ts';
import { CalendarIcon, NowIcon, OrbitFitIcon, PauseIcon, PlayIcon } from './icons.tsx';

type Props = {
  simDate: string;
  warp: number;
  fitSpeed: number | null;
  onWarp: (warp: number) => void;
  onDate: () => void;
  onNow: () => void;
};

/**
 * Issue #162: the simulation transport. Presentation only: every control
 * keeps its previous behaviour (Pause, 1x resume from the current simulated
 * time, acceleration steps and a custom FIT speed, exact Elite date/time,
 * reset to now, fit the selected orbit to 30 s). FIT ORBIT changes playback
 * speed only; it is unrelated to Fit System, which frames the camera.
 */
export function TransportBar({ simDate, warp, fitSpeed, onWarp, onDate, onNow }: Props) {
  const custom = !WARP_STEPS.includes(warp);
  // "3312-12-03 04:14:20 UTC (Elite)": the suffix may hide in narrow viewports
  // (the caption and tooltip still say UTC); the date and time never truncate.
  const suffixAt = simDate.indexOf(' UTC');
  const clockMain = suffixAt > 0 ? simDate.slice(0, suffixAt) : simDate;
  const clockSuffix = suffixAt > 0 ? simDate.slice(suffixAt) : '';
  return <div className="time-dock" role="group" aria-label="Simulation time">
    <div className="time-left" data-tooltip="Simulated Elite Dangerous calendar time in UTC (year 3312 corresponds to 2026)">
      <div className="time-caption">Elite simulation time</div>
      <div className="utc-time" aria-live="off" aria-label={simDate}>{clockMain}<span className="utc-suffix">{clockSuffix}</span></div>
    </div>
    <div className="time-controls">
      <div className="transport-cluster" role="group" aria-label="Playback">
        <button type="button" className={'transport-button' + (warp === 0 ? ' transport-active' : '')}
          aria-pressed={warp === 0} aria-label="Pause simulation"
          data-tooltip="Pause simulation" onClick={() => onWarp(0)}><PauseIcon /></button>
        <button type="button" className={'transport-button' + (warp === 1 ? ' transport-active' : '')}
          aria-pressed={warp === 1} aria-label="Continue at 1× from the current simulated time"
          data-tooltip="Continue at 1× (real time) from the current simulated time" onClick={() => onWarp(1)}><PlayIcon /></button>
      </div>
      <label className="speed-block">
        <span className="time-caption">Time acceleration</span>
        <select className="speed-select" aria-label="Time acceleration"
          value={custom ? 'custom' : String(warp)}
          onChange={e => { if (e.target.value !== 'custom') onWarp(Number(e.target.value)); }}>
          {WARP_STEPS.map(value => <option key={value} value={value}>{formatWarp(value)}</option>)}
          {custom && <option value="custom">{formatWarp(warp)} · fit</option>}
        </select>
      </label>
    </div>
    <div className="time-actions">
      <button className="transport-text-button date-time-button" type="button"
        data-tooltip="Set an exact Elite Dangerous UTC date and time" aria-label="Set an exact Elite date and time"
        onClick={onDate}><CalendarIcon /><span>Date…</span></button>
      <button className="transport-text-button reset-time-button" type="button"
        data-tooltip="Reset simulation clock to the current UTC time"
        aria-label="Reset simulation clock to now" onClick={onNow}><NowIcon /><span>Now</span></button>
      <button className="fit-button" type="button" disabled={fitSpeed === null}
        data-tooltip={fitSpeed === null ? 'Select a body with a recorded orbital period to fit its orbit to 30 seconds'
          : "Set playback speed so the selected body's orbital period takes 30 seconds (camera unchanged)"}
        aria-label="Fit selected body's orbital period to 30 seconds"
        onClick={() => fitSpeed !== null && onWarp(fitSpeed)}>
        <OrbitFitIcon /><span>Fit orbit <strong>30 s</strong></span>
      </button>
    </div>
  </div>;
}
