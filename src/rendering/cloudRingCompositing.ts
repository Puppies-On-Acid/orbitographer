import * as THREE from 'three';

export const CLOUD_RING_LIMIT = 3;
/** Default order of the relayed deck front: after the near ring and its correction draws. */
export const CLOUD_RING_OVERLAY_ORDER = 3.25;

export interface CloudRingSheet {
  center: THREE.Vector3;
  normal: THREE.Vector3;
  /** Outer radius, inverse display-radius exponent and remapped inner edge. */
  radial: THREE.Vector3;
  profile: THREE.DataTexture;
}

export type CloudDeckMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

const CLOUD_RING_LIBRARY = `
uniform int cloudRingCount;
uniform bool cloudRingLate;
uniform vec3 cloudRingCenters[${CLOUD_RING_LIMIT}];
uniform vec3 cloudRingNormals[${CLOUD_RING_LIMIT}];
uniform vec3 cloudRingRadial[${CLOUD_RING_LIMIT}];
uniform sampler2D cloudRingProfile0;
uniform sampler2D cloudRingProfile1;
uniform sampler2D cloudRingProfile2;

float cloudRingTau( int i, float u ) {
  vec2 p = vec2( u, 0.5 );
  // This test only decides whether the sheet is present. Actual ring alpha
  // and footprint filtering are always computed by the ring material.
  if ( i == 0 ) return textureLod( cloudRingProfile0, p, 0.0 ).r;
  if ( i == 1 ) return textureLod( cloudRingProfile1, p, 0.0 ).r;
  return textureLod( cloudRingProfile2, p, 0.0 ).r;
}

bool cloudInFrontOfRing( vec3 P ) {
  vec3 rd = isOrthographic ? vec3( 0.0, 0.0, -1.0 ) : normalize( P );
  bool behindCloud = false;
  for ( int i = 0; i < cloudRingCount; ++i ) {
    vec3 n = cloudRingNormals[i], rel = P - cloudRingCenters[i];
    float vn = dot( rd, n );
    if ( abs( vn ) < 1e-6 ) continue;
    float delta = -dot( rel, n ) / vn;
    if ( delta + dot( P, rd ) <= 0.0 ) continue;
    vec3 radial = cloudRingRadial[i];
    float fraction = length( rel + delta * rd ) / radial.x;
    if ( fraction > 1.0 ) continue;
    float u = ( pow( fraction, radial.y ) - radial.z ) / ( 1.0 - radial.z );
    if ( u < 0.0 || cloudRingTau( i, u ) < 1e-4 ) continue;
    if ( delta <= 0.0 ) return false;
    behindCloud = true;
  }
  return behindCloud;
}`;

/** The visible front of a cloud deck is a separate transparent surface. Draw
 * it after a foreign ring only on rays where the ring is behind that surface.
 * The same texture, atmospheric lighting, alpha, and opaque depth test are
 * used on both paths. No new geometry, cloud texture or light state. */
export function splitCloudAroundRings(mesh: CloudDeckMesh) {
  const base = mesh.material;
  const late = base.clone();
  const compile = base.onBeforeCompile;
  const program = base.customProgramCacheKey();
  const common = {
    cloudRingCount: { value: 0 },
    cloudRingCenters: { value: Array.from({ length: CLOUD_RING_LIMIT }, () => new THREE.Vector3()) },
    cloudRingNormals: { value: Array.from({ length: CLOUD_RING_LIMIT }, () => new THREE.Vector3()) },
    cloudRingRadial: { value: Array.from({ length: CLOUD_RING_LIMIT }, () => new THREE.Vector3()) }
  };
  const profiles = Array.from({ length: CLOUD_RING_LIMIT }, () => ({ value: null as THREE.DataTexture | null }));
  for (const material of [base, late]) {
    material.onBeforeRender = base.onBeforeRender;
    material.customProgramCacheKey = () => program + ':ring-depth';
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(base, shader, renderer);
      Object.assign(shader.uniforms, common, { cloudRingLate: { value: material === late },
        cloudRingProfile0: profiles[0], cloudRingProfile1: profiles[1], cloudRingProfile2: profiles[2] });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>' + CLOUD_RING_LIBRARY)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          if ( cloudInFrontOfRing( -vViewPosition ) != cloudRingLate ) discard;`);
    };
    material.needsUpdate = true;
  }
  const overlay = new THREE.Mesh(mesh.geometry, late);
  // Parent it to the original deck so the two positions cannot diverge.
  overlay.visible = false;
  overlay.renderOrder = CLOUD_RING_OVERLAY_ORDER;
  overlay.raycast = () => {};
  mesh.add(overlay);
  return {
    /** `order` places the relayed front directly after a ring correction
     * drawn between depth-ranked atmospheres. */
    use(sheets: readonly CloudRingSheet[], order = CLOUD_RING_OVERLAY_ORDER) {
      overlay.renderOrder = order;
      common.cloudRingCount.value = sheets.length;
      overlay.visible = sheets.length > 0;
      for (const [i, sheet] of sheets.entries()) {
        common.cloudRingCenters.value[i].copy(sheet.center);
        common.cloudRingNormals.value[i].copy(sheet.normal);
        common.cloudRingRadial.value[i].copy(sheet.radial);
        profiles[i].value = sheet.profile;
      }
    },
    dispose() {
      overlay.removeFromParent();
      late.dispose();
    }
  };
}
