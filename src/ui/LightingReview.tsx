import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { computeSystemIllumination } from '../domain/stellarRadiometry.ts';
import { displayLightSet, systemLightingExposure } from '../rendering/lightingDisplay.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { BodyPreview3D, planetLightingNotice } from '../rendering/BodyPreview3D.tsx';
import { lightingFixtures } from './lightingReviewFixture.ts';
import { PlanetDisplayView } from './PlanetDisplayView.tsx';

/**
 * DEV-only native review for M3 Priority 3.5 physical multi-star lighting
 * (`?lighting-review=1`). Orrery and inspector are driven by the same UTC;
 * the table lists the domain's physical per-star W/m^2 and the display key.
 * SYNTHETIC fixtures only; never journal data. Lazy-loaded; absent from dist.
 */
const fixtures = lightingFixtures();
const EPOCH = Date.parse('2026-11-18T00:00:00Z');
const DAY = 86400e3;

export default function LightingReview() {
  const [index, setIndex] = useState(0);
  const fixture = fixtures[index];
  const tree = useMemo(() => buildHierarchy(fixture.system), [fixture]);
  const [focusId, setFocusId] = useState(fixture.focus[0][0]);
  const [linear, setLinear] = useState(false), [realSize, setRealSize] = useState(false);
  const [time, setTime] = useState(EPOCH), [rate, setRate] = useState(0);
  const [focusToken, setFocusToken] = useState(0), [contextNote, setContextNote] = useState('');
  useEffect(() => { setFocusId(fixture.focus[0][0]); setTime(EPOCH); }, [fixture]);
  useEffect(() => {
    if (!rate) return;
    let last = performance.now();
    const timer = window.setInterval(() => { const now = performance.now(); setTime(t => t + (now - last) * rate); last = now; }, 500);
    return () => window.clearInterval(timer);
  }, [rate]);
  useEffect(() => { const timer = window.setTimeout(() => setFocusToken(v => v + 1), 600); return () => window.clearTimeout(timer); }, [focusId, linear, realSize, index]);
  // Switching fixture rebuilds the orrery, which starts a new system session
  // at wall-clock time AFTER this render's seek effect. Re-seek once the new
  // scene exists so orrery and inspector share the same UTC.
  const [seekNonce, setSeekNonce] = useState(0);
  useEffect(() => { const timer = window.setTimeout(() => setSeekNonce(v => v + 1), 400); return () => window.clearTimeout(timer); }, [index]);
  const seek = useMemo(() => ({ utcMs: time, revision: time + seekNonce }), [time, seekNonce]);
  const body = tree.nodes.get(focusId) ?? tree.nodes.get(fixture.focus[0][0])!;
  const illumination = computeSystemIllumination(tree, time, body.id);
  const set = displayLightSet(illumination, systemLightingExposure(tree));
  const name = (id: number) => (tree.nodes.get(id)?.name ?? String(id)).replace(/^Lumen Test |^(Lucent Crown|Vermilion Reach|Cobalt Throne) /, '');
  const loseContext = () => {
    const ext = document.querySelector<HTMLCanvasElement>('.body-preview-canvas')?.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    if (ext) { ext.loseContext(); setContextNote('Inspector context loss requested.'); } else setContextNote('Context-loss extension unavailable.');
  };
  const button = (label: string, pressed: boolean, onClick: () => void) =>
    <button key={label} aria-pressed={pressed} onClick={onClick}>{label}</button>;
  return <main className="lighting-review" style={{ height: '100vh', padding: 14, display: 'flex', flexDirection: 'column', gap: 8, background: '#070b13', color: '#e8effa' }}>
    <style>{`.lighting-review h1{font-size:21px;margin:0} .lighting-review p{margin:0;font-size:12.5px}
      .lighting-review button:not(.body-preview-focus){padding:4px 9px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .lighting-review button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .lighting-review .body-hero-art{height:min(46vh,430px);border:none;background:#03050a}
      .lighting-review .body-preview-focus:hover{filter:none}
      .lighting-review table{font-size:11.5px;border-collapse:collapse} .lighting-review td,.lighting-review th{padding:1px 8px;text-align:right}
      .lighting-review .physical-light-notice{font-size:11px;color:#aab9ce} .lighting-review .notice-detail{font-size:11px;color:#aab9ce}`}</style>
    <h1>Physical multi-star lighting (M3 Priority 3.5) — SYNTHETIC fixtures</h1>
    <p>{fixture.description}</p>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{fixtures.map((f, i) => button(f.label, i === index, () => setIndex(i)))}</nav>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <PlanetDisplayView />
      {fixture.focus.map(([id, label]) => button(label, focusId === id, () => setFocusId(id)))}
      {button('REAL distance', linear, () => setLinear(!linear))}
      {button('REAL size', realSize, () => setRealSize(!realSize))}
      {button('Reset epoch', false, () => { setRate(0); setTime(EPOCH); })}
      {button('Seek +30 days', false, () => setTime(t => t + 30 * DAY))}
      {button('Seek +1 year', false, () => setTime(t => t + 365.25 * DAY))}
      {button('Play 100000x', rate === 100000, () => setRate(rate === 100000 ? 0 : 100000))}
      {button('Test context recovery', false, loseContext)}
      <span style={{ fontSize: 12 }}>{new Date(time).toISOString().replace('.000Z', 'Z')} {contextNote}</span>
    </nav>
    <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 14, flex: 1, minHeight: 0 }}>
      <div style={{ position: 'relative', minHeight: 300, height: '100%', display: 'flex' }}>
        <OrreryScene tree={tree} selectedId={body.id} warp={rate} distanceMode={linear ? 'linear' : 'logarithmic'} bodySizeMode={realSize ? 'real' : 'exaggerated'}
          showOrbitLines showBodyLabels surfaceMode="original" precisionPair={null} focusToken={focusToken} resetTimeToken={0}
          seekRequest={seek} onSelect={id => { if (tree.nodes.get(id)?.kind === 'Planet') setFocusId(id); }} onTime={() => {}} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <BodyPreview3D inlineModelNotes body={body} lightingTree={tree} systemAddress={tree.address} surfaceMode="original"
          simTime={time} warp={rate} onFocusBody={() => setFocusToken(v => v + 1)} />
        <p className="notice-detail">{planetLightingNotice(tree, body, time).text}</p>
        <table data-lighting-table>
          <thead><tr><th style={{ textAlign: 'left' }}>Star</th><th>status</th><th>T (K)</th><th>d (AU)</th><th>W/m² bolometric</th><th>visible Y</th><th>share</th></tr></thead>
          <tbody>{illumination.contributions.map(c => {
            const scan = tree.nodes.get(c.sourceId)!.scan;
            return <tr key={c.sourceId}><td style={{ textAlign: 'left' }}>{name(c.sourceId)}</td><td>{c.status}</td><td>{String(scan.SurfaceTemperature ?? '—')}</td>
              <td>{c.distanceM ? (c.distanceM / 149_597_870_700).toFixed(3) : '—'}</td><td>{c.bolometricWm2.toPrecision(4)}</td>
              <td>{c.visibleXyzWm2[1].toPrecision(3)}</td><td>{illumination.totalVisibleXyzWm2[1] > 0 ? (100 * c.visibleXyzWm2[1] / illumination.totalVisibleXyzWm2[1]).toFixed(1) + '%' : '—'}</td></tr>;
          })}</tbody>
          <tfoot><tr><td style={{ textAlign: 'left' }}>Total</td><td>{illumination.status}</td><td></td><td></td>
            <td>{illumination.totalBolometricWm2.toPrecision(4)}</td><td>{illumination.totalVisibleXyzWm2[1].toPrecision(3)}</td>
            <td>key {set.key.toFixed(2)}{set.merged.sources ? ' · merged ' + set.merged.sources : ''}</td></tr></tfoot>
        </table>
      </div>
    </div>
  </main>;
}
