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
  RENDER_FEATURE_TEXT, featureApplies, featureInactiveNote, type RenderFeature
} from '../domain/renderFeatures.ts';
import {
  OVERALL_QUALITIES, QUALITY_LABELS, QUALITY_SUMMARIES, controlsForQuality, overallQualityOf, qualityNeedsHighTextures,
  type OverallQuality, type OverallQualityChoice
} from '../domain/overallQuality.ts';
import {
  CATEGORY_TITLES, SETTINGS_CATEGORIES, SETTING_ENTRIES, isResettable, resetValues, searchSettings,
  type SettingEntry, type SettingsCategory
} from '../domain/settingsModel.ts';
import type { ViewPreferences } from '../domain/viewPreferences.ts';
import { APP_VERSION } from '../appVersion.ts';
import { useTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import { setAtmosphericDetail, useAtmosphericDetail } from '../rendering/atmosphericDetailView.ts';
import { setStellarDetail, useStellarDetail } from '../rendering/stellarDetailView.ts';
import { setPlanetDisplayMode, usePlanetDisplayMode } from '../rendering/planetDisplayView.ts';
import { toggleBrownDwarfView, useBrownDwarfView } from '../rendering/brownDwarfView.ts';
import { toggleYoungStarEnvironment, useYoungStarEnvironment } from '../rendering/youngStarView.ts';
import { toggleEvolvedStarEnvironment, useEvolvedStarEnvironment } from '../rendering/evolvedStarView.ts';
import { toggleCompactStarEffects, useCompactStarEffects } from '../rendering/compactStarView.ts';
import { toggleStellarInteractions, useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { setRenderFeature, setRenderFeatures, useRenderFeatures } from '../rendering/renderFeatureView.ts';
import { setSkyView, useSkyView } from '../rendering/skyView.ts';
import { CloseIcon, SettingsCategoryIcon } from './icons.tsx';
import { ConnectionForm } from './DataConnection.tsx';
import { resetInspectorLayout } from './inspectorSectionStorage.ts';
import { applyInterfaceTextSize, applyStoreViewPreferences, readSettingsCategory, useInterfaceTextSize, writeSettingsCategory } from './viewPreferenceStorage.ts';
import type { ProjectLink } from '../services/catalog.ts';
import { clearCommunityData, communityDataLocation, communityDataSettings, importCommunityData, isDesktop, openProjectLink } from '../services/catalog.ts';
import type { CommunityChange, CommunityStatus, DataConnection } from '../domain/types.ts';
import { COMMUNITY_CREDIT, COMMUNITY_NETWORK_DISCLOSURE, formatStorage } from '../domain/communityData.ts';
import { materialCacheSettings, type MaterialCacheChange, type MaterialCacheStatus } from '../services/materialCache.ts';
import { refreshMaterialCacheCapability } from '../rendering/terrestrialPersistence.ts';

/**
 * The unified Settings panel, docked in the right-hand panel slot
 * in place of the Body Inspector while open (App mounts it only while open, so
 * it costs nothing when closed). It replaces the viewport View Settings dialog
 * and the masthead Journal & Database Connection dialog.
 *
 * Seven categories (View, Camera, Exploration, Graphics, Data & storage,
 * Community data (Spansh), About) sit on a slim icon strip; search matches
 * names and tooltip text across all of them (`domain/settingsModel.ts`).
 * Only the active category is mounted. Every former control keeps its state
 * source, value, default, behaviour and `data-view-setting` hook: App-owned
 * scale/visibility/texture state, and the shared external stores for the
 * planet/stellar/interaction/sky/render-feature modes. Two- or three-state
 * MODES use a segmented radio group; show/hide or optional layers use a
 * labelled switch. Display changes apply immediately (live preview).
 *
 * Graphics tooltips end with a performance-cost note (`SettingEntry.cost`).
 * A switch that has no effect at the current Texture Quality stays visible
 * but disabled, with the reason, and keeps its value for when it applies.
 *
 * Reset covers DISPLAY preferences only (`resetValues`): never the journal or
 * catalogue folders, the material cache, Spansh data or its switch, or the
 * workspace layout.
 *
 * M5 Package B (ORR-071): the former viewport status strip's disclosures live
 * here, next to the setting they describe: the current sky status, the
 * display-only orbital-plane orientation, the LOG/REAL scale mismatch warning,
 * the interactions' schematic-scale caveat and the camera controls.
 */
type Props = {
  systemMap?: boolean;
  /** Reload the displayed system after a community-data change. */
  onCommunityDataChanged?: () => void;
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
  /** Automatic inspection of newly scanned or mapped planets/moons. */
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
  /** The data connection form (null in the browser demo). */
  connection: DataConnection | null;
  onConnectionSaved: (connection: DataConnection) => void;
  onConnectionBusyChange: (busy: boolean) => void;
  /** Apply the App-owned (React state) part of a reset; store-backed values are applied here. */
  onResetPreferences: (values: Partial<ViewPreferences>) => void;
  /** Close the panel (Esc and the close button); the opener returns focus to its button. */
  onClose: () => void;
};

type Option<T extends string> = { value: T; label: string; title: string; disabled?: boolean };
/** Append a Graphics performance note to a tooltip. */
const withCost = (text: string, cost?: string) => cost ? text + ' ' + cost : text;
/** The registry entry (tooltip text and performance note) for a setting hook. */
const ENTRY_BY_ID = new Map(SETTING_ENTRIES.map(entry => [entry.id, entry] as const));
const entryOf = (id: string) => ENTRY_BY_ID.get(id);

function Segmented<T extends string>({ setting, label, value, options, onChange, disabled = false, note, stacked = false }: {
  setting: string; label: string; value: T; options: readonly Option<T>[]; onChange: (value: T) => void;
  disabled?: boolean; note?: ReactNode;
  /** Long option labels: place the control on its own full-width line. */
  stacked?: boolean;
}) {
  const name = useId();
  const entry = entryOf(setting);
  return <div className={'view-setting' + (stacked ? ' stacked' : '')} data-view-setting={setting}
    title={entry ? withCost(entry.tip, entry.cost) : undefined}>
    <span className="view-setting-label" id={name + 'label'}>{label}</span>
    <div className="view-segmented" role="radiogroup" aria-labelledby={name + 'label'}>
      {options.map(option => {
        const off = disabled || !!option.disabled;
        return <label key={option.value} title={withCost(option.title, entry?.cost)}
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
  return <div className={'view-setting view-setting-switch' + (disabled ? ' is-inactive' : '')}
    title={withCost(title, entryOf(setting)?.cost)} data-view-setting={setting}>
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

/** Menu order and open/closed states of the Body Inspector (never part of Reset all). */
function InspectorLayoutReset() {
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState('');
  const entry = entryOf('inspector-layout');
  return <div className="view-setting stacked" data-view-setting="inspector-layout" title={entry?.tip}>
    <span className="view-setting-label">Inspector layout</span>
    <span className="view-setting-note">Drag a menu by its title bar to move it, or focus a title and press Alt+Shift+Arrow keys.
      Stars, planets and moons, barycentres and belt clusters each keep their own order.</span>
    {confirm ? <div className="view-cache-confirm" role="group" aria-label="Confirm inspector layout reset">
      <p className="view-setting-note">Restore the default menu order and which menus are open, for every kind of body?</p>
      <div className="view-cache-actions">
        <button className="scene-mode" type="button" onClick={() => setConfirm(false)}>Cancel</button>
        <button className="scene-mode" type="button" data-inspector-layout-confirm
          onClick={() => { resetInspectorLayout(); setConfirm(false); setMessage('Inspector layout restored to its default.'); }}>Reset</button>
      </div>
    </div> : <div className="view-cache-actions">
      <button className="scene-mode" type="button" data-inspector-layout-reset
        onClick={() => { setMessage(''); setConfirm(true); }}>Reset inspector layout</button>
    </div>}
    <span className="view-setting-note" role="status">{message}</span>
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
/** Largest file accepted for import (the native side enforces it too). */
const COMMUNITY_IMPORT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Optional community data (Spansh). Off by default; in this
 * version data enters only through files the user imports, and nothing is
 * downloaded. `onChanged` reloads the displayed system after a change.
 */
function CommunityDataSettings({ onChanged }: { onChanged?: () => void }) {
  const limitId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<CommunityStatus>();
  const [limit, setLimit] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let live = true;
    communityDataSettings().then(next => { if (live) setStatus(next); },
      () => { if (live) setMessage('Community data settings are unavailable until the catalogue is ready.'); });
    return () => { live = false; };
  }, []);
  const run = async (action: () => Promise<CommunityStatus | string>) => {
    setBusy(true);
    setMessage('');
    try {
      const result = await action();
      if (typeof result === 'string') {
        setMessage(result);
        setStatus(await communityDataSettings());
      } else setStatus(result);
      setLimit(undefined);
      onChanged?.();
    } catch (error) {
      setMessage(typeof error === 'string' ? error : 'Could not update community data.');
    } finally {
      setConfirmClear(false);
      setBusy(false);
    }
  };
  const update = (change: CommunityChange) => run(() => communityDataSettings(change));
  const importFile = (file: File) => run(async () => {
    if (file.size > COMMUNITY_IMPORT_MAX_BYTES) return 'The file is larger than 64 MiB.';
    // Raw text goes to the native side unparsed: JavaScript numbers would round 64-bit ids.
    const result = await importCommunityData(await file.text());
    const names = result.imported.map(system => system.name).join(', ');
    return (result.imported.length ? `Imported ${result.imported.length} system${result.imported.length === 1 ? '' : 's'}: ${names}.` : 'Nothing was imported.')
      + (result.rejected.length ? ` Rejected: ${result.rejected.join('; ')}.` : '')
      + (result.evicted ? ` ${result.evicted} older system${result.evicted === 1 ? '' : 's'} removed to stay within the limit.` : '');
  });
  const disabled = busy || confirmClear;
  return <div className="view-community-data" data-community-data={status?.enabled ? 'on' : 'off'}>
    <p className="view-setting-note">Fill gaps in your journal record with community data. Your journal values always win; community values are labelled in the inspector and never count toward your records or discoveries.</p>
    <p className="view-setting-note" data-community-disclosure>{COMMUNITY_NETWORK_DISCLOSURE}</p>
    {status && <>
      <Switch setting="community-data" label="Use community data (Spansh)" checked={status.enabled}
        title="When on, Orbitographer asks Spansh once for a system you open if your journals are missing details, then keeps the answer. Off: Orbitographer never connects to the internet."
        stateText={status.enabled ? 'On · asks Spansh once per incomplete system' : 'Off · journal data only, no internet'}
        disabled={disabled} onChange={enabled => void update({ enabled })} />
      <div className="view-cache-actions">
        <input ref={fileRef} type="file" accept=".json,application/json" hidden
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
        <button className="scene-mode" type="button" disabled={disabled} data-community-import
          title="Import a Spansh system saved from spansh.co.uk/api/dump/<system address>, or a JSON array of such systems"
          onClick={() => fileRef.current?.click()}>Import Spansh file…</button>
        <button className="scene-mode" type="button" disabled={disabled || status.systems === 0}
          onClick={() => setConfirmClear(true)}>Clear community data</button>
      </div>
      <form className="view-cache-capacity" onSubmit={event => {
        event.preventDefault();
        const limitMib = Number(limit ?? status.limitMib);
        if (Number.isInteger(limitMib) && limitMib >= 0 && limitMib <= 100000) void update({ limitMib });
      }}>
        <label htmlFor={limitId} title="Optional. 0 means no limit; when set, the oldest stored systems are removed first.">Storage limit (MiB, 0 = none)</label>
        <input id={limitId} type="number" min={0} max={100000} step={1} required disabled={disabled}
          value={limit ?? status.limitMib} onChange={event => setLimit(event.target.value)} />
        <button className="scene-mode" type="submit" disabled={disabled || limit === undefined || Number(limit) === status.limitMib}>Apply</button>
      </form>
      <p className="view-setting-note" role="status">{status.systems} system{status.systems === 1 ? '' : 's'} stored · {formatStorage(status.bytes)}
        {status.limitMib > 0 ? ` · limit ${status.limitMib} MiB` : ' · no limit'}</p>
      {status.location && <p className="view-setting-note view-cache-location" data-community-location>{status.location}</p>}
      <div className="view-cache-actions">
        <button className="scene-mode" type="button" disabled={disabled} data-community-choose-location
          title="Choose a folder for community data. The current data is copied there and verified; the previous file is left where it was."
          onClick={() => void run(() => communityDataLocation('choose'))}>Choose folder</button>
        {status.customLocation && <button className="scene-mode" type="button" disabled={disabled}
          title="Store community data beside the journal catalogue again (current data is copied or merged back)."
          onClick={() => void run(() => communityDataLocation('default'))}>Use default</button>}
      </div>
      {confirmClear && <div className="view-cache-confirm" role="group" aria-label="Confirm clear community data">
        <p className="view-setting-note">Delete all stored community data? Your journal data is not affected.</p>
        <div className="view-cache-actions">
          <button className="scene-mode" type="button" disabled={busy} onClick={() => setConfirmClear(false)}>Cancel</button>
          <button className="scene-mode" type="button" disabled={busy} onClick={() => void run(clearCommunityData)}>Delete community data</button>
        </div>
      </div>}
      {status.lastError && <p className="view-setting-note" role="status">Last problem: {status.lastError}</p>}
      <p className="view-setting-note">{COMMUNITY_CREDIT}</p>
    </>}
    {message && <p className="view-setting-note" role="alert">{message}</p>}
  </div>;
}

/**
 * Public project links shown in About. `name` is the fixed link name the desktop app
 * opens (the page never sends an address); `text` is what is shown and what Copy copies.
 */
const ABOUT_LINKS: readonly { name: ProjectLink; label: string; text: string; openLabel: string }[] = [
  { name: 'repository', label: 'Public repository', text: 'https://github.com/Puppies-On-Acid/orbitographer', openLabel: 'Open the public repository' },
  { name: 'discord', label: 'Discord', text: 'https://discord.gg/S6X4GTDMJr', openLabel: 'Open the Discord invite' },
  { name: 'email', label: 'Email', text: 'orbitographer@gmail.com', openLabel: 'Write an email to Orbitographer' }
];

/** Where the search lands for settings whose control has no `data-view-setting` hook of its own. */
const FOCUS_SELECTOR: Readonly<Record<string, string>> = {
  'journal-folder': '#journal-directory',
  'database-folder': '#database-directory',
  'material-cache': '[data-view-setting="material-cache"]',
  'camera-help': '[data-camera-help]',
  'about-app': '[data-settings-about]',
  'about-credits': '[data-settings-credits]'
};
const focusSelector = (id: string) => FOCUS_SELECTOR[id] ?? `[data-view-setting="${id}"]`;

/** Focus (and scroll to) a setting's control inside `root`; false while it is not mounted yet. */
function focusSetting(root: HTMLElement | null, id: string): boolean {
  const holder = root?.querySelector<HTMLElement>(focusSelector(id));
  if (!holder) return false;
  const control = holder.matches('input,button,select,textarea') ? holder
    : holder.querySelector<HTMLElement>('input:checked:not(:disabled), input:not(:disabled):not([type="hidden"]), button:not(:disabled), select, textarea');
  const target = control ?? holder;
  if (target === holder) holder.tabIndex = -1;
  holder.scrollIntoView?.({ block: 'center' });
  target.focus();
  return true;
}

function AboutSettings() {
  const [copied, setCopied] = useState('');
  const copy = (text: string) =>
    navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false);
  const copyLink = async (label: string, text: string) =>
    setCopied(await copy(text) ? label + ' copied' : 'Could not copy ' + label);
  const open = async (link: typeof ABOUT_LINKS[number]) => {
    try {
      if (await openProjectLink(link.name)) { setCopied(''); return; }
      setCopied('Opening links needs the desktop app.');
    } catch {
      setCopied(await copy(link.text)
        ? "Couldn't open your browser; the address is copied."
        : "Couldn't open your browser or copy the address.");
    }
  };
  return <div>
    <div className="view-setting view-setting-info" data-settings-about tabIndex={-1}>
      <span className="view-setting-label">Orbitographer</span>
      <span className="view-setting-value" data-app-version>Version {APP_VERSION}</span>
      <span className="view-setting-note">The Living Atlas of Distant Worlds. An unofficial, Windows-first Elite Dangerous exploration companion that reads your journals on this PC.</span>
    </div>
    <h4 className="view-subheading">Links</h4>
    {ABOUT_LINKS.map(link => <div className="view-setting settings-link-row" key={link.name} data-settings-link={link.label}>
      <button className="settings-link-button" type="button" onClick={() => void open(link)}
        aria-label={link.openLabel}>{link.label}</button>
      <button className="scene-mode" type="button" onClick={() => void copyLink(link.label, link.text)}
        aria-label={'Copy ' + link.label + ' address'}>Copy</button>
      <span className="view-setting-note settings-link-url">{link.text}</span>
    </div>)}
    <p className="view-setting-note" role="status">{copied}</p>
    {/* Reserved for the future offline Help center (ORR-072, M8); intentionally empty and not shown. */}
    <div data-help-center-slot hidden></div>
    <h4 className="view-subheading">Credits and third-party notices</h4>
    <div data-settings-credits tabIndex={-1}>
      <p className="view-setting-note">Nebula catalogue: EDAstro Nebulae Coordinates Catalogue, credit EDAstro, CMDR Orvidius and CMDR Marx.</p>
      <p className="view-setting-note">{COMMUNITY_CREDIT}</p>
      <p className="view-setting-note">Planetary surface materials are derived from Quixel Megascans content obtained through Fab and used under the Fab Standard License.</p>
      <p className="view-setting-note">Orbitographer is an unofficial community exploration companion and is not affiliated with, endorsed by, or sponsored by Frontier Developments.</p>
    </div>
  </div>;
}

export function SettingsPanel(props: Props) {
  const [category, setCategory] = useState<SettingsCategory>(readSettingsCategory);
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState<'category' | 'all' | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<SettingsCategory, HTMLButtonElement | null>>>({});
  const searchId = useId();
  const planetMode = usePlanetDisplayMode();
  const textSize = useInterfaceTextSize();
  const atmosphericDetail = useAtmosphericDetail();
  const stellarDetail = useStellarDetail();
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
  const searching = query.trim().length > 0;
  const results = searching ? searchSettings(query) : [];

  // Open on the active category's tab (Tab then runs strip, search, controls).
  useEffect(() => { tabRefs.current[category]?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A search result: switch category, then focus its control once mounted (some mount after async status loads).
  useEffect(() => {
    if (!pendingFocus || searching) return;
    let frames = 0;
    let frame = 0;
    const attempt = () => {
      if (focusSetting(contentRef.current, pendingFocus) || ++frames > 30) { setPendingFocus(null); return; }
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus, category, searching]);

  const choose = (next: SettingsCategory, focus?: HTMLElement | null) => {
    setCategory(next);
    writeSettingsCategory(next);
    setConfirm(null);
    focus?.focus();
  };
  const pick = (entry: SettingEntry) => {
    setQuery('');
    choose(entry.category);
    setPendingFocus(entry.id);
  };
  const close = () => { if (!busy) props.onClose(); };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (confirm) setConfirm(null);
    else if (query) setQuery('');
    else close();
  };
  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    const count = SETTINGS_CATEGORIES.length;
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? (index + 1) % count
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? (index + count - 1) % count
        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    const target = SETTINGS_CATEGORIES[next]!;
    choose(target, tabRefs.current[target]);
  };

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

  /** Overall Quality: set the three existing controls (texture, sky quality, feature switches) in one go. */
  const applyQuality = (tier: OverallQuality) => {
    const controls = controlsForQuality(tier);
    props.onTextureQuality(controls.textureQuality);
    setRenderFeatures(controls.features);
    setSkyView({ quality: controls.skyQuality });
  };
  const quality: OverallQualityChoice = overallQualityOf({ textureQuality: props.textureQuality, skyQuality: sky.quality, features });
  const applyReset = (scope: SettingsCategory | 'all') => {
    const values = resetValues(scope === 'all' ? 'all' : isResettable(scope) ? scope : 'view');
    props.onResetPreferences(values);
    applyStoreViewPreferences(values);
    setConfirm(null);
  };

  const viewCategory = <>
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
    <Switch setting="orbits" label={props.systemMap ? 'Hierarchy links' : 'Orbit lines'} checked={props.showOrbitLines} onChange={props.onShowOrbitLines}
      stateText={props.showOrbitLines ? (props.systemMap ? 'Shown' : 'Shown, with approximate-geometry markers') : 'Hidden'}
      title={props.systemMap ? 'Show or hide hierarchy links on the map'
        : 'Show or hide recorded and approximate orbit lines and approximate-geometry markers without changing simulation, camera or bodies'} />
    <Switch setting="labels" label={props.systemMap ? 'Map body labels' : 'Body labels'} checked={props.showBodyLabels} onChange={props.onShowBodyLabels}
      stateText={props.showBodyLabels ? 'Clickable labels shown' : 'Hidden'}
      title={props.systemMap ? 'Show Map body labels. Keyboard focus can still reveal a label when hidden.'
        : 'Show labels for positioned bodies, including tiny REAL-size worlds. Click a label to fly to and follow its body.'} />
    <Segmented setting="interface-text-size" label="Interface text size" value={textSize} onChange={applyInterfaceTextSize}
      stacked options={[
        { value: 'small', label: 'Small', title: 'The smaller interface text of earlier Betas (0.8 and before)' },
        { value: 'normal', label: 'Normal', title: 'Standard interface text' },
        { value: 'large', label: 'Large', title: 'Interface text 15% larger' },
        { value: 'extra-large', label: 'Extra large', title: 'Interface text 30% larger' }
      ]} />
    <InspectorLayoutReset />
    <section className="view-info" aria-label="View information">
      <h3 className="view-info-title">View information</h3>
      <div className="view-setting view-setting-info" data-view-setting="orientation">
        <span className="view-setting-label">Orbital plane</span>
        <span className="view-setting-value" data-orientation-legend={props.orientation.kind}>{orientationLabel}</span>
        <span className="view-setting-note">{props.orientation.disclosure} Display only; orbital calculations are unaffected.</span>
      </div>
    </section>
  </>;

  const cameraCategory = <>
    <Segmented setting="camera-rotation" label="Camera rotation" value={props.cameraRotation}
      onChange={props.onCameraRotation} stacked options={[
        { value: 'unrestricted', label: 'Unrestricted', title: 'Rotate around the current screen axes, including inverted views' },
        { value: 'restricted', label: 'Restricted', title: 'Stay upright and limit elevation to 85° above or below the reference plane' }
      ]} />
    <section className="view-info" aria-label="Camera help">
      <h3 className="view-info-title">Camera help</h3>
      {props.systemMap ? <p className="view-camera-help" data-camera-help tabIndex={-1}>
        Drag to pan. Scroll or pinch to zoom. Select a label to focus on its branch.
        The distance and Recorded Data Only settings apply to the Orrery. Directional lensing and stellar interaction overlays stay in the Orrery.
      </p> : <>
        <p className="view-camera-help" data-camera-help tabIndex={-1}>
          Drag to orbit {'\u00b7'} Right-drag to pan and release tracking {'\u00b7'} Scroll to zoom {'\u00b7'} Click a label
          (or double-click a body in the list) to fly to and follow it.
        </p>
        <p className="view-camera-help">During camera movement, X and Y mark the system reference plane and Z marks its normal.</p></>}
    </section>
  </>;

  const explorationCategory = <>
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
  </>;

  const graphicsCategory = <>
    <Segmented setting="overall-quality" label="Overall Quality" value={quality}
      note={quality === 'custom' ? 'Custom: the individual settings below do not match a tier.' : QUALITY_SUMMARIES[quality]}
      onChange={next => { if (next !== 'custom') applyQuality(next); }}
      options={[
        ...OVERALL_QUALITIES.map(tier => ({
          value: tier as OverallQualityChoice, label: QUALITY_LABELS[tier],
          title: qualityNeedsHighTextures(tier) && !props.highQualityAvailable ? TEXTURE_QUALITY_TEXT.unavailable : QUALITY_SUMMARIES[tier],
          disabled: qualityNeedsHighTextures(tier) && !props.highQualityAvailable
        })),
        { value: 'custom' as OverallQualityChoice, label: QUALITY_LABELS.custom, title: 'Shown when the individual settings below do not match a tier.', disabled: true }
      ]} />
    <Segmented setting="texture-quality" label="Texture Quality" value={texture} onChange={props.onTextureQuality}
      note={textureQualityNote(texture, props.highQualityAvailable, detailLibrary)}
      options={[
        { value: 'low', label: 'Low', title: TEXTURE_QUALITY_TEXT.low },
        { value: 'standard', label: 'Standard', title: TEXTURE_QUALITY_TEXT.standard },
        { value: 'high', label: 'High', title: props.highQualityAvailable ? TEXTURE_QUALITY_TEXT.high : TEXTURE_QUALITY_TEXT.unavailable,
          disabled: !props.highQualityAvailable }
      ]} />
    <Segmented setting="sky-quality" label="Sky quality" value={sky.quality} onChange={next => setSkyView({ quality: next })}
      disabled={sky.mode !== 'galactic'} note={sky.mode !== 'galactic' ? 'Applies to the Galactic sky.' : undefined}
      options={[
        { value: 'basic', label: 'Basic', title: 'Smaller sky texture and fewer stars (lowest GPU memory).' },
        { value: 'enhanced', label: 'Enhanced', title: 'Finer dust lanes and denser star field.' }
      ]} />

    <h4 className="view-subheading">Planets</h4>
    <Segmented setting="atmospheric-detail" label="Atmospheric detail" value={atmosphericDetail} onChange={setAtmosphericDetail}
      disabled={!featureApplies('atmospheres', texture) || !features.atmospheres}
      note={!featureApplies('atmospheres', texture) ? featureInactiveNote('atmospheres', texture)
        : !features.atmospheres ? 'Available when Atmospheres & clouds is on.' : undefined}
      options={[
        { value: 'natural', label: 'Natural', title: 'Show modeled cloud and haze structure with restrained contrast.' },
        { value: 'enhanced', label: 'Enhanced', title: 'Emphasize plausible cloud and haze structure without changing atmospheric opacity.' }
      ]} />

    <h4 className="view-subheading">Stars</h4>
    <Segmented setting="stellar-detail" label="Stellar detail" value={stellarDetail} onChange={setStellarDetail}
      disabled={low} note={low ? lowNote : undefined}
      options={[
        { value: 'natural', label: 'Natural', title: 'Restrained, plausible visible-light appearance of the same modeled surface, plasma and winds.' },
        { value: 'enhanced', label: 'Enhanced', title: 'Reveals more of the same illustrative surface activity, plasma, winds and events. Not a calibrated spectral image; event timing, eligibility, lighting and luminosity are unchanged.' }
      ]} />
    <Segmented setting="brown-dwarfs" label="Brown dwarfs (L/T/Y)" stacked value={brownEnhanced ? 'enhanced' : 'visible'}
      onChange={next => { if ((next === 'enhanced') !== brownEnhanced) toggleBrownDwarfView(); }}
      disabled={low} note={low ? lowNote : undefined}
      options={[
        { value: 'visible', label: 'Visible light', title: 'Visible light (approximate): temperature-led dim self-emission, brighter and warmer where clouds thin over deeper, hotter layers and dimmer, duller under thick cloud (illustrative), not calibrated photometry. Light from OTHER stars in the system is calculated and reflected by the atmosphere (model albedo) on the lit hemisphere; the night side gets none. Planet Illumination does not affect brown dwarfs.' },
        { value: 'enhanced', label: 'Enhanced exposure', title: 'Enhanced exposure (illustrative): a display aid that reveals illustrative clouds, not measured chemistry or infrared false color. Calculated reflected companion starlight is unchanged.' }
      ]} />
    <h4 className="view-subheading">Illustrative stellar layers (off by default)</h4>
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
      title="O and B stars, neutron stars and variable white dwarfs (DAV, DBV, DOV, DCV) only. The journal records no wind, mass-loss rate, magnetic axis, beam, disk, pulsation period or amplitude. Illustrative mode draws original schematic O/B winds (outflowing clumps, rotating interaction regions only with a recorded rotation period, occasional magnetic confinement), a decretion disk on a few eligible rapidly rotating B stars, neutron-star pulsar beams that sweep at the recorded rotation period (their tilt and width are not measured), and subtle, unmeasured white-dwarf and O-star brightness variations; nothing is detected or measured. White dwarfs never receive jets." />
    <Switch setting="interactions" label="Stellar interactions" checked={interactions}
      onChange={next => { if (next !== interactions) toggleStellarInteractions(); }}
      disabled={low} disabledNote={lowNote}
      stateText={interactions
        ? 'Physics-informed illustrative AUTO' + (props.interactionsShown ? ' \u00b7 drawn here, not observed' + (physicalScale ? '' : ', schematic scale') : '')
        : 'OFF'}
      title="Resolved stellar pairs only. Screens Roche-lobe filling from recorded masses, radii and orbits (Eggleton). AUTO draws an ILLUSTRATIVE stream, focused wind, schematic disk or hotspot for conservative candidates; nothing is journal-observed and no transfer rate, wind or disk is measured." />

    <h4 className="view-subheading">Sky</h4>
    <Segmented setting="sky-mode" label="Background sky" value={sky.mode} onChange={mode => setSkyView({ mode })}
      note={<><span className="view-setting-status" data-sky-legend>{props.skyLegend}</span> {props.skyNote}</>}
      options={[
        { value: 'galactic', label: 'Galactic', title: 'Location-aware Milky Way from each system’s journal StarPos: disk, bulge, dust lanes and star density are plausible illustrative approximations. Systems without a recorded position show a generic non-positional starfield.' },
        { value: 'classic', label: 'Classic', title: 'The original fixed decorative 2,200-point starfield on black (not location-aware).' },
        { value: 'off', label: 'Off', title: 'Black background with no decorative sky.' }
      ]} />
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

    <h4 className="view-subheading">Feature switches</h4>
    {feature('craters', 'craters')}
    {feature('atmospheres', 'atmospheres')}
    {feature('stellarPlasma', 'stellar-plasma')}
    {feature('stellarTransients', 'stellar-transients')}
    {feature('lensing', 'lensing')}
    {feature('belts', 'belts')}
    <Switch setting="nebulae" label={RENDER_FEATURE_TEXT.nebulae.label} checked={features.nebulae}
      onChange={next => setRenderFeature('nebulae', next)} title={RENDER_FEATURE_TEXT.nebulae.title}
      stateText={features.nebulae ? RENDER_FEATURE_TEXT.nebulae.on : RENDER_FEATURE_TEXT.nebulae.off}
      disabled={sky.mode !== 'galactic'} disabledNote="Only the Galactic sky shows nebulae." />
  </>;

  const dataCategory = <>
    {props.connection ? <ConnectionForm connection={props.connection} onSaved={props.onConnectionSaved}
      onClose={close} onBusyChange={value => { setBusy(value); props.onConnectionBusyChange(value); }} />
      : <p className="view-setting-note">The browser demo uses synthetic systems. Connect to local journals and a catalog in the desktop app.</p>}
    {isDesktop() && <>
      <h4 className="view-subheading">Material cache</h4>
      <div data-view-setting="material-cache"><MaterialCacheSettings suspended={low} /></div>
    </>}
  </>;

  const communityCategory = isDesktop()
    ? <CommunityDataSettings onChanged={props.onCommunityDataChanged} />
    : <p className="view-setting-note">Community data is available in the desktop app. Optional; journal data stays authoritative.</p>;

  const content: Record<SettingsCategory, ReactNode> = {
    view: viewCategory, camera: cameraCategory, exploration: explorationCategory, graphics: graphicsCategory,
    data: dataCategory, community: communityCategory, about: <AboutSettings />
  };
  const resettable = isResettable(category);

  return <section id="settingsPanel" className="settings-panel" aria-label="Settings" onKeyDown={onKeyDown} data-settings-category={category}>
    <div className="settings-head">
      <h2>Settings</h2>
      <button type="button" className="tool-button" aria-label="Close settings" data-tooltip="Close (Esc)" disabled={busy} onClick={close}><CloseIcon /></button>
    </div>
    <div className="settings-body">
      <div className="settings-strip" role="tablist" aria-orientation="vertical" aria-label="Settings categories">
        {SETTINGS_CATEGORIES.map((id, index) => <button key={id} type="button" role="tab" id={'settings-tab-' + id}
          ref={element => { tabRefs.current[id] = element; }}
          aria-selected={category === id} aria-controls="settings-tabpanel" aria-label={CATEGORY_TITLES[id]}
          tabIndex={category === id ? 0 : -1} disabled={busy && category !== id} data-tooltip={CATEGORY_TITLES[id]}
          className={'settings-tab' + (category === id ? ' active' : '')}
          onClick={() => choose(id)} onKeyDown={event => onTabKey(event, index)}><SettingsCategoryIcon category={id} />
          <span className="settings-tab-label" aria-hidden="true">{CATEGORY_TITLES[id]}</span></button>)}
      </div>
      <div className="settings-main">
        <div className="settings-search">
          <label htmlFor={searchId} className="sr-only">Search settings</label>
          <input id={searchId} type="search" placeholder="Search settings" autoComplete="off" spellCheck={false}
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && results[0]) { event.preventDefault(); pick(results[0]); } }} />
        </div>
        <div className="settings-content" id="settings-tabpanel" role={searching ? 'region' : 'tabpanel'}
          aria-labelledby={searching ? undefined : 'settings-tab-' + category} aria-label={searching ? 'Search results' : undefined} ref={contentRef}>
          {searching ? <>
            <p className="view-setting-note" role="status">{results.length} setting{results.length === 1 ? '' : 's'} found</p>
            <ul className="settings-results">
              {results.map(entry => <li key={entry.id}>
                <button type="button" className="settings-result" data-settings-result={entry.id} onClick={() => pick(entry)}>
                  <span className="settings-result-name">{entry.label}</span>
                  <span className="settings-result-category">{CATEGORY_TITLES[entry.category]}</span>
                  <span className="settings-result-tip">{entry.tip}</span>
                </button>
              </li>)}
            </ul>
          </> : <>
            <h3 className="settings-category-title">{CATEGORY_TITLES[category]}</h3>
            {category === 'community' && <p className="view-group-hint">Optional. Journal data stays authoritative.</p>}
            {content[category]}
          </>}
        </div>
      </div>
    </div>
    <div className="settings-foot">
      {confirm ? <div className="view-cache-confirm" role="group" aria-label="Confirm reset">
        <p className="view-setting-note">{confirm === 'all'
          ? 'Reset every display setting to its default?' : `Reset the ${CATEGORY_TITLES[category]} settings to their defaults?`}
          {' '}Journal and catalogue folders, the material cache, Spansh data and its switch, overlays, your workspace layout and the inspector layout are not changed.</p>
        <div className="view-cache-actions">
          <button className="scene-mode" type="button" onClick={() => setConfirm(null)}>Cancel</button>
          <button className="scene-mode" type="button" data-settings-confirm-reset onClick={() => applyReset(confirm === 'all' ? 'all' : category)}>Reset</button>
        </div>
      </div> : <>
        {resettable ? <button className="scene-mode" type="button" data-settings-reset="category" onClick={() => setConfirm('category')}>Reset this category</button>
          : <p className="view-setting-note settings-no-reset" data-settings-reset="none">
            {category === 'about' ? 'About has no settings to reset.'
              : 'Not reset here: these are folders and stored data, never display defaults.'}</p>}
        <button className="scene-mode" type="button" data-settings-reset="all" onClick={() => setConfirm('all')}>Reset all</button>
      </>}
    </div>
  </section>;
}
