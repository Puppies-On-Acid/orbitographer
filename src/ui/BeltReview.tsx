import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { bodyRadiusInScene, metresPerLinearUnit } from '../domain/displayScale.ts';
import { buildSystemDisplayScaleContext, mapParentOffset } from '../domain/visualScaleV2.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { setPlanetDisplayMode, usePlanetDisplayMode } from '../rendering/planetDisplayView.ts';
import { BELT_REVIEW_FOCUS, BELT_REVIEW_SYSTEMS } from './beltReviewFixture.ts';
import type { BeltReviewSystem } from './beltReviewFixture.ts';

/**
 * DEV-only native review for M3 Priority 8 asteroid belts (`?belt-review=1`).
 * One orrery with fixed review views (system overview, top, edge-on, a
 * framed belt and a low camera inside the belt), LOG/REAL distance, EXAG/REAL
 * size, Exploration/Physical, belts on/off (in-build GPU A/B) and belt-cluster
 * selection. Framing is computed here from display-scale functions that also
 * exist in the pre-P8 build, so before/after captures share one camera.
 * All bodies are SYNTHETIC. Lazy-loaded; absent from dist.
 */
const EPOCH = Date.parse('2026-11-19T00:00:00Z');
const DAY = 86400e3;
type ViewKind = 'overview' | 'top' | 'edge' | 'belt' | 'inside';
const VIEWS: Record<ViewKind, { elevationDeg: number; azimuthDeg: number; label: string }> = {
  overview: { elevationDeg: 28, azimuthDeg: 35, label: 'Overview' },
  top: { elevationDeg: 75, azimuthDeg: 35, label: 'Top' },
  edge: { elevationDeg: 3, azimuthDeg: 35, label: 'Edge' },
  belt: { elevationDeg: 32, azimuthDeg: 210, label: 'Belt' },
  inside: { elevationDeg: 7, azimuthDeg: 120, label: 'Inside' }
};

export default function BeltReview() {
  const params = new URLSearchParams(location.search);
  const [system, setSystem] = useState<BeltReviewSystem>((params.get('system') as BeltReviewSystem) ?? 'pair');
  // "Live scan" simulates a journal update: a NEW tree for the same system
  // (an extra scanned planet), exercising the scene rebuild/continuity path.
  const [liveScans, setLiveScans] = useState(0);
  const snapshots = useMemo(() => {
    const pair = BELT_REVIEW_SYSTEMS.pair();
    for (let k = 0; k < liveScans; k++) pair.bodies.push({ id: 30 + k, name: 'Asteroid Test Pair A ' + (5 + k), kind: 'Planet', scan: { BodyID: 30 + k,
      PlanetClass: 'Rocky body', Radius: 1.6e6, SurfaceTemperature: 150, Parents: [{ Star: 1 }], SemiMajorAxis: (4.6 + k) * 149_597_870_700,
      OrbitalPeriod: 3.2e8, Eccentricity: 0.02, OrbitalInclination: 2, Periapsis: 10, AscendingNode: 40, MeanAnomaly: 80 + 40 * k, timestamp: '2026-11-19T00:00:00Z' } });
    return { pair, binary: BELT_REVIEW_SYSTEMS.binary(), dim: BELT_REVIEW_SYSTEMS.dim() };
  }, [liveScans]);
  const trees = useMemo(() => ({ pair: buildHierarchy(snapshots.pair), binary: buildHierarchy(snapshots.binary), dim: buildHierarchy(snapshots.dim) }), [snapshots]);
  const tree = trees[system], focus = BELT_REVIEW_FOCUS[system];
  const [belts, setBelts] = useState(!params.has('belts-off'));
  const [animate, setAnimate] = useState(false);
  const [linear, setLinear] = useState(false), [realSize, setRealSize] = useState(false);
  const displayMode = usePlanetDisplayMode();
  const [time, setTime] = useState(EPOCH);
  const [selected, setSelected] = useState<number>(focus.host);
  const [focusToken, setFocusToken] = useState(0);
  const [view, setView] = useState<{ kind: ViewKind; belt: number } | null>({ kind: 'overview', belt: 0 });
  const [viewToken, setViewToken] = useState(0);
  const [report, setReport] = useState('');
  useEffect(() => { setSelected(focus.host); setView({ kind: 'overview', belt: 0 }); }, [focus]);
  // A system switch restarts the orrery at wall-clock time after this seek:
  // re-seek once the new scene exists, then re-apply the review view.
  const [seekNonce, setSeekNonce] = useState(0);
  useEffect(() => { const t = window.setTimeout(() => { setSeekNonce(v => v + 1); setViewToken(v => v + 1); }, 450); return () => window.clearTimeout(t); },
    [system, belts, linear, realSize]);
  const seek = useMemo(() => ({ utcMs: time, revision: time + seekNonce }), [time, seekNonce]);
  // ?warp=N: playback rate for high-warp QA (default 600x).
  const warp = animate ? Number(params.get('warp')) || 600 : 0;

  const reviewView = useMemo(() => {
    if (!view) return undefined;
    const preset = VIEWS[view.kind];
    const bodies = [...tree.nodes.values()].filter(n => (n.kind === 'Star' || n.kind === 'Planet') && n.orbit.geometry || n.id === focus.host);
    if (view.kind === 'overview' || view.kind === 'top' || view.kind === 'edge') {
      return { ...preset, fitIds: bodies.map(n => n.id), margin: 1.08, bodyOnly: true, token: viewToken };
    }
    // Frame one belt around the host from display-scale functions only.
    const host = tree.nodes.get(focus.host)!;
    const records = (host.scan.Rings as Record<string, unknown>[]).filter(r => /Belt$/.test(String(r.Name)) && typeof r.OuterRad === 'number');
    const outerM = records[Math.min(view.belt, records.length - 1)].OuterRad as number;
    const mpu = metresPerLinearUnit(tree);
    const hostRadius = bodyRadiusInScene(host.scan.Radius as number, 'Star', realSize ? 'real' : 'exaggerated', mpu) ?? 1;
    const outer = realSize || linear ? outerM / mpu : mapParentOffset(host.id, { x: outerM, y: 0, z: 0 }, buildSystemDisplayScaleContext(tree)).x;
    const margin = outer / hostRadius * (view.kind === 'belt' ? 1.12 : 0.3);
    return { ...preset, fitIds: [focus.host], margin, bodyOnly: true, token: viewToken };
  }, [view, viewToken, tree, focus, realSize, linear]);
  const pick = (kind: ViewKind, belt = 0) => { setView({ kind, belt }); setViewToken(v => v + 1); };
  const selectCluster = (id: number) => { setView(null); setSelected(id); setFocusToken(v => v + 1); };

  useEffect(() => {
    const timer = window.setInterval(() => {
      const raw = document.querySelector<HTMLCanvasElement>('.orbit-canvas')?.dataset.beltSystems;
      if (!raw) { setReport('No P8 belt diagnostics (pre-P8 build or belts off)'); return; }
      const hosts = JSON.parse(raw) as { hostId: number; belts: { name: string; composition: string; pool: number; drawn: number; basis: string; inner: number; outer: number; density: number; hostLight: boolean; others: number; exploration: boolean }[] }[];
      setReport(hosts.flatMap(h => h.belts.map(b => `${b.name.replace(/^Asteroid Test \w+ /, '')}: ${b.composition}, ${b.drawn}/${b.pool} drawn, ${b.basis} ${b.inner.toPrecision(3)}–${b.outer.toPrecision(3)}, density ×${b.density}, host light ${b.hostLight ? 'yes' : 'no'}, +${b.others} stars, ${b.exploration ? 'Exploration' : 'Physical'}`)).join('\n'));
    }, 700);
    return () => window.clearInterval(timer);
  }, []);

  return <main className="belt-review" style={{ height: '100vh', padding: 10, display: 'flex', flexDirection: 'column', gap: 5, background: '#070b13', color: '#e8effa' }}>
    <style>{`.belt-review h1{font-size:18px;margin:0} .belt-review p{margin:0;font-size:12px;color:#b7c4d4}
      .belt-review button{padding:4px 9px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .belt-review button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .belt-review .model{font-size:10.5px;color:#9fb3c8;white-space:pre-wrap}`}</style>
    <h1>Asteroid belts (M3 Priority 8) — SYNTHETIC fixtures · belts {belts ? 'ON' : 'OFF (A/B)'} · {displayMode === 'physical' ? 'Physical' : 'Exploration'}</h1>
    <p>{tree.name}: {focus.label}</p>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
      {(Object.keys(BELT_REVIEW_SYSTEMS) as BeltReviewSystem[]).map(key => <button key={key} aria-pressed={key === system} onClick={() => setSystem(key)}>{'System ' + key}</button>)}
      <button aria-pressed={belts} onClick={() => setBelts(v => !v)}>Belts</button>
      <button aria-pressed={displayMode === 'physical'} onClick={() => setPlanetDisplayMode(displayMode === 'physical' ? 'exploration' : 'physical')}>Physical</button>
      <button aria-pressed={animate} onClick={() => setAnimate(v => !v)}>Animate</button>
      <button aria-pressed={linear} onClick={() => setLinear(v => !v)}>REAL distance</button>
      <button aria-pressed={realSize} onClick={() => setRealSize(v => !v)}>REAL size</button>
    </nav>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
      {(['overview', 'top', 'edge'] as ViewKind[]).map(kind => <button key={kind} aria-pressed={view?.kind === kind} onClick={() => pick(kind)}>{'View ' + VIEWS[kind].label.toLowerCase()}</button>)}
      {focus.clusters.map((_, i) => <button key={'b' + i} aria-pressed={view?.kind === 'belt' && view.belt === i} onClick={() => pick('belt', i)}>{'View belt ' + (i + 1)}</button>)}
      {focus.clusters.map((_, i) => <button key={'i' + i} aria-pressed={view?.kind === 'inside' && view.belt === i} onClick={() => pick('inside', i)}>{'View inside ' + (i + 1)}</button>)}
      {focus.clusters.map((id, i) => <button key={'c' + id} aria-pressed={selected === id} onClick={() => selectCluster(id)}>{'Select cluster ' + (i + 1)}</button>)}
      <button onClick={() => setLiveScans(v => v + 1)}>Live scan</button>
      <button onClick={() => setTime(EPOCH)}>Epoch</button>
      <button onClick={() => setTime(t => t + 30 * DAY)}>+30 days</button>
      <span style={{ fontSize: 12 }} data-review-utc={time}>{new Date(time).toISOString().replace('.000Z', 'Z')}</span>
    </nav>
    <div style={{ position: 'relative', flex: 1, minHeight: 200, display: 'flex' }}>
      <OrreryScene tree={tree} selectedId={selected} warp={warp} distanceMode={linear ? 'linear' : 'logarithmic'} bodySizeMode={realSize ? 'real' : 'exaggerated'}
        showOrbitLines showBodyLabels={false} surfaceMode="m3-preview" precisionPair={null} focusToken={focusToken} resetTimeToken={0}
        seekRequest={seek} onSelect={id => { if (id !== null) setSelected(id); }} onTime={() => {}} reviewBelts={belts} reviewView={reviewView} />
      <output className="model" style={{ position: 'absolute', left: 8, bottom: 6, maxWidth: '70%', pointerEvents: 'none' }} data-belt-report>{report}</output>
    </div>
  </main>;
}
