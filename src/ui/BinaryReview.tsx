import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { instantaneousInteraction, screenSystemInteractions } from '../domain/binaryInteraction.ts';
import { tidalLanternDemo } from '../domain/binaryDemo.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { setStellarInteractions, useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { InteractionPanel } from './InteractionPanel.tsx';
import { BINARY_REVIEW_CASES, binaryReviewMassMismatch, binaryReviewTriple } from './binaryReviewFixture.ts';
import type { BinaryReviewCase } from './binaryReviewFixture.ts';

/**
 * DEV-only native review for M3 Priority 5 Stage B (`?binary-review=1`):
 * SYNTHETIC interacting-binary fixtures in the shared orrery, with the
 * Stellar-interactions toggle, LOG/REAL distance, EXAG/REAL size, fixed
 * camera views, orbital-phase seeking and the inspector diagnostics.
 * Lazy-loaded; absent from dist.
 */
const EPOCH = Date.parse('2026-11-18T12:00:00Z');
const triple: BinaryReviewCase = { key: 'triple', label: 'Hierarchical triple', description: 'Star A beside the B–C sub-binary: only B–C is screened (RLOF onto an ordinary star); A is never paired.', system: binaryReviewTriple(), donorId: 2, accretorId: 3 };
const lantern: BinaryReviewCase = { key: 'lantern', label: 'Tidal Lantern demo', description: 'The in-app demo: B supergiant → black hole and M dwarf → DA white dwarf sub-binaries.', system: tidalLanternDemo(), donorId: 2, accretorId: 3 };
const mismatch: BinaryReviewCase = { key: 'mass-mismatch', label: 'Axis–mass mismatch', description: 'The RLOF → black hole pair with the black-hole StellarMass contradicting the barycentric axes by 16 %: screening withheld (unknown), nothing drawn even in AUTO; recorded values and the a·M check stay in the inspector.', system: binaryReviewMassMismatch(), donorId: 1, accretorId: 2 };
const CASES: readonly BinaryReviewCase[] = [...BINARY_REVIEW_CASES, triple, lantern, mismatch];
const VIEWS = { top: [80, 0], oblique: [32, -40], edge: [3, 0] } as const;
type ViewName = keyof typeof VIEWS;

export default function BinaryReview() {
  const params = new URLSearchParams(location.search);
  const [index, setIndex] = useState(Math.max(0, CASES.findIndex(c => c.key === params.get('case'))));
  const current = CASES[index];
  const tree = useMemo(() => buildHierarchy(current.system), [current]);
  const screen = useMemo(() => screenSystemInteractions(tree), [tree]);
  const assessment = screen.assessments.find(a => a.pair.bodyIds.includes(current.donorId) && a.pair.bodyIds.includes(current.accretorId)) ?? null;
  const enabled = useStellarInteractions();
  const [linear, setLinear] = useState(false), [realSize, setRealSize] = useState(false), [animate, setAnimate] = useState(false);
  const [view, setView] = useState<ViewName>('oblique');
  const [phase, setPhase] = useState(0.15);
  const period = assessment?.orbit.periodSec ?? 86400;
  // Periastron / apastron times from the physical worldlines (eccentric case).
  const extremes = useMemo(() => {
    if (!assessment?.orbit.phaseKnown) return null;
    let min = { t: 0, d: Infinity }, max = { t: 0, d: -Infinity };
    for (let i = 0; i < 720; i++) {
      const d = instantaneousInteraction(tree, assessment, EPOCH + period * 1000 * i / 720).separationM ?? 0;
      if (d < min.d) min = { t: i / 720, d }; if (d > max.d) max = { t: i / 720, d };
    }
    return { periastron: min.t, apastron: max.t };
  }, [tree, assessment, period]);
  const utcMs = EPOCH + phase * period * 1000;
  const [nonce, setNonce] = useState(0);
  // A system switch restarts the orrery clock: re-seek and re-frame after it.
  // A new phase is a new UTC, so it re-seeks the orrery like a system or scale change.
  useEffect(() => { const t = window.setTimeout(() => setNonce(v => v + 1), 450); return () => window.clearTimeout(t); }, [index, linear, realSize, phase]);
  const seek = useMemo(() => ({ utcMs, revision: 1 + nonce }), [utcMs, nonce]);
  const [viewToken, setViewToken] = useState(0);
  useEffect(() => { const t = window.setTimeout(() => setViewToken(v => v + 1), 650); return () => window.clearTimeout(t); }, [index, linear, realSize, view, nonce, phase]);
  const fitIds = current.key === 'lantern' ? [2, 3] : [current.donorId, current.accretorId];
  const reviewView = useMemo(() => ({ elevationDeg: VIEWS[view][0], azimuthDeg: VIEWS[view][1], fitIds, margin: current.key === 'triple' ? 1.6 : 1.35, token: viewToken }),
    // Applied once per token: the effect above bumps it after any change.
    [viewToken]);
  return <main className="binary-review" data-case={current.key} data-utc={utcMs} style={{ height: '100vh', padding: 10, display: 'flex', gap: 10, background: '#070b13', color: '#e8effa', boxSizing: 'border-box' }}>
    <style>{`.binary-review h1{font-size:17px;margin:0} .binary-review p{margin:0;font-size:12px;color:#b7c4d4}
      .binary-review nav button{padding:4px 8px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px;font-size:11.5px}
      .binary-review nav button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .binary-review .side{width:390px;flex:0 0 390px;overflow:auto;background:#0b1320;border:1px solid #1f2d3f;border-radius:6px;padding:4px 10px}`}</style>
    <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <h1>Interacting binaries (M3 P5 Stage B) — SYNTHETIC · {current.label} · interactions {enabled ? 'AUTO' : 'OFF'}</h1>
      <p>{current.description}</p>
      <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        {CASES.map((c, i) => <button key={c.key} data-case-key={c.key} aria-pressed={i === index} onClick={() => setIndex(i)}>{c.label}</button>)}
      </nav>
      <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        <button aria-pressed={enabled} onClick={() => setStellarInteractions(!enabled)}>Interactions</button>
        <button aria-pressed={linear} onClick={() => setLinear(v => !v)}>REAL distance</button>
        <button aria-pressed={realSize} onClick={() => setRealSize(v => !v)}>REAL size</button>
        <button aria-pressed={animate} onClick={() => setAnimate(v => !v)}>Animate</button>
        {(Object.keys(VIEWS) as ViewName[]).map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{'View ' + v}</button>)}
        {[0, 0.15, 0.25, 0.5, 0.75].map(p => <button key={p} aria-pressed={phase === p} onClick={() => setPhase(p)}>{'Phase ' + p}</button>)}
        {extremes && <><button aria-pressed={phase === extremes.periastron} onClick={() => setPhase(extremes.periastron)}>Periastron</button>
          <button aria-pressed={phase === extremes.apastron} onClick={() => setPhase(extremes.apastron)}>Apastron</button></>}
      </nav>
      <div className="binary-review-orrery" style={{ position: 'relative', flex: 1, minHeight: 200, display: 'flex' }}>
        <OrreryScene tree={tree} selectedId={current.donorId} warp={animate ? 2000 : 0} distanceMode={linear ? 'linear' : 'logarithmic'}
          bodySizeMode={realSize ? 'real' : 'exaggerated'} showOrbitLines showBodyLabels surfaceMode="original" precisionPair={null}
          focusToken={0} resetTimeToken={0} seekRequest={seek} onSelect={() => {}} onTime={() => {}} reviewView={reviewView} />
      </div>
    </section>
    <aside className="side inspector">
      {assessment ? <InteractionPanel tree={tree} assessment={assessment} utcMs={utcMs} enabled={enabled} physicalScale={linear && realSize} />
        : <p>No resolved pair.</p>}
      <p style={{ marginTop: 8 }}>Screened pairs: {screen.assessments.map(a => a.key.split(':')[1] + ' ' + a.regime).join(' · ')}{screen.excluded.length ? ' · excluded: ' + screen.excluded.map(e => e.reason + ' ' + e.starIds.join('/')).join(', ') : ''}</p>
    </aside>
  </main>;
}
