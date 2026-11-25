import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { terrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { probeTerrestrialLibrary, useTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import { TERRESTRIAL_REVIEW_GROUPS, terrestrialReviewSystem } from './terrestrialReviewFixture.ts';

/**
 * DEV-only native review for M3 Priority 4 terrestrial materials
 * (`?terrestrial-review=1`). Four inspector previews per group, all in the
 * private 2K art mode with physical lighting from one synthetic G star, plus
 * the shared orrery. SYNTHETIC fixtures only. Lazy-loaded; absent from dist.
 */
const EPOCH = Date.parse('2026-11-18T00:00:00Z');
const system = terrestrialReviewSystem();

export default function TerrestrialReview() {
  useEffect(() => probeTerrestrialLibrary(), []);
  const library = useTerrestrialLibrary();
  const tree = useMemo(() => buildHierarchy(system), []);
  const [group, setGroup] = useState(0);
  const [angle, setAngle] = useState(55);
  const [selected, setSelected] = useState<number>(TERRESTRIAL_REVIEW_GROUPS[0].bodies[0][0]);
  const [focusToken, setFocusToken] = useState(0);
  const current = TERRESTRIAL_REVIEW_GROUPS[group];
  useEffect(() => { setSelected(current.bodies[0][0]); }, [current]);
  useEffect(() => { const t = window.setTimeout(() => setFocusToken(v => v + 1), 500); return () => window.clearTimeout(t); }, [selected]);
  const seek = useMemo(() => ({ utcMs: EPOCH, revision: 1 }), []);
  return <main className="terrestrial-review" style={{ height: '100vh', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, background: '#070b13', color: '#e8effa' }}>
    <style>{`.terrestrial-review h1{font-size:19px;margin:0} .terrestrial-review p{margin:0;font-size:12px;color:#b7c4d4}
      .terrestrial-review button:not(.body-preview-focus){padding:4px 9px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .terrestrial-review button[aria-pressed=true]{border-color:#d6c18b;background:#344256}
      .terrestrial-review .body-hero-art{height:min(36vh,340px);border:none;background:#03050a}
      .terrestrial-review .terrestrial-model-notice,.terrestrial-review .physical-light-notice{font-size:10.5px;white-space:normal}
      .terrestrial-review .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
      .terrestrial-review figure{margin:0;min-width:0} .terrestrial-review figcaption{font-size:12px;font-weight:600;margin:2px 0}`}</style>
    <h1>Terrestrial materials (M3 Priority 4) — SYNTHETIC fixtures · 2K art · library {library ? 'installed' : 'NOT installed (procedural detail)'}</h1>
    <p>{current.description}</p>
    <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {TERRESTRIAL_REVIEW_GROUPS.map((g, i) => <button key={g.key} aria-pressed={i === group} onClick={() => setGroup(i)}>{g.label}</button>)}
      {[20, 55, 100, 160].map(a => <button key={a} aria-pressed={angle === a} onClick={() => setAngle(a)}>{'View ' + a + '°'}</button>)}
    </nav>
    <div className="grid">
      {current.bodies.map(([id, label, override, hours]) => {
        const body = tree.nodes.get(id)!;
        const useLibrary = override ?? library;
        const recipe = terrestrialRecipe(body, system.address, useLibrary);
        const variant = override === undefined ? '' : override ? 'overlay' : 'approved';
        return <figure key={id + variant} data-body={id} data-variant={variant || undefined} data-terrestrial-key={recipe?.key ?? ''}>
          <figcaption>{label}</figcaption>
          <BodyPreview3D inlineModelNotes body={body} lightingTree={tree} systemAddress={system.address} surfaceMode="m3-preview" reviewAngle={angle}
            terrestrialLibraryOverride={override} simTime={EPOCH + (hours ?? 0) * 3600e3} warp={0} onFocusBody={() => setSelected(id)} />
        </figure>;
      })}
    </div>
    <div style={{ position: 'relative', flex: 1, minHeight: 180, display: 'flex' }}>
      <OrreryScene tree={tree} selectedId={selected} warp={0} distanceMode="logarithmic" bodySizeMode="exaggerated"
        showOrbitLines showBodyLabels surfaceMode="m3-preview" precisionPair={null} focusToken={focusToken} resetTimeToken={0}
        seekRequest={seek} onSelect={id => setSelected(id)} onTime={() => {}} />
    </div>
  </main>;
}
