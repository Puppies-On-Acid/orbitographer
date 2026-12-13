import * as THREE from 'three';
import { fitSystemMap, type SystemMapLayout, type SystemMapPose } from '../domain/systemMap.ts';
import type { DisplayLight } from './lightingDisplay.ts';

// The mesh uses +Y for north. This portrait shows the equator and leaves
// a shallow ellipse for rings, regardless of the host's orbital inclination.
export const mapPortraitAxis = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.29, 0, -0.16, 'ZYX'));
const portraitKey = new THREE.Vector3(-0.38, 0.31, 1).normalize();

/** Present existing illumination from the lit side, retaining the angles
 * and irradiance between sources and leaving the physical solve untouched. */
export function mapPortraitLighting(lights: readonly DisplayLight[], rotation: THREE.Quaternion, direction: THREE.Vector3) {
  let brightest: DisplayLight | undefined;
  let luminance = 0;
  for (const light of lights) {
    const [r, g, b] = light.color;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y > luminance) { brightest = light; luminance = y; }
  }
  if (!brightest) return rotation.identity();
  const { x, y, z } = brightest.direction;
  return rotation.setFromUnitVectors(direction.set(x, y, z), portraitKey);
}

/** `previousFitted`: the earlier scene's map was still in its managed fit, so a live rebuild
 * (new bodies, grown layout) refits instead of keeping a pose sized for the old layout. */
export function createSystemMapView(layout: SystemMapLayout, frame: THREE.Quaternion, hasBody: (id: number) => boolean, previous?: SystemMapPose, previousFitted = false) {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  const skyCamera = new THREE.PerspectiveCamera(48, 1, 0.1, 5000);
  camera.quaternion.copy(frame);
  skyCamera.quaternion.copy(frame);
  const sky = new THREE.Scene();
  const diagram = new THREE.Group();
  diagram.name = 'system-map-links';
  let aspect = 1;
  let fitted = !previous || previousFitted;
  let pose = previous && !previousFitted ? previous : fitSystemMap(layout, aspect);

  function apply() {
    const half = pose.height / 2;
    camera.left = -half * aspect;
    camera.right = half * aspect;
    camera.top = half;
    camera.bottom = -half;
    camera.position.set(pose.x, pose.y, 55).applyQuaternion(frame);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  const bounds = () => fitSystemMap(layout, aspect);
  function setPose(next: SystemMapPose) {
    fitted = false;
    const spread = bounds().height;
    pose = {
      x: THREE.MathUtils.clamp(next.x, -layout.width / 2 - spread / 4, layout.width / 2 + spread / 4),
      y: THREE.MathUtils.clamp(next.y, -layout.height / 2 - spread / 4, layout.height / 2 + spread / 4),
      height: THREE.MathUtils.clamp(next.height, 8, spread * 1.5)
    };
    apply();
  }

  const buildLines = (segments: readonly number[], colors: readonly number[], name: string) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true }));
    lines.name = name;
    diagram.add(lines);
    return lines;
  };
  const links: number[] = [], linkColors: number[] = [];
  const markers: number[] = [], markerColors: number[] = [];
  const uncertain = new THREE.Color(0xdba267), recorded = new THREE.Color(0x608ba9);
  const shared = new THREE.Color(0x89a7ba);
  function segment(points: number[], colors: number[], color: THREE.Color,
    ax: number, ay: number, bx: number, by: number, z: number) {
    points.push(ax, ay, z, bx, by, z);
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  }
  const brackets = new Map<number, { first: number; last: number }>();
  interface Chain {
    horizontal: boolean;
    fixed: number;
    start: number;
    points: ChainPoint[];
  }
  interface ChainPoint {
    position: number;
    color: THREE.Color;
    group?: { first: number; last: number };
  }
  const chains = new Map<number, Chain>();
  const groups = new Map<number, ChainPoint>();
  const link = (color: THREE.Color, ax: number, ay: number, bx: number, by: number) =>
    segment(links, linkColors, color, ax, ay, bx, by, -2.9);

  function extendBracket(parent: number, anchor: number, member: number) {
    const span = brackets.get(parent) ?? { first: anchor, last: anchor };
    span.first = Math.min(span.first, member);
    span.last = Math.max(span.last, member);
    brackets.set(parent, span);
  }

  for (const entry of layout.entries.values()) {
    const parent = entry.parentId === null ? undefined : layout.entries.get(entry.parentId);
    const color = entry.incomplete ? uncertain : recorded;
    const groupColor = entry.incomplete ? uncertain : shared;
    if (parent && (entry.axis === 'right' || entry.axis === 'down')) {
      const horizontal = entry.axis === 'right';
      const position = horizontal ? entry.x : -entry.y;
      if (parent.junction) {
        if (horizontal) {
          extendBracket(parent.id, parent.x, entry.x);
          link(groupColor, entry.x, parent.y, entry.x, entry.y + entry.radius * 0.6);
        } else {
          extendBracket(parent.id, parent.y, entry.y);
          link(groupColor, parent.x, entry.y, entry.x - entry.radius * 0.6, entry.y);
        }
        const point = groups.get(parent.id);
        if (point && entry.junction) groups.set(entry.id, point);
        else if (point) {
          const gap = entry.radius + 0.45;
          const group = point.group ?? { first: Infinity, last: -Infinity };
          // A planetary row meets the first member itself. Moon columns
          // keep their existing clearance before the grouped members.
          group.first = Math.min(group.first, horizontal ? position : position - gap);
          group.last = Math.max(group.last, position + gap);
          point.group = group;
        }
      } else {
        const chain = chains.get(parent.id) ?? { horizontal, fixed: horizontal ? parent.y : parent.x,
          start: horizontal ? parent.x : -parent.y, points: [] };
        chains.set(parent.id, chain);
        const reference = entry.junction ?? entry;
        const point = { position: horizontal ? reference.x : -reference.y, color };
        chain.points.push(point);
        if (entry.junction) groups.set(entry.id, point);
      }
    } else if (parent?.stellarRail) {
      extendBracket(parent.id, parent.y, entry.y);
      link(groupColor, parent.stellarRail.x, entry.y, entry.x - entry.radius * 0.6, entry.y);
    }
    if (!hasBody(entry.id)) {
      const { x, y, radius } = entry;
      segment(markers, markerColors, color, x, y + radius, x + radius, y, 0);
      segment(markers, markerColors, color, x + radius, y, x, y - radius, 0);
      segment(markers, markerColors, color, x, y - radius, x - radius, y, 0);
      segment(markers, markerColors, color, x - radius, y, x, y + radius, 0);
      if (entry.stellarRail) {
        const centre = radius * 0.35;
        segment(markers, markerColors, color, x - centre, y, x + centre, y, 0);
        segment(markers, markerColors, color, x, y - centre, x, y + centre, 0);
      }
    }
  }
  // Ordinary chains run up to each group and resume beyond its members.
  // A bracket supplies the links within that span.
  for (const chain of chains.values()) {
    let start = chain.start;
    const entryPoint = (p: ChainPoint) => p.group?.first ?? p.position;
    chain.points.sort((a, b) => entryPoint(a) - entryPoint(b));
    for (const point of chain.points) {
      const end = entryPoint(point);
      if (end > start) {
        if (chain.horizontal) link(point.color, start, chain.fixed, end, chain.fixed);
        else link(point.color, chain.fixed, -start, chain.fixed, -end);
      }
      start = Math.max(start, point.group?.last ?? point.position);
    }
  }
  for (const parent of layout.entries.values()) {
    const color = parent.incomplete ? uncertain : shared;
    const bracket = brackets.get(parent.id);
    if (bracket) {
      if (parent.stellarRail) {
        const x = parent.stellarRail.x;
        if (x !== parent.x) link(color, parent.x + parent.radius * 0.6, parent.y, x, parent.y);
        link(color, x, bracket.last, x, bracket.first);
      } else if (parent.axis === 'down') link(color, parent.x, bracket.last, parent.x, bracket.first);
      else link(color, bracket.first, parent.y, bracket.last, parent.y);
    }
  }
  const connectorLines = buildLines(links, linkColors, 'parent-links');
  const mapMarkers = buildLines(markers, markerColors, 'map-markers');
  apply();
  return {
    camera, sky, skyCamera, diagram, layout,
    pose: () => ({ ...pose }),
    fitted: () => fitted,
    setLinks(visible: boolean) { connectorLines.visible = visible; },
    fit() { fitted = true; pose = bounds(); apply(); },
    focus(id: number) {
      const entry = layout.entries.get(id);
      if (entry) setPose({ x: entry.x, y: entry.y, height: Math.min(pose.height, 32) });
    },
    resize(width: number, height: number) {
      aspect = width / height;
      skyCamera.aspect = aspect;
      skyCamera.updateProjectionMatrix();
      if (fitted) pose = bounds();
      apply();
    },
    pan(dx: number, dy: number, viewportHeight: number) {
      const scale = pose.height / Math.max(1, viewportHeight);
      setPose({ ...pose, x: pose.x - dx * scale, y: pose.y + dy * scale });
    },
    zoom(factor: number) {
      if (Number.isFinite(factor) && factor > 0) setPose({ ...pose, height: pose.height * factor });
    },
    dispose() {
      diagram.removeFromParent();
      for (const line of [connectorLines, mapMarkers]) {
        line.geometry.dispose();
        line.material.dispose();
      }
    }
  };
}
