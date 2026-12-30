import { randomUUID } from 'node:crypto';
import { requestErrorOutcome } from '../../contracts/src/request-outcome.ts';
import {
  normalizeOperatorEndpoint,
  resolveOperatorConnection,
  type OperatorDiscoveryOptions,
  type ResolvedOperatorConnection,
} from './discovery.ts';

export interface OperatorEvent {
  source: 'system' | 'project' | 'session';
  target?: string;
  sequence: number;
  kind: string;
  payload: unknown;
  created_at: string;
}

export interface OperatorWaitForEventsOptions {
  projectId?: string;
  sessionId?: string;
  afterProjectSeq?: number;
  afterSystemSeq?: number;
  afterSessionSeq?: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onEvent: (event: OperatorEvent) => boolean | Promise<boolean>;
}

export interface OperatorExecutor {
  endpoint: string;
  invokeRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    requestId?: string,
  ): Promise<T>;
  getSchema(): Promise<Record<string, unknown>>;
  waitForEvents?(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'>;
}

export interface OperatorInProcessContext {
  endpoint: string;
  principal?: { id: string; name: string };
  invoke: (
    method: string,
    params: Record<string, unknown>,
    requestId?: string,
  ) => Promise<unknown>;
  schema: () => unknown | Promise<unknown>;
  waitForEvents?: OperatorExecutor['waitForEvents'];
}

export class OperatorRpcError extends Error {
  readonly code: string;
  readonly requestId: string;
  readonly httpStatus: number | null;
  readonly outcome: 'rejected' | 'unknown';

  constructor(
    code: string,
    message: string,
    requestId: string,
    httpStatus: number | null = null,
    outcome: 'rejected' | 'unknown' = 'unknown',
    options?: { cause?: unknown },
  ) {
    if (options) {
      super(message, options);
    } else {
      super(message);
    }
    this.name = 'OperatorRpcError';
    this.code = code;
    this.requestId = requestId;
    this.httpStatus = httpStatus;
    this.outcome = outcome;
  }
}

export function newOperatorId(prefix = 'cn'): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'cn';
  return `${cleanPrefix}_${randomUUID()}`.slice(0, 100);
}

function isConnectionRefusedError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 4) return false;
  const rec = error as Record<string, unknown>;
  if (rec.code === 'ECONNREFUSED') return true;
  if (Array.isArray(rec.errors) && rec.errors.length > 0) {
    if (rec.errors.every((sub) => isConnectionRefusedError(sub, depth + 1))) {
      return true;
    }
  }
  if (rec.cause && isConnectionRefusedError(rec.cause, depth + 1)) {
    return true;
  }
  if (
    typeof rec.message === 'string' &&
    /\bECONNREFUSED\b/.test(rec.message) &&
    rec.code !== 'RPC_ERROR'
  ) {
    return true;
  }
  return false;
}

function extractErrorFields(value: unknown): {
  code?: string;
  message?: string;
  outcome?: 'rejected' | 'unknown';
} | null {
  if (!value || typeof value !== 'object') return null;
  const raw = (value as Record<string, unknown>).error;
  if (!raw || typeof raw !== 'object') return null;
  const err = raw as Record<string, unknown>;
  return {
    code:
      typeof err.code === 'string' && err.code.length > 0 && err.code.length <= 100
        ? err.code
        : undefined,
    message: typeof err.message === 'string' ? err.message.slice(0, 4000) : undefined,
    outcome: err.outcome === 'rejected' || err.outcome === 'unknown' ? err.outcome : undefined,
  };
}

function parseRpcEnvelope<T>(value: unknown, requestId: string, httpStatus: number): T {
  if (!value || typeof value !== 'object') {
    throw new OperatorRpcError(
      'INVALID_RESPONSE',
      'Crossnode did not return a JSON object envelope.',
      requestId,
      httpStatus,
      httpStatus === 401 || httpStatus === 403 ? 'rejected' : 'unknown',
    );
  }
  const envelope = value as Record<string, unknown>;
  if (httpStatus < 200 || httpStatus >= 300 || envelope.ok === false) {
    const err = extractErrorFields(value);
    const confirmedOutcome =
      (envelope.api_version === '1' &&
      envelope.request_id === requestId &&
      envelope.ok === false &&
      err?.code
        ? err.outcome
        : undefined) ?? err?.outcome;
    throw new OperatorRpcError(
      err?.code ??
        (httpStatus === 401
          ? 'AUTH_REQUIRED'
          : httpStatus === 403
            ? 'SCOPE_DENIED'
            : httpStatus === 404
              ? 'NOT_FOUND'
              : httpStatus >= 400
                ? 'HTTP_ERROR'
                : 'RPC_FAILED'),
      err?.message ?? `Crossnode RPC request failed (HTTP ${httpStatus}).`,
      requestId,
      httpStatus,
      confirmedOutcome ?? (httpStatus === 401 || httpStatus === 403 ? 'rejected' : 'unknown'),
    );
  }
  if (typeof envelope.ok !== 'boolean') {
    throw new OperatorRpcError(
      'INVALID_RESPONSE',
      'Crossnode response is missing boolean "ok" field.',
      requestId,
      httpStatus,
      'unknown',
    );
  }
  if (
    envelope.api_version !== '1' ||
    envelope.request_id !== requestId ||
    !Object.hasOwn(envelope, 'data')
  ) {
    throw new OperatorRpcError(
      'INVALID_RESPONSE',
      'Crossnode response envelope did not match api_version/request_id.',
      requestId,
      httpStatus,
      'unknown',
    );
  }
  return envelope.data as T;
}

export async function getEventSequenceCursor(
  executor: Pick<OperatorExecutor, 'invokeRpc'>,
  source: 'system' | 'project' | 'session',
  ids: { projectId?: string; sessionId?: string } = {},
): Promise<number> {
  try {
    const state = await executor.invokeRpc<{ last_sequence?: number }>('events.state', {
      source,
      ...(ids.projectId ? { project_id: ids.projectId } : {}),
      ...(ids.sessionId ? { session_id: ids.sessionId } : {}),
    });
    if (state && typeof state.last_sequence === 'number' && Number.isFinite(state.last_sequence)) {
      return Math.max(0, Math.floor(state.last_sequence));
    }
  } catch {
    // Tolerate partial/mock servers that do not implement events.state.
  }
  return 0;
}

/**
 * Lightweight polling fallback (250ms-400ms) for executors that do not expose live SSE streams
 * (e.g. in-process backend executors or minimal test doubles).
 */
export async function pollOperatorEvents(
  executor: Pick<OperatorExecutor, 'invokeRpc'>,
  options: OperatorWaitForEventsOptions,
  pollIntervalMs = 250,
): Promise<'matched' | 'timeout'> {
  if (options.timeoutMs <= 0 || options.signal?.aborted) return 'timeout';
  const deadline = Date.now() + options.timeoutMs;

  let projectCursor =
    options.afterProjectSeq ??
    (options.projectId
      ? await getEventSequenceCursor(executor, 'project', { projectId: options.projectId })
      : 0);
  let systemCursor =
    options.afterSystemSeq ?? (await getEventSequenceCursor(executor, 'system'));
  let sessionCursor =
    options.afterSessionSeq ??
    (options.sessionId
      ? await getEventSequenceCursor(executor, 'session', { sessionId: options.sessionId })
      : 0);

  while (Date.now() < deadline && !options.signal?.aborted) {
    if (options.projectId) {
      try {
        const page = await executor.invokeRpc<{ events?: Array<Record<string, unknown>> }>(
          'events.list',
          { project_id: options.projectId, after: projectCursor, limit: 100 },
        );
        const list = Array.isArray(page?.events) ? page.events : [];
        for (const raw of list) {
          const seq = typeof raw.sequence === 'number' ? raw.sequence : projectCursor + 1;
          if (seq > projectCursor) projectCursor = seq;
          const ev: OperatorEvent = {
            source: 'project',
            target: options.projectId,
            sequence: seq,
            kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
            payload: raw.payload,
            created_at:
              typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
          };
          if (await options.onEvent(ev)) return 'matched';
        }
      } catch {
        // Ignore transient or unsupported polling RPC in fallback loop.
      }
    }

    try {
      const sysEvents = await executor.invokeRpc<Array<Record<string, unknown>>>('system.events', {
        after: systemCursor,
        limit: 100,
      });
      if (Array.isArray(sysEvents)) {
        for (const raw of sysEvents) {
          const seq = typeof raw.sequence === 'number' ? raw.sequence : systemCursor + 1;
          if (seq > systemCursor) systemCursor = seq;
          const ev: OperatorEvent = {
            source: 'system',
            sequence: seq,
            kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
            payload: raw.payload,
            created_at:
              typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
          };
          if (await options.onEvent(ev)) return 'matched';
        }
      }
    } catch {
      // Ignore unsupported system.events in minimal mocks.
    }

    if (options.sessionId) {
      try {
        const sessEvents = await executor.invokeRpc<Array<Record<string, unknown>>>(
          'sessions.events',
          {
            session_id: options.sessionId,
            after: sessionCursor,
            limit: 100,
            stream_events: 'usage',
            exclude_subagents: true,
          },
        );
        if (Array.isArray(sessEvents)) {
          for (const raw of sessEvents) {
            const seq = typeof raw.sequence === 'number' ? raw.sequence : sessionCursor + 1;
            if (seq > sessionCursor) sessionCursor = seq;
            const ev: OperatorEvent = {
              source: 'session',
              target: options.sessionId,
              sequence: seq,
              kind: typeof raw.kind === 'string' ? raw.kind : 'unknown',
              payload: raw.payload,
              created_at:
                typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
            };
            if (await options.onEvent(ev)) return 'matched';
          }
        }
      } catch {
        // Ignore unsupported sessions.events in minimal mocks.
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0 || options.signal?.aborted) break;
    await new Promise<void>((resolve) => {
      const waitMs = Math.min(pollIntervalMs, Math.max(25, remaining));
      const timer = setTimeout(() => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, waitMs);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  return 'timeout';
}

export interface OperatorHttpClientOptions {
  endpoint: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export class OperatorHttpClient implements OperatorExecutor {
  readonly endpoint: string;
  private readonly token: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OperatorHttpClientOptions) {
    this.endpoint = normalizeOperatorEndpoint(options.endpoint);
    this.token = options.token.trim();
    this.apiBase = `${this.endpoint}/api/v1`;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  static async fromDiscovery(
    options: OperatorDiscoveryOptions = {},
    fetchImpl?: typeof fetch,
  ): Promise<{ client: OperatorHttpClient; connection: ResolvedOperatorConnection }> {
    const connection = await resolveOperatorConnection(options);
    const client = new OperatorHttpClient({
      endpoint: connection.endpoint,
      token: connection.token,
      fetchImpl,
    });
    return { client, connection };
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      'X-Crossnode-Control': '1',
      ...extra,
    };
  }

  async invokeRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    requestId?: string,
  ): Promise<T> {
    const reqId = requestId ?? newOperatorId('rpc');
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBase}/rpc`, {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          api_version: '1',
          request_id: reqId,
          method,
          params,
        }),
        redirect: 'error',
      });
    } catch (error) {
      throw new OperatorRpcError(
        'TRANSPORT_UNKNOWN',
        `Failed to reach Crossnode at ${this.endpoint} (${(error as Error).message}). ` +
          'Confirm Crossnode is running and External Takeover (设置 -> 外部接管) is enabled. ' +
          'For mutations, inspect current state or reuse request_id before retrying.',
        reqId,
        null,
        'unknown',
        { cause: error },
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OperatorRpcError(
        response.status === 401
          ? 'AUTH_REQUIRED'
          : response.status === 403
            ? 'SCOPE_DENIED'
            : 'INVALID_RESPONSE',
        `Crossnode returned non-JSON response (HTTP ${response.status}) for ${method}.`,
        reqId,
        response.status,
        response.status === 401 || response.status === 403 ? 'rejected' : 'unknown',
      );
    }

    return parseRpcEnvelope<T>(payload, reqId, response.status);
  }

  async getSchema(): Promise<Record<string, unknown>> {
    const reqId = newOperatorId('schema');
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBase}/schema`, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'application/json' }),
        redirect: 'error',
      });
    } catch (error) {
      throw new OperatorRpcError(
        'TRANSPORT_UNKNOWN',
        `Failed to fetch Crossnode RPC schema from ${this.endpoint}: ${(error as Error).message}`,
        reqId,
        null,
        'unknown',
        { cause: error },
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OperatorRpcError(
        'INVALID_RESPONSE',
        `Crossnode /api/v1/schema returned invalid JSON (HTTP ${response.status}).`,
        reqId,
        response.status,
        response.status === 401 || response.status === 403 ? 'rejected' : 'unknown',
      );
    }

    if (!response.ok) {
      const err = extractErrorFields(payload);
      throw new OperatorRpcError(
        err?.code ??
          (response.status === 401
            ? 'AUTH_REQUIRED'
            : response.status === 403
              ? 'SCOPE_DENIED'
              : 'HTTP_ERROR'),
        err?.message ?? `Failed to load RPC schema (HTTP ${response.status}).`,
        reqId,
        response.status,
        err?.outcome ?? (response.status === 401 || response.status === 403 ? 'rejected' : 'unknown'),
      );
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new OperatorRpcError(
        'INVALID_RESPONSE',
        'Crossnode /api/v1/schema did not return a JSON object.',
        reqId,
        response.status,
        'unknown',
      );
    }
    return payload as Record<string, unknown>;
  }

  private async consumeSseStream(
    pathWithQuery: string,
    source: OperatorEvent['source'],
    target: string | undefined,
    signal: AbortSignal,
    onFrame: (event: OperatorEvent) => Promise<void>,
  ): Promise<boolean> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBase}${pathWithQuery}`, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'text/event-stream' }),
        signal,
        redirect: 'error',
      });
    } catch {
      return false;
    }

    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
    ) {
      await response.body?.cancel().catch(() => {});
      return false;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        if (buffer.length > 2 * 1024 * 1024) {
          buffer = buffer.slice(-512 * 1024);
        }
        let boundaryIndex: number;
        while ((boundaryIndex = buffer.indexOf('\n\n')) >= 0) {
          const rawFrame = buffer.slice(0, boundaryIndex);
          buffer = buffer.slice(boundaryIndex + 2);
          let eventType = '';
          const dataLines: string[] = [];
          for (const line of rawFrame.split('\n')) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length === 0) {
            if (eventType === 'reset') {
              await onFrame({
                source,
                ...(target ? { target } : {}),
                sequence: 0,
                kind: 'stream.reset',
                payload: null,
                created_at: new Date().toISOString(),
              });
              if (signal.aborted) break;
            }
            continue;
          }
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
          } catch {
            if (eventType === 'reset') {
              await onFrame({
                source,
                ...(target ? { target } : {}),
                sequence: 0,
                kind: 'stream.reset',
                payload: null,
                created_at: new Date().toISOString(),
              });
              if (signal.aborted) break;
            }
            continue;
          }
          if (!parsed || typeof parsed !== 'object') {
            continue;
          }
          const kind =
            typeof parsed.kind === 'string'
              ? parsed.kind
              : eventType === 'reset'
                ? 'stream.reset'
                : 'unknown';
          const event: OperatorEvent = {
            source,
            ...(target ? { target } : {}),
            sequence: typeof parsed.sequence === 'number' ? parsed.sequence : 0,
            kind,
            payload: parsed.payload !== undefined ? parsed.payload : (parsed.details ?? null),
            created_at:
              typeof parsed.created_at === 'string'
                ? parsed.created_at
                : new Date().toISOString(),
          };
          await onFrame(event);
          if (signal.aborted) break;
        }
      }
      return true;
    } catch {
      return true;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async waitForEvents(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'> {
    if (options.timeoutMs <= 0 || options.signal?.aborted) return 'timeout';

    // Capture current cursors via events.state BEFORE subscribing to SSE so zero events
    // emitted during the subscription window can ever be missed.
    const [projectAfter, systemAfter, sessionAfter] = await Promise.all([
      options.projectId
        ? options.afterProjectSeq !== undefined
          ? Promise.resolve(options.afterProjectSeq)
          : getEventSequenceCursor(this, 'project', { projectId: options.projectId })
        : Promise.resolve(0),
      options.afterSystemSeq !== undefined
        ? Promise.resolve(options.afterSystemSeq)
        : getEventSequenceCursor(this, 'system'),
      options.sessionId
        ? options.afterSessionSeq !== undefined
          ? Promise.resolve(options.afterSessionSeq)
          : getEventSequenceCursor(this, 'session', { sessionId: options.sessionId })
        : Promise.resolve(0),
    ]);

    const controller = new AbortController();
    let matched = false;
    let timedOut = false;

    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs);

    let dispatchChain = Promise.resolve();
    let resolveMatch: (() => void) | null = null;
    const matchPromise = new Promise<void>((resolve) => {
      resolveMatch = resolve;
    });

    const handleFrame = (event: OperatorEvent): Promise<void> => {
      dispatchChain = dispatchChain.then(async () => {
        if (matched || controller.signal.aborted) return;
        const hit = await options.onEvent(event);
        if (hit && !matched) {
          matched = true;
          controller.abort();
          resolveMatch?.();
        }
      });
      return dispatchChain;
    };

    try {
      const streamSpecs: Array<{
        url: string;
        source: OperatorEvent['source'];
        target?: string;
      }> = [
        {
          url: `/system-events?after=${systemAfter}`,
          source: 'system',
        },
      ];
      if (options.projectId) {
        streamSpecs.push({
          url: `/events?project_id=${encodeURIComponent(options.projectId)}&after=${projectAfter}`,
          source: 'project',
          target: options.projectId,
        });
      }
      if (options.sessionId) {
        streamSpecs.push({
          url: `/session-events?session_id=${encodeURIComponent(options.sessionId)}&after=${sessionAfter}`,
          source: 'session',
          target: options.sessionId,
        });
      }

      const startMs = Date.now();
      const runners = streamSpecs.map((spec) =>
        this.consumeSseStream(spec.url, spec.source, spec.target, controller.signal, handleFrame),
      );

      const results = await Promise.race([
        matchPromise.then(() => null),
        Promise.all(runners),
      ]);

      if (matched) return 'matched';
      if (timedOut || options.signal?.aborted) return 'timeout';

      // If SSE streams ended early or were unavailable, fall back to fast polling for the remaining budget.
      if (Array.isArray(results)) {
        const remainingMs = options.timeoutMs - (Date.now() - startMs);
        if (remainingMs > 20 && !options.signal?.aborted) {
          return await pollOperatorEvents(this, {
            ...options,
            afterProjectSeq: projectAfter,
            afterSystemSeq: systemAfter,
            afterSessionSeq: sessionAfter,
            timeoutMs: remainingMs,
          });
        }
      }

      return matched ? 'matched' : 'timeout';
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
      controller.abort();
    }
  }
}

export { OperatorHttpClient as OperatorClient };

type CachedOperatorSnapshot = {
  client: OperatorHttpClient;
  connection: ResolvedOperatorConnection;
};

/**
 * Lazy-discovering OperatorExecutor: resolves `operator-endpoint.json` + `credentials.operator.json`
 * only when an RPC/schema/event call is actually made, and automatically refreshes discovery if
 * Crossnode restarts on a new port or rotates its local operator token.
 */
export class LazyOperatorClient implements OperatorExecutor {
  private readonly discoveryOptions: OperatorDiscoveryOptions;
  private readonly fetchImpl?: typeof fetch;
  private cached: CachedOperatorSnapshot | null = null;
  private inflightDiscovery: Promise<CachedOperatorSnapshot> | null = null;

  constructor(options: OperatorDiscoveryOptions = {}, fetchImpl?: typeof fetch) {
    this.discoveryOptions = options;
    this.fetchImpl = fetchImpl;
  }

  get endpoint(): string {
    return (
      this.cached?.client.endpoint ??
      this.discoveryOptions.endpoint ??
      process.env.CROSSNODE_OPERATOR_ENDPOINT ??
      'crossnode://auto-discovery'
    );
  }

  private async loadDiscovery(): Promise<CachedOperatorSnapshot> {
    if (!this.inflightDiscovery) {
      this.inflightDiscovery = OperatorHttpClient.fromDiscovery(
        this.discoveryOptions,
        this.fetchImpl,
      )
        .then((resolved) => {
          this.cached = resolved;
          return resolved;
        })
        .finally(() => {
          this.inflightDiscovery = null;
        });
    }
    return await this.inflightDiscovery;
  }

  private async ensureSnapshot(): Promise<CachedOperatorSnapshot> {
    if (this.cached) return this.cached;
    return await this.loadDiscovery();
  }

  private async refreshAfterFailure(
    failedClient: OperatorHttpClient,
  ): Promise<CachedOperatorSnapshot | null> {
    // If a concurrent request already refreshed `this.cached` away from `failedClient`, reuse it directly.
    if (this.cached && this.cached.client !== failedClient) {
      return this.cached;
    }
    return await this.loadDiscovery().catch(() => null);
  }

  private canRefreshDiscovery(error: unknown): boolean {
    if (error instanceof OperatorRpcError) {
      return (
        error.code === 'AUTH_REQUIRED' ||
        error.code === 'TRANSPORT_UNKNOWN' ||
        error.code === 'ECONNREFUSED'
      );
    }
    return isConnectionRefusedError(error);
  }

  async invokeRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    requestId?: string,
  ): Promise<T> {
    const reqId = requestId ?? newOperatorId('rpc');
    const initial = await this.ensureSnapshot();
    try {
      return await initial.client.invokeRpc<T>(method, params, reqId);
    } catch (error) {
      if (this.canRefreshDiscovery(error)) {
        const refreshed = await this.refreshAfterFailure(initial.client);
        if (refreshed) {
          const tokenChanged = refreshed.connection.token !== initial.connection.token;
          const endpointChanged = refreshed.connection.endpoint !== initial.connection.endpoint;
          const isRejectedAuth =
            error instanceof OperatorRpcError &&
            error.code === 'AUTH_REQUIRED' &&
            error.outcome === 'rejected';
          const isRefusedBeforeConnect =
            (error instanceof OperatorRpcError &&
              (error.code === 'ECONNREFUSED' ||
                (error.code === 'TRANSPORT_UNKNOWN' && isConnectionRefusedError(error)))) ||
            isConnectionRefusedError(error);

          // Safe single retry with the exact same requestId ONLY when rejected before execution (401 token rotation)
          // or refused before TCP connection was ever established (Crossnode restarted on a new port).
          if (
            (isRejectedAuth && (tokenChanged || endpointChanged)) ||
            (isRefusedBeforeConnect && endpointChanged)
          ) {
            return await refreshed.client.invokeRpc<T>(method, params, reqId);
          }
        }
      }
      throw error;
    }
  }

  async getSchema(): Promise<Record<string, unknown>> {
    const initial = await this.ensureSnapshot();
    try {
      return await initial.client.getSchema();
    } catch (error) {
      if (this.canRefreshDiscovery(error)) {
        const refreshed = await this.refreshAfterFailure(initial.client);
        if (
          refreshed &&
          (refreshed.connection.token !== initial.connection.token ||
            refreshed.connection.endpoint !== initial.connection.endpoint)
        ) {
          return await refreshed.client.getSchema();
        }
      }
      throw error;
    }
  }

  async waitForEvents(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'> {
    const snapshot = await this.ensureSnapshot();
    return await snapshot.client.waitForEvents(options);
  }
}

const KNOWN_PRE_EXECUTION_REJECTION_CODES = new Set([
  'AUTH_REQUIRED',
  'SCOPE_DENIED',
  'INVALID_REQUEST',
  'METHOD_NOT_FOUND',
  'PROJECT_CLOSED',
  'APPROVAL_REVALIDATION_REQUIRED',
  'VERSION_CONFLICT',
  'NOT_FOUND',
]);

function wrapInProcessRpcError(error: unknown, reqId: string): OperatorRpcError {
  if (error instanceof OperatorRpcError) return error;
  const rec = error && typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const code =
    rec && typeof rec.code === 'string' && rec.code.length > 0 && rec.code.length <= 100
      ? rec.code
      : 'RPC_ERROR';
  const message =
    error instanceof Error
      ? error.message
      : rec && typeof rec.message === 'string'
        ? rec.message
        : String(error);
  const httpStatus =
    rec && typeof rec.httpStatus === 'number'
      ? rec.httpStatus
      : code === 'AUTH_REQUIRED'
        ? 401
        : code === 'SCOPE_DENIED'
          ? 403
          : code === 'NOT_FOUND'
            ? 404
            : 400;
  const explicitOutcome =
    rec && (rec.outcome === 'rejected' || rec.outcome === 'unknown')
      ? rec.outcome
      : undefined;
  const trackedOutcome = requestErrorOutcome(error);
  const outcome: 'rejected' | 'unknown' =
    explicitOutcome ??
    (trackedOutcome === 'rejected' || KNOWN_PRE_EXECUTION_REJECTION_CODES.has(code)
      ? 'rejected'
      : 'unknown');
  return new OperatorRpcError(code, message, reqId, httpStatus, outcome, { cause: error });
}

export function createInProcessOperatorExecutor(ctx: OperatorInProcessContext): OperatorExecutor {
  const executor: OperatorExecutor = {
    endpoint: ctx.endpoint,
    async invokeRpc<T = unknown>(
      method: string,
      params: Record<string, unknown> = {},
      requestId?: string,
    ): Promise<T> {
      const reqId = requestId ?? newOperatorId('rpc');
      let raw: unknown;
      try {
        raw = await ctx.invoke(method, params, reqId);
      } catch (error) {
        throw wrapInProcessRpcError(error, reqId);
      }
      if (
        raw &&
        typeof raw === 'object' &&
        (raw as Record<string, unknown>).api_version === '1' &&
        typeof (raw as Record<string, unknown>).ok === 'boolean'
      ) {
        return parseRpcEnvelope<T>(raw, reqId, (raw as { ok: boolean }).ok ? 200 : 400);
      }
      return raw as T;
    },
    async getSchema(): Promise<Record<string, unknown>> {
      let raw: unknown;
      try {
        raw = await ctx.schema();
      } catch (error) {
        throw wrapInProcessRpcError(error, newOperatorId('schema'));
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {};
      }
      return raw as Record<string, unknown>;
    },
    async waitForEvents(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'> {
      if (ctx.waitForEvents) {
        return await ctx.waitForEvents(options);
      }
      return await pollOperatorEvents(executor, options);
    },
  };
  return executor;
}

export function toOperatorExecutor(
  target: OperatorExecutor | OperatorInProcessContext,
): OperatorExecutor {
  if ('invokeRpc' in target && typeof target.invokeRpc === 'function') {
    return target;
  }
  return createInProcessOperatorExecutor(target as OperatorInProcessContext);
}
