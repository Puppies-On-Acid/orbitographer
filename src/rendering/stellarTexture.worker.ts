import { bakeStellarMap } from '../domain/stellarSurface.ts';
import type { StellarFamily } from '../domain/materialCatalog.ts';
self.onmessage = (event: MessageEvent<{ family: StellarFamily; variant: number }>) => {
  const start = performance.now();
  const pixels = bakeStellarMap(event.data.family, event.data.variant);
  self.postMessage({ pixels, milliseconds: performance.now() - start }, { transfer: [pixels.buffer] });
};
