/**
 * M3 P9 Phase C1: diagnostic markers baked into the Galactic sky (DEV-only
 * until M5 Package B; now an opt-in, explicitly labelled control in the
 * Nebulae panel of every build).
 *
 * NOT nebula artwork. Thin outlines show where catalogued nebulae lie and how
 * the evaluator classified them, so native QA can check directions, sizes and
 * the layer/lens rebuild path. Colours: visible green, obscured orange,
 * predicted (illustrative-prior) states in dimmer teal/brown, unknown grey,
 * interior/host magenta (three great circles), uncertain membership yellow
 * (one great circle). Opt-in from the Nebulae panel; default off.
 */
import * as THREE from 'three';
import { eliteToDisplay } from '../domain/galacticSky.ts';
import type { EliteGalacticVector } from '../domain/galacticCoordinates.ts';
import type { NebulaEnvironment, VisibilityState } from '../domain/nebulaEnvironment.ts';
import type { SkyBakeLayer } from './galacticSky.ts';

/** Outline colours by evaluated state (also the Nebulae panel's colour key). */
export const NEBULA_OUTLINE_COLOURS: Readonly<Record<VisibilityState | 'interior' | 'uncertain', number>> = {
  visible: 0x48d27a, obscured: 0xe08a2c, unknown: 0x7d8590, 'below-resolution': 0x3a3f46,
  'predicted-visible': 0x2f8f8a, 'predicted-obscured': 0x8a5a2c, 'predicted-below-resolution': 0x2c3036,
  interior: 0xd04bd8, uncertain: 0xd8c848
};
const COLOURS = NEBULA_OUTLINE_COLOURS;
const RADIUS = 4; // inside the bake sphere (5), beyond the cube camera near plane (0.1)
const MIN_MARKER_DEG = 0.6;
const MAX_MARKERS = 48;

/** Counters for native QA: proves per-bake build/dispose ownership. */
export const nebulaDiagnosticCounters = { builds: 0, disposes: 0 };
if (import.meta.env?.DEV) (globalThis as { __nebulaDiagnosticCounters?: typeof nebulaDiagnosticCounters }).__nebulaDiagnosticCounters = nebulaDiagnosticCounters;

function circle(center: THREE.Vector3, angleRad: number, colour: number, segments = 64): THREE.LineLoop {
  const n = center.clone().normalize();
  const helper = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(n, helper).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const points: number[] = [];
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const p = n.clone().multiplyScalar(c).addScaledVector(u, s * Math.cos(t)).addScaledVector(v, s * Math.sin(t)).multiplyScalar(RADIUS);
    points.push(p.x, p.y, p.z);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const material = new THREE.LineBasicMaterial({ color: colour, depthTest: false, depthWrite: false, toneMapped: false });
  const line = new THREE.LineLoop(geometry, material);
  line.renderOrder = 10; // after the galaxy sphere in the bake
  return line;
}

export function createNebulaDiagnosticLayer(env: NebulaEnvironment): SkyBakeLayer | null {
  const observer: EliteGalacticVector | null = env.observer.position;
  if (!observer) return null;
  return {
    descriptor: { id: 'nebula-diagnostic', kind: 'diagnostic', cacheKey: env.key, confidence: 'illustrative' },
    build() {
      nebulaDiagnosticCounters.builds++;
      const group = new THREE.Group();
      group.name = 'nebula-diagnostic';
      group.renderOrder = 10;
      for (const m of env.memberships) {
        const interior = m.state === 'planetary-host' || m.state === 'inside';
        const axes = interior ? [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] : [new THREE.Vector3(0, 1, 0)];
        for (const axis of axes) group.add(circle(axis, Math.PI / 2, interior ? COLOURS.interior : COLOURS.uncertain, 128));
      }
      const exterior = env.visibility.filter(v => v.presentation !== 'interior' && v.state !== 'below-resolution'
        && v.state !== 'predicted-below-resolution' && v.distanceLy > 0).slice(0, MAX_MARKERS);
      for (const v of exterior) {
        const p = v.nebula.position;
        const d = eliteToDisplay({ x: p.x - observer.x, y: p.y - observer.y, z: p.z - observer.z });
        const angle = Math.max(MIN_MARKER_DEG, v.nominal.angularRadiusDeg) * Math.PI / 180;
        group.add(circle(new THREE.Vector3(d.x, d.y, d.z), Math.min(angle, Math.PI / 2), COLOURS[v.state]));
      }
      return {
        object: group,
        dispose() {
          nebulaDiagnosticCounters.disposes++;
          group.traverse(o => {
            if (o instanceof THREE.LineLoop) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
          });
        }
      };
    }
  };
}
