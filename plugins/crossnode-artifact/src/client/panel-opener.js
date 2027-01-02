/**
 * Transitional panel controls for CrossNode 0.6.3/0.6.4 (no programmatic openPanel API).
 *
 * Strategy (panel fallback):
 * 1. Detect `button.chat-header-tool[data-tool="plugin:crossnode-artifact:preview"]`.
 * 2. Check `aria-expanded`: if already "true", do NOT click again (avoid toggling closed).
 * 3. If absent or broken (e.g. after CrossNode upgrade), degrade cleanly to `cn.openPage(PAGE_ID)`.
 */

import { PAGE_ID, PANEL_TOOL_ATTR } from '../shared/contracts.mjs';

export const TOPBAR_PANEL_SELECTOR = `button.chat-header-tool[data-tool="${PANEL_TOOL_ATTR}"]`;

// React moves the native toggle into the dock after opening. Re-query on
// close and cancel any pending fallback so a quick close never opens a page.
const pendingChecks = new WeakMap();

function cancelPanelCheck(doc) {
  if (pendingChecks.has(doc)) {
    globalThis.clearTimeout(pendingChecks.get(doc));
    pendingChecks.delete(doc);
  }
}

export function closeArtifactPanel(cn, props, doc = globalThis.document) {
  cancelPanelCheck(doc);
  if (typeof props?.onClose === 'function') return props.onClose();
  if (typeof cn?.closePanel === 'function') return cn.closePanel();
  const { element, expanded } = inspectPanelAnchor(doc);
  if (expanded && !element.disabled && typeof element.click === 'function') {
    element.click();
  } else {
    cn?.toast?.('请使用工作台右上角的收起按钮关闭侧栏', 'info');
  }
}

export function inspectPanelAnchor(doc = globalThis.document) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return { available: false, expanded: false, element: null, selector: TOPBAR_PANEL_SELECTOR };
  }
  const btn = doc.querySelector(TOPBAR_PANEL_SELECTOR);
  if (!btn) {
    return { available: false, expanded: false, element: null, selector: TOPBAR_PANEL_SELECTOR };
  }
  const expanded = btn.getAttribute('aria-expanded') === 'true';
  return { available: true, expanded, element: btn, selector: TOPBAR_PANEL_SELECTOR };
}

function openFallbackPage(cn, onSelectFallbackPage) {
  if (typeof onSelectFallbackPage === 'function') {
    try {
      onSelectFallbackPage();
    } catch {
      // ignore
    }
  }
  if (typeof cn?.openPage === 'function') {
    cn.openPage(PAGE_ID);
    return { ok: true, method: 'openPage_fallback' };
  }
  return { ok: false, method: 'unavailable' };
}

export function openArtifactPanel(
  cn,
  {
    onSelectFallbackPage = null,
    doc = globalThis.document,
    verifyExpandedSync = false,
    verifyExpandedDelayMs = 180,
  } = {},
) {
  try {
    cancelPanelCheck(doc);
    const anchor = inspectPanelAnchor(doc);
    if (anchor.available && anchor.element) {
      if (anchor.expanded) {
        return { ok: true, method: 'already_open' };
      }
      if (typeof anchor.element.click === 'function') {
        anchor.element.click();
      }
      const expandedNow = anchor.element.getAttribute?.('aria-expanded') === 'true';
      if (expandedNow) {
        return { ok: true, method: 'topbar_click' };
      }
      if (verifyExpandedSync) {
        return openFallbackPage(cn, onSelectFallbackPage);
      }
      // In real React, click may commit aria-expanded asynchronously; verify after a short tick
      // and degrade cleanly to openPage only if the real desktop button failed to open the panel.
      if (
        verifyExpandedDelayMs > 0 &&
        doc &&
        doc === globalThis.document &&
        typeof globalThis.setTimeout === 'function'
      ) {
        pendingChecks.set(doc, globalThis.setTimeout(() => {
          pendingChecks.delete(doc);
          try {
            if (!inspectPanelAnchor(doc).expanded) {
              openFallbackPage(cn, onSelectFallbackPage);
            }
          } catch {
            // ignore
          }
        }, verifyExpandedDelayMs));
      }
      return { ok: true, method: 'topbar_click' };
    }
  } catch {
    // Fall through to official page fallback
  }

  return openFallbackPage(cn, onSelectFallbackPage);
}
