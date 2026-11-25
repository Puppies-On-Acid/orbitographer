import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Small original, seeded geometric structures; never derived from reference pixels. */
export function stellarRandom(seed: number) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
export function prominenceGeometry(seed: number, count: number, height: number) {
  const random = stellarRandom(seed), parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const y = random() * 1.8 - 0.9, azimuth = random() * Math.PI * 2;
    const normal = new THREE.Vector3(Math.sqrt(1 - y * y) * Math.cos(azimuth), y, Math.sqrt(1 - y * y) * Math.sin(azimuth));
    const tangent = new THREE.Vector3(-normal.z, 0, normal.x).normalize();
    const cross = normal.clone().cross(tangent);
    tangent.applyAxisAngle(normal, random() * Math.PI * 2);
    const rise = height * (0.45 + random()), width = 0.04 + random() * 0.12;
    for (let strand = 0; strand < 3; strand++) {
      const points = Array.from({ length: 25 }, (_, j) => {
        const t = j / 24, arc = Math.sin(t * Math.PI);
        return normal.clone().multiplyScalar(0.994 + rise * Math.pow(arc, 0.8))
          .addScaledVector(tangent, Math.cos(t * Math.PI) * width)
          .addScaledVector(cross, arc * (0.01 * strand + 0.018 * Math.sin(t * 5 + i)));
      });
      parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 32, 0.0015 + random() * 0.002, 5, false));
    }
  }
  const geometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  return geometry;
}
export function filamentMaterial(color: number, opacity: number, phase: { value: number }, activity: { value: number }, pulse: { value: number }) {
  const material = new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: true,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  material.onBeforeCompile = shader => {
    shader.uniforms.filamentPhase = phase; shader.uniforms.filamentActivity = activity; shader.uniforms.filamentPulse = pulse;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      varying vec2 filamentUv; uniform float filamentPhase, filamentActivity;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        filamentUv = uv;
        transformed += normal * sin(uv.x * 13.0 + filamentPhase) * 0.002 * filamentActivity;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 filamentUv; uniform float filamentPhase, filamentActivity, filamentPulse;`)
      .replace('#include <opaque_fragment>', `
        float filamentEnds = smoothstep(0.0, 0.06, filamentUv.x) * (1.0 - smoothstep(0.75, 1.0, filamentUv.x));
        float filamentFlow = 0.75 + 0.25 * sin(filamentUv.x * 29.0 - filamentPhase * 2.0) * filamentActivity;
        diffuseColor.a *= filamentEnds * filamentFlow * (1.0 + filamentPulse * pow(sin(filamentUv.x * 3.14159), 8.0));
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'stellar-filament-1';
  return material;
}
