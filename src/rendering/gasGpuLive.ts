import type * as THREE from 'three';
import type { GasBakeSpec } from '../domain/gasAppearance.ts';
import { GasGpuPrototype, gasGpuMipBytes } from './gasGpuPrototype.ts';
import type { GasGpuMap } from './gasGpuPrototype.ts';
import type { BakeRequestOptions } from './stellarTextureCache.ts';
import { observedRendererCapacity } from './terrestrialTextureCache.ts';
import { terrainResearch } from './terrestrialPersistence.ts';
import { uploadsDrained } from './uploadBudget.ts';
import { compileSubmissionsDrained } from './scenePreparation.ts';

const MiB = 2 ** 20, GiB = 2 ** 30;
/** Conservative opt-in by matched adapter capacity, not free-memory telemetry.
 * Unknown/lower-tier machines keep the existing CPU path. Overrides DEV only.
 * Issue130 research retains the canonical CPU pixel hashes by default. */
export function liveGasBudget(dev: boolean, override: unknown, research: boolean,
  capacity: { ram: number | null; dedicated: number | null }): number {
  if (dev && override === 'cpu') return 0;
  if (dev && override === 'gpu') return 64 * MiB;
  if (research) return 0;
  const { ram, dedicated } = capacity;
  if (ram === null || dedicated === null || !Number.isSafeInteger(ram) || !Number.isSafeInteger(dedicated)
      || ram < 15 * GiB || dedicated < 7.5 * GiB) return 0;
  return (dedicated >= 15.5 * GiB ? 128 : 64) * MiB;
}
const dev = !!import.meta.env?.DEV;
const override = dev ? import.meta.env?.VITE_ISSUE129_GAS_BACKEND : undefined;
const focused = () => typeof document !== 'undefined' && !document.hidden && document.hasFocus();
type Kit = { baker: GasGpuPrototype; budget: number; failed: boolean };
const kits = new WeakMap<THREE.WebGLRenderer, Kit>();
const retired = new WeakSet<THREE.WebGLRenderer>();
const views = new Map<THREE.WebGLRenderer, GasGpuView>();
const counts = { queued: 0, started: 0, previews: 0, full: 0, fallback: 0, cancelled: 0,
  peakQueued: 0, maxSubmitMs: 0, prepareMs: 0, readyMs: 0, liveBytes: 0, peakLiveBytes: 0 };
// Bounded DEV evidence only: preserve the initiating failure instead of
// losing it among subsequent CPU fallbacks from a disabled renderer.
export function gasGpuFailureReason(error: unknown): string {
  return (error instanceof Error ? error.name + ': ' + error.message : String(error)).slice(0, 240);
}
type Failure = { view: string; width: number; reason: string; stage: string; gate: string;
  disabled: boolean; residentBytes: number; budget: number };
const failures: Failure[] = [];
const failureCounts: Record<string, number> = Object.create(null);
function noteFailure(job: Job, error: unknown, stage: string, gate: string) {
  if (!dev) return;
  const renderer = job.view.renderer, kit = kits.get(renderer);
  const view = renderer.domElement.classList.contains('orbit-canvas') ? 'orrery' : 'inspector';
  const reason = gasGpuFailureReason(error);
  const key = view + ': ' + stage + ': ' + reason;
  if (Object.keys(failureCounts).length < 64 || key in failureCounts) failureCounts[key] = (failureCounts[key] ?? 0) + 1;
  if (failures.length < 64) failures.push({view,width:job.width,reason,stage,gate,
    disabled:!!kit?.failed,residentBytes:kit?.baker.residentBytes??0,budget:kit?.budget??0});
}
if (dev) Object.assign(globalThis, {
  __issue129GasStats: () => ({ ...counts, active: !!active, views: views.size, failures: [...failures], failureCounts: {...failureCounts} }),
  __issue129LoseContext: (kind: 'orrery' | 'inspector') => {
    const cls=kind==='orrery'?'orbit-canvas':'body-preview-canvas';
    const renderer=[...views.keys()].find(r=>r.domElement.classList.contains(cls));
    if(!renderer)return false;
    renderer.forceContextLoss();
    return true;
  }
});

export interface GasGpuView {
  readonly renderer: THREE.WebGLRenderer;
  readonly signal: AbortSignal;
  eligible(): boolean;
  frame(eligible: boolean): void;
  takeFrame(): boolean;
  /** The viewer has submitted its scene's own program preparation;
   * only then may the one-time bake program preparation start, so a new
   * scene's programs are never queued behind the ~2-3 s bake program. */
  allowPreparation(): void;
  preparationAllowed(): boolean;
  request(spec: GasBakeSpec, width: number, height: number, options: BakeRequestOptions): Promise<GasGpuMap>;
  stop(): void;
}
interface Job {
  view: GasGpuView; spec: GasBakeSpec; width: number; height: number;
  priority: number; rank: number; signal: AbortSignal; sequence: number;
  resolve: (map: GasGpuMap) => void; reject: (error: unknown) => void; cleanup: () => void;
}
const queue: Job[] = [];
let active: Job | null = null, seq = 0, scheduled = false;
function budgetFor(renderer: THREE.WebGLRenderer) {
  return liveGasBudget(dev, override, terrainResearch, observedRendererCapacity(renderer.getContext() as WebGL2RenderingContext));
}
function wake() {
  if (scheduled || active || !queue.length) return;
  scheduled = true;
  setTimeout(() => { scheduled = false; pump(); }, 0);
}
function pump() {
  if (active || !queue.length) return;
  queue.sort((a,b) => a.priority - b.priority || Number(b.width === 512) - Number(a.width === 512) ||
    a.rank - b.rank || a.sequence - b.sequence);
  const job = queue.shift()!;
  counts.queued = queue.length;
  job.cleanup();
  if (job.signal.aborted) { counts.cancelled++; job.reject(job.signal.reason); wake(); return; }
  active = job;
  void run(job).then(job.resolve, job.reject).finally(() => { active = null; wake(); });
}
async function run(job: Job): Promise<GasGpuMap> {
  const renderer = job.view.renderer;
  let stage = 'eligibility', gate = 'not entered';
  try {
    job.signal.throwIfAborted();
    if (kits.get(renderer)?.failed) throw new Error('GPU gas renderer disabled after earlier failure');
    if (!job.view.eligible()) throw new Error('GPU gas backend unavailable or unfocused');
    stage = 'kit';
    let kit = kits.get(renderer);
    if (!kit) {
      const budget = budgetFor(renderer);
      kit = { baker: new GasGpuPrototype(renderer, budget, 32), budget, failed: false };
      kits.set(renderer, kit);
    }
    stage = 'budget';
    const bytes = gasGpuMipBytes(job.width, job.height);
    if (kit.failed) throw new Error('GPU gas renderer disabled after earlier failure');
    if (kit.baker.residentBytes + bytes > kit.budget) throw new Error('GPU gas resident budget exceeded');
    counts.started++;
    stage = 'bake';
    let map: GasGpuMap;
    try {
      const shared = () => {
        if (!compileSubmissionsDrained()) { gate = 'waiting for compile submissions'; return false; }
        if (![...views.keys()].every(r => uploadsDrained(r))) { gate = 'waiting for texture uploads'; return false; }
        gate = 'granted'; return true;
      };
      map = await kit.baker.bake(job.spec,job.width,job.height,job.signal,() => {
        job.signal.throwIfAborted();
        if (!focused()) throw new Error('GPU gas focus lost');
        if (!job.view.takeFrame()) { gate = 'waiting for frame permit'; return false; }
        return shared();
      }, () => {
        // Program preparation submits no draw: no frame permit needed, only
        // the viewer's own scene preparation submitted first.
        job.signal.throwIfAborted();
        if (!focused()) throw new Error('GPU gas focus lost');
        if (!job.view.preparationAllowed()) { gate = 'waiting for scene preparation'; return false; }
        return shared();
      });
    } catch(error) {
      // Aborts, temporary focus loss and gate timeouts should not disable a
      // renderer permanently. Unexpected GPU failures fail closed for its life.
      if (!job.signal.aborted && focused() && !/gate timed out|budget exceeded/.test(String(error))) kit.failed = true;
      throw error;
    }
    if (job.signal.aborted) { map.dispose(); job.signal.throwIfAborted(); }
    counts[job.width === 512 ? 'previews' : 'full']++;
    counts.maxSubmitMs = Math.max(counts.maxSubmitMs,map.maxSubmitMs);
    counts.prepareMs += map.prepareMs; counts.readyMs += map.milliseconds;
    counts.liveBytes += map.bytes; counts.peakLiveBytes = Math.max(counts.peakLiveBytes,counts.liveBytes);
    let released = false;
    return { ...map, dispose() { if (released) return; released = true; counts.liveBytes -= map.bytes; map.dispose(); } };
  } catch(error) {
    if (job.signal.aborted) counts.cancelled++; else { counts.fallback++; noteFailure(job,error,stage,gate); }
    throw error;
  }
}
/** One current view per persistent renderer. Scene replacement stops queued
 * and in-flight work immediately; displayed leases survive until retirement.
 * A maximum of one stripe may start after each eligible animation frame.
 * No additional renderer, no GPU readback, no idle GPU maps. */
export function registerGasGpuView(renderer: THREE.WebGLRenderer): GasGpuView {
  views.get(renderer)?.stop();
  const controller = new AbortController();
  let permit = false, preparable = false;
  const view: GasGpuView = {
    renderer, signal: controller.signal,
    eligible: () => !controller.signal.aborted && !retired.has(renderer) && focused() &&
      !renderer.getContext().isContextLost() && !kits.get(renderer)?.failed && budgetFor(renderer) > 0,
    // A granted frame permit (the scene draws) also allows preparation, so no
    // viewer path waits longer than before multilayer gas clouds changed the ordering.
    frame: value => { permit = value && !controller.signal.aborted; if (permit) preparable = true; },
    takeFrame: () => { if (!permit || controller.signal.aborted || views.get(renderer) !== view) return false; permit = false; return true; },
    allowPreparation: () => { preparable = true; },
    preparationAllowed: () => preparable && !controller.signal.aborted && views.get(renderer) === view,
    request(spec,width,height,options) {
      if (!view.eligible() || queue.length >= 128) return Promise.reject(new Error('GPU gas queue unavailable'));
      const signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : []), ...(options.demote ? [options.demote] : [])]);
      if (signal.aborted) return Promise.reject(signal.reason);
      return new Promise<GasGpuMap>((resolve,reject) => {
        const job: Job = {view,spec,width,height,priority:options.priority ?? 0,rank:options.rank ?? 1,signal,
          sequence:seq++,resolve,reject,cleanup:() => signal.removeEventListener('abort',cancel)};
        const cancel = () => {
          const index=queue.indexOf(job);
          if(index<0)return;
          queue.splice(index,1); job.cleanup(); counts.queued=queue.length; counts.cancelled++; reject(signal.reason);
        };
        signal.addEventListener('abort',cancel,{once:true});
        queue.push(job); counts.queued=queue.length; counts.peakQueued=Math.max(counts.peakQueued,queue.length); wake();
      });
    },
    stop() {
      controller.abort(); permit=false;
      if(views.get(renderer)===view) views.delete(renderer);
    }
  };
  views.set(renderer,view);
  return view;
}
/** Called only after scene retirement releases its map owners. Await the
 * active kit's cancellation and its program retirement before context loss. */
export async function releaseLiveGasRenderer(renderer: THREE.WebGLRenderer) {
  retired.add(renderer); views.get(renderer)?.stop();
  const kit=kits.get(renderer); kits.delete(renderer);
  await kit?.baker.dispose();
}
