// Issue #178 A: automatically inspect the latest live planet/moon scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { liveDiscoveryFit, liveScanSelection } from '../src/domain/liveScan.ts';

const address = '18446744073709550001';
const scan = { systemAddress: address, bodyId: 5, timestamp: '2026-12-06T10:03:00Z', event: 'Scan' as const };
const base = { scan, primed: true, following: true, currentAddress: address, bodyIds: [0, 3, 4, 5] };

test('#178 A: a new eligible scan in the followed system selects exactly that body', () => {
  assert.equal(liveScanSelection(base), 5);
  assert.equal(liveScanSelection({ ...base, bodyIds: new Set([5]) }), 5);
});

test('#178 A: startup catch-up, manual browsing and other systems never select', () => {
  assert.equal(liveScanSelection({ ...base, primed: false }), null, 'first import of the session is history');
  assert.equal(liveScanSelection({ ...base, following: false }), null, 'a manually browsed system is never left');
  assert.equal(liveScanSelection({ ...base, currentAddress: '18446744073709550002' }), null, 'scan from another system');
  assert.equal(liveScanSelection({ ...base, scan: undefined }), null, 'no scan reported');
});

test('#178 A: exact identity only; a body missing from the snapshot is never invented', () => {
  assert.equal(liveScanSelection({ ...base, bodyIds: [0, 3, 4] }), null);
  // Decimal text comparison: a JS-number-rounded neighbour is a different system.
  assert.equal(liveScanSelection({ ...base, currentAddress: '18446744073709550000' }), null);
  assert.equal(liveScanSelection({ ...base, scan: { ...scan, bodyId: -1 } }), null);
});

test('#178 A: a scan older than the user\'s last manual choice never overrides it', () => {
  const scannedAt = Date.parse(scan.timestamp);
  assert.equal(liveScanSelection({ ...base, lastManualSelectionMs: scannedAt + 1500 }), null, 'user chose in a later second');
  assert.equal(liveScanSelection({ ...base, lastManualSelectionMs: scannedAt + 500 }), 5, 'same second: order unknown, not older');
  assert.equal(liveScanSelection({ ...base, lastManualSelectionMs: scannedAt - 500 }), 5, 'scan is newer than the choice');
  assert.equal(liveScanSelection({ ...base, lastManualSelectionMs: null }), 5);
  // Without a readable timestamp, only the caller's refresh-window guard applies.
  assert.equal(liveScanSelection({ ...base, scan: { ...scan, timestamp: '' }, lastManualSelectionMs: Date.now() }), 5);
});

test('#178 A: the app wires scan selection without camera movement or history steps', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /setCameraRequest\(previous => nextCameraRequest\(previous, 'scan'\)\);/);
  const select = app.match(/const selectScannedBody = useCallback\(\(id: number\) => \{[\s\S]*?\}, \[\]\);/)![0];
  assert.doesNotMatch(select, /setHistory|pushEntry|replaceCurrent|'focus'|'inspect'/, 'no history change, no camera move');
  assert.match(app, /manualSelectionRevisionRef\.current === manualRevision\) selectScannedBody\(scanId\);/);
  assert.match(app, /if \(report && !report\.deferredJournalFiles\) sessionPrimedRef\.current = true;/);
  assert.match(app, /if \(busy\) sessionPrimedRef\.current = false;/);
});

test('#199: scene rebuilds do not trigger a discovery fit; explicit requests use the shared flight', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // The discovery report is separate from the scene rebuild and selection intent.
  assert.doesNotMatch(scene, /hasNewPositionedBody/);
  assert.equal(scene.match(/startScanOverviewFlight\(\)/g)?.length, 1, 'explicit and automatic requests share the Fit System command');
  assert.match(scene, /if \(!previousScene\) fitView\(\);/);
  // The scan selection itself is observe-only (no follow release, no flight).
  assert.match(scene, /const observe = \(id: number \| null\) => \{\s*select\(id, false\);\s*dirty = true;\s*\};/);
});

test('#178 A: a completed surface mapping selects its body under the same safeguards', () => {
  const mapping = { ...scan, event: 'SAAScanComplete' as const };
  assert.equal(liveScanSelection({ ...base, scan: mapping }), 5);
  assert.equal(liveScanSelection({ ...base, scan: mapping, primed: false }), null);
  assert.equal(liveScanSelection({ ...base, scan: mapping, following: false }), null);
  assert.equal(liveScanSelection({ ...base, scan: mapping, lastManualSelectionMs: Date.parse(mapping.timestamp) + 1500 }), null);
});

test('#199: the View Settings option gates selection only; discovery fits are independent', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const scanned = \(snapshot: SystemSnapshot\) => !autoInspectRef\.current \? null : liveScanSelection\(/);
  const settings = readFileSync(new URL('../src/ui/ViewSettings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /<Switch setting="auto-inspect" label="Automatically inspect scanned and mapped bodies" checked=\{props\.autoInspectScans\}/);
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(scene, /autoInspect/, 'the camera never depends on the option');
  assert.match(app, /liveDiscoveryFit\(\{ scan: report\?\.latestDiscoveryScan, primed,/);
  assert.match(app, /manualCameraRevisionRef\.current !== cameraRevision/);
});

test('#199: discovery fit shares exact identity and live guards, but never fits mapping', () => {
  assert.equal(liveDiscoveryFit(base), 5);
  assert.equal(liveDiscoveryFit({ ...base, scan: { ...scan, event: 'SAAScanComplete' } }), null);
  assert.equal(liveDiscoveryFit({ ...base, primed: false }), null);
  assert.equal(liveDiscoveryFit({ ...base, following: false }), null);
  assert.equal(liveDiscoveryFit({ ...base, currentAddress: '18446744073709550002' }), null);
  assert.equal(liveDiscoveryFit({ ...base, bodyIds: [0, 3] }), null);
  assert.equal(liveDiscoveryFit({ ...base, lastManualSelectionMs: Date.parse(scan.timestamp) + 1500 }), null);
});
