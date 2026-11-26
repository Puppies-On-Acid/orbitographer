/**
 * EXAG body-size de-crowding (pre-M6 Stage 4; display only).
 *
 * EXAG sizes are an illustrative visibility curve (`exaggeratedRadius`), while
 * orbits keep their measured geometry (LOG: `mapParentOffset`; REAL distance:
 * metres / metres-per-unit). A moon a few hundred thousand km from a giant is
 * therefore drawn INSIDE the giant's exaggerated sphere at REAL distance, and
 * can touch it in LOG. This module limits each body's EXAG radius by the
 * displayed clearance of its recorded orbits, so spheres keep a visible gap at
 * every simulation time. It never moves a body, never changes an orbit, and
 * at REAL distance never shrinks a body below its REAL-size radius.
 *
 * Clearances use the closest recorded geometry, so they hold at all times:
 * - host and child (HARD): child periapsis, so a moon is never drawn inside
 *   its parent (flat EXAG rings are not part of the envelope; real moons do
 *   orbit within ring systems);
 * - barycentric pair (HARD): the sum of both periapses (the bodies sit on
 *   opposite sides of the barycentre);
 * - satellites of one planet, and >2 bodies around a barycentre (SOFT): the
 *   radial gap between their orbit annuli (apoapsis of the inner, periapsis
 *   of the outer), each annulus widened by the displayed reach of that
 *   satellite's own sub-satellites, so a moon's submoon counts too. LOG packs
 *   a planet's moons into a narrow annulus, so a hard rule would shrink moons
 *   to specks; this one never shrinks a body below SIBLING_FLOOR of its curve
 *   size (partial passes at conjunction are tolerated) EXCEPT that a radius
 *   never exceeds EXAG_GAP_FRACTION of the gap: at conjunction a neighbour
 *   may graze it, but no satellite (or submoon) centre is ever drawn inside
 *   another satellite. Crossing annuli are left as is.
 * Planets around a star are only constrained against that star, keeping the
 * approved LOG overview sizes.
 *
 * Each constraint allows the two spheres to fill at most EXAG_GAP_FRACTION of
 * the clearance; a body takes the smallest scale any of its constraints
 * allows (no iteration needed). Host/child budgets keep up to CHILD_SHARE for
 * the child; other pairs scale both bodies by one factor.
 */
import { bodyRadiusInScene, type DistanceMode } from './displayScale.ts';
import { mapParentOffset, type SystemDisplayScaleContext } from './visualScaleV2.ts';
import { isMoonBody } from './bodyKnowledge.ts';
import type { BodyNode, BodyTree } from './types.ts';

/** Largest share of a clearance two EXAG spheres may occupy together. */
export const EXAG_GAP_FRACTION = 0.8;
/** Display-only version: bump if the clearance rules change. */
export const EXAG_SPACING_VERSION = 'exag-spacing-2';
/** In a host/child clearance the child keeps up to this share of it. */
export const CHILD_SHARE = 0.35;
/** Satellite-neighbour clearance never shrinks a body below this share of its EXAG curve size. */
export const SIBLING_FLOOR = 0.4;

const radiusOf = (node: BodyNode) => {
  const r = node.scan.Radius;
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : null;
};
type SizedNode = BodyNode & { kind: 'Star' | 'Planet' };
const sized = (node: BodyNode | undefined): node is SizedNode => !!node && (node.kind === 'Star' || node.kind === 'Planet');

/** The EXAG radius of every star/planet, limited by its orbital clearances. */
export function exaggeratedSpacingRadii(tree: BodyTree, mode: DistanceMode, metresPerUnit: number, scaleContext: SystemDisplayScaleContext): Map<number, number> {
  const base = new Map<number, number>(), real = new Map<number, number>();
  for (const node of tree.nodes.values()) {
    if (!sized(node)) continue;
    const isMoon = node.kind === 'Planet' && isMoonBody(node, tree.nodes);
    const siblingMoons = isMoon && node.parentId !== null
      ? tree.nodes.get(node.parentId)?.children.filter(id => tree.nodes.get(id)?.kind === 'Planet').length ?? 1 : 1;
    const r = bodyRadiusInScene(radiusOf(node), node.kind, 'exaggerated', metresPerUnit, { isMoon, siblingMoons })!;
    base.set(node.id, r);
    real.set(node.id, bodyRadiusInScene(radiusOf(node), node.kind, 'real', metresPerUnit) ?? 0);
  }
  const shown = (hostId: number, metres: number) => metres <= 0 ? 0
    : mode === 'logarithmic' ? Math.abs(mapParentOffset(hostId, { x: metres, y: 0, z: 0 }, scaleContext).x) : metres / metresPerUnit;
  const scale = new Map<number, number>([...base.keys()].map(id => [id, 1]));
  const limit = (a: number, b: number, clearance: number, floor = 0) => {
    if (!(clearance > 0)) return;
    const s = Math.max(floor, Math.min(1, EXAG_GAP_FRACTION * clearance / (base.get(a)! + base.get(b)!)));
    // The floor never lets one sphere reach the other's centre at conjunction.
    for (const id of [a, b]) scale.set(id, Math.min(scale.get(id)!, s, EXAG_GAP_FRACTION * clearance / base.get(id)!));
  };
  const peri = (hostId: number, k: BodyNode) => shown(hostId, k.orbit.geometry!.semiMajorAxis * (1 - k.orbit.geometry!.eccentricity));
  const apo = (hostId: number, k: BodyNode) => shown(hostId, k.orbit.geometry!.semiMajorAxis * (1 + k.orbit.geometry!.eccentricity));
  // Displayed distance a body's own satellites (recursively) can reach from it.
  const reachMemo = new Map<number, number>();
  const reach = (node: BodyNode): number => {
    if (!reachMemo.has(node.id)) {
      reachMemo.set(node.id, 0); // cycle guard (hierarchies are trees)
      let r = 0;
      for (const id of node.children) {
        const c = tree.nodes.get(id);
        if (sized(c) && c.orbit.geometry) r = Math.max(r, apo(node.id, c) + reach(c));
      }
      reachMemo.set(node.id, r);
    }
    return reachMemo.get(node.id)!;
  };
  for (const host of tree.nodes.values()) {
    const kids = host.children.map(id => tree.nodes.get(id)).filter(sized).filter(k => k.orbit.geometry);
    if (!kids.length) continue;
    const inner = (k: BodyNode) => peri(host.id, k) - reach(k), outer = (k: BodyNode) => apo(host.id, k) + reach(k);
    // Host and child (a barycentre has no sphere): the child keeps up to
    // CHILD_SHARE of the clearance, the host takes the rest (a slightly
    // smaller giant is better than an invisible moon).
    if (sized(host)) for (const k of kids) {
      const budget = EXAG_GAP_FRACTION * peri(host.id, k), h = base.get(host.id)!, c = base.get(k.id)!;
      if (!(budget > 0) || h + c <= budget) continue;
      const child = Math.min(c, Math.max(CHILD_SHARE * budget, budget - h));
      scale.set(k.id, Math.min(scale.get(k.id)!, child / c));
      scale.set(host.id, Math.min(scale.get(host.id)!, Math.max(0, budget - child) / h));
    }
    if (host.kind === 'Barycentre' && kids.length === 2) { limit(kids[0].id, kids[1].id, peri(host.id, kids[0]) + peri(host.id, kids[1])); continue; }
    if (host.kind !== 'Planet' && host.kind !== 'Barycentre') continue;
    // Satellites (or >2 barycentric bodies): radial gap between orbit annuli.
    const sorted = [...kids].sort((a, b) => inner(a) - inner(b));
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const gap = Math.max(inner(sorted[j]) - outer(sorted[i]), inner(sorted[i]) - outer(sorted[j]));
      if (gap > 0) limit(sorted[i].id, sorted[j].id, gap, SIBLING_FLOOR);
    }
  }
  const out = new Map<number, number>();
  // REAL-distance + EXAG has an additional, system-wide perspective problem:
  // a close inner orbit can shrink its host STAR to a fraction of the EXAG
  // curve, while an outer gas giant retains its full EXAG radius and appears
  // much larger than that star. LOG has enough visual separation to avoid it.
  //
  // Co-scale the PLANETARY EXAG radii by the strongest measured stellar
  // clearance reduction. This keeps the star/giant hierarchy recognisable
  // without moving ANY orbital positions or altering REAL body sizes. The
  // secondary star-relative cap handles very small stars even with no inner
  // clearance. Keep the REAL radius as an absolute lower bound, including
  // unusual systems with a planet physically larger than a small star.
  const observedStars = mode === 'linear'
    ? [...base.keys()].filter(id => {
      const node = tree.nodes.get(id);
      return node?.kind === 'Star' && radiusOf(node) !== null;
    }) : [];
  const stellarRatios = observedStars.map(id => {
    const r = base.get(id)!;
    return Math.min(1, Math.max(real.get(id)!, r * scale.get(id)!) / r);
  });
  const planetaryFactor = stellarRatios.length ? Math.min(...stellarRatios) : 1;
  const minShownStar = observedStars.length
    ? Math.min(...observedStars.map(id =>
      Math.max(real.get(id)!, base.get(id)! * scale.get(id)!)))
    : Infinity;
  for (const [id, r] of base) {
    const node = tree.nodes.get(id)!;
    const local = r * scale.get(id)!;
    const visual = mode === 'linear' && node.kind === 'Planet'
      ? Math.min(local * planetaryFactor, 0.55 * minShownStar)
      : local;
    // REAL-size floor only at REAL distance; LOG + REAL is mixed-scale.
    out.set(id, mode === 'linear' ? Math.max(real.get(id)!, visual) : visual);
  }
  return out;
}
