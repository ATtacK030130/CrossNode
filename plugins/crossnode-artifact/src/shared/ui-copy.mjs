/**
 * Shared human-friendly UI copy & 3-state safety/network presentation helpers (Epoch 31).
 *
 * Principles:
 * - Normal offline: subtle gray hint text (`离线`), NEVER occupies a dedicated status bar row.
 * - Active network / requesting domains: dedicated status bar appears with plain Chinese copy
 *   (single-load explicit-domain grant mechanism remains 100% unchanged).
 * - Error / degraded / dangling / paused: dedicated status bar appears with plain Chinese copy,
 *   free of engineering jargon.
 *
 * Export names are frozen for `bubble-injector.js` / `panel.js` / `live-renderer.js` consumers.
 */

export const SAFETY_STATES = Object.freeze({
  OFFLINE: 'offline',
  ONLINE: 'online',
  ERROR: 'error',
  PAUSED: 'paused',
});

export const OFFLINE_HINT_TEXT = '离线';
export const OFFLINE_HINT_TITLE = '仅在本地离线运行，不会访问外部网络';

/* ---- live-renderer.js 共享文案（全部人话，零工程腔） ---- */
export const LIVE_RESTART_LABEL = '重启';
export const LIVE_RESTART_TITLE = '重新启动预览（会清空当前画面与本次联网授权）';
export const LIVE_ALLOW_BTN_LABEL = '本次加载放行所选域名并重载';
export const LIVE_REVOKE_BTN_LABEL = '立即撤销联网';
export const LIVE_NET_HINT_TEXT = '仅本次加载生效：加载完成、超时、文件变更或关闭预览后自动恢复离线';
export const LIVE_PAUSED_PILL_TEXT = '已暂停 · 保留末帧';
export const LIVE_OVERLAY_START_TITLE = '正在启动预览…';
export const LIVE_OVERLAY_START_DESC = '预览在独立进程中运行，默认不联网';

const JARGON_REPLACEMENTS = [
  [/实壳门禁未过，已强制静态回退/g, '当前以静态安全视图显示'],
  [/独立进程隔离\s*[·・]\s*零宿主桥/g, '本地隔离运行'],
  [/离线隔离\s*[·・]\s*无脚本静态/g, '离线静态预览'],
  [/离线隔离\s*[·・]\s*无桥/g, '本地离线预览'],
  [/离线原生声明式交互（零脚本）/g, '本地离线交互'],
  [/离线默认拒绝/g, '离线'],
  [/默认已零\s*DNS\s*拦截/g, '已默认拦截外网请求'],
  [/零\s*DNS\s*拦截/g, '已默认拦截外网请求'],
  [/仅通过代理联网/g, '仅本次加载允许访问所选域名'],
  [/强制拆框并回收令牌/g, '已停止预览'],
  [/忙循环自动隔离回收/g, '页面无响应时自动安全停止'],
  [/无宿主桥/g, '独立进程'],
];

/**
 * Remove engineering jargon from user-facing safety/degradation strings while preserving facts.
 */
export function humanizeSafetyReason(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';
  for (const [pattern, replacement] of JARGON_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/**
 * Human-readable domain summary for the online status bar (exact domains preserved).
 */
export function describeGrantDomains(domains = []) {
  const list = Array.isArray(domains) ? domains.filter((d) => typeof d === 'string' && d) : [];
  if (list.length === 0) return '';
  if (list.length <= 2) return list.join('、');
  return `${list.slice(0, 2).join('、')} 等 ${list.length} 个域名`;
}

/**
 * Plain-Chinese title for the trusted-host network authorization panel.
 * The SHA-256 prefix stays visible: it is the exact artifact the grant is bound to.
 */
export function formatLiveNetPanelTitle({
  hasGrant = false,
  revokedByHash = false,
  loadCompleted = false,
  loadConsumed = false,
  sha256Prefix = '',
} = {}) {
  const sha = sha256Prefix ? ` · sha256:${sha256Prefix}` : '';
  if (revokedByHash) return '文件内容已更新，本次联网权限已自动收回';
  if (hasGrant) return `仅本次加载允许访问已选域名${sha}`;
  if (loadCompleted || loadConsumed) return '本次联网已结束，已恢复离线；如需再次联网请重新选择域名';
  return `页面请求访问外部域名，已默认拦截${sha}`;
}

/**
 * Format 3-state presentation for live-renderer.js.
 * Normal offline -> showBar: false, hintText: '离线' (subtle gray text, zero status row).
 */
export function formatLiveStatusPresentation({
  status = 'ready',
  hasGrant = false,
  grantDomains = [],
  blockedCount = 0,
  revokedByHash = false,
  loadCompleted = false,
  loadConsumed = false,
  paused = false,
  reason = '',
} = {}) {
  const cleanReason = humanizeSafetyReason(reason);
  const failed = status === 'error'
    || status === 'exited'
    || status === 'hung'
    || status === 'closed'
    || status === 'stopped';

  if (failed) {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'error',
      showBar: true,
      hintText: '预览异常',
      barText: cleanReason || '暂时无法交互预览，可切换静态预览或查看源码',
    };
  }

  if (hasGrant && Array.isArray(grantDomains) && grantDomains.length > 0) {
    return {
      state: SAFETY_STATES.ONLINE,
      tone: 'online',
      showBar: true,
      hintText: '联网中',
      barText: `联网中 · 本次加载允许访问 ${describeGrantDomains(grantDomains)}（加载结束后自动恢复离线）`,
    };
  }

  if (revokedByHash) {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'warn',
      showBar: true,
      hintText: '已恢复离线',
      barText: '文件内容已更新，联网权限已自动收回',
    };
  }

  if (blockedCount > 0) {
    return {
      state: SAFETY_STATES.ONLINE,
      tone: 'warn',
      showBar: true,
      hintText: '已拦截外网',
      barText: `页面请求访问 ${blockedCount} 个外部域名，已默认拦截；需要时可手动放行本次加载`,
    };
  }

  if (paused) {
    return {
      state: SAFETY_STATES.PAUSED,
      tone: 'paused',
      showBar: true,
      hintText: '已暂停',
      barText: '画面已暂停并保留末帧，回到可见区域后继续',
    };
  }

  return {
    state: SAFETY_STATES.OFFLINE,
    tone: 'offline',
    showBar: false,
    hintText: OFFLINE_HINT_TEXT,
    barText: '',
  };
}

/**
 * Format 3-state presentation for panel.js & bubble-injector.js.
 * Normal offline -> showBar: false, hintText: '离线'.
 */
export function formatPanelStatusPresentation({
  onlineActive = false,
  onlineDomains = [],
  showDowngradeBar = false,
  downgradedReason = '',
  previewError = '',
  sourceError = '',
  dangling = false,
  frameStatus = 'ready',
  buildMismatch = false,
} = {}) {
  if (dangling) {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'warn',
      showBar: true,
      hintText: '文件缺失',
      barText: '本地文件已被移动、改名或删除，账本记录仍已保留',
    };
  }
  if (sourceError || previewError || frameStatus === 'error') {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'error',
      showBar: true,
      hintText: '预览异常',
      barText: humanizeSafetyReason(sourceError || previewError) || '预览加载失败，可查看源码或重新加载',
    };
  }
  if (frameStatus === 'stopped') {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'warn',
      showBar: true,
      hintText: '已停止',
      barText: '预览已停止，可刷新重新打开或切换到源码视图',
    };
  }
  if (buildMismatch) {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'warn',
      showBar: true,
      hintText: '需重载',
      barText: '插件文件已更新，请重载插件后继续预览',
    };
  }
  if (onlineActive) {
    const suffix = Array.isArray(onlineDomains) && onlineDomains.length > 0
      ? `（${onlineDomains.slice(0, 2).join('、')}${onlineDomains.length > 2 ? ` 等 ${onlineDomains.length} 个域名` : ''}）`
      : '';
    return {
      state: SAFETY_STATES.ONLINE,
      tone: 'online',
      showBar: true,
      hintText: '联网中',
      barText: `联网中 · 仅本次加载允许访问外部资源${suffix}`,
    };
  }
  if (showDowngradeBar) {
    return {
      state: SAFETY_STATES.ERROR,
      tone: 'warn',
      showBar: true,
      hintText: '静态预览',
      barText: humanizeSafetyReason(downgradedReason) || '当前以静态安全视图显示，可查看源码或打开交互模式',
    };
  }
  return {
    state: SAFETY_STATES.OFFLINE,
    tone: 'offline',
    showBar: false,
    hintText: OFFLINE_HINT_TEXT,
    barText: '',
  };
}