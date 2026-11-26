import { systemAxesInCamera } from '../domain/orbitNavigation.ts';
import type { Quat, SystemOrientation } from '../domain/systemOrientation.ts';

const IDLE_MS = 1250;
const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_LABELS = {
  'sol-j2000-ecliptic': 'J2000 ecliptic',
  illustrative: 'Illustrative axes',
  unknown: 'Scene axes'
} as const;

export function createOrientationGizmo(host: HTMLElement, frame: SystemOrientation) {
  const element = document.createElement('div');
  element.className = 'orientation-gizmo';
  element.dataset.frame = frame.kind;
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', 'System orientation axes. X and Y lie in the reference plane; Z is its normal. ' + frame.disclosure);
  element.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 76 76');
  svg.setAttribute('aria-hidden', 'true');
  const axes = ['X', 'Y', 'Z'].map((name, index) => {
    const axis = document.createElementNS(SVG_NS, 'g');
    axis.style.color = ['#f29e8e', '#a9d8a2', '#9ecbff'][index];
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', '38');
    line.setAttribute('y1', '38');
    const label = document.createElementNS(SVG_NS, 'text');
    label.textContent = name;
    axis.append(line, label);
    svg.append(axis);
    return { axis, line, label };
  });
  const caption = document.createElement('span');
  caption.textContent = FRAME_LABELS[frame.kind];
  element.append(svg, caption);
  host.append(element);

  let visible = false;
  let lastMotion = 0;
  let timeout: number | undefined;
  let previous: Quat | null = null;
  const hideWhenIdle = () => {
    const remaining = IDLE_MS - (performance.now() - lastMotion);
    if (remaining > 0) {
      timeout = window.setTimeout(hideWhenIdle, remaining);
      return;
    }
    timeout = undefined;
    visible = false;
    element.classList.remove('visible');
    element.setAttribute('aria-hidden', 'true');
  };
  return {
    show() {
      lastMotion = performance.now();
      if (visible) return;
      visible = true;
      element.classList.add('visible');
      element.removeAttribute('aria-hidden');
      timeout = window.setTimeout(hideWhenIdle, IDLE_MS);
    },
    draw(camera: Quat) {
      if (!visible || (previous && camera.x === previous.x && camera.y === previous.y &&
          camera.z === previous.z && camera.w === previous.w)) return;
      previous = { x: camera.x, y: camera.y, z: camera.z, w: camera.w };
      systemAxesInCamera(frame.quaternion, camera).forEach((direction, index) => {
        const { axis, line, label } = axes[index];
        const x = 38 + 22 * direction.x, y = 38 - 22 * direction.y;
        const length = Math.hypot(direction.x, direction.y);
        line.setAttribute('x2', x.toFixed(2));
        line.setAttribute('y2', y.toFixed(2));
        label.setAttribute('x', (x + (length > 0.1 ? 7 * direction.x / length : 8)).toFixed(2));
        label.setAttribute('y', (y - (length > 0.1 ? 7 * direction.y / length : 0)).toFixed(2));
        axis.style.opacity = direction.z < 0 ? '0.56' : '1';
      });
    },
    dispose() {
      window.clearTimeout(timeout);
      element.remove();
    }
  };
}
