import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { assessAtmosphere, verticalOpticalDepth } from '../domain/atmosphereOptics.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { probeTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import { ATMOSPHERE_REVIEW_GROUPS, atmosphereReviewBinary, atmosphereReviewChemistry, atmosphereReviewSingle } from './atmosphereReviewFixture.ts';
import { setAtmosphericDetail, useAtmosphericDetail } from '../rendering/atmosphericDetailView.ts';
import { PlanetDisplayView } from './PlanetDisplayView.tsx';

/**
 * DEV-only native review for M3 Priority 5 Stage A atmospheric scattering
 * (`?atmosphere-review=1`). Four inspector previews per group in the private
 * 2K art mode with the unchanged physical multi-star lighting, plus the
 * shared orrery (LOG/REAL distance and EXAG/REAL size toggles). The
 * atmosphere can be switched off in-build for A/B looks and GPU cost, and
 * the "Animate" toggle forces continuous rendering for timing samples.
 * SYNTHETIC fixtures only. Lazy-loaded; absent from dist.
 */
const EPOCH = Date.parse('2026-11-18T00:00:00Z');
const systems = { single: atmosphereReviewSingle(), binary: atmosphereReviewBinary(), chemistry: atmosphereReviewChemistry() };

export default function AtmosphereReview() {
  useEffect(() => probeTerrestrialLibrary(), []);
  const trees = useMemo(() => ({ single: buildHierarchy(systems.single), binary: buildHierarchy(systems.binary), chemistry: buildHierarchy(systems.chemistry) }), []);
  const detail = useAtmosphericDetail();
  const [group, setGroup] = useState(() => ATMOSPHERE_REVIEW_GROUPS.findIndex(item => item.key === 'correction-pressure'));
  const [angle, setAngle] = useState(55);
  const [atmosphere, setAtmosphere] = useState(!new URLSearchParams(location.search).has('atmosphere-off'));
  const [animate, setAnimate] = useState(false);
  const [linear, setLinear] = useState(false), [realSize, setRealSize] = useState(false);
  const current = ATMOSPHERE_REVIEW_GROUPS[group];
  const tree = trees[current.system], system = systems[current.system];
  const [selected, setSelected] = useState<number>(current.bodies[0][0]);
  const [focusToken, setFocusToken] = useState(0);
  useEffect(() => { setSelected(current.bodies[0][0]); }, [current]);
  useEffect(() => { const t = window.setTimeout(() => setFocusToken(v => v + 1), 600); return () => window.clearTimeout(t); }, [selected, linear, realSize, group]);
  // A system switch restarts the orrery at wall-clock time after this seek:
  // re-seek once the new scene exists so orrery and inspector share the UTC.
  const [seekNonce, setSeekNonce] = useState(0);
  useEffect(() => { const t = window.setTimeout(() => setSeekNonce(v => v + 1), 400); return () => window.clearTimeout(t); }, [current.system, atmosphere]);
  const seek = useMemo(() => ({ utcMs: EPOCH, revision: 1 + seekNonce }), [seekNonce]);
  const warp = animate ? 600 : 0;
  return <main className="atmosphere-review" style={{ height: '100vh', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, background: '#070b13', color: '#e8effa' }}>
    <style>{`.atmosphere-review h1{font-size:19px;margin:0} .atmosphere-review p{margin:0;font-size:12px;color:#b7c4d4}
      .atmosphere-review button:not(.body-preview-focus){padding:4px 9px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .atmosphere-review button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .atmosphere-review .body-hero-art{height:min(36vh,340px);border:none;background:#03050a}
      .atmosphere-review .terrestrial-model-notice,.atmosphere-review .physical-light-notice,.atmosphere-review .atmosphere-model-notice{font-size:10.5px;white-space:normal}
      .atmosphere-review .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
      .atmosphere-review figure{margin:0;min-width:0} .atmosphere-review figcaption{font-size:12px;font-weight:600;margin:2px 0}
      .atmosphere-review .tau{font-size:10.5px;color:#9fb3c8}`}</style>
    <h1>Atmospheric scattering (M3 Priority 5 Stage A) — SYNTHETIC fixtures · 2K art · atmosphere {atmosphere ? 'ON' : 'OFF (A/B)'}</h1>
    <p>{current.description}</p>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <PlanetDisplayView />
      <button aria-pressed={detail === 'enhanced'} onClick={() => setAtmosphericDetail(detail === 'enhanced' ? 'natural' : 'enhanced')}>Enhanced detail</button>
      {ATMOSPHERE_REVIEW_GROUPS.map((g, i) => <button key={g.key} aria-pressed={i === group} onClick={() => setGroup(i)}>{g.label}</button>)}
      {[20, 55, 100, 160].map(a => <button key={a} aria-pressed={angle === a} onClick={() => setAngle(a)}>{'View ' + a + '°'}</button>)}
      <button aria-pressed={atmosphere} onClick={() => setAtmosphere(v => !v)}>Atmosphere</button>
      <button aria-pressed={animate} onClick={() => setAnimate(v => !v)}>Animate</button>
      <button aria-pressed={linear} onClick={() => setLinear(v => !v)}>REAL distance</button>
      <button aria-pressed={realSize} onClick={() => setRealSize(v => !v)}>REAL size</button>
    </nav>
    <div className="grid">
      {current.bodies.map(([id, label]) => {
        const body = tree.nodes.get(id)!;
        const assessment = assessAtmosphere(body.scan);
        const tau = assessment?.optics ? verticalOpticalDepth(assessment.optics) : null;
        return <figure key={id + ':' + current.key} data-body={id} data-atmosphere-state={assessment?.state ?? 'n/a'}>
          <figcaption>{label}</figcaption>
          <BodyPreview3D inlineModelNotes body={body} lightingTree={tree} systemAddress={system.address} surfaceMode="m3-preview" reviewAngle={angle}
            reviewAtmosphere={atmosphere} simTime={EPOCH} warp={warp} onFocusBody={() => setSelected(id)} />
          <div className="tau">{tau ? 'Vertical τ R/G/B ' + tau.map(t => t < 10 ? t.toPrecision(2) : t.toFixed(0)).join(' / ') : 'No atmospheric column drawn'}</div>
        </figure>;
      })}
    </div>
    <div style={{ position: 'relative', flex: 1, minHeight: 180, display: 'flex' }}>
      <OrreryScene tree={tree} selectedId={selected} warp={warp} distanceMode={linear ? 'linear' : 'logarithmic'} bodySizeMode={realSize ? 'real' : 'exaggerated'}
        showOrbitLines showBodyLabels surfaceMode="m3-preview" precisionPair={null} focusToken={focusToken} resetTimeToken={0}
        seekRequest={seek} onSelect={id => setSelected(id)} onTime={() => {}} reviewAtmosphere={atmosphere} />
    </div>
  </main>;
}
