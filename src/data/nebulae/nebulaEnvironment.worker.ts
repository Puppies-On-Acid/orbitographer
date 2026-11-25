// M3 P9 Phase C1: nebula membership/visibility off the main UI thread.
// One evaluator per worker lifetime: the catalogue is fetched, validated and
// indexed once, then reused for every request. Requests are handled in order;
// the client coalesces rapid switches so stale work is never queued deep.
import { createNebulaEvaluator, fetchCatalogueText, type NebulaEvaluateRequest } from './nebulaEvaluator.ts';

const evaluator = createNebulaEvaluator(fetchCatalogueText);
let chain: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<NebulaEvaluateRequest>) => {
  const request = event.data;
  if (!request || request.type !== 'evaluate') return;
  chain = chain.then(async () => { self.postMessage(await evaluator.handle(request)); });
};
