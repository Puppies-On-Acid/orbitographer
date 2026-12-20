import { useEffect, useRef, useState, type RefObject } from 'react';
import { BackgroundActivity } from './BackgroundActivity.tsx';
import type { DiscoveryOverrides } from '../domain/discoveryPreferences.ts';
import { SystemPicker } from './SystemPicker.tsx';
import { SpanshSearch } from './CommunityDataView.tsx';
import type { GalacticPositionRecord } from '../domain/galacticCoordinates.ts';
import {
  BackIcon, ForwardIcon, LayoutIcon, LocateIcon, RefreshIcon, SettingsIcon
} from './icons.tsx';

type Props = {
  desktop: boolean;
  history: {
    canBack: boolean; canForward: boolean;
    backLabel: string | null; forwardLabel: string | null;
    onBack: () => void; onForward: () => void;
  };
  current: { locating: boolean; onGo: () => void };
  picker: {
    activeAddress: string; activeName: string; catalogRevision: number; onSelect: (address: string) => void;
    discoveryThresholds: DiscoveryOverrides; onDiscoveryThresholds: (next: DiscoveryOverrides) => void;
  };
  /** The separate Spansh search; present only while community data is on. */
  spansh?: { viewing: { address: string; galacticPosition?: GalacticPositionRecord | null }; onOpen: (address: string) => void };
  toast: { error: string | null; notice: string | null; loading: boolean; onRetry: () => void; onDismiss: () => void };
  status: { totalSystemCount: number | null; loading: boolean; onRefresh: () => void };
  /** The single Settings button at the far right of the top bar. */
  settings: { open: boolean; onToggle: () => void; buttonRef: RefObject<HTMLButtonElement | null> };
  layout: {
    leftOpen: boolean; rightOpen: boolean; focusMode: boolean;
    onToggleLeft: () => void; onToggleRight: () => void; onFocusMode: () => void; onReset: () => void;
  };
};

/**
 * Wordmark, navigation (Back / Forward / Current
 * system), global system search with the Contents Filter, and the
 * application status cluster (activity, journal connection, catalog count and
 * manual refresh) and, at the far right, the Settings button. Everything here stays available when either or
 * both side panels are collapsed.
 */
export function Masthead({ desktop, history, current, picker, spansh, toast, status, settings, layout }: Props) {
  const { error, notice } = toast;
  return <header className="masthead">
    <div className="brand" aria-label="Orbitographer — The Living Atlas of Distant Worlds">
      <div className="wordmark" aria-hidden="true"><span className="wordmark-a">Orbito</span><span className="wordmark-b">grapher</span></div>
      <div className="brand-sub" aria-hidden="true">The Living Atlas of Distant Worlds</div>
    </div>
    <nav className="masthead-nav" aria-label="System navigation">
      <div className="history-buttons" role="group" aria-label="Navigation history">
        <button type="button" className="tool-button" disabled={!history.canBack} onClick={history.onBack}
          aria-label={history.backLabel ? 'Back to ' + history.backLabel : 'Back (no earlier place)'}
          data-tooltip={history.backLabel ? 'Back to ' + history.backLabel : 'Back · no earlier place in this session'}
          data-shortcut="Alt+←"><BackIcon /></button>
        <button type="button" className="tool-button" disabled={!history.canForward} onClick={history.onForward}
          aria-label={history.forwardLabel ? 'Forward to ' + history.forwardLabel : 'Forward (nothing to return to)'}
          data-tooltip={history.forwardLabel ? 'Forward to ' + history.forwardLabel : 'Forward · nothing to return to'}
          data-shortcut="Alt+→"><ForwardIcon /></button>
      </div>
      {desktop && <button type="button" className="tool-button current-system-button" disabled={current.locating}
        onClick={current.onGo} aria-label="Go to current in-game system and resume automatic following"
        data-tooltip="Go to the latest system recorded by your Elite Dangerous journal and resume automatic following">
        <LocateIcon /><span className="current-system-label">{current.locating ? 'Locating…' : 'Current'}</span>
      </button>}
      <SystemPicker desktop={desktop} activeAddress={picker.activeAddress}
        activeName={picker.activeName} catalogRevision={picker.catalogRevision}
        onSelect={picker.onSelect} discoveryThresholds={picker.discoveryThresholds}
        onDiscoveryThresholds={picker.onDiscoveryThresholds}
        actions={desktop && spansh ? <SpanshSearch viewing={spansh.viewing} onOpen={spansh.onOpen}/> : undefined}/>
    </nav>
    <div className="head-actions">
      {(error || notice) && <div className={'journal-toast' + (error ? ' journal-toast-error' : '')}
        role={error ? 'alert' : 'status'} title={error ?? notice ?? undefined}>
        <span className="journal-toast-dot" aria-hidden="true"></span>
        <span className="journal-toast-message">{error ?? notice}</span>
        {error && desktop && <button className="journal-toast-retry" type="button"
          disabled={toast.loading} onClick={toast.onRetry}
          title="Retry journal import">{toast.loading ? '…' : 'Retry'}</button>}
        <button className="journal-toast-dismiss" type="button" onClick={toast.onDismiss}
          aria-label="Dismiss notification" title="Dismiss">×</button>
      </div>}
      <WorkspaceMenu {...layout} />
      <div className="head-status">
        <div className="head-status-row">
          <BackgroundActivity desktop={desktop}/>
          <span className={'connection-status' + (desktop ? ' live' : '')}
            data-tooltip={desktop ? 'Reading your local Elite Dangerous journal folder' : 'Browser demo: no journal access'}>
            <span className="signal-dot" aria-hidden="true"></span>{desktop ? 'Local journals' : 'Browser demo'}
          </span>
        </div>
        <div className="head-status-row head-status-secondary">
          <span className="catalog-count" data-tooltip="Systems indexed in your local catalog">
            {(status.totalSystemCount ?? 0).toLocaleString()} systems
          </span>
          {/* The label and size never change; progress is the icon turning (aria-busy). */}
          {desktop && <button className="text-button catalog-refresh" type="button" aria-busy={status.loading}
            aria-label="Refresh journals" data-tooltip="Read new journal entries now (also runs automatically)"
            onClick={status.onRefresh}><RefreshIcon /><span>Refresh</span></button>}
        </div>
      </div>
      <button ref={settings.buttonRef} type="button" className="settings-button" aria-label="Settings"
        aria-expanded={settings.open} aria-controls="settingsPanel" data-tooltip="Settings"
        onClick={settings.onToggle}><span className="settings-button-glyph" aria-hidden="true"><SettingsIcon /></span><span className="settings-button-label">Settings</span></button>
    </div>
  </header>;
}

/** Workspace layout menu: panel visibility, focus mode and reset. */
function WorkspaceMenu({ leftOpen, rightOpen, focusMode, onToggleLeft, onToggleRight, onFocusMode, onReset }: Props['layout']) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  const item = (label: string, checked: boolean | null, action: () => void, hint: string) =>
    <button type="button" role={checked === null ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked === null ? undefined : checked} className="menu-item"
      onClick={() => { action(); close(true); }}>
      <span className="menu-check" aria-hidden="true">{checked ? '✓' : ''}</span>
      <span className="menu-label">{label}</span><span className="menu-hint">{hint}</span>
    </button>;
  return <div className="workspace-menu" ref={root}>
    <button ref={trigger} type="button" className="tool-button" aria-haspopup="menu" aria-expanded={open}
      aria-label="Workspace layout" data-tooltip="Workspace layout: panels, focus mode and reset"
      onClick={() => setOpen(value => !value)}><LayoutIcon /></button>
    {open && <div className="menu-popover" role="menu" aria-label="Workspace layout"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); close(true); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
          const index = items.indexOf(document.activeElement as HTMLElement);
          items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
        }
      }}>
      {item('System explorer', leftOpen, onToggleLeft, 'Left panel')}
      {item('Body inspector', rightOpen, onToggleRight, 'Right panel')}
      <div className="menu-separator" role="separator"></div>
      {item(focusMode ? 'Exit focus mode' : 'Focus mode', null, onFocusMode, focusMode ? 'Restore panels' : 'Hide both panels')}
      {item('Reset layout', null, onReset, 'Default widths, both panels')}
    </div>}
  </div>;
}
