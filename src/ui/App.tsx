import { SettingsPanel } from './SettingsPanel.tsx';
import { useRecordBadges } from './recordBadgeRequest.ts';
import { HighlightsRecordsPanel } from './HighlightsRecordsPanel.tsx';
import { bodyDiscoveries, DISCOVERY_GROUPS } from '../domain/systemHighlights.ts';
import { readDiscoveryPreferences, saveDiscoveryPreferences, type DiscoveryOverrides } from '../domain/discoveryPreferences.ts';
import { useSystemDiscoveries } from './useSystemDiscoveries.ts';
import { DiscoveryEvidenceView } from './DiscoveryEvidenceView.tsx';
import type { EclipseSample } from '../domain/discoveryEvidence.ts';
import type { BodyTree, DataConnection } from '../domain/types.ts';
import { describeRecordMetric, formatRecordValue } from '../domain/galacticRecords.ts';
import type { BodyRecordBadge } from '../domain/galacticRecords.ts';
import { InteractionPanel } from './InteractionPanel.tsx';
import { GravityZonesPanel, HabitableZonePanel } from './ZoneAnalysisPanels.tsx';
import { APP_VERSION } from '../appVersion.ts';
import { systemBodyCounts } from '../domain/bodyList.ts';
import type { BodyListFilter } from '../domain/bodyList.ts';
import { INITIAL_CAMERA_REQUEST, nextCameraRequest, type CameraIntent } from '../domain/bodySelection.ts';
import { Masthead } from './Masthead.tsx';
import { SystemOverview } from './SystemOverview.tsx';
import { BodyHierarchy, shortName } from './BodyHierarchy.tsx';
import { TransportBar } from './TransportBar.tsx';
import { PanelResizer } from './PanelResizer.tsx';
import { useWorkspaceLayout } from './workspaceLayoutStorage.ts';
import {
  effectiveLayout, isFocusMode, keyboardPreviewResize, keyboardResize, layoutWithSettings, maxPanelWidthFor, PANEL_LIMITS, PREVIEW_LIMITS, resetWorkspaceLayout,
  resizePanel, resizePreview, setPanelOpen, toggleFocusMode, type PanelSide
} from '../domain/workspaceLayout.ts';
import {
  EMPTY_HISTORY, canGoBack, canGoForward, describeEntry, followJournal, pushEntry, removeEntry,
  replaceCurrent, stepHistory, type HistoryCamera, type HistoryEntry, type NavigationHistory
} from '../domain/navigationHistory.ts';
import { ExpansionMemory } from '../domain/bodyTree.ts';
import { badgeTier, rankDescription, rankLabel, sortBadges } from '../domain/recordPages.ts';
import { CollapseLeftIcon, CollapseRightIcon, FitSystemIcon, OrientationIcon, PanelLeftIcon, PanelRightIcon } from './icons.tsx';
import { useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { useRenderFeatures } from '../rendering/renderFeatureView.ts';
import { interactionsForBody, screenSystemInteractions } from '../domain/binaryInteraction.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import { demoByAddress } from '../domain/demoGallery.ts';
import { buildDrawnHierarchy, buildHierarchy, positionsAt, systemAnchorId } from '../domain/hierarchy.ts';
import { snapshotHasBody } from '../domain/communityData.ts';
import { buildSchematicLayout, schematicProvenance } from '../domain/schematicOrbits.ts';
import { isUnresolved, orbitResolution, orbitResolutionText } from '../domain/orbitResolution.ts';
import { galacticContextFor } from '../domain/galacticCoordinates.ts';
import { describeSky } from '../domain/galacticSky.ts';
import { useSkyView } from '../rendering/skyView.ts';
import type { SkyBakeLayer } from '../rendering/galacticSky.ts';
import { createNebulaDiagnosticLayer } from '../rendering/nebulaDiagnosticLayer.ts';
import { createPlanetaryInteriorLayer } from '../rendering/planetaryNebulaLayer.ts';
import { createNebulaVolumeLayer } from '../rendering/nebulaVolumeLayer.ts';
import { EMPTY_VOLUME_PLAN, describeVolumes, planNebulaVolumes, type VolumePlan } from '../domain/nebulaVolumes.ts';
import { describeInterior, interiorHost, planetaryInteriorRecipe } from '../domain/planetaryNebulaInterior.ts';
import { useNebulaEnvironment } from './useNebulaEnvironment.ts';
import { NebulaPanel } from './NebulaPanel.tsx';
import { OverlaysPanel } from './OverlaysPanel.tsx';
import type { OverlayReport } from '../rendering/scienceOverlays.ts';
import { forecastPairRecurrences, forecastPotentialOverlaps, nextConfirmedRecurringOverlap, summarizePairRecurrences } from '../domain/encounters.ts';
import { activeEncounterForPair, nextContactCursor } from '../domain/encounterNavigation.ts';
import type { ActivePairContact } from '../domain/encounterNavigation.ts';
import type { EncounterForecast, PairRecurrenceForecast, PredictedOverlap } from '../domain/encounters.ts';
import { localClosestApproachAfter, physicalPairSeparationAt } from '../domain/encounterDiagnostics.ts';
import type { LocalClosestApproach } from '../domain/encounterDiagnostics.ts';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { fitPeriodToThirtySeconds } from '../domain/clock.ts';
import { eliteTimeInput, formatEliteUtc, isSupportedSimulationTime, parseEliteTimeInput } from '../domain/eliteTime.ts';
import { SKY_SECTION, buildBodyReport, withTimedDerived } from '../domain/bodyKnowledge.ts';
import { mergeDerivedExplanations, orbitMeanStarlight, timedDerived } from '../domain/derivedProperties.ts';
import type { DerivedQuantity, FluxEstimate } from '../domain/derivedProperties.ts';
import { isAsteroidBeltCluster } from '../domain/orbitingBands.ts';
import { shouldFollowJournalSystem } from '../domain/systemFollow.ts';
import { SystemNavigation } from '../domain/systemNavigation.ts';
import { createCatalogPublisher, importAndPublish } from '../domain/catalogRefresh.ts';
import { liveDiscoveryFit, liveScanSelection } from '../domain/liveScan.ts';
import { inspectorScope, sectionId } from '../domain/inspectorDisclosure.ts';
import { useInspectorReorder, useInspectorSections } from './inspectorSectionStorage.ts';
import { bodyDesignation } from '../domain/barycentreName.ts';
import type { SystemSnapshot } from '../domain/types.ts';
import type { WorkspaceView } from '../domain/systemMap.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { systemOrientation } from '../domain/systemOrientation.ts';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { BodyModelDetails } from './BodyModelDetails.tsx';
import { BodyCommunityDetails, useCommunityEnabled, useCommunityFetch } from './CommunityDataView.tsx';
import { GasObservationControl } from './GasObservationControl.tsx';
import { surfaceModeForQuality, type TextureQuality } from '../domain/textureQuality.ts';
import { initialViewPreferences, useInterfaceTextSize, useViewPreferencePersistence } from './viewPreferenceStorage.ts';
import { INTERFACE_TEXT_SCALE, type ViewPreferences } from '../domain/viewPreferences.ts';
import type { CameraRotationMode } from '../domain/orbitNavigation.ts';
import { probeTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import {
  hasCompleteM3PreviewManifest, M3_PREVIEW_ROOT
} from '../domain/m3Preview.ts';
import {
  getCurrentSystemAddress, getSystem, getSystemRecordBadges,
  isDesktop, refreshCatalog, subscribeJournalChanges
} from '../services/catalog.ts';
import { JOURNAL_FALLBACK_REFRESH_MS } from '../domain/types.ts';
import { terrestrialResearchBridge } from '../services/terrestrialResearch.ts';
import { materialCacheBridge } from '../services/materialCache.ts';
import { configureTerrestrialPersistence, terrainResearch } from '../rendering/terrestrialPersistence.ts';

configureTerrestrialPersistence(terrainResearch && import.meta.env.VITE_MATERIAL_CACHE_SHIPPING_QA !== '1'
  ? terrestrialResearchBridge : materialCacheBridge);

const TARGET_DEMO_BODY = 4;
function physicalKilometres(metres: number): string {
  return (metres / 1000).toLocaleString('en-US',
    { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + ' km';
}
function Detail({ name, value, note }: { name: string; value: string; note?: string }) {
  return <div className="detail-row">
    <div className="detail-name">{name}</div>
    <div className="detail-value" title={note}>{value}</div>
  </div>;
}
const NO_SKY_LAYERS: readonly SkyBakeLayer[] = Object.freeze([]);

/** Keyboard-reachable inputs, formulas, limits and missing fields for a section's derived values. */
function DerivedFormulas({ rows }: { rows: readonly DerivedQuantity[] }) {
  // Owner review (follow-up): shared formulas, inputs and caveats are stated once.
  const entries = mergeDerivedExplanations(rows);
  const parts = (items: { label: string | null; text: string }[]) =>
    items.map(item => (item.label ? item.label + ': ' : '') + item.text).join('; ');
  return <details className="derived-formulas" data-derived-formulas>
    <summary>How these are calculated</summary>
    <ul>{entries.map(entry => <li key={entry.key}>
      {/* Formulas per label name their own labels; otherwise the labels lead the entry. */}
      {entry.formulas.length > 1
        ? <>{entry.formulas.map((formula, index) => <span key={index}>{index ? '; ' : ''}<strong>{formula.label}</strong>: {formula.text}</span>)}{entry.assumption ? ' (assumption)' : ''}.</>
        : <><strong>{entry.labels.join(', ')}</strong>{entry.assumption ? ' (assumption)' : ''}: {parts(entry.formulas)}.</>}
      {entry.inputs.length > 0 && <> Inputs: {parts(entry.inputs)}.</>}
      {' '}{entry.applicability}
      {entry.unavailableReason && <> <em>Not calculated: {entry.unavailableReason}.</em></>}
      {entry.note && <> {entry.note}</>}
    </li>)}</ul>
  </details>;
}

/** Inspector section titles are domain constants in capitals; the interface
 * shows them in sentence case ("PHYSICAL CHARACTERISTICS" -> "Physical characteristics"). */
function sectionTitle(title: string): string {
  const lower = title.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
/** Physical beside orbital, then environment beside composition, etc. */
const SECTION_ORDER = ['PHYSICAL CHARACTERISTICS', 'ORBITAL MECHANICS', 'ENVIRONMENT & SURFACE', 'ATMOSPHERIC COMPOSITION',
  'SOLID COMPOSITION', 'SURFACE MATERIALS', 'RINGS', 'ASTEROID BELTS', 'UNCLASSIFIED ORBITAL STRUCTURES',
  SKY_SECTION, 'EXPLORATION RECORD', 'SIGNALS & ORGANIC LIFE'];
function sectionRank(title: string): number {
  const index = SECTION_ORDER.indexOf(title);
  return index < 0 ? SECTION_ORDER.length : index;
}
/** Editable targets keep Alt+Arrow for text editing. */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}
type SwitchResult = { status: 'ok'; snapshot: SystemSnapshot; revision: number; defaultBodyId: number | null; changed: boolean }
  | { status: 'stale' } | { status: 'failed'; message: string };

export function App({ initialConnection }: { initialConnection: DataConnection | null }) {
  const desktop = isDesktop();
  const [system, setSystem] = useState<SystemSnapshot>(DEMO_SYSTEM);
  const [totalSystemCount, setTotalSystemCount] = useState<number | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  // Catalogue changes are published, but held during a data-connection change.
  const [catalogPublisher] = useState(() => createCatalogPublisher(() => setCatalogRevision(revision => revision + 1)));
  const observationReload = useRef(0);
  /** Re-read the displayed journal system after a community-data change. */
  // Re-read whether community data is on after any change.
  const [communityRevision, setCommunityRevision] = useState(0);
  const reloadForCommunityData = useCallback(() => {
    setCommunityRevision(revision => revision + 1);
    const address = snapshotRef.current.address;
    if (demoByAddress(address)) return;
    const ticket = ++observationReload.current;
    void getSystem(address).then(next => {
      if (ticket !== observationReload.current || snapshotRef.current.address !== address) return;
      snapshotRef.current = next;
      setSystem(next);
    }, () => { /* the next journal refresh retries */ });
  }, []);
  // Asks Spansh once for an incomplete system (only while on).
  const communityFetch = useCommunityFetch(system, reloadForCommunityData);
  const communityEnabled = useCommunityEnabled(desktop, communityRevision);
  const activeAddress = system.address;
  const [selectedId, setSelectedId] = useState<number | null>(TARGET_DEMO_BODY);
  const [discoveryThresholds, setDiscoveryThresholds] = useState(() => readDiscoveryPreferences(localStorage));
  const saveDiscoveryThresholds = (next: DiscoveryOverrides) => {
    setDiscoveryThresholds(saveDiscoveryPreferences(localStorage, next));
  };
  const discovery = useSystemDiscoveries(system, desktop && !demoByAddress(system.address),
    catalogRevision, discoveryThresholds);
  const selectedDiscoveryGroups = useMemo(() => {
    const discoveries = bodyDiscoveries(discovery.items, selectedId);
    return DISCOVERY_GROUPS.map(group => ({ group, items: discoveries.filter(item => item.group === group) }))
      .filter(({ items }) => items.length > 0);
  }, [discovery.items, selectedId]);
  // Back / Forward history (bounded; see domain/navigationHistory.ts).
  // On desktop the start-up demo is only a placeholder until the journal is
  // followed, so history starts empty there; the browser demo starts with it.
  const [history, setHistoryState] = useState<NavigationHistory>(() => desktop ? EMPTY_HISTORY : pushEntry(EMPTY_HISTORY, {
    address: DEMO_SYSTEM.address, systemName: DEMO_SYSTEM.name, bodyId: TARGET_DEMO_BODY,
    bodyName: DEMO_SYSTEM.bodies.find(body => body.id === TARGET_DEMO_BODY)?.name ?? null, camera: 'inspect', source: 'user'
  }));
  const historyRef = useRef(history);
  const setHistory = useCallback((change: (current: NavigationHistory) => NavigationHistory) => {
    historyRef.current = change(historyRef.current);
    setHistoryState(historyRef.current);
  }, []);
  // Persistent, resizable side panels.
  const workspace = useWorkspaceLayout();
  const workspaceRef = useRef<HTMLDivElement>(null);
  const explorerCollapse = useRef<HTMLButtonElement>(null);
  const explorerRestore = useRef<HTMLButtonElement>(null);
  const inspectorCollapse = useRef<HTMLButtonElement>(null);
  const inspectorRestore = useRef<HTMLButtonElement>(null);
  // Collapsed hierarchy branches: per system, session-only, bounded.
  const [expansionMemory] = useState(() => new ExpansionMemory());
  const [collapsedBranches, setCollapsedBranches] = useState<{ address: string; ids: ReadonlySet<number> }>(
    () => ({ address: DEMO_SYSTEM.address, ids: new Set() }));
  // Sidebar single-click inspects; double-click / F / preview click focuses.
  const [cameraRequest, setCameraRequest] = useState(INITIAL_CAMERA_REQUEST);
  const [filter, setFilter] = useState<BodyListFilter>('all');
  const [recordsOpen, setRecordsOpen] = useState(false);
  const closeRecords = useCallback(() => setRecordsOpen(false), []);
  const [warp, setWarp] = useState(1);
  const [simTime, setSimTime] = useState(Date.now());
  // Back/Forward keep the simulation clock: the orrery starts a new timeline
  // whenever the system changes, so the pre-switch time is re-applied after it.
  const simTimeRef = useRef(simTime);
  simTimeRef.current = simTime;
  const clockRestoreRef = useRef<number | null>(null);
  const [environmentFits, setEnvironmentFits] = useState<Record<number, EnvironmentFit>>({});
  const [resetTimeToken, setResetTimeToken] = useState(0);
  // M5 Package E (ORR-086): camera-only whole-system overview requests.
  const [fitSystemToken, setFitSystemToken] = useState(0);
  const [resetOrientationToken, setResetOrientationToken] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ utcMs: number; revision: number } | null>(null);
  const [dateOpen, setDateOpen] = useState(false);
  const [dateDraft, setDateDraft] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [forecastDays, setForecastDays] = useState(30);
  const [forecast, setForecast] = useState<EncounterForecast | null>(null);
  const [forecastPending, setForecastPending] = useState(false);
  const [forecastError, setForecastError] = useState<string | null>(null);
  const [recurrenceDays, setRecurrenceDays] = useState(3650);
  const [recurrence, setRecurrence] = useState<PairRecurrenceForecast | null>(null);
  const [recurrencePending, setRecurrencePending] = useState(false);
  const [recurrenceError, setRecurrenceError] = useState<string | null>(null);
  // The last selected recurrence contact also drives Pause, Minimum, Replay.
  const [activeContact, setActiveContact] = useState<ActivePairContact | null>(null);
  const recurrenceRevisionRef = useRef(0);
  const [monitoredPair, setMonitoredPair] = useState<{
    bodyAId: number; bodyBId: number
  } | null>(null);
  const [localMinimum, setLocalMinimum] = useState<LocalClosestApproach | null>(null);
  const forecastRevisionRef = useRef(0);
  // Persistent View Settings: App-owned values start from the preferences
  // restored in main.tsx before the first render (defaults otherwise).
  const [distanceMode, setDistanceMode] = useState<DistanceMode>(() => initialViewPreferences().distanceMode);
  const [bodySizeMode, setBodySizeMode] = useState<BodySizeMode>(() => initialViewPreferences().bodySizeMode);
  const [adaptiveBodyScaling, setAdaptiveBodyScaling] = useState(() => initialViewPreferences().adaptiveBodyScaling);
  const [adaptiveStrength, setAdaptiveStrength] = useState(() => initialViewPreferences().adaptiveStrength);
  const [showOrbitLines, setShowOrbitLines] = useState(() => initialViewPreferences().showOrbitLines);
  const [showBodyLabels, setShowBodyLabels] = useState(() => initialViewPreferences().showBodyLabels);
  const [showMapBodyLabels, setShowMapBodyLabels] = useState(() => initialViewPreferences().showMapBodyLabels);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(() => initialViewPreferences().workspaceView);
  const isSystemMap = workspaceView === 'system-map';
  const showActiveBodyLabels = isSystemMap ? showMapBodyLabels : showBodyLabels;
  const [recordedDataOnly, setRecordedDataOnly] = useState(() => initialViewPreferences().recordedDataOnly);
  // View Settings > Automatically inspect scanned and mapped bodies (default on).
  const [autoInspectScans, setAutoInspectScans] = useState(() => initialViewPreferences().autoInspectScans);
  const autoInspectRef = useRef(autoInspectScans);
  autoInspectRef.current = autoInspectScans;
  const [recordBadgeMode, setRecordBadgeMode] = useState(() => initialViewPreferences().recordBadgeMode);
  const [cameraRotation, setCameraRotation] = useState<CameraRotationMode>(() => initialViewPreferences().cameraRotation);
  // M5 Package B (ORR-080), extended to three tiers: Texture Quality Low/Standard/High selects
  // the material SOURCE (textureQuality.ts); Standard is the default and High
  // falls back to Standard without verified assets.
  const [textureQuality, setTextureQuality] = useState<TextureQuality>(() => initialViewPreferences().textureQuality);
  useViewPreferencePersistence({ distanceMode, bodySizeMode, adaptiveBodyScaling, adaptiveStrength, showOrbitLines, showBodyLabels, showMapBodyLabels, textureQuality, cameraRotation, recordedDataOnly, autoInspectScans, recordBadgeMode, workspaceView });
  const [m3PreviewAvailable, setM3PreviewAvailable] = useState(false);
  const surfaceMode = surfaceModeForQuality(textureQuality, m3PreviewAvailable);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connection, setConnection] = useState(initialConnection);
  const connectionBusy = useRef(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [loading, setLoading] = useState(false);
  const [locatingCurrent, setLocatingCurrent] = useState(false);
  const [navigation] = useState(() => new SystemNavigation<SystemSnapshot>());
  const snapshotRef = useRef(DEMO_SYSTEM);
  const connectionRevisionRef = useRef(0);
  const locatingRef = useRef(false);
  useEffect(() => () => {
    navigation.invalidate();
    connectionRevisionRef.current++;
    refreshInFlightRef.current = null;
  }, [navigation]);
  const refreshInFlightRef = useRef<Promise<boolean> | null>(null);
  const sessionPrimedRef = useRef(false);
  const lastManualSelectionRef = useRef<number | null>(null);
  const lastManualCameraRef = useRef<number | null>(null);
  const manualCameraRevisionRef = useRef(0);
  const noteCameraInteraction = useCallback(() => {
    lastManualCameraRef.current = Date.now();
    manualCameraRevisionRef.current++;
  }, []);
  const manualSelectionRevisionRef = useRef(0);
  const pickedRef = useRef(false);
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const dismissedErrorRef = useRef<string | null>(null);

  // Dismissing a recurring import error suppresses that exact message until
  // a refresh succeeds (other messages still show meanwhile).
  const reportError = useCallback((message: string) => {
    setError(message === dismissedErrorRef.current ? null : message);
  }, []);
  const dismissStatus = () => {
    if (error) {
      dismissedErrorRef.current = error;
      setError(null);
    } else {
      setNotice(null);
    }
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // M3 Priority 4: the optional hash-verified terrestrial detail library.
  useEffect(() => probeTerrestrialLibrary(), []);

  // High texture quality only after the installer has verified all 30 maps.
  useEffect(() => {
    let cancelled = false;
    fetch(M3_PREVIEW_ROOT + 'manifest.json', { cache: 'no-store' })
      .then(response => response.ok ? response.json() as Promise<unknown> : null)
      .then(value => {
        if (cancelled) return;
        const available = hasCompleteM3PreviewManifest(value);
        setM3PreviewAvailable(available);
        // Never claim High without verified assets; a chosen Low stays Low.
        if (!available) setTextureQuality(current => current === 'high' ? 'standard' : current);
      })
      .catch(() => {
        if (!cancelled) {
          setM3PreviewAvailable(false);
          setTextureQuality(current => current === 'high' ? 'standard' : current);
        }
      });
    return () => { cancelled = true; };
  }, []);

  const recordBadges = useRecordBadges(
    desktop && !demoByAddress(system.address) ? system.address : null,
    catalogRevision, recordBadgeMode, getSystemRecordBadges,
  );
  const badgesByBody = useMemo(() => {
    const groups = new Map<number, BodyRecordBadge[]>();
    for (const badge of recordBadges) {
      const current = groups.get(badge.bodyId) ?? [];
      current.push(badge);
      groups.set(badge.bodyId,current);
    }
    return groups;
  }, [recordBadges]);

  // Counts, forecasts and interaction screening use the
  // journal tree; the scene, lists and inspector use the drawn tree, which
  // adds bodies known only from community data (never in Recorded Data Only).
  const journalTree = useMemo(() => buildHierarchy(system), [system]);
  const tree = useMemo(() => recordedDataOnly || !system.communityBodies?.length ? journalTree : buildDrawnHierarchy(system),
    [system, journalTree, recordedDataOnly]);
  // Runs after the orrery's own system-change effect (children commit first).
  useEffect(() => {
    const utcMs = clockRestoreRef.current;
    if (utcMs === null) return;
    clockRestoreRef.current = null;
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
  }, [tree.address]);
  const schematicLayout = useMemo(() => buildSchematicLayout(tree), [tree]);
  const visibleSchematic = recordedDataOnly ? undefined : schematicLayout;
  // Why each body is (not) positioned: its own orbit vs an ancestor's (never alters positions).
  const resolutions = useMemo(() => {
    const anchor = systemAnchorId(tree);
    return new Map([...tree.nodes.keys()].map(id => [id, orbitResolution(tree, id, anchor)]));
  }, [tree]);
  // M3 P9: validated journal Galactic position (never inferred from names).
  const galacticContext = useMemo(() => galacticContextFor(system), [system]);
  const skyView = useSkyView();
  const baseSkyDisclosure = describeSky(skyView.mode, galacticContext);
  // M5 Package B (ORR-078): the Nebulae panel and its optional diagnostic
  // outlines are available in every build (formerly DEV-only diagnostics).
  const [nebulaPanel, setNebulaPanel] = useState(false);
  // Overlays panel (session-only open state) and what the scene drew.
  const [overlaysPanel, setOverlaysPanel] = useState(false);
  const [overlayReport, setOverlayReport] = useState<OverlayReport | null>(null);
  const [nebulaMarkers, setNebulaMarkers] = useState(false);
  // The catalogue/worker still loads lazily, only where it can matter: a
  // Galactic sky at a journal-positioned system (interiors/volumes), or
  // while the Nebulae panel or its outlines are in use. When nothing wants it
  // the shared client is released: the worker and its loaded catalogue/index
  // are disposed and reloaded on the next need (only the small result LRU in
  // useNebulaEnvironment survives).
  // View Settings overhaul: with the Nebulae render feature off no nebula layer is built or
  // baked, and the worker runs only for the panel or its outlines.
  const nebulaeOn = useRenderFeatures().nebulae;
  const nebulaWanted = (skyView.mode === 'galactic' && galacticContext.status === 'known' && nebulaeOn)
    || nebulaPanel || nebulaMarkers;
  const nebulaState = useNebulaEnvironment(system, galacticContext, skyView.quality, nebulaWanted);
  // Never use another system's result for this system's sky.
  const currentEnvironment = nebulaState.status === 'ready' && nebulaState.address === system.address ? nebulaState.environment : null;
  // Host identity does not depend on sky quality: while THIS system's
  // environment re-evaluates (e.g. after a quality change) keep its interior
  // instead of flashing it off and on. Never carried to another system.
  const lastInteriorRef = useRef<{ address: string; recipe: ReturnType<typeof planetaryInteriorRecipe> | null } | null>(null);
  const interiorRecipe = useMemo(() => {
    if (skyView.mode !== 'galactic' || !nebulaeOn) return null;
    if (!currentEnvironment) {
      const last = lastInteriorRef.current;
      return nebulaState.status === 'loading' && last?.address === system.address ? last.recipe : null;
    }
    const host = interiorHost(currentEnvironment);
    const recipe = host ? planetaryInteriorRecipe(host) : null;
    lastInteriorRef.current = { address: system.address, recipe };
    return recipe;
  }, [currentEnvironment, skyView.mode, nebulaState.status, system.address, nebulaeOn]);
  // C3: catalogued nebula volumes (exteriors, boundaries, extended interiors).
  // Same retention rule as interiors: while THIS system re-evaluates, keep its plan.
  const lastVolumePlanRef = useRef<{ address: string; previews: string; plan: VolumePlan } | null>(null);
  const volumePlan = useMemo<VolumePlan>(() => {
    if (skyView.mode !== 'galactic' || !nebulaeOn) return EMPTY_VOLUME_PLAN;
    if (!currentEnvironment) {
      const last = lastVolumePlanRef.current;
      return nebulaState.status === 'loading' && last?.address === system.address && last.previews === skyView.nebulaPreviews ? last.plan : EMPTY_VOLUME_PLAN;
    }
    const plan = planNebulaVolumes(currentEnvironment, { quality: skyView.quality, previews: skyView.nebulaPreviews });
    lastVolumePlanRef.current = { address: system.address, previews: skyView.nebulaPreviews, plan };
    return plan;
  }, [currentEnvironment, skyView.mode, skyView.quality, skyView.nebulaPreviews, nebulaState.status, system.address, nebulaeOn]);
  const skyLayers = useMemo<readonly SkyBakeLayer[]>(() => {
    const layers: SkyBakeLayer[] = [];
    // Farther content first: volumes, then the host interior around the observer.
    const volumes = createNebulaVolumeLayer(volumePlan, skyView.quality, skyView.nebulaVisibility);
    if (volumes) layers.push(volumes);
    if (interiorRecipe) layers.push(createPlanetaryInteriorLayer(interiorRecipe, skyView.quality, skyView.nebulaVisibility));
    if (nebulaMarkers && currentEnvironment) {
      const layer = createNebulaDiagnosticLayer(currentEnvironment);
      if (layer) layers.push(layer);
    }
    return layers.length ? layers : NO_SKY_LAYERS;
  }, [volumePlan, interiorRecipe, skyView.quality, skyView.nebulaVisibility, nebulaMarkers, currentEnvironment]);
  const skyDisclosure = useMemo(() => {
    const parts = [baseSkyDisclosure];
    if (!nebulaeOn && skyView.mode === 'galactic') parts.push({ legend: 'Nebulae off', note: 'Catalogued nebulae are switched off in View Settings (not generated).' });
    if (interiorRecipe) parts.push(describeInterior(interiorRecipe, skyView.nebulaVisibility));
    const volumes = describeVolumes(volumePlan, skyView.nebulaVisibility);
    if (volumes) parts.push(volumes);
    if (parts.length === 1) return baseSkyDisclosure;
    return { legend: parts.map(p => p.legend).join(' · '), note: parts.map(p => p.note).join(' ') };
  }, [baseSkyDisclosure, interiorRecipe, volumePlan, skyView.nebulaVisibility, skyView.mode, nebulaeOn]);
  // M5: disclosure of the display-only orbital-plane orientation (never
  // physics). Since M5 Package B it lives in View Settings, not a status bar.
  const orientation = useMemo(() => systemOrientation(tree.address), [tree.address]);
  const selected = selectedId === null ? null : tree.nodes.get(selectedId) ?? null;
  // Body Inspector sections remember their state per body category.
  const disclosure = useInspectorSections();
  const scope = selected ? inspectorScope(selected) : 'other';
  // Menu order per body category (drag a title bar, or Alt+Shift+Arrow).
  const reorder = useInspectorReorder(scope);
  // One designation for the inspector, hierarchy, labels and history.
  const selectedDesignation = selected ? bodyDesignation(tree, selected) : null;
  const appearance = selected ? classifyAppearance(selected) : null;
  const report = useMemo(() => selected ? buildBodyReport(selected, tree) : null, [selected, tree]);
  // Time-dependent derived values join their own sections (journal tree only,
  // like the zone panels), computed only for open sections, once per simulated hour or P/64.
  const timedBody = selected && journalTree.nodes.has(selected.id) && (selected.kind === 'Star' || selected.kind === 'Planet') ? selected : null;
  const environmentOpen = timedBody?.kind === 'Planet' && disclosure(scope, sectionId.report('ENVIRONMENT & SURFACE'), true).open;
  const skyOpen = timedBody !== null && disclosure(scope, sectionId.report(SKY_SECTION), false).open;
  const timedStep = Math.max(3_600_000, (timedBody?.orbit.elements?.periodSec ?? 0) * 1000 / 64);
  const timedUtc = Math.floor(simTime / timedStep) * timedStep;
  const timedPositions = useMemo(() => timedBody && (environmentOpen || skyOpen) ? positionsAt(journalTree, timedUtc, 'linear', 1) : null,
    [timedBody, environmentOpen, skyOpen, journalTree, timedUtc]);
  // The orbit average (up to 240 illumination solves) is computed after the selection has rendered.
  const [orbitMean, setOrbitMean] = useState<{ tree: BodyTree; id: number; value: FluxEstimate } | null>(null);
  useEffect(() => {
    if (!timedBody || timedBody.kind !== 'Planet' || !environmentOpen) return;
    if (orbitMean && orbitMean.tree === journalTree && orbitMean.id === timedBody.id) return;
    const handle = window.setTimeout(() => setOrbitMean({ tree: journalTree, id: timedBody.id,
      value: orbitMeanStarlight(journalTree, timedBody.id, timedBody.orbit.elements?.epochMs ?? 0) }), 0);
    return () => window.clearTimeout(handle);
  }, [timedBody, environmentOpen, journalTree, orbitMean]);
  const mean = timedBody && orbitMean && orbitMean.tree === journalTree && orbitMean.id === timedBody.id ? orbitMean.value : null;
  const timedReport = useMemo(() => {
    if (!report || !timedBody) return report;
    const timed = timedDerived(journalTree, timedBody.id, timedUtc, { positions: timedPositions, mean, environment: environmentOpen, sky: skyOpen });
    const sky = skyOpen ? timed : { ...timed, sky: [] };
    const merged = withTimedDerived(report.sections, sky);
    // A closed sky section still appears, so it can be opened (its rows are computed on opening).
    if (!skyOpen && !merged.some(section => section.title === SKY_SECTION)) merged.push({ title: SKY_SECTION, facts: [] });
    return { ...report, sections: merged };
  }, [report, timedBody, journalTree, timedUtc, timedPositions, mean, environmentOpen, skyOpen]);
  // M3 P5 Stage B: static, pure screening of resolved stellar pairs.
  const interactionScreen = useMemo(() => screenSystemInteractions(journalTree), [journalTree]);
  const stellarInteractions = useStellarInteractions();
  const selectedInteractions = selected ? interactionsForBody(interactionScreen, selected.id) : [];
  const fitSpeed = selected?.orbit.elements
    ? fitPeriodToThirtySeconds(selected.orbit.elements.periodSec) : null;
  const monitoredSeparation = useMemo(
    () => monitoredPair ? physicalPairSeparationAt(
      journalTree, monitoredPair.bodyAId, monitoredPair.bodyBId, simTime) : null,
    [journalTree, monitoredPair, simTime]
  );
  const recurrenceSummary = useMemo(
    () => recurrence ? summarizePairRecurrences(recurrence) : null,
    [recurrence]
  );
  const nextRecurrence = useMemo(
    () => recurrence ? nextConfirmedRecurringOverlap(
      recurrence, nextContactCursor(recurrence, simTime, activeContact)
    ) : null,
    [recurrence, simTime, activeContact]
  );
  const eventForControls = (event: PredictedOverlap) =>
    activeEncounterForPair(event, activeContact);

  // A newly imported Scan or a system change invalidates old predictions.
  useEffect(() => {
    forecastRevisionRef.current += 1;
    setForecast(null);
    setForecastPending(false);
    setForecastError(null);
    setMonitoredPair(null);
    setLocalMinimum(null);
    setActiveContact(null);
    recurrenceRevisionRef.current += 1;
    setRecurrence(null);
    setRecurrencePending(false);
    setRecurrenceError(null);
  }, [journalTree]);
  useEffect(() => () => {
    forecastRevisionRef.current += 1;
    recurrenceRevisionRef.current += 1;
  }, []);

  async function scanEncounters() {
    const revision = ++forecastRevisionRef.current;
    setForecast(null);
    setForecastError(null);
    setMonitoredPair(null);
    setLocalMinimum(null);
    setActiveContact(null);
    recurrenceRevisionRef.current += 1;
    setRecurrence(null);
    setRecurrenceError(null);
    setRecurrencePending(false);
    setForecastPending(true);
    try {
      const result = await forecastPotentialOverlaps(
        journalTree, simTime, forecastDays,
        () => revision !== forecastRevisionRef.current
      );
      if (revision === forecastRevisionRef.current) setForecast(result);
    } catch (cause) {
      if (revision === forecastRevisionRef.current) setForecastError(String(cause));
    } finally {
      if (revision === forecastRevisionRef.current) setForecastPending(false);
    }
  }

  async function scanRecurrence(event: PredictedOverlap) {
    if (!forecast) return;
    const revision = ++recurrenceRevisionRef.current;
    setRecurrence(null);
    setRecurrenceError(null);
    setRecurrencePending(true);
    try {
      const result = await forecastPairRecurrences(
        journalTree, event.bodyAId, event.bodyBId,
        forecast.startUtcMs, recurrenceDays,
        () => revision !== recurrenceRevisionRef.current
      );
      if (revision === recurrenceRevisionRef.current) setRecurrence(result);
    } catch (cause) {
      if (revision === recurrenceRevisionRef.current) setRecurrenceError(String(cause));
    } finally {
      if (revision === recurrenceRevisionRef.current) setRecurrencePending(false);
    }
  }

  function jumpToEncounter(
    event: PredictedOverlap, action: 'pause' | 'minimum' | 'replay'
  ) {
    let utcMs = event.firstContactUtcMs;
    let requestedWarp = 0;
    let minimum: LocalClosestApproach | null = null;
    if (action === 'minimum') {
      minimum = localClosestApproachAfter(
        journalTree, event.bodyAId, event.bodyBId, event.firstContactUtcMs);
      if (!minimum) {
        setNotice('Precise physical positions or a supported local search window are unavailable for this pair.');
        return;
      }
      utcMs = minimum.utcMs;
    } else if (action === 'replay') {
      // An accelerated scan cannot depict every intermediate position.
      // Replay a brief window at a moderate, explicitly chosen warp.
      utcMs -= 15 * 60_000;
      requestedWarp = 1000;
    }
    if (!isSupportedSimulationTime(utcMs)) {
      setNotice('This encounter action would exceed the supported Elite calendar range (0000–99999).');
      return;
    }
    setMonitoredPair({ bodyAId: event.bodyAId, bodyBId: event.bodyBId });
    setLocalMinimum(minimum);
    setWarp(requestedWarp);
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
    selectBody(event.bodyAId);
  }

  /** Record a deliberate body choice in the current system (Back/Forward). */
  const recordBody = useCallback((id: number, camera: HistoryCamera) => {
    const current = snapshotRef.current;
    // A barycentre is recorded under its designation, not "Unknown body".
    const known = latest.current.tree.address === current.address ? latest.current.tree.nodes.get(id) : undefined;
    const bodyName = known?.kind === 'Barycentre' ? bodyDesignation(latest.current.tree, known).short
      : current.bodies.find(body => body.id === id)?.name ?? null;
    setHistory(h => pushEntry(h, { address: current.address, systemName: current.name, bodyId: id,
      bodyName, camera, source: 'user' }));
  }, [setHistory]);
  // Latest render values for the stable selection callbacks below.
  const latest = useRef({ resolutions: new Map<number, ReturnType<typeof orbitResolution>>(), visibleSchematic, isSystemMap, systemName: system.name, tree });
  latest.current = { resolutions, visibleSchematic, isSystemMap, systemName: system.name, tree };
  /** Select, then fly to / follow when the position is known (existing camera navigation). */
  const applySelection = useCallback((id: number, intent: CameraIntent) => {
    // A deliberate choice is newer intent than an older live Scan.
    lastManualSelectionRef.current = Date.now(); manualSelectionRevisionRef.current++;
    setSelectedId(id);
    setCameraRequest(previous => nextCameraRequest(previous, intent));
    if (intent !== 'focus') return;
    // The camera can fly to either a recorded or an explicitly illustrated position.
    const { resolutions, visibleSchematic, isSystemMap, systemName, tree: currentTree } = latest.current;
    const resolution = resolutions.get(id) ?? null;
    // A barycentre focus frames its member bodies; the scene reports on that.
    if (currentTree.nodes.get(id)?.kind === 'Barycentre') return;
    if (!isSystemMap && !visibleSchematic?.entries.has(id) && isUnresolved(resolution)) setNotice(orbitResolutionText(resolution, name => shortName(name, systemName)));
  }, []);
  /** Say when a barycentre's bodies could not all be framed. */
  const reportGroupFrame = useCallback((_id: number, { framed, total }: { framed: number; total: number }) => {
    if (framed === 0) setNotice(total === 0
      ? 'No scanned bodies are known to orbit this barycentre, so the camera did not move.'
      : 'None of the bodies orbiting this barycentre has a known position, so the camera did not move.');
    else if (framed < total) setNotice('Framed ' + framed + ' of ' + total + ' bodies orbiting this barycentre; '
      + (total - framed === 1 ? 'one has' : (total - framed) + ' have') + ' no known position.');
  }, []);
  /** Select AND fly to / follow the body (existing camera navigation). */
  const selectBody = useCallback((id: number) => {
    applySelection(id, 'focus');
    recordBody(id, 'focus');
  }, [applySelection, recordBody]);
  const showDiscoverySample = useCallback(({ utcMs, observerId }: EclipseSample) => {
    if (snapshotRef.current !== system || navigation.busy || !Number.isSafeInteger(utcMs) || !isSupportedSimulationTime(utcMs)
      || !system.bodies.some(body => body.id === observerId)) return;
    pickedRef.current = true;
    setWarp(0);
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
    setRecordsOpen(false);
    if (isUnresolved(latest.current.resolutions.get(observerId) ?? null)) {
      applySelection(observerId, 'inspect');
      recordBody(observerId, 'inspect');
      setNotice('Paused at the modeled sample. The observer has no resolved position in this view.');
    } else {
      selectBody(observerId);
      setNotice('Paused at the modeled eclipse sample.');
    }
  }, [applySelection, navigation, recordBody, selectBody, system]);
  /** Select for the inspector only: the camera stays exactly where it is. */
  const inspectBody = useCallback((id: number) => {
    applySelection(id, 'inspect');
    recordBody(id, 'inspect');
  }, [applySelection, recordBody]);

  const resetForNewSystem = useCallback(() => {
    // A new system is a new playback session; ordinary speed changes are not.
    setWarp(1);
    setResetTimeToken(token => token + 1);
    setSimTime(Date.now());
  }, []);

  /**
   * Load and show a system. `followJournal` marks automatic following (it does
   * not suspend following); `preserveClock` is used by Back/Forward, which
   * never change the simulation clock. Reports whether the load succeeded,
   * was superseded by a newer navigation, or failed.
   */
  const switchSystem = useCallback(async (address: string, followJournal = false, preserveClock = false): Promise<SwitchResult> => {
    if (connectionBusy.current) return { status: 'stale' };
    const ticket = navigation.request(address, () => {
      const displayed = snapshotRef.current;
      return displayed.address === address ? displayed : demoByAddress(address) ?? getSystem(address);
    });
    try {
      const loaded = await ticket.result;
      if (!navigation.isCurrent(ticket.revision)) return { status: 'stale' };
      pickedRef.current = !followJournal;
      const changed = loaded.address !== snapshotRef.current.address;
      let defaultBodyId: number | null = null;
      if (changed) {
        snapshotRef.current = loaded;
        setSystem(loaded);
        // A community-only system has no journal bodies; start on a Spansh one.
        const pool = loaded.bodies.length > 0 ? loaded.bodies : loaded.communityBodies ?? [];
        const candidate = pool.find(body => body.kind === 'Planet')
          ?? pool.find(body => body.kind === 'Star') ?? pool[0];
        defaultBodyId = candidate?.id ?? null;
        setSelectedId(defaultBodyId);
        setCollapsedBranches({ address: loaded.address, ids: expansionMemory.get(loaded.address) });
        if (!preserveClock) resetForNewSystem();
        else clockRestoreRef.current = simTimeRef.current;
      }
      setError(null);
      return { status: 'ok', snapshot: loaded, revision: ticket.revision, defaultBodyId, changed };
    } catch (cause) {
      const message = 'Could not load system: ' + String(cause);
      if (navigation.isCurrent(ticket.revision)) reportError(message);
      return navigation.isCurrent(ticket.revision) ? { status: 'failed', message } : { status: 'stale' };
    } finally {
      navigation.settle(ticket.revision);
    }
  }, [navigation, reportError, resetForNewSystem, expansionMemory]);

  /** A deliberate system choice (search/picker): load, then record it. */
  const openSystem = useCallback(async (address: string) => {
    const result = await switchSystem(address);
    if (result.status !== 'ok') return;
    const snapshot = result.snapshot;
    const bodyId = result.changed ? result.defaultBodyId : selectedRef.current;
    setHistory(h => pushEntry(h, { address: snapshot.address, systemName: snapshot.name, bodyId,
      bodyName: snapshot.bodies.find(body => body.id === bodyId)?.name ?? null, camera: 'inspect', source: 'user' }));
  }, [switchSystem, setHistory]);
  // DEV-only real-system QA control (absent from production
  // builds). `scripts/issue-105/real-system-check.mjs` injects exported cached
  // systems (services/devRealSystems.ts) and drives the real app through these.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const target = window as unknown as Record<string, unknown>;
    target.__orbitographerDev = {
      open: (address: string) => openSystem(address),
      focus: (id: number) => selectBody(id),
      inspect: (id: number) => inspectBody(id),
      pause: () => setWarp(0),
      warp: (value: number) => setWarp(value),
      seek: (utcMs: number) => { setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 })); setSimTime(utcMs); },
      address: () => snapshotRef.current.address,
    };
    return () => { delete target.__orbitographerDev; };
  }, [openSystem, selectBody, inspectBody]);

  // A manual refresh, the journal watch and its fallback timer, and the Current System button
  // must share the same import rather than racing the SQLite cursor updates.
  // Inspector selection remains independent of live-scan discovery fitting.
  // Neither automatic operation adds a navigation-history step.
  const selectScannedBody = useCallback((id: number) => {
    setSelectedId(id);
    setCameraRequest(previous => nextCameraRequest(previous, 'scan'));
  }, []);

  // Only a refresh the player asked for (Refresh, Retry, a new
  // connection) shows progress. The automatic check changes nothing in the masthead,
  // so the top bar no longer flashes or shifts every few seconds.
  const showRefreshProgress = useCallback((task: Promise<boolean>) => {
    const connectionRevision = connectionRevisionRef.current;
    setLoading(true);
    void task.finally(() => { if (connectionRevision === connectionRevisionRef.current) setLoading(false); });
  }, []);

  const refresh = useCallback((options: { quiet?: boolean } = {}): Promise<boolean> => {
    if (!desktop || connectionBusy.current) return Promise.resolve(false);
    if (refreshInFlightRef.current) {
      // A Refresh click during an automatic check joins it and shows its progress.
      if (!options.quiet) showRefreshProgress(refreshInFlightRef.current);
      return refreshInFlightRef.current;
    }
    // Only a session that already caught up (one completed
    // current import) treats a reported Scan as new player activity.
    const primed = sessionPrimedRef.current;
    // A deliberate body choice made while this refresh runs wins (R178 M2).
    const manualRevision = manualSelectionRevisionRef.current;
    const cameraRevision = manualCameraRevisionRef.current;
    const connectionRevision = connectionRevisionRef.current;
    const navigationRevision = navigation.revision;
    const currentConnection = () => connectionRevision === connectionRevisionRef.current;
    const currentSelection = () => navigation.isCurrent(navigationRevision) && !navigation.busy && !locatingRef.current;
    const task = (async (): Promise<boolean> => {
      try {
        // Committed catalogue changes are published even when this
        // refresh became stale (see importAndPublish); only the follow-up below
        // is skipped then.
        const imported = await importAndPublish(refreshCatalog, currentConnection, catalogPublisher.publish);
        if (!imported.current) return false;
        const report = imported.report;
        // A deferred journal file is read later and may hold history (R178 H2).
        if (report && !report.deferredJournalFiles) sessionPrimedRef.current = true;
        // Auto-inspect is independent of the discovery overview.
        const scanned = (snapshot: SystemSnapshot) => !autoInspectRef.current ? null : liveScanSelection({ scan: report?.latestPlanetScan, primed,
          following: !pickedRef.current, currentAddress: snapshot.address, bodyIds: snapshot.bodies.map(body => body.id),
          lastManualSelectionMs: lastManualSelectionRef.current });
        const fitDiscovery = (snapshot: SystemSnapshot) => {
          // The System Map frames discoveries too; the scene's fitSystem command routes to it.
          if (manualSelectionRevisionRef.current !== manualRevision || manualCameraRevisionRef.current !== cameraRevision) return;
          const discovery = liveDiscoveryFit({ scan: report?.latestDiscoveryScan, primed,
            following: !pickedRef.current, currentAddress: snapshot.address, bodyIds: snapshot.bodies.map(body => body.id),
            lastManualSelectionMs: Math.max(lastManualSelectionRef.current ?? 0, lastManualCameraRef.current ?? 0) });
          if (discovery !== null) setFitSystemToken(token => token + 1);
        };
        if (!report?.deferredJournalFiles) { dismissedErrorRef.current = null; setError(null); }
        if (report) {
          setTotalSystemCount(report.systemCount);
          const skipped = report.skippedJournalRecords ?? 0;
          const restarted = report.restartedJournalFiles ?? 0;
          const deferred = report.deferredJournalFiles ?? 0;
          if (report.processedEvents > 0 || restarted > 0) {
            setNotice(report.processedEvents.toLocaleString() + ' new journal events · ' +
              report.systemCount.toLocaleString() + ' systems indexed' +
              (restarted ? ' · changed journal files re-read' : '') +
              (skipped ? ' · ' + skipped + ' invalid or unresolved records skipped' : ''));
          } else if (skipped) {
            setNotice(skipped + ' invalid or unresolved journal records skipped.');
          }
          if (deferred) reportError(deferred + ' journal file(s) could not be read and will be retried.');
        }
        if (!currentSelection()) return true;
        const current = await getCurrentSystemAddress();
        if (!currentConnection() || !currentSelection()) return false;
        const target = snapshotRef.current.address;
        if (shouldFollowJournalSystem(pickedRef.current, current, target)) {
          const followed = await switchSystem(current!, true);
          if (followed.status !== 'ok') return false;
          // Automatic following moves ONE journal entry; it never floods history.
          const snapshot = followed.snapshot;
          const bodyId = followed.changed ? followed.defaultBodyId : selectedRef.current;
          setHistory(h => followJournal(h, { address: snapshot.address, systemName: snapshot.name, bodyId,
            bodyName: snapshot.bodies.find(body => body.id === bodyId)?.name ?? null, camera: 'inspect' }));
          // A jump and a scan in the same import: the new system's scanned body.
          const scanId = scanned(snapshot);
          if (scanId !== null && navigation.isCurrent(followed.revision) && manualSelectionRevisionRef.current === manualRevision) selectScannedBody(scanId);
          if (!followed.changed && navigation.isCurrent(followed.revision)) fitDiscovery(snapshot);
          return true;
        }
        // The current system may be outside the loaded picker pages.
        if (!demoByAddress(target)) {
          const next = await getSystem(target);
          if (currentConnection() && currentSelection()) {
            if (JSON.stringify(snapshotRef.current) !== JSON.stringify(next)) {
              snapshotRef.current = next;
              setSystem(next);
              const previous = selectedRef.current;
              if (!snapshotHasBody(next, previous)) {
                // The selected body vanished on refresh: update the current
                // history entry rather than adding a navigation step.
                const replacement = (next.bodies.find(body => body.kind === 'Planet') ?? next.bodies[0])?.id ?? null;
                setSelectedId(replacement);
                setHistory(h => h.entries[h.index]?.address === next.address
                  ? replaceCurrent(h, { ...h.entries[h.index], bodyId: replacement,
                    bodyName: next.bodies.find(body => body.id === replacement)?.name ?? null })
                  : h);
              }
            }
            // Still following this live system and no newer
            // manual navigation: select the newly scanned planet/moon.
            const scanId = scanned(snapshotRef.current);
            if (scanId !== null && manualSelectionRevisionRef.current === manualRevision) selectScannedBody(scanId);
            if (current === target) fitDiscovery(snapshotRef.current);
          }
        }
        return true;
      } catch (cause) {
        if (currentConnection() && navigation.isCurrent(navigationRevision)) reportError(String(cause));
        return false;
      }
    })();
    refreshInFlightRef.current = task;
    if (!options.quiet) showRefreshProgress(task);
    void task.then(() => {
      if (refreshInFlightRef.current === task) refreshInFlightRef.current = null;
    });
    return task;
  }, [desktop, navigation, reportError, switchSystem, setHistory, selectScannedBody, catalogPublisher, showRefreshProgress]);

  const goToCurrentSystem = useCallback(async () => {
    if (!desktop || locatingRef.current || connectionBusy.current) return;
    locatingRef.current = true;
    setLocatingCurrent(true);
    navigation.invalidate();
    const revision = navigation.revision;
    try {
      if (!(await refresh()) || !navigation.isCurrent(revision)) return;
      const current = await getCurrentSystemAddress();
      if (!navigation.isCurrent(revision)) return;
      if (!current) {
        setNotice('No journal location is known. Check the journal folder in Settings.');
        return;
      }
      const loaded = await switchSystem(current, true);
      if (loaded.status === 'ok' && navigation.isCurrent(loaded.revision)) {
        // A deliberate choice: a fresh journal entry that later follows move.
        const snapshot = loaded.snapshot;
        const bodyId = loaded.changed ? loaded.defaultBodyId : selectedRef.current;
        setHistory(h => pushEntry(h, { address: snapshot.address, systemName: snapshot.name, bodyId,
          bodyName: snapshot.bodies.find(body => body.id === bodyId)?.name ?? null, camera: 'inspect', source: 'journal' }));
        setNotice('Following the latest system recorded in your game journal.');
      }
    } catch (cause) {
      if (navigation.isCurrent(revision)) reportError('Could not locate the current system: ' + String(cause));
    } finally {
      locatingRef.current = false;
      setLocatingCurrent(false);
    }
  }, [desktop, navigation, refresh, reportError, switchSystem, setHistory]);

  useEffect(() => {
    if (!desktop) return;
    void refresh();
    // The native journal watch reports new lines within a fraction of a second; each report
    // runs the usual quiet incremental import. A report during an import queues one more import after it,
    // so lines written while the first one read are never left waiting for the fallback.
    let active = true;
    let queued = false;
    const onJournalChange = () => {
      if (!active) return;
      const inFlight = refreshInFlightRef.current;
      if (!inFlight) { void refresh({ quiet: true }); return; }
      if (queued) return;
      queued = true;
      void inFlight.finally(() => { queued = false; if (active) void refresh({ quiet: true }); });
    };
    let unlisten: (() => void) | null = null;
    void subscribeJournalChanges(onJournalChange).then(stop => { if (active) unlisten = stop; else stop(); }, () => { /* fallback refresh only */ });
    const interval = window.setInterval(() => void refresh({ quiet: true }), JOURNAL_FALLBACK_REFRESH_MS);
    return () => { active = false; unlisten?.(); window.clearInterval(interval); };
  }, [desktop, refresh]);

  // Record-list clicks intentionally differ from sidebar single-click:
  // inspect AND fly; cross-system entries load their own exact address first.
  const navigateToRecord = async (address: string, id: number | null) => {
    const loaded = await switchSystem(address);
    if (loaded.status !== 'ok' || !navigation.isCurrent(loaded.revision)) return;
    const destination = loaded.snapshot;
    const record = (bodyId: number | null, camera: HistoryCamera) => setHistory(h => pushEntry(h, {
      address: destination.address, systemName: destination.name, bodyId,
      bodyName: destination.bodies.find(item => item.id === bodyId)?.name ?? null, camera, source: 'user' }));
    if (id === null) {
      // System-level records have no host body. Show the whole-system
      // overview instead of pretending to know a body's orbital position.
      setRecordsOpen(false);
      setFitSystemToken(token => token + 1);
      record(loaded.changed ? loaded.defaultBodyId : selectedRef.current, 'overview');
      return;
    }
    const body = destination.bodies.find(item => item.id === id);
    setRecordsOpen(false);
    if (!body) {
      record(loaded.changed ? loaded.defaultBodyId : selectedRef.current, 'inspect');
      setNotice('The moon host was not itself scanned in the available journals. Its system is open, but its position cannot be located.');
      return;
    }
    const destinationTree = recordedDataOnly ? buildHierarchy(destination) : buildDrawnHierarchy(destination);
    const resolution = orbitResolution(destinationTree, id, systemAnchorId(destinationTree));
    lastManualSelectionRef.current = Date.now(); manualSelectionRevisionRef.current++;
    setSelectedId(id);
    if (!isSystemMap && isUnresolved(resolution) && (recordedDataOnly || !buildSchematicLayout(destinationTree)?.entries.has(id))) {
      setCameraRequest(previous => nextCameraRequest(previous, 'inspect'));
      setNotice(orbitResolutionText(resolution, name => shortName(name, destination.name)) ??
        'This body has no resolved position in the available journal.');
      record(id, 'inspect');
    } else {
      setCameraRequest(previous => nextCameraRequest(previous, 'focus'));
      record(id, 'focus');
    }
  };

  /**
   * Back / Forward. Restores the entry's system (without changing the
   * simulation clock) and its selected body with the recorded camera intent.
   * Going back suspends automatic journal following, like any deliberate
   * system choice; Go to Current System resumes it. A system that can no
   * longer be opened is removed from history with a notice; a body missing
   * from a refreshed system falls back to the system's default selection.
   */
  const goHistory = useCallback(async (delta: -1 | 1) => {
    const step = stepHistory(historyRef.current, delta);
    if (!step) return;
    lastManualSelectionRef.current = Date.now(); manualSelectionRevisionRef.current++;
    setHistory(() => step.history);
    const entry: HistoryEntry = step.entry;
    const targetIndex = step.history.index;
    const fromIndex = targetIndex - delta;
    pickedRef.current = true;
    let snapshot = snapshotRef.current;
    if (entry.address !== snapshot.address) {
      const loaded = await switchSystem(entry.address, false, true);
      if (loaded.status === 'failed') {
        setHistory(h => h.entries[targetIndex] === entry ? removeEntry(h, targetIndex, fromIndex) : h);
        setNotice('That system is no longer available in your catalog; it was removed from history.');
        return;
      }
      if (loaded.status !== 'ok' || !navigation.isCurrent(loaded.revision)) return;
      pickedRef.current = true;
      snapshot = loaded.snapshot;
    }
    if (entry.camera === 'overview') setFitSystemToken(token => token + 1);
    if (entry.bodyId === null) return;
    if (!snapshotHasBody(snapshot, entry.bodyId)) {
      setNotice((entry.bodyName ?? 'That body') + ' is no longer in this system\u2019s journal data; showing the system instead.');
      return;
    }
    // Restore selection; the camera intent is replayed (focus flies to it),
    // but exact camera poses are not stored.
    if (entry.camera === 'overview') { setSelectedId(entry.bodyId); return; }
    const destinationTree = snapshot === snapshotRef.current && snapshot.address === tree.address ? tree
      : recordedDataOnly ? buildHierarchy(snapshot) : buildDrawnHierarchy(snapshot);
    const resolution = orbitResolution(destinationTree, entry.bodyId, systemAnchorId(destinationTree));
    // A barycentre focus frames its member bodies, whatever its own orbit (R178 M4).
    const canFly = isSystemMap || destinationTree.nodes.get(entry.bodyId)?.kind === 'Barycentre' || !isUnresolved(resolution)
      || (!recordedDataOnly && !!buildSchematicLayout(destinationTree)?.entries.has(entry.bodyId));
    setSelectedId(entry.bodyId);
    setCameraRequest(previous => nextCameraRequest(previous, entry.camera === 'focus' && canFly ? 'focus' : 'inspect'));
  }, [setHistory, switchSystem, navigation, tree, isSystemMap, recordedDataOnly]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isEditableTarget(event.target)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); void goHistory(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); void goHistory(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goHistory]);

  const selectedSchematic = selected ? schematicLayout?.entries.get(selected.id) : undefined;
  const counts = useMemo(() => systemBodyCounts(journalTree), [journalTree]);
  const unscannedReferences = useMemo(() => [...journalTree.nodes.values()].filter(node => node.inferred && node.kind !== 'Barycentre').length, [journalTree]);
  const collapsedIds = collapsedBranches.address === system.address ? collapsedBranches.ids : expansionMemory.get(system.address);
  const changeCollapsed = useCallback((ids: ReadonlySet<number>) => {
    const address = snapshotRef.current.address;
    expansionMemory.set(address, ids);
    setCollapsedBranches({ address, ids });
  }, [expansionMemory]);
  const toggleRecords = useCallback(() => setRecordsOpen(open => !open), []);
  // A badge opens Galactic Records at its own leaderboard
  // entry. Selection, camera and simulation time are untouched.
  const [recordFocus, setRecordFocus] = useState<{ metric: string; systemAddress: string; bodyId: number; nonce: number } | null>(null);
  const openRecord = useCallback((badge: BodyRecordBadge) => {
    setRecordFocus(previous => ({ metric: badge.metric, systemAddress: snapshotRef.current.address, bodyId: badge.bodyId,
      nonce: (previous?.nonce ?? 0) + 1 }));
    setRecordsOpen(true);
  }, []);
  // Workspace panel actions (persisted; focus moves to the matching control).
  const { layout } = workspace;
  // Settings takes the inspector slot at the inspector's width (at least 380 px) without touching the saved layout.
  const textScale = INTERFACE_TEXT_SCALE[useInterfaceTextSize()];
  const effective = settingsOpen ? effectiveLayout(layoutWithSettings(layout, textScale), workspace.windowWidth) : workspace.effective;
  const focusAfterPanelChange = useRef<PanelSide | null>(null);
  const setPanel = (side: PanelSide, open: boolean) => {
    focusAfterPanelChange.current = side;
    workspace.update(current => setPanelOpen(current, side, open));
  };
  useEffect(() => {
    const side = focusAfterPanelChange.current;
    if (!side) return;
    focusAfterPanelChange.current = null;
    const open = layout[side].open;
    (side === 'left' ? open ? explorerCollapse : explorerRestore : open ? inspectorCollapse : inspectorRestore).current?.focus();
  }, [layout]);
  const liveWidth = (side: PanelSide, width: number) =>
    workspaceRef.current?.style.setProperty(side === 'left' ? '--explorer-width' : '--inspector-width', width + 'px');
  const historyBack = history.entries[history.index - 1];
  const historyForward = history.entries[history.index + 1];
  const simDate = formatEliteUtc(simTime);

  function chooseEliteTime() {
    const utcMs = parseEliteTimeInput(dateDraft);
    if (utcMs === null) {
      setDateError('Enter a valid Elite UTC date in years 0000–99999. Use YYYY-MM-DDTHH:mm:ss; leap dates without a matching simulation UTC date are unavailable.');
      return;
    }
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
    setDateOpen(false);
  }

  function connectionBusyChanged(busy: boolean) {
    connectionBusy.current = busy;
    catalogPublisher.setBusy(busy);
    // A new data connection starts with its own catch-up import.
    if (busy) sessionPrimedRef.current = false;
    if (busy) {
      navigation.invalidate();
      connectionRevisionRef.current++;
      refreshInFlightRef.current = null;
      setLoading(false);
    }
  }

  function connectionSaved(next: DataConnection) {
    setConnection(next);
    setSettingsOpen(false);
    // Even a fully indexed replacement catalog can have zero new events on
    // its first import. Invalidate catalog-scoped results on connection save.
    catalogPublisher.publish();
    void refresh();
  }

  const closeSettings = () => {
    if (connectionBusy.current) return;
    setSettingsOpen(false);
    settingsButton.current?.focus();
  };
  /** Apply the App-owned part of a Settings reset (the display stores are applied by the panel). */
  function resetPreferences(values: Partial<ViewPreferences>) {
    if (values.distanceMode !== undefined) setDistanceMode(values.distanceMode);
    if (values.bodySizeMode !== undefined) setBodySizeMode(values.bodySizeMode);
    if (values.adaptiveBodyScaling !== undefined) setAdaptiveBodyScaling(values.adaptiveBodyScaling);
    if (values.adaptiveStrength !== undefined) setAdaptiveStrength(values.adaptiveStrength);
    if (values.showOrbitLines !== undefined) setShowOrbitLines(values.showOrbitLines);
    if (values.showBodyLabels !== undefined) setShowBodyLabels(values.showBodyLabels);
    if (values.showMapBodyLabels !== undefined) setShowMapBodyLabels(values.showMapBodyLabels);
    if (values.recordedDataOnly !== undefined) setRecordedDataOnly(values.recordedDataOnly);
    if (values.cameraRotation !== undefined) setCameraRotation(values.cameraRotation);
    if (values.autoInspectScans !== undefined) setAutoInspectScans(values.autoInspectScans);
    if (values.recordBadgeMode !== undefined) setRecordBadgeMode(values.recordBadgeMode);
    if (values.textureQuality !== undefined) setTextureQuality(values.textureQuality);
  }

  const leftMax = maxPanelWidthFor(layout, 'left', workspace.windowWidth);
  // The preview never pushes the inspector's data out of reach.
  const previewMax = Math.max(PREVIEW_LIMITS.min, Math.min(PREVIEW_LIMITS.max, workspace.windowHeight - 380));
  const previewShown = Math.min(layout.previewHeight, previewMax);
  const rightMax = maxPanelWidthFor(layout, 'right', workspace.windowWidth);
  const selectedBadges = selected ? sortBadges(badgesByBody.get(selected.id) ?? []) : [];
  const sections = timedReport ? [...timedReport.sections].sort((a, b) => sectionRank(a.title) - sectionRank(b.title)) : [];

  return <div className="shell">
    <Masthead desktop={desktop}
      history={{
        canBack: canGoBack(history), canForward: canGoForward(history),
        backLabel: historyBack ? describeEntry(historyBack) : null,
        forwardLabel: historyForward ? describeEntry(historyForward) : null,
        onBack: () => void goHistory(-1), onForward: () => void goHistory(1)
      }}
      current={{ locating: locatingCurrent, onGo: () => void goToCurrentSystem() }}
      picker={{ activeAddress, activeName: system.name, catalogRevision, discoveryThresholds,
        onDiscoveryThresholds: saveDiscoveryThresholds, onSelect: address => void openSystem(address) }}
      spansh={communityEnabled ? { viewing: system, onOpen: address => void openSystem(address) } : undefined}
      toast={{ error, notice, loading, onRetry: () => void refresh(), onDismiss: dismissStatus }}
      status={{ totalSystemCount, loading, onRefresh: () => void refresh() }}
      settings={{ open: settingsOpen, buttonRef: settingsButton, onToggle: () => { if (settingsOpen) closeSettings(); else setSettingsOpen(true); } }}
      layout={{
        leftOpen: layout.left.open, rightOpen: layout.right.open, focusMode: isFocusMode(layout),
        onToggleLeft: () => setPanel('left', !layout.left.open),
        // Layout commands act on the real panels: they first give the slot back to the inspector.
        onToggleRight: () => { if (settingsOpen) closeSettings(); else setPanel('right', !layout.right.open); },
        onFocusMode: () => { if (settingsOpen) closeSettings(); workspace.update(toggleFocusMode); },
        onReset: () => { if (settingsOpen) closeSettings(); workspace.update(() => resetWorkspaceLayout()); }
      }}/>

    <div className={'workspace' + (effective.leftOpen ? '' : ' explorer-collapsed') + (effective.rightOpen ? '' : ' inspector-collapsed')}
      ref={workspaceRef}
      style={{ '--explorer-width': effective.left + 'px', '--inspector-width': effective.right + 'px', '--preview-height': previewShown + 'px' } as CSSProperties}>
      <aside className={'nav-sidebar panel explorer' + (effective.leftOpen ? '' : ' is-collapsed')} aria-label="System explorer">
        {!effective.leftOpen && <div className="panel-rail">
          <button ref={explorerRestore} type="button" className="tool-button rail-button" onClick={() => setPanel('left', true)}
            aria-label="Show system explorer" data-tooltip="Show system explorer"><PanelLeftIcon /></button>
        </div>}
        <div className="panel-content" inert={!effective.leftOpen}>
          <div className="panel-header">
            <h2 className="panel-title">System explorer</h2>
            <button ref={explorerCollapse} type="button" className="tool-button" onClick={() => setPanel('left', false)}
              aria-label="Hide system explorer" data-tooltip="Hide system explorer (the orrery takes the space)"><CollapseLeftIcon /></button>
          </div>
          <SystemOverview system={system} counts={counts} synthetic={!!demoByAddress(activeAddress)}
            unscannedReferences={unscannedReferences} recordsOpen={recordsOpen} onToggleRecords={toggleRecords}
            communityFetch={communityFetch}/>
          {schematicLayout && <details className="schematic-note" data-schematic-view={recordedDataOnly ? 'recorded' : 'illustrated'}>
            <summary><span className="status-glyph" aria-hidden="true">◇</span>
              <strong>{recordedDataOnly ? 'Recorded Data Only' : 'Schematic orbits'}</strong>
              <span className="schematic-note-hint">{recordedDataOnly ? 'incomplete positions hidden' : 'approximate geometry shown'}</span></summary>
            <span>{recordedDataOnly
              ? 'Incomplete positions are hidden. Starlight, eclipses and forecasts use recorded geometry only. All journal details remain available.'
              : 'Dashed paths and diamond markers show approximate geometry. Eclipses and forecasts use recorded geometry. Exploration view lights these worlds with a labelled estimate; Physical view does not.'}</span>
          </details>}
          <BodyHierarchy tree={tree} filter={filter} onFilter={setFilter} selectedId={selectedId}
            badgesByBody={badgesByBody} resolutions={resolutions} schematic={visibleSchematic}
            collapsed={collapsedIds} onCollapsedChange={changeCollapsed}
            onInspect={inspectBody} onFocus={selectBody} onOpenRecord={openRecord}/>
        </div>
        {effective.leftOpen && <PanelResizer side="left" label="Resize system explorer" width={effective.left}
          min={PANEL_LIMITS.left.min} max={leftMax}
          onLive={width => liveWidth('left', width)}
          onCommit={width => workspace.update(current => resizePanel(current, 'left', width))}
          onKey={(key, shift) => {
            const next = keyboardResize(layout, 'left', key, shift, workspace.windowWidth);
            if (next) workspace.update(() => next);
            return next !== null;
          }}
          onReset={() => workspace.update(current => resizePanel(current, 'left', PANEL_LIMITS.left.default))}/>}
      </aside>
      {/* Keep the panel mounted while closed so category/filter/last selection
          survive cross-system fly-to and the next open (session-only state). */}
      <div id="highlights-records-panel">
        <HighlightsRecordsPanel open={recordsOpen} desktop={desktop} system={system} discovery={discovery} focus={recordFocus}
          catalogRevision={catalogRevision} onClose={closeRecords} onSample={showDiscoverySample}
          onNavigate={(address,id) => { void navigateToRecord(address,id).catch(cause =>
            reportError('Could not navigate to record: ' + String(cause))); }}/>
      </div>

      <main className="visualizer">
        {/* No system-name heading here: the active system is already shown in
            the masthead, so the canvas top carries only scene controls. */}
        <div className="canvas-topbar">
          <div className="workspace-view" role="group" aria-label="System view">
            <button type="button" aria-pressed={!isSystemMap} onClick={() => setWorkspaceView('orrery')}>3D Orrery</button>
            <button type="button" aria-pressed={isSystemMap} onClick={() => setWorkspaceView('system-map')}>System Map</button>
          </div>
          <div className="scene-actions">
            {/* M5 Package E (ORR-086): camera only. Not the FIT ORBIT 30s time control. */}
            <button type="button" className="scene-mode fit-system-button" data-fit-system=""
              aria-label={isSystemMap ? 'Fit system: frame the schematic diagram' : 'Fit system: frame every known body and orbit of this system'}
              data-tooltip={isSystemMap ? 'Fit the full hierarchy on the map' : 'Fit system: smoothly frame every known body, orbit, ring and belt of the displayed system (camera only; time, speed and selection unchanged)'}
              onClick={() => setFitSystemToken(token => token + 1)}>
              <FitSystemIcon />
              <span>Fit system</span>
            </button>
            {!isSystemMap && <button type="button" className="scene-mode reset-orientation-button"
              data-tooltip="Restore the upright overview angle while keeping the current target and zoom"
              onClick={() => setResetOrientationToken(token => token + 1)}>
              <OrientationIcon />
              <span>Reset orientation</span>
            </button>}
            {/* Overlays (orrery only), left of Nebulae. */}
            {!isSystemMap && <OverlaysPanel open={overlaysPanel} onOpenChange={setOverlaysPanel} tree={journalTree} selectedId={selectedId}
              report={overlayReport} distanceMode={distanceMode} bodySizeMode={bodySizeMode} adaptiveBodyScaling={adaptiveBodyScaling}/>}
            {/* M5 Package B: Nebulae panel; View Settings became the Settings panel in the right-hand slot. */}
            <NebulaPanel open={nebulaPanel} onOpenChange={setNebulaPanel} state={nebulaState}
              systemName={system.name} galacticSky={skyView.mode === 'galactic'}
              markers={nebulaMarkers} onMarkers={setNebulaMarkers}/>

          </div>
        </div>
        <OrreryScene tree={tree} workspaceView={workspaceView} schematicLayout={visibleSchematic} estimatedLighting={!recordedDataOnly} selectedId={selectedId} warp={warp}
          distanceMode={distanceMode} bodySizeMode={bodySizeMode} adaptiveBodyScaling={adaptiveBodyScaling} adaptiveStrength={adaptiveStrength}
          showOrbitLines={showOrbitLines} showBodyLabels={showActiveBodyLabels}
          surfaceMode={surfaceMode} precisionPair={monitoredPair}
          focusToken={cameraRequest.revision} cameraIntent={cameraRequest.intent}
          resetTimeToken={resetTimeToken} fitSystemToken={fitSystemToken} seekRequest={seekRequest}
          cameraRotation={cameraRotation} resetOrientationToken={resetOrientationToken}
          onSelect={selectBody} onCameraInteraction={noteCameraInteraction} onGroupFrame={reportGroupFrame} onTime={setSimTime} onTimeLimit={() => {
            setWarp(0);
            setNotice('Simulation paused at the supported Elite calendar limit (year 99999). Seek to an earlier date or select Now.');
          }} onEnvironmentFit={setEnvironmentFits} onOverlayReport={setOverlayReport} analysisTree={journalTree}
          galacticContext={galacticContext} skyLayers={skyLayers} skyLayersFor={system.address}/>
        {/* M5 Package B (ORR-071/078): no persistent viewport status/legend
            strip. Scale, sky, plane-orientation and interaction disclosures
            and the camera guidance live in View Settings; per-body caveats
            live in the inspector. */}
        {isSystemMap && <p className="system-map-disclosure" id="system-map-disclosure">Schematic spacing and sizes · Amber marks incomplete data</p>}
        <TransportBar simDate={simDate} warp={warp} fitSpeed={fitSpeed} onWarp={setWarp}
          onDate={() => {
            setDateDraft(eliteTimeInput(simTime));
            setDateError(null);
            setDateOpen(true);
          }}
          onNow={() => setResetTimeToken(token => token + 1)}/>
      </main>

      <aside className={'inspector panel' + (effective.rightOpen ? '' : ' is-collapsed') + (settingsOpen ? ' settings-open' : '')} aria-label={settingsOpen ? 'Settings' : 'Body inspector'}>
        {!effective.rightOpen && <div className="panel-rail">
          <button ref={inspectorRestore} type="button" className="tool-button rail-button" onClick={() => setPanel('right', true)}
            aria-label="Show body inspector" data-tooltip="Show body inspector"><PanelRightIcon /></button>
        </div>}
        {effective.rightOpen && !settingsOpen && <PanelResizer side="right" label="Resize body inspector" width={effective.right}
          min={PANEL_LIMITS.right.min} max={rightMax}
          onLive={width => liveWidth('right', width)}
          onCommit={width => workspace.update(current => resizePanel(current, 'right', width))}
          onKey={(key, shift) => {
            const next = keyboardResize(layout, 'right', key, shift, workspace.windowWidth);
            if (next) workspace.update(() => next);
            return next !== null;
          }}
          onReset={() => workspace.update(current => resizePanel(current, 'right', PANEL_LIMITS.right.default))}/>}
        {settingsOpen && <div className="panel-content settings-host">
          <SettingsPanel distanceMode={distanceMode} systemMap={isSystemMap} onDistanceMode={setDistanceMode}
            onCommunityDataChanged={reloadForCommunityData}
            bodySizeMode={bodySizeMode} onBodySizeMode={setBodySizeMode}
            adaptiveBodyScaling={adaptiveBodyScaling} onAdaptiveBodyScaling={setAdaptiveBodyScaling}
            adaptiveStrength={adaptiveStrength} onAdaptiveStrength={setAdaptiveStrength}
            showOrbitLines={showOrbitLines} onShowOrbitLines={setShowOrbitLines}
            showBodyLabels={showActiveBodyLabels} onShowBodyLabels={isSystemMap ? setShowMapBodyLabels : setShowBodyLabels}
            cameraRotation={cameraRotation} onCameraRotation={setCameraRotation}
            recordedDataOnly={recordedDataOnly} onRecordedDataOnly={setRecordedDataOnly}
            autoInspectScans={autoInspectScans} onAutoInspectScans={setAutoInspectScans}
            recordBadgeMode={recordBadgeMode} onRecordBadgeMode={setRecordBadgeMode}
            textureQuality={textureQuality} onTextureQuality={setTextureQuality}
            highQualityAvailable={m3PreviewAvailable}
            skyLegend={skyDisclosure.legend} skyNote={skyDisclosure.note}
            orientation={orientation}
            interactionsShown={!isSystemMap && stellarInteractions && surfaceMode !== 'minimal' && interactionScreen.illustrated.length > 0}
            connection={connection} onConnectionSaved={connectionSaved}
            onConnectionBusyChange={connectionBusyChanged}
            onResetPreferences={resetPreferences} onClose={closeSettings} />
        </div>}
        <div className="panel-content inspector-content" inert={!effective.rightOpen || settingsOpen}>
          <div className="panel-header inspector-title-row">
            <h2 className="panel-title">Body inspector</h2>
            <button ref={inspectorCollapse} type="button" className="tool-button" onClick={() => setPanel('right', false)}
              aria-label="Hide body inspector" data-tooltip="Hide body inspector (the orrery takes the space)"><CollapseRightIcon /></button>
          </div>
          {selected && appearance ? <>
            <div className="body-hero">
              <BodyPreview3D body={selected} lightingTree={tree} estimatedLighting={!recordedDataOnly} systemAddress={tree.address}
                surfaceMode={surfaceMode} simTime={simTime} warp={warp} suspended={!effective.rightOpen || settingsOpen}
                orreryEnvironmentFit={environmentFits[selected.id]}
                onFocusBody={() => selectBody(selected.id)}
                focusLabel={selected.kind === 'Barycentre' ? 'Frame the bodies orbiting ' + selectedDesignation!.short : undefined} />
              <div className="body-hero-summary">
                <div className="body-hero-ident" title={selectedDesignation!.full}>
                  <h2>{selectedDesignation!.short}</h2>
                  <span className="body-hero-sub">{report?.classification ?? appearance.label}</span>
                </div>
                <div className="quality-bar">
                  {(() => {
                    const resolution = resolutions.get(selected.id) ?? null;
                    const label = (name: string) => shortName(name, system.name);
                    if (selectedSchematic && !recordedDataOnly) return <span className="quality-state illustrative" data-orbit-resolution="schematic"><span className="status-glyph" aria-hidden="true">◇</span>Schematic position</span>;
                    if (resolution?.kind === 'inherited') return <span className="quality-state inherited"
                      title={orbitResolutionText(resolution, label) ?? undefined} data-orbit-resolution="inherited">
                      <span className="quality-dot unknown"></span>Orbit recorded · position unknown via {label(resolution.ancestorName)}</span>;
                    if (resolution?.kind === 'unanchored') return <span className="quality-state caution" data-orbit-resolution="unanchored">
                      <span className="quality-dot unknown"></span>Not tied to system reference</span>;
                    return <span className={'quality-state ' + (selected.parentId === null || selected.orbit.quality === 'full' ? 'ok' : 'caution')}>
                      <span className={'quality-dot ' + selected.orbit.quality}></span>
                      {selected.parentId === null ? 'Reference anchor' :
                       selected.orbit.quality === 'full' ? 'Orbital data present' :
                       selected.orbit.quality === 'geometryOnly' ? 'Orbit geometry only' :
                       'Position unknown'}</span>;
                  })()}
                </div>
                {selectedSchematic && <div className="data-note schematic-provenance" data-schematic-provenance>
                  <span className="status-glyph" aria-hidden="true">◇</span><span>{schematicProvenance(selectedSchematic)}</span>
                </div>}
              </div>
            </div>
            {/* UI-02: horizontal splitter; height persisted with the layout. */}
            <PanelResizer side="preview" label="Resize body preview" width={previewShown}
              min={PREVIEW_LIMITS.min} max={previewMax}
              onLive={height => workspaceRef.current?.style.setProperty('--preview-height', height + 'px')}
              onCommit={height => workspace.update(current => resizePreview(current, height))}
              onKey={(key, shift) => {
                const next = keyboardPreviewResize(layout, key, shift, previewShown);
                if (next) workspace.update(() => resizePreview(next, Math.min(next.previewHeight, previewMax)));
                return next !== null;
              }}
              onReset={() => workspace.update(current => resizePreview(current, PREVIEW_LIMITS.default))}/>
            <div className="inspector-scroll">
              <p className="sr-only" role="status" aria-live="polite" data-inspector-reorder-status>{reorder.announcement}</p>
              {/* Menus fill each column top to bottom, then the next column (CSS
                  multi-column over one flex stack, so `order` still applies); notes stay below, full width. */}
              <div className="inspector-grid">
                <div className="inspector-columns">
                <div className="inspector-stack" ref={reorder.gridRef}>
                {selectedBadges.length>0 && <details className="inspector-group body-record-details span-half" {...disclosure(scope, sectionId.records, false)}>
                  <summary>My Galactic Records
                    <span className="inspector-count">{selectedBadges.length} top-ten {selectedBadges.length === 1 ? 'ranking' : 'rankings'}</span>
                  </summary>
                  <p className="records-caption">Personal records based only on locally scanned journal data.
                    Rankings combine planets and moons by default; stellar records are separate.
                    Values marked Derived are calculated from recorded measurements.</p>
                  <div className="inspector-record-list">
                    {selectedBadges.map(badge=>
                      <button type="button" className="inspector-record-item" key={badge.metric}
                        data-tooltip={'Open this record in Galactic Records (' + rankDescription(badge.rank, badge.tied).toLowerCase() + ')'}
                        onClick={() => openRecord(badge)}>
                        <span className={'record-rank rank-' + badgeTier(badge.rank)} aria-label={rankDescription(badge.rank, badge.tied)}>{rankLabel(badge.rank, badge.tied)}</span>
                        <span className="inspector-record-name">
                          {describeRecordMetric(badge.metric)?.title??badge.metric}
                          {describeRecordMetric(badge.metric)?.derived ? <span className="provenance-tag derived">Derived</span> : null}
                        </span>
                        <span className="inspector-record-value">
                          {formatRecordValue(badge.metric,badge.value)}
                        </span>
                      </button>)}
                  </div>
                </details>}
                <GasObservationControl key={tree.address + ':' + selected.id} body={selected} tree={tree}
                  editable={desktop && !demoByAddress(system.address)}
                  disclosure={disclosure(scope, sectionId.gggEvidence, false)}
                  onChanged={() => {
                    // Reload the exact committed snapshot so discovery
                    // matches, highlights, Contents and the giant's map follow the
                    // edit. Only the latest reload for the still-displayed system wins.
                    const address = system.address, ticket = ++observationReload.current;
                    setCatalogRevision(revision => revision + 1);
                    return getSystem(address).then(next => {
                      if (ticket !== observationReload.current || snapshotRef.current.address !== address) return;
                      snapshotRef.current = next;
                      setSystem(next);
                    });
                  }}/>
                {/* Inspector menus are all single grid cells: the grid adds columns as the pane widens
                    (owner, 2026-12-17). `inspector-flow` wrappers vanish from layout (display: contents). */}
                <div className="inspector-flow"><BodyCommunityDetails body={selected} /></div>
                <div className="inspector-flow"><BodyModelDetails body={selected} tree={tree} surfaceMode={surfaceMode} simTime={simTime}
                  orreryEnvironmentFit={environmentFits[selected.id]} estimatedLighting={!recordedDataOnly}
                  disclosure={disclosure(scope, sectionId.modelNotes, false)}/></div>
                <details className="inspector-group encounter-panel" {...disclosure('system', sectionId.encounters, false)}>
                  <summary>Encounter forecast<span className="inspector-count">System-wide</span></summary>
                  <div className="encounter-content">
                    <p>Predict geometric overlaps along the recorded orbits.
                      In Elite Dangerous, bodies pass through one another and keep orbiting;
                      this models repeat encounters, not damage or gravitational effects.</p>
                    <label htmlFor="forecast-horizon">LOOK AHEAD FROM CURRENT SIMULATION TIME</label>
                    <div className="encounter-actions">
                      <select id="forecast-horizon" value={forecastDays}
                        onChange={e => {
                          forecastRevisionRef.current += 1;
                          setForecastDays(Number(e.target.value));
                          setForecast(null);
                          setForecastPending(false);
                          setMonitoredPair(null);
                          setLocalMinimum(null);
                          setActiveContact(null);
                          recurrenceRevisionRef.current += 1;
                          setRecurrence(null);
                          setRecurrenceError(null);
                          setRecurrencePending(false);
                        }}>
                        {[1, 7, 30, 365, 1825, 3650].map(days => <option key={days} value={days}>
                          {days === 3650 ? '10 years' : days === 1825 ? '5 years' :
                            days === 365 ? '1 year' : days + (days === 1 ? ' day' : ' days')}
                        </option>)}
                      </select>
                      <button type="button" disabled={forecastPending}
                        onClick={() => void scanEncounters()}>
                        {forecastPending ? 'SCANNING...' : 'SCAN SYSTEM'}
                      </button>
                    </div>
                    {forecastError && <p className="forecast-warning" role="alert">{forecastError}</p>}
                    {forecast && <>
                      <p className="forecast-evidence">
                        Scanned {forecast.examinedBodies} of {forecast.physicalBodies} known stars/worlds
                        ({forecast.eligibleBodies} have both physical radii and resolvable positions).
                        Evaluated {forecast.completePairs} of {forecast.candidatePairs} possible pairs
                        using {forecast.samples.toLocaleString()} separation checks.
                        Start: {formatEliteUtc(forecast.startUtcMs)}.
                      </p>
                      {forecast.events.length > 0 && <div className="recurrence-window">
                        <label htmlFor="recurrence-horizon">MODELED COLLISION FREQUENCY</label>
                        <select id="recurrence-horizon" value={recurrenceDays}
                          onChange={e => {
                            recurrenceRevisionRef.current += 1;
                            setRecurrenceDays(Number(e.target.value));
                            setRecurrence(null);
                            setRecurrenceError(null);
                            setRecurrencePending(false);
                          }}>
                          <option value={365}>1 year</option>
                          <option value={1825}>5 years</option>
                          <option value={3650}>10 years</option>
                          <option value={9125}>25 years</option>
                          <option value={18250}>50 years</option>
                        </select>
                      </div>}
                      {(forecast.cappedBodies || forecast.cappedSamples) &&
                        <p className="forecast-warning">Partial coverage:
                          {forecast.cappedBodies ? ' body-count limit (120).' : ''}
                          {forecast.cappedSamples
                            ? ' Search budget reached or sub-second ambiguity; ' + forecast.incompletePairs +
                              ' pairs not fully resolved.' : ''}
                          No-result scans with partial coverage are inconclusive.</p>}
                      {forecast.events.length === 0
                        ? <p>{forecast.incompletePairs > 0
                          ? 'No contacts established; some pair searches remain unresolved.'
                          : 'No modeled surface overlaps found in the evaluated horizon.'}
                          {' '}These calculations do not guarantee what Elite Dangerous will render.</p>
                        : <div className="forecast-event-list">
                          {forecast.events.slice(0, 12).map(event =>
                            <div className="forecast-event" key={event.bodyAId + ':' + event.bodyBId}>
                              <strong>{event.bodyA} / {event.bodyB}</strong>
                              <span>{eventForControls(event).firstContactUtcMs !==
                                event.firstContactUtcMs ? 'Selected recurring modeled contact'
                                : event.ongoingAtStart ? 'Overlapping at scan start' :
                                event.partialCoverage
                                  ? 'Candidate contact · earlier timing unresolved'
                                  : 'Estimated first surface contact'}</span>
                              <span>{formatEliteUtc(eventForControls(event).firstContactUtcMs)}</span>
                              <div className="forecast-event-actions">
                                <button type="button" onClick={() =>
                                  jumpToEncounter(eventForControls(event), 'pause')}>PAUSE AT CONTACT</button>
                                <button type="button" onClick={() =>
                                  jumpToEncounter(eventForControls(event), 'minimum')}>LOCAL MINIMUM</button>
                                <button type="button" onClick={() =>
                                  jumpToEncounter(eventForControls(event), 'replay')}>REPLAY 1000×</button>
                                <button type="button" disabled={recurrencePending}
                                  onClick={() => void scanRecurrence(event)}>
                                  {recurrencePending ? 'SEARCHING (12s max)...' : 'CHECK FREQUENCY'}
                                </button>
                              </div>
                              {recurrenceError && <p className="forecast-warning"
                                role="alert">{recurrenceError}</p>}
                              {recurrence?.bodyAId === event.bodyAId &&
                                recurrence?.bodyBId === event.bodyBId && recurrenceSummary &&
                                <div className="recurrence-report" aria-label="Modeled collision frequency">
                                  <strong>
                                    {recurrenceSummary.coverageComplete &&
                                     recurrenceSummary.modeledOverlapCount === 0
                                      ? 'No modeled overlaps predicted'
                                      : recurrenceSummary.coverageComplete
                                        ? recurrenceSummary.modeledOverlapCount + ' modeled overlaps'
                                        : recurrenceSummary.modeledOverlapCount === 0
                                          ? 'No overlaps detected (incomplete search)'
                                          : 'At least ' + recurrenceSummary.modeledOverlapCount +
                                            ' overlap candidates'}
                                    {' '}within {recurrenceDays === 18250 ? '50 years' :
                                      recurrenceDays === 9125 ? '25 years' :
                                      recurrenceDays === 3650 ? '10 years' :
                                      recurrenceDays === 1825 ? '5 years' : '1 year'}
                                  </strong>
                                  <span>Synodic alignment cycle:{' '}
                                    {recurrence.synodicDays === null ? 'Unavailable' :
                                      recurrence.synodicDays.toLocaleString('en-US',
                                        { maximumFractionDigits: 2 }) + ' days'}
                                  </span>
                                  {recurrenceSummary.coverageComplete ? <>
                                    {recurrenceSummary.modeledYearsPerOverlap !== null &&
                                      <span className="recurrence-cadence">
                                        Collision every{' '}
                                        {recurrenceSummary.modeledYearsPerOverlap.toLocaleString('en-US',
                                          { minimumFractionDigits: 1, maximumFractionDigits: 1 })} years
                                        <small>Modeled average over this search window; not a fixed cycle</small>
                                      </span>}
                                  </> : <span className="forecast-warning">
                                    Coverage incomplete ({recurrence.terminationReason === 'time'
                                      ? '12-second runtime limit'
                                      : recurrence.terminationReason === 'work' ? 'calculation budget'
                                      : recurrence.terminationReason === 'episode' ? 'overlap count limit'
                                      : 'sub-second/grazing ambiguity'}).
                                    {' '}No reliable occurrence rate yet; no all-clear can be inferred.
                                  </span>}
                                  <div className="recurrence-next-action">
                                    <button type="button" className="next-collision-button"
                                      disabled={nextRecurrence === null}
                                      aria-label={'Advance and pause at the next modeled collision between ' +
                                        event.bodyA + ' and ' + event.bodyB}
                                      title={nextRecurrence === null
                                        ? recurrence.complete
                                          ? 'No later confirmed contact in the scanned horizon'
                                          : 'Full scan coverage required to identify the next contact'
                                        : 'Pause and follow ' + event.bodyA +
                                          ' at ' + formatEliteUtc(nextRecurrence.firstContactUtcMs)}
                                      onClick={() => {
                                        if (!nextRecurrence) return;
                                        const chosen = {
                                          bodyAId: event.bodyAId, bodyBId: event.bodyBId,
                                          firstContactUtcMs: nextRecurrence.firstContactUtcMs
                                        };
                                        setActiveContact(chosen);
                                        jumpToEncounter(activeEncounterForPair(event, chosen), 'pause');
                                      }}>
                                      NEXT COLLISION
                                    </button>
                                    <span className="recurrence-next-note">
                                      {nextRecurrence
                                        ? 'Jump to ' + formatEliteUtc(nextRecurrence.firstContactUtcMs) +
                                          ' and pause; click again for a later event'
                                        : recurrence.complete
                                          ? 'No later modeled contact within this search window'
                                          : 'Next event unavailable until search coverage is complete'}
                                    </span>
                                  </div>
                                  <span className="recurrence-disclaimer">
                                    Synodic alignments are not collisions. The modeled recurrence
                                    assumes unchanged recorded orbits and does not guarantee
                                    exact in-game timing or sub-millisecond grazing contacts.
                                  </span>
                                  <span className="recurrence-work">
                                    {recurrence.evaluations.toLocaleString()} separation evaluations
                                  </span>
                                </div>}
                              {monitoredPair?.bodyAId === event.bodyAId &&
                                monitoredPair?.bodyBId === event.bodyBId && (
                                  <div className="forecast-pair-diagnostic" aria-label="Physical encounter measurements">
                                    {monitoredSeparation ? <>
                                      <span>3D centre distance: <strong>{physicalKilometres(monitoredSeparation.centreMetres)}</strong></span>
                                      <span>Combined measured radii: {physicalKilometres(monitoredSeparation.combinedRadiiMetres)}</span>
                                      <strong className={monitoredSeparation.overlapping
                                        ? 'pair-overlap' : 'pair-clearance'}>
                                        {monitoredSeparation.overlapping
                                          ? 'Modeled surface overlap: ' : 'Physical surface gap: '}
                                        {physicalKilometres(Math.abs(monitoredSeparation.clearanceMetres))}
                                      </strong>
                                      <span>Measured at {formatEliteUtc(monitoredSeparation.utcMs)}</span>
                                    </> : <span>Physical position/radius unavailable for this pair.</span>}
                                    {localMinimum && <span>Local minimum (next {' '}
                                      {localMinimum.searchWindowHours.toFixed(1)}h):
                                      {' '}{formatEliteUtc(localMinimum.utcMs)}
                                    </span>}
                                    {(distanceMode !== 'linear' || bodySizeMode !== 'real' || adaptiveBodyScaling) &&
                                      <span className="forecast-warning">Current 3D view is not physically scaled.
                                        Use true orbital distance and body size with adaptive body scaling off to assess visible contact.</span>}
                                  </div>
                              )}
                            </div>)}
                          {forecast.events.length > 12 &&
                            <p>Showing first 12 of {forecast.events.length} predicted pairs.</p>}
                        </div>}
                      <p className="forecast-warning">Model-only estimate: unobserved orbital data,
                        historical scan epochs, numerical limits and missing gravitational interactions
                        can change predicted dates. Confirm against game observations.</p>
                    </>}
                    {!forecast && !forecastPending &&
                      <p>Select a look-ahead interval, then scan this system on demand.</p>}
                  </div>
                </details>
                {selectedInteractions.map(assessment => <div className="inspector-flow" key={assessment.key}><InteractionPanel tree={tree}
                  assessment={assessment} utcMs={simTime} enabled={stellarInteractions}
                  physicalScale={distanceMode === 'linear' && bodySizeMode === 'real' && !adaptiveBodyScaling}
                  disclosure={disclosure(scope, sectionId.interactions, false)} /></div>)}
                {/* Journal tree only, like interaction screening (never Spansh-only bodies). */}
                {journalTree.nodes.has(selected.id) && selected.kind !== 'Unknown' && <div className="inspector-flow"><GravityZonesPanel tree={journalTree} bodyId={selected.id} utcMs={simTime}
                  disclosure={disclosure(scope, sectionId.gravity, false)} /></div>}
                {journalTree.nodes.has(selected.id) && <div className="inspector-flow"><HabitableZonePanel tree={journalTree} bodyId={selected.id} utcMs={simTime}
                  disclosure={disclosure(scope, sectionId.habitableZone, false)} /></div>}
                {selectedDiscoveryGroups.map(({ group, items }) =>
                  <details key={group} className="inspector-group" {...disclosure(scope, sectionId.discovery(group), true)}>
                    <summary>{group}<span className="inspector-count">{items.length}</span></summary>
                    <ul className="inspector-discoveries">
                      {items.map(item => <li key={item.key}><strong>{item.title}</strong><small>{item.detail}</small>
                        <DiscoveryEvidenceView item={item} onSample={showDiscoverySample} showPair/>
                      </li>)}
                    </ul>
                  </details>)}
                {sections.map(section => <details
                  key={section.title} className="inspector-group"
                  data-section={section.title}
                  {...disclosure(scope, sectionId.report(section.title),
                    section.title === 'PHYSICAL CHARACTERISTICS' || section.title === 'ENVIRONMENT & SURFACE' || section.title === 'ORBITAL MECHANICS')}>
                  <summary>{sectionTitle(section.title)}<span className="inspector-count">{section.facts.length || ''}</span></summary>
                  <div className="inspector-group-content">{section.facts.map((row, rowIndex) =>
                    <Detail key={row.label + rowIndex} name={row.label}
                      value={row.value} note={row.note}/>)}
                    {section.derived && section.derived.length > 0 && <DerivedFormulas rows={section.derived} />}
                  </div>
                </details>)}
                <details className="inspector-group raw-journal" {...disclosure(scope, sectionId.rawJournal, false)}>
                  <summary>Raw cached journal fields</summary>
                  <p>Exact stored source fields and imported observations. May contain partial scans.</p>
                  <pre>{JSON.stringify(selected.scan, null, 2)}</pre>
                </details>
                </div>
                </div>
                {discovery.error && <p className="records-error span-full" role="status">{discovery.error}</p>}
                {isAsteroidBeltCluster(selected) && <div className="data-note span-full" data-belt-note>
                  <span className="status-glyph" aria-hidden="true">ⓘ</span>
                  <span>Belt particles are illustrative within the recorded radii; cluster locations are not individually known.</span>
                </div>}
                <div className="data-note span-full">
                  <span className="status-glyph" aria-hidden="true">ⓘ</span>
                  <span>Early prototype. Rendered texture is an original artistic approximation.
                    Orbital angle/epoch conventions remain provisional: orientation and phase are not yet validated against observed in-game positions.</span>
                </div>
                {reorder.indicator && <div className="inspector-drop-indicator" data-drop-indicator aria-hidden="true"
                  style={{ left: reorder.indicator.left, top: reorder.indicator.top, width: reorder.indicator.width, height: reorder.indicator.height }}/>}
              </div>
            </div>
          </> : <div className="inspector-placeholder">Select a celestial body to inspect its properties.</div>}
          <div className="inspector-footer">Orbitographer <span>·</span> v{APP_VERSION}</div>
        </div>
      </aside>
    </div>

    {dateOpen && <div className="modal-backdrop"
      onMouseDown={e => { if (e.target === e.currentTarget) setDateOpen(false); }}>
      <div className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="eliteDateTitle">
        <div className="settings-header">
          <h2 id="eliteDateTitle">Set Elite Dangerous time</h2>
          <button className="icon-button" type="button" aria-label="Close date editor"
            onClick={() => setDateOpen(false)}>×</button>
        </div>
        <p>Enter the game calendar date and <strong>UTC</strong> time (year 3312 corresponds to 2026).
          The same simulation clock drives orbits and the body preview. Your playback speed is preserved.</p>
        <form onSubmit={event => { event.preventDefault(); chooseEliteTime(); }}>
          <label htmlFor="elite-date-time">Elite date and UTC time</label>
          <input id="elite-date-time" type="text" required autoComplete="off" spellCheck={false}
            placeholder="10000-01-01T00:00:00" aria-describedby="elite-date-format"
            value={dateDraft} onChange={e => { setDateDraft(e.target.value); setDateError(null); }}/>
          <p id="elite-date-format" className="settings-hint">YYYY-MM-DDTHH:mm:ss (or a space before the time).
            Enter Elite years 0000–99999; the clock pauses at the upper limit.</p>
          {dateError && <p className="date-validation" role="alert">{dateError}</p>}
          <p className="settings-hint">This is a calendar-year offset, not a changed orbital epoch.
            Historical and future positions remain provisional until the game's orbital conventions are validated.</p>
          <div className="settings-footer">
            <button type="button" className="cancel-button" onClick={() => setDateOpen(false)}>Cancel</button>
            <button type="submit" className="fit-button">Set simulation time</button>
          </div>
        </form>
      </div>
    </div>}

  </div>;
}
