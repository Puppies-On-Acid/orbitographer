/** Pure-component equilibrium boundaries used to screen candidate regimes.
 * These curves do not model solution droplets, nucleation, or reactions. */
interface Antoine {
  min: number;
  max: number;
  a: number;
  b: number;
  c: number;
}

const fit = (min: number, max: number, a: number, b: number, c: number): Antoine => ({ min, max, a, b, c });
const curves = {
  methane: [fit(90.99, 189.99, 3.9895, 443.028, -0.49)],
  ammonia: [fit(164, 239.6, 3.18757, 506.713, -80.78), fit(239.6, 371.5, 4.86886, 1113.928, -10.409)],
  carbondioxide: [fit(154.26, 195.89, 6.81228, 1301.679, -3.494)],
  sulphurdioxide: [fit(177.7, 263, 3.48586, 668.225, -72.252), fit(263, 414.9, 4.37798, 966.575, -42.071)],
  nitrogen: [fit(63.14, 126, 3.7362, 264.651, -6.788)],
  oxygen: [fit(54.36, 154.33, 3.9523, 340.024, -4.144)],
  argon: [fit(83.78, 150.72, 3.29555, 215.24, -22.233)]
} as const;

export type Condensable = keyof typeof curves | 'water';
export const CONDENSABLES: readonly Condensable[] = ['water', 'ammonia', 'methane', 'carbondioxide', 'sulphurdioxide', 'nitrogen', 'oxygen', 'argon'];

const sublimation = (temperature: number, anchorK: number, anchorPa: number, enthalpyJMol: number) =>
  anchorPa * Math.exp((enthalpyJMol / 8.314462618) * (1 / anchorK - 1 / temperature));

export function saturationPressurePa(gas: Condensable, temperature: number): number | null {
  if (gas === 'water') {
    if (temperature >= 110 && temperature < 273.16) {
      return Math.exp(9.550426 - 5723.265 / temperature + 3.53068 * Math.log(temperature) - 0.00728332 * temperature);
    }
    if (temperature < 273.16 || temperature >= 647.096 || !Number.isFinite(temperature)) return null;
    const t = 1 - temperature / 647.096;
    return 22_064_000 * Math.exp(647.096 / temperature *
      (-7.85951783 * t + 1.84408259 * t ** 1.5 - 11.7866497 * t ** 3 + 22.6807411 * t ** 3.5 - 15.9618719 * t ** 4 + 1.80122502 * t ** 7.5));
  }
  if (gas === 'methane' && temperature >= 53 && temperature < 90.99) {
    return sublimation(temperature, 90.99, 100_000 * 10 ** (3.9895 - 443.028 / 90.5), 9700);
  }
  if (gas === 'carbondioxide' && temperature >= 110 && temperature < 154.26) {
    return sublimation(temperature, 154.26, 100_000 * 10 ** (6.81228 - 1301.679 / 150.766), 25_200);
  }
  const range = curves[gas].find(({ min, max }) => temperature >= min && temperature <= max);
  if (range) return 100_000 * 10 ** (range.a - range.b / (temperature + range.c));
  // Saturation from the CO₂ triple point to the critical point (Span–Wagner).
  if (gas === 'carbondioxide' && temperature >= 216.592 && temperature < 304.1282) {
    const t = 1 - temperature / 304.1282;
    return 7_377_300 * Math.exp(304.1282 / temperature *
      (-7.0602087 * t + 1.9391218 * t ** 1.5 - 1.6463597 * t * t - 3.2995634 * t ** 4));
  }
  if (gas === 'carbondioxide' && temperature > 195.89 && temperature < 216.592) {
    return sublimation(temperature, 195.89, 100_000 * 10 ** (6.81228 - 1301.679 / 192.396), 25_200);
  }
  return null;
}
