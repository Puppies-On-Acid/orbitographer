import { LABEL_CLICK_TOLERANCE_PX } from '../domain/cameraInteraction.ts';

type Gesture = 'rotate' | 'pan' | 'dolly';
type Point = { x: number; y: number };
const point = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });
const zoomFactor = (delta: number) => Math.pow(0.95, -delta * 0.01);

/** Owns pointer capture for the canvas and its clickable label layer. */
export function installOrbitGestures(element: HTMLElement, actions: {
  begin(event: PointerEvent): void;
  move(event: PointerEvent): void;
  pick(event: PointerEvent): void;
  cancelPick(): void;
  rotate(dx: number, dy: number): void;
  pan(dx: number, dy: number): void;
  dolly(factor: number): void;
  interruptFlight(): void;
}): () => void {
  const pointers = new Map<number, Point>();
  let first: { gesture: Gesture; origin: Point } | null = null;
  let touch = false;
  let controlHeld = false;
  const document = element.ownerDocument;
  const controlDown = (event: KeyboardEvent) => { if (event.key === 'Control') controlHeld = true; };
  const controlUp = (event: KeyboardEvent) => { if (event.key === 'Control') controlHeld = false; };
  const blur = () => { controlHeld = false; };

  const down = (event: PointerEvent) => {
    const isTouch = event.pointerType === 'touch';
    if (pointers.size && (!touch || !isTouch || pointers.size === 2)) return;
    if (!isTouch && (event.button < 0 || event.button > 2)) return;
    const origin = point(event);
    pointers.set(event.pointerId, origin);
    if (event.isTrusted) element.setPointerCapture(event.pointerId);
    touch = isTouch;
    if (pointers.size === 2) {
      first = null;
      actions.cancelPick();
      return;
    }
    const pan = !isTouch && (event.button === 2 || event.ctrlKey || event.metaKey || event.shiftKey);
    first = { gesture: event.button === 1 ? 'dolly' : pan ? 'pan' : 'rotate', origin };
    actions.interruptFlight();
    actions.begin(event);
  };
  const move = (event: PointerEvent) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = point(event);
    pointers.set(event.pointerId, next);
    const dx = next.x - previous.x, dy = next.y - previous.y;
    if (pointers.size === 2) {
      const other = Array.from(pointers.entries()).find(([id]) => id !== event.pointerId)![1];
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      if (before > 0 && after > 0) actions.dolly(before / after);
      actions.pan(dx / 2, dy / 2);
      return;
    }
    if (!first) return;
    actions.move(event);
    if (Math.hypot(next.x - first.origin.x, next.y - first.origin.y) > LABEL_CLICK_TOLERANCE_PX) actions.cancelPick();
    if (first.gesture === 'rotate') actions.rotate(dx, dy);
    else if (first.gesture === 'pan') actions.pan(dx, dy);
    else if (dy !== 0) actions.dolly(zoomFactor(dy));
  };
  const end = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    if (first && event.type === 'pointerup') actions.pick(event);
    else actions.cancelPick();
    first = null;
  };
  const wheel = (event: WheelEvent) => {
    if (pointers.size || event.deltaY === 0) return;
    event.preventDefault();
    actions.interruptFlight();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
    // Trackpad pinching arrives as a Ctrl-wheel event without a key press.
    actions.dolly(zoomFactor(event.deltaY * units * (event.ctrlKey && !controlHeld ? 10 : 1)));
  };

  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
  element.addEventListener('lostpointercapture', end);
  element.addEventListener('wheel', wheel, { passive: false });
  document.addEventListener('keydown', controlDown, true);
  document.addEventListener('keyup', controlUp, true);
  document.defaultView?.addEventListener('blur', blur);
  return () => {
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', end);
    element.removeEventListener('pointercancel', end);
    element.removeEventListener('lostpointercapture', end);
    element.removeEventListener('wheel', wheel);
    document.removeEventListener('keydown', controlDown, true);
    document.removeEventListener('keyup', controlUp, true);
    document.defaultView?.removeEventListener('blur', blur);
    for (const id of pointers.keys()) {
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    }
    pointers.clear();
  };
}
