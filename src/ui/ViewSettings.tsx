import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import type { SystemOrientation } from '../domain/systemOrientation.ts';
import type { CameraRotationMode } from '../domain/orbitNavigation.ts';
import {
  TEXTURE_QUALITY_TEXT, effectiveTextureQuality, textureQualityNote, type TextureQuality
} from '../domain/textureQuality.ts';
import {
  RENDER_FEATURE_TEXT, VIEW_PRESETS, featureApplies, featureInactiveNote, type RenderFeature, type ViewPreset
} from '../domain/renderFeatures.ts';
import { useTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import { setAtmosphericDetail, useAtmosphericDetail } from '../rendering/atmosphericDetailView.ts';
import { setPlanetDisplayMode, usePlanetDisplayMode } from '../rendering/planetDisplayView.ts';
import { toggleBrownDwarfView, useBrownDwarfView } from '../rendering/brownDwarfView.ts';
import { toggleYoungStarEnvironment, useYoungStarEnvironment } from '../rendering/youngStarView.ts';
import { toggleEvolvedStarEnvironment, useEvolvedStarEnvironment } from '../rendering/evolvedStarView.ts';
import { toggleCompactStarEffects, useCompactStarEffects } from '../rendering/compactStarView.ts';
import { toggleStellarInteractions, useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { setRenderFeature, setRenderFeatures, useRenderFeatures } from '../rendering/renderFeatureView.ts';
import { setSkyView, useSkyView } from '../rendering/skyView.ts';

/**
 * One compact View Settings popover for every orrery display preference,
 * reorganised in v0.5.6 into six categories (Display & Scaling, Planetary
 * Rendering, Stellar Rendering, Galactic Environment, Navigation & Overlays,
 * Performance). Every former control keeps its state source, value, default,
 * behaviour and `data-view-setting` hook: App-owned scale/visibility/texture
 * state, and the shared external stores for the planet/stellar/interaction/
 * sky/render-feature modes. Two- or three-state MODES use a segmented radio
 * group; show/hide or optional layers use a labelled switch.
 *
 * A switch that has no effect at the current Texture Quality stays visible
 * but disabled, with the reason, and keeps its value for when it applies.
 *
 * M5 Package B (ORR-071): the former viewport status strip's disclosures live
 * here, next to the setting they describe: the current sky status, the
 * display-only orbital-plane orientation, the LOG/REAL scale mismatch warning,
 * the interactions' schematic-scale caveat and the camera controls.
 */
type Props = {
  systemMap?: boolean;
  distanceMode: DistanceMode;
  onDistanceMode: (mode: DistanceMode) => void;
  bodySizeMode: BodySizeMode;
  onBodySizeMode: (mode: BodySizeMode) => void;
  showOrbitLines: boolean;
  onShowOrbitLines: (visible: boolean) => void;
  showBodyLabels: boolean;
  onShowBodyLabels: (visible: boolean) => void;
  recordedDataOnly: boolean;
  onRecordedDataOnly: (value: boolean) => void;
  cameraRotation: CameraRotationMode;
  onCameraRotation: (mode: CameraRotationMode) => void;
  /** M5 Package B (ORR-080), v0.5.6: requested Low/Standard/High texture quality (see textureQuality.ts). */
  textureQuality: TextureQuality;
  onTextureQuality: (quality: TextureQuality) => void;
  /** The hash-verified High-quality (2K) material manifest is installed. */
  highQualityAvailable: boolean;
  /** M3 P9: what the current background shows and what it does not claim. */
  skyLegend: string;
  skyNote: string;
  /** M5 Package A: display-only orbital-plane orientation of this system. */
  orientation: SystemOrientation;
  /** An illustrative stellar-interaction overlay is currently drawn. */
  interactionsShown: boolean;
};

type Option<T extends string> = { value: T; label: string; title: string; disabled?: boolean };
function Segmented<T extends string>({ setting, label, value, options, onChange, disabled = false, note, stacked = false }: {
  setting: string; label: string; value: T; options: readonly Option<T>[]; onChange: (value: T) => void;
  disabled?: boolean; note?: ReactNode;
  /** Long option labels: place the control on its own full-width line. */
  stacked?: boolean;
}) {
  const name = useId();
  return <div className={'view-setting' + (stacked ? ' stacked' : '')} data-view-setting={setting}>
    <span className="view-setting-label" id={name + 'label'}>{label}</span>
    <div className="view-segmented" role="radiogroup" aria-labelledby={name + 'label'}>
      {options.map(option => {
        const off = disabled || !!option.disabled;
        return <label key={option.value} title={option.title}
          className={'view-segment' + (value === option.value ? ' checked' : '') + (off ? ' disabled' : '')}>
          <input type="radio" name={name} value={option.value} checked={value === option.value}
            disabled={off} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>;
      })}
    </div>
    {note && <span className="view-setting-note">{note}</span>}
  </div>;
}
function Switch({ setting, label, checked, onChange, title, stateText, disabled = false, disabledNote }: {
  setting: string; label: string; checked: boolean; onChange: (next: boolean) => void; title: string; stateText: string;
  /** No effect at the current quality: shown, not operable, with the reason. */
  disabled?: boolean; disabledNote?: string | null;
}) {
  return <div className={'view-setting view-setting-switch' + (disabled ? ' is-inactive' : '')} title={title} data-view-setting={setting}>
    <button type="button" role="switch" aria-checked={checked} className="view-switch"
      aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}>
      <span className="view-switch-copy">
        <span className="view-setting-label">{label}</span>
        <span className="view-setting-note">{disabled && disabledNote ? disabledNote : stateText}</span>
      </span>
      <span className="view-switch-track" aria-hidden="true"><span className="view-switch-thumb" /></span>
    </button>
  </div>;
}
function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="view-group" aria-label={title}>
    <h3 className="view-group-title">{title}</h3>
    {hint && <p className="view-group-hint">{hint}</p>}
    {children}
  </section>;
}

export function ViewSettings(props: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const planetMode = usePlanetDisplayMode();
  const atmosphericDetail = useAtmosphericDetail();
  const brownEnhanced = useBrownDwarfView();
  const youngEnvironment = useYoungStarEnvironment();
  const evolvedEnvironment = useEvolvedStarEnvironment();
  const compactEffects = useCompactStarEffects();
  const interactions = useStellarInteractions();
  const sky = useSkyView();
  const features = useRenderFeatures();
  const detailLibrary = useTerrestrialLibrary();
  const texture = effectiveTextureQuality(props.textureQuality, props.highQualityAvailable);
  const low = texture === 'low';
  const lowNote = featureInactiveNote('atmospheres', 'low');
  const physicalScale = props.distanceMode === 'linear' && props.bodySizeMode === 'real';
  const orientationLabel = props.orientation.kind === 'sol-j2000-ecliptic' ? 'J2000 ecliptic plane'
    : props.orientation.kind === 'illustrative' ? 'Illustrative plane tilt' : 'Unknown plane tilt';

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    // Move keyboard focus into the panel so Tab continues inside it.
    panelRef.current?.querySelector<HTMLElement>('input:checked:not(:disabled), button:not(:disabled)')?.focus();
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const close = () => { setOpen(false); triggerRef.current?.focus(); };

  /** A render-feature switch: label, honest state and inactive reason from renderFeatures.ts. */
  const feature = (key: RenderFeature, setting: string) => {
    const text = RENDER_FEATURE_TEXT[key];
    const applies = featureApplies(key, texture);
    // A disabled effect is visibly off, not misleadingly shown as enabled.
    // Preserve the saved preference so switching back to High restores it.
    return <Switch setting={setting} label={text.label} checked={applies && features[key]}
      onChange={next => setRenderFeature(key, next)} title={text.title}
      stateText={applies && features[key] ? text.on : text.off}
      disabled={!applies} disabledNote={featureInactiveNote(key, texture)} />;
  };
  /** Apply a performance preset across the texture, feature, sky and stellar stores (one event, one rebuild). */
  const applyPreset = (preset: ViewPreset) => {
    props.onTextureQuality(preset.textureQuality);
    setRenderFeatures(preset.features);
    setSkyView({ quality: preset.skyQuality });
    if (!preset.illustrativeStellar) {
      if (youngEnvironment) toggleYoungStarEnvironment();
      if (evolvedEnvironment) toggleEvolvedStarEnvironment();
      if (compactEffects) toggleCompactStarEffects();
      if (interactions) toggleStellarInteractions();
    }
  };
  const matches = (preset: ViewPreset) => props.textureQuality === preset.textureQuality && sky.quality === preset.skyQuality
    && (Object.keys(preset.features) as RenderFeature[]).every(key => features[key] === preset.features[key])
    && (preset.illustrativeStellar || (!youngEnvironment && !evolvedEnvironment && !compactEffects && !interactions));
  const activePreset = matches(VIEW_PRESETS.default) ? 'default' : matches(VIEW_PRESETS.lightweight) ? 'lightweight' : 'custom';

  return <div className="view-settings" ref={rootRef}
    onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); close(); } }}>
    <button ref={triggerRef} type="button" className="scene-mode view-settings-trigger"
      aria-haspopup="dialog" aria-expanded={open} aria-controls="viewSettingsPanel"
      title="Display, planetary, stellar, Galactic environment, overlay and performance settings"
      onClick={() => setOpen(current => !current)}>
      <span className="view-settings-glyph" aria-hidden="true">◎</span>
      <span>VIEW SETTINGS</span>
      <span className="view-settings-caret" aria-hidden="true">{open ? '⌃' : '⌄'}</span>
    </button>
    {/* Mounted while closed (hidden) so scripted native QA can use the stable
        data-view-setting hooks; it is only visible and focusable when open. */}
    <div id="viewSettingsPanel" ref={panelRef} className="view-settings-panel"
      role="dialog" aria-label="View settings" hidden={!open}>
      <Group title="DISPLAY & SCALING">
        <Segmented setting="distance" label="Orbital distance" value={props.distanceMode} onChange={props.onDistanceMode}
          options={[
            { value: 'logarithmic', label: 'LOG', title: 'Logarithmically compressed orbital distances' },
            { value: 'linear', label: 'REAL', title: 'Uniform linear (real) orbital distances' }
          ]} />
        <Segmented setting="size" label="Body sizes" value={props.bodySizeMode} onChange={props.onBodySizeMode}
          note={props.distanceMode === 'logarithmic' && props.bodySizeMode === 'real'
            ? 'LOG distances and REAL body sizes use different scales.' : undefined}
          options={[
            { value: 'exaggerated', label: 'EXAG', title: 'Enlarge small bodies for easier viewing' },
            { value: 'real', label: 'REAL', title: 'Physical body and ring radii (known journal sizes only)' }
          ]} />
        <Segmented setting="texture-quality" label="Texture Quality" value={texture} onChange={props.onTextureQuality}
          note={textureQualityNote(texture, props.highQualityAvailable, detailLibrary)}
          options={[
            { value: 'low', label: 'Low', title: TEXTURE_QUALITY_TEXT.low },
            { value: 'standard', label: 'Standard', title: TEXTURE_QUALITY_TEXT.standard },
            { value: 'high', label: 'High', title: props.highQualityAvailable ? TEXTURE_QUALITY_TEXT.high : TEXTURE_QUALITY_TEXT.unavailable,
              disabled: !props.highQualityAvailable }
          ]} />
        <div className="view-setting view-setting-info" data-view-setting="orientation">
          <span className="view-setting-label">Orbital plane</span>
          <span className="view-setting-value" data-orientation-legend={props.orientation.kind}>{orientationLabel}</span>
          <span className="view-setting-note">{props.orientation.disclosure} Display only; orbital calculations are unaffected.</span>
        </div>
      </Group>
      <Group title="PLANETARY RENDERING">
        <Segmented setting="planet-illumination" label="Illumination" value={planetMode} onChange={setPlanetDisplayMode}
          options={[
            { value: 'exploration', label: 'Exploration', title: 'Exploration reveals dim planetary materials with adaptive neutral visibility assistance. Both views share this setting; scientific values are unchanged.' },
            { value: 'physical', label: 'Physical', title: 'Physical shows only calculated stellar light (no assistance), through an observer exposure that adapts partially and boundedly to dim systems; it adds no light. Both views share this setting; scientific values are unchanged.' }
          ]} />
        <Segmented setting="atmospheric-detail" label="Atmospheric detail" value={atmosphericDetail} onChange={setAtmosphericDetail}
          disabled={!featureApplies('atmospheres', texture) || !features.atmospheres}
          note={!featureApplies('atmospheres', texture) ? featureInactiveNote('atmospheres', texture)
            : !features.atmospheres ? 'Available when Atmospheres & clouds is on.' : undefined}
          options={[
            { value: 'natural', label: 'Natural', title: 'Show modeled cloud and haze structure with restrained contrast.' },
            { value: 'enhanced', label: 'Enhanced', title: 'Emphasize plausible cloud and haze structure without changing atmospheric opacity.' }
          ]} />
        {feature('craters', 'craters')}
        {feature('atmospheres', 'atmospheres')}
        {feature('belts', 'belts')}
      </Group>
      <Group title="STELLAR RENDERING">
        {feature('stellarPlasma', 'stellar-plasma')}
        {feature('lensing', 'lensing')}
        <Segmented setting="brown-dwarfs" label="Brown dwarfs (L/T/Y)" stacked value={brownEnhanced ? 'enhanced' : 'visible'}
          onChange={next => { if ((next === 'enhanced') !== brownEnhanced) toggleBrownDwarfView(); }}
          disabled={low} note={low ? lowNote : undefined}
          options={[
            { value: 'visible', label: 'Visible light', title: 'Visible light (approximate): temperature-led dim self-emission with illustrative subsurface ember strands and pockets beneath clouds, not calibrated photometry. Light from OTHER stars in the system is calculated and reflected by the atmosphere (model albedo) on the lit hemisphere; the night side gets none. Planet Illumination does not affect brown dwarfs.' },
            { value: 'enhanced', label: 'Enhanced exposure', title: 'Enhanced exposure (illustrative): a display aid that reveals illustrative clouds, not measured chemistry or infrared false color. Calculated reflected companion starlight is unchanged.' }
          ]} />
        <Switch setting="young-stars" label="Young stars (TTS/AeBe)" checked={youngEnvironment}
          onChange={next => { if (next !== youngEnvironment) toggleYoungStarEnvironment(); }}
          stateText={youngEnvironment ? 'Illustrative environment' : 'Star only'} disabled={low} disabledNote={lowNote}
          title="The journal does not record disks, accretion or outflows. Illustrative mode draws an original, schematic disk, funnels and outflow chosen deterministically per star; nothing is detected or measured." />
        <Switch setting="evolved-stars" label="Evolved stars" checked={evolvedEnvironment}
          onChange={next => { if (next !== evolvedEnvironment) toggleEvolvedStarEnvironment(); }}
          stateText={evolvedEnvironment ? 'Illustrative environment' : 'Star only'} disabled={low} disabledNote={lowNote}
          title="S-type, Carbon, Wolf–Rayet, A/B/F supergiants and K/M giants only. The journal records no dust shell, envelope, nebula, extended atmosphere, molecular layer or wind measurement. Illustrative mode draws original, schematic environments chosen deterministically per star (often none); nothing is detected or measured." />
        <Switch setting="hot-compact-stars" label="Hot & compact stars" checked={compactEffects}
          onChange={next => { if (next !== compactEffects) toggleCompactStarEffects(); }}
          stateText={compactEffects ? 'Illustrative effects' : 'Star only'} disabled={low} disabledNote={lowNote}
          title="O stars, neutron stars and variable white dwarfs (DAV, DBV, DOV, DCV) only. The journal records no wind, mass-loss rate, magnetic axis, beam, pulsation period or amplitude. Illustrative mode draws an original schematic O-star wind, neutron-star pulsar beams that sweep at the recorded rotation period (their tilt and width are not measured), and a subtle, unmeasured white-dwarf brightness variation; nothing is detected or measured. White dwarfs never receive jets." />
        <Switch setting="interactions" label="Stellar interactions" checked={interactions}
          onChange={next => { if (next !== interactions) toggleStellarInteractions(); }}
          disabled={low} disabledNote={lowNote}
          stateText={interactions
            ? 'Physics-informed illustrative AUTO' + (props.interactionsShown ? ' \u00b7 drawn here, not observed' + (physicalScale ? '' : ', schematic scale') : '')
            : 'OFF'}
          title="Resolved stellar pairs only. Screens Roche-lobe filling from recorded masses, radii and orbits (Eggleton). AUTO draws an ILLUSTRATIVE stream, focused wind, schematic disk or hotspot for conservative candidates; nothing is journal-observed and no transfer rate, wind or disk is measured." />
      </Group>
      <Group title="GALACTIC ENVIRONMENT">
        <Segmented setting="sky-mode" label="Background sky" value={sky.mode} onChange={mode => setSkyView({ mode })}
          note={<><span className="view-setting-status" data-sky-legend>{props.skyLegend}</span> {props.skyNote}</>}
          options={[
            { value: 'galactic', label: 'Galactic', title: 'Location-aware Milky Way from each system’s journal StarPos: disk, bulge, dust lanes and star density are plausible illustrative approximations. Systems without a recorded position show a generic non-positional starfield.' },
            { value: 'classic', label: 'Classic', title: 'The original fixed decorative 2,200-point starfield on black (not location-aware).' },
            { value: 'off', label: 'Off', title: 'Black background with no decorative sky.' }
          ]} />
        <Segmented setting="sky-quality" label="Sky quality" value={sky.quality} onChange={quality => setSkyView({ quality })}
          disabled={sky.mode !== 'galactic'}
          options={[
            { value: 'basic', label: 'Basic', title: 'Smaller sky texture and fewer stars (lowest GPU memory).' },
            { value: 'enhanced', label: 'Enhanced', title: 'Finer dust lanes and denser star field.' }
          ]} />
        <Switch setting="nebulae" label={RENDER_FEATURE_TEXT.nebulae.label} checked={features.nebulae}
          onChange={next => setRenderFeature('nebulae', next)} title={RENDER_FEATURE_TEXT.nebulae.title}
          stateText={features.nebulae ? RENDER_FEATURE_TEXT.nebulae.on : RENDER_FEATURE_TEXT.nebulae.off}
          disabled={sky.mode !== 'galactic'} disabledNote="Only the Galactic sky shows nebulae." />
        <Segmented setting="nebula-visibility" label="Nebula visibility" value={sky.nebulaVisibility} onChange={nebulaVisibility => setSkyView({ nebulaVisibility })}
          disabled={sky.mode !== 'galactic' || !features.nebulae}
          options={[
            { value: 'natural', label: 'Natural', title: 'Catalogued nebulae at the natural sky brightness (default).' },
            { value: 'enhanced', label: 'Enhanced', title: 'Raises the contrast of nebula structure for viewing (a presentation aid, not physical brightness). Nebulae hidden by Galactic dust stay hidden; dark sky, the Milky Way and stellar lighting are unchanged.' }
          ]} />
        <Segmented setting="nebula-previews" label="Nebula previews" value={sky.nebulaPreviews} onChange={nebulaPreviews => setSkyView({ nebulaPreviews })}
          disabled={sky.mode !== 'galactic' || !features.nebulae}
          options={[
            { value: 'illustrative', label: 'Illustrative', title: 'Also show labelled ILLUSTRATIVE previews of catalogued nebulae whose visibility is only predicted or unknown (Elite-generated nebulae and objects without measured optics). Their size and appearance are not recorded (default).' },
            { value: 'established', label: 'Established', title: 'Show only reviewed nebulae: established interiors, reviewed boundaries and nebulae established as visible from this system.' }
          ]} />
      </Group>
      <Group title="NAVIGATION & OVERLAYS">
        <Segmented setting="camera-rotation" label="Camera rotation" value={props.cameraRotation}
          onChange={props.onCameraRotation} stacked options={[
            { value: 'unrestricted', label: 'Unrestricted', title: 'Rotate around the current screen axes, including inverted views' },
            { value: 'restricted', label: 'Restricted', title: 'Stay upright and limit elevation to 85° above or below the reference plane' }
          ]} />
        <Switch setting="orbits" label={props.systemMap ? 'Hierarchy links' : 'Orbit lines'} checked={props.showOrbitLines} onChange={props.onShowOrbitLines}
          stateText={props.showOrbitLines ? 'Shown' : 'Hidden'}
          title="Show or hide orbit lines without changing simulation or camera" />
        <Switch setting="labels" label={props.systemMap ? 'Map body labels' : 'Body labels'} checked={props.showBodyLabels} onChange={props.onShowBodyLabels}
          stateText={props.showBodyLabels ? 'Clickable labels shown' : 'Hidden'}
          title={props.systemMap ? 'Show Map body labels. Keyboard focus can still reveal a label when hidden.'
            : 'Show labels for positioned bodies, including tiny REAL-size worlds. Click a label to fly to and follow its body.'} />
        <Switch setting="recorded-data-only" label="Recorded Data Only" checked={props.recordedDataOnly}
          onChange={props.onRecordedDataOnly} stateText={props.recordedDataOnly ? 'Schematic positions hidden' : 'Schematic positions shown where needed'}
          title="Hide illustrative positions while keeping every journal body and its recorded details available for inspection." />
        {props.systemMap ? <p className="view-camera-help" data-camera-help>
          Drag to pan. Scroll or pinch to zoom. Select a label to focus on its branch.
          The distance and Recorded Data Only settings apply to the Orrery. Directional lensing and stellar interaction overlays stay in the Orrery.
        </p> : <>
        <p className="view-camera-help" data-camera-help>
          Drag to orbit {'\u00b7'} Right-drag to pan and release tracking {'\u00b7'} Scroll to zoom {'\u00b7'} Click a label
          (or double-click a body in the list) to fly to and follow it.
        </p>
        <p className="view-camera-help">During camera movement, X and Y mark the system reference plane and Z marks its normal.</p></>}
      </Group>
      <Group title="PERFORMANCE" hint="Presets change only rendering cost; orbits, positions, lighting and journal data are unchanged.">
        <div className="view-setting view-presets" data-view-setting="preset" data-preset={activePreset}>
          <span className="view-setting-label">Preset</span>
          <div className="view-preset-buttons" role="group" aria-label="Rendering presets">
            <button type="button" className="view-preset" aria-pressed={activePreset === 'default'} data-preset-apply="default"
              title="Standard uses High-quality base textures without crater/ejecta or Atmospheres & Clouds generation; other available features on, Enhanced sky."
              onClick={() => applyPreset(VIEW_PRESETS.default)}>Default</button>
            <button type="button" className="view-preset" aria-pressed={activePreset === 'lightweight'} data-preset-apply="lightweight"
              title="Low textures, Basic sky; craters, atmospheres, stellar plasma, lensing, asteroid belts, nebulae and illustrative stellar layers off. For weaker PCs or running beside Elite Dangerous."
              onClick={() => applyPreset(VIEW_PRESETS.lightweight)}>Lightweight</button>
          </div>
          <span className="view-setting-note">{activePreset === 'custom' ? 'Custom settings.'
            : activePreset === 'default' ? 'Default rendering.' : 'Lightweight: minimal CPU/GPU work for navigation and orbits.'}</span>
        </div>
      </Group>
    </div>
  </div>;
}
