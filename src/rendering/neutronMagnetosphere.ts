import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stellarRandom } from './stellarFilaments.ts';

/**
 * ILLUSTRATIVE twisted magnetosphere of a magnetar-like (or combined)
 * neutron-star profile, drawn only in Enhanced. A few closed dipole field lines r = L sin^2(theta)
 * whose azimuth advances with latitude by the profile's seeded twist (a sheared, "twisted"
 * magnetosphere), in the star's tilted magnetic frame and co-rotating with the recorded spin. A
 * topology sketch for display, not a field solution, field strength or X-ray map.
 */
export const NEUTRON_MAGNETOSPHERE_VERSION = 'ns-magnetosphere-1';

export function createTwistedMagnetosphere(seed: number, twist: number) {
  const random = stellarRandom(seed + 7717);
  const pieces: THREE.BufferGeometry[] = [];
  const loops = 6;
  for (let k = 0; k < loops; k++) {
    const L = 2.2 + 2.3 * random();
    const phi0 = (k + 0.3 * random()) / loops * Math.PI * 2;
    const thetaS = Math.asin(Math.sqrt(Math.min(1, 1.02 / L)));
    const points = Array.from({ length: 41 }, (_, i) => {
      const theta = thetaS + (Math.PI - 2 * thetaS) * (i / 40);
      const r = L * Math.sin(theta) ** 2;
      // Twist: azimuth shears across the loop (northern and southern footpoints offset).
      const phi = phi0 + twist * 1.4 * (theta - Math.PI / 2);
      return new THREE.Vector3(r * Math.sin(theta) * Math.cos(phi), r * Math.cos(theta), r * Math.sin(theta) * Math.sin(phi));
    });
    pieces.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 64, 0.025 + 0.015 * random(), 6, false));
  }
  const geometry = mergeGeometries(pieces)!;
  pieces.forEach(p => p.dispose());
  const material = new THREE.MeshBasicMaterial({ color: 0x9fb4ff, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending,
    depthTest: true, depthWrite: false, toneMapped: false });
  material.customProgramCacheKey = () => NEUTRON_MAGNETOSPHERE_VERSION;
  const mesh = new THREE.Mesh(geometry, material);
  const frame = new THREE.Group();
  // Magnetic axis tilted from the spin axis (seeded, illustrative).
  frame.rotation.set(0.35 + 0.4 * random(), 0, 0);
  frame.add(mesh);
  return { frame, mesh, geometry, material };
}
