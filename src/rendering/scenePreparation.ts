import type * as THREE from 'three';

/**
 * M5 Package E performance correction: asynchronous program preparation.
 *
 * Equivalent to Three.js `renderer.compileAsync`, with two guards it lacks
 * (r181): its readiness poll throws inside a timer when a material is
 * disposed (or the renderer released) before compilation finishes, which
 * happens during rapid system switches and context loss, and the promise
 * then never settles.
 *
 * `renderer.compile` only SUBMITS compile/link work (Three defers status
 * queries to first use). With KHR_parallel_shader_compile the driver compiles
 * in the background and `program.isReady()` polls COMPLETION_STATUS_KHR
 * without blocking; without the extension Three reports programs ready at
 * once and the first draw links them (synchronous fallback).
 *
 * Package B-R (BRA-B-001): native traces on the owner machine show the GPU
 * process MAIN thread blocked while it processes a compile submission (each
 * long `CommandBuffer::Flush` matches the concurrent ANGLE compile-worker
 * time, 53-376 ms). Any synchronous GL query from ANY context in that window
 * waits for it: Three's first-use `getUniforms` / shader-error checks after
 * preparation stalled the main thread 117-189 ms (inspector first paint at
 * startup, the orrery's compile submission still in the GPU process), in the
 * baseline as well. So each submission is followed by a fence, and a
 * preparation resolves only once every page-wide compile submission has been
 * processed (non-blocking `getSyncParameter`), up to SUBMISSION_WAIT_CAP_MS of
 * waiting on OTHER submissions (a bounded safety valve against starvation).
 *
 * Package B-R: a program must not be DELETED while its parallel link is
 * still running. On a cold shader cache the inspector rebuilt a body for
 * High before its Standard preparation finished; retiring the older
 * instance deleted programs mid-link, the GPU process waited for the link
 * (438 ms of ANGLE worker time) and the next synchronous query from any
 * context waited with it (441-486 ms `GetProgramiv` at the dense First
 * High; the baseline has the same stall). Programs submitted by a
 * preparation stay tracked until they report completion, and viewers retire
 * replaced resources through `createRetirement` (below), which defers each
 * release (non-blocking COMPLETION_STATUS polls, SUBMISSION_WAIT_CAP_MS cap)
 * until the programs that were compiling at retirement have finished.
 *
 * Contract: it RESOLVES (never rejects) once `cancelled()` returns true, so
 * callers re-check their own disposed state afterwards; it rejects only if
 * `renderer.compile` throws. Readiness is polled every 10 ms. A later shader
 * variant change (`material.needsUpdate`, new maps) needs another call: see
 * the `needsPrepare` pattern in OrreryScene and BodyPreview3D.
 */
export const SUBMISSION_WAIT_CAP_MS = 2000;

type FenceGl = Pick<WebGL2RenderingContext, 'fenceSync' | 'getSyncParameter' | 'deleteSync' | 'flush' | 'isContextLost'
  | 'SYNC_GPU_COMMANDS_COMPLETE' | 'SYNC_STATUS' | 'SIGNALED'>;
/** Compile submissions (any renderer on the page) the GPU process may still be processing. */
const submissions = new Set<{ gl: FenceGl; fence: WebGLSync }>();
/** QA counters (no behaviour). */
export const preparationStats = { submissions: 0, waitedForOthers: 0, capped: 0, cachedOnly: 0, releasesDeferred: 0, releasesCapped: 0 };
/** Three's `WebGLProgram` as far as this module needs it (`program` is undefined once Three destroyed it). */
type ProgramStatus = { isReady(): boolean; program?: unknown };
/** Programs whose parallel compile/link may still be running, per renderer. */
const compiling = new WeakMap<object, Set<ProgramStatus>>();

function contextLost(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext() as { isContextLost?: () => boolean };
  return !!gl.isContextLost?.();
}
/** Finished, or already destroyed by Three (a deleted program is never queried). */
function programSettled(program: ProgramStatus): boolean {
  return ('program' in program && program.program === undefined) || program.isReady();
}
/** The renderer's still-compiling programs, pruning finished/destroyed ones. Non-blocking status reads. */
function stillCompiling(renderer: THREE.WebGLRenderer): ProgramStatus[] {
  const programs = compiling.get(renderer);
  if (!programs) return [];
  if (contextLost(renderer)) { programs.clear(); return []; }
  for (const program of programs) if (programSettled(program)) programs.delete(program);
  return [...programs];
}

/**
 * Package B-R (BR-F01): the lifecycle of a viewer's replaced scenes/bodies,
 * one per renderer, used by BOTH viewers for EVERY retirement path.
 *
 * - `retire(release)`: a replaced scene is KEPT (the next scene may share its
 *   programs until its own preparation is done). At most RETAINED_SCENES are
 *   kept; the oldest beyond that moves to the deferred release at once.
 * - `releaseRetained()`: the current scene is ready; every kept scene moves to
 *   the deferred release.
 * - Deferred release: an entry waits only for the programs that were still
 *   compiling when it was deferred (a snapshot, so later compiles never extend
 *   it) and runs once they report completion, its context is lost, or
 *   SUBMISSION_WAIT_CAP_MS (2 s) elapsed. At the cap the release runs anyway:
 *   a program still linking then (not seen in the measured runs; counted in
 *   `retirementStats.capped`) can make that deletion wait in the GPU process,
 *   the pre-correction behaviour, accepted as the bound on retained memory.
 *   One shared timer per renderer polls; nothing waits synchronously.
 * - `teardown(final)`: the surface is being released. Every pending release
 *   runs exactly once, then `final` (kit programs, context slot). With a live
 *   context this waits like a deferred entry (bounded by the same cap); after
 *   context loss it runs at once (deletions cannot block). The renderer's
 *   tracked programs and fences are dropped.
 *
 * Every release callback runs exactly once; a throwing callback is reported
 * and does not stop the others. Bounds: at most RETAINED_SCENES kept, and
 * every deferred entry runs within SUBMISSION_WAIT_CAP_MS of its deferral, so
 * the deferred list holds at most the scenes replaced within that window
 * (`retirementStats.peakDeferred` records the observed maximum).
 */
export const RETAINED_SCENES = 2;
export const RELEASE_POLL_MS = 16;
export const retirementStats = { deferred: 0, immediate: 0, capped: 0, teardowns: 0, peakDeferred: 0, pendingDeferred: 0 };
export interface Retirement {
  retire(release: () => void): void;
  releaseRetained(): void;
  teardown(final: () => void): void;
  /** Kept and deferred entries not yet released (QA/accounting). */
  pending(): { retained: number; deferred: number };
}
type DeferredRelease = { release: () => void; waitFor: ProgramStatus[]; since: number; done: boolean };

function runOnce(renderer: THREE.WebGLRenderer, entry: DeferredRelease) {
  if (entry.done) return;
  entry.done = true;
  try { entry.release(); } catch (error) { console.warn('Orbitographer: releasing retired GPU resources failed.', error); }
  // Three's CPU render lists can keep disposed materials and their typed
  // arrays reachable while a retired scene still has other references.
  // Rebuild these lists on the next draw. GPU textures and programs keep
  // their existing ownership and lifetime.
  renderer.renderLists?.dispose();
}

export function createRetirement(renderer: THREE.WebGLRenderer): Retirement {
  const retained: Array<() => void> = [];
  let deferred: DeferredRelease[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let finalRelease: (() => void) | null = null, finalSince = 0, finished = false;
  const due = (entry: DeferredRelease, lost: boolean, now: number) => {
    if (lost || entry.waitFor.every(programSettled)) return true;
    if (now - entry.since > SUBMISSION_WAIT_CAP_MS) { preparationStats.releasesCapped++; retirementStats.capped++; return true; }
    return false;
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer) { clearTimeout(timer); timer = null; }
    for (const release of retained.splice(0)) runOnce(renderer, { release, waitFor: [], since: 0, done: false });
    for (const entry of deferred) runOnce(renderer, entry);
    retirementStats.pendingDeferred -= deferred.length;
    deferred = [];
    compiling.delete(renderer);
    const gl = renderer.getContext() as unknown as Partial<FenceGl>;
    for (const entry of submissions) if (entry.gl === gl) {
      submissions.delete(entry);
      if (!gl.isContextLost?.()) gl.deleteSync?.(entry.fence);
    }
    const last = finalRelease; finalRelease = null;
    last?.();
  };
  const poll = () => {
    timer = null;
    const lost = contextLost(renderer), now = performance.now();
    const remaining: DeferredRelease[] = [];
    for (const entry of deferred) if (due(entry, lost, now)) runOnce(renderer, entry); else remaining.push(entry);
    retirementStats.pendingDeferred -= deferred.length - remaining.length;
    deferred = remaining;
    if (finalRelease && (lost || (!deferred.length && !stillCompiling(renderer).length) || now - finalSince > SUBMISSION_WAIT_CAP_MS)) { finish(); return; }
    if (deferred.length || finalRelease) timer = setTimeout(poll, RELEASE_POLL_MS);
  };
  const defer = (release: () => void) => {
    if (finished) { runOnce(renderer, { release, waitFor: [], since: 0, done: false }); return; }
    const waitFor = stillCompiling(renderer);
    const entry: DeferredRelease = { release, waitFor, since: performance.now(), done: false };
    if (!waitFor.length) { retirementStats.immediate++; runOnce(renderer, entry); return; }
    preparationStats.releasesDeferred++; retirementStats.deferred++;
    deferred.push(entry);
    retirementStats.pendingDeferred++;
    retirementStats.peakDeferred = Math.max(retirementStats.peakDeferred, retirementStats.pendingDeferred);
    if (!timer) timer = setTimeout(poll, RELEASE_POLL_MS);
  };
  return {
    retire(release) {
      if (finalRelease || finished) { defer(release); return; }
      retained.push(release);
      while (retained.length > RETAINED_SCENES) defer(retained.shift()!);
    },
    releaseRetained() { for (const release of retained.splice(0)) defer(release); },
    teardown(final) {
      if (finalRelease || finished) return;
      retirementStats.teardowns++;
      finalRelease = final; finalSince = performance.now();
      for (const release of retained.splice(0)) defer(release);
      if (contextLost(renderer) || (!deferred.length && !stillCompiling(renderer).length)) finish();
      else if (!timer) timer = setTimeout(poll, RELEASE_POLL_MS);
    },
    pending: () => ({ retained: retained.length, deferred: deferred.length })
  };
}

/** Three's live program count for this renderer, or -1 when unknown. */
function programCount(renderer: THREE.WebGLRenderer): number {
  const programs = (renderer as { info?: { programs?: unknown[] | null } }).info?.programs;
  return Array.isArray(programs) ? programs.length : -1;
}

function fenceGl(renderer: THREE.WebGLRenderer): FenceGl | null {
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() as unknown as Partial<FenceGl> : null;
  return gl && typeof gl.fenceSync === 'function' ? gl as FenceGl : null;
}

/** True when the GPU process has processed every outstanding compile submission on the page. Non-blocking. */
export function compileSubmissionsDrained(): boolean {
  for (const entry of submissions) {
    const { gl, fence } = entry;
    const status = gl.isContextLost() ? null : gl.getSyncParameter(fence, gl.SYNC_STATUS);
    if (status === gl.SIGNALED || status === null) {
      submissions.delete(entry);
      if (!gl.isContextLost()) gl.deleteSync(fence);
    } else return false;
  }
  return true;
}

export function prepareSceneAsync(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera,
  cancelled: () => boolean): Promise<void> {
  let pending: Set<THREE.Material>;
  const programsBefore = programCount(renderer);
  // Three compiles only VISIBLE objects, so effects
  // hidden by projected-size LOD (chromosphere/corona shells, plasma ribbons, wind/disk volumes,
  // interaction overlays, lens passes) would compile on first zoom, a main-thread stall. Subtrees
  // flagged `userData.prepareHidden` are made visible for the compile submission only.
  const forced: THREE.Object3D[] = [];
  scene.traverse(object => {
    if (!object.userData.prepareHidden) return;
    object.traverse(child => { if (!child.visible) { child.visible = true; forced.push(child); } });
  });
  try {
    pending = renderer.compile(scene, camera) as Set<THREE.Material>;
  } catch (error) {
    return Promise.reject(error);
  } finally {
    for (const object of forced) object.visible = false;
  }
  // Only NEW programs run Three's synchronous first-use queries (existing ones
  // answer from cached uniforms/attributes), so only a compile that created
  // programs submits a fence and waits for page-wide submissions to drain.
  // Unknown program counts (test doubles) keep the conservative behaviour.
  const created = programsBefore < 0 || programCount(renderer) > programsBefore;
  // Track every submitted program until it reports completion, even if this
  // preparation is cancelled meanwhile (see createRetirement).
  for (const material of pending) {
    const program = (renderer.properties.get(material) as { currentProgram?: ProgramStatus }).currentProgram;
    if (program && !program.isReady()) {
      let programs = compiling.get(renderer);
      if (!programs) compiling.set(renderer, programs = new Set());
      programs.add(program);
    }
  }
  const gl = fenceGl(renderer);
  if (created && gl && pending.size && !gl.isContextLost()) {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) {
      submissions.add({ gl, fence });
      gl.flush();
      preparationStats.submissions++;
    }
  }
  let othersSince = 0;
  return new Promise(resolve => {
    const poll = () => {
      if (cancelled()) { resolve(); return; }
      for (const material of pending) {
        const program = (renderer.properties.get(material) as { currentProgram?: { isReady(): boolean } }).currentProgram;
        if (!program || program.isReady()) pending.delete(material);
      }
      if (pending.size === 0) {
        if (!created) { preparationStats.cachedOnly++; resolve(); return; }
        if (compileSubmissionsDrained()) { resolve(); return; }
        // Own programs are ready; only other submissions are still in the GPU process.
        const now = performance.now();
        if (!othersSince) { othersSince = now; preparationStats.waitedForOthers++; }
        else if (now - othersSince > SUBMISSION_WAIT_CAP_MS) { preparationStats.capped++; resolve(); return; }
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}
