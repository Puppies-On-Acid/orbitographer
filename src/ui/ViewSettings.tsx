import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import { adaptiveScaleCalibration, MIN_ADAPTIVE_STRENGTH, MAX_ADAPTIVE_STRENGTH, DEFAULT_ADAPTIVE_STRENGTH } from '../domain/adaptiveBodyScale.ts';
import type { SystemOrientation } from '../domain/systemOrientation.ts';
import type { CameraRotationMode } from '../domain/orbitNavigation.ts';
import type { RecordBadgeMode } from '../domain/galacticRecords.ts';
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
import { CloseIcon } from './icons.tsx';
import { DEFAULT_OPEN, GROUPS_KEY, decodeGroupState } from './viewSettingsGroups.ts';
import { isDesktop } from '../services/catalog.ts';
import { materialCacheSettings, type MaterialCacheChange, type MaterialCacheStatus } from '../services/materialCache.ts';
import { refreshMaterialCacheCapability } from '../rendering/terrestrialPersistence.ts';

/**
 * One compact View Settings popover for every orrery display preference.
 * Issue #162 (UI-04) reorganised it into six collapsible categories (View &
 * scale, Navigation & overlays, Performance & quality, Planetary rendering,
 * Stellar rendering, Galactic environment) plus a View information & camera
 * help section; dependent settings sit indented beneath their controlling
 * setting. Expansion is remembered; this is organisation only. Every former control keeps its state source, value, default,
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
  adaptiveBodyScaling: boolean;
  onAdaptiveBodyScaling: (value: boolean) => void;
  adaptiveStrength: number;
  onAdaptiveStrength: (value: number) => void;
  showOrbitLines: boolean;
  onShowOrbitLines: (visible: boolean) => void;
  showBodyLabels: boolean;
  onShowBodyLabels: (visible: boolean) => void;
  recordedDataOnly: boolean;
  onRecordedDataOnly: (value: boolean) => void;
  /** Issue #178: automatic inspection of newly scanned or mapped planets/moons. */
  autoInspectScans: boolean;
  onAutoInspectScans: (value: boolean) => void;
  recordBadgeMode: RecordBadgeMode;
  onRecordBadgeMode: (mode: RecordBadgeMode) => void;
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

function AdaptiveStrength({ value, onChange, disabled, note }: {
  value: number; onChange: (value: number) => void; disabled: boolean; note: string;
}) {
  const id = useId();
  const calibration = adaptiveScaleCalibration(value);
  const anchor = value === 0 ? 'Subtle' : value === 25 ? 'Moderate' :
    value === DEFAULT_ADAPTIVE_STRENGTH ? 'Enhanced' : value === 75 ? 'Strong' : value === 100 ? 'Maximum' : '';
  const valueText = anchor ? `${value}% · ${anchor}` : `${value}%`;
  const targets = `Distant diameter targets: ${Math.round(calibration.nominal * 2)}–${Math.round(calibration.spacious * 2)} CSS px, before clearance limits.`;
  return <div className="view-dependent">
    <div className="view-setting view-adaptive-strength" data-view-setting="adaptive-strength">
      <label className="view-setting-label" htmlFor={id}>Scaling strength</label>
      <span className="view-setting-value" aria-hidden="true">{valueText}</span>
      <input id={id} type="range" min={MIN_ADAPTIVE_STRENGTH} max={MAX_ADAPTIVE_STRENGTH} step={1}
        value={value} disabled={disabled} aria-valuetext={valueText} aria-describedby={id + '-note'}
        onChange={event => onChange(event.currentTarget.valueAsNumber)} />
      <span className="view-setting-note" id={id + '-note'}>{disabled ? note : targets + ' Close-up sizes are unchanged.'}</span>
    </div>
  </div>;
}

function MaterialCacheSettings({ suspended }: { suspended: boolean }) {
  const id = useId();
  const [status, setStatus] = useState<MaterialCacheStatus>();
  const [capacity, setCapacity] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (busy) return;
    let live = true;
    let timer = 0;
    const refresh = async () => {
      try {
        const next = await materialCacheSettings();
        if (live) setStatus(next);
      } catch {
        if (live) setMessage('Material cache settings are unavailable.');
      }
      if (live) timer = window.setTimeout(refresh, 5000);
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [busy]);

  const change = async (request: MaterialCacheChange) => {
    setBusy(true);
    setMessage('');
    try {
      const next = await materialCacheSettings(request);
      setStatus(next);
      setCapacity(undefined);
      if (request.kind === 'clear' || next.enabled !== status?.enabled || next.location !== status.location) {
        await refreshMaterialCacheCapability();
      }
    } catch (error) {
      setMessage(typeof error === 'string' ? error : 'Could not update the material cache.');
    } finally {
      setConfirmClear(false);
      setBusy(false);
    }
  };

  const usedBytes = status?.usedBytes;
  const use = usedBytes === undefined || usedBytes === null ? 'Usage unavailable'
    : usedBytes < 1024 ** 3 ? `${(usedBytes / 1024 ** 2).toFixed(1)} MiB used`
      : `${(usedBytes / 1024 ** 3).toFixed(2)} GiB used`;
  const disabled = busy || confirmClear;
  return <div className="view-material-cache" data-material-cache-status={status?.problem ?? 'ready'}>
    <p className="view-setting-note">The cache saves generated textures separately from your exploration data. You can clear it at any time.</p>
    {status && <>
      <Switch setting="persistent-material-cache" label="Save generated materials" checked={status.enabled}
        title="Reuse generated textures when revisiting a system" stateText={status.enabled
          ? suspended ? 'Paused at Low texture quality' : 'On' : 'Off'}
        disabled={disabled} onChange={enabled => void change({ kind: 'update', enabled, capacityGib: status.capacityGib })} />
      <form className="view-cache-capacity" onSubmit={event => {
        event.preventDefault();
        const capacityGib = Number(capacity ?? status.capacityGib);
        if (Number.isInteger(capacityGib) && capacityGib >= 1 && capacityGib <= 20) {
          void change({ kind: 'update', enabled: status.enabled, capacityGib });
        }
      }}>
        <label htmlFor={id}>Capacity (GiB)</label>
        <input id={id} type="number" min={1} max={20} step={1} required disabled={disabled}
          value={capacity ?? status.capacityGib} onChange={event => setCapacity(event.target.value)} />
        <button className="scene-mode" type="submit" disabled={disabled || capacity === undefined || Number(capacity) === status.capacityGib}>Apply</button>
      </form>
      <p className="view-setting-note" role="status">{use} · {status.capacityGib} GiB capacity</p>
      <p className="view-setting-note view-cache-location">{status.location}</p>
      <div className="view-cache-actions">
        <button className="scene-mode" type="button" disabled={disabled} onClick={() => void change({ kind: 'chooseLocation' })}>Choose folder</button>
        {status.customLocation && <button className="scene-mode" type="button" disabled={disabled}
          onClick={() => void change({ kind: 'defaultLocation' })}>Use default</button>}
        <button className="scene-mode" type="button" disabled={disabled || usedBytes === 0 || usedBytes === null}
          onClick={() => setConfirmClear(true)}>Clear cache</button>
      </div>
      {confirmClear && <div className="view-cache-confirm" role="group" aria-label="Confirm clear cache">
        <p className="view-setting-note">Delete saved textures in this cache? Orbitographer will regenerate them when needed.</p>
        <div className="view-cache-actions">
          <button className="scene-mode" type="button" disabled={busy} onClick={() => setConfirmClear(false)}>Cancel</button>
          <button className="scene-mode" type="button" disabled={busy} onClick={() => void change({ kind: 'clear' })}>Delete cached textures</button>
        </div>
      </div>}
      {status.problem === 'unavailable' && <p className="view-setting-note" role="status">Cache storage is unavailable. Textures will still generate normally.</p>}
      {status.problem === 'insufficientSpace' && <p className="view-setting-note" role="status">The drive has too little free space for new entries. Existing cached textures can still be used.</p>}
    </>}
    {message && <p className="view-setting-note" role="alert">{message}</p>}
  </div>;
}
function useGroupState(): [Record<string, boolean>, (id: string) => void] {
  const [state, setState] = useState(() => {
    try { return decodeGroupState(globalThis.localStorage?.getItem(GROUPS_KEY) ?? null); } catch { return { ...DEFAULT_OPEN }; }
  });
  const toggle = (id: string) => setState(current => {
    const next = { ...current, [id]: !current[id] };
    try { globalThis.localStorage?.setItem(GROUPS_KEY, JSON.stringify(next)); } catch { /* session-only */ }
    return next;
  });
  return [state, toggle];
}

/** A collapsible category. Content stays mounted (hidden) so every
 * `data-view-setting` hook remains available to native QA. */
function Group({ id, title, hint, open, onToggle, children }: {
  id: string; title: string; hint?: string; open: boolean; onToggle: (id: string) => void; children: ReactNode;
}) {
  return <section className="view-group" aria-labelledby={'view-group-' + id} data-view-group={id}>
    <h3 className="view-group-title">
      <button type="button" id={'view-group-' + id} className="view-group-toggle" aria-expanded={open}
        aria-controls={'view-group-body-' + id} onClick={() => onToggle(id)}>
        <span className="disclosure-caret" aria-hidden="true" data-open={open}></span>{title}
      </button>
    </h3>
    <div id={'view-group-body-' + id} className="view-group-body" hidden={!open}>
      {hint && <p className="view-group-hint">{hint}</p>}
      {children}
    </div>
  </section>;
}

export function ViewSettings(props: Props) {
  const [open, setOpen] = useState(false);
  const [cacheOpen, setCacheOpen] = useState(false);
  const [groups, toggleGroup] = useGroupState();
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
  const physicalScale = props.distanceMode === 'linear' && props.bodySizeMode === 'real' && !props.adaptiveBodyScaling;
  const orientationLabel = props.orientation.kind === 'sol-j2000-ecliptic' ? 'J2000 ecliptic plane'
    : props.orientation.kind === 'illustrative' ? 'Illustrative plane tilt' : 'Unknown plane tilt';

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    // Move keyboard focus into the panel's first expanded control.
    panelRef.current?.querySelector<HTMLElement>('.view-group-body:not([hidden]) input:checked:not(:disabled), .view-group-body:not([hidden]) button:not(:disabled), .view-group-toggle')?.focus();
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
  const group = (id: string) => ({ id, open: !!groups[id], onToggle: toggleGroup });

  return <div className="view-settings" ref={rootRef}
    onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); close(); } }}>
    <button ref={triggerRef} type="button" className="scene-mode view-settings-trigger"
      aria-haspopup="dialog" aria-expanded={open} aria-controls="viewSettingsPanel"
      title="Display, planetary, stellar, Galactic environment, overlay and performance settings"
      onClick={() => setOpen(current => !current)}>
      <span>View settings</span>
      <span className="view-settings-caret disclosure-caret" aria-hidden="true" data-open={open}></span>
    </button>
    {/* Mounted while closed (hidden) so scripted native QA can use the stable
        data-view-setting hooks; it is only visible and focusable when open. */}
    <div id="viewSettingsPanel" ref={panelRef} className="view-settings-panel"
      role="dialog" aria-labelledby="viewSettingsTitle" hidden={!open}>
      <div className="view-settings-head">
        <h2 id="viewSettingsTitle">View settings</h2>
        <button type="button" className="tool-button" aria-label="Close view settings" data-tooltip="Close (Esc)" onClick={close}><CloseIcon /></button>
      </div>
      <Group title="View & scale" {...group('view-scale')}>
        <Segmented setting="distance" label="Orbital distance" value={props.distanceMode} onChange={props.onDistanceMode}
          options={[
            { value: 'logarithmic', label: 'Compressed', title: 'Logarithmically compressed (LOG) orbital distances, so inner and outer orbits fit together' },
            { value: 'linear', label: 'True scale', title: 'Uniform linear (REAL) orbital distances' }
          ]} />
        <Segmented setting="size" label="Body sizes" value={props.bodySizeMode} onChange={props.onBodySizeMode}
          note={props.distanceMode === 'logarithmic' && props.bodySizeMode === 'real'
            ? 'Compressed distances and true body sizes use different scales.' : undefined}
          options={[
            { value: 'exaggerated', label: 'Enlarged', title: 'Exaggerated (EXAG): enlarge small bodies for easier viewing' },
            { value: 'real', label: 'True size', title: 'Physical (REAL) body and ring radii (known journal sizes only)' }
          ]} />
        <Switch setting="adaptive-body-scaling" label="Adaptive body scaling (NLIPS)" checked={props.adaptiveBodyScaling}
          onChange={props.onAdaptiveBodyScaling} disabled={props.systemMap}
          disabledNote="Applies only to the 3D orrery"
          stateText={props.adaptiveBodyScaling ? 'Distant planets and moons may be enlarged; not physically to scale' : 'Use baseline body sizes at every zoom'}
          title="Keep small distant planets and moons visible with smooth, bounded visual enlargement. Orbital positions and physical calculations are unchanged. Some crowded or unsupported bodies retain their baseline size." />
        <AdaptiveStrength value={props.adaptiveStrength} onChange={props.onAdaptiveStrength}
          disabled={!props.adaptiveBodyScaling || !!props.systemMap}
          note={props.systemMap ? 'Applies only to the 3D orrery' : 'Enable adaptive body scaling to adjust strength.'} />
        <Segmented setting="planet-illumination" label="Planet illumination" value={planetMode} onChange={setPlanetDisplayMode}
          options={[
            { value: 'exploration', label: 'Exploration', title: 'Exploration reveals dim planetary materials with adaptive neutral visibility assistance. Both views share this setting; scientific values are unchanged.' },
            { value: 'physical', label: 'Physical', title: 'Physical shows only calculated stellar light (no assistance), through an observer exposure that adapts partially and boundedly to dim systems; it adds no light. Both views share this setting; scientific values are unchanged.' }
          ]} />
        <Switch setting="recorded-data-only" label="Recorded Data Only" checked={props.recordedDataOnly}
          onChange={props.onRecordedDataOnly} stateText={props.recordedDataOnly ? 'Schematic positions hidden' : 'Schematic positions shown where needed'}
          title="Hide illustrative positions while keeping every journal body and its recorded details available for inspection." />
      </Group>
      <Group title="Navigation & overlays" {...group('navigation')}>
        <Switch setting="orbits" label={props.systemMap ? 'Hierarchy links' : 'Orbit lines'} checked={props.showOrbitLines} onChange={props.onShowOrbitLines}
          stateText={props.showOrbitLines ? (props.systemMap ? 'Shown' : 'Shown, with approximate-geometry markers') : 'Hidden'}
          title={props.systemMap ? 'Show or hide hierarchy links on the map'
            : 'Show or hide recorded and approximate orbit lines and approximate-geometry markers without changing simulation, camera or bodies'} />
        <Switch setting="labels" label={props.systemMap ? 'Map body labels' : 'Body labels'} checked={props.showBodyLabels} onChange={props.onShowBodyLabels}
          stateText={props.showBodyLabels ? 'Clickable labels shown' : 'Hidden'}
          title={props.systemMap ? 'Show Map body labels. Keyboard focus can still reveal a label when hidden.'
            : 'Show labels for positioned bodies, including tiny REAL-size worlds. Click a label to fly to and follow its body.'} />
        <Segmented setting="camera-rotation" label="Camera rotation" value={props.cameraRotation}
          onChange={props.onCameraRotation} stacked options={[
            { value: 'unrestricted', label: 'Unrestricted', title: 'Rotate around the current screen axes, including inverted views' },
            { value: 'restricted', label: 'Restricted', title: 'Stay upright and limit elevation to 85° above or below the reference plane' }
          ]} />
        <Segmented setting="record-badge-mode" label="Galactic Record Badges" value={props.recordBadgeMode}
          onChange={props.onRecordBadgeMode} stacked options={[
            { value: 'notable', label: 'Notable records', title: 'Top-ten ranks with up to 10 holders of the same value' },
            { value: 'all', label: 'All records', title: 'Top-ten ranks with ties of any size' },
            { value: 'unique', label: 'Unique records only', title: 'Top-ten ranks with exactly one holder of the value' },
            { value: 'off', label: 'Off', title: 'Hide record badges in the body hierarchy and inspector' }
          ]} />
        <Switch setting="auto-inspect" label="Automatically inspect scanned and mapped bodies" checked={props.autoInspectScans}
          onChange={props.onAutoInspectScans}
          stateText={props.autoInspectScans ? 'New planet and moon scans and mappings open in the inspector' : 'The inspector changes only when you choose a body'}
          title="While following your current Elite system, select each newly scanned or surface-mapped planet or moon in the Body Inspector. New body discoveries independently fit the 3D system; surface mapping only changes inspection. This option controls selection, not camera fitting." />
      </Group>
      <Group title="Performance & quality" hint="Presets change only rendering cost; orbits, positions, lighting and journal data are unchanged." {...group('performance')}>
        <div className="view-setting view-presets" data-view-setting="preset" data-preset={activePreset}>
          <span className="view-setting-label">Rendering preset</span>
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
        <Segmented setting="texture-quality" label="Texture Quality" value={texture} onChange={props.onTextureQuality}
          note={textureQualityNote(texture, props.highQualityAvailable, detailLibrary)}
          options={[
            { value: 'low', label: 'Low', title: TEXTURE_QUALITY_TEXT.low },
            { value: 'standard', label: 'Standard', title: TEXTURE_QUALITY_TEXT.standard },
            { value: 'high', label: 'High', title: props.highQualityAvailable ? TEXTURE_QUALITY_TEXT.high : TEXTURE_QUALITY_TEXT.unavailable,
              disabled: !props.highQualityAvailable }
          ]} />
        {isDesktop() && <details className="view-cache-disclosure" onToggle={event => setCacheOpen(event.currentTarget.open)}>
          <summary>Material cache</summary>
          {open && groups.performance && cacheOpen && <MaterialCacheSettings suspended={low} />}
        </details>}
      </Group>
      <Group title="Planetary rendering" {...group('planetary')}>
        {feature('atmospheres', 'atmospheres')}
        <div className="view-dependent">
          <Segmented setting="atmospheric-detail" label="Atmospheric detail" value={atmosphericDetail} onChange={setAtmosphericDetail}
            disabled={!featureApplies('atmospheres', texture) || !features.atmospheres}
            note={!featureApplies('atmospheres', texture) ? featureInactiveNote('atmospheres', texture)
              : !features.atmospheres ? 'Available when Atmospheres & clouds is on.' : undefined}
            options={[
              { value: 'natural', label: 'Natural', title: 'Show modeled cloud and haze structure with restrained contrast.' },
              { value: 'enhanced', label: 'Enhanced', title: 'Emphasize plausible cloud and haze structure without changing atmospheric opacity.' }
            ]} />
        </div>
        {feature('craters', 'craters')}
        {feature('belts', 'belts')}
      </Group>
      <Group title="Stellar rendering" {...group('stellar')}>
        {feature('stellarPlasma', 'stellar-plasma')}
        {feature('lensing', 'lensing')}
        <h4 className="view-subheading">Specialized stellar appearances</h4>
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
      <Group title="Galactic environment" {...group('galactic')}>
        <Segmented setting="sky-mode" label="Background sky" value={sky.mode} onChange={mode => setSkyView({ mode })}
          note={<><span className="view-setting-status" data-sky-legend>{props.skyLegend}</span> {props.skyNote}</>}
          options={[
            { value: 'galactic', label: 'Galactic', title: 'Location-aware Milky Way from each system’s journal StarPos: disk, bulge, dust lanes and star density are plausible illustrative approximations. Systems without a recorded position show a generic non-positional starfield.' },
            { value: 'classic', label: 'Classic', title: 'The original fixed decorative 2,200-point starfield on black (not location-aware).' },
            { value: 'off', label: 'Off', title: 'Black background with no decorative sky.' }
          ]} />
        <div className="view-dependent">
          <Segmented setting="sky-quality" label="Sky quality" value={sky.quality} onChange={quality => setSkyView({ quality })}
            disabled={sky.mode !== 'galactic'} note={sky.mode !== 'galactic' ? 'Applies to the Galactic sky.' : undefined}
            options={[
              { value: 'basic', label: 'Basic', title: 'Smaller sky texture and fewer stars (lowest GPU memory).' },
              { value: 'enhanced', label: 'Enhanced', title: 'Finer dust lanes and denser star field.' }
            ]} />
          <Switch setting="nebulae" label={RENDER_FEATURE_TEXT.nebulae.label} checked={features.nebulae}
            onChange={next => setRenderFeature('nebulae', next)} title={RENDER_FEATURE_TEXT.nebulae.title}
            stateText={features.nebulae ? RENDER_FEATURE_TEXT.nebulae.on : RENDER_FEATURE_TEXT.nebulae.off}
            disabled={sky.mode !== 'galactic'} disabledNote="Only the Galactic sky shows nebulae." />
          <div className="view-dependent">
            <Segmented setting="nebula-visibility" label="Nebula visibility" value={sky.nebulaVisibility} onChange={nebulaVisibility => setSkyView({ nebulaVisibility })}
              disabled={sky.mode !== 'galactic' || !features.nebulae}
              note={sky.mode !== 'galactic' || !features.nebulae ? 'Available with the Galactic sky and Nebulae on.' : undefined}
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
          </div>
        </div>
      </Group>
      <section className="view-info" aria-label="View information and camera help">
        <h3 className="view-info-title">View information &amp; camera help</h3>
        <div className="view-setting view-setting-info" data-view-setting="orientation">
          <span className="view-setting-label">Orbital plane</span>
          <span className="view-setting-value" data-orientation-legend={props.orientation.kind}>{orientationLabel}</span>
          <span className="view-setting-note">{props.orientation.disclosure} Display only; orbital calculations are unaffected.</span>
        </div>
        {props.systemMap ? <p className="view-camera-help" data-camera-help>
          Drag to pan. Scroll or pinch to zoom. Select a label to focus on its branch.
          The distance and Recorded Data Only settings apply to the Orrery. Directional lensing and stellar interaction overlays stay in the Orrery.
        </p> : <>
        <p className="view-camera-help" data-camera-help>
          Drag to orbit {'\u00b7'} Right-drag to pan and release tracking {'\u00b7'} Scroll to zoom {'\u00b7'} Click a label
          (or double-click a body in the list) to fly to and follow it.
        </p>
        <p className="view-camera-help">During camera movement, X and Y mark the system reference plane and Z marks its normal.</p></>}
      </section>
    </div>
  </div>;
}
