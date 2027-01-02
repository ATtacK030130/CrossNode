/**
 * CrossNode Artifact Plugin (M1a) — Client entry (`client.js`).
 *
 * Registers:
 * - `cn.addPanel` ('preview'): isolated Artifact large preview panel
 * - `cn.addPage` ('integration'): integration check, rollback switches, real-shell gate probe, and openPage preview fallback
 * - `createBubbleInjector`: minimal static bubble card injector (independent kill switch + fail-closed circuit breaker)
 *
 * Strict security boundaries:
 * - ZERO innerHTML anywhere.
 * - Never exposes `cn`, RPC, paths, or credentials to preview iframes.
 * - Clicking inside any Artifact never counts as user approval.
 * - Native question cards untouched.
 */

import {
  DEFAULT_SETTINGS,
  GATE_STATES,
  HOST_EVENTS,
  HOST_METHODS,
  PAGE_ID,
  PANEL_ID,
  PLUGIN_BUILD_TAG,
  PLUGIN_VERSION,
} from './src/shared/contracts.mjs';
import { createBubbleInjector } from './src/client/bubble-injector.js';
import { createIntegrationPageComponent } from './src/client/integration-page.js';
import { createArtifactPanelComponent } from './src/client/panel.js';
import { createGalleryViewer } from './src/client/gallery.js';
import { closeArtifactPanel, openArtifactPanel } from './src/client/panel-opener.js';

function createSharedStore() {
  let state = {
    pluginState: {
      settings: { ...DEFAULT_SETTINGS },
      gate: { state: GATE_STATES.UNVERIFIED },
    },
    context: {
      projectId: null,
      conversationId: null,
      workspaceId: null,
    },
    requestedSelection: null,
    openFallbackPreview: false,
  };
  const listeners = new Set();
  const ledgerListeners = new Set();
  let bubbleDiagGetter = null;
  let lastCalculator = null;

  function notify() {
    for (const fn of listeners) {
      try {
        fn(state);
      } catch {
        // ignore listener errors
      }
    }
  }

  return {
    getState: () => state.pluginState,
    getContext: () => state.context,
    getRequestedSelection: () => state.requestedSelection,
    setBubbleDiagnosticsGetter(fn) {
      bubbleDiagGetter = typeof fn === 'function' ? fn : null;
    },
    getBubbleDiagnostics() {
      try {
        return bubbleDiagGetter ? bubbleDiagGetter() : null;
      } catch {
        return null;
      }
    },
    setPluginState(next) {
      state = { ...state, pluginState: next };
      notify();
    },
    setContext(patch) {
      const merged = { ...state.context, ...patch };
      if (
        merged.projectId === state.context.projectId &&
        merged.conversationId === state.context.conversationId &&
        merged.workspaceId === state.context.workspaceId
      ) {
        return;
      }
      state = { ...state, context: merged };
    },
    lastCalculatorFor(projectId, conversationId) {
      return lastCalculator && lastCalculator.projectId === projectId && lastCalculator.conversationId === conversationId
        ? lastCalculator : null;
    },
    requestArtifactSelection(selection) {
      lastCalculator = selection.parameterState ? selection : null;
      state = { ...state, requestedSelection: selection };
      notify();
    },
    forgetArtifactSelection({ projectId, workspaceId, artifactId, rev }) {
      const matches = sel => sel && sel.projectId === projectId && sel.artifactId === artifactId &&
        sel.rev === rev && (!workspaceId || !sel.workspaceId || workspaceId === sel.workspaceId);
      if (matches(lastCalculator)) lastCalculator = null;
      if (matches(state.requestedSelection)) state = { ...state, requestedSelection: null };
    },
    consumeArtifactSelection() {
      const sel = state.requestedSelection;
      if (sel) state = { ...state, requestedSelection: null };
      return sel;
    },
    markFallbackPreview() {
      state = { ...state, openFallbackPreview: true };
      notify();
    },
    consumeFallbackPreviewFlag() {
      const v = state.openFallbackPreview;
      if (v) state = { ...state, openFallbackPreview: false };
      return v;
    },
    notifyLedgerUpdated() {
      for (const fn of ledgerListeners) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onLedgerUpdated(fn) {
      ledgerListeners.add(fn);
      return () => ledgerListeners.delete(fn);
    },
  };
}

export default function initArtifactClient(cn) {
  const store = createSharedStore();

  const ArtifactPanel = createArtifactPanelComponent(cn, store);
  const GalleryViewer = createGalleryViewer(cn);
  let gallerySelection = null;
  const viewers = new Set();
  function showGallery(selection) {
    gallerySelection = selection;
    for (const update of viewers) update(selection);
    if (selection) openArtifactPanel(cn, { onSelectFallbackPage: () => store.markFallbackPreview() });
  }
  store.showGallery = showGallery;
  function PreviewPanelComponent(props) {
    const [selection, update] = cn.React.useState(() => gallerySelection);
    cn.React.useEffect(() => {
      viewers.add(update);
      update(gallerySelection);
      return () => {
        viewers.delete(update);
        if (!viewers.size) gallerySelection = null;
      };
    }, []);
    return selection ? cn.h(GalleryViewer, { selection, onClose: () => {
      showGallery(null);
      closeArtifactPanel(cn, props);
    } }) : cn.h(ArtifactPanel, props);
  }
  const IntegrationPageComponent = createIntegrationPageComponent(cn, store, PreviewPanelComponent);

  cn.addPanel({
    id: PANEL_ID,
    title: '产物预览',
    icon: 'eye',
    render: PreviewPanelComponent,
  });

  cn.addPage({
    id: PAGE_ID,
    title: '产物设置',
    icon: 'manage',
    render: IntegrationPageComponent,
  });

  function resolveLiveContext() {
    const cached = store.getContext();
    try {
      const route = typeof cn.route === 'function' ? cn.route() : null;
      if (route && typeof route === 'object') {
        const projectId = route.project || null;
        const conversationId = route.view === 'sessions' ? (route.item || null) : null;
        return {
          projectId,
          conversationId,
          view: route.view || null,
          workspaceId: projectId && projectId === cached.projectId ? cached.workspaceId : null,
        };
      }
    } catch {
      // ignore
    }
    return {
      projectId: cached.projectId || null,
      conversationId: cached.conversationId || null,
      view: null,
      workspaceId: cached.workspaceId || null,
    };
  }

  const bubbleInjector = createBubbleInjector({
    cn,
    getSettings: () => store.getState()?.settings || DEFAULT_SETTINGS,
    getContext: resolveLiveContext,
    onOpenGallery: showGallery,
    onSelectArtifact: (selection = {}) => {
      showGallery(null);
      const {
        projectId = null,
        workspaceId = null,
        checkoutId = null,
        conversationId = null,
        artifactId,
        rev,
        expectedSha256 = null,
      } = selection || {};
      if (!artifactId || !rev) return;
      store.requestArtifactSelection({
        projectId,
        workspaceId,
        checkoutId,
        conversationId,
        artifactId,
        rev,
        expectedSha256,
        parameterState: selection.parameterState,
      });
      openArtifactPanel(cn, {
        onSelectFallbackPage: () => store.markFallbackPreview(),
      });
    },
  });

  store.uniqueParametersFor = bubbleInjector.uniqueParametersFor;
  store.setBubbleDiagnosticsGetter(() => ({
    clientLoaded: true,
    clientRevision: cn.info?.revision || null,
    pluginVersion: cn.info?.version || PLUGIN_VERSION,
    buildTag: PLUGIN_BUILD_TAG,
    liveRoute: resolveLiveContext(),
    ...bubbleInjector.getDiagnostics(),
  }));

  let disposed = false;

  const onHashChange = () => {
    if (disposed) return;
    if (gallerySelection) showGallery(null);
    bubbleInjector.scheduleScan();
  };
  if (typeof globalThis.window?.addEventListener === 'function') {
    globalThis.window.addEventListener('hashchange', onHashChange);
  }

  // Hydrate initial state from host
  const initialCtx = resolveLiveContext();
  void cn.host(
    HOST_METHODS.GET_STATE,
    initialCtx.projectId
      ? {
          projectId: initialCtx.projectId,
          ...(initialCtx.workspaceId ? { workspaceId: initialCtx.workspaceId } : {}),
        }
      : {},
  ).then((st) => {
    if (disposed) return;
    if (!st) return;
    store.setPluginState(st);
    bubbleInjector.setEnabled(st.settings?.bubbleInjectionEnabled !== false);
    bubbleInjector.start();
  }).catch(() => {
    if (disposed) return;
    bubbleInjector.start();
  });

  const offSettings = cn.onHost?.(HOST_EVENTS.SETTINGS_UPDATED, (payload) => {
    const cur = store.getState();
    const next = { ...cur, settings: payload?.settings || cur.settings };
    store.setPluginState(next);
    bubbleInjector.setEnabled(next.settings?.bubbleInjectionEnabled !== false);
    bubbleInjector.invalidateCache();
  });

  const offGate = cn.onHost?.(HOST_EVENTS.GATE_UPDATED, (payload) => {
    const cur = store.getState();
    store.setPluginState({
      ...cur,
      gate: payload?.gate || cur.gate,
      ...(payload?.evidence ? { gateEvidence: payload.evidence } : {}),
    });
  });

  const offLedger = cn.onHost?.(HOST_EVENTS.LEDGER_UPDATED, (payload) => {
    if (payload?.deleted) store.forgetArtifactSelection(payload);
    store.notifyLedgerUpdated();
    bubbleInjector.invalidateCache(payload || null);
  });

  const offGuidance = cn.onHost?.(HOST_EVENTS.GUIDANCE_UPDATED, (payload) => {
    const cur = store.getState();
    if (payload?.guidance) {
      store.setPluginState({ ...cur, guidance: payload.guidance });
    }
  });

  const dispose = () => {
    disposed = true;
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('hashchange', onHashChange);
    }
    bubbleInjector.dispose();
    if (typeof offSettings === 'function') offSettings();
    if (typeof offGate === 'function') offGate();
    if (typeof offLedger === 'function') offLedger();
    if (typeof offGuidance === 'function') offGuidance();
  };

  if (typeof cn.onDispose === 'function') {
    cn.onDispose(dispose);
  }
  return dispose;
}
