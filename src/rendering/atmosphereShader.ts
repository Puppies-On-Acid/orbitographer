import * as THREE from 'three';
import type { AtmosphereOptics } from '../domain/atmosphereOptics.ts';
import { ATMOSPHERE_MODEL_VERSION, MAX_LOCAL_ATMOSPHERE_ALTITUDE, atmosphereAltitudeScale } from '../domain/atmosphereOptics.ts';
import { ATMOSPHERE_SAMPLES, DENSE_CHORD_MIN_TRANSITION, DENSE_CHORD_TRANSITION_SCALE, DENSE_CLIP_STEPS, DENSE_CUTOFF_TAU, EXP_CAP, SHADOW_SOFTNESS, TAU_CAP } from '../domain/atmosphereScattering.ts';
import { PHYSICAL_LIGHT_SHADER_SOURCES } from './lightingDisplay.ts';
import { ECLIPSE_FRAGMENT_LIBRARY } from './eclipseShader.ts';

/**
 * M3 Priority 5 Stage A — GPU atmosphere shared by the planet surface, its
 * cloud deck and the limb shell, in the orrery and the inspector.
 *
 * GLSL mirror of the CPU reference `src/domain/atmosphereScattering.ts`
 * (same constants, sample placement and branches; tests pin the constants).
 * All atmosphere maths runs in VIEW-space orientation with the planet centre
 * as origin and the planet radius as unit, so it is independent of
 * LOG/REAL distances and EXAG/REAL radii. Stellar occlusion uses the physical
 * eclipse geometry at the physical altitude corresponding to each sample.
 *
 * The camera ray is reconstructed from the fragment's view-space position
 * (camera at the origin), never from a large camera-minus-centre difference.
 */
export const ATMOSPHERE_PROGRAM = ATMOSPHERE_MODEL_VERSION + ':chemistry-2:local-eclipse-2';
/** Forward-scattering brightening of thin, backlit cloud (dimensionless). */
export const CLOUD_FORWARD_SCATTER = 0.35;
export const CLOUD_FORWARD_G = 0.6;

export interface AtmosphereUniforms {
  atmoRayleigh: { value: THREE.Vector3 };
  atmoAbsorb: { value: THREE.Vector3 };
  atmoHaze: { value: THREE.Vector3 };
  atmoHazeAlbedo: { value: THREE.Vector3 };
  atmoMultiple: { value: THREE.Vector3 };
  atmoHazeG: { value: number };
  atmoAerosolAxis: { value: THREE.Vector3 };
  atmoAerosolShape: { value: THREE.Vector2 };
  atmoFlow: { value: number };
  atmoCloudContrast: { value: number };
  atmoH: { value: number };
  atmoHazeH: { value: number };
  atmoTop: { value: number };
  atmoAltitudeScale: { value: number };
  atmoSampleCount: { value: number };
  atmoRayHalves: { value: number };
  /** Radius of the mesh's geometry in planet radii (surface 1, cloud deck 1.012, shell 1 + top). */
  atmoLayer: { value: number };
}

export function createAtmosphereUniforms(o: AtmosphereOptics, layer: number): AtmosphereUniforms {
  const v = (x: readonly number[]) => new THREE.Vector3(x[0], x[1], x[2]);
  return {
    atmoRayleigh: { value: v(o.rayleighTau) }, atmoAbsorb: { value: v(o.absorptionTau) }, atmoHaze: { value: v(o.hazeTau) },
    atmoHazeAlbedo: { value: v(o.hazeAlbedo) }, atmoMultiple: { value: v(o.multipleScattering) }, atmoHazeG: { value: o.hazeG },
    atmoAerosolAxis: { value: new THREE.Vector3() }, atmoAerosolShape: { value: new THREE.Vector2() }, atmoFlow: { value: 0.5 }, atmoCloudContrast: { value: 1 },
    atmoH: { value: o.displayScaleHeight }, atmoHazeH: { value: o.hazeScaleHeight }, atmoTop: { value: o.topAltitude }, atmoLayer: { value: layer },
    atmoAltitudeScale: { value: atmosphereAltitudeScale(o) }, atmoSampleCount: { value: ATMOSPHERE_SAMPLES }, atmoRayHalves: { value: 2 }
  };
}

const f = (x: number) => Number.isInteger(x) ? x.toFixed(1) : String(x);

/** Vertex additions: planet centre and radius in view space (constant per draw). */
export const ATMOSPHERE_VERTEX_DECLARATIONS = `
uniform float atmoLayer;
uniform vec3 atmoAerosolAxis;
varying vec3 vAtmoAerosolAxis;
varying vec3 vAtmoCenter;
varying float vAtmoScale;
#ifdef ATMO_DENSE
varying vec3 vAtmoSpinAxis;
#endif`;
export const ATMOSPHERE_VERTEX_BODY = `
vAtmoCenter = ( modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
vAtmoScale = length( ( modelViewMatrix * vec4( 1.0, 0.0, 0.0, 0.0 ) ).xyz ) / atmoLayer;
vAtmoAerosolAxis = ( mat3( modelViewMatrix ) * atmoAerosolAxis ) / ( vAtmoScale * atmoLayer );
#ifdef ATMO_DENSE
vAtmoSpinAxis = normalize( modelViewMatrix[1].xyz );
#endif`;

/** Fragment library. Requires the physical-light uniforms to be declared first. */
export const ATMOSPHERE_FRAGMENT_LIBRARY = `
#define ATMO_SQRT_HALF_PI 1.2533141373155
#define ATMO_TAU_CAP ${f(TAU_CAP)}
#define ATMO_DENSE_CUTOFF ${f(DENSE_CUTOFF_TAU)}
#define ATMO_DENSE_CLIP ${DENSE_CLIP_STEPS}
#define ATMO_EXP_CAP ${f(EXP_CAP)}
#define ATMO_SHADOW_SOFTNESS ${f(SHADOW_SOFTNESS)}
uniform vec3 atmoRayleigh;
uniform vec3 atmoAbsorb;
uniform vec3 atmoHaze;
uniform vec3 atmoHazeAlbedo;
uniform vec3 atmoMultiple;
uniform float atmoHazeG;
uniform vec2 atmoAerosolShape;
#if defined( ATMO_DENSE ) || defined( ATMO_RING_PREFIX )
uniform float atmoFlow;
varying vec3 vAtmoSpinAxis;
#endif
uniform float atmoCloudContrast;
varying vec3 vAtmoAerosolAxis;
uniform float atmoH;
uniform float atmoHazeH;
uniform float atmoTop;
uniform float atmoLayer;
uniform float atmoAltitudeScale;
// Fixed by the host. Uniform loop bounds keep ANGLE/D3D11 from expanding
// the finite-disc solver at each sample and light slot.
uniform int atmoSampleCount;
uniform int atmoRayHalves;
varying vec3 vAtmoCenter;
varying float vAtmoScale;

// Relative column from altitude h (scale heights) to space along cos-zenith
// mu, planet X = R / H (Chapman grazing-incidence fit; see the CPU reference).
float atmoChapman( float X, float h, float mu ) {
  float c = ATMO_SQRT_HALF_PI * sqrt( X + h );
  if ( mu >= 0.0 ) return exp( -h ) * c / ( ( c - 1.0 ) * mu + 1.0 );
  float x0 = sqrt( max( 0.0, 1.0 - mu * mu ) ) * ( X + h );
  float c0 = ATMO_SQRT_HALF_PI * sqrt( x0 );
  return 2.0 * c0 * exp( min( X - x0, ATMO_EXP_CAP ) ) - exp( -h ) * c / ( ( c - 1.0 ) * -mu + 1.0 );
}
vec3 atmoDepth( float r, float mu ) {
  float h = max( r, 1.0 ) - 1.0;
  float gas = atmoChapman( 1.0 / atmoH, h / atmoH, mu );
  float aer = atmoChapman( 1.0 / atmoHazeH, h / atmoHazeH, mu );
  return ( atmoRayleigh + atmoAbsorb ) * gas + atmoHaze * aer;
}
float atmoLit( vec3 p, vec3 L ) {
  float r = length( p ), mu = dot( p, L ) / r;
  if ( mu >= 0.0 ) return 1.0;
  float tangent = r * sqrt( max( 0.0, 1.0 - mu * mu ) );
  float soft = ATMO_SHADOW_SOFTNESS * atmoH;
  return smoothstep( 1.0 - soft, 1.0 + soft, tangent );
}
vec3 atmoSun( vec3 p, vec3 L ) {
  float lit = atmoLit( p, L );
  if ( lit <= 0.0 ) return vec3( 0.0 );
  float r = length( p );
  return lit * exp( -min( atmoDepth( r, dot( p, L ) / r ), vec3( ATMO_TAU_CAP ) ) );
}
// Two-stream total transmittance (diffuse-incidence form), see the CPU reference.
float atmoTwoStreamT( float scatter, float tau, float g ) {
  float w = clamp( scatter / max( tau, 1e-9 ), 0.0, 1.0 );
  float g1 = 2.0 - w * ( 1.0 + g ), g2 = w * ( 1.0 - g );
  float l = sqrt( max( 0.0, g1 * g1 - g2 * g2 ) );
  if ( l * tau < 1e-6 ) return 1.0 / ( 1.0 + g1 * tau );
  float x = min( l * tau, 40.0 );
  return l / ( l * cosh( x ) + g1 * sinh( x ) );
}
// Diffuse skylight on a horizontal surface at p from direction L (fraction of
// that star's irradiance, cos(zenith) included).
vec3 atmoSkylight( vec3 p, vec3 L ) {
  float r = length( p ), mu = dot( p, L ) / r;
  if ( mu <= 0.0 ) return vec3( 0.0 );
  vec3 slant = min( atmoDepth( r, mu ), vec3( ATMO_TAU_CAP ) );
  vec3 scatter = atmoRayleigh + atmoHaze * atmoHazeAlbedo;
  vec3 extinction = max( atmoRayleigh + atmoAbsorb + atmoHaze, vec3( 1e-9 ) );
  vec3 sky;
  for ( int c = 0; c < 3; c ++ ) {
    float g = scatter[ c ] > 0.0 ? atmoHaze[ c ] * atmoHazeAlbedo[ c ] * atmoHazeG / scatter[ c ] : 0.0;
    float tau = slant[ c ];
    sky[ c ] = max( 0.0, atmoTwoStreamT( tau * scatter[ c ] / extinction[ c ], tau, g ) - exp( -tau ) );
  }
  return mu * sky;
}
float atmoAerosolPhase( float cosT ) {
  float g2 = atmoHazeG * atmoHazeG;
  return 0.1193662 * ( 1.0 - g2 ) * ( 1.0 + cosT * cosT ) /
    ( ( 2.0 + g2 ) * pow( max( 1e-6, 1.0 + g2 - 2.0 * atmoHazeG * cosT ), 1.5 ) );
}
vec3 atmoLightDirection( int i ) {
  return normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
}
void atmoAccumulate( inout vec3 sum, vec3 p, float r, vec3 toCam, vec3 sR, vec3 sA, vec3 weight, float ds ) {
  for ( int i = 0; i < physicalLightCount; i ++ ) {
    // Keep the phase and slant-depth approximation at the star centre.
    // Only the disc visible from this sample supplies incident irradiance.
    float visible = 1.0;
    if ( eclipseMask[ i ] != 0 ) {
      float altitude = min( ${f(MAX_LOCAL_ATMOSPHERE_ALTITUDE)}, max( 0.0, r - 1.0 ) * atmoAltitudeScale );
      float physicalR = 1.0 + altitude * eclipseAtmosphereScale;
      visible = eclipseVisible( i, p * ( physicalR / r ) );
      if ( visible <= 0.0 ) continue;
    }
    vec3 L = atmoLightDirection( i );
    float cosT = -dot( toCam, L ), muS = dot( p, L ) / r;
    float pr = 0.0596831 * ( 1.0 + cosT * cosT );
    vec3 single = ( sR * pr + sA * atmoAerosolPhase( cosT ) ) * atmoSun( p, L );
    // The existing local multiple-scatter source is fed by this same beam.
    vec3 multiple = ( sR + sA ) * atmoMultiple * ( 0.0795775 * smoothstep( -0.15, 0.25, muS ) * max( 0.0, muS ) );
    sum += physicalLightColor[ i ] * visible * ( single + multiple ) * weight * ds;
  }
}
#if defined( ATMO_DENSE ) || defined( ATMO_RING_PREFIX )
float atmoMinTau( vec3 tau ) { return min( tau.r, min( tau.g, tau.b ) ); }
vec3 atmoDenseRayDepth( vec3 p, vec3 toCam, vec3 camTau ) {
  float r = length( p );
  return max( vec3( 0.0 ), atmoDepth( r, dot( p, toCam ) / r ) - camTau );
}
// Coordinates at the outward intersection of an illustrative photosphere.
// Disk and limb use the same region for a grazing ray.
float atmoUpperContrast( vec3 p, vec3 toCam ) {
  if ( atmoAerosolShape.x <= 0.0 ) return 1.0;
  float photosphere = 1.0 + min( 0.75 * atmoTop, atmoH * log( 1.0 + atmoRayleigh.g + atmoAbsorb.g ) );
  vec3 impact = p - dot( p, toCam ) * toCam;
  float chord2 = photosphere * photosphere - dot( impact, impact );
  // A source region has depth. Soften the grazing intersection instead of
  // freezing the pattern abruptly at a sharp photosphere silhouette.
  float transition = max( ${f(DENSE_CHORD_MIN_TRANSITION)}, ${f(DENSE_CHORD_TRANSITION_SCALE)} * atmoHazeH );
  float front = sqrt( max( 1e-6, 0.5 * ( chord2 + sqrt( chord2 * chord2 + transition * transition ) ) ) );
  vec3 n = normalize( impact + toCam * front );
  float lat = dot( n, vAtmoSpinAxis );
  float x = dot( n, vAtmoAerosolAxis );
  float z = dot( n, cross( vAtmoSpinAxis, vAtmoAerosolAxis ) );
  float fine = atmoAerosolShape.y;
  float sheets = sin( lat * ( 9.0 + 5.0 * fine ) + 1.8 * sin( 5.0 * x - 4.0 * z ) + 0.6 * sin( 12.0 * z ) );
  float fields = 0.62 * sin( ( 4.0 + 3.0 * fine ) * x - 3.0 * lat + 1.7 * sin( 6.0 * z + 2.0 * lat ) )
               + 0.38 * sin( ( 6.0 + 5.0 * fine ) * z + 6.0 * lat + sin( 8.0 * x ) );
  return 1.0 + atmoAerosolShape.x * mix( fields, sheets, atmoFlow );
}
float atmoDenseExtent( vec3 origin, vec3 toCam, float len, vec3 camTau ) {
  if ( atmoMinTau( atmoDenseRayDepth( origin - toCam * len, toCam, camTau ) ) <= ATMO_DENSE_CUTOFF ) return len;
  float low = 0.0, high = len;
  for ( int j = 0; j < ATMO_DENSE_CLIP; j ++ ) {
    float middle = 0.5 * ( low + high );
    if ( atmoMinTau( atmoDenseRayDepth( origin - toCam * middle, toCam, camTau ) ) < ATMO_DENSE_CUTOFF )
      low = middle;
    else high = middle;
  }
  return high;
}
#endif
// Share the sample and light loops between the dilute and dense kernels.
// Only ring-prefix materials select the kernel at run time.
vec3 atmoSegment( vec3 start, vec3 dir, float len, vec3 toCam, vec3 camTau ) {
  vec3 sum = vec3( 0.0 );
  if ( len <= 0.0 ) return sum;
#if defined( ATMO_DENSE )
  const bool dense = true;
#elif defined( ATMO_RING_PREFIX )
  bool dense = ringAtmosphereDense;
#else
  const bool dense = false;
#endif
  bool forward = dot( dir, toCam ) > 0.0;
  vec3 origin = start, nearT = vec3( 1.0 );
  vec3 aerosolAlbedo = atmoHazeAlbedo;
  float extent = len, aerosolShade = 1.0, previousS = 0.0;
#if defined( ATMO_DENSE ) || defined( ATMO_RING_PREFIX )
  if ( dense ) {
    origin = forward ? start + dir * len : start;
    vec3 nearTau = atmoDenseRayDepth( origin, toCam, camTau );
    if ( atmoMinTau( nearTau ) >= ATMO_DENSE_CUTOFF ) return sum;
    extent = atmoDenseExtent( origin, toCam, len, camTau );
    nearT = exp( -min( nearTau, vec3( ATMO_TAU_CAP ) ) );
    aerosolAlbedo = min( vec3( 1.0 ), atmoHazeAlbedo * atmoUpperContrast( start, toCam ) );
  }
#endif
  if ( !dense && atmoAerosolShape.x > 0.0 ) {
    float latitude = dot( normalize( start ), vAtmoAerosolAxis );
    aerosolShade += atmoAerosolShape.x * cos( latitude * atmoAerosolShape.y * 6.2831853 );
  }
  float samples = float( atmoSampleCount );
  for ( int k = 0; k < atmoSampleCount; k ++ ) {
    float u = ( float( k ) + ( dense ? 1.0 : 0.5 ) ) / samples;
    float s = extent * ( dense && forward ? u * ( 2.0 - u ) : u * u );
    vec3 p = dense ? origin - toCam * ( 0.5 * ( previousS + s ) ) : start + dir * s;
    float r = length( p ), h = max( 0.0, r - 1.0 );
    float fade = 1.0 - smoothstep( 0.85 * atmoTop, atmoTop, h );
    float gas = exp( -h / atmoH ) / atmoH, aero = exp( -h / atmoHazeH ) / atmoHazeH;
    vec3 sR, sA, weight;
    float ds = 1.0;
#if defined( ATMO_DENSE ) || defined( ATMO_RING_PREFIX )
    if ( dense ) {
      vec3 farT = exp( -min( atmoDenseRayDepth( origin - toCam * s, toCam, camTau ), vec3( ATMO_TAU_CAP ) ) );
      vec3 extinction = ( atmoRayleigh + atmoAbsorb ) * gas + atmoHaze * aero;
      sR = atmoRayleigh * gas;
      sA = atmoHaze * aerosolAlbedo * aero;
      weight = max( vec3( 0.0 ), nearT - farT ) / max( vec3( 1e-30 ), extinction ) * fade;
      previousS = s;
      nearT = farT;
    } else
#endif
    {
      sR = atmoRayleigh * ( gas * fade );
      sA = atmoHaze * atmoHazeAlbedo * ( ( aero * fade ) * aerosolShade );
      weight = exp( -min( max( atmoDepth( r, dot( p, toCam ) / r ) - camTau, vec3( 0.0 ) ), vec3( ATMO_TAU_CAP ) ) );
      ds = len * 2.0 * u / samples;
    }
    atmoAccumulate( sum, p, r, toCam, sR, sA, weight, ds );
  }
  return sum;
}
// Aerial perspective of a visible surface / cloud point.
vec3 atmoAerial( vec3 point, vec3 toCam, float camDist, out vec3 T ) {
  float top = 1.0 + atmoTop;
  float b = dot( point, toCam ), c = dot( point, point ) - top * top;
  float toTop = -b + sqrt( max( 0.0, b * b - c ) );
  vec3 camTau = vec3( 0.0 );
  if ( camDist < toTop ) {
    vec3 cam = point + toCam * camDist;
    float rc = length( cam );
    camTau = atmoDepth( rc, dot( cam, toCam ) / rc );
  }
  vec3 S = atmoSegment( point, toCam, min( camDist, toTop ), toCam, camTau );
  float r = length( point );
  T = exp( -min( max( atmoDepth( r, dot( point, toCam ) / r ) - camTau, vec3( 0.0 ) ), vec3( ATMO_TAU_CAP ) ) );
  return S;
}
// Integrate the limb to the shell exit, opaque ground or an intervening sheet.
vec3 atmoSkyTo( vec3 q, vec3 rd, float camDist, float limit, out vec3 T ) {
  float top = 1.0 + atmoTop;
  vec3 toCam = -rd;
  float sq = -dot( q, rd );
  vec3 mid = q + rd * sq;
  float b2 = dot( mid, mid );
  float halfChord = sqrt( max( 0.0, top * top - b2 ) );
  float sCam = -sq - camDist;
  float sStart = max( -halfChord, sCam ), sEnd = min( halfChord, limit );
  T = vec3( 1.0 );
  if ( !( sEnd > sStart ) ) return vec3( 0.0 );
  if ( b2 < 1.0 ) {
    float sHit = min( sEnd, -sqrt( 1.0 - b2 ) );
    if ( sCam < sHit ) sEnd = sHit;
  }
  float sMid = min( sEnd, max( sStart, 0.0 ) );
  vec3 camTau = vec3( 0.0 );
  if ( sCam > -halfChord ) {
    vec3 cam = mid + rd * sCam;
    float rc = length( cam );
    camTau = atmoDepth( rc, dot( cam, toCam ) / rc );
  }
  vec3 centre = mid + rd * sMid;
  vec3 S = vec3( 0.0 );
  for ( int i = 0; i < atmoRayHalves; i++ ) {
    S += atmoSegment( centre, i == 0 ? toCam : rd,
      i == 0 ? sMid - sStart : sEnd - sMid, toCam, camTau );
  }
  vec3 exitPoint = mid + rd * sEnd;
  float re = length( exitPoint );
  T = exp( -min( max( atmoDepth( re, dot( exitPoint, toCam ) / re ) - camTau, vec3( 0.0 ) ), vec3( ATMO_TAU_CAP ) ) );
  return S;
}
vec3 atmoSky( vec3 q, vec3 rd, float camDist, out vec3 T ) {
  return atmoSkyTo( q, rd, camDist, 1e20, T );
}`;

/** Light uniform declarations (same names as physicalLightMaterial; read-only). */
export const ATMOSPHERE_LIGHT_DECLARATIONS = `
#define PHYSICAL_LIGHT_MAX ${PHYSICAL_LIGHT_SHADER_SOURCES}
uniform vec3 physicalLightDirection[PHYSICAL_LIGHT_MAX];
uniform vec3 physicalLightColor[PHYSICAL_LIGHT_MAX];
uniform int physicalLightCount;
${ECLIPSE_FRAGMENT_LIBRARY}
uniform vec3 physicalLightFloor;`;

/** Surface/cloud point (planet units, view orientation) from Three's vViewPosition. */
export const ATMOSPHERE_SURFACE_POINT = `
vec3 atmoSurfacePoint() {
  return normalize( ( -vViewPosition - vAtmoCenter ) / vAtmoScale ) * atmoLayer;
}`;

/** The exact light-colour line written by physicalLightMaterial's standard loop. */
export const PHYSICAL_LIGHT_COLOR_LINE = 'directLight.color = physicalLightColor[ i ] * eclipseVis[ i ];';
