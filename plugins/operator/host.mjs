import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { KNOWN_PRE_EXECUTION_REJECTION_CODES, OperatorRpcError } from './lib/client.mjs';
import {
  handleOperatorMcpHttpRequest,
  MAX_HTTP_BODY_BYTES,
  PayloadTooLargeError,
  readRequestBody,
} from './lib/mcp-http.mjs';
import { applicationDataDirectory, insidePath } from './lib/paths.mjs';
import { isSwarmRoundStandby } from './lib/standby.mjs';
import {
  classifyOperatorWebhookEvent,
  isOperatorReadOnlyRpc,
  isSwarmSnapshotTriggerEvent,
  normalizeWebhookEventsList,
  OPERATOR_WEBHOOK_EVENTS,
  summarizeOperatorActivity,
} from './lib/webhook.mjs';

const AUDIT_RING_LIMIT = 200;
const WEBHOOK_TIMEOUT_MS = 10_000;
const DEDUPE_WINDOW_MS = 5_000;
const ACTIVITY_EMIT_THROTTLE_MS = 1_500;
const STATS_FLUSH_INTERVAL_MS = 5_000;
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function sha256Bytes(token) {
  const buf = createHash('sha256').update(token, 'utf8').digest();
  return { hex: buf.toString('hex'), bytes: new Uint8Array(buf) };
}

function generateOperatorToken() {
  return 'cn_op_' + randomBytes(32).toString('base64url');
}

function formatError(err) {
  return err instanceof Error ? err.message : String(err);
}

function writeAtomicPrivateJson(targetPath, value) {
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
    const code = err?.code ?? '';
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

function removeEndpointFileIfMatching(filePath, expectedEndpoint) {
  if (!expectedEndpoint || !existsSync(filePath)) return;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.endpoint === expectedEndpoint) {
      rmSync(filePath, { force: true });
    }
  } catch {
    // Leave unreadable or concurrently removed discovery files untouched.
  }
}

function parseBearerToken(header) {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(raw);
  return match ? match[1] : null;
}

function isAllowedLoopbackOrigin(originHeader) {
  if (!originHeader) return true;
  const raw = (Array.isArray(originHeader) ? originHeader[0] : originHeader)?.trim() ?? '';
  if (!raw || raw === 'null') return raw !== 'null';
  return (
    /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(raw) ||
    /^(?:app|file|vscode-webview):\/\//i.test(raw)
  );
}

function sendJson(res, statusCode, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

function defaultStoredConfig() {
  return {
    enabled: true,
    preferred_port: 0,
    webhook_enabled: false,
    webhook_url: '',
    webhook_secret: '',
    webhook_auth_header_name: 'Authorization',
    webhook_auth_header_value: '',
    webhook_events: [...OPERATOR_WEBHOOK_EVENTS],
    webhook_last_delivery: null,
    stats_total_requests: 0,
    stats_total_writes: 0,
    stats_last_request_at: null,
  };
}

function normalizeCoreRpcError(error, explicitOutcomeHint) {
  if (error instanceof OperatorRpcError) {
    return {
      code: error.code,
      message: error.message,
      outcome: error.outcome,
      httpStatus: error.httpStatus ?? 400,
    };
  }
  const rec = error && typeof error === 'object' ? error : null;
  const isZod = Boolean(rec && (rec.name === 'ZodError' || Array.isArray(rec.issues)));
  const code = isZod
    ? 'INVALID_REQUEST'
    : rec && typeof rec.code === 'string' && rec.code.length > 0 && rec.code.length <= 100
      ? rec.code
      : 'INTERNAL_ERROR';
  const message = isZod
    ? 'Request does not match the protocol schema.'
    : error instanceof Error
      ? error.message
      : rec && typeof rec.message === 'string'
        ? rec.message
        : String(error);
  const explicitOutcome =
    explicitOutcomeHint === 'rejected' || explicitOutcomeHint === 'unknown'
      ? explicitOutcomeHint
      : rec && (rec.outcome === 'rejected' || rec.outcome === 'unknown')
        ? rec.outcome
        : undefined;
  const outcome =
    explicitOutcome ??
    (isZod || KNOWN_PRE_EXECUTION_REJECTION_CODES.has(code) ? 'rejected' : 'unknown');
  const httpStatus =
    code === 'AUTH_REQUIRED'
      ? 401
      : code === 'SCOPE_DENIED' || code === 'OPERATOR_PAUSED' || code === 'ORIGIN_DENIED'
        ? 403
        : code === 'NOT_FOUND'
          ? 404
          : code === 'PLUGIN_STOPPED'
            ? 503
            : 400;
  return { code, message, outcome, httpStatus };
}

export default async function activateOperatorPlugin(cn) {
  const stateDir = path.resolve(cn.dataDir, '..', '..');
  const appDataDir = path.resolve(cn.appDataDir ?? applicationDataDirectory());
  const syncAppDataEndpoint = insidePath(appDataDir, stateDir);

  const sqlitePath = path.join(cn.dataDir, 'operator.sqlite');
  const credentialsFile = path.join(cn.dataDir, 'credentials.operator.json');
  const endpointFile = path.join(cn.dataDir, 'operator-endpoint.json');
  const stateEndpointFile = path.join(stateDir, 'operator-endpoint.json');
  const appDataEndpointFile = path.join(appDataDir, 'operator-endpoint.json');

  const mcpStdioScript = path.join(cn.dir, 'mcp-stdio.mjs');
  const cliScript = path.join(cn.dir, 'cn.mjs');
  const skillPath = path.join(cn.dir, 'SKILL.md');
  const schemaGzPath = path.join(cn.dir, 'lib', 'rpc-schema.json.gz');
  const nodeCommand = path.basename(process.execPath).toLowerCase().startsWith('node')
    ? process.execPath
    : 'node';

  let db = null;
  let config = defaultStoredConfig();
  let initError = null;
  let disposed = false;

  let httpServer = null;
  let listeningPort = null;
  let publishedEndpoint = null;
  let cachedSchemaDoc = null;
  let memoryFallbackToken = null;
  const memoryFallbackActivity = [];

  /** @type {Map<string, { hashBytes: Uint8Array, dirty: boolean, summary: { id: string, name: string, prefix: string, is_default_local: boolean, created_at: string, last_used_at: string | null, revoked_at: string | null } }>} */
  const activeTokens = new Map();
  /** @type {Set<{ tokenId: string, close: (reasonCode: string) => void }>} */
  const activeStreams = new Set();
  /** @type {Set<(event: { source: string, project_id?: string, sequence: number, kind: string, payload: unknown, created_at: string }) => void>} */
  const liveEventSubscribers = new Set();
  const recentWebhookDispatches = new Map();
  const inFlightWebhooks = new Set();
  const swarmSnapshotDebounceTimers = new Map();
  const swarmWebhookLastStates = new Map();
  const closingAbort = new AbortController();

  let lastActivityEmitAt = 0;
  let activityEmitTimer = null;
  let statsFlushTimer = null;
  let statsDirty = false;

  function emitUpdated(reason = 'updated') {
    if (disposed) return;
    try {
      cn.emit('updated', { reason });
    } catch {
      // Never fail host execution if UI event emission throws.
    }
  }

  function emitActivityThrottled() {
    if (disposed) return;
    const now = Date.now();
    const elapsed = now - lastActivityEmitAt;
    if (elapsed >= ACTIVITY_EMIT_THROTTLE_MS) {
      if (activityEmitTimer) {
        clearTimeout(activityEmitTimer);
        activityEmitTimer = null;
      }
      lastActivityEmitAt = now;
      emitUpdated('activity');
      return;
    }
    if (!activityEmitTimer) {
      const waitMs = Math.max(50, ACTIVITY_EMIT_THROTTLE_MS - elapsed);
      activityEmitTimer = setTimeout(() => {
        activityEmitTimer = null;
        lastActivityEmitAt = Date.now();
        emitUpdated('activity');
      }, waitMs);
      activityEmitTimer.unref?.();
    }
  }

  function saveConfigToDb() {
    if (!db) return;
    db.prepare('INSERT OR REPLACE INTO config(id, json) VALUES(1, ?)').run(JSON.stringify(config));
  }

  function flushDirtyStatsNow() {
    if (statsFlushTimer) {
      clearTimeout(statsFlushTimer);
      statsFlushTimer = null;
    }
    if (!db) return;
    try {
      if (statsDirty) {
        saveConfigToDb();
        statsDirty = false;
      }
      for (const entry of activeTokens.values()) {
        if (entry.dirty) {
          db.prepare('UPDATE tokens SET last_used_at=? WHERE id=?').run(
            entry.summary.last_used_at,
            entry.summary.id,
          );
          entry.dirty = false;
        }
      }
    } catch {
      // Ignore background stats flush errors.
    }
  }

  function scheduleStatsFlush() {
    statsDirty = true;
    if (statsFlushTimer || disposed) return;
    statsFlushTimer = setTimeout(() => {
      statsFlushTimer = null;
      flushDirtyStatsNow();
    }, STATS_FLUSH_INTERVAL_MS);
    statsFlushTimer.unref?.();
  }

  function openStorage() {
    mkdirSync(cn.dataDir, { recursive: true, mode: 0o700 });
    const instance = new DatabaseSync(sqlitePath);
    try {
      instance.exec(`
        CREATE TABLE IF NOT EXISTS config(
          id INTEGER PRIMARY KEY,
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tokens(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          is_default_local INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          last_used_at TEXT,
          revoked_at TEXT
        );
        CREATE TABLE IF NOT EXISTS audit_log(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          token_id TEXT NOT NULL,
          token_name TEXT NOT NULL,
          channel TEXT NOT NULL,
          method TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          ok INTEGER NOT NULL DEFAULT 1,
          error_code TEXT,
          created_at TEXT NOT NULL
        );
      `);

      const row = instance.prepare('SELECT json FROM config WHERE id=1').get();
      const defaults = defaultStoredConfig();
      let saved = {};
      if (row && typeof row.json === 'string') {
        try {
          const parsed = JSON.parse(row.json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            saved = parsed;
          }
        } catch {
          saved = {};
        }
      }

      config = {
        enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
        preferred_port:
          typeof saved.preferred_port === 'number' &&
          Number.isInteger(saved.preferred_port) &&
          saved.preferred_port >= 0 &&
          saved.preferred_port <= 65535
            ? saved.preferred_port
            : defaults.preferred_port,
        webhook_enabled:
          typeof saved.webhook_enabled === 'boolean'
            ? saved.webhook_enabled
            : defaults.webhook_enabled,
        webhook_url: typeof saved.webhook_url === 'string' ? saved.webhook_url : defaults.webhook_url,
        webhook_secret:
          typeof saved.webhook_secret === 'string' ? saved.webhook_secret : defaults.webhook_secret,
        webhook_auth_header_name:
          typeof saved.webhook_auth_header_name === 'string' && saved.webhook_auth_header_name.trim()
            ? saved.webhook_auth_header_name.trim()
            : defaults.webhook_auth_header_name,
        webhook_auth_header_value:
          typeof saved.webhook_auth_header_value === 'string'
            ? saved.webhook_auth_header_value
            : defaults.webhook_auth_header_value,
        webhook_events: Array.isArray(saved.webhook_events)
          ? normalizeWebhookEventsList(saved.webhook_events)
          : defaults.webhook_events,
        webhook_last_delivery:
          saved.webhook_last_delivery && typeof saved.webhook_last_delivery === 'object'
            ? saved.webhook_last_delivery
            : null,
        stats_total_requests:
          typeof saved.stats_total_requests === 'number' && Number.isFinite(saved.stats_total_requests)
            ? Math.max(0, Math.floor(saved.stats_total_requests))
            : 0,
        stats_total_writes:
          typeof saved.stats_total_writes === 'number' && Number.isFinite(saved.stats_total_writes)
            ? Math.max(0, Math.floor(saved.stats_total_writes))
            : 0,
        stats_last_request_at:
          typeof saved.stats_last_request_at === 'string' ? saved.stats_last_request_at : null,
      };

      const rows = instance
        .prepare(
          'SELECT * FROM tokens WHERE revoked_at IS NULL ORDER BY is_default_local DESC, created_at DESC',
        )
        .all();
      db = instance;
      if (!row) {
        saveConfigToDb();
      }
      activeTokens.clear();
      for (const tokenRow of rows) {
        const id = String(tokenRow.id);
        const hex = String(tokenRow.token_hash);
        const hashBuf = Buffer.from(hex, 'hex');
        if (hashBuf.length !== 32) continue;
        activeTokens.set(id, {
          hashBytes: new Uint8Array(hashBuf),
          dirty: false,
          summary: {
            id,
            name: String(tokenRow.name),
            prefix: String(tokenRow.token_prefix),
            is_default_local: Number(tokenRow.is_default_local) === 1,
            created_at: String(tokenRow.created_at),
            last_used_at: tokenRow.last_used_at ? String(tokenRow.last_used_at) : null,
            revoked_at: null,
          },
        });
      }
    } catch (err) {
      db = null;
      try {
        instance.close();
      } catch {
        // Ignore close failure after init error.
      }
      throw err;
    }
  }

  function issueTokenInternal(name, isDefaultLocal) {
    const trimmedName =
      String(name ?? '').trim() || (isDefaultLocal ? 'Local Operator Bridge' : 'Grok Bot');
    const rawToken = generateOperatorToken();
    const { hex, bytes } = sha256Bytes(rawToken);
    const prefix = rawToken.slice(0, 12);
    const id = randomUUID();
    const nowIso = new Date().toISOString();

    if (db) {
      db.prepare(
        `INSERT INTO tokens(id, name, token_hash, token_prefix, is_default_local, created_at, last_used_at, revoked_at)
         VALUES(?, ?, ?, ?, ?, ?, NULL, NULL)`,
      ).run(id, trimmedName, hex, prefix, isDefaultLocal ? 1 : 0, nowIso);
    }

    const summary = {
      id,
      name: trimmedName,
      prefix,
      is_default_local: Boolean(isDefaultLocal),
      created_at: nowIso,
      last_used_at: null,
      revoked_at: null,
    };
    activeTokens.set(id, {
      hashBytes: bytes,
      dirty: false,
      summary,
    });
    if (isDefaultLocal) {
      memoryFallbackToken = rawToken;
    }
    return { ...summary, token: rawToken };
  }

  function closeStreamsMatching(predicate, reasonCode) {
    for (const entry of [...activeStreams]) {
      if (predicate(entry.tokenId)) {
        activeStreams.delete(entry);
        try {
          entry.close(reasonCode);
        } catch {
          // Ignore teardown errors on closing streams.
        }
      }
    }
  }

  function writeDiscoveryFiles() {
    if (!publishedEndpoint || !listeningPort) return;
    const payload = {
      endpoint: publishedEndpoint,
      port: listeningPort,
      mcp_http_url: `${publishedEndpoint}/api/v1/operator/mcp`,
      rpc_url: `${publishedEndpoint}/api/v1/rpc`,
      events_url: `${publishedEndpoint}/api/v1/events`,
      state_dir: stateDir,
      plugin_dir: cn.dir,
      data_dir: cn.dataDir,
      credentials_file: credentialsFile,
      node_command: nodeCommand,
      pid: process.pid,
      updated_at: new Date().toISOString(),
    };
    writeAtomicPrivateJson(endpointFile, payload);
    writeAtomicPrivateJson(stateEndpointFile, payload);
    if (syncAppDataEndpoint) {
      writeAtomicPrivateJson(appDataEndpointFile, payload);
    }
  }

  function unpublishDiscoveryFiles() {
    if (!publishedEndpoint) return;
    removeEndpointFileIfMatching(endpointFile, publishedEndpoint);
    removeEndpointFileIfMatching(stateEndpointFile, publishedEndpoint);
    if (syncAppDataEndpoint) {
      removeEndpointFileIfMatching(appDataEndpointFile, publishedEndpoint);
    }
  }

  function rotateLocalTokenInternal({ emitUpdate = true, strictPersist = false } = {}) {
    const nowIso = new Date().toISOString();
    if (db) {
      db.prepare(
        'UPDATE tokens SET revoked_at=? WHERE is_default_local=1 AND revoked_at IS NULL',
      ).run(nowIso);
    }
    const revokedIds = new Set();
    for (const [id, entry] of activeTokens) {
      if (entry.summary.is_default_local) {
        activeTokens.delete(id);
        revokedIds.add(id);
      }
    }
    const issued = issueTokenInternal('Local Operator Bridge', true);
    let persistError = null;
    try {
      writeAtomicPrivateJson(credentialsFile, {
        version: 1,
        token_id: issued.id,
        name: issued.name,
        token: issued.token,
        created_at: issued.created_at,
      });
      if (publishedEndpoint) {
        writeDiscoveryFiles();
      }
      initError = null;
    } catch (err) {
      persistError = err;
      initError = formatError(err);
    }
    if (revokedIds.size > 0) {
      closeStreamsMatching((tokenId) => revokedIds.has(tokenId), 'AUTH_REQUIRED');
    }
    if (emitUpdate) {
      emitUpdated('token_rotated');
    }
    if (strictPersist && persistError) {
      throw persistError;
    }
    return issued;
  }

  function readVerifiedLocalTokenFromDisk() {
    const localEntry = [...activeTokens.values()].find((entry) => entry.summary.is_default_local);
    if (!localEntry) return null;
    if (existsSync(credentialsFile)) {
      try {
        const parsed = JSON.parse(readFileSync(credentialsFile, 'utf8'));
        if (
          parsed &&
          parsed.token_id === localEntry.summary.id &&
          typeof parsed.token === 'string' &&
          parsed.token.startsWith('cn_op_')
        ) {
          const { bytes } = sha256Bytes(parsed.token);
          if (
            bytes.length === localEntry.hashBytes.length &&
            timingSafeEqual(bytes, localEntry.hashBytes)
          ) {
            return parsed.token;
          }
        }
      } catch {
        // Fall through.
      }
    }
    return memoryFallbackToken;
  }

  function ensureLocalDefaultToken() {
    if (readVerifiedLocalTokenFromDisk()) return;
    rotateLocalTokenInternal({ emitUpdate: false });
  }

  function listRecentActivity(limit = AUDIT_RING_LIMIT) {
    if (!db) {
      return memoryFallbackActivity.slice(0, limit);
    }
    try {
      const rows = db
        .prepare('SELECT * FROM audit_log ORDER BY seq DESC LIMIT ?')
        .all(Math.max(1, Math.min(AUDIT_RING_LIMIT, limit)));
      return rows.map((row) => ({
        id: String(row.seq),
        timestamp: String(row.created_at),
        token_id: String(row.token_id),
        token_name: String(row.token_name),
        channel: row.channel === 'MCP' ? 'MCP' : 'RPC',
        method: String(row.method),
        summary: String(row.summary ?? ''),
        ok: Number(row.ok) === 1,
        error_code: row.error_code ? String(row.error_code) : null,
      }));
    } catch {
      return memoryFallbackActivity.slice(0, limit);
    }
  }

  function recordWriteActivity(principal, channel, method, summary, ok, errorCode = null) {
    const nowIso = new Date().toISOString();
    config.stats_total_writes += 1;
    scheduleStatsFlush();

    if (!db) {
      memoryFallbackActivity.unshift({
        id: randomUUID(),
        timestamp: nowIso,
        token_id: principal.id,
        token_name: principal.name,
        channel,
        method,
        summary,
        ok,
        error_code: errorCode,
      });
      if (memoryFallbackActivity.length > AUDIT_RING_LIMIT) {
        memoryFallbackActivity.length = AUDIT_RING_LIMIT;
      }
      emitActivityThrottled();
      return;
    }

    try {
      const insertRes = db
        .prepare(
          `INSERT INTO audit_log(token_id, token_name, channel, method, summary, ok, error_code, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          principal.id,
          principal.name,
          channel,
          method,
          summary.slice(0, 500),
          ok ? 1 : 0,
          errorCode,
          nowIso,
        );
      const insertedSeq = Number(insertRes.lastInsertRowid);
      if (Number.isFinite(insertedSeq) && insertedSeq > AUDIT_RING_LIMIT) {
        db.prepare('DELETE FROM audit_log WHERE seq <= ?').run(insertedSeq - AUDIT_RING_LIMIT);
      }
    } catch {
      // Never allow audit insert failures to block owner operations.
    }
    emitActivityThrottled();
  }

  function getStatus() {
    const sortedTokens = [...activeTokens.values()]
      .map((entry) => ({ ...entry.summary }))
      .sort((a, b) => {
        if (a.is_default_local !== b.is_default_local) {
          return a.is_default_local ? -1 : 1;
        }
        return b.created_at.localeCompare(a.created_at);
      });
    const localDefault = sortedTokens.find((item) => item.is_default_local) ?? null;

    return {
      enabled: config.enabled,
      listening: Boolean(httpServer && listeningPort && publishedEndpoint),
      endpoint: publishedEndpoint,
      port: listeningPort,
      mcp_http_url: publishedEndpoint ? `${publishedEndpoint}/api/v1/operator/mcp` : null,
      rpc_url: publishedEndpoint ? `${publishedEndpoint}/api/v1/rpc` : null,
      events_url: publishedEndpoint ? `${publishedEndpoint}/api/v1/events` : null,
      plugin_dir: cn.dir,
      data_dir: cn.dataDir,
      node_command: nodeCommand,
      mcp_stdio_script: mcpStdioScript,
      cli_script: cliScript,
      skill_path: skillPath,
      endpoint_file: endpointFile,
      state_endpoint_file: stateEndpointFile,
      credentials_file: credentialsFile,
      init_error: initError,
      active_streams: activeStreams.size,
      default_token: localDefault
        ? {
            id: localDefault.id,
            name: localDefault.name,
            prefix: localDefault.prefix,
            created_at: localDefault.created_at,
            last_used_at: localDefault.last_used_at,
          }
        : null,
      tokens: sortedTokens,
      webhook: {
        enabled: config.webhook_enabled,
        url: config.webhook_url,
        has_secret: config.webhook_secret.length > 0,
        auth_header_name: config.webhook_auth_header_name || 'Authorization',
        has_auth_header_value: config.webhook_auth_header_value.length > 0,
        events: [...config.webhook_events],
        last_delivery: config.webhook_last_delivery ? { ...config.webhook_last_delivery } : null,
      },
      recent_activity: listRecentActivity(AUDIT_RING_LIMIT),
      stats: {
        total_requests: config.stats_total_requests,
        total_writes: config.stats_total_writes,
        last_request_at: config.stats_last_request_at,
      },
    };
  }

  function authenticateBearerToken(rawToken, { touchStats = false } = {}) {
    if (disposed) {
      return {
        ok: false,
        httpStatus: 503,
        error: {
          code: 'PLUGIN_STOPPED',
          message: 'Operator bridge plugin is stopping.',
        },
      };
    }
    const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!trimmed) {
      return {
        ok: false,
        httpStatus: 401,
        error: {
          code: 'AUTH_REQUIRED',
          message: 'Invalid or missing Operator Bearer token.',
        },
      };
    }
    const { bytes: incomingBytes } = sha256Bytes(trimmed);
    let matched = null;
    for (const entry of activeTokens.values()) {
      if (
        entry.hashBytes.length === incomingBytes.length &&
        timingSafeEqual(entry.hashBytes, incomingBytes)
      ) {
        matched = entry;
      }
    }
    if (!matched) {
      return {
        ok: false,
        httpStatus: 401,
        error: {
          code: 'AUTH_REQUIRED',
          message: 'Invalid or missing Operator Bearer token.',
        },
      };
    }
    if (!config.enabled) {
      return {
        ok: false,
        httpStatus: 403,
        error: {
          code: 'OPERATOR_PAUSED',
          message: 'Operator bridge is currently paused in Crossnode.',
        },
      };
    }

    if (touchStats) {
      const nowIso = new Date().toISOString();
      matched.summary.last_used_at = nowIso;
      matched.dirty = true;
      config.stats_total_requests += 1;
      config.stats_last_request_at = nowIso;
      scheduleStatsFlush();
    }

    return {
      ok: true,
      principal: {
        id: matched.summary.id,
        name: matched.summary.name,
        prefix: matched.summary.prefix,
        is_default_local: matched.summary.is_default_local,
      },
    };
  }

  function assertBearerTokenStillActive(rawToken, requestId = 'auth', signal = null) {
    if (disposed) {
      throw new OperatorRpcError(
        'PLUGIN_STOPPED',
        'Operator bridge plugin is stopping.',
        requestId,
        503,
        'rejected',
      );
    }
    if (signal?.aborted) {
      throw new OperatorRpcError(
        'CANCELLED',
        'Operator stream was aborted before dispatching RPC.',
        requestId,
        499,
        'rejected',
      );
    }
    const check = authenticateBearerToken(rawToken, { touchStats: false });
    if (!check.ok) {
      throw new OperatorRpcError(
        check.error.code,
        check.error.message,
        requestId,
        check.httpStatus,
        'rejected',
      );
    }
    return check.principal;
  }

  function isPrincipalActive(tokenId) {
    return !disposed && config.enabled && activeTokens.has(tokenId);
  }

  function trackStream(tokenId, closeFn) {
    if (!isPrincipalActive(tokenId)) {
      try {
        closeFn(disposed ? 'PLUGIN_STOPPED' : !config.enabled ? 'OPERATOR_PAUSED' : 'AUTH_REQUIRED');
      } catch {
        // Ignore immediate close errors.
      }
      return () => {};
    }
    const entry = { tokenId, close: closeFn };
    activeStreams.add(entry);
    return () => {
      activeStreams.delete(entry);
    };
  }

  async function loadRpcSchema() {
    if (cachedSchemaDoc) return cachedSchemaDoc;
    try {
      const caps = await cn.rpc('system.capabilities', {});
      if (
        caps &&
        typeof caps === 'object' &&
        caps.schema &&
        typeof caps.schema === 'object' &&
        caps.schema.procedures
      ) {
        cachedSchemaDoc = {
          api_version: caps.schema.api_version ?? '1',
          procedures: caps.schema.procedures,
        };
        return cachedSchemaDoc;
      }
    } catch {
      // Fall back to bundled rpc-schema.json.gz if live capabilities query fails.
    }
    const gzBytes = await readFile(schemaGzPath);
    const jsonText = gunzipSync(gzBytes).toString('utf8');
    const parsed = JSON.parse(jsonText);
    cachedSchemaDoc = {
      api_version: parsed.api_version ?? '1',
      procedures: parsed.procedures ?? {},
    };
    return cachedSchemaDoc;
  }

  async function invokeCoreRpc(principal, channel, method, params = {}, requestId = null) {
    const safeParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    const isWrite = !isOperatorReadOnlyRpc(method, safeParams);
    const hasExplicitReqId =
      typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(requestId);
    const effectiveReqId = hasExplicitReqId ? requestId : randomUUID();
    try {
      let data;
      if (hasExplicitReqId && typeof cn.backend?.invoke === 'function') {
        const env = await cn.backend.invoke({
          api_version: '1',
          request_id: effectiveReqId,
          method,
          params: safeParams,
        });
        data = env && typeof env === 'object' && 'data' in env ? env.data : env;
      } else {
        data = await cn.rpc(method, safeParams);
      }
      if (isWrite) {
        recordWriteActivity(
          principal,
          channel,
          method,
          summarizeOperatorActivity(method, safeParams),
          true,
          null,
        );
      }
      return data;
    } catch (error) {
      let outcomeHint;
      if (!isWrite) {
        outcomeHint = 'rejected';
      } else if (hasExplicitReqId && cn.backend?.db) {
        try {
          const row = cn.backend.db
            .prepare('SELECT status FROM management_requests WHERE request_id=?')
            .get(effectiveReqId);
          if (row?.status === 'rejected' || row?.status === 'completed') {
            outcomeHint = 'rejected';
          } else if (row?.status === 'accepted') {
            outcomeHint = 'unknown';
          }
        } catch {
          // Fall back to normalizeCoreRpcError classification if DB lookup fails.
        }
      }
      const normalized = normalizeCoreRpcError(error, outcomeHint);
      if (isWrite) {
        recordWriteActivity(
          principal,
          channel,
          method,
          summarizeOperatorActivity(method, safeParams),
          false,
          normalized.code,
        );
      }
      const wrapped = new Error(normalized.message);
      wrapped.code = normalized.code;
      wrapped.outcome = normalized.outcome;
      wrapped.httpStatus = normalized.httpStatus;
      throw wrapped;
    }
  }

  async function getCursorSafe(source, ids = {}) {
    try {
      const st = await cn.rpc('events.state', {
        source,
        ...(ids.projectId ? { project_id: ids.projectId } : {}),
        ...(ids.sessionId ? { session_id: ids.sessionId } : {}),
      });
      if (st && typeof st.last_sequence === 'number' && Number.isFinite(st.last_sequence)) {
        return Math.max(0, Math.floor(st.last_sequence));
      }
    } catch {
      // Ignore closed/missing target cursor read.
    }
    return 0;
  }

  async function waitForEventsInProcess(options, rawToken, streamSignal) {
    if (options.timeoutMs <= 0 || options.signal?.aborted || streamSignal?.aborted || disposed) {
      return 'timeout';
    }
    assertBearerTokenStillActive(rawToken, 'wait');

    let projectCursor =
      options.afterProjectSeq ??
      (options.projectId ? await getCursorSafe('project', { projectId: options.projectId }) : 0);
    let systemCursor = options.afterSystemSeq ?? (await getCursorSafe('system'));
    let sessionCursor =
      options.afterSessionSeq ??
      (options.sessionId ? await getCursorSafe('session', { sessionId: options.sessionId }) : 0);

    if (disposed || closingAbort.signal.aborted || options.signal?.aborted) {
      return 'timeout';
    }
    if (streamSignal?.aborted) {
      assertBearerTokenStillActive(rawToken, 'wait');
      return 'timeout';
    }

    return await new Promise((resolve, reject) => {
      let settled = false;
      let pumping = false;
      let pendingPump = false;

      const finish = (outcome, err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        clearInterval(catchupTimer);
        liveEventSubscribers.delete(onLiveEvent);
        options.signal?.removeEventListener('abort', onAbort);
        streamSignal?.removeEventListener('abort', onStreamAbort);
        closingAbort.signal.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(outcome);
      };

      const onAbort = () => finish('timeout');
      const onStreamAbort = () => {
        const check = authenticateBearerToken(rawToken, { touchStats: false });
        if (!check.ok) {
          finish(
            'timeout',
            new OperatorRpcError(
              check.error.code,
              check.error.message,
              'wait',
              check.httpStatus,
              'rejected',
            ),
          );
          return;
        }
        finish('timeout');
      };

      options.signal?.addEventListener('abort', onAbort, { once: true });
      streamSignal?.addEventListener('abort', onStreamAbort, { once: true });
      closingAbort.signal.addEventListener('abort', onAbort, { once: true });

      const timeoutTimer = setTimeout(() => finish('timeout'), options.timeoutMs);
      timeoutTimer.unref?.();

      const deliverCandidate = async (ev) => {
        if (settled) return false;
        const hit = await options.onEvent(ev);
        if (hit && !settled) {
          finish('matched');
          return true;
        }
        return false;
      };

      const pumpCatchup = async () => {
        if (settled) return;
        if (pumping) {
          pendingPump = true;
          return;
        }
        pumping = true;
        try {
          assertBearerTokenStillActive(rawToken, 'wait');
          if (options.projectId && !settled) {
            try {
              const page = await cn.rpc('events.list', {
                project_id: options.projectId,
                after: projectCursor,
                limit: 100,
              });
              const list = Array.isArray(page?.events) ? page.events : [];
              for (const raw of list) {
                const seq = typeof raw.sequence === 'number' ? raw.sequence : projectCursor + 1;
                if (seq <= projectCursor) continue;
                projectCursor = seq;
                const matched = await deliverCandidate({
                  source: 'project',
                  target: options.projectId,
                  sequence: seq,
                  kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
                  payload: raw.payload,
                  created_at:
                    typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
                });
                if (matched) return;
              }
            } catch {
              // Ignore closed project during catch-up.
            }
          }

          if (!settled) {
            try {
              const sysList = await cn.rpc('system.events', {
                after: systemCursor,
                limit: 100,
              });
              if (Array.isArray(sysList)) {
                for (const raw of sysList) {
                  const seq = typeof raw.sequence === 'number' ? raw.sequence : systemCursor + 1;
                  if (seq <= systemCursor) continue;
                  systemCursor = seq;
                  const matched = await deliverCandidate({
                    source: 'system',
                    sequence: seq,
                    kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
                    payload: raw.payload,
                    created_at:
                      typeof raw.created_at === 'string'
                        ? raw.created_at
                        : new Date().toISOString(),
                  });
                  if (matched) return;
                }
              }
            } catch {
              // Ignore transient system.events read failure.
            }
          }

          if (options.sessionId && !settled) {
            try {
              const sessList = await cn.rpc('sessions.events', {
                session_id: options.sessionId,
                after: sessionCursor,
                limit: 100,
              });
              if (Array.isArray(sessList)) {
                for (const raw of sessList) {
                  const seq = typeof raw.sequence === 'number' ? raw.sequence : sessionCursor + 1;
                  if (seq <= sessionCursor) continue;
                  sessionCursor = seq;
                  const matched = await deliverCandidate({
                    source: 'session',
                    target: options.sessionId,
                    sequence: seq,
                    kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
                    payload: raw.payload,
                    created_at:
                      typeof raw.created_at === 'string'
                        ? raw.created_at
                        : new Date().toISOString(),
                  });
                  if (matched) return;
                }
              }
            } catch {
              // Ignore closed session during catch-up.
            }
          }
        } catch (err) {
          finish('timeout', err);
        } finally {
          pumping = false;
          if (pendingPump && !settled) {
            pendingPump = false;
            void pumpCatchup();
          }
        }
      };

      const onLiveEvent = (event) => {
        if (settled) return;
        if (event.source === 'system') {
          if (typeof event.sequence === 'number' && event.sequence <= systemCursor) return;
          void pumpCatchup();
          return;
        }
        if (event.source === 'project' && options.projectId && event.project_id === options.projectId) {
          if (typeof event.sequence === 'number' && event.sequence <= projectCursor) return;
          void pumpCatchup();
        }
      };

      liveEventSubscribers.add(onLiveEvent);
      const catchupTimer = setInterval(() => {
        void pumpCatchup();
      }, 150);
      catchupTimer.unref?.();
      void pumpCatchup();
    });
  }

  async function handleSseEventsRoute(req, res, url, principal, sourceKind) {
    if (req.method !== 'GET') {
      sendJson(res, 405, {
        error: { code: 'METHOD_NOT_ALLOWED', message: 'SSE event streams require GET.' },
      });
      return;
    }

    const afterRaw = Number.parseInt(url.searchParams.get('after') ?? '0', 10);
    let cursor = Number.isFinite(afterRaw) && afterRaw >= 0 ? afterRaw : 0;
    const projectId = url.searchParams.get('project_id')?.trim() || '';
    const sessionId = url.searchParams.get('session_id')?.trim() || '';

    if (sourceKind === 'project' && !projectId) {
      sendJson(res, 400, {
        error: { code: 'INVALID_REQUEST', message: 'Query parameter "project_id" is required.' },
      });
      return;
    }
    if (sourceKind === 'session' && !sessionId) {
      sendJson(res, 400, {
        error: { code: 'INVALID_REQUEST', message: 'Query parameter "session_id" is required.' },
      });
      return;
    }

    const streamEventsParam = url.searchParams.get('stream_events')?.trim() || '';
    const sessionStreamEvents =
      streamEventsParam === 'all' || streamEventsParam === 'usage' ? streamEventsParam : undefined;
    const excludeSubagentsParam = url.searchParams.get('exclude_subagents')?.trim() || '';
    const sessionExcludeSubagents =
      excludeSubagentsParam === 'true' || excludeSubagentsParam === '1'
        ? true
        : excludeSubagentsParam === 'false' || excludeSubagentsParam === '0'
          ? false
          : undefined;

    let abortedBeforeStart = false;
    const onEarlyClose = () => {
      abortedBeforeStart = true;
    };
    req.once('close', onEarlyClose);
    res.once('close', onEarlyClose);

    let initialState;
    try {
      initialState = await cn.rpc('events.state', {
        source: sourceKind,
        ...(sourceKind === 'project' ? { project_id: projectId } : {}),
        ...(sourceKind === 'session' ? { session_id: sessionId } : {}),
      });
    } catch (error) {
      const normalized = normalizeCoreRpcError(error, 'rejected');
      sendJson(res, normalized.httpStatus, {
        error: { code: normalized.code, message: normalized.message },
      });
      return;
    } finally {
      req.off('close', onEarlyClose);
      res.off('close', onEarlyClose);
    }

    if (abortedBeforeStart || res.destroyed || res.writableEnded) {
      return;
    }
    const postAwaitAuth = authenticateBearerToken(parseBearerToken(req.headers.authorization), {
      touchStats: false,
    });
    if (!postAwaitAuth.ok || postAwaitAuth.principal.id !== principal.id) {
      sendJson(res, postAwaitAuth.ok ? 401 : postAwaitAuth.httpStatus, {
        error: postAwaitAuth.ok
          ? { code: 'AUTH_REQUIRED', message: 'Invalid or missing Operator Bearer token.' }
          : postAwaitAuth.error,
      });
      return;
    }

    let currentEpoch = String(initialState?.epoch ?? '');
    if (cursor > Number(initialState?.last_sequence ?? 0)) {
      cursor = Number(initialState?.last_sequence ?? 0);
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Crossnode-Event-Epoch': currentEpoch,
      'X-Crossnode-Event-Last': String(initialState?.last_sequence ?? 0),
    });
    res.write(': connected\n\n');

    let sseClosed = false;
    let pumping = false;
    let pendingPump = false;
    let pollTimer = null;
    let heartbeatTimer = null;
    const eventLabel =
      sourceKind === 'system'
        ? 'management'
        : sourceKind === 'session'
          ? 'session'
          : 'operation';

    let untrack = () => {};
    const closeSse = () => {
      if (sseClosed) return;
      sseClosed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      liveEventSubscribers.delete(onLiveEvent);
      untrack();
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    };

    const writeEventFrame = (raw) => {
      if (sseClosed || res.writableEnded || res.destroyed) return 'closed';
      const seq = typeof raw.sequence === 'number' ? raw.sequence : cursor + 1;
      if (seq <= cursor) return 'ok';
      cursor = seq;
      const ok = res.write(`id: ${seq}\nevent: ${eventLabel}\ndata: ${JSON.stringify(raw)}\n\n`);
      return ok ? 'ok' : 'backpressure';
    };

    const pump = async () => {
      if (sseClosed || res.writableEnded || res.destroyed) return;
      if (!isPrincipalActive(principal.id)) {
        closeSse();
        return;
      }
      if (pumping) {
        pendingPump = true;
        return;
      }
      pumping = true;
      try {
        while (!sseClosed && !res.writableEnded && !res.destroyed) {
          const latestState = await cn.rpc('events.state', {
            source: sourceKind,
            ...(sourceKind === 'project' ? { project_id: projectId } : {}),
            ...(sourceKind === 'session' ? { session_id: sessionId } : {}),
          });
          const latestEpoch = String(latestState?.epoch ?? '');
          const latestSeq = Number(latestState?.last_sequence ?? 0);
          if (latestEpoch !== currentEpoch || cursor > latestSeq) {
            currentEpoch = latestEpoch;
            cursor = 0;
            if (!sseClosed && !res.writableEnded && !res.destroyed) {
              res.write(
                `event: reset\ndata: ${JSON.stringify({ epoch: currentEpoch, last_sequence: latestSeq })}\n\n`,
              );
            }
          }
          if (cursor >= latestSeq) {
            break;
          }

          let batch = [];
          if (sourceKind === 'project') {
            const page = await cn.rpc('events.list', {
              project_id: projectId,
              after: cursor,
              limit: 100,
            });
            batch = Array.isArray(page?.events) ? page.events : [];
          } else if (sourceKind === 'system') {
            const list = await cn.rpc('system.events', { after: cursor, limit: 100 });
            batch = Array.isArray(list) ? list : [];
          } else {
            const list = await cn.rpc('sessions.events', {
              session_id: sessionId,
              after: cursor,
              limit: 100,
              ...(sessionStreamEvents ? { stream_events: sessionStreamEvents } : {}),
              ...(sessionExcludeSubagents !== undefined
                ? { exclude_subagents: sessionExcludeSubagents }
                : {}),
            });
            batch = Array.isArray(list) ? list : [];
          }
          for (const item of batch) {
            const frameState = writeEventFrame(item);
            if (frameState === 'closed') break;
            if (frameState === 'backpressure' && !sseClosed && !res.writableEnded && !res.destroyed) {
              await Promise.race([
                once(res, 'drain').catch(() => {}),
                once(res, 'close').catch(() => {}),
              ]);
            }
          }
          if (batch.length < 100) break;
        }
      } catch {
        closeSse();
      } finally {
        pumping = false;
        if (pendingPump && !sseClosed) {
          pendingPump = false;
          void pump();
        }
      }
    };

    const onLiveEvent = (event) => {
      if (sseClosed) return;
      if (sourceKind === 'system' && event.source === 'system') {
        if (typeof event.sequence === 'number' && event.sequence === cursor + 1 && !pumping) {
          writeEventFrame(event);
          return;
        }
        if (typeof event.sequence === 'number' && event.sequence > cursor) {
          void pump();
        }
        return;
      }
      if (
        sourceKind === 'project' &&
        event.source === 'project' &&
        event.project_id === projectId
      ) {
        if (typeof event.sequence === 'number' && event.sequence === cursor + 1 && !pumping) {
          writeEventFrame(event);
          return;
        }
        if (typeof event.sequence === 'number' && event.sequence > cursor) {
          void pump();
        }
      }
    };

    untrack = trackStream(principal.id, closeSse);
    if (sseClosed) return;

    liveEventSubscribers.add(onLiveEvent);
    pollTimer = setInterval(() => {
      void pump();
    }, 200);
    pollTimer.unref?.();
    heartbeatTimer = setInterval(() => {
      if (!isPrincipalActive(principal.id)) {
        closeSse();
        return;
      }
      if (!sseClosed && !res.writableEnded && !res.destroyed) {
        res.write(': heartbeat\n\n');
      }
    }, 15_000);
    heartbeatTimer.unref?.();

    res.on('close', closeSse);
    res.on('error', closeSse);
    void pump();
  }

  async function handleHttpRequest(req, res) {
    if (disposed) {
      sendJson(res, 503, {
        error: { code: 'PLUGIN_STOPPED', message: 'Operator bridge plugin is stopping.' },
      });
      return;
    }

    if (!isAllowedLoopbackOrigin(req.headers.origin)) {
      sendJson(res, 403, {
        error: {
          code: 'ORIGIN_DENIED',
          message: 'Cross-origin browser request denied.',
        },
      });
      return;
    }

    const rawToken = parseBearerToken(req.headers.authorization);
    const auth = authenticateBearerToken(rawToken, { touchStats: true });
    if (!auth.ok) {
      sendJson(res, auth.httpStatus, { error: auth.error });
      return;
    }
    const { principal } = auth;

    const base = publishedEndpoint ?? `http://127.0.0.1:${listeningPort ?? 80}`;
    const url = new URL(req.url ?? '/', base);
    const pathname = url.pathname;

    if (pathname === '/api/v1/operator/mcp' || pathname === '/mcp') {
      const streamAbort = new AbortController();
      const untrack = trackStream(principal.id, (reasonCode) => {
        streamAbort.abort();
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          if (reasonCode === 'PLUGIN_STOPPED') {
            sendJson(res, 503, {
              error: {
                code: 'PLUGIN_STOPPED',
                message: 'Operator bridge plugin is stopping.',
              },
            });
          } else if (reasonCode === 'OPERATOR_PAUSED') {
            sendJson(res, 403, {
              error: {
                code: 'OPERATOR_PAUSED',
                message: 'Operator bridge is currently paused in Crossnode.',
              },
            });
          } else {
            sendJson(res, 401, {
              error: {
                code: 'AUTH_REQUIRED',
                message: 'Invalid or missing Operator Bearer token.',
              },
            });
          }
        } else if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      });
      res.once('close', untrack);
      try {
        if (streamAbort.signal.aborted) return;
        await handleOperatorMcpHttpRequest(
          req,
          res,
          {
            endpoint: base,
            principal: { id: principal.id, name: principal.name },
            invoke: async (method, params, requestId) => {
              const verified = assertBearerTokenStillActive(
                rawToken,
                requestId ?? 'mcp',
                streamAbort.signal,
              );
              return await invokeCoreRpc(verified, 'MCP', method, params, requestId);
            },
            schema: () => loadRpcSchema(),
            waitForEvents: (opts) => waitForEventsInProcess(opts, rawToken, streamAbort.signal),
          },
          { signal: streamAbort.signal },
        );
      } finally {
        untrack();
      }
      return;
    }

    if (pathname === '/api/v1/rpc' || pathname === '/rpc') {
      if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
        sendJson(res, 405, {
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST JSON for /api/v1/rpc.' },
        });
        return;
      }
      let rawBody;
      try {
        rawBody = await readRequestBody(req, MAX_HTTP_BODY_BYTES);
      } catch (error) {
        const statusCode = error instanceof PayloadTooLargeError ? 413 : 400;
        sendJson(res, statusCode, {
          api_version: '1',
          request_id: 'invalid',
          ok: false,
          error: {
            code: statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST',
            message: error instanceof Error ? error.message : 'Failed to read request body.',
            outcome: 'rejected',
          },
        });
        return;
      }

      let body;
      try {
        body = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, {
          api_version: '1',
          request_id: 'invalid',
          ok: false,
          error: {
            code: 'INVALID_REQUEST',
            message: 'Invalid JSON request payload.',
            outcome: 'rejected',
          },
        });
        return;
      }

      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        body.api_version !== '1' ||
        typeof body.request_id !== 'string' ||
        !body.request_id.trim() ||
        body.request_id.length > 200 ||
        typeof body.method !== 'string' ||
        !body.method.trim() ||
        (body.params !== undefined &&
          (!body.params || typeof body.params !== 'object' || Array.isArray(body.params)))
      ) {
        const fallbackReqId =
          body && typeof body === 'object' && typeof body.request_id === 'string' && body.request_id
            ? body.request_id.slice(0, 200)
            : 'invalid';
        sendJson(res, 400, {
          api_version: '1',
          request_id: fallbackReqId,
          ok: false,
          error: {
            code: 'INVALID_REQUEST',
            message: 'Request does not match the protocol schema.',
            outcome: 'rejected',
          },
        });
        return;
      }

      const requestId = body.request_id;
      const method = body.method.trim();
      const params = body.params ?? {};

      try {
        const verified = assertBearerTokenStillActive(rawToken, requestId);
        const data = await invokeCoreRpc(verified, 'RPC', method, params, requestId);
        sendJson(res, 200, {
          api_version: '1',
          request_id: requestId,
          ok: true,
          data,
        });
      } catch (error) {
        const normalized = normalizeCoreRpcError(error);
        sendJson(res, normalized.httpStatus, {
          api_version: '1',
          request_id: requestId,
          ok: false,
          error: {
            code: normalized.code,
            message: normalized.message,
            outcome: normalized.outcome,
          },
        });
      }
      return;
    }

    if (pathname === '/api/v1/schema' || pathname === '/schema') {
      if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
        sendJson(res, 405, {
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET for /api/v1/schema.' },
        });
        return;
      }
      try {
        const schemaDoc = await loadRpcSchema();
        sendJson(res, 200, schemaDoc);
      } catch (error) {
        sendJson(res, 500, {
          error: { code: 'SCHEMA_LOAD_FAILED', message: formatError(error), outcome: 'rejected' },
        });
      }
      return;
    }

    if (pathname === '/api/v1/events' || pathname === '/events') {
      await handleSseEventsRoute(req, res, url, principal, 'project');
      return;
    }
    if (pathname === '/api/v1/system-events' || pathname === '/system-events') {
      await handleSseEventsRoute(req, res, url, principal, 'system');
      return;
    }
    if (pathname === '/api/v1/session-events' || pathname === '/session-events') {
      await handleSseEventsRoute(req, res, url, principal, 'session');
      return;
    }

    sendJson(res, 404, {
      error: {
        code: 'NOT_FOUND',
        message: `Unknown Crossnode Operator bridge route "${pathname}".`,
      },
    });
  }

  function bindServerOnPort(port) {
    return new Promise((resolve, reject) => {
      const srv = createServer((req, res) => {
        void handleHttpRequest(req, res).catch((err) => {
          sendJson(res, 500, {
            error: { code: 'INTERNAL_ERROR', message: formatError(err) },
          });
        });
      });
      const onError = (err) => {
        srv.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.off('error', onError);
        resolve(srv);
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(port, '127.0.0.1');
    });
  }

  async function startBridgeHttpServer() {
    let srv = null;
    if (config.preferred_port > 0) {
      try {
        srv = await bindServerOnPort(config.preferred_port);
      } catch {
        srv = null;
      }
    }
    if (!srv) {
      srv = await bindServerOnPort(0);
    }
    const addr = srv.address();
    if (!addr || typeof addr === 'string') {
      srv.close();
      throw new Error('Failed to bind local 127.0.0.1 TCP port for Operator bridge.');
    }
    httpServer = srv;
    listeningPort = addr.port;
    publishedEndpoint = `http://127.0.0.1:${addr.port}`;
    if (config.preferred_port <= 0) {
      config.preferred_port = addr.port;
      try {
        saveConfigToDb();
      } catch {
        // Non-fatal if preferred_port persistence fails.
      }
    }
    writeDiscoveryFiles();
  }

  function pruneWebhookDedupe(now) {
    for (const [key, ts] of recentWebhookDispatches) {
      if (now - ts >= DEDUPE_WINDOW_MS) {
        recentWebhookDispatches.delete(key);
      }
    }
  }

  async function deliverWebhook(eventKind, detail) {
    const url = config.webhook_url.trim();
    const startedAt = Date.now();
    const sentAtIso = new Date(startedAt).toISOString();
    const bodyObj = {
      event_type: eventKind,
      event_kind: eventKind,
      kind: detail.kind,
      project_id: detail.project_id,
      ...(detail.operation_id ? { operation_id: detail.operation_id } : {}),
      payload: detail.payload,
      created_at: detail.created_at,
      crossnode_endpoint: publishedEndpoint,
    };
    const rawBody = JSON.stringify(bodyObj);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'Crossnode-Operator-Webhook/1',
    };

    const authVal = config.webhook_auth_header_value;
    if (authVal) {
      const headerName = (config.webhook_auth_header_name || 'Authorization').trim() || 'Authorization';
      headers[headerName] =
        headerName.toLowerCase() === 'authorization' && !/\s/.test(authVal)
          ? `Bearer ${authVal}`
          : authVal;
    }

    if (config.webhook_secret) {
      const hmac = createHmac('sha256', config.webhook_secret).update(rawBody, 'utf8').digest('hex');
      headers['X-Crossnode-Signature'] = `sha256=${hmac}`;
    }

    let delivery;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.any([
          closingAbort.signal,
          AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        ]),
      });
      void response.body?.cancel().catch(() => {});
      delivery = {
        event_kind: eventKind,
        sent_at: sentAtIso,
        ok: response.ok,
        status_code: response.status,
        error: response.ok
          ? null
          : `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
      };
    } catch (err) {
      delivery = {
        event_kind: eventKind,
        sent_at: sentAtIso,
        ok: false,
        status_code: null,
        error: formatError(err),
      };
    }

    config.webhook_last_delivery = delivery;
    try {
      saveConfigToDb();
    } catch {
      // Ignore non-fatal delivery metadata write failure.
    }
    if (eventKind === 'test') {
      emitUpdated('webhook_delivery');
    } else {
      emitActivityThrottled();
    }
    return delivery;
  }

  function enqueueWebhookIfUnique(eventType, detail, dedupeKey) {
    if (disposed || !config.enabled || !config.webhook_enabled || !config.webhook_url.trim()) {
      return;
    }
    if (!config.webhook_events.includes(eventType)) {
      return;
    }
    const now = Date.now();
    pruneWebhookDedupe(now);
    const previousAt = recentWebhookDispatches.get(dedupeKey);
    if (previousAt !== undefined && now - previousAt < DEDUPE_WINDOW_MS) {
      return;
    }
    recentWebhookDispatches.set(dedupeKey, now);

    const task = deliverWebhook(eventType, detail).catch(() => {});
    inFlightWebhooks.add(task);
    void task.finally(() => inFlightWebhooks.delete(task));
  }

  function scheduleSwarmWebhookInspection(swarmId, fallbackProjectId) {
    if (!swarmId || disposed) return;
    const existingTimer = swarmSnapshotDebounceTimers.get(swarmId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      swarmSnapshotDebounceTimers.delete(swarmId);
      void inspectSwarmSnapshotForWebhooks(swarmId, fallbackProjectId);
    }, 120);
    timer.unref?.();
    swarmSnapshotDebounceTimers.set(swarmId, timer);
  }

  async function inspectSwarmSnapshotForWebhooks(swarmId, fallbackProjectId) {
    if (disposed || !config.enabled || !config.webhook_enabled || !config.webhook_url.trim()) {
      return;
    }
    const wantsSettled = config.webhook_events.includes('swarm_settled');
    const wantsAttention = config.webhook_events.includes('swarm_attention');
    if (!wantsSettled && !wantsAttention) return;

    let rawSnap;
    try {
      rawSnap = await cn.rpc('swarm.snapshot', {
        swarm_id: swarmId,
        recent_messages_limit: 5,
      });
    } catch {
      return;
    }
    if (disposed || !rawSnap || typeof rawSnap !== 'object' || !rawSnap.swarm) {
      return;
    }

    const normalizedSnap = {
      swarm: rawSnap.swarm,
      members: Array.isArray(rawSnap.members) ? rawSnap.members : [],
      landings: Array.isArray(rawSnap.landings) ? rawSnap.landings : [],
      active_loop_edges: Array.isArray(rawSnap.active_loop_edges) ? rawSnap.active_loop_edges : [],
      budget: rawSnap.budget && typeof rawSnap.budget === 'object' ? rawSnap.budget : null,
    };

    const resolvedProjectId =
      (typeof normalizedSnap.swarm.project_id === 'string' && normalizedSnap.swarm.project_id) ||
      fallbackProjectId ||
      null;
    const epoch = normalizedSnap.swarm.epoch ?? 1;
    const nowStandby = isSwarmRoundStandby(normalizedSnap);
    const nowBudgetExhausted = Boolean(
      normalizedSnap.budget?.exhausted ||
        normalizedSnap.swarm.attention_reason === 'EPOCH_WAKE_BUDGET_EXHAUSTED',
    );
    const heldLandings = normalizedSnap.landings
      .filter((l) => l && (l.status === 'held_for_user' || l.status === 'conflict'))
      .map((l) => `${l.id ?? l.landing_id ?? 'landing'}:${l.status}`)
      .sort()
      .join(',');
    const pausedLoops = normalizedSnap.active_loop_edges.filter((e) => e && e.paused).length;

    const prev = swarmWebhookLastStates.get(swarmId);
    const nextState = {
      standby: nowStandby,
      budgetExhausted: nowBudgetExhausted,
      heldLandings,
      pausedLoops,
      epoch,
    };
    swarmWebhookLastStates.set(swarmId, nextState);

    const nowIso = new Date().toISOString();
    if (wantsSettled && nowStandby && !prev?.standby) {
      enqueueWebhookIfUnique(
        'swarm_settled',
        {
          kind: 'swarm.round_settled',
          project_id: resolvedProjectId,
          operation_id: null,
          payload: {
            project_id: resolvedProjectId,
            swarm_id: swarmId,
            epoch,
            title: normalizedSnap.swarm.title ?? '',
          },
          created_at: nowIso,
        },
        `swarm_settled|${swarmId}|${epoch}|${normalizedSnap.swarm.updated_at ?? ''}`,
      );
    }

    if (wantsAttention) {
      if (nowBudgetExhausted && !prev?.budgetExhausted) {
        enqueueWebhookIfUnique(
          'swarm_attention',
          {
            kind: 'swarm.budget_exhausted',
            project_id: resolvedProjectId,
            operation_id: null,
            payload: {
              project_id: resolvedProjectId,
              swarm_id: swarmId,
              epoch,
              attention_reason: 'EPOCH_WAKE_BUDGET_EXHAUSTED',
            },
            created_at: nowIso,
          },
          `swarm_attention|budget_exhausted|${swarmId}|${epoch}`,
        );
      }
      if (heldLandings && heldLandings !== (prev?.heldLandings ?? '')) {
        enqueueWebhookIfUnique(
          'swarm_attention',
          {
            kind: 'swarm.landing.attention',
            project_id: resolvedProjectId,
            operation_id: null,
            payload: {
              project_id: resolvedProjectId,
              swarm_id: swarmId,
              epoch,
              held_landings: heldLandings,
            },
            created_at: nowIso,
          },
          `swarm_attention|held_landings|${swarmId}|${heldLandings}`,
        );
      }
      if (pausedLoops > (prev?.pausedLoops ?? 0)) {
        enqueueWebhookIfUnique(
          'swarm_attention',
          {
            kind: 'swarm.loop_paused',
            project_id: resolvedProjectId,
            operation_id: null,
            payload: {
              project_id: resolvedProjectId,
              swarm_id: swarmId,
              epoch,
              paused_loop_edges: pausedLoops,
            },
            created_at: nowIso,
          },
          `swarm_attention|loop_paused|${swarmId}|${epoch}|${pausedLoops}`,
        );
      }
    }

    if (normalizedSnap.swarm.status === 'shutdown' || normalizedSnap.swarm.status === 'cancelled') {
      swarmWebhookLastStates.delete(swarmId);
    }
  }

  function handleCrossnodeEvent(event) {
    if (disposed || !event) return;

    for (const subscriber of [...liveEventSubscribers]) {
      try {
        subscriber(event);
      } catch {
        // Isolate subscriber errors.
      }
    }

    if (!config.enabled || !config.webhook_enabled || !config.webhook_url.trim()) {
      return;
    }

    const payloadRecord =
      event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
        ? event.payload
        : null;
    const resolvedProjectId =
      event.project_id ??
      (typeof payloadRecord?.project_id === 'string' ? payloadRecord.project_id : null);

    if (isSwarmSnapshotTriggerEvent(event.kind)) {
      const swarmId =
        typeof payloadRecord?.swarm_id === 'string' ? payloadRecord.swarm_id.trim() : '';
      if (swarmId) {
        scheduleSwarmWebhookInspection(swarmId, resolvedProjectId);
      }
    }

    const eventType = classifyOperatorWebhookEvent(event);
    if (!eventType || !config.webhook_events.includes(eventType)) {
      return;
    }

    const resolvedOpId =
      (typeof event.operation_id === 'string' && event.operation_id) ||
      (typeof payloadRecord?.operation_id === 'string' && payloadRecord.operation_id) ||
      (typeof payloadRecord?.question_id === 'string' && payloadRecord.question_id) ||
      null;

    let dedupeKey;
    if ((eventType === 'question_asked' || eventType === 'approval_requested') && resolvedOpId) {
      dedupeKey = JSON.stringify([eventType, resolvedProjectId ?? '', resolvedOpId]);
    } else {
      let serializedPayload = '';
      try {
        serializedPayload = JSON.stringify(event.payload ?? null);
      } catch {
        serializedPayload = String(event.payload);
      }
      dedupeKey = `${eventType}|${event.kind}|${resolvedProjectId ?? ''}|${resolvedOpId ?? ''}|${serializedPayload}`;
    }

    enqueueWebhookIfUnique(
      eventType,
      {
        kind: event.kind,
        project_id: resolvedProjectId,
        operation_id: resolvedOpId,
        payload: event.payload,
        created_at:
          typeof event.created_at === 'string' ? event.created_at : new Date().toISOString(),
      },
      dedupeKey,
    );
  }

  async function disposePlugin() {
    if (disposed) return;
    disposed = true;
    flushDirtyStatsNow();
    activeTokens.clear();
    closingAbort.abort();

    if (activityEmitTimer) {
      clearTimeout(activityEmitTimer);
      activityEmitTimer = null;
    }
    if (statsFlushTimer) {
      clearTimeout(statsFlushTimer);
      statsFlushTimer = null;
    }
    for (const timer of swarmSnapshotDebounceTimers.values()) {
      clearTimeout(timer);
    }
    swarmSnapshotDebounceTimers.clear();
    swarmWebhookLastStates.clear();

    closeStreamsMatching(() => true, 'PLUGIN_STOPPED');
    liveEventSubscribers.clear();
    unpublishDiscoveryFiles();

    if (httpServer) {
      const srv = httpServer;
      httpServer = null;
      listeningPort = null;
      publishedEndpoint = null;
      await new Promise((resolve) => {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    if (inFlightWebhooks.size > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled([...inFlightWebhooks]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 100);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
      inFlightWebhooks.clear();
    }

    if (db) {
      try {
        db.close();
      } catch {
        // Ignore SQLite close errors during shutdown.
      }
      db = null;
    }
  }

  // Register disposal immediately so cancellation during async startup cleans up deterministically.
  cn.onDispose(disposePlugin);

  // Initialize storage, local token, and HTTP server without ever crashing Crossnode.
  try {
    openStorage();
    ensureLocalDefaultToken();
  } catch (err) {
    initError = formatError(err);
    if (activeTokens.size === 0) {
      const fallbackIssued = issueTokenInternal('Local Operator Bridge', true);
      try {
        writeAtomicPrivateJson(credentialsFile, {
          version: 1,
          token_id: fallbackIssued.id,
          name: fallbackIssued.name,
          token: fallbackIssued.token,
          created_at: fallbackIssued.created_at,
        });
      } catch {
        // Memory fallback token remains usable in-memory via reveal_local_token.
      }
    }
  }

  try {
    await startBridgeHttpServer();
  } catch (err) {
    initError = initError ? `${initError}; ${formatError(err)}` : formatError(err);
  }

  if (disposed) {
    await disposePlugin();
    return disposePlugin;
  }

  // Subscribe to all Crossnode events for instant in-process MCP waits, SSE streams, and Webhooks.
  cn.on('*', handleCrossnodeEvent);

  // Register all 9 UI RPC handlers matching client.js contract 1:1.
  cn.handle('status', () => getStatus());

  cn.handle('set_enabled', (params = {}) => {
    const nextEnabled = Boolean(params?.enabled);
    const wasEnabled = config.enabled;
    config.enabled = nextEnabled;
    try {
      saveConfigToDb();
    } catch (err) {
      initError = formatError(err);
    }
    if (wasEnabled && !nextEnabled) {
      closeStreamsMatching(() => true, 'OPERATOR_PAUSED');
    }
    emitUpdated('enabled_changed');
    return getStatus();
  });

  cn.handle('rotate_local_token', () => {
    const issued = rotateLocalTokenInternal({ emitUpdate: true, strictPersist: true });
    return {
      token: issued.token,
      status: getStatus(),
    };
  });

  cn.handle('create_token', (params = {}) => {
    const rawName = typeof params?.name === 'string' ? params.name : '';
    const issued = issueTokenInternal(rawName, false);
    emitUpdated('token_created');
    return {
      id: issued.id,
      name: issued.name,
      prefix: issued.prefix,
      token: issued.token,
      status: getStatus(),
    };
  });

  cn.handle('revoke_token', (params = {}) => {
    const id = typeof params?.id === 'string' ? params.id.trim() : '';
    if (!id) {
      throw new Error('Token id is required.');
    }
    const existing = activeTokens.get(id);
    const nowIso = new Date().toISOString();
    if (db) {
      db.prepare('UPDATE tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(
        nowIso,
        id,
      );
    }
    activeTokens.delete(id);
    if (existing?.summary.is_default_local) {
      memoryFallbackToken = null;
      if (existsSync(credentialsFile)) {
        try {
          const parsed = JSON.parse(readFileSync(credentialsFile, 'utf8'));
          if (parsed?.token_id === id) {
            rmSync(credentialsFile, { force: true });
          }
        } catch {
          // Ignore malformed credentials file on revoke.
        }
      }
    }
    closeStreamsMatching((tokenId) => tokenId === id, 'AUTH_REQUIRED');
    emitUpdated('token_revoked');
    return getStatus();
  });

  cn.handle('configure_webhook', (params = {}) => {
    const input = params && typeof params === 'object' ? params : {};
    const nextEnabled =
      typeof input.enabled === 'boolean' ? input.enabled : config.webhook_enabled;

    let nextUrl = config.webhook_url;
    if (typeof input.url === 'string') {
      nextUrl = input.url.trim();
      if (nextUrl.length > 0) {
        let parsedUrl;
        try {
          parsedUrl = new URL(nextUrl);
        } catch {
          throw new Error('Invalid Webhook URL. Please provide an http:// or https:// URL.');
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          throw new Error('Webhook URL must use http:// or https://.');
        }
      }
    }

    let nextHeaderName = config.webhook_auth_header_name || 'Authorization';
    if (typeof input.auth_header_name === 'string') {
      const trimmed = input.auth_header_name.trim();
      nextHeaderName = trimmed || 'Authorization';
      if (!VALID_HEADER_NAME_RE.test(nextHeaderName)) {
        throw new Error('Webhook auth header name contains invalid HTTP header characters.');
      }
    }

    let nextSecret = config.webhook_secret;
    if (input.clear_secret === true) {
      nextSecret = '';
    } else if (typeof input.secret === 'string' && input.secret.length > 0) {
      nextSecret = input.secret;
    }

    let nextAuthHeaderValue = config.webhook_auth_header_value;
    if (input.clear_auth_header_value === true) {
      nextAuthHeaderValue = '';
    } else if (
      typeof input.auth_header_value === 'string' &&
      input.auth_header_value.length > 0
    ) {
      nextAuthHeaderValue = input.auth_header_value;
    }

    const nextEvents =
      input.events !== undefined
        ? normalizeWebhookEventsList(input.events)
        : config.webhook_events;

    config = {
      ...config,
      webhook_enabled: nextEnabled,
      webhook_url: nextUrl,
      webhook_secret: nextSecret,
      webhook_auth_header_name: nextHeaderName,
      webhook_auth_header_value: nextAuthHeaderValue,
      webhook_events: nextEvents,
    };
    saveConfigToDb();
    emitUpdated('webhook_configured');
    return getStatus();
  });

  cn.handle('test_webhook', async () => {
    if (!config.webhook_url.trim()) {
      return {
        ok: false,
        status_code: null,
        error: 'Webhook URL is not configured.',
        status: getStatus(),
      };
    }
    const delivery = await deliverWebhook('test', {
      kind: 'operator.webhook.test',
      project_id: null,
      operation_id: null,
      payload: {
        message: 'Crossnode operator webhook test',
      },
      created_at: new Date().toISOString(),
    });
    return {
      ok: delivery.ok,
      status_code: delivery.status_code,
      error: delivery.error,
      status: getStatus(),
    };
  });

  cn.handle('clear_activity', () => {
    memoryFallbackActivity.length = 0;
    if (db) {
      db.prepare('DELETE FROM audit_log').run();
    }
    emitUpdated('activity_cleared');
    return getStatus();
  });

  cn.handle('reveal_local_token', () => ({
    token: readVerifiedLocalTokenFromDisk(),
  }));

  return disposePlugin;
}
