/**
 * Issue #162: consistent contextual tooltips for the whole interface.
 *
 * One delegated listener set and one floating element (no per-control React
 * state). Controls declare `data-tooltip` (and optionally `data-shortcut`);
 * plain `title` attributes elsewhere get the same styled tooltip, with the
 * native one suppressed only while it is shown. Tooltips appear on hover
 * after a short delay and on KEYBOARD focus, hide on Escape, scroll, pointer
 * press and blur, and are clamped inside the window. They supplement visible
 * labels and accessible names; critical warnings are never tooltip-only.
 */
const HOVER_DELAY_MS = 450;
const FOCUS_DELAY_MS = 120;
const GAP = 8;
/** Scene labels move every frame; they keep their native titles. */
const EXCLUDED = '.scene-label-layer, [data-tooltip-off]';

export interface TooltipPlacement { left: number; top: number; above: boolean }

/** Pure placement: below the anchor when it fits, else above; always inside the viewport. */
export function placeTooltip(
  anchor: { left: number; top: number; width: number; height: number },
  tip: { width: number; height: number },
  viewport: { width: number; height: number }
): TooltipPlacement {
  const margin = 6;
  const centre = anchor.left + anchor.width / 2;
  const left = Math.max(margin, Math.min(viewport.width - tip.width - margin, centre - tip.width / 2));
  const below = anchor.top + anchor.height + GAP;
  const fitsBelow = below + tip.height + margin <= viewport.height;
  const above = anchor.top - GAP - tip.height;
  const top = fitsBelow || above < margin ? Math.min(below, Math.max(margin, viewport.height - tip.height - margin)) : above;
  return { left: Math.round(left), top: Math.round(top), above: !fitsBelow && above >= margin };
}

function tooltipTarget(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof Element)) return null;
  const element = start.closest<HTMLElement>('[data-tooltip], [title]');
  if (!element || element.closest(EXCLUDED)) return null;
  return element;
}

export function installTooltips(doc: Document = document): () => void {
  const tip = doc.createElement('div');
  tip.id = 'app-tooltip';
  tip.className = 'app-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  doc.body.appendChild(tip);
  let timer = 0;
  let anchor: HTMLElement | null = null;
  let movedTitle: string | null = null;

  const restoreTitle = () => {
    // Only put the title back if React has not set a new one meanwhile.
    if (anchor && movedTitle !== null && !anchor.hasAttribute('title')) anchor.setAttribute('title', movedTitle);
    movedTitle = null;
  };
  const hide = () => {
    window.clearTimeout(timer);
    if (anchor) {
      anchor.removeAttribute('aria-describedby');
      restoreTitle();
    }
    anchor = null;
    tip.hidden = true;
  };
  const textFor = (element: HTMLElement) => {
    const text = element.dataset.tooltip ?? element.getAttribute('title') ?? '';
    const shortcut = element.dataset.shortcut;
    return { text: text.trim(), shortcut: shortcut?.trim() || null };
  };
  const show = (element: HTMLElement) => {
    if (!element.isConnected) return;
    const { text, shortcut } = textFor(element);
    if (!text) return;
    if (element.hasAttribute('title')) {
      movedTitle = element.getAttribute('title');
      element.removeAttribute('title');
    }
    tip.replaceChildren();
    const body = doc.createElement('span');
    body.className = 'app-tooltip-text';
    body.textContent = text;
    tip.appendChild(body);
    if (shortcut) {
      const key = doc.createElement('kbd');
      key.className = 'app-tooltip-key';
      key.textContent = shortcut;
      tip.appendChild(key);
    }
    tip.hidden = false;
    const rect = element.getBoundingClientRect();
    const place = placeTooltip(rect, { width: tip.offsetWidth, height: tip.offsetHeight },
      { width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight });
    tip.style.left = place.left + 'px';
    tip.style.top = place.top + 'px';
    tip.dataset.placement = place.above ? 'above' : 'below';
    if (!element.hasAttribute('aria-describedby') && element.dataset.tooltip) element.setAttribute('aria-describedby', tip.id);
  };
  const schedule = (element: HTMLElement, delay: number) => {
    if (anchor === element) return;
    hide();
    anchor = element;
    timer = window.setTimeout(() => { if (anchor === element) show(element); }, delay);
  };

  const over = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const element = tooltipTarget(event.target);
    if (element) schedule(element, HOVER_DELAY_MS);
    else if (anchor && !(event.target instanceof Node && anchor.contains(event.target))) hide();
  };
  const out = (event: PointerEvent) => {
    if (!anchor) return;
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !anchor.contains(next)) hide();
  };
  const focus = (event: FocusEvent) => {
    const element = tooltipTarget(event.target);
    // Keyboard focus only: pointer clicks also focus buttons.
    if (element && element.matches(':focus-visible')) schedule(element, FOCUS_DELAY_MS);
  };
  const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && anchor) hide(); };

  doc.addEventListener('pointerover', over, true);
  doc.addEventListener('pointerout', out, true);
  doc.addEventListener('pointerdown', hide, true);
  doc.addEventListener('focusin', focus, true);
  doc.addEventListener('focusout', hide, true);
  doc.addEventListener('keydown', key, true);
  doc.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  return () => {
    hide();
    doc.removeEventListener('pointerover', over, true);
    doc.removeEventListener('pointerout', out, true);
    doc.removeEventListener('pointerdown', hide, true);
    doc.removeEventListener('focusin', focus, true);
    doc.removeEventListener('focusout', hide, true);
    doc.removeEventListener('keydown', key, true);
    doc.removeEventListener('scroll', hide, true);
    window.removeEventListener('blur', hide);
    window.removeEventListener('resize', hide);
    tip.remove();
  };
}
