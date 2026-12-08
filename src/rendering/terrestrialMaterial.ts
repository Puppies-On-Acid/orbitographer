import * as THREE from 'three';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import type { AerosolAppearance, CloudDeck } from '../domain/atmosphericClouds.ts';
import { releaseTerrestrialBake, requestCloudBake, requestTerrestrialBake, retainTerrestrialBake } from './terrestrialTextureCache.ts';
import { BAKE_PRIORITY, bakeRequestOptions } from './bakeScheduler.ts';
import type { BakePolicy, BakePriority } from './bakeScheduler.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import type { AtmosphereOptics } from '../domain/atmosphereOptics.ts';
import { configurePhysicalLighting } from './physicalLightMaterial.ts';
import { configureAtmosphericLighting } from './atmosphereMaterial.ts';
import type { RingShadowSource } from './ringShadow.ts';

/**
 * Pre-M6 Stage 3 (Option A): the recipe's bounded composition variation as a
 * material colour/roughness factor on a TEXTURED terrestrial surface. It is
 * never baked, so it costs no bake or upload, and the orrery and inspector
 * share it. Without a variation the material is white with its base
 * roughness, i.e. exactly as before.
 */
export function applyTerrestrialComposition(material: THREE.MeshStandardMaterial, recipe: TerrestrialRecipe | null, baseRoughness: number) {
  const variation = recipe?.composition ?? null;
  if (variation) material.color.setRGB(variation.albedo, variation.albedo, variation.albedo, THREE.LinearSRGBColorSpace);
  else material.color.setHex(0xffffff);
  material.roughness = baseRoughness * (variation?.roughness ?? 1);
}

/** A recipe needs a bake unless it is an unchanged approved composite. */
export const needsTerrestrialBake = (recipe: TerrestrialRecipe | null): recipe is TerrestrialRecipe =>
  !!recipe && (recipe.mode === 'compose' || recipe.overlays.length > 0 || recipe.craters !== null);

export type TerrestrialState = 'generating' | 'ready' | 'failed';
export interface TerrestrialTextures {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  state(): TerrestrialState;
  bakeMs(): number;
  /** Called once when the bake is applied (or failed); immediately if already settled. */
  onSettled(callback: (state: TerrestrialState) => void): void;
  dispose(): void;
}

function placeholder(rgba: [number, number, number, number], colorSpace: THREE.ColorSpace, maxAnisotropy: number) {
  const texture = new THREE.DataTexture(new Uint8Array(rgba), 1, 1, THREE.RGBAFormat);
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}

/** Swap a placeholder's storage for baked data (Three needs a fresh GPU
 * allocation when dimensions change; the live texture object is kept). */
function fill(texture: THREE.DataTexture, data: Uint8Array, width: number, height: number) {
  texture.dispose();
  texture.image = { data, width, height };
  texture.needsUpdate = true;
}

/**
 * Placeholder textures that fill when the shared worker bake arrives.
 * Placeholders are neutral class tones (never a pretend surface); overlay
 * recipes keep showing their approved composite until the bake is applied.
 * Ownership: disposing a MATERIAL does not free these textures; call
 * `TerrestrialTextures.dispose()`, which also withdraws the bake and drops
 * pending `onSettled` callbacks.
 */
export function createTerrestrialTextures(recipe: TerrestrialRecipe, maxAnisotropy: number,
  priority: BakePriority | BakePolicy = BAKE_PRIORITY.scene, firstDraw?: AbortSignal): TerrestrialTextures {
  const tone: [number, number, number, number] = recipe.planetClass === 'water' ? [24, 52, 84, 255]
    : recipe.planetClass === 'earth' ? [52, 74, 92, 255] : recipe.planetClass === 'ammonia' ? [120, 98, 70, 255] : [128, 120, 110, 255];
  const map = placeholder(tone, THREE.SRGBColorSpace, maxAnisotropy);
  const normalMap = placeholder([128, 128, 255, 255], THREE.NoColorSpace, maxAnisotropy);
  const roughnessMap = placeholder([217, 217, 217, 255], THREE.NoColorSpace, maxAnisotropy);
  let state: TerrestrialState = 'generating', milliseconds = 0, disposed = false, retained = false;
  const liveKey = recipe.surfaceKey ?? recipe.key;
  const callbacks: Array<(state: TerrestrialState) => void> = [];
  const settle = (next: TerrestrialState) => {
    state = next;
    for (const callback of callbacks.splice(0)) callback(next);
  };
  const request = new AbortController();
  void requestTerrestrialBake(recipe, bakeRequestOptions(priority, request.signal), firstDraw).then(result => {
    if (disposed) return;
    const bake = result.bake;
    fill(map, bake.albedo, bake.width, bake.height);
    fill(normalMap, bake.normal, bake.width, bake.height);
    fill(roughnessMap, bake.roughness, bake.width, bake.height);
    // Package B-R: shown now, so later requests for this key share the arrays.
    retainTerrestrialBake(liveKey, result);
    retained = true;
    milliseconds = result.milliseconds;
    settle('ready');
  }).catch(error => {
    if (disposed) return;
    console.error(error);
    settle('failed');
  });
  return {
    map, normalMap, roughnessMap,
    state: () => state,
    bakeMs: () => milliseconds,
    onSettled(callback) { if (state === 'generating') callbacks.push(callback); else callback(state); },
    dispose() {
      disposed = true;
      request.abort();
      callbacks.length = 0;
      if (retained) { retained = false; releaseTerrestrialBake(liveKey); }
      map.dispose(); normalMap.dispose(); roughnessMap.dispose();
      // The retired texture objects can outlive their GPU allocations.
      // Each texture has its own Source. Drop these references without
      // detaching pixel buffers shared by the RAM cache or the other view.
      map.image.data = null;
      normalMap.image.data = null;
      roughnessMap.image.data = null;
    }
  };
}

// --- Cloud deck ----------------------------------------------------------------

export interface TerrestrialShells {
  group: THREE.Group;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  radius: number;
  generating(): boolean;
  setResolved(visible: boolean): void;
  bakeMs(): number;
  /** Same display light set as the surface (direction + irradiance per star). */
  updateLights(set: DisplayLightSet | null, rotation?: THREE.Quaternion | null, extraFloor?: number): void;
  dispose(): void;
}


/**
 * Cloud deck as a child of the planet surface mesh, so it co-rotates with
 * the body (clouds are static relative to the surface: seek-exact, no
 * separate weather clock) and follows REAL/EXAG scaling. Not pickable
 * (orrery picking is non-recursive); transparent, depth-tested and
 * non-depth-writing over the opaque body.
 *
 * Lighting: the shared physical multi-star uniforms. With recorded
 * atmospheric optics (M3 Priority 5) each star is additionally attenuated
 * to the cloud tops, the deck is seen through the air above it, and thin
 * backlit cloud forward-scatters; without them, the Priority 4 bridge is
 * used unchanged. The former Priority 4 tinted limb shell is retired: the
 * atmosphere shell (atmosphereMaterial.ts) draws the one and only rim.
 */
export function createTerrestrialShells(deck: CloudDeck | null, optics: AtmosphereOptics | null, ringShadow: RingShadowSource | null,
  aerosol: AerosolAppearance | null, maxAnisotropy: number, redraw: () => void, priority: BakePriority | BakePolicy = BAKE_PRIORITY.scene,
  deferSmallDeck = false): TerrestrialShells | null {
  if (!deck) return null;
  const cloudTexture = placeholder([255, 255, 255, 0], THREE.SRGBColorSpace, maxAnisotropy);
  const request = new AbortController();
  let generating = false, milliseconds = 0, started = false;
  const start = () => {
    if (started) return;
    started = true;
    generating = true;
    void requestCloudBake(deck, bakeRequestOptions(priority, request.signal)).then(result => {
      if (request.signal.aborted) return;
      fill(cloudTexture, result.data, result.width, result.height);
      milliseconds = result.milliseconds;
    }).catch(error => {
      if (!request.signal.aborted) console.error(error);
    }).finally(() => {
      generating = false;
      if (!request.signal.aborted) redraw();
    });
  };
  const group = new THREE.Group();
  if (!deferSmallDeck || deck.bake.kind === 'legacy') start();
  const geometry = new THREE.SphereGeometry(1, 64, 40);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: cloudTexture, transparent: true, depthWrite: false, depthTest: true, roughness: 1, metalness: 0,
    alphaTest: deck.bake.kind === 'chemistry' ? 1 / 255 : 0
  });
  const write = optics ? configureAtmosphericLighting(material, optics, 'cloud', deck.radius, ringShadow, aerosol, deck.bake.kind)
    : configurePhysicalLighting(material, ringShadow, deck.radius);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.scale.setScalar(deck.radius);
  mesh.renderOrder = deck.bake.kind === 'chemistry' ? 2.5 : 1;
  mesh.raycast = () => {};
  group.add(mesh);
  return {
    group, mesh, radius: deck.radius, generating: () => generating, bakeMs: () => milliseconds,
    setResolved(visible) { group.visible = visible; if (visible) start(); },
    updateLights(set, rotation = null, extraFloor = 0) { write(set, rotation, extraFloor); },
    dispose() {
      request.abort();
      cloudTexture.dispose();
      group.removeFromParent();
      geometry.dispose();
      material.dispose();
    }
  };
}
