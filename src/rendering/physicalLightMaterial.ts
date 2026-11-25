import * as THREE from 'three';
import { PHYSICAL_LIGHT_SHADER_SOURCES } from './lightingDisplay.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import { RING_SHADOW_PROGRAM, patchRingShadow } from './ringShadow.ts';
import {
  ECLIPSE_FRAGMENT_LIBRARY, ECLIPSE_MAIN_START, ECLIPSE_PROGRAM, ECLIPSE_SURFACE_POINT, ECLIPSE_VERTEX_BODY,
  ECLIPSE_VERTEX_DECLARATIONS, createEclipseUniforms, writeEclipseUniforms
} from './eclipseShader.ts';
import type { EclipseUniforms } from './eclipseShader.ts';
import type { RingShadowSource } from './ringShadow.ts';

/**
 * Shader bridge for physical multi-star lighting of planetary materials.
 *
 * Every lit planet/moon material receives the SAME per-target uniform set
 * (direction toward each star in world space, linear-light RGB irradiance
 * from `displayLightSet`, with zero physical ambient floor). A separate
 * Exploration-only neutral material cue never enters those source colours.
 * It is disabled in Physical mode and attenuated by atmospheric view opacity.
 * There are no
 * Three.js scene lights in the orrery and no studio key/fill for planets in
 * the inspector, so nothing is counted twice.
 *
 * - 'standard': each source is shaded through Three's own `RE_Direct`
 *   (Lambert + GGX for MeshStandardMaterial), preserving authored albedo,
 *   roughness, metalness and normal maps. The illustrative visibility cue
 *   is separate diffuse albedo reveal; radiance = albedo E / pi.
 * - 'diffuse': gas giants keep their approved pure-Lambert look (no painted
 *   highlight, no specular), with the same 1/pi normalisation and floor.
 *
 * World directions are rotated into view space in the shader with the
 * built-in `viewMatrix`, so uniforms only change with simulated time.
 *
 * M5 Package E (ORR-089): each source's colour (and its Exploration cue
 * weight) is multiplied by that source's own eclipse visible fraction at
 * the shaded point (`eclipseShader.ts`); exactly 1.0 when no occluder can
 * reach the receiver, so eclipse-free output is unchanged.
 */
export const PHYSICAL_LIGHT_PROGRAM = 'physical-multistar-2-visibility:' + ECLIPSE_PROGRAM;

export interface PhysicalLightUniforms extends EclipseUniforms {
  physicalLightDirection: { value: THREE.Vector3[] };
  physicalLightColor: { value: THREE.Vector3[] };
  physicalLightCount: { value: number };
  physicalLightFloor: { value: THREE.Vector3 };
  planetVisibilityStrength: { value: number };
  planetVisibilityWeights: { value: number[] };
  /** Radius of this mesh's geometry in receiver radii (1 surface, cloud deck above). */
  eclipseLayer: { value: number };
}

export function createPhysicalLightUniforms(): PhysicalLightUniforms {
  return {
    physicalLightDirection: { value: Array.from({ length: PHYSICAL_LIGHT_SHADER_SOURCES }, () => new THREE.Vector3(0, 0, 1)) },
    physicalLightColor: { value: Array.from({ length: PHYSICAL_LIGHT_SHADER_SOURCES }, () => new THREE.Vector3()) },
    physicalLightCount: { value: 0 },
    physicalLightFloor: { value: new THREE.Vector3() },
    planetVisibilityStrength: { value: 0 },
    planetVisibilityWeights: { value: Array(PHYSICAL_LIGHT_SHADER_SOURCES).fill(0) },
    eclipseLayer: { value: 1 },
    ...createEclipseUniforms()
  };
}

const DECLARATIONS = `
#define PHYSICAL_LIGHT_MAX ${PHYSICAL_LIGHT_SHADER_SOURCES}
uniform vec3 physicalLightDirection[PHYSICAL_LIGHT_MAX];
uniform vec3 physicalLightColor[PHYSICAL_LIGHT_MAX];
uniform int physicalLightCount;
${ECLIPSE_FRAGMENT_LIBRARY}
${ECLIPSE_SURFACE_POINT}
uniform vec3 physicalLightFloor;
uniform float planetVisibilityStrength;
uniform float planetVisibilityWeights[PHYSICAL_LIGHT_MAX];
// Neutral material reveal, separate from direct light / BRDF / radiometry.
// Known phase is preserved; an 8% dark-side cue avoids featureless discs.
// Without known sources only view-relative shape is shown, not a false phase.
float planetVisibility( vec3 N ) {
  if ( planetVisibilityStrength <= 0.0 ) return 0.0;
  float phase = 0.0;
  for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
    if ( i >= physicalLightCount ) break;
    vec3 L = normalize( ( viewMatrix * vec4( physicalLightDirection[i], 0.0 ) ).xyz );
    phase += planetVisibilityWeights[i] * max( dot( N, L ), 0.0 ) * eclipseVis[i];
  }
  if ( physicalLightCount == 0 ) phase = 0.45 * max( N.z, 0.0 );
  return planetVisibilityStrength * ( 0.08 + 0.92 * phase );
}`;

const STANDARD_LOOP = `
for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
  if ( i >= physicalLightCount ) break;
  directLight.direction = normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
  directLight.color = physicalLightColor[ i ] * eclipseVis[ i ];
  directLight.visible = true;
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
}
irradiance += physicalLightFloor;
#include <lights_fragment_end>
reflectedLight.indirectDiffuse += diffuseColor.rgb * ( RECIPROCAL_PI * planetVisibility( normal ) );`;

const DIFFUSE_OUTPUT = `
vec3 physicalIrradiance = physicalLightFloor;
for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
  if ( i >= physicalLightCount ) break;
  vec3 towardSource = normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
  physicalIrradiance += physicalLightColor[ i ] * eclipseVis[ i ] * max( dot( normal, towardSource ), 0.0 );
}
vec3 outgoingLight = diffuseColor.rgb * ( physicalIrradiance + vec3( planetVisibility( normal ) ) ) * RECIPROCAL_PI;`;

/** Patch a MeshStandardMaterial program in place (call inside onBeforeCompile).
 * `custom` (diffuse mode only) replaces the diffuse output with a caller's
 * own per-star loop plus declarations placed after the shared library (the
 * gas-giant column model, `gasMaterial.ts`). */
export function patchPhysicalLightShader(shader: THREE.WebGLProgramParametersWithUniforms,
  uniforms: PhysicalLightUniforms, mode: 'standard' | 'diffuse', custom: { declarations: string; output: string } | null = null) {
  Object.assign(shader.uniforms, uniforms);
  const fragment = shader.fragmentShader.replace('#include <common>', '#include <common>' + DECLARATIONS + (custom?.declarations ?? ''))
    .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + ECLIPSE_MAIN_START);
  shader.fragmentShader = mode === 'standard'
    ? fragment.replace('#include <lights_fragment_end>', STANDARD_LOOP)
    : fragment.replace('vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;', custom?.output ?? DIFFUSE_OUTPUT);
  if (shader.fragmentShader === fragment || !fragment.includes(ECLIPSE_MAIN_START)) throw new Error('Physical lighting shader hook not found');
  const vertex = shader.vertexShader.replace('#include <common>', '#include <common>' + ECLIPSE_VERTEX_DECLARATIONS)
    .replace('#include <project_vertex>', '#include <project_vertex>' + ECLIPSE_VERTEX_BODY);
  if (!vertex.includes(ECLIPSE_VERTEX_BODY) || !vertex.includes(ECLIPSE_VERTEX_DECLARATIONS)) throw new Error('Eclipse vertex hook not found');
  shader.vertexShader = vertex;
}

/** Write one display light set into the uniforms. `rotation` converts
 * physical-frame directions into the view's world frame (identity in the
 * orrery; orbital-frame inverse in the inspector). Null means unknown
 * light: no direct sources, display floor only. */
export function writePhysicalLights(uniforms: PhysicalLightUniforms, set: DisplayLightSet | null,
  rotation: THREE.Quaternion | null = null, extraFloor = 0) {
  const lights = set?.lights ?? [];
  const count = Math.min(lights.length, PHYSICAL_LIGHT_SHADER_SOURCES);
  for (let i = 0; i < PHYSICAL_LIGHT_SHADER_SOURCES; i++) {
    const direction = uniforms.physicalLightDirection.value[i], color = uniforms.physicalLightColor.value[i];
    if (i < count) {
      const l = lights[i];
      direction.set(l.direction.x, l.direction.y, l.direction.z);
      if (rotation) direction.applyQuaternion(rotation);
      color.set(l.color[0], l.color[1], l.color[2]);
    } else color.set(0, 0, 0);
  }
  uniforms.physicalLightCount.value = count;
  writeEclipseUniforms(uniforms, set?.eclipse, rotation, count);
  const floor = (set?.floor ?? 0) + extraFloor;
  uniforms.physicalLightFloor.value.set(floor, floor, floor);
  uniforms.planetVisibilityStrength.value = set?.visibility?.strength ?? 0;
  for (let i = 0; i < PHYSICAL_LIGHT_SHADER_SOURCES; i++)
    uniforms.planetVisibilityWeights.value[i] = set?.visibility?.weights[i] ?? 0;
}

/** Configure a rocky/icy/water/metal planet material for physical lighting.
 * `ringShadow` (M3 Priority 6) adds this body's own ring shadow; null keeps
 * the ringless program (physical multi-star lighting, visibility cue and
 * eclipses, `PHYSICAL_LIGHT_PROGRAM`). `layer` = geometry radius in planet radii. */
export function configurePhysicalLighting(material: THREE.MeshStandardMaterial, ringShadow: RingShadowSource | null = null, layer = 1) {
  const uniforms = createPhysicalLightUniforms();
  uniforms.eclipseLayer.value = layer;
  material.onBeforeCompile = shader => {
    patchPhysicalLightShader(shader, uniforms, 'standard');
    if (ringShadow) patchRingShadow(shader, ringShadow, layer);
  };
  material.customProgramCacheKey = () => PHYSICAL_LIGHT_PROGRAM + ':standard' + (ringShadow ? ':' + RING_SHADOW_PROGRAM : '');
  return (set: DisplayLightSet | null, rotation: THREE.Quaternion | null = null, extraFloor = 0) =>
    writePhysicalLights(uniforms, set, rotation, extraFloor);
}
