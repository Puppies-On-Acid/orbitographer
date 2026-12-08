import { useRef } from 'react';
import type { PanelSide } from '../domain/workspaceLayout.ts';

type Props = {
  /** Side panels resize horizontally; 'preview' is the inspector preview's
   * horizontal splitter (dragging down makes the preview taller). */
  side: PanelSide | 'preview';
  label: string;
  width: number;
  min: number;
  max: number;
  /** Live drag feedback without React re-renders (sets a CSS variable). */
  onLive: (width: number) => void;
  /** Final width at the end of a drag. */
  onCommit: (width: number) => void;
  onKey: (key: string, shift: boolean) => boolean;
  onReset: () => void;
};

/**
 * Issue #162: a focusable ARIA window splitter on a panel's inner edge.
 *
 * Pointer drags use pointer capture and coalesce moves to one update per
 * animation frame; the panel width changes through a CSS custom property, so
 * neither React nor the scene is rebuilt while dragging (the orrery only
 * resizes its existing canvas via its ResizeObserver). Arrow keys resize in
 * 16 px steps (Shift: 64 px), Home/End jump to the limits and a double-click
 * restores the default width.
 */
export function PanelResizer({ side, label, width, min, max, onLive, onCommit, onKey, onReset }: Props) {
  const drag = useRef<{ startX: number; startWidth: number; latest: number; frame: number } | null>(null);
  const widthFrom = (clientX: number) => {
    const state = drag.current!;
    const delta = side === 'left' ? clientX - state.startX : side === 'preview' ? clientX - state.startX : state.startX - clientX;
    return Math.round(Math.min(max, Math.max(min, state.startWidth + delta)));
  };
  return <div className={'panel-resizer panel-resizer-' + side} role="separator" tabIndex={0}
    aria-orientation={side === 'preview' ? 'horizontal' : 'vertical'} aria-label={label} aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
    data-tooltip={label + (side === 'preview' ? ' · drag or use Up/Down' : ' · drag or use arrow keys') + ' · double-click to reset'}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { startX: side === 'preview' ? event.clientY : event.clientX, startWidth: width, latest: width, frame: 0 };
      document.documentElement.classList.add(side === 'preview' ? 'is-resizing-preview' : 'is-resizing-panel');
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state) return;
      state.latest = widthFrom(side === 'preview' ? event.clientY : event.clientX);
      if (!state.frame) state.frame = window.requestAnimationFrame(() => {
        if (drag.current) { drag.current.frame = 0; onLive(drag.current.latest); }
      });
    }}
    onPointerUp={event => {
      const state = drag.current;
      if (!state) return;
      window.cancelAnimationFrame(state.frame);
      drag.current = null;
      document.documentElement.classList.remove('is-resizing-panel', 'is-resizing-preview');
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      onCommit(state.latest);
    }}
    onPointerCancel={() => {
      const state = drag.current;
      if (!state) return;
      window.cancelAnimationFrame(state.frame);
      drag.current = null;
      document.documentElement.classList.remove('is-resizing-panel', 'is-resizing-preview');
      onLive(width);
    }}
    onDoubleClick={onReset}
    onKeyDown={event => {
      if (onKey(event.key, event.shiftKey)) event.preventDefault();
    }} />;
}
