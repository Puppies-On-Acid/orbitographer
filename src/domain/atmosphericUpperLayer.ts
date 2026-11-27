/**
 * Illustrative optically active upper layers. These calculations leave the
 * dilute condensation assessment and all journal inputs intact. Physical
 * cloud altitude is unresolved here, except for the separate permissive
 * steam-parcel screen (which is also only an assumed scenario).
 */
import { numberField } from './types.ts';
import type { RawScan } from './types.ts';
import { saturationPressurePa } from './atmosphericCondensation.ts';
import { multipleScatteringFactor } from './atmosphereOptics.ts';
import type { AtmosphereOptics, Rgb } from './atmosphereOptics.ts';
import type { AtmosphericInterpretation } from './atmosphericInterpretation.ts';

export type UpperFamily = 'carbon dioxide and sulfur' | 'ammonia condensate' | 'sulfur-rich aerosol' | 'silicate condensate'
  | 'iron-bearing particles' | 'mixed mineral and volatile aerosol' | 'hydrocarbon aerosol' | 'lofted water droplets';
interface UpperStyle {
  label: string;
  /** Representative aerosol tau at the approximate gas photosphere. */
  tau: number;
  heightRatio: number;
  albedo: Rgb;
  g: number;
  stretch: number;
  detail: number;
  contrast: number;
}
const STYLES: Record<UpperFamily, UpperStyle> = {
  'carbon dioxide and sulfur': {
    label: 'Broad aerosol veils in a CO₂ column with a recorded sulfur precursor. The aerosol species and photochemistry are unresolved.',
    tau: .60, heightRatio: 2.15, albedo: [.88, .83, .70], g: .56, stretch: .71, detail: .66, contrast: .53
  },
  'ammonia condensate': {
    label: 'Lofted ammonia-bearing condensate in a cooler upper layer is possible. The recorded surface supersaturation leaves the deep gas state unresolved.',
    tau: .78, heightRatio: 1.85, albedo: [.92, .90, .83], g: .57, stretch: .88, detail: 1.1, contrast: .65
  },
  'sulfur-rich aerosol': {
    label: 'A possible high-altitude sulfur-bearing particle layer. Sulfur chemistry, particle concentration and irradiation are unresolved.',
    tau: .48, heightRatio: 1.95, albedo: [.84, .74, .54], g: .57, stretch: .43, detail: .84, contrast: .49
  },
  'silicate condensate': {
    label: 'Bright mineral-bearing particles supplied by cooling vapour aloft. The reported aggregate silicate composition leaves the mineralogy and condensed phase unresolved.',
    tau: .92, heightRatio: 3.35, albedo: [.92, .88, .80], g: .64, stretch: .25, detail: 1.4, contrast: .53
  },
  'iron-bearing particles': {
    label: 'Patchy, absorbing metal-bearing particles from a possible cooler upper region. The recorded deep column gives limited information about iron phase or speciation.',
    tau: 1.05, heightRatio: 4.25, albedo: [.54, .43, .34], g: .52, stretch: .17, detail: 1.63, contrast: .66
  },
  'mixed mineral and volatile aerosol': {
    label: 'A patchy mineral-bearing upper layer in a mixed vapour column. Recorded volatiles can influence gas absorption; their condensation and any reactions are unresolved.',
    tau: .82, heightRatio: 2.9, albedo: [.82, .76, .67], g: .58, stretch: .46, detail: .94, contrast: .60
  },
  'hydrocarbon aerosol': {
    label: 'A possible extended hydrocarbon haze in a methane and nitrogen column under suitable irradiation. Its photochemistry and abundance are unresolved.',
    tau: .39, heightRatio: 2.8, albedo: [.80, .66, .47], g: .56, stretch: .29, detail: .7, contrast: .40
  },
  'lofted water droplets': {
    label: 'A freely cooling steam parcel can reach water saturation at low pressure in an extended atmosphere. Lofted droplets are illustrated with unresolved abundance and cloud height.',
    tau: .70, heightRatio: 1.52, albedo: [.98, .98, .97], g: .57, stretch: .39, detail: .85, contrast: .45
  }
};

function extendedSteam(science: AtmosphericInterpretation, scan: RawScan) {
  const pressure = numberField(scan, 'SurfacePressure'), temperature = numberField(scan, 'SurfaceTemperature');
  const radius = numberField(scan, 'Radius');
  if (science.layer || !science.scaleHeightM || !pressure || !temperature || !radius || radius <= 0
    || pressure > 2e5 || pressure < 1e4 || temperature < 430 || temperature > 650
    || (science.knownPercentages.water ?? 0) < 85) return false;
  // T–P trajectory for an illustrative freely expanding steam parcel,
  // integrated in spherical gravity. The core condensation screen still
  // owns the stricter near-surface radius domain and measured-field checks.
  const slope = .23;
  let undersaturated = false;
  for (let x = 0; x <= 5; x += .1) {
    const flatHeight = science.scaleHeightM * -Math.expm1(-slope * x) / slope;
    if (flatHeight >= radius / 3) break; // z/R <= 1/2 in spherical gravity
    const partial = pressure * Math.exp(-x) * (science.knownPercentages.water! / 100);
    const saturation = saturationPressurePa('water', temperature * Math.exp(-slope * x));
    if (!saturation) continue;
    if (partial < saturation) undersaturated = true;
    else if (undersaturated && flatHeight > .10 * radius) return true;
  }
  return false;
}

function styleFor(science: AtmosphericInterpretation, scan: RawScan): UpperFamily | null {
  if (extendedSteam(science, scan)) return 'lofted water droplets';
  if (science.eligibility !== 'outside-model' && science.eligibility !== 'unresolved') return null;
  const percent = (species: string) => science.knownPercentages[species] ?? 0;
  const temperature = numberField(scan, 'SurfaceTemperature');
  if (!temperature || science.unknownPercent === null || science.unknownPercent > 10 || !science.scaleHeightM) return null;
  if (temperature >= 1450 && temperature <= 7000 && percent('iron') >= 40) return 'iron-bearing particles';
  if (temperature >= 1450 && temperature <= 7000 && percent('silicates') >= 25) {
    return percent('water') + percent('carbondioxide') >= 12 ? 'mixed mineral and volatile aerosol' : 'silicate condensate';
  }
  if (percent('ammonia') >= 40 && temperature >= 160 && temperature <= 440) return 'ammonia condensate';
  if (percent('sulphurdioxide') >= 12 && temperature >= 170 && temperature <= 1300) return 'sulfur-rich aerosol';
  if (percent('carbondioxide') >= 65 && percent('sulphurdioxide') >= .3 && temperature < 1800) return 'carbon dioxide and sulfur';
  if (science.haze?.family === 'hydrocarbon') return 'hydrocarbon aerosol';
  return null;
}

const TOP_LIMIT = .4;
const TOP_TANGENT_DEPTH = .001;
/** Radius at which the representative grazing column is optically thin. */
const tangentDepth = (tau: number, h: number, z: number) =>
  tau * Math.sqrt(2 * Math.PI * (1 + z) / h) * Math.exp(-z / h);

/** Compress display geometry only as needed for an optically thin far boundary. */
function safeHeight(tau: number, desired: number) {
  if (tangentDepth(tau, desired, TOP_LIMIT) <= TOP_TANGENT_DEPTH) return desired;
  let low = 0, high = desired;
  for (let i = 0; i < 36; i++) {
    const mid = (low + high) * .5;
    if (tangentDepth(tau, mid, TOP_LIMIT) > TOP_TANGENT_DEPTH) high = mid;
    else low = mid;
  }
  return low;
}

function upperRadius(tau: number, h: number) {
  let low = 0, high = TOP_LIMIT;
  for (let i = 0; i < 28; i++) {
    const mid = (low + high) * .5;
    if (tangentDepth(tau, h, mid) > TOP_TANGENT_DEPTH) low = mid;
    else high = mid;
  }
  return high;
}

/** Layer column and scattering scenario. The gas optical coefficients are shared
 * by reference with the recorded-column model and the fit height stays explicit. */
export function upperAtmosphere(optics: AtmosphereOptics, science: AtmosphericInterpretation, scan: RawScan) {
  const peak = Math.max(...optics.rayleighTau.map((tau, c) => tau + optics.absorptionTau[c]));
  const family = styleFor(science, scan);
  if (peak < 32 && family !== 'lofted water droplets') return null;
  const style = family ? STYLES[family] : null;
  const height = safeHeight(peak, optics.displayScaleHeight);
  const referenceZ = height * Math.log1p(optics.rayleighTau[1] + optics.absorptionTau[1]);
  const baseTau = style ? Math.min(24, style.tau * Math.exp(referenceZ / (height * style.heightRatio))) : optics.hazeTau[1];
  const hazeTau: Rgb = style ? [baseTau * .94, baseTau, baseTau * 1.065] : optics.hazeTau;
  const hazeHeight = safeHeight(Math.max(...hazeTau), style ? height * style.heightRatio : optics.hazeScaleHeight);
  const albedo = style?.albedo ?? optics.hazeAlbedo, g = style?.g ?? optics.hazeG;
  const gasFactor = Math.exp(-referenceZ / height), aerosolFactor = Math.exp(-referenceZ / hazeHeight);
  const multiple = (c: number) => {
    const gas = optics.rayleighTau[c] * gasFactor;
    const absorption = optics.absorptionTau[c] * gasFactor;
    const aerosol = hazeTau[c] * aerosolFactor;
    const scatter = gas + aerosol * albedo[c], extinct = gas + absorption + aerosol;
    const vertical = optics.rayleighTau[c] + optics.absorptionTau[c] + hazeTau[c];
    // Use the source region to get albedo and mean angle. Use the vertical
    // column to bound the number of scatterings in the diffuse reservoir.
    const meanG = scatter > 0 ? aerosol * albedo[c] * g / scatter : 0;
    return multipleScatteringFactor(vertical * (scatter / Math.max(extinct, 1e-30)), vertical, meanG);
  };
  const refined: AtmosphereOptics = {
    ...optics, transport: 'dense', displayScaleHeight: height, hazeScaleHeight: hazeHeight,
    hazeTau, hazeAlbedo: albedo, hazeG: g, hazeLabel: family ?? optics.hazeLabel,
    multipleScattering: [multiple(0), multiple(1), multiple(2)],
    topAltitude: Math.max(upperRadius(peak, height), upperRadius(Math.max(...hazeTau), hazeHeight), Math.min(TOP_LIMIT, 6 * height))
  };
  return { optics: refined, appearance: family && style ? {
    family, explanation: style.label, modulation: style.contrast, order: style.detail, flow: style.stretch
  } : null };
}
