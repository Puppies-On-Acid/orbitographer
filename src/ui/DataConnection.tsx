import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatDatabasePathPreview } from '../domain/databasePathPreview.ts';
import {
  canSubmitConnection,
  initialRecoveryDatabaseDirectory,
  recoveryGuidance,
  recoveryTitle,
  type DataConnection,
  type RecoveryMode,
  type StartupRecovery,
  type StartupProgress
} from '../domain/types.ts';
import { browseDataFolder, cancelDataConnectionChange, exitDataSetup, getDataConnection, getStartupProgress, getHardwareCapacity, isDesktop, saveDataConnection } from '../services/catalog.ts';

import { configureDecodedBaseHardware } from '../rendering/terrestrialTextureCache.ts';

const TITLE = 'Journal & Database Connection';

// Once per app session, even under React StrictMode. Optional hardware
// probing must never prevent startup or delay it indefinitely.
let hardwareStartup: Promise<void> | undefined;
function initializeHardware(): Promise<void> {
  if (!hardwareStartup) {
    hardwareStartup = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([
          getHardwareCapacity(),
          new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1500); })
        ]);
        configureDecodedBaseHardware(value);
      } catch { configureDecodedBaseHardware(null); }
      finally { if (timer !== undefined) clearTimeout(timer); }
    })();
  }
  return hardwareStartup;
}

/** Mounting the workspace starts desktop polling and catalog subscriptions. */
export function DataConnectionStartup({ render }: { render: (connection: DataConnection | null) => ReactNode }) {
  const desktop = isDesktop();
  const [connection, setConnection] = useState<DataConnection | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [checking, setChecking] = useState(desktop);
  const [progress, setProgress] = useState<StartupProgress | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [recoveryMode, setRecoveryMode] = useState<RecoveryMode | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    setChecking(true);
    setProgress(null);
    setElapsed(0);
    // Read a retained native snapshot independently of the catalog lock.
    // Serial polling avoids a request backlog and does not depend on event delivery.
    const poll = async () => {
      try {
        const next = await getStartupProgress();
        if (current && next) setProgress(next);
      } catch { /* The connection request owns startup error reporting. */ }
      if (current) {
        setElapsed(Math.floor((performance.now() - started) / 1000));
        timer = setTimeout(() => void poll(), 250);
      }
    };
    const stop = () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
    void poll();
    void Promise.all([getDataConnection(), initializeHardware()]).then(([value]) => {
      if (!current) return;
      setConnection(value);
      setError('');
      setRecoveryMode(null);
      setChecking(false);
      stop();
    }).catch(cause => {
      if (!current) return;
      setError(String(cause));
      setChecking(false);
      stop();
    });
    return stop;
  }, [desktop, retry]);
  if (!desktop || connection?.configured) return render(connection);
  const recovery = connection?.recovery ?? null;
  const retryConnection = () => {
    setError('');
    setProgress(null);
    setElapsed(0);
    setChecking(true);
    setRetry(value => value + 1);
  };
  return <main className="connection-startup" aria-labelledby="connection-title">
    {checking ? <section className="settings-modal connection-panel">
      <h1 id="connection-title">{progress?.upgrading ? "Updating your exploration catalog" : TITLE}</h1>
      <StartupProgressView progress={progress} elapsed={elapsed} />
    </section> : connection && recovery
      ? recoveryMode
        ? <ConnectionForm key={`recovery-${recoveryMode}`} connection={connection} recoveryMode={recoveryMode}
            onSaved={saved => { setRecoveryMode(null); setConnection(saved); }}
            onClose={() => setRecoveryMode(null)} />
        : <StartupRecoveryPanel recovery={recovery} journalDirectory={connection.journalDirectory}
            error={error}
            onLocateExisting={() => { setError(''); setRecoveryMode('existing'); }}
            onCreateNew={() => { setError(''); setRecoveryMode('new'); }}
            onRetry={retryConnection}
            onExit={() => void exitDataSetup()} />
      : connection
        ? <ConnectionForm connection={connection} onSaved={setConnection} onClose={exitDataSetup} />
        : <section className="settings-modal connection-panel">
          <h1 id="connection-title">{TITLE}</h1>
          {error && <>
            <p role="alert" className="connection-error">{error}</p>
            <div className="settings-footer">
              <button type="button" className="cancel-button" onClick={() => void exitDataSetup()}>Exit</button>
              <button type="button" className="fit-button" onClick={retryConnection}>Try again</button>
            </div>
          </>}
        </section>}
  </main>;
}

function StartupProgressView({ progress, elapsed }: { progress: StartupProgress | null; elapsed: number }) {
  const total = progress?.total ?? 0;
  const completed = progress?.completed;
  const count = total > 0 && completed != null ? Math.max(0, Math.min(completed, total)) : undefined;
  return <div className="startup-progress">
    {progress?.upgrading && <p>Orbitographer is preparing your existing exploration data for this version.</p>}
    <p role="status">{progress?.phase ?? 'Checking the data connection'}…</p>
    <progress aria-label="Current catalog preparation stage" max={total || 1} value={count} />
    {count !== undefined && <p>{count.toLocaleString()} of {total.toLocaleString()} systems processed ({Math.floor(count / total * 100)}% of this stage)</p>}
    {elapsed > 0 && <p className="settings-hint">Elapsed time: {Math.floor(elapsed / 60)}m {elapsed % 60}s</p>}
    {progress?.upgrading && <p className="settings-hint">This update may take several minutes for large catalogs. Please keep Orbitographer open until it finishes.</p>}
  </div>;
}

function StartupRecoveryPanel({ recovery, journalDirectory, error, onLocateExisting, onCreateNew, onRetry, onExit }: {
  recovery: StartupRecovery;
  journalDirectory: string;
  error: string;
  onLocateExisting: () => void;
  onCreateNew: () => void;
  onRetry: () => void;
  onExit: () => void;
}) {
  return <section className="settings-modal connection-panel">
    <h1 id="connection-title">{TITLE}</h1>
    <div className="connection-recovery-box" role="alert">
      <p className="connection-recovery-heading">{recoveryTitle(recovery.reason)}</p>
      <p className="connection-recovery-path">{recovery.savedDatabasePath}</p>
      <p className="connection-recovery-message">{recovery.message}</p>
    </div>
    <p>{recoveryGuidance(recovery)}</p>
    <p className="settings-hint">
      Saved journal folder preserved: {journalDirectory}
    </p>
    <p className="settings-hint">
      Your saved connection metadata and Elite Dangerous journal files have not been modified.
    </p>
    {error && <p role="alert" className="connection-error">{error}</p>}
    <div className="connection-recovery-actions">
      <button type="button" className="cancel-button" onClick={onLocateExisting}>
        Locate existing catalog
      </button>
      <button type="button" className="cancel-button" onClick={onCreateNew}>
        Create new catalog
      </button>
    </div>
    <div className="settings-footer">
      <button type="button" className="cancel-button" onClick={onExit}>Exit</button>
      <button type="button" className="fit-button" onClick={onRetry}>Try again</button>
    </div>
  </section>;
}

export function DataConnectionDialog({ connection, onSaved, onClose, onBusyChange }: {
  connection: DataConnection | null;
  onSaved: (connection: DataConnection) => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} className="settings-modal connection-panel" aria-labelledby="connection-title"
    onCancel={event => { event.preventDefault(); if (!busy.current) onClose(); }}
    onClick={event => { if (!busy.current && event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    } }}>
    {connection ? <ConnectionForm connection={connection} onSaved={onSaved} onClose={onClose}
      onBusyChange={value => { busy.current = value; onBusyChange(value); }} />
      : <>
        <h2 id="connection-title">{TITLE}</h2>
        <p>The browser demo uses synthetic systems. Connect to local journals and a catalog in the desktop app.</p>
        <div className="settings-footer"><button type="button" className="cancel-button" onClick={onClose}>Close</button></div>
      </>}
  </dialog>;
}

function ConnectionForm({ connection, recoveryMode = null, onSaved, onClose, onBusyChange }: {
  connection: DataConnection;
  recoveryMode?: RecoveryMode | null;
  onSaved: (connection: DataConnection) => void;
  onClose: () => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const recovery = recoveryMode ? connection.recovery ?? null : null;
  const [journalDirectory, setJournal] = useState(connection.journalDirectory);
  const [databaseDirectory, setDatabase] = useState(
    recovery && recoveryMode ? initialRecoveryDatabaseDirectory(recovery, recoveryMode) : connection.databaseDirectory
  );
  const [useExisting, setUseExisting] = useState(recoveryMode === 'existing');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [pending, setPending] = useState<'saving' | 'browsing' | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState('');
  const firstRun = !connection.configured && !recovery;
  const recovering = recovery !== null;
  const moving = !firstRun && !recovering && databaseDirectory !== connection.databaseDirectory;
  const processing = pending !== null;
  const canSubmit = canSubmitConnection({ processing, recoveryMode, confirmReplace, journalDirectory, databaseDirectory });
  const filePath = formatDatabasePathPreview(databaseDirectory, connection.databaseDirectory, connection.databasePath);
  const Heading = firstRun || recovering ? 'h1' : 'h2';

  async function browse(value: string, change: (path: string) => void) {
    setPending('browsing');
    onBusyChange?.(true);
    setError('');
    try {
      const path = await browseDataFolder(value);
      if (path !== null) change(path);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPending(null);
      onBusyChange?.(false);
    }
  }

  async function save() {
    if (!canSubmit) return;
    setPending('saving');
    onBusyChange?.(true);
    setError('');
    let saved: DataConnection | null = null;
    try {
      saved = await saveDataConnection(journalDirectory.trim(), databaseDirectory.trim(), useExisting, recovering && confirmReplace);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPending(null);
      setCancelRequested(false);
      onBusyChange?.(false);
    }
    if (saved) onSaved(saved);
  }

  async function cancel() {
    if (pending !== 'saving') {
      try { await onClose(); } catch (cause) { setError(String(cause)); }
      return;
    }
    setCancelRequested(true);
    try {
      await cancelDataConnectionChange();
    } catch (cause) {
      setError(String(cause));
      setCancelRequested(false);
    }
  }

  const submitLabel = recovering
    ? useExisting ? 'Use located catalog & replace connection' : 'Create new catalog & replace connection'
    : firstRun
      ? useExisting ? 'Open & index journals' : 'Create & index journals'
      : moving ? 'Migrate catalog & save' : 'Save connection';

  return <form className={firstRun || recovering ? 'settings-modal connection-panel' : undefined}
    onSubmit={event => { event.preventDefault(); if (canSubmit) void save(); }}>
    <Heading id="connection-title">{TITLE}</Heading>
    {firstRun && <p>Choose your folders to start indexing.</p>}
    {recovering && <>
      <p>
        {useExisting
          ? 'Select the folder containing your existing orbitographer.sqlite3 catalog.'
          : 'Choose an unused folder to create a new empty Orbitographer catalog.'}
      </p>
      <p className="settings-hint">Unavailable saved catalog: {recovery.savedDatabasePath}</p>
    </>}
    <p>Orbitographer reads Elite Dangerous journals and stores your exploration catalog on this PC.</p>
    <label htmlFor="journal-directory">Elite Dangerous journal folder</label>
    <div className="connection-field">
      <input id="journal-directory" required disabled={processing} spellCheck={false}
        value={journalDirectory} onChange={event => setJournal(event.target.value)} />
      <button type="button" className="cancel-button" disabled={processing} aria-label="Browse journal folder"
        onClick={() => void browse(journalDirectory, setJournal)}>Browse…</button>
    </div>
    {connection.effectiveJournalDirectory !== connection.journalDirectory &&
      <p className="settings-hint">Journal override in use for this session. {connection.effectiveJournalDirectory}</p>}
    {(connection.journalCandidates?.length ?? 0) > 1 &&
      <div className="connection-candidates" role="group" aria-label="Discovered Steam and Proton journal folders">
        <p className="settings-hint">Multiple Steam/Proton journal folders were found. Select one or enter a custom Wine/Proton path:</p>
        <div className="connection-candidate-list">
          {connection.journalCandidates!.map(candidate =>
            <button key={candidate} type="button" className="cancel-button connection-candidate-button"
              disabled={processing} onClick={() => setJournal(candidate)}>{candidate}</button>
          )}
        </div>
      </div>}
    <label htmlFor="database-directory">Database storage folder</label>
    <div className="connection-field">
      <input id="database-directory" required disabled={processing || connection.databaseOverride} spellCheck={false}
        value={databaseDirectory} onChange={event => setDatabase(event.target.value)} aria-describedby="database-location" />
      <button type="button" className="cancel-button" disabled={processing || connection.databaseOverride}
        aria-label="Browse database folder" onClick={() => void browse(databaseDirectory, setDatabase)}>Browse…</button>
    </div>
    <p className="settings-hint" id="database-location">{filePath}</p>
    {connection.databaseOverride && <p className="settings-hint">Debug database override is active for this session.</p>}
    {firstRun && <fieldset disabled={processing} className="connection-choice">
      <legend>Catalog to open</legend>
      <label><input type="radio" name="catalog-source" checked={!useExisting} onChange={() => setUseExisting(false)} /> Create a new catalog</label>
      <label><input type="radio" name="catalog-source" checked={useExisting} onChange={() => setUseExisting(true)} /> Use an existing Orbitographer catalog</label>
    </fieldset>}
    {recovering && <div className="connection-confirm">
      <label className="connection-confirm-label">
        <input type="checkbox" disabled={processing} checked={confirmReplace}
          onChange={event => setConfirmReplace(event.target.checked)} />
        <span>
          {useExisting
            ? 'Replace the saved catalog connection with this existing catalog. No previous catalog or journal files will be deleted.'
            : 'Replace the saved catalog connection and create a new catalog in this unused folder. No existing catalog or journal files will be overwritten or deleted.'}
        </span>
      </label>
    </div>}
    {moving && <p>The active catalog will move to this folder after the copy is verified. The original will be kept for recovery.</p>}
    {pending === 'saving' && <p role="status">{cancelRequested ? 'Finishing cancellation or saving the connection…'
      : moving ? 'Copying and verifying the catalog…' : 'Saving the data connection…'}</p>}
    {error && <p role="alert" className="connection-error">{error}</p>}
    <div className="settings-footer">
      <button type="button" className="cancel-button" disabled={pending === 'browsing' || cancelRequested}
        onClick={() => void cancel()}>{firstRun && !processing ? 'Exit' : recovering && !processing ? 'Back' : 'Cancel'}</button>
      <button type="submit" className="fit-button" disabled={!canSubmit}>
        {submitLabel}
      </button>
    </div>
  </form>;
}
