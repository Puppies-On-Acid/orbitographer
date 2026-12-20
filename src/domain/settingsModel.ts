import type { ViewPreferences } from './viewPreferences.ts';
import { DEFAULT_VIEW_PREFERENCES } from './viewPreferences.ts';

/**
 * The unified Settings panel's pure model: the seven categories,
 * a searchable index of every setting (name, tooltip text, keywords), the
 * last-open-category storage rule and the reset scopes. UI-free and
 * storage-free (`ui/SettingsPanel.tsx` and `ui/settingsStorage.ts` consume it).
 *
 * Nothing here is a saved preference except the last-open category. Reset
 * scopes cover DISPLAY preferences only: never the journal or catalogue
 * folders, the material cache, community (Spansh) data or its switch, or the
 * workspace layout.
 */
export const SETTINGS_CATEGORIES = ['view', 'camera', 'exploration', 'graphics', 'data', 'community', 'about'] as const;
export type SettingsCategory = typeof SETTINGS_CATEGORIES[number];

export const CATEGORY_TITLES: Readonly<Record<SettingsCategory, string>> = Object.freeze({
  view: 'View', camera: 'Camera', exploration: 'Exploration', graphics: 'Graphics',
  data: 'Data & storage', community: 'Community data (Spansh)', about: 'About'
});

export const SETTINGS_CATEGORY_KEY = 'orbitographer.settingsCategory';
export const DEFAULT_SETTINGS_CATEGORY: SettingsCategory = 'view';

/** Fail-safe decode of the saved last-open category: anything unknown is View. */
export function decodeSettingsCategory(text: string | null | undefined): SettingsCategory {
  return (SETTINGS_CATEGORIES as readonly string[]).includes(text ?? '') ? text as SettingsCategory : DEFAULT_SETTINGS_CATEGORY;
}

export interface SettingEntry {
  /** Matches the control's `data-view-setting` hook (the search focuses it). */
  readonly id: string;
  readonly category: SettingsCategory;
  readonly label: string;
  /** Control-level tooltip text (search matches it). */
  readonly tip: string;
  /** Graphics only: the closing performance note appended to every tooltip of the control. */
  readonly cost?: string;
  /** Extra search words (option names and common synonyms). */
  readonly keywords?: string;
}

const NO_COST = 'No performance cost (display choice only).';
const e = (id: string, category: SettingsCategory, label: string, tip: string, extra: { cost?: string; keywords?: string } = {}): SettingEntry =>
  Object.freeze({ id, category, label, tip, ...extra });

/** Every setting, in panel order. */
export const SETTING_ENTRIES: readonly SettingEntry[] = Object.freeze([
  e('distance', 'view', 'Orbital distance', 'Compressed (logarithmic, LOG) distances fit inner and outer orbits together; True scale (REAL) is uniform linear distance.', { keywords: 'LOG REAL compressed true scale linear' }),
  e('size', 'view', 'Body sizes', 'Enlarged (EXAG) enlarges small bodies for easier viewing; True size (REAL) uses physical body and ring radii (known journal sizes only).', { keywords: 'EXAG REAL enlarged true size exaggerated' }),
  e('adaptive-body-scaling', 'view', 'Adaptive body scaling (NLIPS)', 'Keep small distant planets and moons visible with smooth, bounded visual enlargement. Orbital positions and physical calculations are unchanged.', { keywords: 'NLIPS adaptive scaling' }),
  e('adaptive-strength', 'view', 'Scaling strength', 'How strongly distant bodies are enlarged by adaptive body scaling. Close-up sizes are unchanged.', { keywords: 'adaptive strength slider' }),
  e('planet-illumination', 'view', 'Planet illumination', 'Exploration reveals dim planetary materials with neutral visibility assistance; Physical shows only calculated stellar light. Both views share this setting; scientific values are unchanged.', { keywords: 'exploration physical light brightness' }),
  e('recorded-data-only', 'view', 'Recorded Data Only', 'Hide illustrative positions while keeping every journal body and its recorded details available for inspection.', { keywords: 'schematic illustrative positions' }),
  e('orbits', 'view', 'Orbit lines', 'Show or hide recorded and approximate orbit lines (Hierarchy links in the System Map) without changing simulation, camera or bodies.', { keywords: 'hierarchy links orbit lines' }),
  e('interface-text-size', 'view', 'Interface text size', 'Small, Normal, Large or Extra large text for menus, panels, labels and tooltips. Small matches earlier Betas. The 3D view and scientific values are unchanged.', { keywords: 'font text size larger smaller compact readability accessibility zoom' }),
  e('labels', 'view', 'Body labels', 'Show labels for positioned bodies; click a label to fly to and follow its body. The orrery and the System Map keep separate label switches.', { keywords: 'names map labels' }),
  e('inspector-layout', 'view', 'Inspector layout', 'Drag a Body Inspector menu by its title bar to move it, or focus a title and press Alt+Shift+Arrow keys. The order is saved separately for stars, planets and moons, barycentres and belt clusters. Reset restores the default order and which menus are open.', { keywords: 'inspector menus order reorder drag move arrange layout reset panels sections' }),
  e('camera-rotation', 'camera', 'Camera rotation', 'Unrestricted rotates around the current screen axes, including inverted views; Restricted stays upright and limits elevation to 85° above or below the reference plane.', { keywords: 'orbit upright inverted' }),
  e('camera-help', 'camera', 'Camera help', 'Drag to orbit, right-drag to pan and release tracking, scroll to zoom, click a label (or double-click a body in the list) to fly to and follow it.', { keywords: 'mouse keyboard controls pan zoom' }),
  e('auto-inspect', 'exploration', 'Automatically inspect scanned and mapped bodies', 'While following your current Elite system, select each newly scanned or surface-mapped planet or moon in the Body Inspector. This option controls selection, not camera fitting.', { keywords: 'scan mapped auto select inspector' }),
  e('record-badge-mode', 'exploration', 'Galactic Record Badges', 'Which galactic-record badges appear in the body hierarchy and inspector: notable, all, unique only, or off.', { keywords: 'records badges notable unique ties' }),
  e('overall-quality', 'graphics', 'Overall Quality', 'Low, Medium, High or Max sets Texture Quality, Sky quality and the feature switches together; any individual change below shows Custom.',
    { cost: 'Performance cost: the sum of the controls it sets; Low is the cheapest, Max the most expensive.', keywords: 'preset tier potato lightweight default' }),
  e('texture-quality', 'graphics', 'Texture Quality', 'Low draws simple flat pictures; Standard uses full surface art without craters or atmospheres; High adds the 2K materials and allows craters and atmospheres.',
    { cost: 'Performance cost: Standard and High bake and keep surface textures (worker time on first visits, memory); Low draws flat pictures and bakes nothing.', keywords: 'low standard high materials surface' }),
  e('sky-quality', 'graphics', 'Sky quality', 'Basic uses a smaller sky texture and fewer stars; Enhanced adds finer dust lanes and a denser star field.',
    { cost: 'Performance cost: Enhanced uses a larger sky texture (more GPU memory) and a longer sky bake when you change system.', keywords: 'basic enhanced background' }),
  e('atmospheric-detail', 'graphics', 'Atmospheric detail', 'Natural shows modeled cloud and haze structure with restrained contrast; Enhanced emphasizes it without changing atmospheric opacity.', { cost: NO_COST, keywords: 'planets clouds haze natural enhanced' }),
  e('stellar-detail', 'graphics', 'Stellar detail', 'Natural is a restrained, plausible visible-light appearance of the modeled surface, plasma and winds; Enhanced reveals more of the same illustrative activity. Event timing, eligibility and luminosity are unchanged.', { cost: NO_COST, keywords: 'stars natural enhanced' }),
  e('brown-dwarfs', 'graphics', 'Brown dwarfs (L/T/Y)', 'Visible light shows temperature-led dim self-emission; Enhanced exposure is a display aid that reveals illustrative clouds. Calculated reflected companion starlight is unchanged.',
    { cost: 'Performance cost: changing it rebuilds the scene and re-bakes brown-dwarf surfaces once; no per-frame cost.', keywords: 'L T Y brown dwarf exposure' }),
  e('young-stars', 'graphics', 'Young stars (TTS/AeBe)', 'Illustrative, schematic disk, funnels and outflow around young stars. The journal records none of these; nothing is detected or measured. Off by default.',
    { cost: 'Performance cost: when on, draws extra schematic geometry and per-frame animation around eligible young stars.', keywords: 'T Tauri Herbig disk illustrative layer' }),
  e('evolved-stars', 'graphics', 'Evolved stars', 'Illustrative environments for S-type, Carbon, Wolf–Rayet, A/B/F supergiants and K/M giants. The journal records no dust shell or wind measurement. Off by default.',
    { cost: 'Performance cost: when on, draws extra schematic volumes and per-frame animation around eligible evolved stars.', keywords: 'giant supergiant carbon wolf-rayet illustrative layer' }),
  e('hot-compact-stars', 'graphics', 'Hot & compact stars', 'Illustrative O/B winds, B-star decretion disks, pulsar beams and subtle white-dwarf and O-star brightness variation. Nothing is detected or measured. Off by default.',
    { cost: 'Performance cost: when on, draws extra schematic geometry and per-frame animation for eligible hot and compact stars.', keywords: 'neutron pulsar white dwarf O B illustrative layer' }),
  e('interactions', 'graphics', 'Stellar interactions', 'For resolved stellar pairs, screens Roche-lobe filling and draws an illustrative stream, wind, disk or hotspot for conservative candidates. Nothing is journal-observed. Off by default.',
    { cost: 'Performance cost: when on, builds stream and disk geometry and per-frame animation for candidate pairs.', keywords: 'binary mass transfer accretion roche illustrative layer' }),
  e('sky-mode', 'graphics', 'Background sky', 'Galactic is a location-aware Milky Way from each system’s recorded position; Classic is the original fixed decorative starfield; Off is a black background.',
    { cost: 'Performance cost: Galactic bakes a sky texture (GPU memory and a short bake when you change system); Classic and Off cost almost nothing.', keywords: 'galactic classic off milky way starfield' }),
  e('nebula-visibility', 'graphics', 'Nebula visibility', 'Natural keeps catalogued nebulae at the natural sky brightness; Enhanced raises the contrast of nebula structure as a presentation aid, not physical brightness.',
    { cost: 'Performance cost: changing it rebuilds the nebula part of the sky bake once; no per-frame cost.', keywords: 'nebulae enhanced natural contrast' }),
  e('nebula-previews', 'graphics', 'Nebula previews', 'Illustrative also shows labelled previews of catalogued nebulae whose visibility is only predicted or unknown; Established shows only reviewed nebulae.',
    { cost: 'Performance cost: Illustrative can add more nebula layers to the sky bake; changing it rebuilds that bake once.', keywords: 'nebulae illustrative established predicted' }),
  e('craters', 'graphics', 'Impact craters', 'High texture quality only. Physically scaled, illustrative impact craters, rays and ejecta on rocky and icy worlds. Recorded radius and gravity are unchanged.',
    { cost: 'Performance cost: adds crater and ejecta generation to each surface bake (longer first visits).', keywords: 'ejecta rays surface' }),
  e('atmospheres', 'graphics', 'Atmospheres & clouds', 'High texture quality only. Journal-derived atmospheric scattering on terrestrial worlds, cloud decks and the gas-giant upper-atmosphere layer. Recorded atmosphere data stays in the inspector.',
    { cost: 'Performance cost: adds scattering shells and extra shader programs, cloud-map bake work and per-frame atmosphere shading.', keywords: 'scattering clouds gas giant haze' }),
  e('stellar-plasma', 'graphics', 'Stellar plasma', 'Illustrative chromosphere and corona shells, prominence loops, neutron-star jets and pulsar beams, and Wolf–Rayet winds. The star surface is unchanged.',
    { cost: 'Performance cost: adds corona, prominence and wind geometry and per-frame animation for each eligible star.', keywords: 'corona prominence jets winds chromosphere' }),
  e('stellar-transients', 'graphics', 'Transient stellar phenomena', 'Illustrative flares, prominence eruptions, coronal mass ejections and other short-lived events on eligible stars. Off hides them without changing anything else.',
    { cost: 'Performance cost: per-frame cost only while an event is drawn.', keywords: 'flares eruptions bursts CME superflare' }),
  e('lensing', 'graphics', 'Black-hole lensing', 'Gravitational lensing of the background sky around black holes with a recorded mass. The black-hole shadow size is unchanged.',
    { cost: 'Performance cost: adds a lens pass, a sky copy and a capture of nearby bodies seen through the lens near black holes.', keywords: 'black hole gravitational deflection' }),
  e('belts', 'graphics', 'Asteroid belts', 'Illustrative particle fields inside recorded belt radii. Recorded belt data stays in the inspector.',
    { cost: 'Performance cost: builds particle buffers and per-frame motion for each belt.', keywords: 'asteroids particles rings' }),
  e('nebulae', 'graphics', 'Nebulae', 'Catalogued nebula volumes and planetary-nebula interiors in the Galactic sky. The Nebulae panel can still evaluate the catalogue on request.',
    { cost: 'Performance cost: builds and bakes nebula layers into the sky (GPU memory and bake time).', keywords: 'catalogue EDAstro sky planetary' }),
  e('journal-folder', 'data', 'Elite Dangerous journal folder', 'Where Orbitographer reads your Elite Dangerous journals, with detected Steam and Proton folders.', { keywords: 'journals steam proton path connection' }),
  e('database-folder', 'data', 'Database storage folder', 'Where your exploration catalogue is stored. Moving it keeps the original for recovery.', { keywords: 'catalog catalogue sqlite path migrate connection' }),
  e('material-cache', 'data', 'Material cache', 'Saves generated textures separately from your exploration data. You can change the folder and capacity, or clear it, at any time.', { keywords: 'textures cache capacity clear GiB' }),
  e('community-data', 'community', 'Use community data (Spansh)', 'When on, Orbitographer asks Spansh once for a system you open if your journals are missing details, then keeps the answer. Off: Orbitographer never connects to the internet.', { keywords: 'spansh network internet opt-in online import storage limit' }),
  e('about-app', 'about', 'About Orbitographer', 'Application version, public repository, Discord and email links.', { keywords: 'version github discord email support' }),
  e('about-credits', 'about', 'Credits and third-party notices', 'EDAstro, CMDR Orvidius and CMDR Marx; Spansh; Fab and Quixel materials; Elite Dangerous disclaimer.', { keywords: 'licence license notices EDAstro Spansh Quixel Fab Frontier' })
]);

const norm = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/**
 * Entries whose name, tooltip text, keywords or category title contain EVERY
 * word of `query`. Name matches rank first, then tooltip/keyword matches, each
 * keeping panel order. An empty query matches nothing (the panel then shows
 * the active category instead).
 */
export function searchSettings(query: string, entries: readonly SettingEntry[] = SETTING_ENTRIES): SettingEntry[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const ranked: { entry: SettingEntry; rank: number; order: number }[] = [];
  entries.forEach((entry, order) => {
    const label = norm(entry.label);
    const rest = norm([entry.tip, entry.cost ?? '', entry.keywords ?? '', CATEGORY_TITLES[entry.category]].join(' '));
    if (!words.every(word => label.includes(word) || rest.includes(word))) return;
    ranked.push({ entry, rank: words.every(word => label.includes(word)) ? 0 : 1, order });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.order - b.order).map(item => item.entry);
}

/** The categories that own resettable display preferences. */
export const RESETTABLE_CATEGORIES = ['view', 'camera', 'exploration', 'graphics'] as const;
export type ResettableCategory = typeof RESETTABLE_CATEGORIES[number];

export function isResettable(category: SettingsCategory): category is ResettableCategory {
  return (RESETTABLE_CATEGORIES as readonly string[]).includes(category);
}

/**
 * The saved display preferences each category owns. The 3D Orrery / System Map
 * choice (`workspaceView`) and the Overlays (`overlays`) are not Settings
 * panel controls and are never reset from it.
 */
export const RESET_FIELDS: Readonly<Record<ResettableCategory, readonly (keyof ViewPreferences)[]>> = Object.freeze({
  view: ['distanceMode', 'bodySizeMode', 'adaptiveBodyScaling', 'adaptiveStrength', 'planetDisplayMode', 'recordedDataOnly', 'showOrbitLines', 'showBodyLabels', 'showMapBodyLabels', 'interfaceTextSize'],
  camera: ['cameraRotation'],
  exploration: ['autoInspectScans', 'recordBadgeMode'],
  graphics: ['textureQuality', 'skyQuality', 'features', 'atmosphericDetail', 'stellarDetail', 'brownDwarfEnhanced', 'youngStarEnvironment', 'evolvedStarEnvironment',
    'compactStarEffects', 'stellarInteractions', 'skyMode', 'nebulaVisibility', 'nebulaPreviews']
});

/** The default values a reset applies: one category, or every category ('all'). */
export function resetValues(scope: ResettableCategory | 'all'): Partial<ViewPreferences> {
  const fields = scope === 'all' ? RESETTABLE_CATEGORIES.flatMap(category => RESET_FIELDS[category]) : RESET_FIELDS[scope];
  const values: Record<string, unknown> = {};
  for (const key of fields) values[key] = DEFAULT_VIEW_PREFERENCES[key];
  return values as Partial<ViewPreferences>;
}
