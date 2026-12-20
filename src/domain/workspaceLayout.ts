/**
 * The persistent workspace layout (explorer and inspector side
 * panels). Pure and storage-free; `src/ui/workspaceLayoutStorage.ts` owns the
 * WebView localStorage adapter.
 *
 * Widths are CSS pixels (device-independent), so a saved layout means the same
 * physical proportion at any Windows DPI scale. The STORED width is the user's
 * preference; `effectiveLayout` derives what fits the current window without
 * overwriting that preference, so a layout saved on a large monitor comes back
 * intact after a session on a smaller one.
 */
export type PanelSide = 'left' | 'right';
export interface PanelState { width: number; open: boolean }
export interface WorkspaceLayout {
  left: PanelState;
  right: PanelState;
  /** Panel visibility to restore when focus mode ends (null: not in focus mode). */
  focusRestore: { left: boolean; right: boolean } | null;
  /** Preferred inspector preview height (CSS px). The
   * shown height is additionally limited by the window so inspector data
   * stays reachable (see `.body-hero-art` in style.css). */
  previewHeight: number;
}

export const WORKSPACE_LAYOUT_KEY = 'orbitographer.workspaceLayout';
export const WORKSPACE_LAYOUT_VERSION = 1;

/** Absolute bounds for each panel's preferred width (CSS px). */
export const PANEL_LIMITS: Record<PanelSide, { min: number; max: number; default: number }> = {
  left: { min: 220, max: 520, default: 292 },
  // Owner review (follow-up): no fixed 980 px cap for the inspector; in practice the
  // window limits it (the 3D view keeps MIN_VIEWPORT). 4096 only bounds a corrupt saved value.
  right: { min: 288, max: 4096, default: 360 }
};
/** Width of the slim restore rail a collapsed panel leaves behind. */
export const COLLAPSED_RAIL = 26;
/** The central viewport keeps at least this width whenever the window allows
 * it (from 928 px with both panels at their minimums). Below that, at the
 * application's 880 px minimum, panels stop at their minimums and the
 * viewport is 372 px (the previous fixed layout gave 374 px there). */
export const MIN_VIEWPORT = 420;
/**
 * While the Settings panel is docked in the right-hand slot it
 * needs at least this width (CSS px). The result of `layoutWithSettings` is
 * only ever used to compute the EFFECTIVE layout; it is never handed to the
 * persisted layout, so opening Settings never rewrites the saved width or a
 * collapsed inspector.
 */
export const SETTINGS_PANEL_MIN_WIDTH = 380;

/** `textScale` (the Interface text size's scale) widens the minimum with the text. */
export function layoutWithSettings(layout: WorkspaceLayout, textScale = 1): WorkspaceLayout {
  const minimum = Math.round(SETTINGS_PANEL_MIN_WIDTH * (Number.isFinite(textScale) && textScale > 1 ? textScale : 1));
  return { ...layout, right: { open: true, width: Math.max(clampPanelWidth('right', layout.right.width), minimum) } };
}

/** Keyboard resize steps (Arrow; Shift+Arrow). */
export const RESIZE_STEP = 16;
export const RESIZE_STEP_LARGE = 64;

/** Inspector preview height bounds (CSS px). */
export const PREVIEW_LIMITS = { min: 120, max: 640, default: 220 } as const;

export function clampPreviewHeight(height: number): number {
  if (!Number.isFinite(height)) return PREVIEW_LIMITS.default;
  return Math.round(Math.min(PREVIEW_LIMITS.max, Math.max(PREVIEW_LIMITS.min, height)));
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = Object.freeze({
  left: Object.freeze({ width: PANEL_LIMITS.left.default, open: true }),
  right: Object.freeze({ width: PANEL_LIMITS.right.default, open: true }),
  focusRestore: null,
  previewHeight: PREVIEW_LIMITS.default
}) as WorkspaceLayout;

export function clampPanelWidth(side: PanelSide, width: number): number {
  const { min, max, default: fallback } = PANEL_LIMITS[side];
  if (!Number.isFinite(width)) return fallback;
  return Math.round(Math.min(max, Math.max(min, width)));
}

function panel(side: PanelSide, raw: unknown): PanelState {
  const fallback = DEFAULT_WORKSPACE_LAYOUT[side];
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const value = raw as Record<string, unknown>;
  return {
    width: typeof value.width === 'number' ? clampPanelWidth(side, value.width) : fallback.width,
    open: typeof value.open === 'boolean' ? value.open : fallback.open
  };
}

/** Validate saved JSON field by field; anything unknown falls back to defaults. */
export function decodeWorkspaceLayout(text: string | null): WorkspaceLayout {
  if (!text) return cloneLayout(DEFAULT_WORKSPACE_LAYOUT);
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return cloneLayout(DEFAULT_WORKSPACE_LAYOUT); }
  if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== WORKSPACE_LAYOUT_VERSION) {
    return cloneLayout(DEFAULT_WORKSPACE_LAYOUT);
  }
  const value = raw as Record<string, unknown>;
  const restore = value.focusRestore as Record<string, unknown> | null | undefined;
  return {
    left: panel('left', value.left),
    right: panel('right', value.right),
    focusRestore: restore && typeof restore.left === 'boolean' && typeof restore.right === 'boolean'
      ? { left: restore.left, right: restore.right } : null,
    // Absent in layouts saved before UI-02: the default applies.
    previewHeight: typeof value.previewHeight === 'number' ? clampPreviewHeight(value.previewHeight) : PREVIEW_LIMITS.default
  };
}

export function encodeWorkspaceLayout(layout: WorkspaceLayout): string {
  return JSON.stringify({ version: WORKSPACE_LAYOUT_VERSION, ...layout });
}

function cloneLayout(layout: WorkspaceLayout): WorkspaceLayout {
  return { left: { ...layout.left }, right: { ...layout.right }, focusRestore: layout.focusRestore ? { ...layout.focusRestore } : null, previewHeight: layout.previewHeight };
}

export interface EffectiveLayout { left: number; right: number; leftOpen: boolean; rightOpen: boolean }

/**
 * Widths that fit `windowWidth` (CSS px). Open panels keep their preferred
 * width when it fits; otherwise the wider panel gives way first (down to its
 * minimum) so the central viewport keeps at least MIN_VIEWPORT where possible.
 */
export function effectiveLayout(layout: WorkspaceLayout, windowWidth: number): EffectiveLayout {
  const width = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 1280;
  let left = layout.left.open ? clampPanelWidth('left', layout.left.width) : 0;
  let right = layout.right.open ? clampPanelWidth('right', layout.right.width) : 0;
  const rails = (layout.left.open ? 0 : COLLAPSED_RAIL) + (layout.right.open ? 0 : COLLAPSED_RAIL);
  let excess = left + right + rails + MIN_VIEWPORT - width;
  // Shrink the wider open panel first, then the other, never below minimums.
  const order: PanelSide[] = right - PANEL_LIMITS.right.min >= left - PANEL_LIMITS.left.min ? ['right', 'left'] : ['left', 'right'];
  for (const side of order) {
    if (excess <= 0) break;
    if (side === 'left' && layout.left.open) {
      const give = Math.min(excess, left - PANEL_LIMITS.left.min);
      left -= give; excess -= give;
    } else if (side === 'right' && layout.right.open) {
      const give = Math.min(excess, right - PANEL_LIMITS.right.min);
      right -= give; excess -= give;
    }
  }
  return { left, right, leftOpen: layout.left.open, rightOpen: layout.right.open };
}

/** Largest width `side` may take right now without squeezing the viewport. */
export function maxPanelWidthFor(layout: WorkspaceLayout, side: PanelSide, windowWidth: number): number {
  const other: PanelSide = side === 'left' ? 'right' : 'left';
  const otherWidth = layout[other].open ? effectiveLayout(layout, windowWidth)[other] : COLLAPSED_RAIL;
  const room = windowWidth - otherWidth - MIN_VIEWPORT;
  return Math.max(PANEL_LIMITS[side].min, Math.min(PANEL_LIMITS[side].max, Math.floor(room)));
}

/** Set a panel's preferred width (clamped to its absolute bounds). */
export function resizePanel(layout: WorkspaceLayout, side: PanelSide, width: number): WorkspaceLayout {
  return { ...layout, [side]: { ...layout[side], width: clampPanelWidth(side, width) } };
}

/** Collapse or restore one panel. Its preferred width is kept for restoring;
 * a manual change ends focus mode (the other panel is never touched). */
export function setPanelOpen(layout: WorkspaceLayout, side: PanelSide, open: boolean): WorkspaceLayout {
  return { ...layout, [side]: { ...layout[side], open }, focusRestore: null };
}

export function isFocusMode(layout: WorkspaceLayout): boolean {
  return layout.focusRestore !== null;
}

/** Focus mode collapses both panels; toggling it again restores exactly the
 * previous visibility. Widths are never changed by focus mode. */
export function toggleFocusMode(layout: WorkspaceLayout): WorkspaceLayout {
  if (layout.focusRestore) {
    return {
      left: { ...layout.left, open: layout.focusRestore.left },
      right: { ...layout.right, open: layout.focusRestore.right },
      focusRestore: null,
      previewHeight: layout.previewHeight
    };
  }
  return {
    left: { ...layout.left, open: false },
    right: { ...layout.right, open: false },
    focusRestore: { left: layout.left.open, right: layout.right.open },
    previewHeight: layout.previewHeight
  };
}

/** Set the preferred inspector preview height (clamped). */
export function resizePreview(layout: WorkspaceLayout, height: number): WorkspaceLayout {
  return { ...layout, previewHeight: clampPreviewHeight(height) };
}

/** Keyboard resizing for the preview splitter: Down grows, Up shrinks. */
export function keyboardPreviewResize(layout: WorkspaceLayout, key: string, shift: boolean, shownHeight: number): WorkspaceLayout | null {
  const step = shift ? RESIZE_STEP_LARGE : RESIZE_STEP;
  if (key === 'ArrowDown') return resizePreview(layout, shownHeight + step);
  if (key === 'ArrowUp') return resizePreview(layout, shownHeight - step);
  if (key === 'Home') return resizePreview(layout, PREVIEW_LIMITS.min);
  if (key === 'End') return resizePreview(layout, PREVIEW_LIMITS.max);
  return null;
}

/** Reset Layout restores the panel defaults only; no other setting changes. */
export function resetWorkspaceLayout(): WorkspaceLayout {
  return cloneLayout(DEFAULT_WORKSPACE_LAYOUT);
}

/** Keyboard resizing for the focusable separators (ARIA window splitter). */
export function keyboardResize(
  layout: WorkspaceLayout, side: PanelSide, key: string, shift: boolean, windowWidth: number
): WorkspaceLayout | null {
  const current = effectiveLayout(layout, windowWidth)[side];
  const step = shift ? RESIZE_STEP_LARGE : RESIZE_STEP;
  // The left separator grows its panel to the right; the right one to the left.
  const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft';
  const shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
  const max = maxPanelWidthFor(layout, side, windowWidth);
  if (key === grow) return resizePanel(layout, side, Math.min(max, current + step));
  if (key === shrink) return resizePanel(layout, side, current - step);
  if (key === 'Home') return resizePanel(layout, side, PANEL_LIMITS[side].min);
  if (key === 'End') return resizePanel(layout, side, max);
  return null;
}
