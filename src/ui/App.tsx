import { ViewSettings } from './ViewSettings.tsx';
import { HighlightsRecordsPanel } from './HighlightsRecordsPanel.tsx';
import { BackgroundActivity } from './BackgroundActivity.tsx';
import { DataConnectionDialog } from './DataConnection.tsx';
import type { DataConnection } from '../domain/types.ts';
import { describeRecordMetric, formatRecordValue } from '../domain/galacticRecords.ts';
import type { BodyRecordBadge } from '../domain/galacticRecords.ts';
import { InteractionPanel } from './InteractionPanel.tsx';
import { APP_VERSION } from '../appVersion.ts';
import { BODY_LIST_FILTERS, listedBodies, systemBodyCounts } from '../domain/bodyList.ts';
import type { BodyListFilter } from '../domain/bodyList.ts';
import { INITIAL_CAMERA_REQUEST, isFocusShortcut, nextCameraRequest } from '../domain/bodySelection.ts';
import { useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { useRenderFeatures } from '../rendering/renderFeatureView.ts';
import { interactionsForBody, screenSystemInteractions } from '../domain/binaryInteraction.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import { demoByAddress } from '../domain/demoGallery.ts';
import { buildHierarchy, systemAnchorId } from '../domain/hierarchy.ts';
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
import { forecastPairRecurrences, forecastPotentialOverlaps, nextConfirmedRecurringOverlap, summarizePairRecurrences } from '../domain/encounters.ts';
import { activeEncounterForPair, nextContactCursor } from '../domain/encounterNavigation.ts';
import type { ActivePairContact } from '../domain/encounterNavigation.ts';
import type { EncounterForecast, PairRecurrenceForecast, PredictedOverlap } from '../domain/encounters.ts';
import { localClosestApproachAfter, physicalPairSeparationAt } from '../domain/encounterDiagnostics.ts';
import type { LocalClosestApproach } from '../domain/encounterDiagnostics.ts';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { fitPeriodToThirtySeconds, formatWarp, WARP_STEPS } from '../domain/clock.ts';
import { eliteTimeInput, formatEliteUtc, parseEliteTimeInput } from '../domain/eliteTime.ts';
import { bodyClassLabel, buildBodyReport } from '../domain/bodyKnowledge.ts';
import { isAsteroidBeltCluster } from '../domain/orbitingBands.ts';
import { shouldFollowJournalSystem } from '../domain/systemFollow.ts';
import { SystemNavigation } from '../domain/systemNavigation.ts';
import type { BodyNode, SystemSnapshot } from '../domain/types.ts';
import type { WorkspaceView } from '../domain/systemMap.ts';
import { OrreryScene } from '../rendering/OrreryScene.tsx';
import { systemOrientation } from '../domain/systemOrientation.ts';
import { BodyPreview3D } from '../rendering/BodyPreview3D.tsx';
import { BodyModelDetails } from './BodyModelDetails.tsx';
import { surfaceModeForQuality, type TextureQuality } from '../domain/textureQuality.ts';
import { initialViewPreferences, useViewPreferencePersistence } from './viewPreferenceStorage.ts';
import type { CameraRotationMode } from '../domain/orbitNavigation.ts';
import { probeTerrestrialLibrary } from '../rendering/terrestrialView.ts';
import {
  hasCompleteM3PreviewManifest, M3_PREVIEW_ROOT
} from '../domain/m3Preview.ts';
import { SystemPicker } from './SystemPicker.tsx';
import {
  getCurrentSystemAddress, getSystem, getSystemRecordBadges,
  isDesktop, refreshCatalog
} from '../services/catalog.ts';

const TARGET_DEMO_BODY = 4;
function shortName(full: string, systemName: string) {
  const displayName = systemName.replace(/ · DEMO$/, '');
  return full.startsWith(displayName + ' ') ? full.slice(displayName.length + 1) : full;
}
function typeSymbol(node: BodyNode) {
  if (node.kind === 'Star') return '✦';
  if (node.kind === 'Barycentre') return '◎';
  if (isAsteroidBeltCluster(node)) return '⋯';
  return '●';
}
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

/** UTC calendar day from journal provenance; no local-zone date rollover. */
function journalDateLabel(timestamp?: string | null): string {
  if (!timestamp || !/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) return 'Unavailable';
  const date = new Date(timestamp.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)
    : 'Unavailable';
}

export function App({ initialConnection }: { initialConnection: DataConnection | null }) {
  const desktop = isDesktop();
  const [system, setSystem] = useState<SystemSnapshot>(DEMO_SYSTEM);
  const [totalSystemCount, setTotalSystemCount] = useState<number | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const activeAddress = system.address;
  const [selectedId, setSelectedId] = useState<number | null>(TARGET_DEMO_BODY);
  // Sidebar single-click inspects; double-click / F / preview click focuses.
  const [cameraRequest, setCameraRequest] = useState(INITIAL_CAMERA_REQUEST);
  const [filter, setFilter] = useState<BodyListFilter>('all');
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordBadges, setRecordBadges] = useState<BodyRecordBadge[]>([]);
  const closeRecords = useCallback(() => setRecordsOpen(false), []);
  const [warp, setWarp] = useState(1);
  const [simTime, setSimTime] = useState(Date.now());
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
  const [showOrbitLines, setShowOrbitLines] = useState(() => initialViewPreferences().showOrbitLines);
  const [showBodyLabels, setShowBodyLabels] = useState(() => initialViewPreferences().showBodyLabels);
  const [showMapBodyLabels, setShowMapBodyLabels] = useState(() => initialViewPreferences().showMapBodyLabels);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(() => initialViewPreferences().workspaceView);
  const isSystemMap = workspaceView === 'system-map';
  const showActiveBodyLabels = isSystemMap ? showMapBodyLabels : showBodyLabels;
  const [recordedDataOnly, setRecordedDataOnly] = useState(() => initialViewPreferences().recordedDataOnly);
  const [cameraRotation, setCameraRotation] = useState<CameraRotationMode>(() => initialViewPreferences().cameraRotation);
  // M5 Package B (ORR-080), extended to three tiers: Texture Quality Low/Standard/High selects
  // the material SOURCE (textureQuality.ts); Standard is the default and High
  // falls back to Standard without verified assets.
  const [textureQuality, setTextureQuality] = useState<TextureQuality>(() => initialViewPreferences().textureQuality);
  useViewPreferencePersistence({ distanceMode, bodySizeMode, showOrbitLines, showBodyLabels, showMapBodyLabels, textureQuality, cameraRotation, recordedDataOnly, workspaceView });
  const [m3PreviewAvailable, setM3PreviewAvailable] = useState(false);
  const surfaceMode = surfaceModeForQuality(textureQuality, m3PreviewAvailable);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connection, setConnection] = useState(initialConnection);
  const connectionBusy = useRef(false);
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
  const pickedRef = useRef(false);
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

  // Only fetch indexed top-five rows when the displayed system or catalog
  // revision changes; don't scan the galactic catalog during rendering.
  useEffect(() => {
    if (!desktop || demoByAddress(system.address)) {
      setRecordBadges([]);
      return;
    }
    let cancelled = false;
    setRecordBadges([]);
    void getSystemRecordBadges(system.address)
      .then(rows => { if (!cancelled) setRecordBadges(rows); })
      .catch(() => { if (!cancelled) setRecordBadges([]); });
    return () => { cancelled = true; };
  }, [desktop, system.address, catalogRevision]);
  const badgesByBody = useMemo(() => {
    const groups = new Map<number, BodyRecordBadge[]>();
    for (const badge of recordBadges) {
      const current = groups.get(badge.bodyId) ?? [];
      current.push(badge);
      groups.set(badge.bodyId,current);
    }
    return groups;
  }, [recordBadges]);

  const tree = useMemo(() => buildHierarchy(system), [system]);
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
  const appearance = selected ? classifyAppearance(selected) : null;
  const report = useMemo(() => selected ? buildBodyReport(selected, tree) : null, [selected, tree]);
  // M3 P5 Stage B: static, pure screening of resolved stellar pairs.
  const interactionScreen = useMemo(() => screenSystemInteractions(tree), [tree]);
  const stellarInteractions = useStellarInteractions();
  const selectedInteractions = selected ? interactionsForBody(interactionScreen, selected.id) : [];
  const fitSpeed = selected?.orbit.elements
    ? fitPeriodToThirtySeconds(selected.orbit.elements.periodSec) : null;
  const monitoredSeparation = useMemo(
    () => monitoredPair ? physicalPairSeparationAt(
      tree, monitoredPair.bodyAId, monitoredPair.bodyBId, simTime) : null,
    [tree, monitoredPair, simTime]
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
  }, [tree]);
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
        tree, simTime, forecastDays,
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
        tree, event.bodyAId, event.bodyBId,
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
        tree, event.bodyAId, event.bodyBId, event.firstContactUtcMs);
      if (!minimum) {
        setNotice('Precise physical positions unavailable for this pair.');
        return;
      }
      utcMs = minimum.utcMs;
    } else if (action === 'replay') {
      // An accelerated scan cannot depict every intermediate position.
      // Replay a brief window at a moderate, explicitly chosen warp.
      utcMs -= 15 * 60_000;
      requestedWarp = 1000;
    }
    setMonitoredPair({ bodyAId: event.bodyAId, bodyBId: event.bodyBId });
    setLocalMinimum(minimum);
    setWarp(requestedWarp);
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
    selectBody(event.bodyAId);
  }

  /** Select AND fly to / follow the body (existing camera navigation). */
  const selectBody = (id: number) => {
    setSelectedId(id);
    setCameraRequest(previous => nextCameraRequest(previous, 'focus'));
    // The camera can fly to either a recorded or an explicitly illustrated position.
    const resolution = resolutions.get(id) ?? null;
    if (!isSystemMap && !visibleSchematic?.entries.has(id) && isUnresolved(resolution)) setNotice(orbitResolutionText(resolution, name => shortName(name, system.name)));
  };
  /** Select for the inspector only: the camera stays exactly where it is. */
  const inspectBody = (id: number) => {
    setSelectedId(id);
    setCameraRequest(previous => nextCameraRequest(previous, 'inspect'));
  };

  const resetForNewSystem = useCallback(() => {
    // A new system is a new playback session; ordinary speed changes are not.
    setWarp(1);
    setResetTimeToken(token => token + 1);
    setSimTime(Date.now());
  }, []);

  const switchSystem = useCallback(async (address: string, followJournal = false) => {
    if (connectionBusy.current) return null;
    const ticket = navigation.request(address, () => {
      const displayed = snapshotRef.current;
      return displayed.address === address ? displayed : demoByAddress(address) ?? getSystem(address);
    });
    try {
      const loaded = await ticket.result;
      if (!navigation.isCurrent(ticket.revision)) return null;
      pickedRef.current = !followJournal;
      if (loaded.address !== snapshotRef.current.address) {
        snapshotRef.current = loaded;
        setSystem(loaded);
        const candidate = loaded.bodies.find(body => body.kind === 'Planet')
          ?? loaded.bodies.find(body => body.kind === 'Star') ?? loaded.bodies[0];
        setSelectedId(candidate?.id ?? null);
        resetForNewSystem();
      }
      setError(null);
      return { snapshot: loaded, revision: ticket.revision };
    } catch (cause) {
      if (navigation.isCurrent(ticket.revision)) reportError('Could not load system: ' + String(cause));
      return null;
    } finally {
      navigation.settle(ticket.revision);
    }
  }, [navigation, reportError, resetForNewSystem]);

  // A manual refresh, the six-second timer, and the Current System button
  // must share the same import rather than racing the SQLite cursor updates.
  const refresh = useCallback((): Promise<boolean> => {
    if (!desktop || connectionBusy.current) return Promise.resolve(false);
    if (refreshInFlightRef.current) return refreshInFlightRef.current;
    const connectionRevision = connectionRevisionRef.current;
    const navigationRevision = navigation.revision;
    const currentConnection = () => connectionRevision === connectionRevisionRef.current;
    const currentSelection = () => navigation.isCurrent(navigationRevision) && !navigation.busy && !locatingRef.current;
    const task = (async (): Promise<boolean> => {
      setLoading(true);
      try {
        const report = await refreshCatalog();
        if (!currentConnection()) return false;
        if (!report?.deferredJournalFiles) { dismissedErrorRef.current = null; setError(null); }
        if (report) {
          setTotalSystemCount(report.systemCount);
          const skipped = report.skippedJournalRecords ?? 0;
          const restarted = report.restartedJournalFiles ?? 0;
          const deferred = report.deferredJournalFiles ?? 0;
          if (report.processedEvents > 0 || restarted > 0) {
            setCatalogRevision(revision => revision + 1);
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
          return (await switchSystem(current!, true)) !== null;
        }
        // The current system may be outside the loaded picker pages.
        if (!demoByAddress(target)) {
          const next = await getSystem(target);
          if (currentConnection() && currentSelection()) {
            if (JSON.stringify(snapshotRef.current) !== JSON.stringify(next)) {
              snapshotRef.current = next;
              setSystem(next);
              setSelectedId(previous => next.bodies.some(body => body.id === previous)
                ? previous : (next.bodies.find(body => body.kind === 'Planet') ?? next.bodies[0])?.id ?? null);
            }
          }
        }
        return true;
      } catch (cause) {
        if (currentConnection() && navigation.isCurrent(navigationRevision)) reportError(String(cause));
        return false;
      } finally {
        if (currentConnection()) setLoading(false);
      }
    })();
    refreshInFlightRef.current = task;
    void task.then(() => {
      if (refreshInFlightRef.current === task) refreshInFlightRef.current = null;
    });
    return task;
  }, [desktop, navigation, reportError, switchSystem]);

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
      if (loaded && navigation.isCurrent(loaded.revision)) {
        setNotice('Following the latest system recorded in your game journal.');
      }
    } catch (cause) {
      if (navigation.isCurrent(revision)) reportError('Could not locate the current system: ' + String(cause));
    } finally {
      locatingRef.current = false;
      setLocatingCurrent(false);
    }
  }, [desktop, navigation, refresh, reportError, switchSystem]);

  useEffect(() => {
    if (!desktop) return;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 6000);
    return () => window.clearInterval(interval);
  }, [desktop, refresh]);

  // Record-list clicks intentionally differ from sidebar single-click:
  // inspect AND fly; cross-system entries load their own exact address first.
  const navigateToRecord = async (address: string, id: number | null) => {
    const loaded = await switchSystem(address);
    if (!loaded || !navigation.isCurrent(loaded.revision)) return;
    if (id === null) {
      // System-level records have no host body. Show the whole-system
      // overview instead of pretending to know a body's orbital position.
      setRecordsOpen(false);
      setFitSystemToken(token => token + 1);
      return;
    }
    const destination = loaded.snapshot;
    const body = destination.bodies.find(item => item.id === id);
    setRecordsOpen(false);
    if (!body) {
      setNotice('The moon host was not itself scanned in the available journals. Its system is open, but its position cannot be located.');
      return;
    }
    const destinationTree = buildHierarchy(destination);
    const resolution = orbitResolution(destinationTree, id, systemAnchorId(destinationTree));
    setSelectedId(id);
    if (!isSystemMap && isUnresolved(resolution) && (recordedDataOnly || !buildSchematicLayout(destinationTree)?.entries.has(id))) {
      setCameraRequest(previous => nextCameraRequest(previous, 'inspect'));
      setNotice(orbitResolutionText(resolution, name => shortName(name, destination.name)) ??
        'This body has no resolved position in the available journal.');
    } else {
      setCameraRequest(previous => nextCameraRequest(previous, 'focus'));
    }
  };

  const selectedSchematic = selected ? schematicLayout?.entries.get(selected.id) : undefined;
  const nodes = listedBodies(tree, filter);
  const counts = systemBodyCounts(tree);
  const simDate = formatEliteUtc(simTime);

  function chooseEliteTime() {
    const utcMs = parseEliteTimeInput(dateDraft);
    if (utcMs === null) {
      setDateError('Invalid date/time. Use Elite UTC; leap dates without a matching simulation UTC date are unavailable.');
      return;
    }
    setSeekRequest(previous => ({ utcMs, revision: (previous?.revision ?? 0) + 1 }));
    setSimTime(utcMs);
    setDateOpen(false);
  }

  function connectionSaved(next: DataConnection) {
    setConnection(next);
    setSettingsOpen(false);
    void refresh();
  }

  return <div className="shell">
    <header className="masthead">
      <div className="brand">
        <div className="brand-glyph" aria-hidden="true">
          <svg width="41" height="41" viewBox="0 0 48 48">
            <ellipse cx="24" cy="24" rx="21" ry="8" fill="none" stroke="currentColor" strokeWidth="1.7" transform="rotate(-28 24 24)" />
            <ellipse cx="24" cy="24" rx="15" ry="8" fill="none" stroke="currentColor" strokeWidth="1" transform="rotate(42 24 24)" opacity=".7" />
            <circle cx="24" cy="24" r="4" fill="#e8b46c" />
            <circle cx="6.8" cy="32" r="2.7" fill="#87c7ef" />
          </svg>
        </div>
        <div>
          <div className="brand-name">ORBITOGRAPHER</div>
          <div className="brand-sub">THE LIVING ATLAS OF DISTANT WORLDS</div>
        </div>
      </div>
      <div className="head-actions">
        {(error || notice) && <div className={'journal-toast' + (error ? ' journal-toast-error' : '')}
          role={error ? 'alert' : 'status'} title={error ?? notice ?? undefined}>
          <span className="journal-toast-dot" aria-hidden="true"></span>
          <span className="journal-toast-message">{error ?? notice}</span>
          {error && desktop && <button className="journal-toast-retry" type="button"
            disabled={loading} onClick={() => void refresh()}
            title="Retry journal import">{loading ? '…' : 'RETRY'}</button>}
          <button className="journal-toast-dismiss" type="button" onClick={dismissStatus}
            aria-label="Dismiss notification" title="Dismiss">×</button>
        </div>}
        <BackgroundActivity desktop={desktop}/>
        <span className={'connection-pill ' + (desktop ? 'live' : '')}>
          <span className="signal-dot"></span>{desktop ? 'LOCAL JOURNALS' : 'BROWSER DEMO'}
        </span>
        <button className="icon-button" type="button" onClick={() => setSettingsOpen(true)}
          title="Journal & Database Connection" aria-label="Journal & Database Connection">⚙</button>
      </div>
    </header>

    <div className="workspace">
      <aside className="nav-sidebar">
        <div className="nav-title-row">
          <span className="eyebrow">SYSTEM CATALOG</span>
          <div className="catalog-actions">
            <span className="tiny-count">{(totalSystemCount ?? 0).toLocaleString()}</span>
            {desktop && <button className="catalog-refresh" type="button" disabled={loading}
              title="Refresh journals" aria-label="Refresh journals" onClick={() => void refresh()}>↻</button>}
          </div>
        </div>
        {desktop && <button className="current-system-button" type="button"
          disabled={locatingCurrent} onClick={() => void goToCurrentSystem()}
          title="Go to the latest system recorded by the Elite Dangerous journal and resume automatic following"
          aria-label="Go to current in-game system and resume automatic following">
          <span className="current-system-glyph" aria-hidden="true">◎</span>
          <span className="current-system-label">GO TO CURRENT SYSTEM</span>
          <span className="current-system-hint" aria-hidden="true">{locatingCurrent ? '…' : '↗'}</span>
        </button>}
        <SystemPicker desktop={desktop} activeAddress={activeAddress}
          activeName={system.name} catalogRevision={catalogRevision}
          onSelect={address => void switchSystem(address)}/>
        <div className="system-card">
          <div className="system-card-top">
            <span className="system-mini-symbol">✧</span>
            <span className="system-type">{demoByAddress(activeAddress) ? 'SYNTHETIC TEST SYSTEM · NOT JOURNAL DATA' : 'ELITE DANGEROUS JOURNAL'}</span>
          </div>
          <div className="system-card-name">{system.name}</div>
          <div className="system-card-address">ID {system.address}</div>
          <div className="system-card-history" aria-label="Journal exploration history">
            <div title="Earliest valid body Scan event in your available local journals, in UTC. Not necessarily your first visit or the first discovery in Elite Dangerous.">
              <span>First recorded scan</span>
              <time dateTime={system.firstScanAt ?? undefined}>{journalDateLabel(system.firstScanAt)}</time>
            </div>
            <div title="Latest valid Location or FSDJump event in your available local journals, in UTC. Scan and signal observations do not count as visits.">
              <span>Last visited</span>
              <time dateTime={system.lastVisitedAt ?? undefined}>{journalDateLabel(system.lastVisitedAt)}</time>
            </div>
          </div>
          <div className="system-stat-grid">
            <div><strong>{counts.stars}</strong><span>STARS</span></div>
            <div><strong>{counts.planets}</strong><span>PLANETS</span></div>
            <div><strong>{counts.moons}</strong><span>MOONS</span></div>
          </div>
        </div>
        <button type="button" className="records-opener"
          onClick={() => setRecordsOpen(open => !open)}
          aria-expanded={recordsOpen} aria-controls="highlights-records-panel"
          title="Explore current-system highlights and your personal Galactic Records">
          <span aria-hidden="true">✧</span> Highlights &amp; Records <span aria-hidden="true">↗</span>
        </button>
        {schematicLayout && <div className="schematic-note" data-schematic-view={recordedDataOnly ? 'recorded' : 'illustrated'}>
          <strong>{recordedDataOnly ? 'Recorded Data Only' : 'Schematic orbits'}</strong>
          <span>{recordedDataOnly
            ? 'Incomplete positions are hidden. Starlight, eclipses and forecasts use recorded geometry only. All journal details remain available.'
            : 'Dashed paths and diamond markers show approximate geometry. Eclipses and forecasts use recorded geometry. Exploration view lights these worlds with a labelled estimate; Physical view does not.'}</span>
        </div>}
        {/* M5 Package B (ORR-079): no visible list heading above the filters; the
            filter group and the list keep their accessible names. */}
        <div className="filter-row" role="group" aria-label="Body category filter">
          {BODY_LIST_FILTERS.map(option =>
            <button key={option.id} type="button" aria-pressed={filter === option.id}
              className={'filter-chip ' + (filter === option.id ? 'active' : '')}
              onClick={() => setFilter(option.id)}>{option.label}</button>)}
        </div>
        <div className="body-list" role="list" aria-label="Bodies and belts">
          {nodes.map(node => {
            const selectedRow = selectedId === node.id;
            const classification = bodyClassLabel(node, tree.nodes);
            const appearance = classifyAppearance(node);
            const shortLabel = shortName(node.name, system.name);
            const rowBadges = badgesByBody.get(node.id) ?? [];
            const bestBadge = rowBadges[0] ?? null;
            // Single click inspects immediately (no double-click delay); the
            // camera only moves on double-click, F, or the Focus button.
            return <div key={node.id} role="listitem" data-body-id={node.id}
              className={'body-list-row' + (selectedRow ? ' selected' : '')}>
              <button type="button" className={'body-list-item' + (selectedRow ? ' selected' : '')}
                aria-current={selectedRow ? 'true' : undefined}
                title={'Inspect ' + node.name + ' · Double-click or press F to fly to and follow'}
                onClick={() => inspectBody(node.id)}
                onDoubleClick={() => selectBody(node.id)}
                onKeyDown={event => {
                  if (isFocusShortcut(event)) { event.preventDefault(); selectBody(node.id); }
                }}>
              <span className={'body-icon ' +
                (node.kind === 'Star' ? 'is-star' : isAsteroidBeltCluster(node) ? 'is-belt' : '')}
                style={{ color: isAsteroidBeltCluster(node)
                  ? '#c9a376' : '#' + appearance.color.toString(16).padStart(6, '0') }}>
                {typeSymbol(node)}
              </span>
              <span className="body-item-copy">
                <span>{shortLabel}</span>
                <small title={classification}>{classification}</small>
              </span>
              {bestBadge && <span className="body-record-rank"
                title={rowBadges.map(b=>'#'+b.rank+
                  (b.tied?' tied':'')+' '+(describeRecordMetric(b.metric)?.title??b.metric))
                  .join(' · ')+' · Personal local journal records'}>
                #{bestBadge.rank}{bestBadge.tied?'=':''}
                {rowBadges.length>1 && <small>+{rowBadges.length-1}</small>}
              </span>}
              {(() => {
                const entry = visibleSchematic?.entries.get(node.id);
                if (entry) return <span className="unknown-mark schematic-mark" data-orbit-resolution="schematic"
                  title={schematicProvenance(entry)} aria-label="Schematic position">◇</span>;
                const resolution = resolutions.get(node.id) ?? null;
                if (!isUnresolved(resolution)) return null;
                const text = orbitResolutionText(resolution, name => shortName(name, system.name)) ?? undefined;
                const inherited = resolution?.kind === 'inherited';
                return <span className={'unknown-mark' + (inherited ? ' inherited' : '')} data-orbit-resolution={resolution?.kind}
                  title={text} aria-label={text}>{inherited ? '⇡?' : '?'}</span>;
              })()}
              </button>
              <button type="button" className="body-focus-button"
                title={'Fly to and follow ' + node.name + ' (double-click or F)'}
                aria-label={'Focus camera on ' + shortLabel}
                onClick={() => selectBody(node.id)}>⌖</button>
            </div>;
          })}
          {nodes.length === 0 && <div className="empty-list">No matching bodies</div>}
        </div>
      </aside>
      {/* Keep the panel mounted while closed so category/filter/last selection
          survive cross-system fly-to and the next open (session-only state). */}
      <div id="highlights-records-panel">
        <HighlightsRecordsPanel open={recordsOpen} desktop={desktop} system={system}
          catalogRevision={catalogRevision} onClose={closeRecords}
          onNavigate={(address,id) => { void navigateToRecord(address,id).catch(cause =>
            reportError('Could not navigate to record: ' + String(cause))); }}/>
      </div>

      <main className="visualizer">
        {/* No system-name heading here: the active system is already shown in
            the System Catalog, so the canvas top carries only scene controls. */}
        <div className="canvas-topbar">
          <div className="workspace-view" role="group" aria-label="System view">
            <button type="button" aria-pressed={!isSystemMap} onClick={() => setWorkspaceView('orrery')}>3D Orrery</button>
            <button type="button" aria-pressed={isSystemMap} onClick={() => setWorkspaceView('system-map')}>System Map</button>
          </div>
          <div className="scene-actions">
            {/* M5 Package E (ORR-086): camera only. Not the FIT ORBIT 30s time control. */}
            <button type="button" className="scene-mode fit-system-button" data-fit-system=""
              aria-label={isSystemMap ? 'Fit system: frame the schematic diagram' : 'Fit system: frame every known body and orbit of this system'}
              title={isSystemMap ? 'Fit the full hierarchy on the map' : 'Fit system: smoothly frame every known body, orbit, ring and belt of the displayed system (camera only; time, speed and selection unchanged)'}
              onClick={() => setFitSystemToken(token => token + 1)}>
              <span className="fit-system-glyph" aria-hidden="true">⤢</span>
              <span>FIT SYSTEM</span>
            </button>
            {!isSystemMap && <button type="button" className="scene-mode reset-orientation-button"
              title="Restore the upright overview angle while keeping the current target and zoom"
              onClick={() => setResetOrientationToken(token => token + 1)}>
              Reset Orientation
            </button>}
            {/* M5 Package B: Nebulae sits immediately left of View Settings. */}
            <NebulaPanel open={nebulaPanel} onOpenChange={setNebulaPanel} state={nebulaState}
              systemName={system.name} galacticSky={skyView.mode === 'galactic'}
              markers={nebulaMarkers} onMarkers={setNebulaMarkers}/>
            <ViewSettings distanceMode={distanceMode} systemMap={isSystemMap} onDistanceMode={setDistanceMode}
              bodySizeMode={bodySizeMode} onBodySizeMode={setBodySizeMode}
              showOrbitLines={showOrbitLines} onShowOrbitLines={setShowOrbitLines}
              showBodyLabels={showActiveBodyLabels} onShowBodyLabels={isSystemMap ? setShowMapBodyLabels : setShowBodyLabels}
              cameraRotation={cameraRotation} onCameraRotation={setCameraRotation}
              recordedDataOnly={recordedDataOnly} onRecordedDataOnly={setRecordedDataOnly}
              textureQuality={textureQuality} onTextureQuality={setTextureQuality}
              highQualityAvailable={m3PreviewAvailable}
              skyLegend={skyDisclosure.legend} skyNote={skyDisclosure.note}
              orientation={orientation}
              interactionsShown={!isSystemMap && stellarInteractions && surfaceMode !== 'minimal' && interactionScreen.illustrated.length > 0} />
          </div>
        </div>
        <OrreryScene tree={tree} workspaceView={workspaceView} schematicLayout={visibleSchematic} estimatedLighting={!recordedDataOnly} selectedId={selectedId} warp={warp}
          distanceMode={distanceMode} bodySizeMode={bodySizeMode}
          showOrbitLines={showOrbitLines} showBodyLabels={showActiveBodyLabels}
          surfaceMode={surfaceMode} precisionPair={monitoredPair}
          focusToken={cameraRequest.revision} cameraIntent={cameraRequest.intent}
          resetTimeToken={resetTimeToken} fitSystemToken={fitSystemToken} seekRequest={seekRequest}
          cameraRotation={cameraRotation} resetOrientationToken={resetOrientationToken}
          onSelect={selectBody} onTime={setSimTime} onEnvironmentFit={setEnvironmentFits}
          galacticContext={galacticContext} skyLayers={skyLayers} skyLayersFor={system.address}/>
        {/* M5 Package B (ORR-071/078): no persistent viewport status/legend
            strip. Scale, sky, plane-orientation and interaction disclosures
            and the camera guidance live in View Settings; per-body caveats
            live in the inspector. */}
        {isSystemMap && <p className="system-map-disclosure" id="system-map-disclosure">Schematic spacing and sizes · Amber marks incomplete data</p>}
        <div className="time-dock">
          <div className="time-left">
            <span className="time-symbol">◷</span>
            <div><div className="eyebrow">ELITE SIMULATION TIME</div><div className="utc-time">{simDate}</div></div>
          </div>
          <div className="time-divider"></div>
          <div className="time-controls">
            <button className={'transport-button ' + (warp === 0 ? 'transport-active' : '')}
              title="Pause simulation" onClick={() => setWarp(0)}>Ⅱ</button>
            <button className={'transport-button ' + (warp === 1 ? 'transport-active' : '')}
              title="Continue at 1× from the current simulated time" onClick={() => setWarp(1)}>▶</button>
            <div className="speed-block">
              <div className="eyebrow">TIME ACCELERATION</div>
              <select className="speed-select" aria-label="Time acceleration"
                value={WARP_STEPS.includes(warp) ? String(warp) : 'custom'}
                onChange={e => { if (e.target.value !== 'custom') setWarp(Number(e.target.value)); }}>
                {WARP_STEPS.map(value => <option key={value} value={value}>{formatWarp(value)}</option>)}
                {!WARP_STEPS.includes(warp) && <option value="custom">{formatWarp(warp)} · FIT</option>}
              </select>
            </div>
          </div>
          <button className="reset-time-button date-time-button" type="button"
            title="Set an exact Elite Dangerous UTC date and time" onClick={() => {
              setDateDraft(eliteTimeInput(simTime));
              setDateError(null);
              setDateOpen(true);
            }}>DATE...</button>
          <button className="reset-time-button" type="button" title="Reset simulation clock to the current UTC time"
            aria-label="Reset simulation clock to now" onClick={() => setResetTimeToken(token => token + 1)}>
            ↺ <span>NOW</span>
          </button>
          <button className="fit-button" disabled={fitSpeed === null} title="Fit selected body's orbital period to 30 seconds"
            onClick={() => fitSpeed !== null && setWarp(fitSpeed)}>
            <span>↻</span><span>FIT ORBIT <strong>30s</strong></span>
          </button>
        </div>
      </main>

      <aside className="inspector">
        <div className="inspector-title-row"><span className="eyebrow">BODY INSPECTOR</span><span className="inspector-index">◎</span></div>
        {selected && appearance ? <>
          <div className="body-hero">
            <BodyPreview3D body={selected} lightingTree={tree} estimatedLighting={!recordedDataOnly} systemAddress={tree.address}
              surfaceMode={surfaceMode} simTime={simTime} warp={warp}
              orreryEnvironmentFit={environmentFits[selected.id]}
              onFocusBody={() => selectBody(selected.id)} />
            <div className="body-hero-ident" title={selected.name}>
              <h2>{shortName(selected.name, system.name)}</h2>
              <span className="body-hero-separator" aria-hidden="true">—</span>
              <span className="body-hero-sub">{report?.classification ?? appearance.label}</span>
            </div>
          </div>
          <div className="inspector-scroll">
            {(badgesByBody.get(selected.id)?.length ?? 0)>0 && <details className="inspector-group body-record-details">
              <summary>MY GALACTIC RECORDS
                <span className="inspector-count">{badgesByBody.get(selected.id)?.length} TOP-FIVE RANKINGS</span>
              </summary>
              <p className="records-caption">Personal records based only on locally scanned journal data.
                Rankings combine planets and moons by default; stellar records are separate.
                Values marked Derived are calculated from recorded measurements.</p>
              <div className="inspector-record-list">
                {badgesByBody.get(selected.id)?.map(badge=>
                  <div className="inspector-record-item" key={badge.metric}>
                    <span className="inspector-record-rank">#{badge.rank}{badge.tied?'=':''}</span>
                    <span className="inspector-record-name">
                      {describeRecordMetric(badge.metric)?.title??badge.metric}
                      {describeRecordMetric(badge.metric)?.derived?' · Derived':''}
                    </span>
                    <span className="inspector-record-value">
                      {formatRecordValue(badge.metric,badge.value)}
                    </span>
                  </div>)}
              </div>
            </details>}
            <div className="quality-bar">
              {(() => {
                const resolution = resolutions.get(selected.id) ?? null;
                const label = (name: string) => shortName(name, system.name);
                if (selectedSchematic && !recordedDataOnly) return <span data-orbit-resolution="schematic">◇ SCHEMATIC POSITION</span>;
                if (resolution?.kind === 'inherited') return <>
                  <span className="quality-dot unknown"></span>
                  <span title={orbitResolutionText(resolution, label) ?? undefined} data-orbit-resolution="inherited">
                    ORBIT RECORDED · POSITION UNKNOWN VIA {label(resolution.ancestorName).toUpperCase()}</span></>;
                if (resolution?.kind === 'unanchored') return <>
                  <span className="quality-dot unknown"></span><span data-orbit-resolution="unanchored">NOT TIED TO SYSTEM REFERENCE</span></>;
                return <>
                  <span className={'quality-dot ' + selected.orbit.quality}></span>
                  {selected.parentId === null ? 'REFERENCE ANCHOR' :
                   selected.orbit.quality === 'full' ? 'ORBITAL DATA PRESENT' :
                   selected.orbit.quality === 'geometryOnly' ? 'ORBIT GEOMETRY ONLY' :
                   'POSITION UNKNOWN'}</>;
              })()}
            </div>
            {selectedSchematic && <div className="data-note" data-schematic-provenance>
              <span>◇</span><span>{schematicProvenance(selectedSchematic)}</span>
            </div>}
            <BodyModelDetails body={selected} tree={tree} surfaceMode={surfaceMode} simTime={simTime}
              orreryEnvironmentFit={environmentFits[selected.id]} estimatedLighting={!recordedDataOnly}/>
            <details className="inspector-group encounter-panel">
              <summary>ENCOUNTER FORECAST<span className="inspector-count">SYSTEM-WIDE</span></summary>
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
                                {(distanceMode !== 'linear' || bodySizeMode !== 'real') &&
                                  <span className="forecast-warning">Current 3D view is not physically scaled.
                                    Use DISTANCE REAL and SIZE REAL to assess visible contact.</span>}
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
            {selectedInteractions.map(assessment => <InteractionPanel key={assessment.key} tree={tree}
              assessment={assessment} utcMs={simTime} enabled={stellarInteractions}
              physicalScale={distanceMode === 'linear' && bodySizeMode === 'real'} />)}
            {report && report.insights.length > 0 && <div className="insight-area">
              <h3 className="inspector-section-title">NOTEWORTHY CHARACTERISTICS
                <span className="insight-total">{report.insights.length}</span>
              </h3>
              <div className="insight-list">{report.insights.map((insight, index) =>
                <div className="insight-card" key={insight.title + index}>
                  <div className="insight-header">
                    <strong>{insight.title}</strong>
                    <span>{insight.provenance}</span>
                  </div>
                  <p>{insight.description}</p>
                </div>)}
              </div>
            </div>}
            {report?.sections.map((section, index) => <details
              key={section.title} className="inspector-group"
              open={index <= 1 || section.title === 'ORBITAL MECHANICS'}>
              <summary>{section.title}<span className="inspector-count">{section.facts.length}</span></summary>
              <div className="inspector-group-content">{section.facts.map((row, rowIndex) =>
                <Detail key={row.label + rowIndex} name={row.label}
                  value={row.value} note={row.note}/>)}
              </div>
            </details>)}
            <details className="inspector-group raw-journal">
              <summary>RAW CACHED JOURNAL FIELDS</summary>
              <p>Exact stored source fields and imported observations. May contain partial scans.</p>
              <pre>{JSON.stringify(selected.scan, null, 2)}</pre>
            </details>
            {isAsteroidBeltCluster(selected) && <div className="data-note" data-belt-note>
              <span>ⓘ</span>
              <span>Belt particles are illustrative within the recorded radii; cluster locations are not individually known.</span>
            </div>}
            <div className="data-note">
              <span>ⓘ</span>
              <span>Early prototype. Rendered texture is an original artistic approximation.
                Orbital angle/epoch conventions remain provisional: orientation and phase are not yet validated against observed in-game positions.</span>
            </div>
          </div>
        </> : <div className="inspector-placeholder">Select a celestial body to inspect its properties.</div>}
        <div className="inspector-footer">ORBITOGRAPHER <span>·</span> v{APP_VERSION}</div>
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
          <input id="elite-date-time" type="datetime-local" step="1" required
            value={dateDraft} onChange={e => { setDateDraft(e.target.value); setDateError(null); }}/>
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

    {settingsOpen && <DataConnectionDialog connection={connection} onSaved={connectionSaved}
      onClose={() => setSettingsOpen(false)} onBusyChange={busy => {
        connectionBusy.current = busy;
        if (busy) {
          navigation.invalidate();
          connectionRevisionRef.current++;
          refreshInFlightRef.current = null;
          setLoading(false);
        }
      }} />}
  </div>;
}
