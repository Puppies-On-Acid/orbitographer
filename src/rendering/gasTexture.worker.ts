import { bakeGas } from '../domain/gasAppearance.ts';
import type { GasBakeSpec } from '../domain/gasAppearance.ts';

// Persistent bake worker (bakeScheduler.ts); no weather synthesis runs in either render loop.
// `width`/`height` are set only for the quick preview bake (gasTextureCache.ts).
self.onmessage = (event: MessageEvent<{ spec: GasBakeSpec; width?: number; height?: number }>) => {
  const start = performance.now();
  const pixels = bakeGas(event.data.spec, event.data.width, event.data.height);
  self.postMessage({ pixels, milliseconds: performance.now() - start }, { transfer: [pixels.buffer] });
};
