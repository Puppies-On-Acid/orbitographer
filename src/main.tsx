import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';
import { DataConnectionStartup } from './ui/DataConnection.tsx';
import { GasReview } from './ui/GasReview.tsx';
import './ui/style.css';
import { installContextMenuPolicy } from './ui/contextMenu.ts';
import { installTooltips } from './ui/tooltips.ts';
import { restoreViewPreferences } from './ui/viewPreferenceStorage.ts';
import { clearRequestedViewPreferences } from './ui/installerPreferences.ts';

// M5: no generic WebView2/browser context menu on non-editable app surfaces.
installContextMenuPolicy();
// One consistent, keyboard-accessible tooltip layer for the whole interface.
installTooltips();

// M3 Priority 3.5 physical lighting review: DEV-only, lazy, absent from dist.
const LightingReview = import.meta.env.DEV ? React.lazy(() => import('./ui/LightingReview.tsx')) : null;
// M3 Priority 4 terrestrial material review: DEV-only, lazy, absent from dist.
const TerrestrialReview = import.meta.env.DEV ? React.lazy(() => import('./ui/TerrestrialReview.tsx')) : null;
// M3 Priority 5 Stage A atmosphere review: DEV-only, lazy, absent from dist.
const AtmosphereReview = import.meta.env.DEV ? React.lazy(() => import('./ui/AtmosphereReview.tsx')) : null;
// M3 Priority 5 Stage B interacting-binary review: DEV-only, lazy, absent from dist.
const BinaryReview = import.meta.env.DEV ? React.lazy(() => import('./ui/BinaryReview.tsx')) : null;
// M3 Priority 6 planetary ring review: DEV-only, lazy, absent from dist.
const RingReview = import.meta.env.DEV ? React.lazy(() => import('./ui/RingReview.tsx')) : null;
// M3 Priority 8 asteroid-belt review: DEV-only, lazy, absent from dist.
const BeltReview = import.meta.env.DEV ? React.lazy(() => import('./ui/BeltReview.tsx')) : null;
// A PRIVATE, DEV-only optional
// module. It is loaded through import.meta.glob, which resolves to {} where the file does not
// exist (the curated public tree), so this exported file names no private module import; the
// DEV guard keeps it out of every production bundle.
const privateDevPages: Record<string, () => Promise<{ default: React.ComponentType }>> = import.meta.env.DEV
  ? import.meta.glob<{ default: React.ComponentType }>('./ui/ActivityPerf.tsx') : {};
const activityPerfPage = privateDevPages['./ui/ActivityPerf.tsx'];
const ActivityPerf = activityPerfPage ? React.lazy(activityPerfPage) : null;

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');
const params = new URLSearchParams(location.search);
// v0.5.6: restore saved View Settings BEFORE the first render (the main app
// only; DEV review routes keep the defaults for reproducible QA).
const REVIEW_ROUTES = ['lighting-review', 'terrestrial-review', 'atmosphere-review', 'binary-review', 'ring-review', 'belt-review', 'gas-review', 'activity-perf'];
void clearRequestedViewPreferences().then(() => {
  if (!(import.meta.env.DEV && REVIEW_ROUTES.some(route => params.has(route)))) restoreViewPreferences();
  createRoot(root).render(
  <React.StrictMode>
    {LightingReview && params.has('lighting-review')
        ? <React.Suspense fallback={<p>Loading lighting review…</p>}><LightingReview /></React.Suspense>
        : TerrestrialReview && params.has('terrestrial-review')
          ? <React.Suspense fallback={<p>Loading terrestrial review...</p>}><TerrestrialReview /></React.Suspense>
        : AtmosphereReview && params.has('atmosphere-review')
          ? <React.Suspense fallback={<p>Loading atmosphere review...</p>}><AtmosphereReview /></React.Suspense>
        : BinaryReview && params.has('binary-review')
          ? <React.Suspense fallback={<p>Loading binary review...</p>}><BinaryReview /></React.Suspense>
        : RingReview && params.has('ring-review')
          ? <React.Suspense fallback={<p>Loading ring review...</p>}><RingReview /></React.Suspense>
        : BeltReview && params.has('belt-review')
          ? <React.Suspense fallback={<p>Loading belt review...</p>}><BeltReview /></React.Suspense>
        : ActivityPerf && params.has('activity-perf')
          ? <React.Suspense fallback={<p>Loading activity perf...</p>}><ActivityPerf /></React.Suspense>
        : import.meta.env.DEV && params.has('gas-review') ? <GasReview />
        : <DataConnectionStartup render={initialConnection => <App initialConnection={initialConnection} />} />}
  </React.StrictMode>
  );
});
