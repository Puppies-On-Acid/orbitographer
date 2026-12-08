import { useEffect, useMemo, useState } from 'react';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { GAS_REVIEW_CASES as studies, GAS_REVIEW_EPOCH as epoch, GAS_REVIEW_BODY_IDS, gasReviewSystem } from '../domain/gasReviewCatalog.ts';

/** Dev-only native review, isolated from the real journal importer/cache. */
export function GasReview() {
  const [study, setStudy] = useState(0), [phase, setPhase] = useState(135), [variation, setVariation] = useState(0);
  const [gallery, setGallery] = useState(true);
  const [orrery, setOrrery] = useState(false);
  const [focus, setFocus] = useState(0);
  // Oblique-view angle (camera from the light), same choices as the atmosphere review (limb A/B).
  const [oblique, setOblique] = useState(65);
  // Standard (original) vs High (m3-preview): the gas column and its limb shell exist only at High.
  const [high, setHigh] = useState(false);
  const mode = high ? 'm3-preview' : 'original';
  const tree = useMemo(() => buildHierarchy(gasReviewSystem(study, phase, variation)), [study, phase, variation]);
  const body = tree.nodes.get(GAS_REVIEW_BODY_IDS[variation])!;
  const alternateTree = useMemo(() => buildHierarchy(gasReviewSystem(study, phase, (variation + 1) % 3)), [study, phase, variation]);
  const alternate = alternateTree.nodes.get(GAS_REVIEW_BODY_IDS[(variation + 1) % 3])!;
  const classification = classifyAppearance(body).environment!;
  useEffect(() => {
    const timer = window.setTimeout(() => setFocus(value => value + 1), 600);
    return () => window.clearTimeout(timer);
  }, [tree]);
  const seek = useMemo(() => ({ utcMs: epoch, revision: study * 10000 + phase * 10 + variation }), [study, phase, variation]);
  return <main className="gas-review" style={{ height: '100vh', padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
    <style>{`.gas-review h1 {font-size:24px;margin:0} .gas-review h2 {font-size:17px;margin:0 0 8px} .gas-review p {margin:0}
      .gas-review .body-hero-art {height: min(58vh, 550px);min-height:300px}
      .gas-review .body-preview-focus:hover {filter:none}
      .gas-review button:not(.body-preview-focus) {padding:6px 10px;background:#1b293c;color:#e5edf5;border:1px solid #40536a;border-radius:5px}
      .gas-review button[aria-pressed=true] {border-color:#e0bf7e;background:#344256}`}</style>
    <h1>Gas giant families · 2K visual review</h1>
    <p>Original clouds · {classification.reference ?? 'Family-only art: missing ' + classification.missingFields.join(', ')} · journal-driven band scale, tone and gas-column limb layer (gas-families-4) · same physical light and material in both views · awaiting owner visual review</p>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      {studies.map(({label}, i) => <button key={label} onClick={() => setStudy(i)} aria-pressed={study === i}>{label}</button>)}
      <button onClick={() => setVariation((variation + 1) % 3)}>Variation {variation + 1}</button>
      <button onClick={() => setGallery(!gallery)} aria-pressed={gallery}>Compare variations</button>
      <button onClick={() => setOrrery(!orrery)} aria-pressed={orrery}>Orrery comparison</button>
      <button onClick={() => setHigh(!high)} aria-pressed={high}>High quality</button>
      {[20, 55, 65, 100, 160].map(a => <button key={a} aria-pressed={oblique === a} onClick={() => setOblique(a)}>{'View ' + a + '°'}</button>)}
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, flex: 1, minHeight: 0 }}>
      <div style={{ position: 'relative', minHeight: 400 }}>
        <h2>{orrery ? 'Orrery — drag / wheel to compare' : 'Daylight close-up — variation ' + (variation + 1)}</h2>
        {orrery ? <OrreryScene tree={tree} selectedId={body.id} warp={0} distanceMode="logarithmic" bodySizeMode="exaggerated"
          showOrbitLines={false} showBodyLabels={false} surfaceMode={mode} precisionPair={null}
          focusToken={focus} resetTimeToken={0} seekRequest={seek} onSelect={() => setFocus(focus + 1)} onTime={() => {}} />
          : <BodyPreview3D inlineModelNotes body={body} lightingTree={tree} reviewAngle={12} systemAddress={tree.address} surfaceMode={mode}
              simTime={epoch} warp={0} onFocusBody={() => {}} />}
      </div>
      <div><h2>{gallery ? `Same environment — variation ${(variation + 1) % 3 + 1}` : 'Oblique close-up — day/night shading'}</h2>
        <BodyPreview3D inlineModelNotes body={gallery ? alternate : body} lightingTree={gallery ? alternateTree : tree} reviewAngle={gallery ? 12 : oblique} systemAddress={tree.address} surfaceMode={mode}
          simTime={epoch} warp={0} onFocusBody={() => setFocus(focus + 1)} />
      </div>
    </div>
    <label>Orbital light direction <input type="range" min="0" max="359" value={phase} onChange={e => setPhase(Number(e.target.value))} /></label>
    <p>2K per-body maps · background generation · nadir-anchored gas-column shading (recorded gravity/composition; illustrative class haze). Close-up cameras follow the light for clear inspection; orrery camera stays independent. Variations differ only by BodyID (identity seed); the recorded fields are the same.</p>
  </main>;
}
