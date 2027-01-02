/**
 * Large Preview Side Panel (`cn.addPanel`) for CrossNode Artifact Plugin (M1a).
 *
 * Security & UX guarantees:
 * - ZERO innerHTML anywhere in host React UI.
 * - The host owns the title, attribution, network status and stop controls outside the preview.
 * - Strict double-layer postMessage handshake matching `gpt-security` contract:
 *   - Sends `{ type: 'ready', nonce: handshakeNonce }` on outer iframe load to exact `sandboxOrigin`.
 *   - Only accepts messages with `event.source === iframe.contentWindow && event.origin === sandboxOrigin && data.nonce === handshakeNonce`.
 *   - NEVER exposes `cn`, host RPC, paths, or credentials to iframe.
 * - Default offline; single-use online permission requires explicit host confirmation (bound to sha256 + previewInstanceId, revoked on close/switch).
 * - Trusted Stop button kills runaway/looping iframe immediately.
 * - Unknown/reserved (e.g. react) types render a clean fallback card (source/copy/download/fullscreen + hint).
 */

import {
  ARTIFACTS_REL_DIR,
  GATE_STATES,
  HOST_METHODS,
  LIMITS,
  PAGE_ID,
  PLUGIN_BUILD_TAG,
  PLUGIN_VERSION,
  RENDERABLE_TYPES,
} from '../shared/contracts.mjs';
import { createAttachmentGrid } from './gallery.js';
import { closeArtifactPanel } from './panel-opener.js';
import { humanizeArtifactId } from '../shared/metadata.mjs';
import { mountDeclarativeArtifact } from './declarative-renderer.js';
import { mountLiveIsolatedArtifact } from './live-renderer.js';
import { renderProviderBadgeReact, resolveHostTheme, resolveProviderVisual } from './style-theme.js';
import { formatPanelStatusPresentation, humanizeSafetyReason, OFFLINE_HINT_TITLE } from '../shared/ui-copy.mjs';

function downloadBytesFile(filename, bytes, mimeType = 'application/octet-stream') {
  try {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function decodeBase64ToBytes(base64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function safeDownloadExtension(type, ext) {
  if (!RENDERABLE_TYPES.has(type) && type !== 'react') return 'txt';
  const map = { html: 'html', svg: 'svg', mermaid: 'mmd', markdown: 'md', declarative: 'json', react: 'txt' };
  return map[type] || (typeof ext === 'string' && /^[a-z0-9]{1,8}$/.test(ext) ? ext : 'txt');
}

function matchRequestedSelection(item, req) {
  if (!item || !req || !req.artifactId || !req.rev) return false;
  if (req.projectId && item.projectId !== req.projectId) return false;
  if (item.artifactId !== req.artifactId || Number(item.rev) !== Number(req.rev)) return false;
  const reqCheckout = req.checkoutId || req.workspaceId || null;
  if (reqCheckout && item.checkoutId && item.checkoutId !== reqCheckout) return false;
  return true;
}

function emptySourceState() {
  return {
    key: null,
    text: '',
    truncated: false,
    size: 0,
    sha256: null,
    type: null,
    ext: null,
    relPath: null,
    localPath: null,
    error: null,
    code: null,
  };
}

/* ---------- Epoch 30 · 清单 5：一键「复制诊断信息」（严格脱敏） ---------- */

const DIAGNOSTICS_SCHEMA = 'cn-artifact-diagnostics/v1';

/** 允许进入诊断包的 liveBrowser 字段白名单：任何本地可执行路径 / 令牌一律不外传。 */
const LIVE_BROWSER_SAFE_KEYS = Object.freeze(['available', 'brand', 'kind', 'version', 'reason', 'code']);

function safePlatform() {
  try {
    const nav = globalThis.navigator;
    if (nav && typeof nav.platform === 'string' && nav.platform.trim()) return nav.platform.trim();
  } catch {
    // ignore
  }
  try {
    if (typeof process !== 'undefined' && typeof process.platform === 'string') return process.platform;
  } catch {
    // ignore
  }
  return 'unknown';
}

function pickLiveBrowser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const key of LIVE_BROWSER_SAFE_KEYS) {
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 构建脱敏诊断包：只含插件版本 / 构建 / 平台 / 门禁 / 浏览器可用性 / 引导状态 / 选中产物元信息 / 设置 / 时间戳。
 * 严禁包含：产物正文源码、本地绝对路径、relPath、任何 token 或凭证。
 */
export function buildDiagnosticsPayload({ pluginState = null, selected = null, hostTheme = null } = {}) {
  const settings = pluginState?.settings || {};
  const gate = pluginState?.gate || {};
  const guidance = pluginState?.guidance || {};
  return {
    schema: DIAGNOSTICS_SCHEMA,
    pluginVersion: PLUGIN_VERSION,
    buildTag: PLUGIN_BUILD_TAG,
    hostBuildTag: pluginState?.buildTag || null,
    platform: safePlatform(),
    hostTheme: hostTheme || null,
    gateState: gate?.state || GATE_STATES.UNVERIFIED,
    liveBrowser: pickLiveBrowser(pluginState?.liveBrowser || pluginState?.isolatedBrowser || null),
    guidance: {
      mode: settings.guidanceMode || guidance.mode || null,
      effectiveState: guidance.effectiveState || null,
      managedRev: guidance.managedRev ?? null,
      liveRev: guidance.liveEntry?.current_rev ?? null,
    },
    selectedArtifact: selected
      ? {
          id: selected.artifactId || null,
          rev: Number(selected.rev) || null,
          type: selected.type || null,
          sha256: selected.sha256 || null,
          dangling: Boolean(selected.dangling === true || selected.status === 'missing'),
          provider: selected.creatorProvider || 'neutral',
        }
      : null,
    settings: {
      interactiveScriptsEnabled: settings.interactiveScriptsEnabled ?? null,
      bubbleInjectionEnabled: settings.bubbleInjectionEnabled ?? null,
      styleMode: settings.styleMode ?? null,
      guidanceMode: settings.guidanceMode ?? null,
      skillConflictPolicy: settings.skillConflictPolicy ?? null,
      s3AutoScanEnabled: settings.s3AutoScanEnabled ?? null,
    },
    timestamp: new Date().toISOString(),
  };
}

export function createArtifactPanelComponent(cn, sharedStore) {
  const { h, React, ui } = cn;

  const AttachmentGrid = createAttachmentGrid(cn);
  return function ArtifactPreviewPanel(props) {
    let route = null;
    try {
      route = typeof cn.route === 'function' ? cn.route() : null;
    } catch {
      route = null;
    }
    const projectId = props?.projectId || sharedStore.getContext().projectId || route?.project || null;
    const conversationId = props?.conversationId || sharedStore.getContext().conversationId || route?.item || null;
    const workspaceId = props?.workspaceId || sharedStore.getContext().workspaceId || null;

    const initialReq = React.useMemo(() => {
      const pending = sharedStore.consumeArtifactSelection?.() || sharedStore.getRequestedSelection?.()
        || sharedStore.lastCalculatorFor?.(projectId, conversationId);
      if (pending?.artifactId && pending?.rev) {
        return { ...pending, projectId: pending.projectId || projectId || null };
      }
      return null;
    }, []);

    const [artifacts, setArtifacts] = React.useState([]);
    const [listScope, setListScope] = React.useState(() => (conversationId ? 'conversation' : 'project'));
    const [typeFilter, setTypeFilter] = React.useState('all');
    const [searchQuery, setSearchQuery] = React.useState('');
    const [selectedKey, setSelectedKey] = React.useState(null);
    const [selectionError, setSelectionError] = React.useState(null);
    const [reloadTick, setReloadTick] = React.useState(0);
    const [tab, setTab] = React.useState('preview'); // 'preview' | 'source'
    const [fullscreen, setFullscreen] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const [downloading, setDownloading] = React.useState(false);
    const [previewSession, setPreviewSession] = React.useState(null);
    const [previewError, setPreviewError] = React.useState(null);
    const [sourceState, setSourceState] = React.useState(emptySourceState);
    const [frameStatus, setFrameStatus] = React.useState('idle'); // idle | loading | ready | stopped | error
    const [confirmOnline, setConfirmOnline] = React.useState(false);
    const [deleteTarget, setDeleteTarget] = React.useState(null);
    const [deleting, setDeleting] = React.useState(false);
    const deletingRef = React.useRef(false);
    const [liveFallbackStatic, setLiveFallbackStatic] = React.useState(false);
    const [pluginState, setPluginState] = React.useState(() => sharedStore.getState());
    const [hostTheme, setHostTheme] = React.useState(() => resolveHostTheme());
    const [canvasMode, setCanvasMode] = React.useState('auto'); // 'auto' | 'light' | 'dark'
    const [diagCopied, setDiagCopied] = React.useState(false);

    const iframeRef = React.useRef(null);
    const declHostRef = React.useRef(null);
    const declControllerRef = React.useRef(null);
    const liveHostRef = React.useRef(null);
    const liveControllerRef = React.useRef(null);
    const activeSessionRef = React.useRef(null);
    const readySentPreviewIdRef = React.useRef(null);
    const loadedPreviewKeyRef = React.useRef(null);
    const watchdogTimerRef = React.useRef(null);
    const pendingSelectionRef = React.useRef(initialReq);
    const [calculatorRequest, setCalculatorRequest] = React.useState(initialReq);
    const listGenRef = React.useRef(0);
    const openGenRef = React.useRef(0);
    const diagTimerRef = React.useRef(null);

    const clearWatchdog = React.useCallback(() => {
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
    }, []);

    const applyRequestedSelection = React.useCallback((req, listSnapshot) => {
      if (!req?.artifactId || !req?.rev) return;
      const normalized = { ...req, projectId: req.projectId || projectId || null };
      pendingSelectionRef.current = normalized;
      setCalculatorRequest(normalized);
      setTab('preview');
      if (Array.isArray(listSnapshot)) {
        const hit = listSnapshot.find((a) => matchRequestedSelection(a, normalized));
        if (hit) {
          pendingSelectionRef.current = null;
          setSelectionError(null);
          setSelectedKey(hit.key);
        }
      }
    }, [projectId]);

    React.useEffect(() => {
      sharedStore.setContext({ projectId, conversationId, workspaceId });
      const existingReq = sharedStore.consumeArtifactSelection?.();
      if (existingReq?.artifactId && existingReq?.rev) {
        applyRequestedSelection(existingReq, null);
      }
      return sharedStore.subscribe((next) => {
        setPluginState({ ...next.pluginState });
        if (next.requestedSelection) {
          const req = sharedStore.consumeArtifactSelection
            ? sharedStore.consumeArtifactSelection()
            : next.requestedSelection;
          if (req?.artifactId && req?.rev) {
            applyRequestedSelection(req, null);
            void refreshListRef.current?.();
          }
        }
      });
    }, [projectId, conversationId, workspaceId, applyRequestedSelection]);

    React.useEffect(() => {
      setListScope(conversationId ? 'conversation' : 'project');
    }, [projectId, conversationId]);

    const refreshList = React.useCallback(async () => {
      const gen = ++listGenRef.current;
      if (!projectId) {
        setArtifacts([]);
        setSelectedKey(null);
        setSelectionError(null);
        return;
      }
      try {
        const res = await cn.host(HOST_METHODS.LIST_ARTIFACTS, {
          projectId,
          workspaceId,
          conversationId: listScope === 'project' ? null : conversationId,
        });
        if (listGenRef.current !== gen) return;
        const list = Array.isArray(res?.artifacts) ? res.artifacts : [];
        setArtifacts(list);
        const pending = pendingSelectionRef.current;
        if (pending) {
          const hit = list.find((a) => matchRequestedSelection(a, pending));
          if (hit) {
            pendingSelectionRef.current = null;
            setSelectionError(null);
            setSelectedKey(hit.key);
          } else {
            pendingSelectionRef.current = null;
            setSelectedKey(null);
            setSelectionError({
              artifactId: pending.artifactId,
              rev: pending.rev,
              checkoutId: pending.checkoutId || pending.workspaceId || workspaceId || null,
              reason: `指定产物 ${pending.artifactId} r${pending.rev} 不在当前项目/工作区作用域中，已阻止静默切换到其他版本。`,
            });
          }
          return;
        }
        setSelectedKey((prev) => {
          if (prev && list.some((a) => a.key === prev)) return prev;
          if (prev && !list.some((a) => a.key === prev)) {
            setSelectionError({
              artifactId: prev,
              rev: null,
              checkoutId: workspaceId || null,
              reason: '先前选中的产物版本已离开当前作用域或失效，请重新选择。',
            });
            return null;
          }
          return list[0]?.key || null;
        });
      } catch {
        if (listGenRef.current === gen) {
          setArtifacts([]);
          setSelectedKey(null);
        }
      }
    }, [projectId, workspaceId, conversationId, listScope]);

    const refreshListRef = React.useRef(refreshList);
    React.useEffect(() => {
      refreshListRef.current = refreshList;
      return () => {
        refreshListRef.current = null;
        listGenRef.current++;
      };
    }, [refreshList]);

    React.useEffect(() => {
      // Clear stale context artifacts/source immediately before loading new project/workspace/conversation
      setArtifacts([]);
      setSelectionError(null);
      setPreviewSession(null);
      setPreviewError(null);
      setSourceState(emptySourceState());
      void refreshList();
      // The host may publish the delete event before the RPC resolves. The
      // completion handler refreshes once after clearing the deleted selection.
      const off = sharedStore.onLedgerUpdated(() => {
        if (!deletingRef.current) void refreshList();
      });
      return off;
    }, [refreshList]);

    const selected = React.useMemo(
      () => (selectedKey ? artifacts.find((a) => a.key === selectedKey) || null : null),
      [artifacts, selectedKey],
    );

    React.useEffect(() => {
      setDeleteTarget(null);
      setConfirmOnline(false);
    }, [projectId, conversationId, workspaceId, selected?.key, selected?.sha256, selected?.status]);

    const filteredArtifacts = React.useMemo(() => {
      const q = String(searchQuery || '').trim().toLowerCase();
      return artifacts.filter((item) => {
        if (typeFilter !== 'all' && String(item.type || '').toLowerCase() !== typeFilter) {
          return false;
        }
        if (!q) return true;
        const hay = `${item.title || ''} ${item.artifactId || ''} ${item.relPath || ''} r${item.rev}`.toLowerCase();
        return hay.includes(q);
      });
    }, [artifacts, typeFilter, searchQuery]);

    const panelRef = React.useRef(null);
    const switcherRef = React.useRef(null);
    const moreRef = React.useRef(null);
    const [widthTier, setWidthTier] = React.useState('wide');
    const [openMenu, setOpenMenu] = React.useState(null);
    const [liveStatus, setLiveStatus] = React.useState(null);
    const toggleMenu = (name) => setOpenMenu((prev) => prev === name ? null : name);

    React.useEffect(() => {
      const el = panelRef.current;
      if (!el) return undefined;
      const measure = () => {
        const width = el.clientWidth;
        if (width > 0) setWidthTier(width <= 410 ? 'tight' : width <= 540 ? 'compact' : 'wide');
      };
      measure();
      if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
      }
      globalThis.window?.addEventListener?.('resize', measure);
      return () => globalThis.window?.removeEventListener?.('resize', measure);
    }, [fullscreen]);

    React.useEffect(() => {
      if (!openMenu) return undefined;
      const wrap = (openMenu === 'switcher' ? switcherRef : moreRef).current;
      const doc = wrap?.ownerDocument;
      if (!doc) return undefined;
      const close = () => setOpenMenu(null);
      const outside = (event) => {
        if (!wrap.contains(event.target)) close();
      };
      const escape = (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setOpenMenu(null);
        wrap.querySelector('button[aria-haspopup]')?.focus();
      };
      wrap.querySelector(openMenu === 'switcher' ? 'input[type="search"]' : '[role="menuitem"]:enabled')?.focus();
      doc.addEventListener('click', outside, true);
      doc.addEventListener('keydown', escape, true);
      doc.defaultView?.addEventListener?.('blur', close);
      return () => {
        doc.defaultView?.removeEventListener?.('blur', close);
        doc.removeEventListener('click', outside, true);
        doc.removeEventListener('keydown', escape, true);
      };
    }, [openMenu]);

    React.useEffect(() => {
      if (!selected) setOpenMenu(null);
    }, [selected]);

    const versionList = React.useMemo(() => {
      if (!selected) return [];
      return artifacts
        .filter(
          (a) =>
            a.artifactId === selected.artifactId &&
            a.projectId === selected.projectId &&
            (!selected.checkoutId || a.checkoutId === selected.checkoutId),
        )
        .sort((a, b) => b.rev - a.rev);
    }, [artifacts, selected]);

    const versionListAsc = React.useMemo(
      () => [...versionList].sort((a, b) => a.rev - b.rev),
      [versionList],
    );
    const currentVersionAscIndex = React.useMemo(
      () => (selected ? versionListAsc.findIndex((v) => v.key === selected.key) : -1),
      [versionListAsc, selected],
    );
    const prevVersionItem = currentVersionAscIndex > 0 ? versionListAsc[currentVersionAscIndex - 1] : null;
    const nextVersionItem =
      currentVersionAscIndex >= 0 && currentVersionAscIndex < versionListAsc.length - 1
        ? versionListAsc[currentVersionAscIndex + 1]
        : null;

    // Cleanly stop any previous preview session when switching artifacts or unmounting
    const stopActivePreview = React.useCallback(async (reason = 'stopped', { bumpGen = true } = {}) => {
      if (bumpGen) openGenRef.current++;
      clearWatchdog();
      loadedPreviewKeyRef.current = null;
      readySentPreviewIdRef.current = null;
      const current = activeSessionRef.current;
      if (!current) return;
      activeSessionRef.current = null;
      try {
        const win = iframeRef.current?.contentWindow;
        if (win && current.sandboxOrigin && current.handshakeNonce) {
          win.postMessage({ type: 'stop', nonce: current.handshakeNonce }, current.sandboxOrigin);
        }
      } catch {
        // ignore
      }
      setPreviewSession(null);
      setFrameStatus(reason === 'timeout' ? 'stopped' : 'stopped');
      setConfirmOnline(false);
      await cn.host(HOST_METHODS.STOP_PREVIEW, {
        previewInstanceId: current.previewInstanceId,
      }).catch(() => {});
    }, [clearWatchdog]);

    const armWatchdog = React.useCallback((session) => {
      clearWatchdog();
      if (!session || !session.interactiveActive) return;
      const previewId = session.previewInstanceId;
      watchdogTimerRef.current = setTimeout(() => {
        if (activeSessionRef.current?.previewInstanceId !== previewId) return;
        cn.toast?.('预览长时间无响应，已自动停止', 'bad');
        void stopActivePreview('timeout');
      }, LIMITS.INTERACTIVE_TIMEOUT_MS);
    }, [clearWatchdog, stopActivePreview]);

    // Keep panel preview synchronized with CrossNode host light/dark theme (:root[data-theme])
    React.useEffect(() => {
      const doc = globalThis.document;
      const win = globalThis.window;
      if (!doc?.documentElement) return undefined;
      const sync = () => {
        const next = resolveHostTheme(doc, win);
        setHostTheme((prev) => (prev === next ? prev : next));
      };
      sync();
      let mo = null;
      if (typeof globalThis.MutationObserver === 'function') {
        try {
          mo = new globalThis.MutationObserver(sync);
          mo.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        } catch {
          mo = null;
        }
      }
      let mql = null;
      if (typeof win?.matchMedia === 'function') {
        try {
          mql = win.matchMedia('(prefers-color-scheme: dark)');
          mql?.addEventListener?.('change', sync);
        } catch {
          mql = null;
        }
      }
      return () => {
        mo?.disconnect?.();
        mql?.removeEventListener?.('change', sync);
      };
    }, []);

    // Reset per-artifact HTML canvas override when switching artifacts
    React.useEffect(() => {
      setCanvasMode('auto');
    }, [selectedKey]);

    // Load preview & source when selected artifact identity/snapshot changes (NEVER re-mount on updatedAt metadata churn)
    React.useEffect(() => {
      let cancelled = false;
      const targetLoadKey = selected
        ? `${projectId || ''}|${selected.checkoutId || workspaceId || ''}|${selected.key}|${selected.sha256 || ''}|${selected.status || ''}|${reloadTick}|${hostTheme}|${canvasMode}`
        : null;

      if (targetLoadKey && loadedPreviewKeyRef.current === targetLoadKey && activeSessionRef.current) {
        return undefined;
      }

      async function loadArtifact() {
        const gen = ++openGenRef.current;
        await stopActivePreview('stopped', { bumpGen: false });
        if (cancelled || openGenRef.current !== gen) return;
        // Immediately clear previous snapshot so old content can never be copied/downloaded under a new filename
        setSourceState(emptySourceState());
        setPreviewSession(null);
        setPreviewError(null);
        if (!selected) {
          setLoading(false);
          setFrameStatus('idle');
          return;
        }
        setLoading(true);
        setFrameStatus('loading');
        const effectiveWorkspaceId = selected.checkoutId || workspaceId || null;
        try {
          const srcRes = await cn.host(HOST_METHODS.READ_SOURCE, {
            projectId: selected.projectId,
            workspaceId: effectiveWorkspaceId,
            artifactId: selected.artifactId,
            rev: selected.rev,
          });
          if (cancelled || openGenRef.current !== gen) return;
          if (!srcRes?.ok) {
            setSourceState({
              ...emptySourceState(),
              key: selected.key,
              error: srcRes?.reason || '文件读取失败（可能已被移动或删除）',
              code: srcRes?.code || null,
            });
            setFrameStatus('error');
            setLoading(false);
            return;
          }
          const boundSha = srcRes.sha256 || selected.sha256 || null;
          setSourceState({
            key: selected.key,
            text: srcRes.text || '',
            truncated: Boolean(srcRes.truncated),
            size: Number(srcRes.size || 0),
            sha256: boundSha,
            type: srcRes.type || selected.type,
            ext: srcRes.ext || selected.ext,
            relPath: srcRes.relPath || selected.relPath || null,
            localPath: srcRes.localPath || null,
            error: null,
            code: null,
          });

          if (RENDERABLE_TYPES.has(srcRes.type || selected.type)) {
            const openRes = await cn.host(HOST_METHODS.OPEN_PREVIEW, {
              projectId: selected.projectId,
              workspaceId: effectiveWorkspaceId,
              conversationId: selected.conversationId || conversationId,
              artifactId: selected.artifactId,
              rev: selected.rev,
              expectedSha256: boundSha,
              workbenchOrigin: globalThis.location?.origin || '',
              theme: hostTheme,
              canvasMode,
            });
            if (cancelled || openGenRef.current !== gen) {
              if (openRes?.previewInstanceId) {
                await cn.host(HOST_METHODS.STOP_PREVIEW, { previewInstanceId: openRes.previewInstanceId }).catch(() => {});
              }
              return;
            }
            if (openRes?.ok) {
              activeSessionRef.current = openRes;
              loadedPreviewKeyRef.current = targetLoadKey;
              readySentPreviewIdRef.current = null;
              setPreviewSession(openRes);
              setPreviewError(null);
              const isDeclMode = openRes.renderMode === 'declarative' || openRes.renderMode === 'declarative_invalid';
              setFrameStatus(isDeclMode ? 'ready' : 'loading');
              if (!isDeclMode) armWatchdog(openRes);
            } else {
              loadedPreviewKeyRef.current = null;
              setPreviewSession(null);
              setPreviewError({
                code: openRes?.code || 'RENDER_FAILED',
                reason: openRes?.reason || '离线静态预览准备失败，已回退可查源码',
              });
              setFrameStatus('error');
            }
          } else {
            loadedPreviewKeyRef.current = targetLoadKey;
            setFrameStatus('idle');
          }
        } catch (err) {
          if (!cancelled && openGenRef.current === gen) {
            loadedPreviewKeyRef.current = null;
            setSourceState({
              ...emptySourceState(),
              key: selected.key,
              error: err?.message || '加载失败',
            });
            setFrameStatus('error');
          }
        } finally {
          if (!cancelled && openGenRef.current === gen) setLoading(false);
        }
      }

      void loadArtifact();
      return () => {
        cancelled = true;
        openGenRef.current++;
      };
    }, [projectId, workspaceId, conversationId, selected?.key, selected?.sha256, selected?.status, reloadTick, hostTheme, canvasMode, stopActivePreview, armWatchdog]);

    // Two different fences may refer to the same ledger key. Rebind even
    // when the preview itself stays open, after verifying its source.
    const sourceMatches = selected?.type === 'declarative' && selected.projectId === projectId &&
      sourceState.key === selected.key && sourceState.sha256 === selected.sha256;
    const requestedFence = calculatorRequest?.parameterState &&
      calculatorRequest.projectId === projectId && calculatorRequest.conversationId === conversationId &&
      matchRequestedSelection(selected, calculatorRequest) && selected.sha256 === calculatorRequest.expectedSha256;
    const parameterState = sourceMatches
      ? (requestedFence ? calculatorRequest.parameterState : sharedStore.uniqueParametersFor?.(selected, conversationId))
      : undefined;

    // Mount/update host-native declarative widget in zoomed side panel when previewSession is declarative
    React.useEffect(() => {
      const isDecl = previewSession?.renderMode === 'declarative' || previewSession?.renderMode === 'declarative_invalid';
      if (tab !== 'preview' || !isDecl || !declHostRef.current || frameStatus === 'stopped' || frameStatus === 'error') {
        if (declControllerRef.current) {
          declControllerRef.current.destroy();
          declControllerRef.current = null;
        }
        return undefined;
      }
      const ctrl = mountDeclarativeArtifact(
        declHostRef.current,
        {
          renderMode: previewSession.renderMode,
          spec: previewSession.declarativeSpec || null,
          errors: previewSession.declarativeErrors || [],
          reason: previewSession.downgradedReason || null,
        },
        { theme: hostTheme, parameterState },
      );
      declControllerRef.current = ctrl;
      return () => {
        ctrl.destroy();
        if (declControllerRef.current === ctrl) declControllerRef.current = null;
      };
    }, [tab, previewSession, hostTheme, frameStatus, parameterState]);

    React.useEffect(() => {
      setLiveFallbackStatic(false);
    }, [selected?.key, selected?.sha256, reloadTick]);

    // Mount/update Route A live isolated browser widget in zoomed side panel
    React.useEffect(() => {
      const isLive = Boolean(
        previewSession?.renderMode === 'live_isolated' &&
        previewSession?.liveIsolatedAvailable === true &&
        !liveFallbackStatic,
      );
      setLiveStatus(null);
      if (tab !== 'preview' || !isLive || !liveHostRef.current || !selected || frameStatus === 'stopped' || frameStatus === 'error') {
        if (liveControllerRef.current) {
          liveControllerRef.current.destroy();
          liveControllerRef.current = null;
        }
        return undefined;
      }
      const ctrl = mountLiveIsolatedArtifact(liveHostRef.current, {
        cn,
        projectId: selected.projectId,
        workspaceId,
        conversationId: selected.conversationId || conversationId,
        artifactId: selected.artifactId,
        rev: selected.rev,
        expectedSha256: previewSession.sha256,
        title: previewSession.title || selected.title || selected.artifactId,
        initialWidth: 960,
        initialHeight: 680,
        compact: false,
        onPresentationChange: (presentation, { hasGrant = false, blockedCount = 0 } = {}) => {
          setLiveStatus((prev) => {
            if (prev?.session === previewSession && prev.presentation.barText === presentation.barText &&
                prev.presentation.hintText === presentation.hintText && prev.presentation.state === presentation.state &&
                prev.presentation.tone === presentation.tone && prev.hasGrant === hasGrant &&
                prev.blockedCount === blockedCount) return prev;
            return { session: previewSession, presentation, hasGrant, blockedCount };
          });
        },
        onFallbackStatic: () => setLiveFallbackStatic(true),
        onViewSource: () => setTab('source'),
      });
      liveControllerRef.current = ctrl;
      return () => {
        ctrl.destroy();
        if (liveControllerRef.current === ctrl) liveControllerRef.current = null;
      };
    }, [tab, previewSession, selected?.projectId, selected?.artifactId, selected?.rev, selected?.conversationId, workspaceId, conversationId, liveFallbackStatic, frameStatus]);

    // Unmount cleanup: always revoke active preview & online grant
    React.useEffect(() => () => {
      void stopActivePreview();
    }, [stopActivePreview]);

    // Strict postMessage listener (validates source + origin + handshakeNonce; zero RPC relay)
    React.useEffect(() => {
      function onMessage(event) {
        const cur = activeSessionRef.current;
        if (!cur || !iframeRef.current) return;
        if (event.source !== iframeRef.current.contentWindow) return;
        if (event.origin !== cur.sandboxOrigin) return;
        const data = event.data;
        if (!data || typeof data !== 'object' || data.nonce !== cur.handshakeNonce) return;

        if (data.type === 'ready' || data.type === 'frame-ready') {
          setFrameStatus('ready');
          armWatchdog(cur);
        } else if (data.type === 'heartbeat') {
          armWatchdog(cur);
        } else if (data.type === 'stop' || data.type === 'stopped' || data.type === 'timeout') {
          void stopActivePreview('stopped');
        } else if (data.type === 'error') {
          clearWatchdog();
          setFrameStatus('error');
        }
      }
      globalThis.window?.addEventListener('message', onMessage);
      return () => globalThis.window?.removeEventListener('message', onMessage);
    }, [armWatchdog, clearWatchdog, stopActivePreview]);

    const handleIframeLoad = React.useCallback(() => {
      const cur = activeSessionRef.current;
      const win = iframeRef.current?.contentWindow;
      if (!cur || !win || !cur.sandboxOrigin || !cur.handshakeNonce) return;
      if (readySentPreviewIdRef.current === cur.previewInstanceId) return;
      readySentPreviewIdRef.current = cur.previewInstanceId;
      try {
        win.postMessage({ type: 'ready', nonce: cur.handshakeNonce }, cur.sandboxOrigin);
      } catch {
        // ignore
      }
    }, []);

    const handleApproveOnline = React.useCallback(async () => {
      if (!selected) return;
      setConfirmOnline(false);
      await stopActivePreview();
      const gen = ++openGenRef.current;
      const res = await cn.host(HOST_METHODS.OPEN_PREVIEW, {
        projectId: selected.projectId,
        workspaceId,
        conversationId: selected.conversationId || conversationId,
        artifactId: selected.artifactId,
        rev: selected.rev,
        workbenchOrigin: globalThis.location?.origin || '',
        requestOnline: true,
        userConfirmedOnline: true,
        approvedSha256: selected.sha256,
        theme: hostTheme,
        canvasMode,
      });
      if (openGenRef.current !== gen) {
        if (res?.previewInstanceId) {
          await cn.host(HOST_METHODS.STOP_PREVIEW, { previewInstanceId: res.previewInstanceId }).catch(() => {});
        }
        return;
      }
      if (res?.ok) {
        activeSessionRef.current = res;
        setPreviewSession(res);
        setFrameStatus('loading');
        armWatchdog(res);
        if (res.onlineApproved === true) {
          cn.toast?.('已授权本次加载联网（绑定当前内容与实例，加载完成即失效）', 'info');
        } else {
          cn.toast?.('当前仍受离线静态策略限制，未启用联网预览', 'info');
        }
      } else {
        cn.toast?.(res?.reason || '无法启用联网预览', 'bad');
      }
    }, [selected, workspaceId, conversationId, hostTheme, canvasMode, stopActivePreview, armWatchdog]);

    // Never keep hidden interactive/online scripts running in background when viewing source;
    // keep-alive via CSS display:none is strictly limited to no-script static previews.
    React.useEffect(() => {
      const cur = activeSessionRef.current;
      if (tab === 'source' && cur && (cur.interactiveActive || cur.onlineApproved)) {
        void stopActivePreview('stopped');
      }
    }, [tab, stopActivePreview]);

    const actionsReady = Boolean(
      selected &&
      !loading &&
      !sourceState.error &&
      sourceState.key === selected.key &&
      sourceState.sha256,
    );

    const handleCopy = () => {
      if (!actionsReady || !sourceState.text) return;
      globalThis.navigator?.clipboard?.writeText(sourceState.text).then(
        () =>
          cn.toast?.(
            sourceState.truncated
              ? '已复制前 256 KiB 截断源码（完整原件请点击「下载」）'
              : '已复制源码',
            'ok',
          ),
        () => cn.toast?.('复制失败', 'bad'),
      );
    };

    const targetPath = sourceState.key === selected?.key
      ? sourceState.localPath || sourceState.relPath || selected?.relPath : selected?.relPath;
    const handleCopyLocalPath = () => {
      if (!targetPath) return;
      globalThis.navigator?.clipboard?.writeText(targetPath).then(
        () => cn.toast?.('已复制本地路径（可在文件管理器中定位，插件绝不自动打开浏览器）', 'ok'),
        () => cn.toast?.('复制本地路径失败', 'bad'),
      );
    };

    // Epoch 30 · 清单 5：一键复制脱敏诊断信息（零产物正文、零本地路径、零凭证）
    const handleCopyDiagnostics = () => {
      let text = '';
      try {
        text = JSON.stringify(buildDiagnosticsPayload({ pluginState, selected, hostTheme }), null, 2);
      } catch {
        cn.toast?.('诊断信息序列化失败', 'bad');
        return;
      }
      const clip = globalThis.navigator?.clipboard;
      if (!clip || typeof clip.writeText !== 'function') {
        cn.toast?.('剪贴板不可用，无法复制诊断信息', 'bad');
        return;
      }
      clip.writeText(text).then(
        () => {
          setDiagCopied(true);
          if (diagTimerRef.current) clearTimeout(diagTimerRef.current);
          diagTimerRef.current = setTimeout(() => setDiagCopied(false), 1600);
          cn.toast?.('已复制诊断信息（已脱敏，不含产物正文、本地路径与任何凭证）', 'ok');
        },
        () => cn.toast?.('复制诊断信息失败（剪贴板被拒绝）', 'bad'),
      );
    };

    React.useEffect(() => () => {
      if (diagTimerRef.current) clearTimeout(diagTimerRef.current);
    }, []);

    const handleDownload = async () => {
      if (!actionsReady || downloading || !selected) return;
      setDownloading(true);
      try {
        const res = await cn.host(HOST_METHODS.READ_DOWNLOAD_BYTES, {
          projectId: selected.projectId,
          workspaceId: selected.checkoutId || workspaceId || null,
          artifactId: selected.artifactId,
          rev: selected.rev,
          expectedSha256: sourceState.sha256,
        });
        if (!res?.ok || typeof res.base64 !== 'string') {
          cn.toast?.(res?.reason || '下载失败：磁盘快照校验未通过，请刷新后重试', 'bad');
          return;
        }
        const bytes = decodeBase64ToBytes(res.base64);
        const safeExt = safeDownloadExtension(res.type || selected.type, res.ext || selected.ext);
        const filename = `${selected.artifactId}.r${selected.rev}.${safeExt}`;
        const ok = downloadBytesFile(filename, bytes);
        if (!ok) {
          cn.toast?.('浏览器触发下载失败', 'bad');
          return;
        }
        if (selected.type === 'html' || selected.type === 'svg') {
          cn.toast?.(
            `已按完整快照下载 ${filename}（离开离线隔离沙箱后打开可能执行脚本，插件绝不自动打开）`,
            'info',
          );
        } else {
          cn.toast?.(`已按完整快照下载 ${filename}`, 'ok');
        }
      } catch (err) {
        cn.toast?.(`下载出错：${err?.message || String(err)}`, 'bad');
      } finally {
        setDownloading(false);
      }
    };

    const styleMode = pluginState?.settings?.styleMode || 'provider';
    const visual = resolveProviderVisual(selected?.creatorProvider || 'neutral', { styleMode });
    const selectedDangling = Boolean(selected && (selected.dangling === true || selected.status === 'missing'));

    const rootClass = fullscreen ? 'cn-art-panel cn-art-panel--fullscreen' : 'cn-art-panel';
    const themeProps = {
      'data-provider': visual.effectiveKey,
      'data-style-mode': visual.isUnified ? 'unified' : 'provider',
    };
    const rootProps = {
      ...themeProps,
      className: `${rootClass} ${visual.motifClass}`,
      ref: panelRef,
      'data-cn-art-width-tier': widthTier,
    };

    const closeButton = h('button', {
      type: 'button',
      className: 'cn-art-topbar-close-btn',
      'aria-label': fullscreen ? '退出全屏' : '关闭',
      title: fullscreen ? '退出全屏' : '关闭',
      onClick: () => {
        if (fullscreen) setFullscreen(false);
        else closeArtifactPanel(cn, props, panelRef.current?.ownerDocument);
      },
    }, '×');
    const emptyTopbar = !selected && h('div', { className: 'cn-art-topbar' },
      h('span', null, 'Artifact'), closeButton,
    );

    if (selectionError && !selected) {
      return h('div', rootProps, emptyTopbar,
        h('div', { className: 'cn-art-fallback-card', role: 'alert' },
          h('div', { className: 'cn-art-fallback-title' }, '指定产物不在当前作用域'),
          h('p', null, selectionError.reason),
          h('div', { className: 'cn-art-toolbar-group' },
            h(ui.Button, {
              onClick: () => {
                setSelectionError(null);
                setSelectedKey(artifacts[0]?.key || null);
              },
            }, artifacts.length > 0 ? '查看当前作用域产物' : '清除提示'),
            conversationId && listScope !== 'project' && h(ui.Button, {
              onClick: () => {
                setSelectionError(null);
                setListScope('project');
              },
            }, '查看全项目产物'),
            h(ui.Button, { onClick: () => void refreshList() }, '刷新索引'),
          ),
        ),
      );
    }

    if (!selected) {
      return h('div', rootProps, emptyTopbar,
        h('div', { className: 'cn-art-empty' },
          h('div', { className: 'cn-art-empty-title' }, '暂无可预览的 Artifact'),
          h('p', { className: 'cn-art-empty-desc' }, '当 AI 在本项目中生成 Artifact 并输出标准围栏指针后，产物会集中显示在此处，默认离线隔离预览。'),
          h('div', { className: 'cn-art-toolbar-group' },
            conversationId && listScope === 'conversation' && h(ui.Button, {
              onClick: () => setListScope('project'),
            }, '查看全项目产物'),
            h(ui.Button, { onClick: () => void refreshList() }, '刷新索引'),
            h(ui.Button, { onClick: () => cn.openPage(PAGE_ID) }, '集成与诊断页'),
          ),
        ),
      );
    }

    const isUnknownType = !RENDERABLE_TYPES.has(selected.type);
    const interactiveActive = Boolean(previewSession?.interactiveActive);
    const onlineActive = Boolean(previewSession?.onlineApproved);
    const hostBuildTag = pluginState?.buildTag || null;
    const buildMismatch = Boolean(hostBuildTag && hostBuildTag !== PLUGIN_BUILD_TAG);
    const isDeclarativeSession = Boolean(
      previewSession &&
      (previewSession.renderMode === 'declarative' || previewSession.renderMode === 'declarative_invalid'),
    );
    const isLiveSession = Boolean(
      previewSession &&
      previewSession.renderMode === 'live_isolated' &&
      previewSession.liveIsolatedAvailable === true &&
      !liveFallbackStatic,
    );
    const showDowngradeBar = Boolean(
      !isLiveSession &&
      (previewSession?.jsDependent || previewSession?.downgraded || previewSession?.downgradedReason) &&
      tab === 'preview',
    );
    // OPEN_PREVIEW warnings describe the sanitized static snapshot. Live has its own status.
    const dedupWarnings = !isLiveSession && Array.isArray(previewSession?.warnings)
      ? Array.from(
          new Set(
            previewSession.warnings.filter(
              (w) => typeof w === 'string' && w.trim() && (!showDowngradeBar || w !== previewSession?.downgradedReason),
            ),
          ),
        )
      : [];
    const showingIframe = Boolean(
      tab === 'preview' &&
      !sourceState.error &&
      !isUnknownType &&
      !isDeclarativeSession &&
      !isLiveSession &&
      frameStatus !== 'stopped' &&
      frameStatus !== 'error' &&
      !previewError &&
      previewSession &&
      previewSession.shellUrl,
    );

    const live = isLiveSession && tab === 'preview' && liveStatus?.session === previewSession
      ? liveStatus : null;
    const panelStatus = formatPanelStatusPresentation({
      onlineActive,
      onlineDomains: previewSession?.onlineDomains,
      showDowngradeBar,
      downgradedReason: previewSession?.jsDependent
        ? '此页面需要脚本才能交互，当前仅提供离线静态预览' : previewSession?.downgradedReason,
      previewError: previewError?.reason,
      sourceError: sourceState.error,
      dangling: selectedDangling,
      frameStatus,
      buildMismatch,
    });
    const status = live?.presentation.showBar ? live.presentation : panelStatus;
    const statusTitle = status.barText || OFFLINE_HINT_TITLE;
    const currentPreview = sourceState.key === selected.key ? previewSession : null;
    const title = currentPreview?.title || selected.title || humanizeArtifactId(selected.artifactId, selected.type);
    const summary = currentPreview?.summary || selected.summary;
    const checksum = !actionsReady ? (loading ? '校验中' : '未完成校验')
      : selected.hashDrift || (selected.sha256 && sourceState.sha256 !== selected.sha256)
        ? '内容已变更' : '已校验';
    const canStop = previewSession && frameStatus !== 'stopped';
    const deletePath = sourceState.relPath || selected.relPath;
    const deleteReady = actionsReady && Boolean(deletePath) && selected.projectId === projectId &&
      !selectedDangling && !selected.hashDrift && !selected.typeDrift && sourceState.sha256 === selected.sha256;
    const confirmingDelete = deleteReady && deleteTarget?.key === selected.key &&
      deleteTarget.path === deletePath && deleteTarget.expectedSha256 === sourceState.sha256;
    const requestDelete = () => {
      if (!deleteReady || deletingRef.current) return;
      setConfirmOnline(false);
      setOpenMenu(null);
      setDeleteTarget({
        key: selected.key,
        path: deletePath,
        projectId: selected.projectId,
        workspaceId: selected.checkoutId || workspaceId || null,
        artifactId: selected.artifactId,
        rev: selected.rev,
        expectedSha256: sourceState.sha256,
      });
    };
    const confirmDelete = async () => {
      if (!confirmingDelete || deletingRef.current) return;
      deletingRef.current = true;
      setDeleting(true);
      const { key, projectId, workspaceId, artifactId, rev, expectedSha256 } = deleteTarget;
      const target = { projectId, workspaceId, artifactId, rev, expectedSha256 };
      try {
        const result = await cn.host(HOST_METHODS.DELETE_ARTIFACT, { ...target, confirmed: true });
        if (!result?.ok) {
          cn.toast?.(result?.reason || '删除失败，请刷新索引后重试', 'bad');
          return;
        }
        sharedStore.forgetArtifactSelection?.(target);
        if (matchRequestedSelection(selected, pendingSelectionRef.current)) pendingSelectionRef.current = null;
        setCalculatorRequest((req) => matchRequestedSelection(selected, req) ? null : req);
        setSelectedKey((prev) => prev === key ? null : prev);
        setArtifacts((current) => current.filter((item) => item.key !== key));
        cn.toast?.(`已删除 ${target.artifactId} r${target.rev}`, 'ok');
      } catch {
        cn.toast?.('删除请求失败，请刷新索引核对文件状态', 'bad');
      } finally {
        deletingRef.current = false;
        setDeleteTarget(null);
        setDeleting(false);
        void refreshListRef.current?.();
      }
    };
    const copyLabel = sourceState.truncated ? '复制(前256K)' : '复制';
    const menuItem = (label, onClick, options = {}) => h('button', {
      type: 'button',
      role: 'menuitem',
      className: 'cn-art-more-item',
      ...options,
      onClick: () => {
        setOpenMenu(null);
        return onClick();
      },
    }, label);

    const locateMessage = () => {
      if (typeof props?.onLocateMessage === 'function') props.onLocateMessage(selected);
      else cn.toast?.('当前工作台暂不支持定位消息，请回到原会话查看', 'info');
    };
    const viewDomains = () => {
      // The existing live widget alone owns domain selection and confirmation.
      const checkbox = liveHostRef.current?.querySelector('.cn-art-live-net-panel input[type="checkbox"]');
      checkbox?.focus();
      checkbox?.scrollIntoView?.({ block: 'nearest' });
    };

    const switcher = h('div', { className: 'cn-art-switcher-wrap', ref: switcherRef },
      h('button', {
        type: 'button',
        className: 'cn-art-switcher-btn',
        'aria-haspopup': 'listbox',
        'aria-expanded': openMenu === 'switcher',
        title: `${title} · ${visual.label} · ${selected.type} · r${selected.rev}`,
        onClick: () => toggleMenu('switcher'),
      },
        renderProviderBadgeReact(cn, visual, { size: 16, compact: true }),
        h('span', { className: 'cn-art-switcher-title cn-art-panel-title' }, title),
        h('span', { 'aria-hidden': true }, '▾'),
      ),
      h('div', { className: 'cn-art-switcher-menu', hidden: openMenu !== 'switcher' },
        h('div', { className: 'cn-art-toolbar-group' },
          conversationId && h('button', {
            type: 'button',
            className: listScope === 'conversation' ? 'cn-art-tab is-active' : 'cn-art-tab',
            'data-cn-art-scope': 'conversation',
            onClick: () => setListScope('conversation'),
          }, '当前会话'),
          h('button', {
            type: 'button',
            className: listScope === 'project' ? 'cn-art-tab is-active' : 'cn-art-tab',
            'data-cn-art-scope': 'project',
            onClick: () => setListScope('project'),
          }, `全项目产物 (${artifacts.length})`),
        ),
        h('div', { className: 'cn-art-toolbar-group' },
          h('select', {
            className: 'cn-art-select',
            value: typeFilter,
            'aria-label': '按类型筛选产物',
            onChange: (e) => setTypeFilter(e.target.value),
          },
            h('option', { value: 'all' }, '全部类型'),
            h('option', { value: 'markdown' }, 'Markdown'),
            h('option', { value: 'mermaid' }, 'Mermaid'),
            h('option', { value: 'declarative' }, '声明式交互'),
            h('option', { value: 'html' }, 'HTML'),
            h('option', { value: 'svg' }, 'SVG'),
          ),
          h('input', {
            type: 'search',
            className: 'cn-art-select cn-art-search-input',
            value: searchQuery,
            placeholder: '搜索标题或 ID…',
            'aria-label': '搜索项目产物',
            onChange: (e) => setSearchQuery(e.target.value),
            onInput: (e) => setSearchQuery(e.target.value),
            style: { minWidth: '120px', flex: '1 1 120px', maxWidth: '220px' },
          }),
          h('span', { className: 'cn-art-pill' }, `${filteredArtifacts.length}/${artifacts.length}`),
        ),
        h('div', { className: 'cn-art-switcher-list', role: 'listbox', 'aria-label': '切换产物' },
          filteredArtifacts.map((item) => {
            const active = item.key === selected.key;
            const name = item.title || humanizeArtifactId(item.artifactId, item.type);
            return h('button', {
              key: item.key,
              type: 'button',
              role: 'option',
              'aria-selected': active,
              className: `cn-art-switcher-item cn-art-chip${active ? ' is-active' : ''}`,
              title: `${name} (${item.artifactId} · r${item.rev})`,
              onClick: () => {
                setOpenMenu(null);
                setSelectionError(null);
                setSelectedKey(item.key);
                switcherRef.current?.querySelector('button[aria-haspopup]')?.focus();
              },
            }, `${name} · r${item.rev}`);
          }),
        ),
        !filteredArtifacts.length && h('span', { className: 'cn-art-muted' }, '没有匹配的产物'),
      ),
    );

    const more = h('div', { className: 'cn-art-more-wrap', ref: moreRef },
      h('button', {
        type: 'button',
        className: 'cn-art-more-btn',
        'aria-label': '更多操作',
        'aria-haspopup': 'menu',
        'aria-expanded': openMenu === 'more',
        onClick: () => toggleMenu('more'),
      }, '···'),
      h('div', {
        className: 'cn-art-more-menu',
        role: 'menu',
        'aria-label': '产物操作',
        hidden: openMenu !== 'more',
      },
        h('div', { className: 'cn-art-more-meta' },
          h('strong', null, title),
          summary && h('span', null, summary),
          h('span', { title: selected.relPath || selected.artifactId },
            `${visual.label} · ${selected.artifactId} · ${selected.type} · r${selected.rev} · ${checksum}`),
          selected.creatorProvider === 'neutral' && selected.attributionDetail &&
            h('span', { className: 'cn-art-pill cn-art-pill--warn', title: selected.attributionDetail }, selected.attributionDetail),
          selected.attributionSource === 'quoted_original_creator' &&
            h('span', { className: 'cn-art-pill' }, '转引原作者'),
          selected.attributionSource === 'quoted_by_session' && !selected.attributionDetail &&
            h('span', { className: 'cn-art-pill' }, '会话引用·原作者未知'),
          selected.hashDrift && !selected.attributionDetail &&
            h('span', { className: 'cn-art-pill cn-art-pill--warn' }, '内容已漂移·作者未认证'),
          selected.baseRev &&
            h('span', { className: 'cn-art-pill' }, `基于 r${selected.baseRev}`),
          h('span', null, `AI 生成预览 · ${status.hintText} · ${statusTitle}`),
          h('span', { className: 'cn-art-muted' }, buildMismatch
            ? `客户端 ${PLUGIN_BUILD_TAG} · 宿主 ${hostBuildTag}` : PLUGIN_BUILD_TAG),
        ),
        versionList.length > 1 && h('span', {
          className: 'cn-art-version-stepper',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
        },
          h('button', {
            type: 'button',
            className: 'cn-art-quiet-btn cn-art-version-prev',
            disabled: !prevVersionItem,
            title: prevVersionItem ? `切换到上一版 r${prevVersionItem.rev}` : '已是最早版本',
            'aria-label': '上一版',
            onClick: () => {
              if (!prevVersionItem) return;
              setSelectionError(null);
              setSelectedKey(prevVersionItem.key);
            },
          }, '‹ 上一版'),
          h('select', {
            className: 'cn-art-select',
            value: selected.key,
            onChange: (e) => {
              setSelectionError(null);
              setSelectedKey(e.target.value);
            },
            'aria-label': '版本切换',
          }, versionList.map((v) => h('option', { key: v.key, value: v.key }, `r${v.rev}`))),
          h('button', {
            type: 'button',
            className: 'cn-art-quiet-btn cn-art-version-next',
            disabled: !nextVersionItem,
            title: nextVersionItem ? `切换到下一版 r${nextVersionItem.rev}` : '已是最新版本',
            'aria-label': '下一版',
            onClick: () => {
              if (!nextVersionItem) return;
              setSelectionError(null);
              setSelectedKey(nextVersionItem.key);
            },
          }, '下一版 ›'),
          h('span', { className: 'cn-art-pill cn-art-version-pos' }, `${currentVersionAscIndex + 1}/${versionListAsc.length}`),
        ),
        menuItem(copyLabel, handleCopy, { disabled: !actionsReady }),
        menuItem(downloading ? '下载中…' : '下载', handleDownload, { disabled: !actionsReady || downloading }),
        menuItem('刷新索引', refreshList),
        menuItem('复制路径', handleCopyLocalPath, {
          disabled: !targetPath,
          title: '复制产物本地路径，可在文件管理器中自行定位',
        }),
        live?.hasGrant && menuItem('立即撤销联网', () => liveControllerRef.current?.revokeGrant?.()),
        live && !live.hasGrant && live.blockedCount > 0 && menuItem('选择本次加载允许访问的域名', viewDomains),
        !isLiveSession && selected.type === 'html' && !onlineActive && interactiveActive &&
          menuItem('申请单次加载联网', () => { setDeleteTarget(null); setConfirmOnline(true); }),
        onlineActive && menuItem('立即撤销联网', () => stopActivePreview()),
        (selected.messageId || selected.turnId) && menuItem('定位消息', locateMessage),
        menuItem(fullscreen ? '退出全屏' : '全屏', () => setFullscreen((f) => !f)),
        (selected.type === 'html' || previewSession?.hasSelfDesign) && tab === 'preview' &&
          menuItem(`画布：${canvasMode === 'auto' ? '跟随宿主' : canvasMode === 'light' ? '浅色' : '深色'}`,
            () => setCanvasMode((m) => (m === 'auto' ? 'light' : m === 'light' ? 'dark' : 'auto')),
            { className: 'cn-art-more-item cn-art-canvas-toggle' }),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'cn-art-diag-copy-btn',
          'data-cn-art-copied': diagCopied ? '1' : null,
          onClick: handleCopyDiagnostics,
          title: '复制脱敏诊断信息（不含产物正文、本地路径与任何凭证）',
        }, diagCopied ? '已复制诊断信息' : '复制诊断信息'),
        menuItem('集成与诊断页', () => cn.openPage(PAGE_ID)),
        canStop && menuItem('停止预览', () => stopActivePreview(), { className: 'cn-art-more-item cn-art-stop-btn' }),
      ),
    );

    return h('div', {
      ...rootProps,
      'data-cn-art-build': PLUGIN_BUILD_TAG,
      style: {
        '--cn-art-accent': visual.accent,
        '--cn-art-tint': visual.tintBg,
        '--cn-art-border': visual.borderColor,
      },
    },
      h('div', { ...themeProps, className: `cn-art-topbar ${visual.motifClass}` },
        h('div', { className: 'cn-art-topbar-left' },
          switcher,
          h('span', { className: `cn-art-status-hint cn-art-status-hint--${status.state}`, title: statusTitle }, status.hintText),
        ),
        h('div', { className: 'cn-art-topbar-center' },
          h('div', { className: 'cn-art-segmented', role: 'tablist', 'aria-label': '显示模式' },
            ['preview', 'source'].map((mode) => h('button', {
              key: mode,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === mode,
              className: tab === mode ? 'cn-art-tab is-active' : 'cn-art-tab',
              onClick: () => setTab(mode),
            }, mode === 'preview' ? '预览' : '源码')),
          ),
        ),
        h('div', { className: 'cn-art-topbar-right' },
          h('button', {
            type: 'button',
            className: 'cn-art-topbar-copy-btn',
            disabled: !actionsReady,
            title: copyLabel,
            onClick: handleCopy,
          }, '复制'),
          more,
          h('button', {
            type: 'button',
            className: 'cn-art-topbar-delete-btn',
            'aria-label': '删除此版本',
            'aria-expanded': Boolean(confirmingDelete),
            title: deleteReady ? '删除此版本' : '仅可删除已校验且未变更的版本',
            disabled: !deleteReady || deleting,
            onClick: requestDelete,
          }, h('svg', {
            width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          }, h('path', { d: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7' }))),
          closeButton,
        ),
      ),

      status.showBar && h('div', {
        className: 'cn-art-status-bar',
        'data-cn-art-status-tone': status.tone,
        role: 'status',
      },
        h('span', null, status.barText),
        selectedDangling && h('span', { className: 'cn-art-dangling-badge' }, `悬空 · ${selected.artifactId} r${selected.rev}`),
        (selectedDangling || sourceState.error || buildMismatch) &&
          h('button', { type: 'button', className: 'cn-art-quiet-btn', onClick: () => void refreshList() }, '刷新索引'),
        canStop && h('button', { type: 'button', className: 'cn-art-stop-btn', onClick: () => void stopActivePreview() }, '停止预览'),
        tab === 'preview' && !sourceState.error && status.state === 'error' &&
          h('button', { type: 'button', className: 'cn-art-quiet-btn', onClick: () => setTab('source') }, '查看源码'),
      ),

      confirmingDelete && h('div', {
        className: 'cn-art-online-confirm cn-art-delete-confirm',
        role: 'group', 'aria-label': '确认删除此版本',
      },
        h('div', { role: 'alert' },
          `永久删除 ${selected.artifactId} r${selected.rev} 和对应文件 ${deleteTarget.path}？此操作无法撤销，其他版本保留。`,
        ),
        h('div', { className: 'cn-art-toolbar-group' },
          h('button', { type: 'button', className: 'cn-art-quiet-btn', disabled: deleting, onClick: () => setDeleteTarget(null) }, '取消'),
          h('button', { type: 'button', className: 'cn-art-stop-btn', disabled: deleting, onClick: confirmDelete }, deleting ? '删除中…' : '确认删除'),
        ),
      ),

      // Explicit host-side confirmation bar for single-use online permission
      confirmOnline && h('div', { className: 'cn-art-online-confirm' },
        h('div', { className: 'cn-art-online-text' },
          `确认仅对当前内容哈希（${(selected.sha256 || '').slice(0, 12)}…）的本次加载放行联网？加载完成、超时、文件变更、关闭或切换即失效，Artifact 内任何点击均不构成批准。`,
        ),
        h('div', { className: 'cn-art-toolbar-group' },
          h('button', { type: 'button', className: 'cn-art-quiet-btn', onClick: () => setConfirmOnline(false) }, '取消'),
          h('button', { type: 'button', className: 'cn-art-stop-btn', onClick: () => void handleApproveOnline() }, '确认单次加载联网'),
        ),
      ),

      // Source >256 KiB truncation explicit notice
      sourceState.truncated && h('div', { className: 'cn-art-warn-bar', role: 'status' },
        h('div', { className: 'cn-art-warn-bar-title' }, '源码预览已截断（仅展示前 256 KiB）'),
        h('div', { className: 'cn-art-warn-bar-item' }, '• 按钮「复制」仅复制截断文本；点击「下载」将按同一快照获取磁盘完整原字节。'),
      ),

      // User-visible preview degradation / syntax / truncation warning strip (deduplicated against downgrade bar)
      dedupWarnings.length > 0 && tab === 'preview' &&
        h('div', { className: 'cn-art-warn-bar', role: 'status' },
          h('div', { className: 'cn-art-warn-bar-title' }, `预览提示（${dedupWarnings.length} 条）`),
          dedupWarnings.map((w, idx) =>
            h('div', { key: `${idx}-${w}`, className: 'cn-art-warn-bar-item' }, `• ${humanizeSafetyReason(w)}`),
          ),
        ),

      tab === 'preview' && !previewError && !sourceState.error && frameStatus !== 'stopped' &&
        (previewSession?.attachments?.length || previewSession?.declarativeSpec?.images?.length) > 0 &&
        h(AttachmentGrid, {
          projectId, workspaceId, onOpen: sharedStore.showGallery,
          paths: previewSession.declarativeSpec?.images || previewSession.attachments.map(i => i.path),
          captions: previewSession.attachments?.map(i => i.caption),
          deferredImages: previewSession.deferredImages,
        }),

      // Only the stage or the inner iframe owns scrolling.
      h('div', { className: showingIframe ? 'cn-art-stage cn-art-stage--frame' : 'cn-art-stage cn-art-stage--scroll' },
        sourceState.error
          ? h('div', { className: 'cn-art-fallback-card' },
              h('div', { className: 'cn-art-fallback-title' }, '产物文件不可用'),
              h('p', null, humanizeSafetyReason(sourceState.error)),
              h('p', { className: 'cn-art-muted' }, `预期位置：${selected.relPath || `${ARTIFACTS_REL_DIR}/`}`),
              h('div', { className: 'cn-art-toolbar-group' },
                h(ui.Button, { onClick: () => setReloadTick((n) => n + 1) }, '重新检查'),
              ),
            )
          : h(React.Fragment, null,
              tab === 'source' && h('pre', { className: 'cn-art-source-pre' },
                h('code', null, sourceState.key === selected.key ? sourceState.text : '正在读取源码…')),
              tab === 'preview' && isUnknownType && h('div', { className: 'cn-art-fallback-card' },
                h('div', { className: 'cn-art-fallback-title' },
                  selected.type === 'react'
                    ? 'React 产物（协议已预留，本期不执行组件渲染）'
                    : `未知产物类型（${selected.type}）`,
                ),
                h('p', { className: 'cn-art-muted' }, '已安全拦截直接渲染，您可以查看源码、复制、下载（按 .txt 导出）或全屏阅读。'),
                h('pre', { className: 'cn-art-source-pre' }, h('code', null, sourceState.text)),
              ),
              tab === 'preview' && !isUnknownType && (frameStatus === 'error' || previewError) && h('div', { className: 'cn-art-fallback-card', role: 'alert' },
                h('div', { className: 'cn-art-fallback-title' }, '暂时无法预览'),
                h('p', null, '原文件未受影响，可以查看源码或重试。'),
                h('div', { className: 'cn-art-toolbar-group' },
                  h(ui.Button, { onClick: () => setTab('source') }, '查看源码'),
                  h(ui.Button, { onClick: () => setReloadTick((n) => n + 1) }, '重试打开预览'),
                ),
              ),
              tab === 'preview' && !isUnknownType && frameStatus === 'stopped' && h('div', { className: 'cn-art-fallback-card' },
                h('div', { className: 'cn-art-fallback-title' }, '预览已停止'),
                h('p', { className: 'cn-art-muted' }, '如有本次联网授权，已随预览关闭失效。'),
                h(ui.Button, { onClick: () => setReloadTick((n) => n + 1) }, '重新打开预览'),
              ),
              tab === 'preview' && !isUnknownType && frameStatus !== 'stopped' && frameStatus !== 'error' && !previewError && !previewSession &&
                h('div', { className: 'cn-art-empty' }, '正在准备预览…'),
              tab === 'preview' && !isUnknownType && frameStatus !== 'stopped' && frameStatus !== 'error' && !previewError && isDeclarativeSession &&
                h('div', {
                  ref: declHostRef,
                  key: previewSession.previewInstanceId,
                  className: 'cn-art-panel-decl-host',
                  'data-cn-art-decl-panel': '1',
                }),
              tab === 'preview' && !isUnknownType && frameStatus !== 'stopped' && frameStatus !== 'error' && !previewError && isLiveSession &&
                h('div', {
                  ref: liveHostRef,
                  key: `live-${previewSession.previewInstanceId}`,
                  className: 'cn-art-panel-live-host',
                  'data-cn-art-live-panel': '1',
                }),
              !isUnknownType && !isDeclarativeSession && !isLiveSession && frameStatus !== 'stopped' && frameStatus !== 'error' && !previewError && previewSession && h('iframe', {
                ref: iframeRef,
                key: previewSession.previewInstanceId,
                className: tab === 'preview' ? 'cn-art-iframe' : 'cn-art-iframe cn-art-iframe--hidden',
                src: previewSession.shellUrl,
                referrerPolicy: 'no-referrer',
                title: `AI 生成预览：${selected.artifactId}`,
                onLoad: handleIframeLoad,
              }),
            ),
      ),
    );
  };
}
