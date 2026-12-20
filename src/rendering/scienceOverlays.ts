import * as THREE from 'three';
import {
  LAGRANGE_NAMES, REFERENCE_DENSITIES, ROCHE_FLUID, ROCHE_RIGID, barycentricPartner, bodyMass, bulkDensity, framePoint,
  hillSphere, pairFrameAt, pairInfluence, recordedMass, rocheLimit, twoBodyPairs, zeroVelocityContours
} from '../domain/gravityZones.ts';
import type { PairInfluence, PotentialContours } from '../domain/gravityZones.ts';
import { HZ_BOUNDARIES, habitableZoneContours, habitableZoneHosts } from '../domain/habitableZones.ts';
import type { HzBoundary, ZoneContour } from '../domain/habitableZones.ts';
import { positionsAt } from '../domain/hierarchy.ts';
import { systemSources } from '../domain/stellarRadiometry.ts';
import { numberField } from '../domain/types.ts';
import type { BodyTree, Vector3 } from '../domain/types.ts';
import type { ScienceOverlays } from '../domain/viewPreferences.ts';

/**
 * Opt-in scientific overlays in the orrery.
 *
 *   Hill sphere + prograde moon guide   around the selected body
 *   Roche limits (rigid, fluid)          around the selected moon's host, for
 *                                        its recorded density (else around the
 *                                        selected body for a reference density)
 *   Roche lobes + zero-velocity curves   for the selected body's barycentric pair
 *   L1-L5 markers                        for the selected body's pair
 *   Habitable-zone bands                 every HZ host of the system (combined,
 *                                        spectrally weighted, moving with the stars)
 *
 * Every radius and point is computed in PHYSICAL metres by the domain and
 * then passed through the same display mapping as orbits (`map`: LOG family
 * mapping or the linear scale), so overlays agree with the drawn orbits.
 * In LOG distance, EXAG size or adaptive scaling this is schematic; in
 * linear distance with real sizes it is to scale. Nothing here changes an
 * orbit, a light or a body. Depth-tested, never depth-writing, not pickable.
 */
export const SCIENCE_OVERLAYS_VERSION = 'science-overlays-1';
/**
 * Draw order: overlays are annotations, drawn after EVERY other transparent
 * scene effect (rings 1.5/3, atmospheres up to ~2.9, volumes, plasma, winds,
 * interaction streams and disks 3-5, young-star walls 6, crossed orbit lines
 * 7). Those effects do not write depth, so anything drawn after an overlay
 * painted over it even when it lay behind it (owner finding 2026-12-17:
 * background rings in front of the overlays). Opaque bodies still hide the
 * overlays through the depth test. `tests/scienceOverlays.test.ts` keeps
 * every scene renderOrder below this value.
 */
export const SCIENCE_OVERLAY_RENDER_ORDER = Object.freeze({ bands: 20, shells: 21, lines: 22, markers: 23 });
/** HZ contour directions per host and the wall-clock refresh interval while time runs. */
export const HZ_CONTOUR_SAMPLES = 72;
export const HZ_REFRESH_MS = 500;

export type OverlayItemState = 'off' | 'drawn' | 'inside-body' | 'not-applicable' | 'unavailable' | 'needs-selection';
export interface OverlayReport {
  selectedId: number | null;
  hill: OverlayItemState;
  roche: OverlayItemState;
  /** Roche-limit reference: the selected body's own density, or a labelled reference density. */
  rocheBasis: 'satellite' | 'reference' | null;
  lobes: OverlayItemState;
  lagrange: OverlayItemState;
  /** L-points drawn inside a displayed body (schematic scales). */
  lagrangeHidden: number;
  habitableZone: OverlayItemState;
  hzHosts: number;
  hzLowerBound: boolean;
  hzReasons: string[];
}

export interface OverlayFrameInput {
  settings: ScienceOverlays;
  /** False on the System Map or when the scene hides overlays. */
  visible: boolean;
  utcMs: number;
  selectedId: number | null;
  /** Displayed positions (local frame), the same map the bodies and orbit lines use. */
  displayPositions: ReadonlyMap<number, Vector3 | null>;
  /** Physical offset around a host -> displayed offset (orbit mapping). */
  map: (hostId: number | null, offsetMetres: Vector3) => Vector3;
  /** Displayed sphere radius of a body, or 0 when not drawn. */
  bodyRadius: (id: number) => number;
  /** Changes whenever the display mapping changes (distance mode, scale). */
  mappingKey: string;
}

const COLOURS = {
  hill: 0x5ec8ff, guide: 0xb5ecff, rigid: 0xff5a4a, fluid: 0xffb347,
  lobes: 0xff8ad8, potential: 0xd7a6ff, lagrange: 0xd7a6ff,
  conservative: 0x3ddc84, optimistic: 0xa8f0c0
} as const;

const shellVertex = `
  varying vec3 vNormal; varying vec3 vView;
  void main() {
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal); vView = -view.xyz;
    gl_Position = projectionMatrix * view;
  }`;
const shellFragment = `
  uniform vec3 uColour; uniform float uOpacity;
  varying vec3 vNormal; varying vec3 vView;
  void main() {
    // Optically thin shell: faint face-on, brighter toward the limb.
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float rim = pow(1.0 - facing, 3.0);
    gl_FragColor = vec4(uColour, uOpacity * (0.12 + 0.88 * rim));
  }`;

function shell(colour: number, opacity: number, geometry: THREE.SphereGeometry): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    uniforms: { uColour: { value: new THREE.Color(colour) }, uOpacity: { value: opacity } },
    vertexShader: shellVertex, fragmentShader: shellFragment, transparent: true, depthTest: true, depthWrite: false,
    side: THREE.DoubleSide, toneMapped: false
  });
  material.customProgramCacheKey = () => SCIENCE_OVERLAYS_VERSION + ':shell';
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = SCIENCE_OVERLAY_RENDER_ORDER.shells;
  mesh.visible = false;
  return mesh;
}

function lines(colour: number, opacity: number): THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> {
  const line = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false, toneMapped: false }));
  line.frustumCulled = false;
  line.renderOrder = SCIENCE_OVERLAY_RENDER_ORDER.lines;
  line.visible = false;
  return line;
}

function labelTexture(text: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 96; canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.strokeStyle = 'rgba(215,166,255,0.95)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(16, 14); ctx.lineTo(32, 30); ctx.moveTo(32, 14); ctx.lineTo(16, 30);
  ctx.stroke();
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(235,215,255,0.95)';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 40, 23);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const add = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: Vector3) => Math.hypot(a.x, a.y, a.z);

export interface SelectionPlan {
  hill: { centre: number; radiusM: number; guideM: number } | null;
  roche: { centre: number; rigidM: number; fluidM: number; basis: 'satellite' | 'reference' } | null;
  /** The pair for lobes (barycentric only) and Lagrange points. */
  pair: PairInfluence | null;
  contours: PotentialContours | null;
}

/** What the overlays draw for a selection (shared with the Overlays panel's numbers). */
export function scienceOverlayPlan(tree: BodyTree, id: number | null): SelectionPlan {
  const empty: SelectionPlan = { hill: null, roche: null, pair: null, contours: null };
  const node = id === null ? undefined : tree.nodes.get(id);
  if (!node || node.kind === 'Unknown') return empty;
  const hill = hillSphere(tree, node.id);
  const plan: SelectionPlan = { ...empty };
  if (hill.status !== 'unavailable') plan.hill = { centre: node.id, radiusM: hill.circularM!, guideM: hill.progradeGuideM! };
  // Roche: the selected body's own density around its host, else a reference around itself.
  const radiusOf = (nid: number) => { const n = tree.nodes.get(nid); const r = n ? numberField(n.scan, 'Radius') : null; return r !== null && r > 0 ? r : null; };
  const own = bulkDensity(recordedMass(node), radiusOf(node.id));
  const hostId = node.parentId;
  const hostRadius = hostId === null ? null : radiusOf(hostId);
  const hostRho = hostId === null ? null : bulkDensity(bodyMass(tree, hostId), hostRadius);
  if (own !== null && hostRadius !== null && hostRho !== null && tree.nodes.get(hostId!)?.kind !== 'Barycentre') {
    plan.roche = { centre: hostId!, rigidM: rocheLimit(ROCHE_RIGID, hostRadius, hostRho, own), fluidM: rocheLimit(ROCHE_FLUID, hostRadius, hostRho, own), basis: 'satellite' };
  } else {
    const r = radiusOf(node.id), rho = bulkDensity(bodyMass(tree, node.id), r);
    const rocky = REFERENCE_DENSITIES.find(d => d.label === 'Rocky')!.densityKgM3;
    if (r !== null && rho !== null) plan.roche = { centre: node.id, rigidM: rocheLimit(ROCHE_RIGID, r, rho, rocky), fluidM: rocheLimit(ROCHE_FLUID, r, rho, rocky), basis: 'reference' };
  }
  // Pair: the barycentre's own pair, a barycentric member's pair, or a direct orbit about the parent.
  const pairs = twoBodyPairs(tree);
  const pair = node.kind === 'Barycentre' ? pairs.find(p => p.kind === 'barycentric' && p.parentId === node.id)
    : barycentricPartner(tree, node.id) !== null ? pairs.find(p => p.kind === 'barycentric' && (p.primaryId === node.id || p.secondaryId === node.id))
      : pairs.find(p => p.kind === 'direct' && p.secondaryId === node.id);
  if (pair) {
    const influence = pairInfluence(tree, pair);
    if (influence.lagrange) {
      plan.pair = influence;
      if (pair.kind === 'barycentric') {
        const mu = influence.lagrange.mu;
        // Lazy: the grid is built only when the lobes overlay first needs it.
        let cached: PotentialContours | null = null;
        Object.defineProperty(plan, 'contours', { enumerable: true, get: () => (cached ??= zeroVelocityContours(mu)) });
      }
    }
  }
  return plan;
}

interface HzObjects {
  hostId: number;
  group: THREE.Group;
  conservative: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  optimistic: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  edges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  contour: ZoneContour | null;
  mappedKey: string;
}

/** Triangles between two boundary rings, skipping directions where either is undefined. */
function bandPositions(inner: readonly (Vector3 | null)[], outer: readonly (Vector3 | null)[], map: (v: Vector3) => Vector3): Float32Array {
  const out: number[] = [];
  const n = inner.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = inner[i], b = inner[j], c = outer[i], d = outer[j];
    if (!a || !b || !c || !d) continue;
    const [ma, mb, mc, md] = [map(a), map(b), map(c), map(d)];
    out.push(ma.x, ma.y, ma.z, mc.x, mc.y, mc.z, mb.x, mb.y, mb.z, mb.x, mb.y, mb.z, mc.x, mc.y, mc.z, md.x, md.y, md.z);
  }
  return new Float32Array(out);
}

function setPositions(geometry: THREE.BufferGeometry, data: Float32Array) {
  const existing = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (existing && existing.array === data) existing.needsUpdate = true;
  else if (existing && existing.array.length === data.length) { (existing.array as Float32Array).set(data); existing.needsUpdate = true; }
  else geometry.setAttribute('position', new THREE.BufferAttribute(data, 3));
  geometry.setDrawRange(0, data.length / 3);
}

export interface ScienceOverlayLayer {
  group: THREE.Group;
  update(input: OverlayFrameInput): void;
  report(): OverlayReport;
  dispose(): void;
}

export function createScienceOverlays(tree: BodyTree): ScienceOverlayLayer {
  const group = new THREE.Group();
  group.name = 'science-overlays';
  const sphere = new THREE.SphereGeometry(1, 48, 24);
  const hill = shell(COLOURS.hill, 0.5, sphere), guide = shell(COLOURS.guide, 0.3, sphere);
  const rigid = shell(COLOURS.rigid, 0.55, sphere), fluid = shell(COLOURS.fluid, 0.4, sphere);
  const lobeLines = lines(COLOURS.lobes, 0.85), potentialLines = lines(COLOURS.potential, 0.3);
  group.add(hill, guide, rigid, fluid, lobeLines, potentialLines);
  const markers = LAGRANGE_NAMES.map(name => {
    const map = labelTexture(name);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, color: 0xffffff, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false }));
    sprite.center.set(24 / 96, 0.5);
    sprite.scale.set(0.064, 0.032, 1);
    sprite.renderOrder = SCIENCE_OVERLAY_RENDER_ORDER.markers;
    sprite.visible = false;
    group.add(sprite);
    return sprite;
  });

  const lit = systemSources(tree).filter(s => s.kind !== 'black-hole');
  const staticLight = lit.length <= 1;
  const hzObjects: HzObjects[] = habitableZoneHosts(tree).map(hostId => {
    const g = new THREE.Group();
    const mesh = (colour: number, opacity: number) => {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      m.frustumCulled = false; m.renderOrder = SCIENCE_OVERLAY_RENDER_ORDER.bands;
      return m;
    };
    const conservative = mesh(COLOURS.conservative, 0.16), optimistic = mesh(COLOURS.optimistic, 0.07);
    const edges = lines(COLOURS.conservative, 0.45);
    edges.visible = true;
    g.add(conservative, optimistic, edges);
    g.visible = false;
    group.add(g);
    return { hostId, group: g, conservative, optimistic, edges, contour: null, mappedKey: '' };
  });

  let planned: number | null | undefined;
  let plan: SelectionPlan = { hill: null, roche: null, pair: null, contours: null };
  let hzUtc = NaN, hzWall = 0, hzCursor = 0;
  let state: OverlayReport = { selectedId: null, hill: 'off', roche: 'off', rocheBasis: null, lobes: 'off', lagrange: 'off', lagrangeHidden: 0,
    habitableZone: 'off', hzHosts: 0, hzLowerBound: false, hzReasons: [] };

  const placeShell = (mesh: THREE.Mesh, centreId: number, radiusM: number, input: OverlayFrameInput): OverlayItemState => {
    const centre = input.displayPositions.get(centreId);
    if (!centre) { mesh.visible = false; return 'unavailable'; }
    const r = len(input.map(centreId, { x: radiusM, y: 0, z: 0 }));
    mesh.position.set(centre.x, centre.y, centre.z);
    mesh.scale.setScalar(Math.max(r, 1e-9));
    mesh.visible = true;
    return r <= input.bodyRadius(centreId) ? 'inside-body' : 'drawn';
  };

  const mapHz = (objects: HzObjects, input: OverlayFrameInput) => {
    const c = objects.contour!;
    const map = (v: Vector3) => input.map(objects.hostId, v);
    const b = c.boundaries;
    setPositions(objects.conservative.geometry, bandPositions(b.runawayGreenhouse, b.maximumGreenhouse, map));
    const inner = bandPositions(b.recentVenus, b.runawayGreenhouse, map), outer = bandPositions(b.maximumGreenhouse, b.earlyMars, map);
    const both = new Float32Array(inner.length + outer.length);
    both.set(inner); both.set(outer, inner.length);
    setPositions(objects.optimistic.geometry, both);
    const edge: number[] = [];
    for (const boundary of HZ_BOUNDARIES) {
      const ring = b[boundary as HzBoundary];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        if (!p || !q) continue;
        const mp = map(p), mq = map(q);
        edge.push(mp.x, mp.y, mp.z, mq.x, mq.y, mq.z);
      }
    }
    setPositions(objects.edges.geometry, new Float32Array(edge));
    objects.edges.material.opacity = c.status === 'lower-bound' ? 0.25 : 0.45;
    objects.mappedKey = input.mappingKey;
  };

  const update = (input: OverlayFrameInput) => {
    const s = input.settings;
    group.visible = input.visible;
    const any = s.hill || s.roche || s.lobes || s.lagrange || s.habitableZone;
    if (!input.visible || !any) {
      for (const child of [hill, guide, rigid, fluid, lobeLines, potentialLines, ...markers]) child.visible = false;
      for (const h of hzObjects) h.group.visible = false;
      state = { ...state, selectedId: input.selectedId, hill: 'off', roche: 'off', rocheBasis: null, lobes: 'off', lagrange: 'off', lagrangeHidden: 0, habitableZone: 'off' };
      return;
    }
    if (planned !== input.selectedId) { planned = input.selectedId; plan = scienceOverlayPlan(tree, input.selectedId); }
    const next: OverlayReport = { ...state, selectedId: input.selectedId, lagrangeHidden: 0, rocheBasis: null };
    const selection = input.selectedId !== null;
    // Hill sphere and the prograde guide.
    hill.visible = guide.visible = false;
    if (!s.hill) next.hill = 'off';
    else if (!selection) next.hill = 'needs-selection';
    else if (!plan.hill) next.hill = 'not-applicable';
    else {
      next.hill = placeShell(hill, plan.hill.centre, plan.hill.radiusM, input);
      placeShell(guide, plan.hill.centre, plan.hill.guideM, input);
    }
    // Roche limits.
    rigid.visible = fluid.visible = false;
    if (!s.roche) next.roche = 'off';
    else if (!selection) next.roche = 'needs-selection';
    else if (!plan.roche) next.roche = 'not-applicable';
    else {
      const a = placeShell(rigid, plan.roche.centre, plan.roche.rigidM, input);
      const b = placeShell(fluid, plan.roche.centre, plan.roche.fluidM, input);
      next.roche = b === 'drawn' || a === 'drawn' ? 'drawn' : b;
      next.rocheBasis = plan.roche.basis;
    }
    // Pair geometry needs physical positions this frame.
    lobeLines.visible = potentialLines.visible = false;
    for (const m of markers) m.visible = false;
    const pairWanted = (s.lobes || s.lagrange) && selection && plan.pair;
    const physical = pairWanted ? positionsAt(tree, input.utcMs, 'linear', 1) : null;
    const frame = physical && plan.pair ? pairFrameAt(tree, plan.pair, physical) : null;
    const display = (p: Vector3, near: 'bary' | 'heavy' | 'light'): Vector3 | null => {
      if (!frame || !physical || !plan.pair) return null;
      const ref = near === 'bary' ? plan.pair.pair.parentId : near === 'heavy' ? (plan.pair.pair.kind === 'direct' ? plan.pair.pair.primaryId : frame.heavyId) : frame.lightId;
      const anchor = input.displayPositions.get(ref), origin = physical.get(ref);
      if (!anchor || !origin) return null;
      return add(anchor, input.map(ref, sub(p, origin)));
    };
    const barycentric = plan.pair?.pair.kind === 'barycentric';
    if (!s.lobes) next.lobes = 'off';
    else if (!selection) next.lobes = 'needs-selection';
    else if (!plan.contours) next.lobes = 'not-applicable';
    else if (!frame) next.lobes = 'unavailable';
    else {
      const write = (target: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>, segments: number[]) => {
        // Reuse the attribute's array: the segment count is fixed per selection.
        const existing = target.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        const out = existing && existing.array.length === segments.length / 2 * 3 ? existing.array as Float32Array : new Float32Array(segments.length / 2 * 3);
        let k = 0, ok = true;
        for (let i = 0; i < segments.length; i += 2) {
          const d = display(framePoint(frame, segments[i], segments[i + 1]), 'bary');
          if (!d) { ok = false; break; }
          out[k++] = d.x; out[k++] = d.y; out[k++] = d.z;
        }
        if (ok) { setPositions(target.geometry, out); target.visible = true; }
        return ok;
      };
      const ok = write(lobeLines, plan.contours.lobes);
      write(potentialLines, [...plan.contours.L2, ...plan.contours.L3]);
      next.lobes = ok ? 'drawn' : 'unavailable';
    }
    if (!s.lagrange) next.lagrange = 'off';
    else if (!selection) next.lagrange = 'needs-selection';
    else if (!plan.pair) next.lagrange = 'not-applicable';
    else if (!frame) next.lagrange = 'unavailable';
    else {
      const points = plan.pair.lagrange!.points;
      let drawn = 0;
      LAGRANGE_NAMES.forEach((name, i) => {
        // Direct pairs: L1/L2 sit beside the lighter body and use its scale; the rest use the host's.
        const near = barycentric ? 'bary' : name === 'L1' || name === 'L2' ? 'light' : 'heavy';
        const d = display(framePoint(frame, ...points[name]), near);
        if (!d) return;
        markers[i].position.set(d.x, d.y, d.z);
        markers[i].visible = true;
        markers[i].material.opacity = (name === 'L4' || name === 'L5') && !plan.pair!.lagrange!.trojanStable ? 0.45 : 1;
        drawn++;
        // Hidden inside a displayed body?
        for (const id of [frame.heavyId, frame.lightId]) {
          const c = input.displayPositions.get(id);
          if (c && len(sub(d, c)) < input.bodyRadius(id)) { next.lagrangeHidden++; break; }
        }
      });
      next.lagrange = drawn ? 'drawn' : 'unavailable';
    }
    // Habitable zones: recompute one host per frame, at most every HZ_REFRESH_MS while time runs.
    if (!s.habitableZone) { next.habitableZone = 'off'; for (const h of hzObjects) h.group.visible = false; }
    else if (!hzObjects.length) next.habitableZone = 'not-applicable';
    else {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const stale = (h: HzObjects) => !h.contour || (!staticLight && input.utcMs !== hzUtc && now - hzWall >= HZ_REFRESH_MS);
      if (hzObjects.some(stale)) {
        const target = hzObjects[hzCursor % hzObjects.length];
        if (stale(target)) {
          target.contour = habitableZoneContours(tree, target.hostId, positionsAt(tree, input.utcMs, 'linear', 1), HZ_CONTOUR_SAMPLES);
          target.mappedKey = '';
        }
        hzCursor++;
        if (hzCursor % hzObjects.length === 0) { hzUtc = input.utcMs; hzWall = now; }
      }
      let drawn = 0, lower = false;
      const reasons = new Set<string>();
      for (const h of hzObjects) {
        const centre = input.displayPositions.get(h.hostId);
        if (!h.contour || h.contour.status === 'unavailable' || !centre) {
          h.group.visible = false;
          h.contour?.reasons.forEach(r => reasons.add(r));
          continue;
        }
        if (h.mappedKey !== input.mappingKey) mapHz(h, input);
        h.group.position.set(centre.x, centre.y, centre.z);
        h.group.visible = true;
        drawn++;
        if (h.contour.status === 'lower-bound') lower = true;
        h.contour.reasons.forEach(r => reasons.add(r));
      }
      next.habitableZone = drawn ? 'drawn' : 'unavailable';
      next.hzHosts = drawn;
      next.hzLowerBound = lower;
      next.hzReasons = [...reasons];
    }
    state = next;
  };

  return {
    group, update,
    report: () => state,
    dispose() {
      sphere.dispose();
      for (const m of [hill, guide, rigid, fluid]) m.material.dispose();
      for (const l of [lobeLines, potentialLines]) { l.geometry.dispose(); l.material.dispose(); }
      for (const m of markers) { m.material.map?.dispose(); m.material.dispose(); }
      for (const h of hzObjects) for (const o of [h.conservative, h.optimistic, h.edges]) { o.geometry.dispose(); o.material.dispose(); }
    }
  };
}
