import type * as THREE from 'three';

/** Called only in development. Native review measurements, not a frame-rate
 * promise: CPU submission and optional asynchronous GPU elapsed queries. */
export function createRenderDiagnostics(renderer: THREE.WebGLRenderer) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const cpu: number[] = [], gpu: number[] = [];
  let pending: WebGLQuery | null = null, frames = 0;
  // 60 recent samples for the means (unchanged); 240 GPU samples for the
  // order statistics used by performance QA (median / P95).
  const gpuLong: number[] = [];
  const add = (list: number[], value: number, cap = 60) => { list.push(value); if (list.length > cap) list.shift(); };
  const quantile = (list: number[], q: number) => {
    if (!list.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  };
  const mean = (list: number[]) => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
  // GPU time of extra per-frame work outside the main render (the black-hole
  // body-cube capture), sampled every frame it runs (240 samples), reported as `extra`.
  const extra: number[] = [];
  let extraPending: WebGLQuery | null = null;
  const pollExtra = () => {
    if (extraPending && ext && gl.getQueryParameter(extraPending, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) add(extra, gl.getQueryParameter(extraPending, gl.QUERY_RESULT) / 1e6, 240);
      gl.deleteQuery(extraPending); extraPending = null;
    }
  };
  return {
    measure: <T>(work: () => T): T => {
      pollExtra();
      const query = !extraPending && ext ? gl.createQuery() : null;
      if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      try { return work(); } finally { if (query) { gl.endQuery(ext.TIME_ELAPSED_EXT); extraPending = query; } }
    },
    render: (scene: THREE.Scene, camera: THREE.Camera) => {
      if (pending && ext && gl.getQueryParameter(pending, gl.QUERY_RESULT_AVAILABLE)) {
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
          const ms = gl.getQueryParameter(pending, gl.QUERY_RESULT) / 1e6;
          add(gpu, ms); add(gpuLong, ms, 240);
        }
        gl.deleteQuery(pending); pending = null;
      }
      pollExtra();
      const query = !pending && ext ? gl.createQuery() : null;
      if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      const start = performance.now(); renderer.render(scene, camera); add(cpu, performance.now() - start);
      if (query) { gl.endQuery(ext.TIME_ELAPSED_EXT); pending = query; }
      renderer.domElement.dataset.renderStats = JSON.stringify({ frames: ++frames, cpuMeanMs: mean(cpu),
        gpuMeanMs: mean(gpu), gpuMedianMs: quantile(gpuLong, 0.5), gpuP95Ms: quantile(gpuLong, 0.95), gpuLongSamples: gpuLong.length,
        gpuTimerAvailable: !!ext, samples: cpu.length, gpuSamples: gpu.length,
        extraMedianMs: quantile(extra, 0.5), extraP95Ms: quantile(extra, 0.95), extraMaxMs: extra.length ? Math.max(...extra) : null, extraSamples: extra.length,
        draws: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries,
        programs: renderer.info.programs?.length ?? null });
    },
    dispose: () => { if (!gl.isContextLost()) { if (pending) gl.deleteQuery(pending); if (extraPending) gl.deleteQuery(extraPending); } pending = extraPending = null; }
  };
}
