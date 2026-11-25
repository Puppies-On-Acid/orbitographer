import type { BodyRecord, RawScan, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for the M3 Priority 4 terrestrial review
 * (`?terrestrial-review=1`). NOT journal observations: never in the SQLite
 * catalogue or the system picker. One Sun-like star lights forty-three worlds
 * covering Earth-like, Water and Ammonia environmental variations, the
 * shared library's recorded-condition overlays on earlier classes (with an
 * unchanged control), the pre-M6 Stage 1 volcanism cases (50-58) and the
 * Stage 3 geology, composition and control cases (60-77). Address above 2^53 on purpose (decimal text identity).
 */
const RSUN = 695_700_000, AU = 149_597_870_700, GM_SUN = 1.32712440018e20;
const EPOCH = '2026-11-18T00:00:00Z';
export const TERRESTRIAL_REVIEW_ADDRESS = '9007199254799101';

function world(id: number, label: string, axisAu: number, scan: RawScan): BodyRecord {
  const axis = axisAu * AU;
  return { id, name: 'Verdure Test ' + label, kind: 'Planet', scan: {
    BodyID: id, Radius: 6.1e6, RotationPeriod: 86400 + id * 3600, AxialTilt: 0.41, TidalLock: false,
    Parents: [{ Star: 1 }], SemiMajorAxis: axis, OrbitalPeriod: 2 * Math.PI * Math.sqrt(axis ** 3 / GM_SUN),
    Eccentricity: 0.02, OrbitalInclination: 1 + (id % 5), Periapsis: id * 23 % 360, AscendingNode: id * 41 % 360,
    MeanAnomaly: id * 67 % 360, timestamp: EPOCH, ...scan } };
}
const elw = (T: number, P: number, extra: RawScan = {}): RawScan => ({ PlanetClass: 'Earthlike body', SurfaceTemperature: T, SurfacePressure: P,
  Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike', SurfaceGravity: 9.8, Volcanism: '', Landable: false, ...extra });
const ww = (T: number, P: number, atmosphere: string, type: string, extra: RawScan = {}): RawScan => ({ PlanetClass: 'Water world', SurfaceTemperature: T,
  SurfacePressure: P, Atmosphere: atmosphere, AtmosphereType: type, SurfaceGravity: 9.6, Volcanism: '', Landable: false, ...extra });
const aw = (T: number, P: number | null, extra: RawScan = {}): RawScan => ({ PlanetClass: 'Ammonia world', SurfaceTemperature: T,
  ...(P === null ? {} : { SurfacePressure: P }), Atmosphere: 'Ammonia atmosphere', AtmosphereType: 'Ammonia', SurfaceGravity: 8.4, Volcanism: '', Landable: false, ...extra });

/** [BodyID, caption, optional library override (false = approved composite only),
 * optional display time offset in hours (shows another hemisphere; viewing only)]. */
export interface TerrestrialReviewGroup { key: string; label: string; description: string; bodies: [number, string, (boolean | undefined)?, number?][] }

export function terrestrialReviewSystem(): SystemSnapshot {
  return { address: TERRESTRIAL_REVIEW_ADDRESS, name: 'Verdure Test · SYNTHETIC', bodies: [
    { id: 1, name: 'Verdure Test A', kind: 'Star', scan: { BodyID: 1, StarType: 'G', Subclass: 2, Luminosity: 'V', Radius: RSUN,
      SurfaceTemperature: 5772, StellarMass: 1, RotationPeriod: 2.2e6, AxialTilt: 0.1, timestamp: EPOCH } },
    world(10, 'ELW temperate', 1.0, elw(288, 101325)),
    world(11, 'ELW temperate twin', 1.05, elw(288, 101325)),
    world(12, 'ELW cold', 1.3, elw(262, 80000, { SurfaceGravity: 7.2 })),
    world(13, 'ELW warm volcanic', 0.85, elw(312, 160000, { SurfaceGravity: 11.5, Volcanism: 'minor rocky magma volcanism' })),
    world(20, 'WW CO2 292 K', 1.1, ww(292, 180000, 'Carbon dioxide atmosphere', 'CarbonDioxide')),
    world(21, 'WW frozen 248 K', 1.6, ww(248, 90000, 'Nitrogen atmosphere', 'Nitrogen')),
    world(22, 'WW volcanic islands', 0.95, ww(300, 140000, 'Nitrogen atmosphere', 'Nitrogen', { Volcanism: 'major rocky magma volcanism' })),
    world(23, 'WW airless', 1.2, ww(285, 0, 'No atmosphere', 'None')),
    world(30, 'AW liquid NH3', 2.2, aw(225, 400000)),
    world(31, 'AW frost', 3.0, aw(182, 200000)),
    world(32, 'AW pressure unknown', 2.0, aw(250, null, { Volcanism: 'minor ammonia magma volcanism' })),
    world(33, 'AW dry', 1.4, aw(290, 150000)),
    world(40, 'Rocky 110 K frost', 4.0, { PlanetClass: 'Rocky body', SurfaceTemperature: 110, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.4e6 }),
    world(41, 'HMC CO2 sediment', 0.6, { PlanetClass: 'High metal content body', SurfaceTemperature: 420, SurfacePressure: 30000, Atmosphere: 'Thin carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Landable: false, Volcanism: '', Radius: 4.1e6 }),
    world(42, 'Icy N2 tholin', 6.0, { PlanetClass: 'Icy body', SurfaceTemperature: 85, SurfacePressure: 2000, Atmosphere: 'Thin nitrogen atmosphere', AtmosphereType: 'Nitrogen', Landable: true, Volcanism: 'minor nitrogen magma volcanism', Radius: 2.0e6 }),
    world(43, 'Rocky control', 0.7, { PlanetClass: 'Rocky body', SurfaceTemperature: 330, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.6e6 }),
    // Pre-M6 Stage 1 volcanism (all airless, recorded temperatures; synthetic).
    world(50, 'HMC minor SiO2 vapour geysers', 0.5, { PlanetClass: 'High metal content body', SurfaceTemperature: 400, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'minor silicate vapour geysers volcanism', Radius: 3.2e6 }),
    world(51, 'HMC major SiO2 vapour geysers', 0.52, { PlanetClass: 'High metal content body', SurfaceTemperature: 400, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major silicate vapour geysers volcanism', Radius: 3.2e6 }),
    world(52, 'Rocky major rocky magma', 0.66, { PlanetClass: 'Rocky body', SurfaceTemperature: 350, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major rocky magma volcanism', Radius: 2.5e6 }),
    world(53, 'Metal-rich metallic magma', 0.3, { PlanetClass: 'Metal rich body', SurfaceTemperature: 600, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'metallic magma volcanism', Radius: 2.2e6 }),
    world(54, 'Icy water geysers 90 K', 9.0, { PlanetClass: 'Icy body', SurfaceTemperature: 90, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major water geysers volcanism', Radius: 2.1e6 }),
    world(55, 'Icy water geysers 125 K', 5.0, { PlanetClass: 'Icy body', SurfaceTemperature: 125, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'water geysers volcanism', Radius: 2.1e6 }),
    world(56, 'Rocky water magma 300 K', 0.68, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'minor water magma volcanism', Radius: 2.4e6 }),
    world(57, 'Icy CO2 geysers 55 K', 30.0, { PlanetClass: 'Icy body', SurfaceTemperature: 55, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'minor carbon dioxide geysers volcanism', Radius: 2.0e6 }),
    world(58, 'Rocky unrecognised', 0.72, { PlanetClass: 'Rocky body', SurfaceTemperature: 320, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major quartz geysers volcanism', Radius: 2.4e6 }),
    // Pre-M6 Stage 3 geology, composition and controls (synthetic).
    world(60, 'Rocky major rocky magma', 0.6, { PlanetClass: 'Rocky body', SurfaceTemperature: 350, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major rocky magma volcanism', Radius: 2.6e6 }),
    world(61, 'HMC minor rocky magma', 0.45, { PlanetClass: 'High metal content body', SurfaceTemperature: 500, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'minor rocky magma volcanism', Radius: 3.4e6 }),
    world(62, 'Metal-rich major metallic magma', 0.25, { PlanetClass: 'Metal rich body', SurfaceTemperature: 900, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major metallic magma volcanism', Radius: 2.3e6 }),
    world(63, 'Rocky rocky magma + SO2', 0.5, { PlanetClass: 'Rocky body', SurfaceTemperature: 420, SurfacePressure: 2000, Atmosphere: 'Thin sulfur dioxide atmosphere', AtmosphereType: 'SulphurDioxide', Landable: true, Volcanism: 'rocky magma volcanism', Radius: 2.7e6 }),
    world(64, 'Icy major water geysers 90 K', 9.5, { PlanetClass: 'Icy body', SurfaceTemperature: 90, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major water geysers volcanism', Radius: 2.2e6 }),
    world(65, 'Icy major water magma 100 K', 8.0, { PlanetClass: 'Icy body', SurfaceTemperature: 100, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major water magma volcanism', Radius: 2.4e6 }),
    world(66, 'Rocky-Ice water magma 140 K', 4.5, { PlanetClass: 'Rocky ice body', SurfaceTemperature: 140, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'water magma volcanism', Radius: 2.5e6 }),
    world(67, 'Icy N2 magma 40 K under N2', 40.0, { PlanetClass: 'Icy body', SurfaceTemperature: 40, SurfacePressure: 10, Atmosphere: 'Thin nitrogen atmosphere', AtmosphereType: 'Nitrogen', Landable: true, Volcanism: 'minor nitrogen magma volcanism', Radius: 1.9e6 }),
    world(68, 'HMC CO2 220 K oxidised', 1.6, { PlanetClass: 'High metal content body', SurfaceTemperature: 220, SurfacePressure: 800, Atmosphere: 'Thin carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Landable: true, Volcanism: '', Radius: 3.6e6 }),
    world(69, 'Rocky O2 260 K oxidised', 1.3, { PlanetClass: 'Rocky body', SurfaceTemperature: 260, SurfacePressure: 3000, Atmosphere: 'Thin oxygen atmosphere', AtmosphereType: 'Oxygen', Landable: true, Volcanism: '', Radius: 2.8e6 }),
    world(70, 'HMC major SiO2 vapour vents', 0.55, { PlanetClass: 'High metal content body', SurfaceTemperature: 420, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major silicate vapour geysers volcanism', Radius: 3.3e6 }),
    world(71, 'Rocky SiO2 vapour vents + SO2', 0.5, { PlanetClass: 'Rocky body', SurfaceTemperature: 410, SurfacePressure: 500, Atmosphere: 'Thin sulfur dioxide atmosphere', AtmosphereType: 'SulphurDioxide', Landable: true, Volcanism: 'silicate vapour geysers volcanism', Radius: 2.6e6 }),
    world(72, 'HMC metal-poor 27%', 0.7, { PlanetClass: 'High metal content body', SurfaceTemperature: 300, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 3.4e6, Composition: { Ice: 0, Rock: 0.73, Metal: 0.27 } }),
    world(73, 'HMC metal-rich 39%', 0.72, { PlanetClass: 'High metal content body', SurfaceTemperature: 300, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 3.4e6, Composition: { Ice: 0, Rock: 0.61, Metal: 0.39 } }),
    world(74, 'Icy ice-rich 99%', 7.0, { PlanetClass: 'Icy body', SurfaceTemperature: 80, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.0e6, Composition: { Ice: 0.99, Rock: 0.01, Metal: 0 } }),
    world(75, 'Rocky-Ice ice-poor 11%', 4.0, { PlanetClass: 'Rocky ice body', SurfaceTemperature: 120, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.3e6, Composition: { Ice: 0.11, Rock: 0.7, Metal: 0.19 } }),
    world(76, 'Rocky median composition', 0.75, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.5e6, Composition: { Ice: 0, Rock: 0.9104, Metal: 0.0896 } }),
    world(77, 'Icy no volcanism 100 K', 6.5, { PlanetClass: 'Icy body', SurfaceTemperature: 100, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.1e6 }),
    // Pre-M6 Stage 4 impact craters (SYNTHETIC analogues; gravity in m/s² as the journal records it).
    world(80, 'Moon-like airless rock', 1.1, { PlanetClass: 'Rocky body', SurfaceTemperature: 250, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 1.737e6, SurfaceGravity: 1.62 }),
    world(81, 'Mercury-like airless HMC', 0.4, { PlanetClass: 'High metal content body', SurfaceTemperature: 440, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.44e6, SurfaceGravity: 3.7 }),
    world(82, 'Small airless body 400 km', 2.4, { PlanetClass: 'Rocky body', SurfaceTemperature: 180, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 4.0e5, SurfaceGravity: 0.28 }),
    world(83, 'Ganymede-like ice 110 K', 5.2, { PlanetClass: 'Icy body', SurfaceTemperature: 110, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.634e6, SurfaceGravity: 1.43 }),
    world(84, 'Callisto-like ice 134 K', 5.4, { PlanetClass: 'Icy body', SurfaceTemperature: 134, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: '', Radius: 2.41e6, SurfaceGravity: 1.24 }),
    world(85, 'Europa-like resurfaced ice', 5.0, { PlanetClass: 'Rocky ice body', SurfaceTemperature: 102, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major water magma volcanism', Radius: 1.561e6, SurfaceGravity: 1.31 }),
    world(86, 'Mars-like thin CO2 atmosphere', 1.5, { PlanetClass: 'Rocky body', SurfaceTemperature: 210, SurfacePressure: 600, Atmosphere: 'Thin carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Landable: true, Volcanism: '', Radius: 3.39e6, SurfaceGravity: 3.71 }),
    world(87, 'Thick CO2 atmosphere 9 MPa', 0.7, { PlanetClass: 'Rocky body', SurfaceTemperature: 735, SurfacePressure: 9.2e6, Atmosphere: 'Hot thick carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Landable: false, Volcanism: '', Radius: 6.05e6, SurfaceGravity: 8.87 }),
    world(88, 'Moon-like + major rocky magma', 1.15, { PlanetClass: 'Rocky body', SurfaceTemperature: 260, Atmosphere: '', AtmosphereType: 'None', Landable: true, Volcanism: 'major rocky magma volcanism', Radius: 1.737e6, SurfaceGravity: 1.62 }),
  ] };
}

export const TERRESTRIAL_REVIEW_GROUPS: readonly TerrestrialReviewGroup[] = [
  { key: 'earth', label: 'Earth-like', description: 'Temperate 288 K (two BodyIDs: same conditions, different illustrative geography), cold 262 K, warm 312 K with recorded rocky volcanism.',
    bodies: [[10, 'ELW 288 K'], [11, 'ELW 288 K (twin ID)'], [12, 'ELW 262 K'], [13, 'ELW 312 K volcanic']] },
  { key: 'water', label: 'Water', description: 'CO₂ 292 K open ocean; 248 K mean below freezing (ice-covered); recorded rocky magma (island chains); recorded AIRLESS 285 K = contradictory record: no stable liquid, illustrative frozen crust, no clouds or limb.',
    bodies: [[20, 'WW CO₂ 292 K'], [21, 'WW 248 K frozen'], [22, 'WW volcanic islands'], [23, 'WW airless (contradictory)']] },
  { key: 'ammonia', label: 'Ammonia', description: 'Recorded phase states: LIQUID seas (225 K / 4 atm); FROZEN plains (182 K, below the 195.4 K triple point everywhere); UNKNOWN (pressure not recorded: neutral basin floors, no liquid or salt claimed); DRY (290 K / 1.5 atm would boil: evaporite pans).',
    // Shown half a rotation (27 h of 54 h) later: at the review epoch its sea-poor
    // hemisphere faces the lit camera. A viewing choice only; the bake is unchanged.
    bodies: [[30, 'AW liquid 225 K 4 atm (+27 h)', undefined, 27], [31, 'AW frozen 182 K'], [32, 'AW P unknown'], [33, 'AW dry 290 K 1.5 atm']] },
  { key: 'shared', label: 'Shared library on earlier classes', description: 'Approved 2K composites + recorded-condition overlays: cold-trap frost (Rocky 110 K), atmosphere-borne sediment (HMC, CO₂; since Stage 3 also an oxidised crust from the recorded CO₂ atmosphere), tholin sediment + nitrogen magma at 85 K, above the 63 K N₂ triple point, so resurfacing and no frost (Icy), unchanged control (Rocky 330 K airless).',
    bodies: [[40, 'Rocky 110 K frost'], [41, 'HMC CO₂ sediment + oxidised crust'], [42, 'Icy N₂ tholin + resurfacing'], [43, 'Rocky control']] },
  { key: 'legacy', label: 'Legacy before / after', description: 'Same bodies, same composite: approved 2K art alone (library disabled) beside the recorded-condition overlay. Overlays must stay restrained.',
    bodies: [[40, 'Rocky 110 K — approved', false], [40, 'Rocky 110 K — + frost', true], [42, 'Icy N₂ — approved', false], [42, 'Icy N₂ — + tholin/resurfacing', true]] },
  { key: 'volcanism', label: 'Volcanism: silicate', description: 'Stage 1. Silicate vapour GEYSERS are small pale vent deposits, never lava (minor 0.6x vs major 1.4x extent); rocky and metallic MAGMA keep dark solidified volcanic rock. Extents and placement are illustrative.',
    bodies: [[50, 'HMC minor SiO₂ vapour geysers'], [51, 'HMC major SiO₂ vapour geysers'], [52, 'Rocky major rocky magma'], [53, 'Metal-rich metallic magma']] },
  { key: 'volatiles', label: 'Volcanism: volatiles', description: 'Stage 1. Water geysers bright only where water ice persists (90 K airless stable; 125 K uncertain = sparse, muted); water magma at 300 K = smoothed resurfacing, no frost; CO₂ geysers at 55 K airless stable.',
    bodies: [[54, 'Icy water geysers 90 K'], [55, 'Icy water geysers 125 K'], [56, 'Rocky water magma 300 K'], [57, 'Icy CO₂ geysers 55 K']] },
  { key: 'volcanism-controls', label: 'Volcanism: controls', description: 'Stage 1. An unrecognised volcanism string draws nothing (never lava or frost); bodies without recorded volcanism are unchanged from terrestrial-p4-1, except that Stage 3 adds an oxidised crust to the HMC CO₂ body (recorded oxidising atmosphere).',
    bodies: [[58, 'Rocky unrecognised string'], [43, 'Rocky control (no volcanism)'], [40, 'Rocky 110 K cold-trap frost'], [41, 'HMC CO₂ sediment + oxidised crust']] },
  { key: 'geology-magma', label: 'Geology: magma', description: 'Stage 3. Recorded rocky/silicate/metallic MAGMA: embayed dark mafic plains (older flood lavas with partly mantled flow lobes) and young fissure-fed flow fields of overlapping lobes running downslope, with lobate fronts, pressure ridges and age shading (Lava Flow / Rippled Lava, anti-tiled); a darker, smoother tephra mantle near the vents for rocky/silicate magma (Fine Lava Sand); metallic flows darker, smoother, broader and without tephra; sparse sulphur-bearing alteration (Sulphur Rock) ONLY with a recorded SO2 atmosphere. Province count from recorded intensity; flow directions, placement and extents illustrative; solidified rock, nothing is erupting.',
    bodies: [[60, 'Rocky major rocky magma'], [61, 'HMC minor rocky magma'], [62, 'Metal-rich major metallic magma'], [63, 'Rocky rocky magma + SO\u2082 atm']] },
  { key: 'geology-ice', label: 'Geology: ice', description: 'Stage 3. Icy / Rocky-Ice worlds with recorded volatile volcanism below 273 K: irregular branching lineament networks seeded per body (cryomagma: single and double ridges, cycloidal chains, cross-cutting troughs, partly buried by smooth Frozen Lake plains; geysers: a few long unequal fissures with raised flanks cutting older ridges). Widths, spacing, orientation and relief vary by region; frost deposits stay phase-gated (Stage 1).',
    bodies: [[64, 'Icy water geysers 90 K'], [65, 'Icy water magma 100 K'], [66, 'Rocky-Ice water magma 140 K'], [67, 'Icy N\u2082 magma 40 K, N\u2082 atm']] },
  { key: 'geology-crust', label: 'Geology: crust & vents', description: 'Stage 3. Oxidised crust (authored rust palette over Desert Outback structure, anti-tiled) only with a recorded oxidising atmosphere over rock below 500 K; silicate vapour GEYSERS stay pale vent deposits clustered in vent fields: never lava, ash or sulphur, even with a recorded SO2 atmosphere.',
    bodies: [[68, 'HMC CO\u2082 220 K oxidised'], [69, 'Rocky O\u2082 260 K oxidised'], [70, 'HMC major SiO\u2082 vapour vents'], [71, 'Rocky SiO\u2082 vents + SO\u2082 atm']] },
  { key: 'composition', label: 'Composition (Option A)', description: 'Stage 3. Seed-chosen approved composites with a bounded albedo/roughness factor from the RECORDED metal or ice fraction within its class (no bake; Materials[] not used): metal-poor slightly lighter, metal-rich darker and smoother, ice-rich brighter, ice-poor dimmer.',
    bodies: [[72, 'HMC metal 27% (lighter)'], [73, 'HMC metal 39% (darker)'], [74, 'Icy ice 99% (brighter)'], [75, 'Rocky-Ice ice 11% (dimmer)']] },
  { key: 'classes-a', label: 'Eight classes A', description: 'All eight terrestrial classes (1/2): Earth-like with rocky magma, Water world with rocky-magma islands, Ammonia world (liquid), Rocky with major rocky magma.',
    bodies: [[13, 'Earth-like (volcanic)'], [22, 'Water (volcanic islands)'], [30, 'Ammonia (liquid NH\u2083)', undefined, 27], [60, 'Rocky (magma provinces)']] },
  { key: 'classes-b', label: 'Eight classes B', description: 'All eight terrestrial classes (2/2): Rocky-Ice and Icy ice tectonics, HMC oxidised crust, Metal-rich metallic magma.',
    bodies: [[66, 'Rocky-Ice (cryomagma)'], [65, 'Icy (cryomagma)'], [68, 'HMC (oxidised crust)'], [62, 'Metal-rich (metallic magma)']] },
  { key: 'craters-rock', label: 'Craters: rock', description: 'Stage 4 (SYNTHETIC analogues). Impact craters from recorded radius and gravity: simple bowls below D_t = 16 km × (1.62/g), complex craters with terraces and central peaks, peak-ring and rare multi-ring basins, lobate brecciated ejecta, a few fresh rayed craters with secondary chains; older craters degraded and overprinted. Locations, sizes and ages illustrative; relief exaggerated ×3.5 for legibility.',
    bodies: [[80, 'Moon-like (1.62 m/s²)'], [81, 'Mercury-like HMC (3.7 m/s²)'], [82, 'Small body 400 km (simple bowls)'], [43, 'Rocky control (class gravity assumed)']] },
  { key: 'craters-ice', label: 'Craters: ice & history', description: 'Stage 4. Icy craters (D_t ≈ 3 km × (1.31/g)): central pits, relaxed large craters and flat palimpsests (warmer ice relaxes more), multi-ring structures; recorded water magma resurfaces the crust (crater-poor, lineaments and smooth plains cut or bury craters); recorded rocky magma floods craters (ghost rims) inside the mafic provinces.',
    bodies: [[83, 'Ganymede-like 110 K'], [84, 'Callisto-like 134 K'], [85, 'Europa-like resurfaced'], [88, 'Moon-like + major magma']] },
  { key: 'craters-atmosphere', label: 'Craters: atmospheres & controls', description: 'Stage 4. A recorded thin atmosphere degrades craters (fewer, softer); a thick one screens small impactors and erases most craters; Earth-like, Water and Ammonia worlds draw no craters (recorded oceans and active atmospheres erase them).',
    bodies: [[86, 'Mars-like 600 Pa CO₂'], [87, 'Thick CO₂ 9 MPa'], [10, 'ELW control (no craters)'], [20, 'Water control (no craters)']] },
  { key: 'stage3-controls', label: 'Stage 3 controls', description: 'Expected UNCHANGED by Stage 3: no volcanism, no oxidising atmosphere, median composition (Rocky 300 K), Icy 100 K without volcanism, Rocky 110 K cold-trap frost, Rocky 330 K control.',
    bodies: [[76, 'Rocky median composition'], [77, 'Icy no volcanism 100 K'], [40, 'Rocky 110 K cold-trap frost'], [43, 'Rocky control']] }
];
