import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildNebulaIndex, catalogueFromRuntime } from '../src/domain/nebulaCatalogue.ts';
import { evaluateNebulaEnvironment, type NebulaObserver } from '../src/domain/nebulaEnvironment.ts';
import { galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { createNebulaEvaluator, type NebulaEvaluateReply, type NebulaEvaluateRequest } from '../src/data/nebulae/nebulaEvaluator.ts';
import { createNebulaEnvironmentClient, type WorkerLike } from '../src/data/nebulae/nebulaEnvironmentClient.ts';
import { RUNTIME_JSON } from '../scripts/m3/runtime-nebula-path.ts';

const TEXT = readFileSync(RUNTIME_JSON, 'utf8');
const URL_ = 'app://catalogue.json';
const index = buildNebulaIndex(catalogueFromRuntime(JSON.parse(TEXT)));
const observer = (name: string, p: EliteGalacticVector | null): NebulaObserver => ({ name, context: galacticContextFor({ address: '1',
  galacticPosition: p ? { ...p, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } : null }) });
const SOL = observer('Sol', { x: 0, y: 0, z: 0 });
const HOST = observer('Aemonz WZ-Y e6771', { x: 3886.78125, y: -660.6875, z: 33718.8125 });
const ORION = observer('V1332 Orionis', { x: 593.625, y: -430.84375, z: -1071.78125 });
const UNKNOWN = observer('Aemonz EQ-Y e1899', null);
const loader = () => { let loads = 0; return { loads: () => loads, load: async (url: string) => { loads++; assert.equal(url, URL_); return TEXT; } }; };
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('evaluator: worker transport (structured clone) is identical to the direct evaluator, catalogue loaded once', async () => {
  const l = loader();
  const evaluator = createNebulaEvaluator(l.load);
  let id = 0;
  for (const obs of [SOL, HOST, ORION, UNKNOWN]) {
    for (const quality of ['enhanced', 'basic'] as const) {
      const reply = structuredClone(await evaluator.handle({ type: 'evaluate', id: ++id, catalogueUrl: URL_, observer: obs, quality }));
      assert.equal(reply.type, 'result');
      if (reply.type !== 'result') return;
      const direct = evaluateNebulaEnvironment(index, obs, { quality });
      assert.deepEqual(reply.environment, JSON.parse(JSON.stringify(direct)), `${obs.name} ${quality}`);
      assert.equal(reply.environment.key, direct.key);
      assert.equal(reply.load !== null, id === 1, 'load timings only on the loading request');
    }
  }
  assert.equal(l.loads(), 1, 'catalogue fetched, validated and indexed once per evaluator lifetime');
});

test('evaluator: load failures fail closed and may retry; damaged data is rejected', async () => {
  let attempt = 0;
  const flaky = createNebulaEvaluator(async () => { attempt++; if (attempt === 1) throw new Error('offline'); return TEXT; });
  const first = await flaky.handle({ type: 'evaluate', id: 1, catalogueUrl: URL_, observer: SOL, quality: 'enhanced' });
  assert.deepEqual([first.type, first.type === 'error' && first.phase], ['error', 'load']);
  const second = await flaky.handle({ type: 'evaluate', id: 2, catalogueUrl: URL_, observer: SOL, quality: 'enhanced' });
  assert.equal(second.type, 'result');
  const damaged = createNebulaEvaluator(async () => TEXT.replace('"credit":"EDAstro, CMDR Orvidius and CMDR Marx"', '"credit":"x"'));
  const bad = await damaged.handle({ type: 'evaluate', id: 1, catalogueUrl: URL_, observer: SOL, quality: 'enhanced' });
  assert.equal(bad.type, 'error');
  assert.match(bad.type === 'error' ? bad.message : '', /credit/);
});

/** A controllable fake worker running the REAL evaluator; replies only when released. */
function fakeWorker(options: { autoReply?: boolean } = {}) {
  const evaluator = createNebulaEvaluator(async () => TEXT);
  const posted: NebulaEvaluateRequest[] = [];
  let terminated = false;
  const worker: WorkerLike = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(message) { posted.push(structuredClone(message)); if (options.autoReply) void release(); },
    terminate() { terminated = true; }
  };
  async function release(id?: number) {
    const request = id === undefined ? posted.shift()! : posted.splice(posted.findIndex(p => p.id === id), 1)[0];
    const reply = structuredClone(await evaluator.handle(request));
    if (!terminated) worker.onmessage?.({ data: reply });
  }
  const reply = (data: NebulaEvaluateReply) => worker.onmessage?.({ data });
  return { worker, posted, release, reply, isTerminated: () => terminated };
}
const fallbackFactory = () => createNebulaEvaluator(async () => TEXT);

test('client: rapid switching coalesces to the latest request and never delivers a superseded system', async () => {
  const fw = fakeWorker();
  const client = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker, createFallback: fallbackFactory });
  const a = client.request(SOL, 'enhanced');
  const b = client.request(ORION, 'enhanced');
  const c = client.request(HOST, 'enhanced');
  assert.equal(fw.posted.length, 1, 'one request in flight; the rest coalesced');
  assert.equal(await b, null, 'queued request superseded by a newer one');
  await fw.release();                       // A answers, but C is waiting: A must not be delivered
  assert.equal(await a, null);
  await flush();
  assert.equal(fw.posted.length, 1); assert.equal(fw.posted[0].observer.name, 'Aemonz WZ-Y e6771');
  await fw.release();
  const result = (await c)!;
  assert.equal(result.environment.observer.name, 'Aemonz WZ-Y e6771');
  assert.equal(result.mode, 'worker');
  assert.equal(result.environment.memberships[0].state, 'planetary-host');
  const s = client.stats();
  assert.deepEqual([s.requested, s.dispatched, s.superseded, s.completed], [3, 2, 2, 1]);
  client.dispose();
});

test('client: stale or unknown replies are ignored; quality changes deliver the newest quality', async () => {
  const fw = fakeWorker();
  const client = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker, createFallback: fallbackFactory });
  const first = client.request(SOL, 'enhanced');
  fw.reply({ type: 'result', id: 999, environment: {} as never, evaluateMs: 0, load: null }); // unknown id
  await fw.release();
  assert.equal((await first)!.environment.quality, 'enhanced');
  const basic = client.request(SOL, 'basic');
  await fw.release();
  const r = (await basic)!;
  assert.equal(r.environment.quality, 'basic');
  assert.deepEqual(r.environment, JSON.parse(JSON.stringify(evaluateNebulaEnvironment(index, SOL, { quality: 'basic' }))));
  client.dispose();
});

test('client: worker that cannot start, or crashes mid-request, falls back to the same evaluator on the main thread', async () => {
  const noWorker = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => { throw new Error('no workers'); }, createFallback: fallbackFactory });
  const r1 = (await noWorker.request(HOST, 'enhanced'))!;
  assert.equal(r1.mode, 'fallback');
  assert.equal(r1.environment.key, evaluateNebulaEnvironment(index, HOST).key);
  assert.equal(noWorker.stats().workerFailures, 1);
  noWorker.dispose();

  const fw = fakeWorker();
  const crashing = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker, createFallback: fallbackFactory });
  const pending = crashing.request(ORION, 'enhanced');
  fw.worker.onerror?.(new Error('worker crashed'));
  const r2 = (await pending)!;
  assert.equal(r2.mode, 'fallback', 'interrupted request re-run on the fallback');
  assert.equal(r2.environment.observer.name, 'V1332 Orionis');
  assert.ok(fw.isTerminated());
  assert.equal(crashing.stats().mode, 'fallback');
  crashing.dispose();

  const forced = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => { throw new Error('must not be called'); },
    createFallback: fallbackFactory, forceFallback: true });
  assert.equal((await forced.request(SOL, 'enhanced'))!.mode, 'fallback');
  forced.dispose();
});

test('client: catalogue load errors reject (fail closed) instead of silently retrying on the fallback', async () => {
  const fw = fakeWorker();
  let fallbackCreated = false;
  const client = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker,
    createFallback: () => { fallbackCreated = true; return fallbackFactory(); } });
  const pending = client.request(SOL, 'enhanced');
  fw.reply({ type: 'error', id: fw.posted[0].id, phase: 'load', message: 'Invalid runtime catalogue' });
  await assert.rejects(pending, /load failed: Invalid runtime catalogue/);
  assert.equal(fallbackCreated, false);
  client.dispose();
});

test('client: dispose terminates the worker and settles every pending request; later requests are inert', async () => {
  const fw = fakeWorker();
  const client = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker, createFallback: fallbackFactory });
  const a = client.request(SOL, 'enhanced');
  const b = client.request(HOST, 'enhanced');
  client.dispose();
  assert.deepEqual([await a, await b], [null, null]);
  assert.ok(fw.isTerminated());
  assert.equal(fw.worker.onmessage, null, 'handlers released (no leak through the worker)');
  assert.equal(await client.request(SOL, 'enhanced'), null);
  await fw.release().catch(() => undefined); // a late reply after dispose is harmless
  assert.equal(client.stats().disposed, true);
});

test('client: worker startup is reported separately from evaluation on the first result only', async () => {
  const fw = fakeWorker({ autoReply: true });
  const client = createNebulaEnvironmentClient({ catalogueUrl: URL_, createWorker: () => fw.worker, createFallback: fallbackFactory });
  const first = (await client.request(SOL, 'enhanced'))!;
  const second = (await client.request(HOST, 'enhanced'))!;
  assert.ok(first.load && first.load.characters === TEXT.length);
  assert.ok(first.workerStartupMs !== null && first.workerStartupMs >= 0);
  assert.equal(second.load, null); assert.equal(second.workerStartupMs, null);
  client.dispose();
});

test('packaging (C2): production builds use the real nebula client (the C1 stub alias is gone)', async () => {
  const { existsSync } = await import('node:fs');
  const config = (await import('../vite.config.ts')).default as unknown as (env: { command: string; mode: string }) => { resolve?: { alias?: unknown[] } };
  for (const env of [{ command: 'build', mode: 'production' }, { command: 'build', mode: 'development' }, { command: 'serve', mode: 'development' }]) {
    assert.equal(config(env).resolve?.alias?.length ?? 0, 0, `${env.command}/${env.mode}`);
  }
  assert.equal(existsSync(new URL('../src/data/nebulae/nebulaClientFactory.disabled.ts', import.meta.url)), false);
});
