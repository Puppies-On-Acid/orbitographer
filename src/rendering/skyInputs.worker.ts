import { computeSkyInputs, type GalacticSkyRequest } from '../domain/galacticSky.ts';

/**
 * Package B-R: Galactic sky CPU inputs (star population + diffuse floor) off
 * the main thread. The original audit measured this as a 126 ms main-thread
 * task at an unseen position. This worker runs the SAME pure domain function
 * as the main-thread fallback (`computeSkyInputs`), so the results are
 * identical; the arrays are transferred, not copied. One request per message,
 * one reply per request.
 */
type Request = { id: number; request: GalacticSkyRequest };

self.onmessage = (event: MessageEvent<Request>) => {
  const { id, request } = event.data;
  try {
    const started = performance.now();
    const { key, stars, floor } = computeSkyInputs(request);
    // Copies, because the worker's own cache keeps its arrays (bounded LRU, 4 entries).
    const payload = { directions: stars.directions.slice(), colors: stars.colors.slice(), sizes: stars.sizes.slice(), depth: stars.depth.slice(), count: stars.count };
    self.postMessage({ id, ok: true, key, stars: payload, floor, milliseconds: performance.now() - started },
      { transfer: [payload.directions.buffer, payload.colors.buffer, payload.sizes.buffer, payload.depth.buffer] });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
