/**
 * Three.js WebGLRenderer.dispose() releases GPU resources owned by Three,
 * but does not explicitly release the browser's WebGL rendering context.
 *
 * Since M5 Package E (ADR-0037) the orrery and each inspector preview keep ONE
 * persistent renderer across scene/body rebuilds; this runs only when a view
 * unmounts or its context was lost and is being replaced. Without a real
 * context loss on teardown, replaced canvases could exhaust the browser's
 * active-context limit and evict the orrery's context.
 * Do not call this while a renderer is still in use.
 */
export interface ReleasableWebGLRenderer {
  dispose(): void;
  forceContextLoss(): void;
  getContext(): { isContextLost(): boolean };
}

export function releaseWebGLRenderer(renderer: ReleasableWebGLRenderer): void {
  try {
    // Dispose textures, programs and Three-managed resources first.
    renderer.dispose();
  } finally {
    // WEBGL_lose_context frees the browser-side context slot immediately.
    // The actual WebGLRenderer method safely no-ops if the extension is absent.
    // A browser-lost context already released its slot. Losing it again
    // produces INVALID_OPERATION, including during automatic recovery.
    if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
  }
}

/** Canvas `data-*` keys that belong to the canvas, not to one scene: Three's
 * own `data-engine` and the DEV QA input `data-eclipse-review`. */
const CANVAS_LEVEL_KEYS = new Set(['engine', 'eclipseReview']);

/**
 * M5 Package E performance correction: a persistent renderer keeps ONE
 * canvas across scene rebuilds, so per-scene diagnostics written only
 * conditionally (e.g. neutron emission) would otherwise survive into the
 * next system. Clear them when a new scene is built, as a fresh canvas did.
 */
export function resetSceneDiagnostics(canvas: HTMLElement): void {
  for (const key of Object.keys(canvas.dataset)) if (!CANVAS_LEVEL_KEYS.has(key)) delete canvas.dataset[key];
}
