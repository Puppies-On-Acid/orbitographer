import * as THREE from 'three';
import type { AtmosphereShell } from './atmosphereMaterial.ts';

/** Bound the lists shared by the shell's two draws. */
const MAX_OCCLUDERS = 8;
const SHELL_ORDER = 2;
/** Width of the grazing band of a background gas shell (in squared impact
 * parameter, shell radius = 1) over which the depth-ranked transmission draw
 * fades from its spectral fit to the shell's mean transmission. */
const SPECTRAL_EDGE = { scale: 0.4, min: 0.005, max: 0.12 } as const;

/** Squared impact parameter (shell radius = 1) inside which a nearer gas
 * layer applies its full spectral transmission over this shell. Mirrors the
 * `edge` term of `atmoDepthOverlap`; `solidFraction` = solid / shell radius. */
export function spectralCore(solidFraction: number): number {
  return 1 - Math.min(SPECTRAL_EDGE.max, Math.max(SPECTRAL_EDGE.min, SPECTRAL_EDGE.scale * (1 - solidFraction)));
}

export type OverlapBody = {
  sphere: THREE.Vector4;
  solidRadius: number;
  distance: number;
  direction: THREE.Vector3;
  aperture: number;
};

export function createAtmosphereOverlapUniforms() {
  return {
    atmoNeighborCount: { value: 0 },
    atmoNeighbors: { value: Array.from({ length: MAX_OCCLUDERS }, () => new THREE.Vector4()) },
    atmoNeighborSolids: { value: Array<number>(MAX_OCCLUDERS).fill(0) }
  };
}

export const ATMOSPHERE_OVERLAP_FRAGMENT = `
uniform mat4 projectionMatrix;
uniform int atmoNeighborCount;
uniform vec4 atmoNeighbors[${MAX_OCCLUDERS}];
uniform float atmoNeighborSolids[${MAX_OCCLUDERS}];

bool atmoDepthOverlap( vec3 q, vec3 ray, float eyeDistance, out float limit, out float entry,
  out vec3 impact, out float spectralWeight ) {
  float mid = dot( q, ray );
  impact = cross( ray, cross( q, ray ) );
  limit = 1e20;
  entry = 0.0;
  spectralWeight = 0.0;
  if ( atmoNeighborCount == 0 ) return false;
  bool overlaps = false;
  float firstSolid = 1e30;
  for ( int i = 0; i < atmoNeighborCount; i++ ) {
    vec4 bounds = atmoNeighbors[i];
    // Each neighbour uses its own radius as unit to avoid cancellation
    // near the silhouette at astronomical centre distances.
    vec3 perpendicular = cross( ray, bounds.xyz / bounds.w );
    float b2 = dot( perpendicular, perpendicular );
    if ( b2 >= 1.0 ) continue;
    float center = dot( ray, bounds.xyz );
    float chord = bounds.w * sqrt( 1.0 - b2 );
    if ( center + chord <= 0.0 ) continue;
    overlaps = true;
    float solid = atmoNeighborSolids[i] / bounds.w;
    // Fade the spectral fit in across thin grazing gas. A solid overlap
    // uses all channels, while a vanishing background limb blends smoothly.
    float edge = clamp( ${SPECTRAL_EDGE.scale} * ( 1.0 - solid ), ${SPECTRAL_EDGE.min}, ${SPECTRAL_EDGE.max} );
    spectralWeight = max( spectralWeight, 1.0 - smoothstep( 1.0 - edge, 1.0, b2 ) );
    float solidChord2 = solid * solid - b2;
    if ( solidChord2 <= 0.0 ) continue;
    float solidChord = bounds.w * sqrt( solidChord2 );
    if ( center + solidChord > 0.0 ) {
      firstSolid = min( firstSolid, max( 0.0, center - solidChord ) );
      spectralWeight = 1.0;
    }
  }
  if ( !overlaps ) return false;
  float b2 = dot( impact, impact ), outer = 1.0 + atmoTop;
  float shellMid = eyeDistance - mid;
  float start = max( -shellMid, -sqrt( max( 0.0, outer * outer - b2 ) ) );
  limit = firstSolid / vAtmoScale - shellMid;
  if ( limit <= start || b2 >= outer * outer ) discard;
  // If this ray meets our own ground first, its opaque material has
  // already shaded the column to the ground. Keep the existing depth
  // test for these pixels, including the tessellated silhouette.
  if ( b2 < 1.0 && limit >= -sqrt( 1.0 - b2 ) ) return false;
  entry = max( 0.0, shellMid + start ) * vAtmoScale;
  return true;
}

void atmoWriteEntryDepth( vec3 ray, float distanceToEntry ) {
  #if defined( USE_LOGARITHMIC_DEPTH_BUFFER )
    gl_FragDepth = log2( 1.0 + distanceToEntry * -ray.z ) * logDepthBufFC * 0.5;
  #else
    vec4 clip = projectionMatrix * vec4( ray * max( distanceToEntry, 1e-20 ), 1.0 );
    #if defined( USE_REVERSED_DEPTH_BUFFER )
      gl_FragDepth = clamp( clip.z / clip.w, 0.0, 1.0 );
    #else
      gl_FragDepth = clamp( 0.5 + 0.5 * clip.z / clip.w, 0.0, 1.0 );
    #endif
  #endif
}

// Same Chapman view column and caps as atmoSkyTo. The extinction-only
// draw has no stellar lighting, scattering loop, or tone mapping.
vec3 atmoOverlapTransmission( vec3 impact, vec3 ray, float camera, float limit ) {
  float outer = 1.0 + atmoTop;
  float halfChord = sqrt( max( 0.0, outer * outer - dot( impact, impact ) ) );
  vec3 camTau = vec3( 0.0 );
  if ( camera > -halfChord ) {
    vec3 p = impact + ray * camera;
    float r = max( 1e-6, length( p ) );
    camTau = atmoDepth( r, dot( p, -ray ) / r );
  }
  vec3 end = impact + ray * min( halfChord, limit );
  float r = max( 1e-6, length( end ) );
  vec3 tau = max( vec3( 0.0 ), atmoDepth( r, dot( end, -ray ) / r ) - camTau );
  return exp( -min( tau, vec3( ATMO_TAU_CAP ) ) );
}
`;

export function writeOverlapUniforms(uniforms: ReturnType<typeof createAtmosphereOverlapUniforms>,
  bodies: readonly OverlapBody[]) {
  uniforms.atmoNeighborCount.value = bodies.length;
  for (const [index, body] of bodies.entries()) {
    uniforms.atmoNeighbors.value[index].copy(body.sphere);
    uniforms.atmoNeighborSolids.value[index] = body.solidRadius;
  }
}

/** Signed distance of the foremost hit on a ray, or null for a miss. */
export function sphereEntry(centre: THREE.Vector3, radius: number, ray: THREE.Vector3): number | null {
  const forward = centre.dot(ray);
  const side = new THREE.Vector3().crossVectors(centre, ray).lengthSq();
  const chord2 = radius * radius - side;
  if (chord2 <= 0) return null;
  const chord = Math.sqrt(chord2);
  if (forward + chord < 0) return null;
  return Math.max(0, forward - chord);
}

function visible(object: THREE.Object3D): boolean {
  for (let item: THREE.Object3D | null = object; item; item = item.parent) if (!item.visible) return false;
  return true;
}

function projectedBody(): OverlapBody {
  return { sphere: new THREE.Vector4(), solidRadius: 0, distance: 0, direction: new THREE.Vector3(), aperture: 0 };
}

/** Rank disjoint spherical volumes by a ray through their shared projection.
 * All shared rays have the same depth order while the volumes are disjoint. */
function overlapOrder(a: OverlapBody, b: OverlapBody, ray: THREE.Vector3): number | null {
  const chord2 = a.direction.distanceToSquared(b.direction), combined = a.aperture + b.aperture;
  if (chord2 >= combined * combined) return null;
  const angle = 2 * Math.asin(Math.min(1, .5 * Math.sqrt(chord2)));
  if (angle >= combined) return null;
  if (angle < 1e-8 || a.aperture >= Math.PI || b.aperture >= Math.PI) {
    return (a.distance - a.sphere.w) - (b.distance - b.sphere.w);
  }
  const common = (Math.max(0, angle - b.aperture) + Math.min(angle, a.aperture)) * .5;
  ray.copy(a.direction).multiplyScalar(Math.sin(angle - common))
    .addScaledVector(b.direction, Math.sin(common)).normalize();
  // The difference in entry depths can be evaluated using centre distance
  // and cone angle. The witness ray lies within both cones.
  const hit = (body: OverlapBody) => {
    return sphereEntry(body.direction.clone().multiplyScalar(body.distance), body.sphere.w, ray)
      ?? body.distance - body.sphere.w;
  };
  return hit(a) - hit(b);
}

/** Scope ordering and the RGB transmission draw to projected overlaps.
 * Rings retain their own compositor before and after the atmospheric ranks. */
export function createAtmosphereOverlap(shells: readonly AtmosphereShell[], bodies: readonly THREE.Mesh[],
  decks: ReadonlyMap<AtmosphereShell, THREE.Mesh> = new Map()) {
  if (!shells.length || bodies.length < 2) return null;
  const bodyIndex = new Map(bodies.map((body, index) => [body, index]));
  const projections = bodies.map(projectedBody);
  const nodes = shells.flatMap(shell => {
    const index = bodyIndex.get(shell.mesh.parent as THREE.Mesh);
    if (index === undefined) return [];
    const deck = decks.get(shell);
    return [{ shell, index, pass: shell.enableOverlap(), deck, deckOrder: deck?.renderOrder ?? 0,
      next: [] as number[], neighbors: [] as OverlapBody[], incoming: 0, rank: 0 }];
  });
  if (!nodes.length) return null;
  const active: number[] = [];
  const seen: boolean[] = new Array(bodies.length).fill(false);
  const shellAt: number[] = new Array(bodies.length).fill(-1);
  const world = new THREE.Matrix4(), ray = new THREE.Vector3();
  const noNeighbors: readonly OverlapBody[] = [];

  return (camera: THREE.Camera, enabled: boolean) => {
    active.length = 0;
    seen.fill(false);
    shellAt.fill(-1);
    for (const [i, node] of nodes.entries()) {
      node.next.length = 0;
      node.neighbors.length = 0;
      node.incoming = 0;
      node.rank = -1;
      if (node.deck) node.deck.renderOrder = node.deckOrder;
      if (enabled && visible(node.shell.mesh)) {
        active.push(i);
        shellAt[node.index] = i;
      } else node.pass.use(noNeighbors, SHELL_ORDER);
    }
    if (!active.length) return;
    camera.updateWorldMatrix(true, false);
    for (const [index, body] of bodies.entries()) {
      if (!visible(body)) continue;
      body.updateWorldMatrix(true, false);
      world.multiplyMatrices(camera.matrixWorldInverse, body.matrixWorld);
      const radius = Math.hypot(world.elements[0], world.elements[1], world.elements[2]);
      if (!(radius > 0)) continue;
      const x = world.elements[12], y = world.elements[13], z = world.elements[14];
      const projection = projections[index];
      projection.direction.set(x, y, z);
      projection.distance = projection.direction.length();
      projection.direction.normalize();
      projection.sphere.set(x, y, z, radius);
      projection.solidRadius = radius;
      seen[index] = true;
    }
    for (const i of active) {
      const node = nodes[i], body = projections[node.index];
      body.sphere.w = body.solidRadius * node.shell.mesh.scale.x;
    }
    for (const [index, body] of projections.entries()) {
      if (!seen[index]) continue;
      body.aperture = body.distance <= body.sphere.w ? Math.PI : Math.asin(body.sphere.w / body.distance);
    }

    // Back-to-front dependency order. Only exactly overlapping cones affect
    // one another; interpenetrating volumes use the witness-ray order.
    for (const i of active) {
      const node = nodes[i], body = projections[node.index];
      for (const [index, projection] of projections.entries()) {
        const otherIndex = shellAt[index];
        if (index === node.index || !seen[index] || (otherIndex >= 0 && otherIndex < i)) continue;
        const order = overlapOrder(body, projection, ray);
        if (order === null) continue;
        node.neighbors.push(projection);
        if (otherIndex < 0) continue;
        const other = nodes[otherIndex];
        other.neighbors.push(body);
        const far = order >= 0 ? node : other;
        far.next.push(order >= 0 ? otherIndex : i);
        (order >= 0 ? other : node).incoming++;
      }
    }
    for (let rank = 0; rank < active.length; rank++) {
      const next = active.find(i => nodes[i].rank === -1 && nodes[i].incoming === 0)
        ?? active.find(i => nodes[i].rank === -1)!;
      nodes[next].rank = rank;
      for (const i of nodes[next].next) nodes[i].incoming--;
    }
    for (const i of active) {
      const node = nodes[i], candidates = node.neighbors;
      if (candidates.length > MAX_OCCLUDERS) {
        candidates.sort((a, b) => a.distance - a.sphere.w - (b.distance - b.sphere.w));
        candidates.length = MAX_OCCLUDERS;
      }
      const order = active.length > 1 && candidates.length ? 1.6 + 1.25 * (node.rank + .5) / active.length : SHELL_ORDER;
      const gap = .2 / active.length;
      node.pass.use(candidates, order, gap);
      if (node.deck && candidates.length && active.length > 1) {
        node.deck.renderOrder = order + (node.deckOrder > SHELL_ORDER ? gap : -2 * gap);
      }
    }
  };
}
