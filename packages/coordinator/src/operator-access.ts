import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { fail } from '../../contracts/src/index.ts';
import { inside } from '../../p0-host/src/files.ts';
import { applicationDataDirectory } from '../../platform/src/paths.ts';
import type { procedures } from './contracts.ts';

export const OPERATOR_WEBHOOK_EVENTS = [
  'question',
  'approval',
  'turn_finished',
  'turn_failed',
  'swarm_attention',
  'usage_limit',
] as const;

export type OperatorWebhookEventType = (typeof OPERATOR_WEBHOOK_EVENTS)[number];

type ConfigureInput = ReturnType<(typeof procedures)['operator.configure']['parse']>;

export type OperatorStoredConfig = {
  enabled: boolean;
  webhook_enabled: boolean;
  webhook_url: string;
  webhook_header: string;
  webhook_secret: string;
  webhook_events: OperatorWebhookEventType[];
};

export type OperatorPublicConfig = {
  enabled: boolean;
  webhook_enabled: boolean;
  webhook_url: string;
  webhook_header: string;
  has_webhook_secret: boolean;
  webhook_secret_preview: string;
  webhook_events: OperatorWebhookEventType[];
};

export type OperatorTokenSummary = {
  id: string;
  name: string;
  token_prefix: string;
  is_local_default: boolean;
  created_at: number;
  last_seen_at: number | null;
  last_method: string | null;
  request_count: number;
};

export type OperatorIssuedToken = OperatorTokenSummary & {
  token: string;
};

export type OperatorPrincipal = {
  id: string;
  name: string;
  token_prefix: string;
  is_local_default: boolean;
};

export type OperatorActivityEntry = {
  seq: number;
  token_id: string;
  token_name: string;
  method: string;
  summary: string;
  created_at: number;
};

export type OperatorWebhookDelivery = {
  sent_at: number;
  ok: boolean;
  status_code: number | null;
  error: string | null;
  latency_ms: number;
};

export type OperatorStatus = {
  enabled: boolean;
  init_error: string | null;
  config: OperatorPublicConfig;
  endpoint: string;
  rpc_url: string;
  mcp_http_url: string;
  endpoint_file: string;
  state_endpoint_file: string;
  global_endpoint_file: string | null;
  credentials_file: string;
  mcp_stdio_script: string;
  cli_script: string;
  bundled_cli_script: string;
  skill_file: string;
  node_command: string;
  local_token: OperatorTokenSummary | null;
  active_token_count: number;
  last_delivery: OperatorWebhookDelivery | null;
};

export type OperatorEventInput = {
  source: string;
  project_id?: string | null;
  operation_id?: string | null;
  kind: string;
  payload: unknown;
  created_at: string;
};

type ActiveTokenRecord = {
  hashBytes: Uint8Array;
  summary: OperatorTokenSummary;
  flushedAt: number;
  dirty: boolean;
};

const AUDIT_RING_LIMIT = 200;
const TOKEN_FLUSH_INTERVAL_MS = 10_000;
const WEBHOOK_TIMEOUT_MS = 10_000;
const DEDUPE_WINDOW_MS = 5_000;
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function sha256Bytes(token: string): { hex: string; bytes: Uint8Array } {
  const buf = createHash('sha256').update(token, 'utf8').digest();
  return { hex: buf.toString('hex'), bytes: new Uint8Array(buf) };
}

function generateOperatorToken(): string {
  return 'cn_op_' + randomBytes(32).toString('base64url');
}

function maskSecretPreview(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 3)}••••${secret.slice(-3)}`;
}

function writeAtomicPrivateJson(targetPath: string, value: unknown): void {
  const dir = path.dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(value, null, 2) + '\n';
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Best-effort permission tightening on Windows filesystems.
  }
  try {
    renameSync(tmpPath, targetPath);
  } catch (err) {
    const code = (err as { code?: string })?.code ?? '';
    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
      try {
        writeFileSync(targetPath, serialized, { encoding: 'utf8', mode: 0o600 });
        rmSync(tmpPath, { force: true });
        return;
      } catch {
        rmSync(tmpPath, { force: true });
        throw err;
      }
    }
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function removeEndpointFileIfMatching(filePath: string, expectedEndpoint: string): void {
  if (!expectedEndpoint || !existsSync(filePath)) return;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { endpoint?: unknown };
    if (parsed && typeof parsed === 'object' && parsed.endpoint === expectedEndpoint) {
      rmSync(filePath, { force: true });
    }
  } catch {
    // Leave unreadable or concurrently removed discovery files untouched.
  }
}

export function classifyOperatorWebhookEvent(
  event: Pick<OperatorEventInput, 'kind' | 'payload'>,
): OperatorWebhookEventType | null {
  const { kind, payload } = event;
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;

  if (kind === 'conversation.turn_finished') {
    const status = typeof record?.status === 'string' ? record.status : '';
    return status === 'failed' || status === 'unknown' || status === 'cancelled'
      ? 'turn_failed'
      : 'turn_finished';
  }

  if (
    kind === 'question.requested' ||
    kind === 'question.created' ||
    kind === 'user_input.requested'
  ) {
    return 'question';
  }

  if (
    kind === 'approval.requested' ||
    kind === 'operation.awaiting_approval' ||
    kind === 'approval.legacy_migration_repaired'
  ) {
    return 'approval';
  }

  if (
    kind === 'conversation.usage_limit_continue.error' ||
    kind === 'usage_limit' ||
    kind.startsWith('usage_limit.')
  ) {
    return 'usage_limit';
  }
  if (kind === 'conversation.usage_limit_continue.updated') {
    if (!record || !Object.hasOwn(record, 'state')) return 'usage_limit';
    const state = record.state;
    if (!state || typeof state !== 'object') return null;
    const status = (state as { state?: unknown }).state;
    if (status === 'cancelled' || status === 'ready') return null;
    return 'usage_limit';
  }

  if (
    kind === 'swarm.paused' ||
    kind === 'swarm.needs_attention' ||
    kind === 'swarm.round_settled' ||
    kind === 'swarm.waiting_for_user' ||
    kind === 'swarm.budget_exhausted' ||
    kind === 'swarm.failed' ||
    kind === 'swarm.landing.held_for_user' ||
    kind === 'swarm.landing.conflict' ||
    kind === 'swarm.dispatch.error' ||
    kind === 'swarm.watchdog.error' ||
    kind === 'swarm.recovery.fenced_unknown' ||
    kind === 'swarm.watchdog.stall_unresolved' ||
    kind === 'swarm.watchdog.silent_hang' ||
    kind === 'swarm.watchdog.queue_starvation' ||
    kind === 'swarm.worker_failure_notice.error' ||
    kind === 'swarm.permission_narrowing_revocation_failed' ||
    kind === 'swarm.quota.deferred' ||
    kind === 'swarm.quota.cooldown'
  ) {
    return 'swarm_attention';
  }
  if (kind === 'swarm.member.state_changed') {
    const memberState = typeof record?.member_state === 'string' ? record.member_state : '';
    const prevMemberState =
      typeof record?.previous_member_state === 'string' ? record.previous_member_state : '';
    const runtimeState = typeof record?.runtime_state === 'string' ? record.runtime_state : '';
    if (
      memberState === 'failed' ||
      memberState === 'unknown' ||
      (memberState === 'waiting_for_user' && prevMemberState !== 'waiting_for_user') ||
      runtimeState === 'error' ||
      runtimeState === 'failed'
    ) {
      return 'swarm_attention';
    }
    return null;
  }
  if (kind === 'swarm.board.posted') {
    const postKind = typeof record?.kind === 'string' ? record.kind : '';
    if (record?.budget_exhausted === true || postKind === 'blocker') {
      return 'swarm_attention';
    }
    return null;
  }

  return null;
}

function defaultOperatorConfig(): OperatorStoredConfig {
  return {
    enabled: true,
    webhook_enabled: false,
    webhook_url: '',
    webhook_header: 'Authorization',
    webhook_secret: '',
    webhook_events: [...OPERATOR_WEBHOOK_EVENTS],
  };
}

function formatOperatorInitError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class OperatorAccess {
  private readonly stateDir: string;
  private readonly operatorDir: string;
  private readonly repoRoot: string;
  private readonly credentialsFile: string;
  private readonly stateEndpointFile: string;
  private readonly globalEndpointFile: string;
  private readonly syncGlobalEndpoint: boolean;
  private db: DatabaseSync | null = null;
  private initError: string | null = null;
  private readonly closingAbort = new AbortController();
  private readonly authInvalidatedListeners = new Set<
    (predicate: (tokenId: string) => boolean) => void
  >();
  private readonly webhookActiveListeners = new Set<(active: boolean) => void>();
  private readonly activeTokens = new Map<string, ActiveTokenRecord>();
  private readonly recentDispatches = new Map<string, number>();
  private readonly inFlightWebhooks = new Set<Promise<unknown>>();
  private publishedEndpoint = '';
  private lastDelivery: OperatorWebhookDelivery | null = null;
  private closed = false;
  config: OperatorStoredConfig;

  constructor(stateDir: string, options: { repoRoot?: string; appDataDir?: string } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
    this.operatorDir = path.join(this.stateDir, 'operator');
    this.credentialsFile = path.join(this.operatorDir, 'credentials.operator.json');
    this.stateEndpointFile = path.join(this.stateDir, 'operator-endpoint.json');
    const resolvedAppData = path.resolve(options.appDataDir ?? applicationDataDirectory());
    this.syncGlobalEndpoint = inside(resolvedAppData, this.stateDir);
    this.globalEndpointFile = path.join(resolvedAppData, 'operator-endpoint.json');
    this.config = defaultOperatorConfig();

    try {
      this.initializeStorage();
    } catch (err) {
      this.initError = formatOperatorInitError(err);
    }
  }

  private openDatabaseIfNeeded(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(this.operatorDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(this.operatorDir, 'operator-access.sqlite'));
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS config(
          id INTEGER PRIMARY KEY,
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tokens(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          is_local_default INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER,
          last_method TEXT,
          request_count INTEGER NOT NULL DEFAULT 0,
          revoked_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS audit_log(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          token_id TEXT NOT NULL,
          token_name TEXT NOT NULL,
          method TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
      `);

      const row = db.prepare('SELECT json FROM config WHERE id=1').get() as
        | { json?: unknown }
        | undefined;
      let saved: Partial<OperatorStoredConfig> = {};
      if (row && typeof row.json === 'string') {
        try {
          const parsed = JSON.parse(row.json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            saved = parsed as Partial<OperatorStoredConfig>;
          }
        } catch {
          saved = {};
        }
      }
      const defaults = defaultOperatorConfig();
      const validEvents = Array.isArray(saved.webhook_events)
        ? saved.webhook_events.filter((item): item is OperatorWebhookEventType =>
            (OPERATOR_WEBHOOK_EVENTS as readonly string[]).includes(String(item)),
          )
        : defaults.webhook_events;
      const loadedConfig: OperatorStoredConfig = {
        enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
        webhook_enabled:
          typeof saved.webhook_enabled === 'boolean'
            ? saved.webhook_enabled
            : defaults.webhook_enabled,
        webhook_url:
          typeof saved.webhook_url === 'string' ? saved.webhook_url : defaults.webhook_url,
        webhook_header:
          typeof saved.webhook_header === 'string' && saved.webhook_header.trim()
            ? saved.webhook_header.trim()
            : defaults.webhook_header,
        webhook_secret:
          typeof saved.webhook_secret === 'string'
            ? saved.webhook_secret
            : defaults.webhook_secret,
        webhook_events: validEvents,
      };
      this.db = db;
      if (!row || Object.keys(defaults).some((key) => !Object.hasOwn(saved, key))) {
        this.saveConfig(loadedConfig);
      } else {
        this.setConfigAndNotify(loadedConfig);
      }

      const activeRows = db
        .prepare(
          'SELECT * FROM tokens WHERE revoked_at IS NULL ORDER BY is_local_default DESC, created_at DESC',
        )
        .all() as Array<Record<string, unknown>>;
      this.activeTokens.clear();
      for (const tokenRow of activeRows) {
        const id = String(tokenRow.id);
        const hex = String(tokenRow.token_hash);
        const hashBuf = Buffer.from(hex, 'hex');
        if (hashBuf.length !== 32) continue;
        const createdAt = Number(tokenRow.created_at);
        const lastSeen =
          tokenRow.last_seen_at === null || tokenRow.last_seen_at === undefined
            ? null
            : Number(tokenRow.last_seen_at);
        this.activeTokens.set(id, {
          hashBytes: new Uint8Array(hashBuf),
          flushedAt: lastSeen ?? createdAt,
          dirty: false,
          summary: {
            id,
            name: String(tokenRow.name),
            token_prefix: String(tokenRow.token_prefix),
            is_local_default: Number(tokenRow.is_local_default) === 1,
            created_at: createdAt,
            last_seen_at: lastSeen,
            last_method:
              typeof tokenRow.last_method === 'string' && tokenRow.last_method
                ? tokenRow.last_method
                : null,
            request_count: Number(tokenRow.request_count ?? 0),
          },
        });
      }
      return db;
    } catch (err) {
      this.db = null;
      try {
        db.close();
      } catch {
        // Ignore rollback close errors.
      }
      throw err;
    }
  }

  private initializeStorage(): void {
    this.openDatabaseIfNeeded();
    this.ensureLocalDefaultToken();
    if (this.publishedEndpoint) {
      this.writePublishedEndpointFiles(this.publishedEndpoint);
    }
    this.initError = null;
  }

  private setConfigAndNotify(next: OperatorStoredConfig): void {
    const wasActive = this.isWebhookActive();
    this.config = next;
    const nowActive = this.isWebhookActive();
    if (wasActive !== nowActive) {
      for (const listener of [...this.webhookActiveListeners]) {
        try {
          listener(nowActive);
        } catch {
          // Listener errors must not break config updates.
        }
      }
    }
  }

  private saveConfig(next: OperatorStoredConfig): void {
    const db = this.openDatabaseIfNeeded();
    db.prepare('INSERT OR REPLACE INTO config(id, json) VALUES(1, ?)').run(JSON.stringify(next));
    this.setConfigAndNotify(next);
  }

  isWebhookActive(): boolean {
    return Boolean(
      !this.closed &&
        this.config.enabled &&
        this.config.webhook_enabled &&
        this.config.webhook_url,
    );
  }

  onWebhookActiveChanged(listener: (active: boolean) => void): () => void {
    this.webhookActiveListeners.add(listener);
    return () => {
      this.webhookActiveListeners.delete(listener);
    };
  }

  onAuthInvalidated(listener: (predicate: (tokenId: string) => boolean) => void): () => void {
    this.authInvalidatedListeners.add(listener);
    return () => {
      this.authInvalidatedListeners.delete(listener);
    };
  }

  private notifyAuthInvalidated(predicate: (tokenId: string) => boolean): void {
    for (const listener of [...this.authInvalidatedListeners]) {
      try {
        listener(predicate);
      } catch {
        // Listener teardown errors must not block revocation or pause.
      }
    }
  }

  private ensureLocalDefaultToken(): void {
    const existingLocal = [...this.activeTokens.values()].find(
      (entry) => entry.summary.is_local_default,
    );
    if (existingLocal && existsSync(this.credentialsFile)) {
      try {
        const parsed = JSON.parse(readFileSync(this.credentialsFile, 'utf8')) as {
          token_id?: unknown;
          token?: unknown;
        };
        if (
          parsed &&
          parsed.token_id === existingLocal.summary.id &&
          typeof parsed.token === 'string' &&
          parsed.token.startsWith('cn_op_')
        ) {
          const { bytes } = sha256Bytes(parsed.token);
          if (
            bytes.length === existingLocal.hashBytes.length &&
            timingSafeEqual(bytes, existingLocal.hashBytes)
          ) {
            return;
          }
        }
      } catch {
        // Fall through to rotate and repair credentials.operator.json.
      }
    }
    this.rotateLocalToken();
  }

  private publicConfig(): OperatorPublicConfig {
    return {
      enabled: this.config.enabled,
      webhook_enabled: this.config.webhook_enabled,
      webhook_url: this.config.webhook_url,
      webhook_header: this.config.webhook_header || 'Authorization',
      has_webhook_secret: this.config.webhook_secret.length > 0,
      webhook_secret_preview: maskSecretPreview(this.config.webhook_secret),
      webhook_events: [...this.config.webhook_events],
    };
  }

  private resolveScriptPaths(): {
    mcp_stdio_script: string;
    cli_script: string;
    bundled_cli_script: string;
    skill_file: string;
    node_command: string;
  } {
    const builtDir = path.join(this.repoRoot, 'dist', 'remote');
    const builtMcp = path.join(builtDir, 'crossnode-operator-mcp.mjs');
    const builtCli = path.join(builtDir, 'crossnode-operator-cli.mjs');
    const sourceMcp = path.join(
      this.repoRoot,
      'packages',
      'operator-bridge',
      'src',
      'mcp-stdio.ts',
    );
    const sourceCli = path.join(this.repoRoot, 'scripts', 'cn.ts');
    const nodeCommand = path.basename(process.execPath).toLowerCase().startsWith('node')
      ? process.execPath
      : 'node';
    return {
      mcp_stdio_script: existsSync(builtMcp) ? builtMcp : sourceMcp,
      cli_script: existsSync(builtCli) ? builtCli : sourceCli,
      bundled_cli_script: builtCli,
      skill_file: path.join(this.repoRoot, 'skills', 'crossnode-operator', 'SKILL.md'),
      node_command: nodeCommand,
    };
  }

  status(): OperatorStatus {
    const localToken =
      [...this.activeTokens.values()].find((entry) => entry.summary.is_local_default)?.summary ??
      null;
    const scripts = this.resolveScriptPaths();
    return {
      enabled: this.config.enabled,
      init_error: this.initError,
      config: this.publicConfig(),
      endpoint: this.publishedEndpoint,
      rpc_url: this.publishedEndpoint ? `${this.publishedEndpoint}/api/v1/rpc` : '',
      mcp_http_url: this.publishedEndpoint ? `${this.publishedEndpoint}/api/v1/operator/mcp` : '',
      endpoint_file: this.syncGlobalEndpoint ? this.globalEndpointFile : this.stateEndpointFile,
      state_endpoint_file: this.stateEndpointFile,
      global_endpoint_file: this.syncGlobalEndpoint ? this.globalEndpointFile : null,
      credentials_file: this.credentialsFile,
      mcp_stdio_script: scripts.mcp_stdio_script,
      cli_script: scripts.cli_script,
      bundled_cli_script: scripts.bundled_cli_script,
      skill_file: scripts.skill_file,
      node_command: scripts.node_command,
      local_token: localToken ? { ...localToken } : null,
      active_token_count: this.activeTokens.size,
      last_delivery: this.lastDelivery ? { ...this.lastDelivery } : null,
    };
  }

  configure(input: ConfigureInput): OperatorStatus {
    const prev = this.config;
    const nextUrl =
      input.webhook_url !== undefined ? input.webhook_url.trim() : prev.webhook_url;
    if (nextUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(nextUrl);
      } catch {
        fail('INVALID_REQUEST', 'Webhook URL 格式无效，请填写 http:// 或 https:// 地址。');
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        fail('INVALID_REQUEST', 'Webhook URL 仅支持 http:// 或 https:// 协议。');
      }
    }

    const nextWebhookEnabled =
      input.webhook_enabled !== undefined ? input.webhook_enabled : prev.webhook_enabled;
    if (nextWebhookEnabled && !nextUrl) {
      fail('INVALID_REQUEST', '启用反向唤醒前请先填写 Webhook URL。');
    }

    let nextHeader =
      input.webhook_header !== undefined ? input.webhook_header.trim() : prev.webhook_header;
    if (!nextHeader) nextHeader = 'Authorization';
    if (!VALID_HEADER_NAME_RE.test(nextHeader)) {
      fail('INVALID_REQUEST', 'Webhook Header 名称包含无效字符。');
    }

    let nextSecret = prev.webhook_secret;
    if (input.clear_webhook_secret === true) {
      nextSecret = '';
    } else if (typeof input.webhook_secret === 'string' && input.webhook_secret.length > 0) {
      nextSecret = input.webhook_secret;
    }

    const nextEvents =
      input.webhook_events !== undefined
        ? [...new Set(input.webhook_events)]
        : prev.webhook_events;

    const nextConfig: OperatorStoredConfig = {
      enabled: input.enabled !== undefined ? input.enabled : prev.enabled,
      webhook_enabled: nextWebhookEnabled,
      webhook_url: nextUrl,
      webhook_header: nextHeader,
      webhook_secret: nextSecret,
      webhook_events: nextEvents,
    };

    this.saveConfig(nextConfig);
    if (prev.enabled && !nextConfig.enabled) {
      this.notifyAuthInvalidated(() => true);
    }
    return this.status();
  }

  enable(): OperatorStatus {
    if (!this.db || this.initError !== null) {
      try {
        this.initializeStorage();
      } catch (err) {
        this.initError = formatOperatorInitError(err);
      }
    }
    if (!this.config.enabled) {
      const next = { ...this.config, enabled: true };
      if (this.db) {
        try {
          this.saveConfig(next);
        } catch (err) {
          this.initError = formatOperatorInitError(err);
          this.setConfigAndNotify(next);
        }
      } else {
        this.setConfigAndNotify(next);
      }
    }
    return this.status();
  }

  disable(): OperatorStatus {
    if (this.config.enabled) {
      const next = { ...this.config, enabled: false };
      if (this.db) {
        try {
          this.saveConfig(next);
        } catch {
          this.setConfigAndNotify(next);
        }
      } else {
        this.setConfigAndNotify(next);
      }
    }
    this.notifyAuthInvalidated(() => true);
    return this.status();
  }

  private issueTokenInternal(name: string, isLocalDefault: boolean): OperatorIssuedToken {
    const db = this.openDatabaseIfNeeded();
    const trimmedName = name.trim() || (isLocalDefault ? 'Local Operator Bridge' : 'Operator');
    const rawToken = generateOperatorToken();
    const { hex, bytes } = sha256Bytes(rawToken);
    const prefix = rawToken.slice(0, 12);
    const id = randomUUID();
    const now = Date.now();
    db
      .prepare(
        `INSERT INTO tokens(id, name, token_hash, token_prefix, is_local_default, created_at, last_seen_at, last_method, request_count, revoked_at)
         VALUES(?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL)`,
      )
      .run(id, trimmedName, hex, prefix, isLocalDefault ? 1 : 0, now);

    const summary: OperatorTokenSummary = {
      id,
      name: trimmedName,
      token_prefix: prefix,
      is_local_default: isLocalDefault,
      created_at: now,
      last_seen_at: null,
      last_method: null,
      request_count: 0,
    };
    this.activeTokens.set(id, {
      hashBytes: bytes,
      summary,
      flushedAt: now,
      dirty: false,
    });
    return { ...summary, token: rawToken };
  }

  createToken(input: { name: string }): OperatorIssuedToken {
    return this.issueTokenInternal(input.name, false);
  }

  rotateLocalToken(): OperatorIssuedToken {
    const db = this.openDatabaseIfNeeded();
    const now = Date.now();
    db
      .prepare('UPDATE tokens SET revoked_at=? WHERE is_local_default=1 AND revoked_at IS NULL')
      .run(now);
    const revokedIds = new Set<string>();
    for (const [id, entry] of this.activeTokens) {
      if (entry.summary.is_local_default) {
        this.activeTokens.delete(id);
        revokedIds.add(id);
      }
    }
    const issued = this.issueTokenInternal('Local Operator Bridge', true);
    writeAtomicPrivateJson(this.credentialsFile, {
      version: 1,
      token_id: issued.id,
      name: issued.name,
      token: issued.token,
      created_at: issued.created_at,
    });
    if (this.publishedEndpoint) {
      try {
        this.writePublishedEndpointFiles(this.publishedEndpoint);
        this.initError = null;
      } catch (err) {
        this.initError = formatOperatorInitError(err);
      }
    } else {
      this.initError = null;
    }
    if (revokedIds.size > 0) {
      this.notifyAuthInvalidated((tokenId) => revokedIds.has(tokenId));
    }
    return issued;
  }

  listTokens(): OperatorTokenSummary[] {
    return [...this.activeTokens.values()]
      .map((entry) => ({ ...entry.summary }))
      .sort((a, b) => {
        if (a.is_local_default !== b.is_local_default) {
          return a.is_local_default ? -1 : 1;
        }
        return b.created_at - a.created_at;
      });
  }

  revokeToken(id: string): { id: string; revoked: boolean } {
    const db = this.openDatabaseIfNeeded();
    const existing = this.activeTokens.get(id);
    const result = db
      .prepare('UPDATE tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
      .run(Date.now(), id);
    this.activeTokens.delete(id);
    if (existing?.summary.is_local_default && existsSync(this.credentialsFile)) {
      try {
        const parsed = JSON.parse(readFileSync(this.credentialsFile, 'utf8')) as {
          token_id?: unknown;
        };
        if (parsed?.token_id === id) {
          rmSync(this.credentialsFile, { force: true });
        }
      } catch {
        // Ignore malformed credentials file on revoke.
      }
    }
    const revoked = Number(result.changes) > 0 || Boolean(existing);
    if (revoked) {
      this.notifyAuthInvalidated((tokenId) => tokenId === id);
    }
    return { id, revoked };
  }

  isPrincipalActive(tokenId: string): boolean {
    return this.config.enabled && this.activeTokens.has(tokenId);
  }

  assertPrincipalActive(tokenId: string): void {
    if (!this.activeTokens.has(tokenId)) {
      fail('AUTH_REQUIRED', 'Operator 令牌无效或已吊销。');
    }
    if (!this.config.enabled) {
      fail(
        'SCOPE_DENIED',
        '外部接管已暂停，请在 Crossnode 设置 → 外部接管 或手机访问页恢复。',
      );
    }
  }

  authenticate(rawToken: string): OperatorPrincipal {
    const trimmed = rawToken.trim();
    if (!trimmed) {
      fail('AUTH_REQUIRED', 'Operator 令牌无效或已吊销。');
    }
    const { bytes: incomingBytes } = sha256Bytes(trimmed);
    let matched: ActiveTokenRecord | undefined;
    for (const entry of this.activeTokens.values()) {
      if (
        entry.hashBytes.length === incomingBytes.length &&
        timingSafeEqual(entry.hashBytes, incomingBytes)
      ) {
        matched = entry;
      }
    }
    if (!matched) {
      fail('AUTH_REQUIRED', 'Operator 令牌无效或已吊销。');
    }
    if (!this.config.enabled) {
      fail(
        'SCOPE_DENIED',
        '外部接管已暂停，请在 Crossnode 设置 → 外部接管 或手机访问页恢复。',
      );
    }

    const now = Date.now();
    matched.summary.last_seen_at = Math.max(now, matched.summary.last_seen_at ?? 0);
    matched.summary.request_count += 1;
    matched.dirty = true;
    if (now - matched.flushedAt >= TOKEN_FLUSH_INTERVAL_MS) {
      this.flushTokenStats(matched, now);
    }

    return {
      id: matched.summary.id,
      name: matched.summary.name,
      token_prefix: matched.summary.token_prefix,
      is_local_default: matched.summary.is_local_default,
    };
  }

  private flushTokenStats(entry: ActiveTokenRecord, now = Date.now()): void {
    if (!entry.dirty || this.closed || !this.db) return;
    try {
      this.db
        .prepare(
          'UPDATE tokens SET last_seen_at=?, last_method=?, request_count=? WHERE id=?',
        )
        .run(
          entry.summary.last_seen_at,
          entry.summary.last_method,
          entry.summary.request_count,
          entry.summary.id,
        );
      entry.flushedAt = now;
      entry.dirty = false;
    } catch {
      // Ignore transient SQLite flush failures.
    }
  }

  recordActivity(
    token: { id: string; name: string },
    method: string,
    summary = '',
  ): void {
    if (this.closed || !this.db) return;
    const now = Date.now();
    const boundedSummary = summary.slice(0, 400);
    const active = this.activeTokens.get(token.id);
    if (active) {
      active.summary.last_method = method;
      active.summary.last_seen_at = Math.max(now, active.summary.last_seen_at ?? 0);
      active.dirty = true;
      this.flushTokenStats(active, now);
    }
    try {
      this.db
        .prepare(
          'INSERT INTO audit_log(token_id, token_name, method, summary, created_at) VALUES(?, ?, ?, ?, ?)',
        )
        .run(token.id, token.name, method, boundedSummary, now);
      this.db
        .prepare(
          'DELETE FROM audit_log WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - ? FROM audit_log)',
        )
        .run(AUDIT_RING_LIMIT);
    } catch {
      // Audit log persistence failure must never crash live RPC execution.
    }
  }

  listActivity(limit = 50): OperatorActivityEntry[] {
    if (!this.db) return [];
    const clamped = Math.max(1, Math.min(AUDIT_RING_LIMIT, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        'SELECT seq, token_id, token_name, method, summary, created_at FROM audit_log ORDER BY seq DESC LIMIT ?',
      )
      .all(clamped) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      seq: Number(row.seq),
      token_id: String(row.token_id),
      token_name: String(row.token_name),
      method: String(row.method),
      summary: String(row.summary ?? ''),
      created_at: Number(row.created_at),
    }));
  }

  private writePublishedEndpointFiles(normalized: string): void {
    const payload = {
      version: 1,
      endpoint: normalized,
      mcp_http_url: `${normalized}/api/v1/operator/mcp`,
      state_dir: this.stateDir,
      credentials_file: this.credentialsFile,
      pid: process.pid,
      updated_at: Date.now(),
    };
    writeAtomicPrivateJson(this.stateEndpointFile, payload);
    if (this.syncGlobalEndpoint) {
      writeAtomicPrivateJson(this.globalEndpointFile, payload);
    }
  }

  publishEndpoint(endpoint: string): void {
    const normalized = endpoint.replace(/\/$/, '');
    this.publishedEndpoint = normalized;
    try {
      this.writePublishedEndpointFiles(normalized);
    } catch (err) {
      this.initError = this.initError ?? formatOperatorInitError(err);
    }
  }

  unpublishEndpoint(endpoint?: string): void {
    const target = (endpoint ?? this.publishedEndpoint).replace(/\/$/, '');
    if (!target) return;
    removeEndpointFileIfMatching(this.stateEndpointFile, target);
    if (this.syncGlobalEndpoint) {
      removeEndpointFileIfMatching(this.globalEndpointFile, target);
    }
    if (this.publishedEndpoint === target) {
      this.publishedEndpoint = '';
    }
  }

  private pruneDedupeWindow(now: number): void {
    if (this.recentDispatches.size === 0) return;
    for (const [key, timestamp] of this.recentDispatches) {
      if (now - timestamp >= DEDUPE_WINDOW_MS) {
        this.recentDispatches.delete(key);
      }
    }
  }

  notifyEvent(event: OperatorEventInput): void {
    if (
      this.closed ||
      !this.config.enabled ||
      !this.config.webhook_enabled ||
      !this.config.webhook_url.trim()
    ) {
      return;
    }
    const eventType = classifyOperatorWebhookEvent(event);
    if (!eventType || !this.config.webhook_events.includes(eventType)) {
      return;
    }

    const payloadRecord =
      event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
        ? (event.payload as Record<string, unknown>)
        : null;
    const resolvedProjectId =
      event.project_id ??
      (typeof payloadRecord?.project_id === 'string' ? payloadRecord.project_id : null);

    let dedupeKey: string;
    if ((eventType === 'question' || eventType === 'approval') && event.operation_id) {
      dedupeKey = JSON.stringify([eventType, resolvedProjectId ?? '', event.operation_id]);
    } else {
      let serializedPayload = '';
      try {
        serializedPayload = JSON.stringify(event.payload ?? null);
      } catch {
        serializedPayload = String(event.payload);
      }
      dedupeKey = `${eventType}|${event.kind}|${resolvedProjectId ?? ''}|${event.operation_id ?? ''}|${serializedPayload}`;
    }

    const now = Date.now();
    this.pruneDedupeWindow(now);
    const previousAt = this.recentDispatches.get(dedupeKey);
    if (previousAt !== undefined && now - previousAt < DEDUPE_WINDOW_MS) {
      return;
    }
    this.recentDispatches.set(dedupeKey, now);

    const task = this.deliverWebhook(eventType, {
      kind: event.kind,
      project_id: resolvedProjectId,
      operation_id: event.operation_id ?? null,
      payload: event.payload,
      created_at: event.created_at,
    }).catch(() => {});
    this.inFlightWebhooks.add(task);
    void task.finally(() => this.inFlightWebhooks.delete(task));
  }

  async testWebhook(): Promise<OperatorWebhookDelivery> {
    if (!this.config.webhook_url.trim()) {
      fail('INVALID_REQUEST', '请先填写并保存 Webhook URL 后再发送测试推送。');
    }
    return this.deliverWebhook('test', {
      kind: 'operator.webhook.test',
      project_id: null,
      operation_id: null,
      payload: {
        message: 'Crossnode operator webhook test',
      },
      created_at: new Date().toISOString(),
    });
  }

  private async deliverWebhook(
    eventType: OperatorWebhookEventType | 'test',
    detail: {
      kind: string;
      project_id: string | null;
      operation_id: string | null;
      payload: unknown;
      created_at: string;
    },
  ): Promise<OperatorWebhookDelivery> {
    const url = this.config.webhook_url.trim();
    const startedAt = Date.now();
    const bodyObj: Record<string, unknown> = {
      event_type: eventType,
      kind: detail.kind,
      project_id: detail.project_id,
      ...(detail.operation_id ? { operation_id: detail.operation_id } : {}),
      payload: detail.payload,
      created_at: detail.created_at,
      crossnode_endpoint: this.publishedEndpoint || null,
    };
    const rawBody = JSON.stringify(bodyObj);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'Crossnode-Operator-Webhook/1',
    };
    const secret = this.config.webhook_secret;
    if (secret) {
      const headerName = (this.config.webhook_header || 'Authorization').trim() || 'Authorization';
      headers[headerName] =
        headerName.toLowerCase() === 'authorization' && !/\s/.test(secret)
          ? `Bearer ${secret}`
          : secret;
      const hmac = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
      headers['X-Crossnode-Signature'] = `sha256=${hmac}`;
    }

    let delivery: OperatorWebhookDelivery;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.any([
          this.closingAbort.signal,
          AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        ]),
      });
      void response.body?.cancel().catch(() => {});
      const latency_ms = Math.max(0, Date.now() - startedAt);
      delivery = {
        sent_at: startedAt,
        ok: response.ok,
        status_code: response.status,
        error: response.ok
          ? null
          : `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
        latency_ms,
      };
    } catch (err) {
      const latency_ms = Math.max(0, Date.now() - startedAt);
      delivery = {
        sent_at: startedAt,
        ok: false,
        status_code: null,
        error: err instanceof Error ? err.message : String(err),
        latency_ms,
      };
    }
    this.lastDelivery = delivery;
    return delivery;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closingAbort.abort();
    const now = Date.now();
    for (const entry of this.activeTokens.values()) {
      this.flushTokenStats(entry, now);
    }
    this.closed = true;
    if (this.inFlightWebhooks.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...this.inFlightWebhooks]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 100);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    this.inFlightWebhooks.clear();
    this.authInvalidatedListeners.clear();
    this.webhookActiveListeners.clear();
    try {
      this.db?.close();
    } catch {
      // Ignore SQLite close errors during shutdown.
    }
    this.db = null;
  }
}
