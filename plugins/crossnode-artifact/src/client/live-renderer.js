/**
 * CrossNode Artifact Plugin (Epoch 21) — Pure-DOM Live Isolated Interactive Renderer.
 *
 * Security invariants:
 * - ZERO `innerHTML` / `outerHTML` / `insertAdjacentHTML`: 100% pure DOM (`createElement` + `textContent`).
 * - Artifact executes in an independent bridge-free headless Chrome/Edge child process managed by `host.mjs`.
 *   The host workbench ONLY renders JPEG frames inside `<img>` and forwards sanitized pointer/wheel/key events over IPC.
 * - Single-use proxy network authorization UI is rendered exclusively in the Trusted Host DOM outside the artifact viewport,
 *   listing exact requested domains + artifact SHA-256 hash prefix, never auto-approving.
 */

import { HOST_EVENTS, HOST_METHODS } from '../shared/contracts.mjs';
import {
  LIVE_ALLOW_BTN_LABEL,
  LIVE_NET_HINT_TEXT,
  LIVE_OVERLAY_START_DESC,
  LIVE_OVERLAY_START_TITLE,
  LIVE_PAUSED_PILL_TEXT,
  LIVE_RESTART_LABEL,
  LIVE_RESTART_TITLE,
  LIVE_REVOKE_BTN_LABEL,
  OFFLINE_HINT_TEXT,
  OFFLINE_HINT_TITLE,
  formatLiveNetPanelTitle,
  formatLiveStatusPresentation,
  humanizeSafetyReason,
} from '../shared/ui-copy.mjs';

const MOUSE_BUTTON_MAP = ['left', 'middle', 'right'];

function buildModifiersMask(ev) {
  return (ev.altKey ? 1 : 0) | (ev.ctrlKey ? 2 : 0) | (ev.metaKey ? 4 : 0) | (ev.shiftKey ? 8 : 0);
}

function el(doc, tag, className, textContent) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined && textContent !== null) node.textContent = String(textContent);
  return node;
}

export function computeContainedViewportCoords({ clientX, clientY, rectLeft, rectTop, boxWidth, boxHeight, viewportWidth, viewportHeight, pixelWidth = viewportWidth, pixelHeight = viewportHeight }) {
  const bw = boxWidth > 0 ? boxWidth : viewportWidth;
  const bh = boxHeight > 0 ? boxHeight : viewportHeight;
  // CSS contain scales encoded pixels. CDP input is always in logical viewport coordinates.
  const scale = Math.min(bw / pixelWidth, bh / pixelHeight) || 1;
  const renderedW = pixelWidth * scale;
  const renderedH = pixelHeight * scale;
  const x = Math.max(0, Math.min(viewportWidth, ((clientX - rectLeft) / (renderedW || 1)) * viewportWidth));
  const y = Math.max(0, Math.min(viewportHeight, ((clientY - rectTop) / (renderedH || 1)) * viewportHeight));
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Mount a live isolated interactive artifact inside `container` (chat bubble inline card or side panel).
 */
export function mountLiveIsolatedArtifact(container, {
  cn,
  doc: docOverride = null,
  projectId = null,
  workspaceId = null,
  conversationId = null,
  artifactId,
  rev = 1,
  expectedSha256 = null,
  title = 'HTML 交互产物',
  initialWidth = 820,
  initialHeight = 520,
  compact = false,
  onFallbackStatic = null,
  onViewSource = null,
  onStatusChange = null,
  onPresentationChange = null,
} = {}) {
  const doc = docOverride || container?.ownerDocument || globalThis.document;
  container.textContent = '';

  const root = el(doc, 'div', compact ? 'cn-art-live-root cn-art-live-compact' : 'cn-art-live-root');

  // 1. 条件状态条（Epoch 31）：仅联网 / 异常 / 暂停时出现；正常离线不占任何状态行
  const statusBar = el(doc, 'div', 'cn-art-live-status-bar');
  statusBar.hidden = true;
  const statusBarText = el(doc, 'span', 'cn-art-live-status-text');
  statusBar.append(statusBarText);

  // 1b. 画布角落：离线灰字常显小字 + 暂停胶囊 + 极轻「重启」（零额外行高）
  const corner = el(doc, 'div', 'cn-art-live-corner');
  const offlineHint = el(doc, 'span', 'cn-art-live-offline-hint', OFFLINE_HINT_TEXT);
  offlineHint.title = OFFLINE_HINT_TITLE;
  const pausedPill = el(doc, 'span', 'cn-art-live-pill cn-art-live-paused-pill', LIVE_PAUSED_PILL_TEXT);
  pausedPill.hidden = true;
  const restartBtn = el(doc, 'button', 'cn-art-live-btn cn-art-live-restart-btn', LIVE_RESTART_LABEL);
  restartBtn.type = 'button';
  restartBtn.title = LIVE_RESTART_TITLE;
  corner.append(offlineHint, pausedPill, restartBtn);
  // 角落控件不得把指针 / 键盘事件转发给画布（否则会误当成对产物的输入）
  for (const type of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup']) {
    corner.addEventListener(type, (e) => { e.stopPropagation?.(); });
  }
  function displayPause(show) {
    pausedPill.hidden = !show;
    renderStatus();
  }

  // 2. Trusted Host Network Authorization Panel (hidden until artifact requests external domain or grant active/revoked)
  const netPanel = el(doc, 'div', 'cn-art-live-net-panel');
  netPanel.hidden = true;

  // 3. Interactive Live Viewport
  const stage = el(doc, 'div', 'cn-art-live-stage');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'application');
  stage.setAttribute('aria-label', `${title}（独立隔离交互视图）`);

  const img = el(doc, 'img', 'cn-art-live-frame');
  img.draggable = false;
  img.alt = `${title} 实时隔离画面`;

  const overlay = el(doc, 'div', 'cn-art-live-overlay');
  const overlayTitle = el(doc, 'div', 'cn-art-live-overlay-title', LIVE_OVERLAY_START_TITLE);
  const overlayDesc = el(doc, 'div', 'cn-art-live-overlay-desc', LIVE_OVERLAY_START_DESC);
  const overlayActions = el(doc, 'div', 'cn-art-live-overlay-actions');
  overlay.append(overlayTitle, overlayDesc, overlayActions);

  stage.append(img, overlay, corner);
  root.append(statusBar, netPanel, stage);
  container.append(root);

  let destroyed = false;
  let instanceId = null;
  let artifactSha256 = '';
  let viewportWidth = initialWidth;
  let viewportHeight = initialHeight;
  let lastFrameSeq = 0;
  let currentStatus = 'starting';
  let currentGrant = null;
  let currentBlockedDomains = [];
  let lastPresentationKey = '';
  const selectedDomains = new Set();
  let unsubFrame = null;
  let unsubState = null;
  let unsubNetwork = null;
  let pollTimer = null;
  let paused = false;
  let offscreen = false;
  let opening = false;
  let intersectionObserver = null;
  let resizeObserver = null;
  const view = doc.defaultView || globalThis.window || globalThis;
  let resizeTimer = null;
  let lastMoveSentAt = 0;
  let pendingMove = null;
  let moveTimer = null;

  let pixelWidth, pixelHeight;
  let decoding = null;
  let pendingFrame = null;
  let refineTimer = null;
  let needsRefinement = true;
  let lastPushAt = 0;
  let lastInputAt = 0;
  let polling = false;
  let requestedViewport = null;
  let resizing = false;
  let dprQuery = null;
  let wheelTimer = null;
  let pendingWheel = null;

  function applyFrame(frame) {
    if (!frame?.dataBase64 || destroyed || paused) return;
    if (typeof frame.seq === 'number' && frame.seq <= lastFrameSeq) return;
    const first = lastFrameSeq === 0;
    lastFrameSeq = frame.seq || (lastFrameSeq + 1);
    if (first) {
      if (requestedViewport && frame.width && frame.height && !resizing) {
        requestedViewport = { ...requestedViewport, width: frame.width, height: frame.height };
      }
      syncViewport();
    }
    // One active decode plus the newest waiting frame. Never starve presentation
    // by continually replacing an in-flight image on a slower device.
    if (decoding) pendingFrame = frame;
    else commitFrame(frame);
  }

  function commitFrame(frame) {
    if (frame.width) viewportWidth = frame.width;
    if (frame.height) viewportHeight = frame.height;
    pixelWidth = frame.pixelWidth || viewportWidth;
    pixelHeight = frame.pixelHeight || viewportHeight;
    img.src = `data:${frame.mimeType || 'image/jpeg'};base64,${frame.dataBase64}`;
    if (currentStatus === 'ready') overlay.hidden = true;
    if (typeof img.decode !== 'function') return;
    decoding = frame;
    img.decode().catch(() => {}).then(() => {
      if (decoding !== frame) return;
      decoding = null;
      const next = pendingFrame;
      pendingFrame = null;
      if (destroyed || paused || currentStatus !== 'ready') return;
      if (next) commitFrame(next);
      else if (!frame.pixelWidth && img.naturalWidth && img.naturalHeight) {
        pixelWidth = img.naturalWidth;
        pixelHeight = img.naturalHeight;
        scheduleRefinement();
      }
    });
  }

  // Older hosts send CSS-sized screencasts interleaved with native-resolution
  // snapshots. Request at most one still after an interaction settles, and
  // leave hosts that supply physical frame dimensions in charge of quality.
  function scheduleRefinement() {
    clearTimeout(refineTimer);
    if (!needsRefinement || pixelWidth + 1 >= viewportWidth * (requestedViewport?.dpr || 1)) return;
    const id = instanceId;
    const seq = lastFrameSeq;
    refineTimer = setTimeout(() => {
      if (destroyed || paused || resizing || polling || currentStatus !== 'ready' ||
          id !== instanceId || seq !== lastFrameSeq || Date.now() - lastInputAt < 160) return;
      needsRefinement = false;
      stopPolling();
      void pollLatest(true);
    }, 220);
  }

  async function viewSource() {
    if (typeof onViewSource === 'function') return onViewSource();
    const result = await callHost(HOST_METHODS.READ_SOURCE, {
      projectId, workspaceId, artifactId, rev, expectedSha256,
    }).catch(() => null);
    if (destroyed || !['error', 'exited'].includes(currentStatus)) return;
    const pre = el(doc, 'pre', 'cn-art-live-source', result?.ok
      ? result.text + (result.truncated ? '\n…（源码已截断）' : '')
      : '读取源码失败，请检查快照是否仍在。');
    if (pre.style) pre.style.cssText = 'max-height:120px;overflow:auto;white-space:pre-wrap;text-align:left;user-select:text';
    overlayDesc.textContent = '';
    overlayDesc.append(pre);
  }

  function renderOverlay(status, reason) {
    renderStatus(reason || '');
    const fallback = status === 'exited' || status === 'error';
    overlay.className = fallback ? 'cn-art-live-overlay cn-art-live-fallback' : 'cn-art-live-overlay';
    if (img.style) img.style.visibility = fallback ? 'hidden' : '';
    restartBtn.disabled = status === 'starting';
    overlayActions.textContent = '';
    if (status === 'ready') {
      overlay.hidden = true;
      return;
    }
    overlay.hidden = false;
    if (status === 'starting') {
      overlayTitle.textContent = LIVE_OVERLAY_START_TITLE;
      overlayDesc.textContent = LIVE_OVERLAY_START_DESC;
      return;
    }
    if (status === 'hung') {
      overlayTitle.textContent = '预览已安全停止';
      overlayDesc.textContent = reason || '页面脚本长时间无响应，预览进程已安全回收，工作台不受影响。';
      const btn = el(doc, 'button', 'cn-art-live-btn cn-art-live-btn-primary', '重启隔离实例');
      btn.type = 'button';
      btn.addEventListener('click', () => handleRestart());
      overlayActions.append(btn);
      return;
    }
    if (fallback) {
      overlayTitle.textContent = status === 'exited' ? '预览进程已退出' : '暂时无法交互预览';
      overlayDesc.textContent = reason || '预览浏览器未能启动，可重试或查看源码。';
      const action = (label, callback, primary = false) => {
        const btn = el(doc, 'button', 'cn-art-live-btn' + (primary ? ' cn-art-live-btn-primary' : ''), label);
        btn.type = 'button';
        btn.addEventListener('click', callback);
        overlayActions.append(btn);
      };
      if (typeof onFallbackStatic === 'function') {
        action('切换静态安全快照', () => onFallbackStatic(reason || 'live_unavailable'), true);
      }
      action('查看源码', viewSource);
      action('重试', handleRestart);
      return;
    }
    overlayTitle.textContent = '预览已关闭';
    overlayDesc.textContent = reason || '';
  }

  /** Epoch 31 三态呈现：正常离线不占状态行，只有联网 / 异常 / 暂停才显示状态条。 */
  function renderStatus(reason = '') {
    if (destroyed) return;
    const blocked = (currentBlockedDomains || []).filter((d) => d && d.grantable);
    const hasGrant = Boolean(currentGrant?.authorized && currentGrant.domains?.length);
    const presentation = formatLiveStatusPresentation({
      status: currentStatus,
      hasGrant,
      grantDomains: currentGrant?.domains || [],
      blockedCount: blocked.length,
      revokedByHash: currentGrant?.lastRevokeReason === 'file_hash_changed',
      loadCompleted: currentGrant?.lastRevokeReason === 'single_load_completed',
      loadConsumed: currentGrant?.lastRevokeReason === 'single_load_consumed',
      paused,
      reason,
    });
    root.setAttribute('data-cn-art-live-state', presentation.state);
    statusBar.setAttribute('data-cn-art-status-tone', presentation.tone);
    statusBarText.textContent = presentation.barText;
    statusBar.hidden = !presentation.showBar;
    offlineHint.hidden = presentation.showBar;
    // 侧栏顶栏 / 气泡眉栏共用同一份三态呈现；宿主自带去重，这里只在真正变化时回调
    if (typeof onPresentationChange === 'function') {
      const key = JSON.stringify([
        presentation.state, presentation.tone, presentation.hintText,
        presentation.barText, presentation.showBar, hasGrant, blocked.length,
      ]);
      if (key !== lastPresentationKey) {
        lastPresentationKey = key;
        onPresentationChange(presentation, { hasGrant, blockedCount: blocked.length });
      }
    }
  }

  function renderNetworkPanel() {
    if (destroyed) return;
    const grantableBlocked = (currentBlockedDomains || []).filter((d) => d && d.grantable);
    const hasGrant = Boolean(currentGrant?.authorized && currentGrant.domains?.length);
    const revokedByHash = currentGrant?.lastRevokeReason === 'file_hash_changed';
    const loadCompleted = currentGrant?.lastRevokeReason === 'single_load_completed';
    const loadConsumed = currentGrant?.lastRevokeReason === 'single_load_consumed';

    renderStatus();

    netPanel.textContent = '';
    if (!hasGrant && grantableBlocked.length === 0 && !revokedByHash) {
      netPanel.hidden = true;
      return;
    }
    netPanel.hidden = false;

    const head = el(doc, 'div', 'cn-art-live-net-head');
    const titleSpan = el(doc, 'span', 'cn-art-live-net-title');
    titleSpan.textContent = formatLiveNetPanelTitle({
      hasGrant,
      revokedByHash,
      loadCompleted,
      loadConsumed,
      sha256Prefix: (artifactSha256 || '').slice(0, 10),
    });
    head.append(titleSpan);

    if (hasGrant) {
      const revokeBtn = el(doc, 'button', 'cn-art-live-btn cn-art-live-btn-danger', LIVE_REVOKE_BTN_LABEL);
      revokeBtn.type = 'button';
      revokeBtn.addEventListener('click', () => handleRevokeGrant());
      head.append(revokeBtn);
    }
    netPanel.append(head);

    if (hasGrant) {
      const grantedRow = el(doc, 'div', 'cn-art-live-net-domains');
      for (const dom of currentGrant.domains) {
        grantedRow.append(el(doc, 'span', 'cn-art-live-domain-chip cn-art-live-domain-granted', dom));
      }
      netPanel.append(grantedRow);
    }

    // Show blocked domains that are not yet granted
    const grantedSet = new Set(currentGrant?.domains || []);
    const pendingDomains = grantableBlocked.filter((item) => !grantedSet.has(item.domain));
    if (pendingDomains.length > 0) {
      const list = el(doc, 'div', 'cn-art-live-net-domains');
      for (const item of pendingDomains) {
        const label = el(doc, 'label', 'cn-art-live-domain-check');
        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selectedDomains.has(item.domain);
        cb.addEventListener('change', () => {
          if (cb.checked) selectedDomains.add(item.domain);
          else selectedDomains.delete(item.domain);
          allowBtn.disabled = selectedDomains.size === 0;
        });
        const txt = el(doc, 'span', 'cn-art-live-domain-name', `${item.domain} (${item.count})`);
        label.append(cb, txt);
        list.append(label);
      }
      const actions = el(doc, 'div', 'cn-art-live-net-actions');
      const allowBtn = el(doc, 'button', 'cn-art-live-btn cn-art-live-btn-primary', LIVE_ALLOW_BTN_LABEL);
      allowBtn.type = 'button';
      allowBtn.disabled = selectedDomains.size === 0;
      allowBtn.addEventListener('click', () => handleGrantSelected());
      const hint = el(doc, 'span', 'cn-art-live-net-hint', LIVE_NET_HINT_TEXT);
      actions.append(allowBtn, hint);
      netPanel.append(list, actions);
    }
  }

  function applyState(payload) {
    if (!payload || destroyed) return;
    if (payload.sha256) artifactSha256 = payload.sha256;
    if (payload.status) {
      currentStatus = payload.status;
      if (currentStatus !== 'ready') {
        stopPolling();
        displayPause(false);
      }
      renderOverlay(currentStatus, payload.reason);
      onStatusChange?.(currentStatus, payload);
    }
    if (payload.grant !== undefined) currentGrant = payload.grant;
    if (Array.isArray(payload.blockedDomains)) currentBlockedDomains = payload.blockedDomains;
    renderNetworkPanel();
    // 授权 / 拦截域名在 renderOverlay 之后才更新，且纯授权响应不带 status：必须在字段落定后重算三态呈现
    renderStatus(payload.reason || '');
    if (currentStatus === 'ready') {
      syncVisibility();
      syncViewport();
    }
  }

  function mapCoords(clientX, clientY) {
    const rect = img.getBoundingClientRect();
    return computeContainedViewportCoords({
      clientX,
      clientY,
      rectLeft: rect.left,
      rectTop: rect.top,
      boxWidth: rect.width > 0 ? rect.width : stage.clientWidth || viewportWidth,
      boxHeight: rect.height > 0 ? rect.height : stage.clientHeight || viewportHeight,
      viewportWidth,
      viewportHeight,
      pixelWidth,
      pixelHeight,
    });
  }

  async function callHost(method, params) {
    if (typeof cn?.host === 'function') return cn.host(method, params);
    if (typeof cn?.host?.call === 'function') return cn.host.call(method, params);
    return Promise.reject(new Error('cn.host unavailable'));
  }

  function sendInput(event) {
    if (paused || !instanceId || destroyed || currentStatus !== 'ready') return;
    const now = Date.now();
    if (now - lastInputAt > 350) startFallbackPolling(100);
    lastInputAt = now;
    if (event.type !== 'mouseMoved' || event.buttons) needsRefinement = true;
    callHost(HOST_METHODS.LIVE_INPUT, { instanceId, projectId, workspaceId, event }).catch(() => {});
  }

  function flushPendingMove() {
    moveTimer = null;
    if (!pendingMove) return;
    const ev = pendingMove;
    pendingMove = null;
    lastMoveSentAt = Date.now();
    sendInput(ev);
  }

  stage.addEventListener('pointerdown', (e) => {
    if (currentStatus !== 'ready') return;
    stage.focus({ preventScroll: true });
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const button = MOUSE_BUTTON_MAP[e.button] || 'left';
    sendInput({
      kind: 'mouse',
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: e.buttons || 1,
      clickCount: Math.max(1, Math.min(3, e.detail || 1)),
      modifiers: buildModifiersMask(e),
    });
  });

  stage.addEventListener('pointermove', (e) => {
    if (currentStatus !== 'ready') return;
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const ev = {
      kind: 'mouse',
      type: 'mouseMoved',
      x,
      y,
      button: e.buttons & 1 ? 'left' : 'none',
      buttons: e.buttons || 0,
      modifiers: buildModifiersMask(e),
    };
    const now = Date.now();
    if (now - lastMoveSentAt >= 28) {
      lastMoveSentAt = now;
      pendingMove = null;
      sendInput(ev);
    } else {
      pendingMove = ev;
      if (!moveTimer) {
        moveTimer = setTimeout(flushPendingMove, 28);
      }
    }
  });

  stage.addEventListener('pointerup', (e) => {
    if (currentStatus !== 'ready') return;
    if (pendingMove) flushPendingMove();
    try { stage.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const button = MOUSE_BUTTON_MAP[e.button] || 'left';
    sendInput({
      kind: 'mouse',
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: e.buttons || 0,
      clickCount: Math.max(1, Math.min(3, e.detail || 1)),
      modifiers: buildModifiersMask(e),
    });
  });

  function flushWheel() {
    clearTimeout(wheelTimer);
    wheelTimer = null;
    if (!pendingWheel) return;
    // The isolated browser clamps each axis to 2000px. Carry any excess
    // into the next time slice instead of losing a large page scroll.
    const { deltaX, deltaY, ...mouse } = pendingWheel;
    const dx = Math.max(-2000, Math.min(2000, deltaX));
    const dy = Math.max(-2000, Math.min(2000, deltaY));
    if (dx || dy) sendInput({ ...mouse, deltaX: dx, deltaY: dy });
    pendingWheel.deltaX -= dx;
    pendingWheel.deltaY -= dy;
    if (pendingWheel.deltaX || pendingWheel.deltaY) wheelTimer = setTimeout(flushWheel, 16);
    else pendingWheel = null;
  }

  stage.addEventListener('wheel', (e) => {
    if (paused || destroyed || currentStatus !== 'ready') return;
    e.preventDefault();
    const { x, y } = mapCoords(e.clientX, e.clientY);
    const line = e.deltaMode === 1 ? parseFloat(view.getComputedStyle?.(stage)?.lineHeight) || 16 : 1;
    const dx = (e.deltaX || 0) * (e.deltaMode === 2 ? viewportWidth : line);
    const dy = (e.deltaY || 0) * (e.deltaMode === 2 ? viewportHeight : line);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    pendingWheel = {
      kind: 'mouse', type: 'mouseWheel', x, y, modifiers: buildModifiersMask(e),
      deltaX: (pendingWheel?.deltaX || 0) + dx,
      deltaY: (pendingWheel?.deltaY || 0) + dy,
    };
    if (wheelTimer === null) wheelTimer = setTimeout(flushWheel, 16);
  }, { passive: false });

  stage.addEventListener('keydown', (e) => {
    if (currentStatus !== 'ready') return;
    // Allow browser/workbench copy/paste/reload shortcuts if Alt/Meta/Ctrl except standard editing inside inputs
    if (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
    }
    sendInput({
      kind: 'key',
      type: 'keyDown',
      key: e.key,
      code: e.code,
      text: e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : '',
      windowsVirtualKeyCode: e.keyCode || 0,
      modifiers: buildModifiersMask(e),
    });
  });

  stage.addEventListener('keyup', (e) => {
    if (currentStatus !== 'ready') return;
    sendInput({
      kind: 'key',
      type: 'keyUp',
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: e.keyCode || 0,
      modifiers: buildModifiersMask(e),
    });
  });

  async function handleGrantSelected() {
    if (!instanceId || selectedDomains.size === 0) return;
    const domains = [...selectedDomains];
    const res = await callHost(HOST_METHODS.GRANT_NETWORK_DOMAINS, {
      instanceId,
      projectId,
      workspaceId,
      sha256: artifactSha256,
      domains,
      reloadAfterGrant: true,
    }).catch((err) => ({ ok: false, reason: err?.message || String(err) }));
    if (res?.ok) {
      selectedDomains.clear();
      applyState(res);
    } else if (res?.reason) {
      const presentation = formatLiveStatusPresentation({ status: 'error', reason: res.reason });
      statusBar.hidden = false;
      statusBar.setAttribute('data-cn-art-status-tone', 'warn');
      statusBarText.textContent = presentation.barText;
      // 侧栏内嵌状态条已按 seq 415 去重隐藏：授权失败必须同时通过呈现回调同步给宿主，否则提示会消失
      if (typeof onPresentationChange === 'function') {
        const blockedCount = (currentBlockedDomains || []).filter((d) => d && d.grantable).length;
        onPresentationChange({ ...presentation, tone: 'warn' }, { hasGrant: false, blockedCount });
      }
    }
  }

  async function handleRevokeGrant() {
    if (!instanceId) return;
    const res = await callHost(HOST_METHODS.REVOKE_NETWORK_GRANT, {
      instanceId,
      projectId,
      workspaceId,
      reason: 'user_revoked',
    }).catch(() => null);
    if (res) applyState(res);
  }

  async function handleRestart() {
    if (destroyed || opening) return;
    opening = true;
    stopPolling();
    clearPendingInput();
    pendingFrame = decoding = null;
    resizing = polling = false;
    lastPushAt = lastInputAt = 0;
    needsRefinement = true;
    const oldId = instanceId;
    if (oldId) requestedViewport = null;
    instanceId = null;
    currentStatus = 'starting';
    paused = false;
    displayPause(false);
    lastFrameSeq = 0;
    selectedDomains.clear();
    renderOverlay('starting', null);
    const res = await (oldId
      ? callHost(HOST_METHODS.LIVE_RESTART, { instanceId: oldId, projectId, workspaceId })
      : openSessionNow()).catch(() => ({ ok: false, reason: '无法连接隔离预览服务，请重试。' }));
    opening = false;
    if (destroyed) {
      if (res?.instanceId) {
        callHost(HOST_METHODS.CLOSE_LIVE_PREVIEW, { instanceId: res.instanceId, projectId, workspaceId }).catch(() => {});
      }
      return;
    }
    if (!res?.ok || !res.instanceId) {
      if (oldId) callHost(HOST_METHODS.CLOSE_LIVE_PREVIEW, { instanceId: oldId, projectId, workspaceId }).catch(() => {});
      currentStatus = 'error';
      currentGrant = null;
      currentBlockedDomains = [];
      renderNetworkPanel();
      renderOverlay('error', res?.reason || '无法启动隔离交互预览');
      return;
    }
    instanceId = res.instanceId;
    if (requestedViewport && res.width && res.height) {
      requestedViewport = { ...requestedViewport, width: res.width, height: res.height };
    }
    applyState(res);
    if (res.frame) applyFrame(res.frame);
  }

  restartBtn.addEventListener('click', () => handleRestart());

  function subscribeHostEvents() {
    const sub = typeof cn?.onHost === 'function'
      ? (ev, fn) => cn.onHost(ev, fn)
      : (typeof cn?.host?.on === 'function' ? (ev, fn) => cn.host.on(ev, fn) : null);
    if (!sub) return;
    unsubFrame = sub(HOST_EVENTS.LIVE_FRAME, (frame) => {
      if (instanceId && frame?.instanceId === instanceId) {
        lastPushAt = Date.now();
        applyFrame(frame);
      }
    });
    unsubState = sub(HOST_EVENTS.LIVE_STATE, (state) => {
      if (instanceId && state?.instanceId === instanceId) applyState(state);
    });
    unsubNetwork = sub(HOST_EVENTS.LIVE_NETWORK, (net) => {
      if (instanceId && net?.instanceId === instanceId) applyState(net);
    });
  }

  function stopPolling() {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function syncVisibility() {
    if (destroyed || !instanceId || currentStatus !== 'ready') return;
    const collapsed = container.clientWidth === 0 || container.clientHeight === 0 ||
      container.hidden || container.closest?.('[hidden], [data-collapsed="true"], details:not([open])');
    const reason = doc.hidden || doc.visibilityState === 'hidden' ? 'hidden'
      : collapsed ? 'collapsed' : offscreen ? 'offscreen' : null;
    const next = !!reason;
    if (next !== paused) {
      if (next) {
        if (pendingWheel) flushWheel();
        clearPendingInput();
        // A frame waiting behind decode was accepted but never displayed.
        if (pendingFrame && decoding?.seq) lastFrameSeq = decoding.seq;
        pendingFrame = null;
      }
      paused = next;
      displayPause(paused);
      const id = instanceId;
      callHost(HOST_METHODS.LIVE_SET_PAUSED, { instanceId, projectId, workspaceId, paused, reason })
        .then((res) => {
          if (destroyed || id !== instanceId || next !== paused) return;
          if (res?.ok && !paused) syncViewport();
          if (res?.ok && res.frame) applyFrame(res.frame);
          if (!res?.ok && !paused) showResumeFailure(res);
        }).catch(() => {
          if (!destroyed && id === instanceId && !paused && !next) showResumeFailure();
        });
    }
    if (paused) stopPolling();
    else if (pollTimer === null) startFallbackPolling();
  }

  function showResumeFailure(result) {
    stopPolling();
    displayPause(false);
    if (result?.code === 'SESSION_NOT_FOUND') instanceId = null;
    currentStatus = 'error';
    renderOverlay('error', '隔离预览无法恢复，请重试。');
  }

  function clearPendingInput() {
    clearTimeout(wheelTimer);
    clearTimeout(moveTimer);
    clearTimeout(refineTimer);
    wheelTimer = moveTimer = pendingWheel = pendingMove = null;
  }

  function startFallbackPolling(delay = 1500) {
    stopPolling();
    if (polling || paused || destroyed || !instanceId || currentStatus !== 'ready') return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollLatest(false, delay === 1500);
    }, delay);
  }

  async function pollLatest(capture, refreshState = false) {
    if (polling || paused || destroyed || !instanceId || currentStatus !== 'ready') return;
    const id = instanceId;
    polling = true;
    try {
      // Skip healthy streams. Only accelerate passive reads during interaction.
      if (!capture && Date.now() - lastPushAt < 100) return;
      const res = await callHost(HOST_METHODS.LIVE_POLL, {
        instanceId, projectId, workspaceId, afterSeq: lastFrameSeq, capture,
      }).catch(() => null);
      if (!res?.ok || destroyed || paused || instanceId !== id || currentStatus !== 'ready') return;
      if (res.frame) applyFrame(res.frame);
      if (refreshState || res.status !== currentStatus ||
          JSON.stringify([res.grant, res.blockedDomains]) !== JSON.stringify([currentGrant, currentBlockedDomains])) {
        applyState(res);
      }
    } finally {
      if (instanceId === id) {
        polling = false;
        startFallbackPolling(Date.now() - lastInputAt < 350 ? 50 : 1500);
      }
    }
  }

  function measureViewport() {
    return {
      width: Math.max(280, Math.min(1920, Math.round(stage.clientWidth || initialWidth))),
      height: Math.max(200, Math.min(1600, Math.round(stage.clientHeight || initialHeight))),
      dpr: Math.max(1, Math.min(2, view.devicePixelRatio || 1)),
    };
  }

  function scheduleViewport() {
    syncVisibility();
    if (resizeTimer !== null || paused || destroyed || currentStatus !== 'ready') return;
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      syncViewport();
    }, 64);
  }

  async function syncViewport() {
    if (resizing || destroyed || paused || !instanceId || currentStatus !== 'ready') return;
    if (!stage.clientWidth || !stage.clientHeight) return;
    const next = measureViewport();
    if (requestedViewport && Math.abs(next.width - requestedViewport.width) < 2 &&
        Math.abs(next.height - requestedViewport.height) < 2 && next.dpr === requestedViewport.dpr) return;
    const id = instanceId;
    resizing = true;
    needsRefinement = true;
    const res = await callHost(HOST_METHODS.LIVE_RESIZE, {
      instanceId, projectId, workspaceId, ...next,
    }).catch(() => null);
    if (destroyed || instanceId !== id) return;
    resizing = false;
    if (res?.ok) {
      requestedViewport = next;
      if (res.frame) applyFrame(res.frame);
      // Catch any drag during the RPC, without concurrent resize requests.
      scheduleViewport();
    }
  }

  function watchDpr() {
    dprQuery?.removeEventListener?.('change', watchDpr);
    dprQuery = view.matchMedia?.(`(resolution: ${view.devicePixelRatio || 1}dppx)`);
    dprQuery?.addEventListener?.('change', watchDpr);
    scheduleViewport();
  }

  async function openSessionNow() {
    // The bubble may still be detached or measuring its starting status bar.
    if (view.requestAnimationFrame && !doc.hidden) {
      await new Promise(resolve => view.requestAnimationFrame(resolve));
      if (destroyed) return null;
    }
    requestedViewport = measureViewport();
    viewportWidth = requestedViewport.width;
    viewportHeight = requestedViewport.height;
    const res = await callHost(HOST_METHODS.OPEN_LIVE_PREVIEW, {
      projectId,
      workspaceId,
      conversationId,
      artifactId,
      rev,
      expectedSha256,
      ...requestedViewport,
    });
    return res;
  }

  function boot() {
    subscribeHostEvents();
    doc.addEventListener?.('visibilitychange', syncVisibility);
    const Intersection = view.IntersectionObserver || globalThis.IntersectionObserver;
    if (typeof Intersection === 'function') {
      intersectionObserver = new Intersection((entries) => {
        // A single batch may contain both departure and re-entry during expansion.
        offscreen = entries[entries.length - 1]?.isIntersecting === false;
        scheduleViewport();
      }, { threshold: 0 });
      intersectionObserver.observe(stage);
    }
    const Resize = view.ResizeObserver || globalThis.ResizeObserver;
    if (typeof Resize === 'function') {
      resizeObserver = new Resize(scheduleViewport);
      resizeObserver.observe(stage);
      resizeObserver.observe(container);
    }
    view.addEventListener?.('resize', scheduleViewport);
    watchDpr();
    void handleRestart();
  }

  boot();

  return {
    getInstanceId: () => instanceId,
    getState: () => ({ instanceId, paused, status: currentStatus, grant: currentGrant, blockedDomains: currentBlockedDomains }),
    // 宿主（侧栏 `···` 菜单 / 气泡）需要从外部触发「立即撤销联网」，与联网面板内的按钮走同一条路径
    revokeGrant: () => handleRevokeGrant(),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopPolling();
      doc.removeEventListener?.('visibilitychange', syncVisibility);
      intersectionObserver?.disconnect();
      clearTimeout(resizeTimer);
      clearPendingInput();
      pendingFrame = decoding = null;
      view.removeEventListener?.('resize', scheduleViewport);
      dprQuery?.removeEventListener?.('change', watchDpr);
      try { resizeObserver?.disconnect(); } catch { /* ignore */ }
      try { unsubFrame?.(); } catch { /* ignore */ }
      try { unsubState?.(); } catch { /* ignore */ }
      try { unsubNetwork?.(); } catch { /* ignore */ }
      if (instanceId) {
        const idToClose = instanceId;
        instanceId = null;
        callHost(HOST_METHODS.CLOSE_LIVE_PREVIEW, { instanceId: idToClose, projectId, workspaceId }).catch(() => {});
      }
      root.remove();
    },
  };
}
