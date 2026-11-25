import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { ringModel } from '../domain/planetaryRings.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { probeTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import { RING_REVIEW_GROUPS, ringReviewBinary, ringReviewSingle } from './ringReviewFixture.ts';

/**
 * DEV-only native review for M3 Priority 6 planetary rings (`?ring-review=1`).
 * Four inspector previews per group (ring-plane framing where given) plus the
 * shared orrery with fixed review views, LOG/REAL distance and EXAG/REAL size.
 * "Rings" switches rings and ring shadows off in-build (A/B GPU cost); the
 * "Animate" toggle forces continuous rendering for timing samples. All
 * bodies are SYNTHETIC. Lazy-loaded; absent from dist.
 */
const EPOCH = Date.parse('2026-11-18T00:00:00Z');
const DAY = 86400e3;
const systems = { single: ringReviewSingle(), binary: ringReviewBinary() };
const ORRERY_VIEWS = { oblique: { elevationDeg: 24, azimuthDeg: 35 }, top: { elevationDeg: 75, azimuthDeg: 35 }, edge: { elevationDeg: 2, azimuthDeg: 35 } } as const;

export default function RingReview() {
  useEffect(() => probeTerrestrialLibrary(), []);
  const trees = useMemo(() => ({ single: buildHierarchy(systems.single), binary: buildHierarchy(systems.binary) }), []);
  const [group, setGroup] = useState(0);
  const params = new URLSearchParams(location.search);
  const [rings, setRings] = useState(!params.has('rings-off'));
  const [art, setArt] = useState(!params.has('base-art'));
  const [animate, setAnimate] = useState(false);
  const [linear, setLinear] = useState(false), [realSize, setRealSize] = useState(false);
  const [time, setTime] = useState(EPOCH);
  const current = RING_REVIEW_GROUPS[group];
  const tree = trees[current.system], system = systems[current.system];
  const [selected, setSelected] = useState<number>(current.bodies[0][0]);
  const [focusToken, setFocusToken] = useState(0);
  const [orreryView, setOrreryView] = useState<keyof typeof ORRERY_VIEWS | null>(null);
  const [viewToken, setViewToken] = useState(0);
  const [contextNote, setContextNote] = useState('');
  useEffect(() => { setSelected(current.bodies[0][0]); }, [current]);
  useEffect(() => { const t = window.setTimeout(() => setFocusToken(v => v + 1), 600); return () => window.clearTimeout(t); }, [selected, linear, realSize, group]);
  // A system switch restarts the orrery at wall-clock time after this seek:
  // re-seek once the new scene exists so orrery and inspector share the UTC.
  const [seekNonce, setSeekNonce] = useState(0);
  useEffect(() => { const t = window.setTimeout(() => setSeekNonce(v => v + 1), 400); return () => window.clearTimeout(t); }, [current.system, rings, art]);
  const seek = useMemo(() => ({ utcMs: time, revision: time + seekNonce }), [time, seekNonce]);
  const warp = animate ? 600 : 0;
  // ?orrery-fit=body&orrery-margin=N: identical framing in builds with and without ring-aware fitting (A/B).
  const bodyOnly = params.get('orrery-fit') === 'body', margin = Number(params.get('orrery-margin')) || 1.15;
  const reviewView = useMemo(() => orreryView ? { ...ORRERY_VIEWS[orreryView], fitIds: [selected], margin, bodyOnly, token: viewToken } : undefined,
    [orreryView, selected, viewToken, margin, bodyOnly]);
  const pickView = (key: keyof typeof ORRERY_VIEWS) => { setOrreryView(key); setViewToken(v => v + 1); };
  const loseContext = () => {
    const ext = document.querySelector<HTMLCanvasElement>('figure canvas')?.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    if (ext) { ext.loseContext(); setContextNote('Inspector context loss requested.'); } else setContextNote('Context-loss extension unavailable.');
  };
  const selectedBody = tree.nodes.get(selected);
  const selectedModel = selectedBody ? ringModel(selectedBody.scan, selectedBody.kind, system.address, selectedBody.id) : null;
  return <main className="ring-review" style={{ height: '100vh', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, background: '#070b13', color: '#e8effa' }}>
    <style>{`.ring-review h1{font-size:19px;margin:0} .ring-review p{margin:0;font-size:12px;color:#b7c4d4}
      .ring-review button:not(.body-preview-focus){padding:4px 9px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .ring-review button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .ring-review .body-hero-art{height:min(34vh,330px);border:none;background:#03050a}
      .ring-review .terrestrial-model-notice,.ring-review .physical-light-notice,.ring-review .atmosphere-model-notice,.ring-review .ring-model-notice,.ring-review .stellar-model-notice{font-size:10.5px;white-space:normal}
      .ring-review .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
      .ring-review figure{margin:0;min-width:0} .ring-review figcaption{font-size:12px;font-weight:600;margin:2px 0}
      .ring-review .model{font-size:10.5px;color:#9fb3c8;white-space:pre-wrap;max-height:4.2em;overflow:auto}`}</style>
    <h1>Planetary rings (M3 Priority 6) — SYNTHETIC fixtures · {art ? '2K art' : 'BASE art'} · rings {rings ? 'ON' : 'OFF (A/B)'}</h1>
    <p>{current.description}</p>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {RING_REVIEW_GROUPS.map((g, i) => <button key={g.key} aria-pressed={i === group} onClick={() => setGroup(i)}>{g.label}</button>)}
      <button aria-pressed={rings} onClick={() => setRings(v => !v)}>Rings</button>
      <button aria-pressed={art} onClick={() => setArt(v => !v)}>2K art</button>
      <button aria-pressed={animate} onClick={() => setAnimate(v => !v)}>Animate</button>
      <button aria-pressed={linear} onClick={() => setLinear(v => !v)}>REAL distance</button>
      <button aria-pressed={realSize} onClick={() => setRealSize(v => !v)}>REAL size</button>
    </nav>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
      {(Object.keys(ORRERY_VIEWS) as (keyof typeof ORRERY_VIEWS)[]).map(key => <button key={key} aria-pressed={orreryView === key} onClick={() => pickView(key)}>{'Orrery ' + key}</button>)}
      <button onClick={() => setTime(EPOCH)}>Epoch</button>
      <button onClick={() => setTime(t => t + 30 * DAY)}>+30 days</button>
      <button onClick={() => setTime(t => t + 365.25 * DAY)}>+1 year</button>
      <button onClick={loseContext}>Test context recovery</button>
      <span style={{ fontSize: 12 }} data-review-utc={time}>{new Date(time).toISOString().replace('.000Z', 'Z')} {contextNote}</span>
    </nav>
    <div className="grid">
      {current.bodies.map(([id, label, view], index) => {
        const body = tree.nodes.get(id)!;
        const model = ringModel(body.scan, body.kind, system.address, body.id);
        return <figure key={id + ':' + index + ':' + current.key} data-body={id}>
          <figcaption>{label}</figcaption>
          <BodyPreview3D inlineModelNotes body={body} lightingTree={tree} systemAddress={system.address} surfaceMode={art ? 'm3-preview' : 'original'}
            reviewRingView={view} reviewRings={rings} simTime={time} warp={warp} onFocusBody={() => setSelected(id)} />
          <div className="model">{model ? model.rings.map(r => `${r.name.replace(/^Annulus Test (Binary )?/, '')}: ${r.composition}, ${r.archetype}, τ ${r.meanTau.toPrecision(2)}`
            + (r.surfaceDensityKgM2 !== null ? `, Σ ${r.surfaceDensityKgM2.toPrecision(3)} kg/m²` : ', mass n/a')).join('\n')
            + (model.issues.length ? '\nChecks: ' + model.issues.map(i => i.kind).join(', ') : '') : 'No ring records'}</div>
        </figure>;
      })}
    </div>
    <div style={{ position: 'relative', flex: 1, minHeight: 200, display: 'flex' }}>
      <OrreryScene tree={tree} selectedId={selected} warp={warp} distanceMode={linear ? 'linear' : 'logarithmic'} bodySizeMode={realSize ? 'real' : 'exaggerated'}
        showOrbitLines showBodyLabels surfaceMode={art ? 'm3-preview' : 'original'} precisionPair={null} focusToken={focusToken} resetTimeToken={0}
        seekRequest={seek} onSelect={id => setSelected(id)} onTime={() => {}} reviewRings={rings} reviewView={reviewView} />
      <output className="model" style={{ position: 'absolute', left: 8, bottom: 6, maxWidth: '46%', pointerEvents: 'none' }} data-selected-rings>
        {selectedModel ? selectedModel.summary : 'Selected body has no ring records'}</output>
    </div>
  </main>;
}
