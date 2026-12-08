import * as THREE from 'three';
import {
  ECLIPSE_MAX_OCCLUDERS, ECLIPSE_MODEL_VERSION, ECLIPSE_PATTERN, ECLIPSE_SAMPLE_SPACING, ECLIPSE_UNION_SAMPLES
} from '../domain/eclipses.ts';
import type { EclipseGeometry } from '../domain/eclipses.ts';
import { PHYSICAL_LIGHT_SHADER_SOURCES } from './lightingDisplay.ts';

/**
 * M5 Package E (ORR-089): GPU mirror of `domain/eclipses.ts`
 * (`eclipseVisibleFraction`). Every planetary program (surface, gas, cloud
 * deck, atmosphere shell, rings) multiplies each star's display colour by
 * that star's own visible fraction at the shaded point; nothing else in the
 * lighting contract changes. With no possible occluder (all masks zero) the
 * factor is exactly 1.0, so output is bit-identical to the pre-eclipse
 * programs.
 *
 * Frames: uniforms hold receiver-centred vectors in receiver radii in the
 * view's WORLD frame (orrery: system display orientation applied; inspector:
 * its own rotation), exactly like `physicalLightDirection`. A shader point
 * is given in VIEW orientation (receiver radii) and rotated back to world
 * with the transpose of the view rotation.
 */
export const ECLIPSE_PROGRAM = ECLIPSE_MODEL_VERSION + ':chord-cull:local-volume';

export interface EclipseUniforms {
  eclipseSource: { value: THREE.Vector4[] };
  eclipseOccluder: { value: THREE.Vector4[] };
  eclipseMask: { value: number[] };
  eclipseAtmosphereScale: { value: number };
  /** Occluder slots in use: a UNIFORM loop bound (see the GLSL note on
   * loop bounds below). Written by writeEclipseUniforms. */
  eclipseOccluderCount: { value: number };
}

export function createEclipseUniforms(): EclipseUniforms {
  return {
    eclipseSource: { value: Array.from({ length: PHYSICAL_LIGHT_SHADER_SOURCES }, () => new THREE.Vector4()) },
    eclipseOccluder: { value: Array.from({ length: ECLIPSE_MAX_OCCLUDERS }, () => new THREE.Vector4()) },
    eclipseMask: { value: Array(PHYSICAL_LIGHT_SHADER_SOURCES).fill(0) },
    eclipseAtmosphereScale: { value: 1 },
    eclipseOccluderCount: { value: 0 }
  };
}

const scratch = new THREE.Vector3();
/** Write one receiver's geometry (null = no eclipse possible). `rotation`
 * converts physical/world vectors into this view's world frame, exactly as
 * `writePhysicalLights` does for light directions. Only slots below
 * `count` (the light slots actually drawn) can carry a mask. */
export function writeEclipseUniforms(uniforms: EclipseUniforms, geometry: EclipseGeometry | null | undefined,
  rotation: THREE.Quaternion | null, count: number) {
  uniforms.eclipseAtmosphereScale.value = geometry?.atmosphereScale ?? 1;
  for (let i = 0; i < PHYSICAL_LIGHT_SHADER_SOURCES; i++) {
    const s = geometry?.sources[i] ?? null, target = uniforms.eclipseSource.value[i];
    const mask = i < count && s ? geometry!.masks[i] ?? 0 : 0;
    uniforms.eclipseMask.value[i] = mask;
    if (!mask || !s) { target.set(0, 0, 0, 0); continue; }
    scratch.set(s.x, s.y, s.z);
    if (rotation) scratch.applyQuaternion(rotation);
    target.set(scratch.x, scratch.y, scratch.z, s.radius);
  }
  uniforms.eclipseOccluderCount.value = Math.min(ECLIPSE_MAX_OCCLUDERS, geometry?.occluders.length ?? 0);
  for (let k = 0; k < ECLIPSE_MAX_OCCLUDERS; k++) {
    const o = geometry?.occluders[k], target = uniforms.eclipseOccluder.value[k];
    if (!o) { target.set(0, 0, 0, 0); continue; }
    scratch.set(o.x, o.y, o.z);
    if (rotation) scratch.applyQuaternion(rotation);
    target.set(scratch.x, scratch.y, scratch.z, o.radius);
  }
}

const f = (x: number) => x.toPrecision(9);
const PATTERN = ECLIPSE_PATTERN.map(([x, y]) => `vec2( ${f(x)}, ${f(y)} )`).join(', ');

/**
 * Uniforms + functions. Requires PHYSICAL_LIGHT_MAX and physicalLightCount
 * to be declared before it. `eclipseEvaluate` caches visibility for the
 * surface, cloud or ring point. Atmospheric transport evaluates visibility
 * at its own sample points using uniform-bounded loops to limit inlining.
 */
export const ECLIPSE_FRAGMENT_LIBRARY = `
#define ECLIPSE_MAX ${ECLIPSE_MAX_OCCLUDERS}
#define ECLIPSE_SAMPLES ${ECLIPSE_UNION_SAMPLES}
uniform vec4 eclipseSource[ PHYSICAL_LIGHT_MAX ];
uniform vec4 eclipseOccluder[ ECLIPSE_MAX ];
uniform int eclipseMask[ PHYSICAL_LIGHT_MAX ];
uniform int eclipseOccluderCount;
uniform float eclipseAtmosphereScale;
const vec2 ECLIPSE_PATTERN[ ECLIPSE_SAMPLES ] = vec2[ ECLIPSE_SAMPLES ]( ${PATTERN} );
float eclipseVis[ PHYSICAL_LIGHT_MAX ];
// Accurate arcsine (~1e-7 rad): the built-in asin of ANGLE/D3D11 drivers was
// measured ~1e-4 rad off for small arguments, which visibly moved umbra
// edges of small stellar discs. Taylor series to x^15 on [0, 0.5]; larger
// arguments use asin(x) = pi/2 - 2 asin(sqrt((1 - x) / 2)).
float eclipseAsinSeries( float x ) {
  float x2 = x * x;
  return x * ( 1.0 + x2 * ( 0.16666667 + x2 * ( 0.075 + x2 * ( 0.044642857 + x2 * ( 0.030381944
    + x2 * ( 0.022372159 + x2 * ( 0.017352764 + x2 * 0.013964844 ) ) ) ) ) ) );
}
float eclipseAsin( float x ) {
  float ax = clamp( abs( x ), 0.0, 1.0 );
  float r = ax <= 0.5 ? eclipseAsinSeries( ax ) : 1.5707963 - 2.0 * eclipseAsinSeries( sqrt( 0.5 * ( 1.0 - ax ) ) );
  return x < 0.0 ? -r : r;
}
float eclipseSegment( float r, float h ) {
  float t = 4.0 * eclipseAsin( sqrt( clamp( h / ( 2.0 * r ), 0.0, 1.0 ) ) );
  float t2 = t * t;
  return 0.5 * r * r * ( t < 0.1 ? t * t2 * ( 1.0 - t2 / 20.0 ) / 6.0 : t - sin( t ) );
}
// Fraction of the unit source disc covered by a disc of radius b at
// separation c (cb = c - b from the angles). See discCoveredFraction.
float eclipseCovered( float b, float c, float cb ) {
  if ( c >= 1.0 + b ) return 0.0;
  if ( cb <= -1.0 ) return 1.0;
  if ( c <= 1.0 - b ) return b * b;
  float d1 = ( cb * ( c + b ) + 1.0 ) / ( 2.0 * c );
  return clamp( ( eclipseSegment( 1.0, 1.0 - d1 ) + eclipseSegment( b, d1 - cb ) ) / PI, 0.0, 1.0 );
}
// Visible fraction of light slot i's star from point pView (receiver radii,
// view orientation). Union of several occluders without double counting.
float eclipseVisible( int i, vec3 pView ) {
  int mask = eclipseMask[ i ];
  if ( mask == 0 ) return 1.0;
  vec3 p = ( vec4( pView, 0.0 ) * viewMatrix ).xyz;
  vec4 src = eclipseSource[ i ];
  vec3 toS = src.xyz - p;
  float dS = length( toS );
  if ( dS <= src.w ) return 1.0;
  vec3 uS = toS / dS;
  float sinA = src.w / dS;
  float chordBoundA = sinA * ( 1.0 + sinA * sinA );
  float a = 0.0;
  float sumA = 0.0, maxA = 0.0;
  int n = 0;
  float bs[ ECLIPSE_MAX ];
  float cs[ ECLIPSE_MAX ];
  vec3 us[ ECLIPSE_MAX ];
  for ( int k = 0; k < eclipseOccluderCount; k ++ ) {
    if ( ( mask & ( 1 << k ) ) == 0 ) continue;
    vec4 o = eclipseOccluder[ k ];
    vec3 toO = o.xyz - p;
    float dO = length( toO );
    if ( dO <= o.w ) return 0.0;
    if ( dO >= dS ) continue;
    vec3 uO = toO / dO;
    float sinB = o.w / dO, chord = length( uO - uS );
    // For x in [0, pi/2], 2 sin(x/2) <= sin(x) * (1 + sin(x)^2).
    // The sum of the two bounds encloses the sum-angle chord, so only
    // certainly disjoint discs skip the angular overlap calculation.
    if ( chord > chordBoundA + sinB * ( 1.0 + sinB * sinB ) + 2e-7 ) continue;
    if ( a == 0.0 ) a = eclipseAsin( sinA );
    float bAng = eclipseAsin( sinB );
    float cAng = 2.0 * eclipseAsin( min( 1.0, 0.5 * chord ) );
    float area = eclipseCovered( bAng / a, cAng / a, ( cAng - bAng ) / a );
    if ( area <= 0.0 ) continue;
    if ( area >= 1.0 ) return 0.0;
    sumA += area;
    maxA = max( maxA, area );
    bs[ n ] = bAng / a; cs[ n ] = cAng / a; us[ n ] = uO;
    n ++;
  }
  if ( n == 0 ) return 1.0;
  if ( n == 1 ) return 1.0 - sumA;
  vec3 t1 = us[ 0 ] - uS * dot( uS, us[ 0 ] );
  if ( length( t1 ) <= 1e-9 ) t1 = cross( uS, abs( uS.x ) < 0.9 ? vec3( 1.0, 0.0, 0.0 ) : vec3( 0.0, 1.0, 0.0 ) );
  t1 = normalize( t1 );
  vec3 t2 = cross( uS, t1 );
  vec2 centre[ ECLIPSE_MAX ];
  for ( int j = 0; j < ECLIPSE_MAX; j ++ ) {
    if ( j >= n ) break;
    vec3 w = us[ j ] - uS * dot( uS, us[ j ] );
    vec2 e = vec2( dot( w, t1 ), dot( w, t2 ) );
    float l = length( e );
    centre[ j ] = l > 0.0 ? e / l * cs[ j ] : vec2( cs[ j ], 0.0 );
  }
  float total = 0.0, unionS = 0.0;
  for ( int k = 0; k < ECLIPSE_SAMPLES; k ++ ) {
    vec2 s = ECLIPSE_PATTERN[ k ];
    float best = 0.0;
    for ( int j = 0; j < ECLIPSE_MAX; j ++ ) {
      if ( j >= n ) break;
      float m = clamp( ( bs[ j ] - length( s - centre[ j ] ) ) / ${f(ECLIPSE_SAMPLE_SPACING)} + 0.5, 0.0, 1.0 );
      total += m;
      best = max( best, m );
    }
    unionS += best;
  }
  float covered = min( min( 1.0, sumA ), max( maxA, sumA - ( total - unionS ) / float( ECLIPSE_SAMPLES ) ) );
  return 1.0 - covered;
}
void eclipseEvaluate( vec3 pView ) {
  for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) eclipseVis[ i ] = 1.0;
  // Loop bounds (measured, ANGLE/D3D11): with ALL bounds constant the
  // compiler unrolled lights x occluders x samples (8 x 8 x 48), ~2-2.9 s
  // per program, the cause of the Package E 5-10 s freezes. The light loop
  // and the occluder collection are uniform-bounded (never unrolled, so
  // eclipseVisible is inlined once: 0.2-0.9 s per program). The 48-sample
  // loop and the inner occluder loops keep constant bounds (with break):
  // indices stay compile-time constants, which kept the worst-case fragment
  // cost at the Phase 1 level (all-uniform bounds were ~4x slower).
  for ( int i = 0; i < physicalLightCount; i ++ ) eclipseVis[ i ] = eclipseVisible( i, pView );
}`;

/** Vertex additions for MeshStandardMaterial programs: receiver centre in view space. */
export const ECLIPSE_VERTEX_DECLARATIONS = `
varying vec3 vEclipseCenter;`;
export const ECLIPSE_VERTEX_BODY = `
vEclipseCenter = ( modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;`;
/** Fragment surface point (receiver radii, view orientation); needs vViewPosition. */
export const ECLIPSE_SURFACE_POINT = `
uniform float eclipseLayer;
varying vec3 vEclipseCenter;
vec3 eclipseSurfacePoint() {
  return normalize( -vViewPosition - vEclipseCenter ) * ( 1.0 + ( eclipseLayer - 1.0 ) * eclipseAtmosphereScale );
}`;
/** Inserted right after `#include <clipping_planes_fragment>` in main(). */
export const ECLIPSE_MAIN_START = `
eclipseEvaluate( eclipseSurfacePoint() );`;
