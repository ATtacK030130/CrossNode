/**
 * Shared contracts for CrossNode Artifact Plugin (M1a).
 * Single source of truth across host, client, security sandbox, and protocol parser.
 */

export const PLUGIN_ID = 'crossnode-artifact';
export const PLUGIN_VERSION = '0.1.0';
export const PLUGIN_BUILD_TAG = 'e21-live-isolated';
export const PROTOCOL_VERSION = 1;
export const PANEL_ID = 'preview';
export const PAGE_ID = 'integration';

/** Official topbar tool attribute used by CrossNode 0.6.3 for addPanel */
export const PANEL_TOOL_ATTR = `plugin:${PLUGIN_ID}:${PANEL_ID}`;

/** Custom fenced block language tags accepted for artifact pointers (<=20 lines) */
export const FENCE_LANGS = Object.freeze(['cn-artifact', 'crossnode-artifact']);
export const MAX_FENCE_LINES = 20;

/** Project-relative artifact directory (always excluded via .git/info/exclude, never .gitignore) */
export const ARTIFACTS_REL_DIR = '.crossnode-artifacts';

/** Supported artifact types (declarative = L1 host-native calculator/param-chart; react = protocol-reserved) */
export const ARTIFACT_TYPES = Object.freeze([
  'html',
  'svg',
  'mermaid',
  'markdown',
  'declarative',
  'react',
  'unknown',
]);

export const RENDERABLE_TYPES = new Set(['html', 'svg', 'mermaid', 'markdown', 'declarative']);

/** L1 Declarative interactive artifact constants (strictly calculator & param-chart only; no dashboard filters) */
export const DECLARATIVE_SCHEMA_ID = 'cn-artifact-interactive/v1';
export const DECLARATIVE_KINDS = Object.freeze(['calculator', 'param-chart']);
export const DECLARATIVE_CHART_TYPES = Object.freeze(['line', 'bar', 'area', 'scatter']);

/** Size limits (bytes) */
export const LIMITS = Object.freeze({
  MAX_ARTIFACT_BYTES: 2 * 1024 * 1024, // 2 MiB hard ceiling
  MAX_INLINE_SOURCE_CHARS: 256 * 1024,
  CAPABILITY_TTL_MS: 60_000, // short-lived one-time capability path
  INLINE_PREVIEW_TTL_MS: 120_000, // bounded static-only inline preview TTL
  MAX_INLINE_PREVIEW_ENTRIES: 64, // bounded LRU pool for static inline previews
  INTERACTIVE_TIMEOUT_MS: 12_000, // watchdog timeout for infinite-loop / unresponsive frame
  HEARTBEAT_INTERVAL_MS: 1_500,
  HEARTBEAT_MISS_LIMIT: 3,
  // L1 Declarative interactive hard budgets
  MAX_DECLARATIVE_BYTES: 128 * 1024, // 128 KiB ceiling for declarative JSON
  DECLARATIVE_MAX_JSON_DEPTH: 10,
  DECLARATIVE_MAX_CONTROLS: 16,
  DECLARATIVE_MAX_FORMULAS: 24,
  DECLARATIVE_MAX_METRICS: 12,
  DECLARATIVE_MAX_PRESETS: 8,
  DECLARATIVE_MAX_TABLE_ROWS: 40,
  DECLARATIVE_MAX_SERIES: 4,
  DECLARATIVE_MAX_SERIES_POINTS: 120,
  DECLARATIVE_MAX_EXPR_LENGTH: 240,
  DECLARATIVE_MAX_AST_DEPTH: 12,
  DECLARATIVE_MAX_AST_NODES: 64,
  DECLARATIVE_MAX_EVAL_OPS: 256,
  DECLARATIVE_EVENT_THROTTLE_MS: 16,
  // Epoch 30: storage retention soft caps (applied only to new writes / isolated test copies; never auto-delete existing real artifacts)
  MAX_SNAPSHOTS_PER_ARTIFACT: 20,
  MAX_PROJECT_SNAPSHOTS: 200,
});

/**
 * Deterministic in-bubble collapse thresholds (M2b).
 * - Markdown: >14 logical lines OR >900 chars OR estimated height >320px collapses to 280px (~8-10 lines, ~35% viewport height).
 * - Mermaid/SVG/HTML: estimated height >340px collapses to 320px so diagrams/apps show meaningful overview without creating a 10k-px chat wall.
 * - Short content below threshold renders directly at fit height with no collapse toggle.
 */
export const INLINE_COLLAPSE_THRESHOLDS = Object.freeze({
  MARKDOWN_MAX_LINES: 14,
  MARKDOWN_MAX_CHARS: 900,
  MARKDOWN_COLLAPSE_THRESHOLD_PX: 320,
  MARKDOWN_COLLAPSED_HEIGHT_PX: 280,
  MARKDOWN_EXPANDED_MAX_HEIGHT_PX: 860,
  DIAGRAM_COLLAPSE_THRESHOLD_PX: 340,
  DIAGRAM_COLLAPSED_HEIGHT_PX: 320,
  DIAGRAM_EXPANDED_MAX_HEIGHT_PX: 1080,
  HTML_COLLAPSE_THRESHOLD_PX: 340,
  HTML_COLLAPSED_HEIGHT_PX: 320,
  HTML_EXPANDED_MAX_HEIGHT_PX: 960,
  DECLARATIVE_COLLAPSE_THRESHOLD_PX: 420,
  DECLARATIVE_COLLAPSED_HEIGHT_PX: 360,
  DECLARATIVE_EXPANDED_MAX_HEIGHT_PX: 960,
  SHORT_MIN_HEIGHT_PX: 140,
  INLINE_MAX_MOUNTED_FRAMES: 8,
});

/**
 * Provider visual identity tokens (UI-only; NEVER exposed to AI instructions, skills, or templates).
 * Note: CrossNode 0.6.3 ProviderMark uses 'dsh' for DeepSeek.
 */
export const PROVIDER_KEYS = Object.freeze([
  'claude',
  'codex',
  'dsh',
  'antigravity',
  'minimax',
  'grok',
  'zcode',
  'pi',
  'neutral',
]);

export const PROVIDER_ALIASES = Object.freeze({
  deepseek: 'dsh',
  'deepseek-r1': 'dsh',
  openai: 'codex',
  gpt: 'codex',
  anthropic: 'claude',
  gemini: 'antigravity',
  google: 'antigravity',
  xai: 'grok',
});

export function normalizeProviderKey(raw) {
  if (typeof raw !== 'string') return 'neutral';
  const key = raw.trim().toLowerCase();
  if (!key) return 'neutral';
  if (PROVIDER_KEYS.includes(key)) return key;
  if (Object.prototype.hasOwnProperty.call(PROVIDER_ALIASES, key)) {
    return PROVIDER_ALIASES[key];
  }
  return 'neutral';
}

/** Hard-gate execution states */
export const GATE_STATES = Object.freeze({
  UNVERIFIED: 'unverified', // Default at startup until real WebView2 shell probe passes
  PASSED_REAL_SHELL: 'passed_real_shell',
  FAILED_STATIC_ONLY: 'failed_static_only',
});

/** Mutually exclusive AI guidance carrier modes (global_memory is priority path per M1b decision) */
export const ARTIFACT_INTENSITIES = Object.freeze({ MINIMAL: 'minimal', STANDARD: 'standard', ACTIVE: 'active' });

export const GUIDANCE_MODES = Object.freeze({
  GLOBAL_MEMORY: 'global_memory',
  SKILL_FALLBACK: 'skill_fallback',
  OFF: 'off',
});

/** Precedence rule when global_memory is selected AND external crossnode-artifact-skill is also bound */
export const SKILL_CONFLICT_POLICIES = Object.freeze({
  GLOBAL_MEMORY_PRIORITY: 'global_memory_priority',
  YIELD_TO_SKILL: 'yield_to_skill',
});

/** Mandatory rollback switches + style mode + M1b guidance & S3 defaults */
export const DEFAULT_SETTINGS = Object.freeze({
  /** Switch 1: Allow interactive JS execution in HTML artifacts (ONLY active if hard gate PASSED_REAL_SHELL) */
  interactiveScriptsEnabled: true,
  /** Switch 2: Bubble card injection (enabled by default) */
  bubbleInjectionEnabled: true,
  /** Style mode: 'provider' (default restrained per-provider tint <=6%) | 'unified' (neutral for all) */
  styleMode: 'provider',
  /** Priority guidance mode: 'global_memory' (default priority) | 'skill_fallback' | 'off' */
  guidanceMode: GUIDANCE_MODES.GLOBAL_MEMORY,
  artifactIntensity: ARTIFACT_INTENSITIES.STANDARD,
  /** Coexistence rule when Skill is also bound: 'global_memory_priority' (default) | 'yield_to_skill' */
  skillConflictPolicy: SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY,
  /** Restricted S3 scanner stays default OFF (explicit opt-in only) */
  s3AutoScanEnabled: false,
});

/** Host RPC handler names (`cn.handle` / `cn.host`) */
export const HOST_METHODS = Object.freeze({
  GET_STATE: 'artifact.get_state',
  UPDATE_SETTINGS: 'artifact.update_settings',
  LIST_ARTIFACTS: 'artifact.list',
  RESOLVE_POINTER: 'artifact.resolve_pointer',
  SCAN_CONVERSATION: 'artifact.scan_conversation',
  OPEN_PREVIEW: 'artifact.open_preview',
  OPEN_INLINE_PREVIEW: 'artifact.open_inline_preview',
  OPEN_LIVE_PREVIEW: 'artifact.live_open',
  LIVE_INPUT: 'artifact.live_input',
  LIVE_RESIZE: 'artifact.live_resize',
  LIVE_POLL: 'artifact.live_poll',
  LIVE_SET_PAUSED: 'artifact.live_set_paused',
  LIVE_RESTART: 'artifact.live_restart',
  CLOSE_LIVE_PREVIEW: 'artifact.live_close',
  CREATE_MANUAL_ARTIFACT: 'artifact.create_manual',
  GRANT_NETWORK_DOMAINS: 'artifact.live_grant_domains',
  REVOKE_NETWORK_GRANT: 'artifact.live_revoke_domains',
  STOP_PREVIEW: 'artifact.stop_preview',
  GRANT_ONLINE: 'artifact.grant_online',
  REVOKE_ONLINE: 'artifact.revoke_online',
  READ_SOURCE: 'artifact.read_source',
  PREVIEW_IMAGES: 'artifact.preview_images',
  DELETE_ARTIFACT: 'artifact.delete_artifact',
  READ_DOWNLOAD_BYTES: 'artifact.read_download_bytes',
  GET_GATE_STATUS: 'artifact.gate_status',
  START_GATE_PROBE: 'artifact.gate_start',
  REPORT_GATE_RESULT: 'artifact.gate_report',
  GET_INTEGRATION_STATUS: 'artifact.integration_status',
  RECONCILE_INTEGRATIONS: 'artifact.integration_reconcile',
  GET_GUIDANCE_STATUS: 'artifact.guidance_status',
  SYNC_GUIDANCE: 'artifact.guidance_sync',
  WITHDRAW_GUIDANCE: 'artifact.guidance_withdraw',
});

/** Host -> Client push event names (`cn.emit` / `cn.onHost`) */
export const HOST_EVENTS = Object.freeze({
  LEDGER_UPDATED: 'artifact.ledger_updated',
  GATE_UPDATED: 'artifact.gate_updated',
  SETTINGS_UPDATED: 'artifact.settings_updated',
  GUIDANCE_UPDATED: 'artifact.guidance_updated',
  LIVE_FRAME: 'artifact.live_frame',
  LIVE_STATE: 'artifact.live_state',
  LIVE_NETWORK: 'artifact.live_network',
});

/** Error codes for pointer resolution & security rejections */
export const ERROR_CODES = Object.freeze({
  MALFORMED_FENCE: 'MALFORMED_FENCE',
  MISSING_FILE: 'MISSING_FILE',
  PATH_DENIED: 'PATH_DENIED',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  HASH_MISMATCH: 'HASH_MISMATCH',
  REMOTE_NODE_UNSUPPORTED: 'REMOTE_NODE_UNSUPPORTED',
  REMOTE_NODE_CHECK_FAILED: 'REMOTE_NODE_CHECK_FAILED',
  INVALID_LOCAL_ROOT: 'INVALID_LOCAL_ROOT',
  SCOPE_DENIED: 'SCOPE_DENIED',
  CHECKOUT_MISMATCH: 'CHECKOUT_MISMATCH',
  UNREADABLE: 'UNREADABLE',
  RENDER_BUDGET_EXCEEDED: 'RENDER_BUDGET_EXCEEDED',
  RENDER_FAILED: 'RENDER_FAILED',
  UNCLOSED_OR_UNVERIFIED_FENCE: 'UNCLOSED_OR_UNVERIFIED_FENCE',
  GATE_UNVERIFIED_STATIC_ONLY: 'GATE_UNVERIFIED_STATIC_ONLY',
  ONLINE_APPROVAL_REQUIRED: 'ONLINE_APPROVAL_REQUIRED',
  CAPABILITY_INVALID: 'CAPABILITY_INVALID',
  DECLARATIVE_SCHEMA_INVALID: 'DECLARATIVE_SCHEMA_INVALID',
  NO_ISOLATED_BROWSER: 'NO_ISOLATED_BROWSER',
  BROWSER_LAUNCH_FAILED: 'BROWSER_LAUNCH_FAILED',
  DANGLING_RECORD: 'DANGLING_RECORD',
});
