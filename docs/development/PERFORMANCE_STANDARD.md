# Performance and responsiveness standard

Orbitographer is designed to run beside Elite Dangerous on Windows. Accuracy, responsive exploration and predictable resource use take precedence over maximizing frame rate.

The Windows beta targets a **30 fps rendering cap**. Background work must remain bounded; do not solve scientific calculations using reduced-accuracy display-space shortcuts.

## Rendering lifecycle

- Reuse persistent WebGL renderers rather than repeatedly destroying and rebuilding their contexts.
- Prepare shader programs and scene resources asynchronously where supported; avoid long shader compilation stalls on the user interface thread.
- Share a bounded worker and texture-bake scheduler. Prioritize the visible scene over the inspector and prefetches.
- De-duplicate work, support cancellation and discard stale asynchronous results after system/quality changes.
- Limit caches, worker count and GPU uploads. Dispose unused textures, shaders and scene objects.
- Stop or reduce drawing for hidden/minimized/unfocused windows, without losing simulation time or user selection.
- Provide independent settings to reduce expensive atmosphere, ring, nebula and stellar effects.

## Expectations for contributions

Performance-sensitive changes should include reproducible before/after evidence on Windows with identical source fixtures, graphics settings, simulation time and camera framing. Measure CPU use, GPU frame cost, stutter, first-system load, memory/cache retention and interaction latency. Test both normal and resource-heavy multi-body systems.

Do not assert performance passes from a source-code review alone. A local manual Windows run and automated verification serve different purposes. Hosted CI is not configured; record the Windows tests you actually ran.

See the [system architecture](../architecture/system-architecture.md) and [validation plan](../quality/validation-plan.md).
