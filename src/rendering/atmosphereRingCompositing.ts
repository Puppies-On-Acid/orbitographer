import * as THREE from 'three';
import { RING_DISPLAY_EXPONENT } from '../domain/displayScale.ts';
import type { AtmosphereShell } from './atmosphereMaterial.ts';
import { spectralCore } from './atmosphereOverlap.ts';
import { ATMOSPHERE_FRAGMENT_LIBRARY, ATMOSPHERE_LIGHT_DECLARATIONS } from './atmosphereShader.ts';
import { HIGHLIGHT_FULL, HIGHLIGHT_START } from './atmosphereToneMap.ts';
import type { RingSystemView } from './ringMaterial.ts';
import { CLOUD_RING_LIMIT, splitCloudAroundRings } from './cloudRingCompositing.ts';
import type { CloudDeckMesh, CloudRingSheet } from './cloudRingCompositing.ts';

/** At most three independently projected atmospheres per annulus. */
export const RING_ATMOSPHERE_LIMIT = 3;

export function createRingAtmosphereMask() {
  return {
    ringAtmosphereCount: { value: 0 },
    ringAtmosphereBounds: { value: Array.from({ length: RING_ATMOSPHERE_LIMIT }, () => new THREE.Vector4()) },
    ringAtmosphereShapes: { value: Array.from({ length: RING_ATMOSPHERE_LIMIT }, () => new THREE.Vector2(1, 0)) }
  };
}

/**
 * Which covered shell composites a ring fragment. A ray may pass
 * through several foreground atmospheres before it reaches the ring. Each
 * correction draw integrates one shell, so the ring fragment is drawn directly
 * after the DEEPEST shell that the ray enters before reaching the ring, with
 * that shell's prefix up to the ring. Shells nearer the camera lie wholly in
 * front of it and draw later, applying their own RGB transmission and
 * in-scattering over the ring (the depth-ranked overlap path). With no such
 * shell, the frontmost covering shell (drawn last) owns the fragment and
 * integrates only its own gas, as before.
 *
 * A shell can own a fragment only inside its spectral core: in the grazing
 * outer band a nearer layer's overlap transmission fades to its mean, while
 * the ring prefix is always spectral. Handing over inside the core keeps the
 * two paths matched where they meet, and the band's gas is negligible.
 *
 * A ring fragment behind any covered solid is hidden (-2), even where the
 * tessellated planet does not cover the analytic disk that bounds its gas.
 * Bounds are sorted frontmost first; -1 means the ray misses every shell.
 * Shapes: x = squared impact limit of the spectral core, y = solid radius,
 * both in shell radii.
 */
export const RING_ATMOSPHERE_MASK = `
uniform int ringAtmosphereCount;
uniform vec4 ringAtmosphereBounds[${RING_ATMOSPHERE_LIMIT}];
uniform vec2 ringAtmosphereShapes[${RING_ATMOSPHERE_LIMIT}];
int ringAtmosphereIndex( vec3 P ) {
  vec3 rd = isOrthographic ? vec3( 0.0, 0.0, -1.0 ) : normalize( P );
  float ringDistance = isOrthographic ? -P.z : length( P );
  int front = -1, owner = -1;
  float deepest = 0.0;
  for ( int i = 0; i < ringAtmosphereCount; i++ ) {
    vec4 shell = ringAtmosphereBounds[i];
    vec3 relative = isOrthographic ? shell.xyz - vec3( P.xy, 0.0 ) : shell.xyz;
    vec3 impact = cross( rd, relative / shell.w );
    float impact2 = dot( impact, impact );
    if ( impact2 >= 1.0 ) continue;
    if ( front < 0 ) front = i;
    vec2 shape = ringAtmosphereShapes[i];
    float mid = dot( relative, rd ), solid2 = shape.y * shape.y - impact2;
    if ( solid2 > 0.0 && mid - shell.w * sqrt( solid2 ) < ringDistance ) return -2;
    if ( impact2 >= shape.x ) continue;
    float entry = mid - shell.w * sqrt( 1.0 - impact2 );
    if ( entry < ringDistance && ( owner < 0 || entry > deepest ) ) {
      owner = i;
      deepest = entry;
    }
  }
  return owner >= 0 ? owner : front;
}`;

/** CPU mirror of `ringAtmosphereIndex` (view space; bounds frontmost first;
 * shapes as in the shader, default: the whole shell, no solid). */
export function ringAtmosphereOwner(point: THREE.Vector3, bounds: readonly THREE.Vector4[], orthographic = false,
  shapes: readonly THREE.Vector2[] = []): number {
  const rd = orthographic ? new THREE.Vector3(0, 0, -1) : point.clone().normalize();
  const ringDistance = orthographic ? -point.z : point.length();
  const relative = new THREE.Vector3(), impact = new THREE.Vector3();
  let front = -1, owner = -1, deepest = 0;
  for (const [i, shell] of bounds.entries()) {
    relative.set(shell.x, shell.y, shell.z);
    if (orthographic) relative.sub(new THREE.Vector3(point.x, point.y, 0));
    impact.crossVectors(rd, relative).divideScalar(shell.w);
    const impact2 = impact.lengthSq();
    if (impact2 >= 1) continue;
    if (front < 0) front = i;
    const core = shapes[i]?.x ?? 1, solid = shapes[i]?.y ?? 0;
    const mid = relative.dot(rd), solid2 = solid * solid - impact2;
    if (solid2 > 0 && mid - shell.w * Math.sqrt(solid2) < ringDistance) return -2;
    if (impact2 >= core) continue;
    const entry = mid - shell.w * Math.sqrt(1 - impact2);
    if (entry < ringDistance && (owner < 0 || entry > deepest)) {
      owner = i;
      deepest = entry;
    }
  }
  return owner >= 0 ? owner : front;
}

/** Position of a ring correction draw (and its relayed cloud-deck front)
 * directly after a depth-ranked shell and its deck, before the next nearer
 * shell's transmission draw. Null keeps the established order. */
export function ringAfterShell(layer: { order: number; gap: number } | null, deckOrder: number | null): { ring: number; deck: number } | null {
  if (!layer) return null;
  const after = Math.max(layer.order, deckOrder ?? -Infinity) + layer.gap / 4;
  return { ring: after, deck: after + layer.gap / 4 };
}

// Share atmospheric transport and the actual receiver-specific eclipse and
// source uniforms with the shell. Prefix only the identifiers also present in
// the ring shader, which has its own irradiance and eclipse geometry.
function prefixReceiver(source: string): string {
  return source.replace(/\b(?:physicalLight\w+|eclipse\w+|ECLIPSE_PATTERN)\b/g, name => 'ringAir_' + name);
}

export const RING_ATMOSPHERE_TRANSPORT = prefixReceiver(ATMOSPHERE_LIGHT_DECLARATIONS.replace(/^#define PHYSICAL_LIGHT_MAX[^\n]*\n/m, '')
  .replace(/^#define ECLIPSE_(?:MAX|SAMPLES)[^\n]*\n/gm, '') + `
#define ATMO_RING_PREFIX
uniform int ringAtmosphereSlot;
uniform bool ringAtmosphereDense;
uniform vec3 ringAtmosphereAxis;
uniform vec3 ringAtmosphereSpin;
` + ATMOSPHERE_FRAGMENT_LIBRARY.replace(/\bvarying (vec3|float) (vAtmo\w+);/g, '$1 $2;') + `
void ringAtmospherePrefix( vec3 P, out vec3 scatter, out vec3 transmission ) {
  vec4 bounds = ringAtmosphereBounds[ringAtmosphereSlot];
  float radius = bounds.w / ( 1.0 + atmoTop );
  vec3 rd = isOrthographic ? vec3( 0.0, 0.0, -1.0 ) : normalize( P );
  vec3 q = ( P - bounds.xyz ) / radius;
  float limit = dot( q, rd );
  vec3 impact = cross( cross( rd, q ), rd );
  scatter = vec3( 0.0 );
  transmission = vec3( 1.0 );
  float impact2 = dot( impact, impact ), top = 1.0 + atmoTop;
  if ( impact2 >= top * top ) return;
  float entry = -sqrt( max( 0.0, top * top - impact2 ) );
  if ( limit <= entry ) return;
  vAtmoAerosolAxis = ringAtmosphereAxis;
  vAtmoSpinAxis = ringAtmosphereSpin;
  scatter = atmoSkyTo( q, rd, dot( P, rd ) / radius, limit, transmission );
  // The legacy Chapman column extends beyond the finite mesh. Taper that
  // residual tail as the sheet first enters the rendered shell.
  float edge = smoothstep( entry, entry + 0.02 * atmoTop, limit );
  transmission = mix( vec3( 1.0 ), transmission, edge );
}

vec3 ringAtmosphereDisplay( vec3 S, vec3 T ) {
  float alpha = clamp( 1.0 - dot( T, vec3( 1.0 / 3.0 ) ), 0.0, 1.0 );
#if defined( TONE_MAPPING )
  if ( ringAtmosphereDense ) {
    return linearToOutputTexel( vec4( toneMapping( S / max( alpha, 1e-6 ) ), 1.0 ) ).rgb * alpha;
  }
  vec3 standard = toneMapping( S );
  float peak = max( S.r, max( S.g, S.b ) );
  vec3 keep = peak > 0.0 ? S * ( toneMapping( vec3( peak ) ).g / peak ) : vec3( 0.0 );
  S = mix( standard, keep, smoothstep( ${HIGHLIGHT_START}, ${HIGHLIGHT_FULL}, max( standard.r, max( standard.g, standard.b ) ) ) );
#else
  if ( ringAtmosphereDense ) {
    return linearToOutputTexel( vec4( S / max( alpha, 1e-6 ), 1.0 ) ).rgb * alpha;
  }
#endif
  return linearToOutputTexel( vec4( S, 1.0 ) ).rgb;
}`);

/** The existing ring draw uses (E, alpha) premultiplied over the canvas.
 * The canvas already includes the foreground gas prefix F. Replace E by
 * T_front × E + alpha × F so the ring attenuates only radiance beyond it.
 * Apply RGB transmission to display-linear ring light before encoding it.
 * Ring opacity retains the independent M5 display-encoded blend fit. */
export const RING_ATMOSPHERE_BLEND = `
vec3 ringAirS, ringAirT;
ringAtmospherePrefix( vRingView, ringAirS, ringAirT );
gl_FragColor.rgb = linearToOutputTexel( vec4( ringAirT * ringDisplayLight, 1.0 ) ).rgb
  + gl_FragColor.a * ringAtmosphereDisplay( ringAirS, ringAirT );`;

export function createRingAtmosphereSlot(index: number, template: AtmosphereShell) {
  const values = { ...template.transport.atmosphere, ...template.transport.lights };
  // Own the uniform wrappers, while reusing the optical/light arrays which the
  // shell already updates. In particular, atmospheric detail mutates its axis
  // and shape vectors in place before the ring pass.
  const bindings = Object.fromEntries(Object.entries(values).map(([name, uniform]) => [prefixReceiver(name), { value: uniform.value }]));
  const uniforms = {
    ...bindings, ringAtmosphereSlot: { value: index }, ringAtmosphereDense: { value: false },
    ringAtmosphereAxis: { value: new THREE.Vector3() }, ringAtmosphereSpin: { value: new THREE.Vector3() }
  };
  const matrix = new THREE.Matrix4();
  let boundShell: AtmosphereShell | null = null;
  return {
    uniforms,
    use(shell: AtmosphereShell, view: THREE.Matrix4) {
      const { atmosphere, lights, dense } = shell.transport;
      if (boundShell !== shell) {
        boundShell = shell;
        for (const [name, uniform] of Object.entries(atmosphere)) bindings[name].value = uniform.value;
        for (const [name, uniform] of Object.entries(lights)) bindings[prefixReceiver(name)].value = uniform.value;
        uniforms.ringAtmosphereDense.value = dense;
      }
      bindings.ringAir_physicalLightCount.value = lights.physicalLightCount.value;
      bindings.ringAir_eclipseOccluderCount.value = lights.eclipseOccluderCount.value;
      bindings.ringAir_eclipseAtmosphereScale.value = lights.eclipseAtmosphereScale.value;
      matrix.multiplyMatrices(view, shell.mesh.matrixWorld);
      uniforms.ringAtmosphereAxis.value.copy(atmosphere.atmoAerosolAxis.value).transformDirection(matrix);
      uniforms.ringAtmosphereSpin.value.setFromMatrixColumn(matrix, 1).normalize();
    }
  };
}

type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

function projectBounds(center: THREE.Vector3, x: number, y: number, z: number, orthographic: boolean): Bounds | null {
  if (orthographic) return { minX: center.x - x, maxX: center.x + x, minY: center.y - y, maxY: center.y + y };
  const depth = -center.z, far = depth + z, near = depth - z;
  if (far <= 0) return null;
  if (near <= 0) return { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity };
  const left = center.x - x, right = center.x + x, bottom = center.y - y, top = center.y + y;
  return { minX: left / (left < 0 ? near : far), maxX: right / (right > 0 ? near : far),
    minY: bottom / (bottom < 0 ? near : far), maxY: top / (top > 0 ? near : far) };
}

function overlaps(a: Bounds | null, b: Bounds | null) {
  return a && b && a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function visible(object: THREE.Object3D): boolean {
  for (let item: THREE.Object3D | null = object; item; item = item.parent) if (!item.visible) return false;
  return true;
}

export interface ProjectedAtmosphere {
  shell: AtmosphereShell;
  sphere: THREE.Vector4;
  bounds: Bounds | null;
  /** Render order of this shell's ring correction draw; null keeps the near-ring order. */
  order: number | null;
  /** Spectral core (squared impact limit) and solid radius, in shell radii. */
  shape: THREE.Vector2;
}

export function createAtmosphereRingCompositor(rings: readonly RingSystemView[], shells: readonly AtmosphereShell[],
  decks: ReadonlyMap<AtmosphereShell, CloudDeckMesh> = new Map()) {
  if (!rings.length || !shells.length) return null;
  // Keep the established host-only split when its rings cannot enter the gas
  // volume, even under the host-relative EXAG radius mapping.
  const pairs = rings.flatMap(ring => {
    const eligible = shells.filter(shell => {
      if (shell.mesh.parent?.parent !== ring.group.parent && shell.mesh.parent !== ring.group.parent) return true;
      const { hostRadiusM, profile } = ring.model;
      const top = 1 + shell.transport.atmosphere.atmoTop.value;
      return hostRadiusM !== null && profile !== null && (profile.innerM / hostRadiusM) ** RING_DISPLAY_EXPONENT < top;
    });
    if (!eligible.length) return [];
    const update = ring.enableAtmosphereCompositing(eligible[0], Math.min(eligible.length, RING_ATMOSPHERE_LIMIT));
    const candidates: ProjectedAtmosphere[] = [];
    const sheet = { center: new THREE.Vector3(), normal: new THREE.Vector3(), radial: new THREE.Vector3(),
      profile: ring.compositingProfile.texture };
    return [{ ring, eligible: new Set(eligible), update, candidates, sheet }];
  });
  if (!pairs.length) return null;
  const projected = shells.map(shell => {
    const mesh = decks.get(shell);
    const deck = mesh && pairs.some(pair => pair.eligible.has(shell)) ? splitCloudAroundRings(mesh) : null;
    const entry: ProjectedAtmosphere = { shell, sphere: new THREE.Vector4(), bounds: null, order: null, shape: new THREE.Vector2(1, 0) };
    return { ...entry, deckMesh: mesh, deck, deckOrder: null as number | null, sheets: [] as CloudRingSheet[] };
  });
  const active: Array<typeof projected[number]> = [];
  const matrix = new THREE.Matrix4(), center = new THREE.Vector3();
  let enabled = false;
  function update(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, show: boolean) {
    if (!show && !enabled) return;
    enabled = show;
    const orthographic = camera instanceof THREE.OrthographicCamera;
    camera.updateWorldMatrix(true, false);
    const view = camera.matrixWorldInverse;
    active.length = 0;
    for (const entry of projected) {
      entry.sheets.length = 0;
      entry.order = entry.deckOrder = null;
      if (!show) continue;
      const mesh = entry.shell.mesh;
      if (!visible(mesh)) continue;
      mesh.updateWorldMatrix(true, false);
      matrix.multiplyMatrices(view, mesh.matrixWorld);
      const radius = Math.hypot(matrix.elements[0], matrix.elements[1], matrix.elements[2]);
      if (radius <= 0) continue;
      center.setFromMatrixPosition(matrix);
      entry.sphere.set(center.x, center.y, center.z, radius);
      entry.bounds = projectBounds(center, radius, radius, radius, orthographic);
      const solid = 1 / (1 + entry.shell.transport.atmosphere.atmoTop.value);
      entry.shape.set(spectralCore(solid), solid);
      // The depth-ranked overlap pass has already ordered this frame's shells.
      const after = ringAfterShell(entry.shell.layer(), entry.deckMesh && visible(entry.deckMesh) ? entry.deckMesh.renderOrder : null);
      entry.order = after?.ring ?? null;
      entry.deckOrder = after?.deck ?? null;
      active.push(entry);
    }
    active.sort((a, b) => (b.sphere.z + b.sphere.w) - (a.sphere.z + a.sphere.w));
    for (const { ring, eligible, update, candidates, sheet } of pairs) {
      candidates.length = 0;
      if (active.length && visible(ring.group)) {
        ring.group.updateWorldMatrix(true, false);
        matrix.multiplyMatrices(view, ring.group.matrixWorld);
        center.setFromMatrixPosition(matrix);
        const e = matrix.elements, radius = ring.outerDisplayRadius();
        const bounds = projectBounds(center, radius * Math.hypot(e[0], e[4]), radius * Math.hypot(e[1], e[5]),
          radius * Math.hypot(e[2], e[6]), orthographic);
        sheet.center.copy(center);
        sheet.normal.setFromMatrixColumn(matrix, 2).normalize();
        sheet.radial.copy(ring.compositingProfile.inverseMapping);
        sheet.radial.x *= Math.hypot(e[0], e[1], e[2]);
        for (const entry of active) {
          if (!eligible.has(entry.shell) || !overlaps(bounds, entry.bounds)) continue;
          candidates.push(entry);
          if (entry.deck && entry.sheets.length < CLOUD_RING_LIMIT) entry.sheets.push(sheet);
          if (candidates.length === RING_ATMOSPHERE_LIMIT) break;
        }
      }
      update(candidates, view);
    }
    for (const entry of projected) entry.deck?.use(entry.sheets, entry.deckOrder ?? undefined);
  }
  return { update, dispose() { for (const entry of projected) entry.deck?.dispose(); } };
}
