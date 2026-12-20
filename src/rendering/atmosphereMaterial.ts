import * as THREE from 'three';
import { ATMOSPHERE_OVERLAP_FRAGMENT, createAtmosphereOverlapUniforms, writeOverlapUniforms } from './atmosphereOverlap.ts';
import type { OverlapBody } from './atmosphereOverlap.ts';
import type { AerosolAppearance } from '../domain/atmosphericClouds.ts';
import { getAtmosphericDetail } from './atmosphericDetailView.ts';
import type { AtmosphereOptics } from '../domain/atmosphereOptics.ts';
import { atmospherePhysicalRadius } from '../domain/atmosphereOptics.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import { PHYSICAL_LIGHT_PROGRAM, createPhysicalLightUniforms, patchPhysicalLightShader, writePhysicalLights } from './physicalLightMaterial.ts';
import {
  ATMOSPHERE_FRAGMENT_LIBRARY, ATMOSPHERE_LIGHT_DECLARATIONS, ATMOSPHERE_PROGRAM, ATMOSPHERE_SURFACE_POINT,
  ATMOSPHERE_VERTEX_BODY, ATMOSPHERE_VERTEX_DECLARATIONS, CLOUD_FORWARD_G, CLOUD_FORWARD_SCATTER,
  PHYSICAL_LIGHT_COLOR_LINE, createAtmosphereUniforms
} from './atmosphereShader.ts';
import { ATMOSPHERE_TONE_MAPPING } from './atmosphereToneMap.ts';
import { RING_SHADOW_PROGRAM, patchRingShadow } from './ringShadow.ts';
import type { RingShadowSource } from './ringShadow.ts';

/** Writer signature shared with the Priority 3.5 physical-light bridge. */
export type LightWriter = (set: DisplayLightSet | null, rotation?: THREE.Quaternion | null, extraFloor?: number) => void;

const PHYSICAL_DECLARATION_END = 'uniform vec3 physicalLightFloor;';

function replaceOnce(source: string, search: string, replacement: string, label: string): string {
  const index = source.indexOf(search);
  if (index < 0) throw new Error('Atmosphere shader hook not found: ' + label);
  return source.slice(0, index) + replacement + source.slice(index + search.length);
}

function patchVertex(shader: THREE.WebGLProgramParametersWithUniforms, dense: boolean, extraDeclarations = '', extraBody = '') {
  const mode = dense ? '\n#define ATMO_DENSE\n' : '';
  shader.vertexShader = replaceOnce(shader.vertexShader, '#include <common>', '#include <common>' + mode + ATMOSPHERE_VERTEX_DECLARATIONS + extraDeclarations, 'vertex common');
  shader.vertexShader = replaceOnce(shader.vertexShader, '#include <project_vertex>', '#include <project_vertex>' + ATMOSPHERE_VERTEX_BODY + extraBody, 'project_vertex');
}

function configureAtmosphericDetail(material: THREE.Material, uniforms: ReturnType<typeof createAtmosphereUniforms>,
  aerosol: AerosolAppearance | null, deck?: 'legacy' | 'chemistry') {
  if (!aerosol && !deck) return;
  if (aerosol) {
    uniforms.atmoAerosolAxis.value.fromArray(aerosol.axis);
    uniforms.atmoFlow.value = aerosol.flow ?? .5;
  }
  material.onBeforeRender = () => {
    const enhanced = getAtmosphericDetail() === 'enhanced';
    if (aerosol) uniforms.atmoAerosolShape.value.set(aerosol.modulation * (enhanced ? 1 : .42), aerosol.order);
    // The deck's alpha, optical path, and colour ratios stay the same.
    if (deck) uniforms.atmoCloudContrast.value = deck === 'legacy' ? (enhanced ? 1 : .88) : (enhanced ? 1.16 : 1);
  };
}

/**
 * Physical multi-star lighting PLUS the shared atmosphere for a surface or
 * cloud-deck MeshStandardMaterial:
 *  - each star's direct irradiance is multiplied by its own atmospheric
 *    transmittance to that surface point (reddening, soft terminator, sky
 *    shadowing), keeping its own direction and colour, and the light
 *    scattered out of that beam reaches the surface as diffuse skylight
 *    (two-stream; added as diffuse irradiance like the display floor);
 *  - the shaded result is then seen through the atmosphere (aerial
 *    perspective: view transmittance + in-scattered starlight).
 * The Priority 3.5 patch is applied first and is otherwise unchanged; the
 * display-only night floor is attenuated only by the view path.
 *
 * `layer` = radius of this mesh's geometry in planet radii (1 for the
 * surface, the deck radius for clouds). Clouds additionally get a restrained
 * forward-scattering (silver-lining) term for thin, backlit cloud. Near-white
 * highlights keep their hue (atmosphereToneMap.ts; mid-tones = standard ACES).
 */
export function configureAtmosphericLighting(material: THREE.MeshStandardMaterial, optics: AtmosphereOptics,
  kind: 'surface' | 'cloud', layer = 1, ringShadow: RingShadowSource | null = null,
  aerosol: AerosolAppearance | null = null, deck?: 'legacy' | 'chemistry'): LightWriter {
  const lights = createPhysicalLightUniforms();
  lights.eclipseLayer.value = atmospherePhysicalRadius(optics, layer);
  const atmosphere = createAtmosphereUniforms(optics, layer);
  const dense = optics.transport === 'dense';
  const mode = dense ? '\n#define ATMO_DENSE\n' : '';
  configureAtmosphericDetail(material, atmosphere, aerosol, deck);
  material.onBeforeCompile = shader => {
    patchPhysicalLightShader(shader, lights, 'standard');
    Object.assign(shader.uniforms, atmosphere);
    patchVertex(shader, dense);
    let fragment = replaceOnce(shader.fragmentShader, PHYSICAL_DECLARATION_END,
      PHYSICAL_DECLARATION_END + mode + ATMOSPHERE_FRAGMENT_LIBRARY + ATMOSPHERE_SURFACE_POINT, 'physical declarations');
    fragment = replaceOnce(fragment, PHYSICAL_LIGHT_COLOR_LINE,
      'directLight.color = physicalLightColor[ i ] * eclipseVis[ i ] * atmoSun( atmoSurfacePoint(), directLight.direction );\n' +
      '  irradiance += physicalLightColor[ i ] * eclipseVis[ i ] * atmoSkylight( atmoSurfacePoint(), directLight.direction );', 'light colour');
    if (kind === 'cloud') fragment = replaceOnce(fragment, '#include <map_fragment>', `
      #include <map_fragment>
      float cloudLuma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
      diffuseColor.rgb *= clamp( 1.0 + ( cloudLuma - 0.58 ) * ( atmoCloudContrast - 1.0 ), 0.9, 1.08 );`, 'cloud detail');
    const forward = kind !== 'cloud' ? '' : `
      {
        vec3 atmoNormal = atmoPoint / atmoLayer, atmoForward = vec3( 0.0 );
        float g = ${CLOUD_FORWARD_G}, g2 = g * g;
        for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
          if ( i >= physicalLightCount ) break;
          vec3 L = atmoLightDirection( i );
          float hg = 0.0795775 * ( 1.0 - g2 ) / pow( max( 1e-6, 1.0 + g2 - 2.0 * g * dot( atmoRd, L ) ), 1.5 );
          atmoForward += physicalLightColor[ i ] * eclipseVis[ i ] * atmoSun( atmoPoint, L ) * hg * smoothstep( -0.05, 0.2, dot( atmoNormal, L ) );
        }
        outgoingLight += atmoForward * ${CLOUD_FORWARD_SCATTER} * diffuseColor.rgb * ( 1.0 - diffuseColor.a );
      }`;
    fragment = replaceOnce(fragment, '#include <opaque_fragment>', `
      {
        vec3 atmoView = -vViewPosition;
        vec3 atmoRd = normalize( atmoView );
        vec3 atmoPoint = atmoSurfacePoint();
        ${forward}
        vec3 atmoT;
        vec3 atmoS = atmoAerial( ${dense ? '( atmoView - vAtmoCenter ) / vAtmoScale' : 'atmoPoint'}, -atmoRd, length( atmoView ) / vAtmoScale, atmoT );
        outgoingLight = outgoingLight * atmoT + atmoS;
      }
      #include <opaque_fragment>`, 'opaque_fragment');
    if (!dense) fragment = replaceOnce(fragment, '#include <tonemapping_fragment>', ATMOSPHERE_TONE_MAPPING, 'tonemapping_fragment');
    shader.fragmentShader = fragment;
    // M3 Priority 6: this body's rings attenuate each star's beam, its
    // skylight and (clouds) forward scattering. Not the view-path in-scatter.
    if (ringShadow) patchRingShadow(shader, ringShadow, layer);
  };
  material.customProgramCacheKey = () => PHYSICAL_LIGHT_PROGRAM + ':standard:' + ATMOSPHERE_PROGRAM + ':' + kind + (dense ? ':dense' : '') + (ringShadow ? ':' + RING_SHADOW_PROGRAM : '');
  return (set, rotation = null, extraFloor = 0) => writePhysicalLights(lights, set, rotation, extraFloor);
}

export interface AtmosphereShell {
  mesh: THREE.Mesh;
  /** The ring shader reuses this shell’s optics and per-receiver illumination. */
  transport: { dense: boolean; atmosphere: ReturnType<typeof createAtmosphereUniforms>; lights: ReturnType<typeof createPhysicalLightUniforms> };
  updateLights: LightWriter;
  enableOverlap(): { use(bodies: readonly OverlapBody[], order: number, gap?: number): void };
  /** Render order and gap of the depth-ranked overlap draws, or null while the
   * shell uses its ordinary draw. A foreign ring seen through this gas is
   * composited directly after it (see atmosphereRingCompositing.ts). */
  layer(): { order: number; gap: number } | null;
  dispose(): void;
}

/**
 * The limb / sky shell: a BACK-FACE sphere at the atmosphere top, child of
 * the planet surface mesh (so it follows spin, REAL/EXAG radius and position
 * exactly, with no screen-space minimum size: a sub-pixel REAL-size planet
 * gets a sub-pixel atmosphere, never a halo). Back faces guarantee coverage
 * from outside and inside the atmosphere; where the opaque planet is in
 * front, depth testing rejects the shell and the surface shader's aerial
 * perspective takes over, so the rim is drawn exactly once.
 * Output is premultiplied: in-scattered light plus background x mean
 * transmittance (bodies behind the limb are dimmed, not overwritten).
 */
export function createAtmosphereShell(optics: AtmosphereOptics, aerosol: AerosolAppearance | null = null): AtmosphereShell {
  const outer = 1 + optics.topAltitude;
  const dense = optics.transport === 'dense';
  const mode = dense ? '\n#define ATMO_DENSE\n' : '';
  const geometry = new THREE.SphereGeometry(1, 96, 64);
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, dithering: !dense
  });
  const lights = createPhysicalLightUniforms();
  const atmosphere = createAtmosphereUniforms(optics, outer);
  configureAtmosphericDetail(material, atmosphere, aerosol);
  let overlap: ReturnType<typeof createAtmosphereOverlapUniforms> | null = null;
  let layered: { order: number; gap: number } | null = null;
  const prepareShell = (shader: THREE.WebGLProgramParametersWithUniforms, layer: 'ordinary' | 'emission' | 'transmission') => {
    const overlapUniforms = layer === 'ordinary' ? null : overlap;
    const extinctionOnly = layer === 'transmission';
    Object.assign(shader.uniforms, lights, atmosphere, overlapUniforms);
    patchVertex(shader, dense, '\nvarying vec3 vAtmoView;', '\nvAtmoView = mvPosition.xyz;');
    let fragment = replaceOnce(shader.fragmentShader, '#include <common>',
      '#include <common>' + mode + ATMOSPHERE_LIGHT_DECLARATIONS + ATMOSPHERE_FRAGMENT_LIBRARY + '\nvarying vec3 vAtmoView;', 'fragment common');
    if (overlapUniforms) {
      fragment = replaceOnce(fragment, '#include <logdepthbuf_pars_fragment>',
        '#include <logdepthbuf_pars_fragment>' + ATMOSPHERE_OVERLAP_FRAGMENT, 'overlap depth declarations');
      fragment = replaceOnce(fragment, '#include <logdepthbuf_fragment>', `#include <logdepthbuf_fragment>
      #if !defined( USE_LOGARITHMIC_DEPTH_BUFFER )
        gl_FragDepth = gl_FragCoord.z;
      #endif`, 'default proxy depth');
    }
    const depth = overlapUniforms ? `
        vec3 overlapImpact;
        float overlapEntry, overlapLimit;
        overlapRay = atmoDepthOverlap( atmoQ, atmoRay, eye, overlapLimit, overlapEntry, overlapImpact, spectralWeight );
        if ( overlapRay ) {
          atmoWriteEntryDepth( atmoRay, overlapEntry );
          limit = overlapLimit;
        }` : '';
    const scattering = `
        outgoingLight = ${overlapUniforms ? 'atmoSkyTo( atmoQ, atmoRay, eye, limit, atmoT )' : 'atmoSky( atmoQ, atmoRay, eye, atmoT )'};
        diffuseColor.a = clamp( 1.0 - ( atmoT.r + atmoT.g + atmoT.b ) / 3.0, 0.0, 1.0 );`;
    const extinction = `
        if ( !overlapRay ) discard;
        outgoingLight = atmoOverlapTransmission( overlapImpact, atmoRay, dot( atmoQ, atmoRay ) - eye, limit );`;
    fragment = replaceOnce(fragment, '#include <opaque_fragment>', `
      bool overlapRay = false;
      float spectralWeight = 0.0;
      {
        vec3 atmoT;
        vec3 atmoQ = ( vAtmoView - vAtmoCenter ) / vAtmoScale;
        vec3 atmoRay = normalize( vAtmoView );
        float eye = length( vAtmoView ) / vAtmoScale;
        float limit = 1e20;
        ${depth}
        ${extinctionOnly ? extinction : scattering}
      }
      #include <opaque_fragment>`, 'opaque_fragment');
    if (extinctionOnly) {
      // Fixed-function blending uses the encoded destination. Fit one
      // factor per channel at the same reference as the ring opacity fit.
      fragment = replaceOnce(fragment, '#include <colorspace_fragment>', `
        vec3 transmission = linearToOutputTexel( vec4( 0.4 * gl_FragColor.rgb, 1.0 ) ).rgb /
          linearToOutputTexel( vec4( vec3( 0.4 ), 1.0 ) ).rgb;
        gl_FragColor.rgb = mix( vec3( dot( gl_FragColor.rgb, vec3( 1.0 / 3.0 ) ) ), transmission, spectralWeight );`, 'extinction output');
      shader.fragmentShader = fragment;
      return;
    }
    if (!dense) fragment = replaceOnce(fragment, '#include <tonemapping_fragment>', ATMOSPHERE_TONE_MAPPING, 'tonemapping_fragment');
    if (dense) {
      fragment = replaceOnce(fragment, '#include <tonemapping_fragment>', `
        gl_FragColor.rgb /= max( gl_FragColor.a, 1e-6 );
        #include <tonemapping_fragment>`, 'straight radiance before tone mapping');
      fragment = replaceOnce(fragment, '#include <colorspace_fragment>', `
        #include <colorspace_fragment>
        gl_FragColor.rgb *= gl_FragColor.a;`, 'premultiply after output conversion');
    }
    if (overlapUniforms) fragment = replaceOnce(fragment, '#include <dithering_fragment>', `#include <dithering_fragment>
      // Extinction was applied just before this draw. Preserve the
      // original alpha for dense tone mapping, then add emission only.
      if ( overlapRay ) gl_FragColor.a = 0.0;`, 'additive overlap emission');
    shader.fragmentShader = fragment;
  };
  material.onBeforeCompile = shader => prepareShell(shader, 'ordinary');
  const shellProgram = ATMOSPHERE_PROGRAM + ':shell' + (dense ? ':dense' : '');
  material.customProgramCacheKey = () => shellProgram;
  const overlapMaterials: THREE.Material[] = [];
  const mesh = new THREE.Mesh(geometry, material);
  mesh.scale.setScalar(outer);
  // After the opaque disk and far ring. New decks draw over the gas path.
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.userData.atmosphereShell = true;
  return {
    mesh,
    transport: { dense, atmosphere, lights },
    enableOverlap() {
      if (overlap) throw new Error('Atmosphere overlap already initialized');
      const uniforms = createAtmosphereOverlapUniforms();
      overlap = uniforms;
      const emission = material.clone();
      emission.onBeforeRender = material.onBeforeRender;
      emission.onBeforeCompile = shader => prepareShell(shader, 'emission');
      emission.customProgramCacheKey = () => shellProgram + ':overlap';
      const scatter = new THREE.Mesh(geometry, emission);
      scatter.raycast = () => {};
      scatter.visible = false;
      const transmission = new THREE.MeshBasicMaterial({
        side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true, toneMapped: false,
        blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor
      });
      transmission.onBeforeCompile = shader => prepareShell(shader, 'transmission');
      transmission.customProgramCacheKey = () => ':atmosphere-overlap-transmission';
      overlapMaterials.push(emission, transmission);
      const extinction = new THREE.Mesh(geometry, transmission);
      extinction.raycast = () => {};
      extinction.visible = false;
      mesh.add(extinction, scatter);
      return { use(bodies, order, gap = .001) {
        const affected = bodies.length > 0;
        material.visible = !affected;
        extinction.visible = scatter.visible = affected;
        scatter.renderOrder = order;
        extinction.renderOrder = order - gap;
        layered = affected ? { order, gap } : null;
        writeOverlapUniforms(uniforms, bodies);
      } };
    },
    layer: () => layered,
    updateLights: (set, rotation = null, extraFloor = 0) => writePhysicalLights(lights, set, rotation, extraFloor),
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      for (const layer of overlapMaterials) layer.dispose();
    }
  };
}
