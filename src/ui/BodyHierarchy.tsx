import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { classifyAppearance } from '../domain/appearance.ts';
import { bodyClassLabel } from '../domain/bodyKnowledge.ts';
import { BODY_LIST_FILTERS, type BodyListFilter } from '../domain/bodyList.ts';
import { isFocusShortcut } from '../domain/bodySelection.ts';
import { bodyTreeRows, listedHierarchy, revealPath, treeKeyTarget, type TreeRow } from '../domain/bodyTree.ts';
import { describeRecordMetric, type BodyRecordBadge } from '../domain/galacticRecords.ts';
import { isUnresolved, orbitResolutionText, type OrbitResolution } from '../domain/orbitResolution.ts';
import { bodyDesignation } from '../domain/barycentreName.ts';
import { isAsteroidBeltCluster } from '../domain/orbitingBands.ts';
import { badgeTier, primaryBadge, rankDescription, rankLabel, sortBadges } from '../domain/recordPages.ts';
import { schematicProvenance, type SchematicLayout } from '../domain/schematicOrbits.ts';
import type { BodyNode, BodyTree } from '../domain/types.ts';
import { FocusBodyIcon } from './icons.tsx';

export function shortName(full: string, systemName: string) {
  const displayName = systemName.replace(/ · DEMO$/, '');
  return full.startsWith(displayName + ' ') ? full.slice(displayName.length + 1) : full;
}
function typeSymbol(node: BodyNode) {
  if (node.kind === 'Star') return '✦';
  if (node.kind === 'Barycentre') return '◎';
  if (isAsteroidBeltCluster(node)) return '⋯';
  return '●';
}

type Props = {
  tree: BodyTree;
  filter: BodyListFilter;
  onFilter: (filter: BodyListFilter) => void;
  selectedId: number | null;
  badgesByBody: Map<number, BodyRecordBadge[]>;
  resolutions: Map<number, OrbitResolution | null>;
  schematic: SchematicLayout | undefined;
  collapsed: ReadonlySet<number>;
  onCollapsedChange: (collapsed: ReadonlySet<number>) => void;
  onInspect: (id: number) => void;
  onFocus: (id: number) => void;
  /** UI-05: open Galactic Records at this badge's leaderboard entry. */
  onOpenRecord: (badge: BodyRecordBadge) => void;
};

/**
 * The explorer's orbital hierarchy (ARIA tree).
 *
 * Interaction semantics are unchanged from the flat list: single click (or
 * Enter) inspects without moving the camera; double-click, F and the focus
 * button fly to and follow. Branch toggles never select a body or move the
 * camera. Keyboard: Up, Down, Home, End, PageUp and PageDown move between rows,
 * Right expands or enters a branch, Left collapses or returns to the parent.
 * Category filters show matches with their ancestors as context; collapse
 * state is kept per system and restored when the filter returns to All.
 */
export const BodyHierarchy = memo(function BodyHierarchy({
  tree, filter, onFilter, selectedId, badgesByBody, resolutions, schematic,
  collapsed, onCollapsedChange, onInspect, onFocus, onOpenRecord
}: Props) {
  const menuId = useId();
  const [menu, setMenu] = useState<{ bodyId: number; anchor: HTMLButtonElement; invoker: HTMLElement } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback((restoreFocus: boolean) => {
    if (restoreFocus && menuRef.current?.contains(document.activeElement)) {
      menu?.invoker.focus({ preventScroll: true });
    }
    setMenu(null);
  }, [menu]);
  const openMenu = useCallback((bodyId: number, anchor: HTMLButtonElement, invoker: HTMLElement) => {
    setMenu(previous => previous?.anchor === anchor ? null : { bodyId, anchor, invoker });
  }, []);
  useLayoutEffect(() => {
    setMenu(null);
  }, [tree.address, selectedId, filter, collapsed, badgesByBody]);
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    const anchor = menu.anchor.getBoundingClientRect();
    const below = window.innerHeight - anchor.bottom - 12;
    const above = anchor.top - 12;
    const openUp = below < Math.min(320, element.scrollHeight) && above > below;
    element.style.left = Math.max(8, Math.min(anchor.right - element.offsetWidth, window.innerWidth - element.offsetWidth - 8)) + 'px';
    element.style.maxHeight = Math.max(0, openUp ? above : below) + 'px';
    element.style.top = (openUp ? anchor.top - 4 - element.offsetHeight : anchor.bottom + 4) + 'px';
    element.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !menu.anchor.contains(event.target as Node)) closeMenu(false);
    };
    const resize = () => closeMenu(true);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', resize); };
  }, [menu, closeMenu]);
  const hierarchy = useMemo(() => listedHierarchy(tree), [tree]);
  const rows = useMemo(() => bodyTreeRows(tree, filter, collapsed, hierarchy), [tree, filter, collapsed, hierarchy]);
  const [activeId, setActiveId] = useState<number | null>(selectedId);
  const listRef = useRef<HTMLDivElement>(null);

  // A selection made elsewhere (scene, records, history) reveals its row.
  useEffect(() => {
    if (selectedId === null || filter !== 'all') return;
    const next = revealPath(hierarchy, collapsed, selectedId);
    if (next) onCollapsedChange(next);
    setActiveId(selectedId);
    // Only react to the selection changing, not to manual collapses.
  }, [selectedId, hierarchy]);
  useEffect(() => {
    if (selectedId === null) return;
    listRef.current?.querySelector<HTMLElement>(`[data-body-id="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, rows]);

  const tabStop = rows.some(row => row.node.id === activeId) ? activeId
    : rows.some(row => row.node.id === selectedId) ? selectedId : rows[0]?.node.id ?? null;
  const toggle = (row: TreeRow) => {
    if (!row.hasChildren || filter !== 'all') return;
    const next = new Set(collapsed);
    if (row.expanded) next.add(row.node.id); else next.delete(row.node.id);
    onCollapsedChange(next);
  };
  const focusRow = (id: number) => {
    setActiveId(id);
    window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-body-id="${id}"]`)?.focus());
  };
  const allExpanded = collapsed.size === 0;

  return <div className="body-hierarchy">
    <div className="hierarchy-toolbar">
      {/* M5 Package B (ORR-079): no visible list heading above the filters. */}
      <div className="filter-row segmented" role="group" aria-label="Body category filter">
        {BODY_LIST_FILTERS.map(option =>
          <button key={option.id} type="button" aria-pressed={filter === option.id}
            className={'filter-chip ' + (filter === option.id ? 'active' : '')}
            onClick={() => onFilter(option.id)}>{option.label}</button>)}
      </div>
      <button type="button" className="text-button hierarchy-expand-all" disabled={filter !== 'all' || (allExpanded && !hierarchy.children.size)}
        data-tooltip={allExpanded ? 'Collapse every orbital branch' : 'Expand every orbital branch'}
        onClick={() => onCollapsedChange(allExpanded ? new Set(hierarchy.children.keys()) : new Set())}>
        {allExpanded ? 'Collapse Orbits' : 'Expand Orbits'}
      </button>
    </div>
    <div className="body-list" role="tree" aria-label="Bodies and belts" ref={listRef} onScroll={() => { if (menu) closeMenu(true); }}
      onKeyDown={event => {
        const index = rows.findIndex(row => row.node.id === Number((document.activeElement as HTMLElement | null)?.dataset.bodyId));
        if (index < 0) return;
        const row = rows[index];
        const target = treeKeyTarget(rows, index, event.key);
        if (target !== null) { event.preventDefault(); focusRow(rows[target].node.id); return; }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          if (row.hasChildren && !row.expanded) toggle(row);
          else if (row.hasChildren && rows[index + 1]) focusRow(rows[index + 1].node.id);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          if (row.hasChildren && row.expanded && filter === 'all') toggle(row);
          else if (row.parentRowId !== null) focusRow(row.parentRowId);
        }
      }}>
      {rows.map(row => <HierarchyRow key={row.node.id} row={row} tree={tree}
        selected={selectedId === row.node.id} tabStop={tabStop === row.node.id}
        badges={badgesByBody.get(row.node.id)} resolution={resolutions.get(row.node.id) ?? null}
        schematic={schematic} filtering={filter !== 'all'}
        onToggle={toggle} onInspect={onInspect} onFocus={onFocus} onActive={setActiveId}
        onOpenRecord={onOpenRecord} onOpenMenu={openMenu} openMenuId={menu?.bodyId === row.node.id ? menuId : undefined}/>)}
      {rows.length === 0 && <div className="empty-list" role="presentation">No matching bodies</div>}
    </div>
    {menu && (badgesByBody.get(menu.bodyId)?.length ?? 0) > 1 && createPortal(
      <div id={menuId} className="record-menu menu-popover" role="menu" aria-label="Galactic Records for this body" ref={menuRef}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== menu.anchor) closeMenu(false); }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') event.preventDefault();
            closeMenu(true);
            return;
          }
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
          const index = items.indexOf(document.activeElement as HTMLElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : event.key === 'ArrowDown' ? (index + 1) % items.length
            : event.key === 'ArrowUp' ? (index + items.length - 1) % items.length : null;
          if (next === null) return;
          event.preventDefault();
          items[next]?.focus({ preventScroll: true });
          items[next]?.scrollIntoView({ block: 'nearest' });
        }}>
        {sortBadges(badgesByBody.get(menu.bodyId) ?? []).map(badge => <button key={badge.metric} type="button" role="menuitem" tabIndex={-1}
          className="menu-item record-menu-item" onClick={() => { closeMenu(true); onOpenRecord(badge); }}>
          <span className={'record-rank rank-' + badgeTier(badge.rank)} aria-label={rankDescription(badge.rank, badge.tied)}>{rankLabel(badge.rank, badge.tied)}</span>
          <span className="menu-label">{describeRecordMetric(badge.metric)?.title ?? badge.metric}</span>
        </button>)}
      </div>, document.body)}
  </div>;
});

type RowProps = {
  row: TreeRow; tree: BodyTree; selected: boolean; tabStop: boolean;
  badges: BodyRecordBadge[] | undefined; resolution: OrbitResolution | null;
  schematic: SchematicLayout | undefined; filtering: boolean;
  onToggle: (row: TreeRow) => void; onInspect: (id: number) => void; onFocus: (id: number) => void;
  onActive: (id: number) => void;
  onOpenRecord: (badge: BodyRecordBadge) => void;
  onOpenMenu: (bodyId: number, anchor: HTMLButtonElement, invoker: HTMLElement) => void;
  openMenuId: string | undefined;
};

const HierarchyRow = memo(function HierarchyRow({
  row, tree, selected, tabStop, badges, resolution, schematic, filtering, onToggle, onInspect, onFocus, onActive,
  onOpenRecord, onOpenMenu, openMenuId
}: RowProps) {
  const { node } = row;
  const classification = bodyClassLabel(node, tree.nodes);
  const appearance = classifyAppearance(node);
  // Barycentres show their members ("A + B Barycentre"), never "Unknown body".
  const designation = bodyDesignation(tree, node);
  const shortLabel = designation.short;
  const best = badges?.length ? primaryBadge(badges) : null;
  const hasMore = (badges?.length ?? 0) > 1;
  const tier = best ? badgeTier(best.rank) : null;
  const entry = schematic?.entries.get(node.id);
  const unresolvedText = !entry && isUnresolved(resolution)
    ? orbitResolutionText(resolution, name => shortName(name, tree.name)) ?? undefined : undefined;
  const inherited = resolution?.kind === 'inherited';
  const via = row.via ? ' · orbits unscanned ' + shortName(row.via.name, tree.name) : '';
  // Known only from community data; never the player's scan.
  const community = node.communityOnly ? ' · known only from Spansh' : '';
  // Single click inspects immediately (no double-click delay); the camera only
  // moves on double-click, F, or the focus button.
  return <div role="treeitem" data-body-id={node.id} aria-level={row.depth + 1}
    aria-expanded={row.hasChildren ? row.expanded : undefined} aria-selected={selected}
    aria-current={selected ? 'true' : undefined} tabIndex={tabStop ? 0 : -1}
    aria-label={shortLabel + ', ' + classification + via + community + (best ? ', record ' + rankDescription(best.rank, best.tied) : '') + (unresolvedText ? ', ' + unresolvedText : '')}
    aria-keyshortcuts={hasMore ? 'R Shift+R' : best ? 'R' : undefined}
    className={'body-list-row' + (selected ? ' selected' : '') + (row.context ? ' is-context' : '') + (node.communityOnly ? ' is-community' : '')}
    data-community-only={node.communityOnly ? 'true' : undefined}
    style={{ '--depth': row.depth } as CSSProperties}
    data-tooltip={'Inspect ' + designation.full + via + community}
    data-shortcut={hasMore ? 'F to fly · R for best record · Shift+R for all records'
      : best ? 'F to fly · R for best record' : 'Double-click or F to fly to'}
    onFocus={() => onActive(node.id)}
    onClick={() => inspectBody(onInspect, node.id)}
    onDoubleClick={() => onFocus(node.id)}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (isFocusShortcut(event)) { event.preventDefault(); onFocus(node.id); }
      else if ((event.key === 'r' || event.key === 'R') && best && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        const anchor = event.shiftKey ? event.currentTarget.querySelector<HTMLButtonElement>('.record-more') : null;
        if (anchor) onOpenMenu(node.id, anchor, event.currentTarget);
        else onOpenRecord(best);
      }
      else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onInspect(node.id); }
    }}>
    <span className="tree-indent" aria-hidden="true"></span>
    {row.hasChildren
      ? <button type="button" className="tree-toggle" tabIndex={-1} aria-hidden="true"
          disabled={filtering} data-open={row.expanded}
          data-tooltip={filtering ? 'Branches stay open while a category filter is active' : row.expanded ? 'Collapse orbital branch' : 'Expand orbital branch'}
          onClick={event => { event.stopPropagation(); onToggle(row); }}
          onDoubleClick={event => event.stopPropagation()}><span className="disclosure-caret" data-open={row.expanded}></span></button>
      : <span className="tree-toggle-spacer" aria-hidden="true"></span>}
    <span className={'body-icon ' + (node.kind === 'Star' ? 'is-star' : isAsteroidBeltCluster(node) ? 'is-belt' : '')}
      aria-hidden="true"
      style={{ color: isAsteroidBeltCluster(node) ? '#c9a376' : '#' + appearance.color.toString(16).padStart(6, '0') }}>
      {typeSymbol(node)}
    </span>
    <span className="body-item-copy">
      <span className="body-item-name">{shortLabel}</span>
      <small>{classification}{row.via && <span className="body-item-via">{via}</span>}{node.communityOnly
        && <span className="body-item-source"> · <span aria-hidden="true">◇</span> Spansh</span>}</small>
    </span>
    {best && <span className="record-badges" onDoubleClick={event => event.stopPropagation()}>
      {/* UI-05: badges open their record; they never inspect or fly. */}
      <button type="button" tabIndex={-1} className={'record-badge tier-' + tier}
        aria-label={'Open Galactic Record: ' + rankDescription(best.rank, best.tied) + ', ' + (describeRecordMetric(best.metric)?.title ?? best.metric)}
        data-tooltip={'Open in Galactic Records: ' + rankLabel(best.rank, best.tied) + ' ' + (describeRecordMetric(best.metric)?.title ?? best.metric)}
        data-shortcut="R"
        onClick={event => { event.stopPropagation(); onOpenRecord(best); }}
        onDoubleClick={event => event.stopPropagation()}>{rankLabel(best.rank, best.tied)}</button>
      {badges && badges.length > 1 && <button type="button" tabIndex={-1} className="record-more" aria-haspopup="menu"
        aria-expanded={!!openMenuId} aria-controls={openMenuId}
        aria-label={'Show all ' + badges.length + ' Galactic Records of ' + shortLabel}
        data-tooltip={badges.length + ' top-ten records: ' + sortBadges(badges).map(b => rankLabel(b.rank, b.tied) + ' ' + (describeRecordMetric(b.metric)?.title ?? b.metric)).join(' · ')}
        data-shortcut="Shift+R from the body row"
        onClick={event => { event.stopPropagation(); onOpenMenu(node.id, event.currentTarget, event.currentTarget); }}
        onDoubleClick={event => event.stopPropagation()}>+{badges.length - 1}</button>}
    </span>}
    {entry && <span className="unknown-mark schematic-mark" data-orbit-resolution="schematic"
      data-tooltip={schematicProvenance(entry)} aria-label="Schematic position">◇</span>}
    {unresolvedText && <span className={'unknown-mark' + (inherited ? ' inherited' : '')} data-orbit-resolution={resolution?.kind}
      data-tooltip={unresolvedText} aria-label={unresolvedText}>{inherited ? '⇡?' : '?'}</span>}
    <button type="button" className="body-focus-button" tabIndex={-1}
      data-tooltip={node.kind === 'Barycentre' ? 'Frame the bodies orbiting ' + designation.short : 'Fly to and follow ' + node.name} data-shortcut="F"
      aria-label={'Focus camera on ' + shortLabel}
      onClick={event => { event.stopPropagation(); onFocus(node.id); }}
      onDoubleClick={event => event.stopPropagation()}><FocusBodyIcon /></button>
  </div>;
});

/** Single click inspects (the camera never moves on a single click). */
function inspectBody(onInspect: (id: number) => void, id: number) { onInspect(id); }
