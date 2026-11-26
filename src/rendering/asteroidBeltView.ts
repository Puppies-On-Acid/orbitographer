import * as THREE from 'three';
import { BELT_COMPOSITIONS, BELT_LOD, BELT_MAX_POPULATIONS, BELT_RECIPE_VERSION, BELT_THICKNESS, beltClock, beltVisibleCount } from '../domain/asteroidBelts.ts';
import type { BeltParticles, ResolvedBelt } from '../domain/asteroidBelts.ts';
import type { BeltDisplayMapping } from '../domain/asteroidBeltPlaceholder.ts';
import type { Vector3 } from '../domain/types.ts';
import { BELT_DISPLAY_CONSTANTS, BELT_SHADING } from './asteroidBeltShading.ts';
import type { BeltLightInputs } from './asteroidBeltShading.ts';

/**
 * M3 Priority 8 — GPU asteroid belts (orrery).
 *
 * One `THREE.Points` draw per belt. Particle attributes are static and
 * mode-independent (display-area fraction q, angle, vertical sigma units,
 * size, brightness, population, shape seed); the recorded radial bounds,
 * display mapping, thickness and lights are uniforms, so LOG/REAL and
 * EXAG/REAL switches, time and lighting never regenerate or re-upload
 * geometry. Level of detail draws a prefix of the randomly ordered pool
 * (`setDrawRange`), sized to a restrained screen coverage of the projected
 * annulus; distant belts read as a sparse speckled band, closer views reveal
 * the whole pool with lit, irregular rock sprites. Belts never write depth
 * and are never pickable (selection is by the journal belt-cluster entry).
 *
 * Shading mirrors asteroidBeltShading.ts (Priority 3.5 per-star physical
 * lighting with a per-particle display key; neutral Exploration cue only in
 * Exploration mode). No self-illumination, no additive blending, no bloom.
 *
 * Motion (belts-2): each particle's fixed PHYSICAL orbit radius (from q and
 * the recorded bounds, mode independent) gives a circular Keplerian rate in
 * fixed-point revolutions per tick; the CPU uploads only the exact clock
 * (ticks mod 2^32 + fraction, asteroidBelts.ts `beltClock`). uint products
 * wrap modulo 2^32, so phases stay exact at any warp or date; inner
 * particles orbit faster (differential rotation, never a rigid belt).
 */
export const BELT_PROGRAM = 'belts-2:' + BELT_RECIPE_VERSION;
/** CSS-pixel sprite limits: floor (unresolved swarm) and near-camera fade.
 * The world-space sprite radius comes from `beltSpriteRadius` (size mode
 * only; independent of the belt's radius, width and orbital distance). */
export const BELT_SPRITE_PX = Object.freeze({ min: 1.5, fadeStart: 40, fadeEnd: 72 });

/**
 * CPU mirror of the vertex shader's sprite size and visibility for one
 * particle (tests and diagnostics). `depth` = view-space distance along the
 * camera axis; `projectionY` = projectionMatrix[1][1]; sizes in device px.
 */
export function beltSpritePixels(spriteRadius: number, sizeClass: number, depth: number, projectionY: number,
  viewportHeightPx: number, pixelRatio: number, highlight = 0): { px: number; drawnPx: number; alpha: number } {
  const worldRadius = spriteRadius * sizeClass * (1 + 0.35 * highlight);
  const px = 2 * worldRadius * projectionY * 0.5 * viewportHeightPx / Math.max(depth, 1e-20);
  const minPx = BELT_SPRITE_PX.min * pixelRatio;
  const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let alpha = Math.min(1, Math.max(0, 0.42 + 0.11 * sizeClass)) * (1 - smooth(0, minPx, px)) + smooth(0, minPx, px);
  alpha *= 1 - smooth(BELT_SPRITE_PX.fadeStart * pixelRatio, BELT_SPRITE_PX.fadeEnd * pixelRatio, px);
  return { px, drawnPx: Math.max(px, minPx), alpha };
}
export const BELT_BOUNDS_COLOR = 0xe5b677;

const f = (x: number) => Number.isInteger(x) ? x.toFixed(1) : String(x);
const OTHERS = BELT_SHADING.otherSources;

export const BELT_VERTEX_SHADER = `
#define OTHER_MAX ${OTHERS}
#define DISPLAY_KEY ${f(BELT_DISPLAY_CONSTANTS.key)}
#define KEY_P ${f(BELT_DISPLAY_CONSTANTS.p)}
#define KEY_Q ${f(BELT_DISPLAY_CONSTANTS.q)}
#define MAX_GAIN ${BELT_DISPLAY_CONSTANTS.maxGain.toExponential(9)}
#define DISC_FACTOR ${f(BELT_SHADING.discFactor)}
#define CUE_FLOOR ${f(BELT_SHADING.cueFloor)}
#define CUE_SLOPE ${f(BELT_SHADING.cueSlope)}
#define NO_LIGHT_CUE ${f(BELT_SHADING.noLightCue)}
#define CUE_MIN_ALBEDO ${f(BELT_SHADING.cueMinAlbedo)}
#define LOCATOR ${f(BELT_SHADING.locator)}
#define EXPLORATION_FLOOR ${f(BELT_SHADING.floor)}
#define MAX_POPULATIONS ${BELT_MAX_POPULATIONS}
#include <common>
attribute vec4 look;
uniform float beltInner;
uniform float beltOuter;
uniform float beltAspect;
uniform float beltCap;
// Recorded bounds / reference radius sqrt(Ri Ro): fixed physical orbit radii.
uniform float beltInnerRel;
uniform float beltOuterRel;
// Exact clock (asteroidBelts.ts beltClock) and rate at the reference radius.
uniform uint beltTicks;
uniform float beltTickFraction;
uniform float beltRevPerTick;
uniform float beltSpriteScale;
uniform float beltViewportHeight;
uniform float beltPixelRatio;
uniform float beltMaxPointSize;
uniform float beltCount;
uniform float beltHighlight;
uniform vec3 beltPopAlbedo[MAX_POPULATIONS];
uniform float beltPopGlint[MAX_POPULATIONS];
uniform float beltHostOn;
uniform vec3 beltHostRgb;
uniform float beltHostY;
uniform vec3 beltOtherDir[OTHER_MAX];
uniform vec3 beltOtherRgb[OTHER_MAX];
uniform int beltOtherCount;
uniform float beltOtherY;
uniform float beltReferenceY;
// lightingDisplay.ts observerAdaptation(E_a): display-only exposure, >= 1.
uniform float beltObserverGain;
uniform float beltExploration;
varying vec3 vDisc;
varying vec3 vAlbedo;
varying vec3 vEffColor;
varying vec3 vEffDir;
varying vec3 vCueColor;
varying vec3 vCueDir;
varying vec3 vLocator;
varying float vCue;
varying float vPx;
varying float vAlpha;
varying float vShape;
varying float vGlint;
varying vec3 vHalf;

float beltDisplayKey( float y ) {
  if ( !( y > 0.0 ) || !( beltReferenceY > 0.0 ) ) return 0.0;
  float x = y / beltReferenceY;
  float shaped = x <= 1.0 ? pow( x, KEY_P ) : 1.0 + ( KEY_P / KEY_Q ) * ( 1.0 - pow( x, -KEY_Q ) );
  return min( DISPLAY_KEY * shaped, y * MAX_GAIN * beltObserverGain );
}
// planetVisibility.ts visibilityStrength(), Exploration only.
float beltVisibility( float key ) {
  if ( beltExploration < 0.5 ) return 0.0;
  float k = key > 0.0 ? key : 0.0;
  // Level from the unadapted absolute key; fade from the displayed key.
  float absoluteKey = min( k / max( beltObserverGain, 1.0 ), k );
  float adaptation = max( 0.0, log( 1e-18 + absoluteKey ) / log( 10.0 ) + 18.0 );
  float level = 0.3 + 0.4 * adaptation / ( adaptation + 8.0 );
  float t = min( 1.0, k / 2.0 );
  return level * ( 1.0 - t * t * ( 3.0 - 2.0 * t ) );
}
float lambertPhase( float cosAlpha ) {
  float a = acos( clamp( cosAlpha, -1.0, 1.0 ) );
  return ( sin( a ) + ( PI - a ) * cos( a ) ) / PI;
}
float luma( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }

void main() {
  float q = position.x;
  // Physical orbit radius / reference radius: fixed per particle, the same
  // in every scale mode (lighting and motion never use display coordinates).
  float rho = sqrt( beltInnerRel * beltInnerRel + q * ( beltOuterRel * beltOuterRel - beltInnerRel * beltInnerRel ) );
  float theta = position.y;
  if ( beltRevPerTick > 0.0 ) {
    // Circular Keplerian rate n ~ rho^-1.5 in 2^-32 revolution units per tick.
    float rate = min( beltRevPerTick * pow( rho, -1.5 ) * 4294967296.0, 4294967040.0 );
    uint n = uint( rate );
    uint whole = n * beltTicks; // wraps modulo 2^32: exact fractional revolutions
    theta += 6.2831853 * fract( float( whole ) / 4294967296.0 + float( n ) * beltTickFraction / 4294967296.0 );
  }
  float r = sqrt( beltInner * beltInner + q * ( beltOuter * beltOuter - beltInner * beltInner ) );
  float sigma = min( beltAspect * r, beltCap );
  vec3 local = vec3( r * cos( theta ), r * sin( theta ), position.z * sigma );
  vec4 world = modelMatrix * vec4( local, 1.0 );
  vec4 mv = viewMatrix * world;
  gl_Position = projectionMatrix * mv;

  int population = int( look.z + 0.5 );
  vec3 albedo = beltPopAlbedo[ 0 ];
  float glint = beltPopGlint[ 0 ];
  for ( int i = 1; i < MAX_POPULATIONS; i ++ ) if ( i == population ) { albedo = beltPopAlbedo[ i ]; glint = beltPopGlint[ i ]; }
  albedo *= look.y;

  vec3 V = isOrthographic ? normalize( vec3( viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2] ) ) : normalize( cameraPosition - world.xyz );
  float hostScale = beltHostOn > 0.5 ? 1.0 / max( rho * rho, 1e-12 ) : 0.0;
  float y = beltOtherY + beltHostY * hostScale;
  float key = beltDisplayKey( y );
  float gain = y > 0.0 && key > 0.0 ? key / y : 0.0;

  vec3 disc = vec3( 0.0 ), eff = vec3( 0.0 ), dirSum = vec3( 0.0 );
  float wSum = 0.0, phaseCue = 0.0;
  if ( gain > 0.0 && beltHostOn > 0.5 ) {
    vec3 L = normalize( ( modelMatrix * vec4( -local, 0.0 ) ).xyz );
    vec3 E = beltHostRgb * hostScale * gain;
    float phase = lambertPhase( dot( L, V ) );
    float w = luma( beltHostRgb ) * hostScale;
    disc += E * phase; eff += E; dirSum += L * luma( E );
    wSum += w; phaseCue += w * phase;
  }
  if ( gain > 0.0 ) for ( int i = 0; i < OTHER_MAX; i ++ ) {
    if ( i >= beltOtherCount ) break;
    vec3 L = beltOtherDir[ i ];
    vec3 E = beltOtherRgb[ i ] * gain;
    float phase = lambertPhase( dot( L, V ) );
    float w = luma( beltOtherRgb[ i ] );
    disc += E * phase; eff += E; dirSum += L * luma( E );
    wSum += w; phaseCue += w * phase;
  }
  float cueStrength = beltVisibility( key );
  float cuePhase = wSum > 0.0 ? DISC_FACTOR * phaseCue / wSum : NO_LIGHT_CUE * DISC_FACTOR;
  float albedoLuma = luma( albedo );
  vec3 cueColor = albedo * ( albedoLuma > 0.0 ? max( 1.0, CUE_MIN_ALBEDO / albedoLuma ) : 0.0 );
  // Exploration only: neutral night-side locator, a fixed fraction of this
  // particle's own full-phase display brightness (zero without light).
  // plus a constant neutral floor (identifiable belts in dim systems).
  float locator = beltExploration > 0.5 ? LOCATOR * key : 0.0;
  float floorCue = beltExploration > 0.5 ? EXPLORATION_FLOOR : 0.0;
  vDisc = ( DISC_FACTOR * albedo * disc + albedo * cueStrength * ( CUE_FLOOR + CUE_SLOPE * cuePhase ) + cueColor * ( locator * DISC_FACTOR + floorCue ) ) / PI;
  vLocator = cueColor * ( locator + floorCue / DISC_FACTOR );
  vAlbedo = albedo;
  vEffColor = eff;
  vec3 effWorld = length( dirSum ) > 0.0 ? normalize( dirSum ) : V;
  vEffDir = normalize( ( viewMatrix * vec4( effWorld, 0.0 ) ).xyz );
  vCueColor = albedo * cueStrength;
  vCueDir = wSum > 0.0 ? vEffDir : vec3( 0.0, 0.0, 1.0 );
  vCue = wSum > 0.0 ? 1.0 : NO_LIGHT_CUE;
  vHalf = normalize( vEffDir + vec3( 0.0, 0.0, 1.0 ) );
  // Unresolved metal facets: a seeded facet normal glints only when it
  // bisects the light and view directions (restrained, view-dependent).
  float fa = look.w * 43.98229715, fz = fract( look.w * 31.7 ) * 2.0 - 1.0;
  vec3 facet = vec3( sqrt( 1.0 - fz * fz ) * cos( fa ), sqrt( 1.0 - fz * fz ) * sin( fa ), fz );
  float sparkle = glint * pow( max( dot( facet, normalize( effWorld + V ) ), 0.0 ), 24.0 );
  vDisc += DISC_FACTOR * albedo * disc * 2.5 * sparkle / PI;
  vGlint = glint;
  vShape = look.w;

  // Sprite size: illustrative clump radius, floored to an unresolved swarm.
  float worldRadius = beltSpriteScale * look.x * ( 1.0 + 0.35 * beltHighlight );
  float viewScale = isOrthographic ? length( modelMatrix[0].xyz ) : 1.0 / max( -mv.z, 1e-20 );
  float px = worldRadius * projectionMatrix[ 1 ][ 1 ] * beltViewportHeight * viewScale;
  float minPx = ${f(BELT_SPRITE_PX.min)} * beltPixelRatio;
  float alpha = mix( clamp( 0.42 + 0.11 * look.x, 0.0, 1.0 ), 1.0, smoothstep( 0.0, minPx, px ) );
  // Near-camera rocks fade out instead of becoming screen-filling blobs.
  alpha *= 1.0 - smoothstep( ${f(BELT_SPRITE_PX.fadeStart)} * beltPixelRatio, ${f(BELT_SPRITE_PX.fadeEnd)} * beltPixelRatio, px );
  // Level-of-detail prefix: the last 15 % of the drawn range fades in.
  alpha *= 1.0 - smoothstep( 0.85 * beltCount, beltCount, float( gl_VertexID ) );
  vAlpha = alpha;
  vPx = max( px, minPx );
  gl_PointSize = min( vPx, beltMaxPointSize );
  if ( alpha <= 0.002 || mv.z >= 0.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
}`;

export const BELT_FRAGMENT_SHADER = `
#include <common>
varying vec3 vDisc;
varying vec3 vAlbedo;
varying vec3 vEffColor;
varying vec3 vEffDir;
varying vec3 vCueColor;
varying vec3 vCueDir;
varying vec3 vLocator;
varying float vCue;
varying float vPx;
varying float vAlpha;
varying float vShape;
varying float vGlint;
varying vec3 vHalf;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p.y = -p.y;
  vec3 color;
  float alpha;
  if ( vPx < 2.5 ) {
    // Unresolved: disc-averaged Lambert-sphere radiance, soft round footprint.
    alpha = vAlpha * ( 1.0 - smoothstep( 0.55, 1.0, length( p ) ) );
    color = vDisc;
  } else {
    // Resolved: irregular, elongated silhouette and a lumpy pseudo-sphere.
    float a = vShape * 6.2831853;
    mat2 rot = mat2( cos( a ), sin( a ), -sin( a ), cos( a ) );
    vec2 s = rot * p;
    s.x *= 1.0 + 0.55 * fract( vShape * 13.7 );
    float ang = atan( s.y, s.x );
    float edge = 0.86 + 0.07 * sin( 3.0 * ang + vShape * 41.0 ) + 0.04 * sin( 5.0 * ang + vShape * 97.0 )
      + 0.025 * sin( 9.0 * ang + vShape * 173.0 );
    float d = length( s ) / edge;
    if ( d >= 1.0 ) discard;
    vec2 n2 = p / edge;
    n2 += 0.12 * vec2( sin( 7.0 * s.y + vShape * 11.0 ), sin( 6.0 * s.x + vShape * 23.0 ) );
    vec3 N = normalize( vec3( n2, sqrt( max( 0.0, 1.0 - d * d ) ) + 0.05 ) );
    float lambert = max( dot( N, vEffDir ), 0.0 );
    float spec = vGlint * pow( max( dot( N, vHalf ), 0.0 ), 48.0 ) * step( 0.0, dot( N, vEffDir ) );
    vec3 lit = vAlbedo * vEffColor * lambert / PI + vEffColor * spec * 0.04;
    float cuePhase = vCue >= 1.0 ? max( dot( N, vCueDir ), 0.0 ) : vCue * max( N.z, 0.0 );
    vec3 cue = ( vCueColor * ( ${f(BELT_SHADING.cueFloor)} + ${f(BELT_SHADING.cueSlope)} * cuePhase ) + vLocator * max( N.z, 0.0 ) ) / PI;
    color = mix( vDisc, lit + cue, smoothstep( 2.5, 6.0, vPx ) );
    alpha = vAlpha * ( 1.0 - smoothstep( 1.0 - 2.0 / vPx, 1.0, d ) );
  }
  if ( alpha <= 0.002 ) discard;
  gl_FragColor = vec4( color, alpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const srgbToLinear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

/** Linear albedo colour per population of a composition (shader uniforms). */
export function populationAlbedos(belt: ResolvedBelt): { albedo: [number, number, number][]; glint: number[] } {
  const populations = BELT_COMPOSITIONS[belt.composition].populations;
  const albedo: [number, number, number][] = [], glint: number[] = [];
  for (let i = 0; i < BELT_MAX_POPULATIONS; i++) {
    const p = populations[Math.min(i, populations.length - 1)];
    albedo.push(p.tintSrgb.map(c => p.albedo * srgbToLinear(c) / Math.max(1e-6, (0.2126 * srgbToLinear(p.tintSrgb[0]) + 0.7152 * srgbToLinear(p.tintSrgb[1]) + 0.0722 * srgbToLinear(p.tintSrgb[2])))) as [number, number, number]);
    glint.push(p.glint);
  }
  return { albedo, glint };
}

export interface BeltView {
  belt: ResolvedBelt;
  /** Local XY belt plane, +Z normal; the caller orients it (inferred plane). */
  group: THREE.Group;
  points: THREE.Points;
  /** Apply a display mapping and the size-mode sprite radius (`beltSpriteRadius`): uniforms only. */
  setDisplay(mapping: BeltDisplayMapping, spriteRadius: number): void;
  /** Same physical inputs for every belt of a host; mode = Exploration/Physical. */
  updateLights(inputs: BeltLightInputs | null, exploration: boolean): void;
  /** Shared simulated UTC (ms): two uniforms, no buffer upload. */
  updateTime(utcMs: number): void;
  setSelected(selected: boolean): void;
  /** Per-frame level of detail; returns the drawn particle count. */
  updateLod(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, viewportHeightPx: number, pixelRatio: number): number;
  innerDisplayRadius(): number;
  outerDisplayRadius(): number;
  drawn(): number;
  report(): Record<string, unknown>;
  dispose(): void;
}

const ZERO = new THREE.Vector3();

export function createBeltView(belt: ResolvedBelt, particles: BeltParticles, maxPointSize: number,
  boundsGeometry: THREE.BufferGeometry, planeNormal: Vector3): BeltView {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(particles.position, 3));
  geometry.setAttribute('look', new THREE.BufferAttribute(particles.look, 4));
  // Positions are (q, theta, h) parameters, not coordinates: the bounding
  // sphere is set explicitly from the displayed bounds (never computed).
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  const populations = populationAlbedos(belt);
  const uniforms = {
    beltInner: { value: 1 }, beltOuter: { value: 2 }, beltAspect: { value: belt.thicknessAspect }, beltCap: { value: 0.3 },
    beltInnerRel: { value: Math.sqrt(belt.innerM / belt.outerM) }, beltOuterRel: { value: Math.sqrt(belt.outerM / belt.innerM) },
    beltTicks: { value: 0 }, beltTickFraction: { value: 0 }, beltRevPerTick: { value: belt.motion ? Math.fround(belt.motion.revPerTickAtReference) : 0 },
    beltSpriteScale: { value: 0.001 }, beltViewportHeight: { value: 1000 }, beltPixelRatio: { value: 1 },
    beltMaxPointSize: { value: maxPointSize }, beltCount: { value: particles.count }, beltHighlight: { value: 0 },
    beltPopAlbedo: { value: populations.albedo.map(c => new THREE.Vector3(...c)) },
    beltPopGlint: { value: populations.glint },
    beltHostOn: { value: 0 }, beltHostRgb: { value: new THREE.Vector3() }, beltHostY: { value: 0 },
    beltOtherDir: { value: Array.from({ length: OTHERS }, () => new THREE.Vector3(0, 0, 1)) },
    beltOtherRgb: { value: Array.from({ length: OTHERS }, () => new THREE.Vector3()) },
    beltOtherCount: { value: 0 }, beltOtherY: { value: 0 }, beltReferenceY: { value: 0 }, beltObserverGain: { value: 1 },
    beltExploration: { value: 1 }
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: BELT_VERTEX_SHADER, fragmentShader: BELT_FRAGMENT_SHADER,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending
  });
  material.customProgramCacheKey = () => BELT_PROGRAM;
  const points = new THREE.Points(geometry, material);
  points.raycast = () => {}; // never pickable; bodies stay selectable through belts
  points.userData.belt = belt.key;
  const boundsMaterial = new THREE.LineBasicMaterial({ color: BELT_BOUNDS_COLOR, transparent: true, opacity: 0.5, depthWrite: false });
  const innerLine = new THREE.LineLoop(boundsGeometry, boundsMaterial), outerLine = new THREE.LineLoop(boundsGeometry, boundsMaterial);
  for (const line of [innerLine, outerLine]) { line.visible = false; line.raycast = () => {}; }
  const group = new THREE.Group();
  group.add(points, innerLine, outerLine);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(planeNormal.x, planeNormal.y, planeNormal.z));
  let inner = 1, outer = 2, drawn = particles.count, basis = '';
  const worldScale = new THREE.Vector3();
  const center = new THREE.Vector3(), normal = new THREE.Vector3(), toCamera = new THREE.Vector3(), worldQuaternion = new THREE.Quaternion();
  return {
    belt, group, points,
    setDisplay(mapping, spriteRadius) {
      inner = mapping.inner; outer = mapping.outer; basis = mapping.basis;
      uniforms.beltInner.value = inner;
      uniforms.beltOuter.value = outer;
      uniforms.beltCap.value = BELT_THICKNESS.widthCap * (outer - inner);
      // Size-mode illustrative radius, never scaled by this belt's geometry.
      uniforms.beltSpriteScale.value = Number.isFinite(spriteRadius) && spriteRadius > 0 ? spriteRadius : 0;
      geometry.boundingSphere!.set(ZERO, outer + BELT_THICKNESS.clip * uniforms.beltCap.value + uniforms.beltSpriteScale.value * 8);
      innerLine.scale.setScalar(inner);
      outerLine.scale.setScalar(outer);
    },
    updateLights(inputs, exploration) {
      uniforms.beltExploration.value = exploration ? 1 : 0;
      uniforms.beltReferenceY.value = inputs?.referenceY ?? 0;
      uniforms.beltObserverGain.value = inputs?.observerGain ?? 1;
      const host = inputs?.host ?? null;
      uniforms.beltHostOn.value = host ? 1 : 0;
      uniforms.beltHostRgb.value.set(host?.rgb[0] ?? 0, host?.rgb[1] ?? 0, host?.rgb[2] ?? 0);
      uniforms.beltHostY.value = host?.y ?? 0;
      const others = inputs?.others ?? [];
      const count = Math.min(OTHERS, others.length);
      for (let i = 0; i < OTHERS; i++) {
        const l = others[i];
        if (i < count) {
          uniforms.beltOtherDir.value[i].set(l.direction.x, l.direction.y, l.direction.z);
          uniforms.beltOtherRgb.value[i].set(l.rgb[0], l.rgb[1], l.rgb[2]);
        } else uniforms.beltOtherRgb.value[i].set(0, 0, 0);
      }
      uniforms.beltOtherCount.value = count;
      uniforms.beltOtherY.value = inputs?.othersY ?? 0;
    },
    updateTime(utcMs) {
      if (!belt.motion) return;
      const clock = beltClock(belt.motion, utcMs);
      uniforms.beltTicks.value = clock.ticks;
      uniforms.beltTickFraction.value = clock.fraction;
    },
    setSelected(selected) {
      uniforms.beltHighlight.value = selected ? 1 : 0;
      innerLine.visible = outerLine.visible = selected;
    },
    updateLod(camera, viewportHeightPx, pixelRatio) {
      uniforms.beltViewportHeight.value = viewportHeightPx;
      uniforms.beltPixelRatio.value = pixelRatio;
      points.getWorldPosition(center);
      points.getWorldQuaternion(worldQuaternion);
      normal.set(0, 0, 1).applyQuaternion(worldQuaternion);
      const ortho = camera instanceof THREE.OrthographicCamera;
      if (ortho) camera.getWorldDirection(toCamera).negate();
      else toCamera.copy(camera.position).sub(center);
      const distance = Math.max(toCamera.length(), 1e-20);
      const scale = ortho ? points.getWorldScale(worldScale).x : 1;
      let count = particles.count;
      if (ortho || distance > outer * BELT_LOD.nearReach) {
        const pxPerUnit = 0.5 * viewportHeightPx * camera.projectionMatrix.elements[5] / (ortho ? 1 : distance);
        const tilt = Math.abs(normal.dot(toCamera) / distance);
        const edge = Math.min(1, 2 * BELT_THICKNESS.clip * uniforms.beltCap.value / Math.max(outer - inner, 1e-20));
        const area = Math.PI * (outer * outer - inner * inner) * scale * scale * Math.max(tilt, 0.12 * edge, 0.06) * pxPerUnit * pxPerUnit;
        count = beltVisibleCount(particles.count, area, belt.densityFactor);
      }
      drawn = count;
      uniforms.beltCount.value = count;
      geometry.setDrawRange(0, count);
      return count;
    },
    innerDisplayRadius: () => inner,
    outerDisplayRadius: () => outer,
    drawn: () => drawn,
    report: () => ({ name: belt.name, composition: belt.composition, pool: particles.count, drawn, inner, outer, basis,
      density: +belt.densityFactor.toFixed(3), densitySource: belt.densityProvenance, highlight: uniforms.beltHighlight.value,
      hostLight: uniforms.beltHostOn.value === 1, others: uniforms.beltOtherCount.value, exploration: uniforms.beltExploration.value === 1,
      moving: !!belt.motion, innerPeriodDays: belt.motion ? +(belt.motion.innerPeriodS / 86400).toPrecision(5) : null,
      outerPeriodDays: belt.motion ? +(belt.motion.outerPeriodS / 86400).toPrecision(5) : null, ticks: uniforms.beltTicks.value,
      sprite: uniforms.beltSpriteScale.value }),
    dispose() {
      group.removeFromParent();
      geometry.dispose();
      material.dispose();
      boundsMaterial.dispose();
    }
  };
}

/** Shared unit circle for recorded-bound outlines (one per scene). */
export function createBeltBoundsGeometry(segments = 192): THREE.BufferGeometry {
  const position = new Float32Array(segments * 3);
  for (let i = 0; i < segments; i++) {
    const a = 2 * Math.PI * i / segments;
    position[i * 3] = Math.cos(a); position[i * 3 + 1] = Math.sin(a);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.computeBoundingSphere();
  return geometry;
}
