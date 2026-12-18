import { spawn } from 'node:child_process';
import os from 'node:os';
import { modelIdentifier } from '../../contracts/src/model-identifier.ts';
import {
  emptyModelCatalog,
  sortReasoningEfforts,
  type CatalogModel,
  type ModelCatalog,
} from './model-catalog.ts';
import { NativeLineBuffer } from './native-line-buffer.ts';
import { terminateOwned } from './owned-process.ts';
import { classifyPiText } from './pi-diagnostics.ts';
import { piAgentDirectory, resolvePiLaunchExecutable } from './pi-launch.ts';
import type { PiNativeConfig } from './pi-runtime.ts';
import { agentEnvironment } from './runtime-settings.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const DEFAULT_REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high'] as const;
const PI_THINKING_SET = new Set<string>(PI_THINKING_LEVELS);
const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

const capitalize = (id: string): string =>
  id.length > 0 ? id.slice(0, 1).toUpperCase() + id.slice(1) : id;

const cleanLabel = (value: unknown, fallback: string): string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 200 &&
  !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : fallback;

/** Normalize a Pi thinking level string (`off|minimal|low|medium|high|xhigh|max`). */
export function normalizePiThinkingLevel(level: string | null | undefined): string | null {
  if (!level) return null;
  const trimmed = level.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'disabled' || trimmed === 'none' || trimmed === 'off') return 'off';
  if (trimmed === 'min') return 'minimal';
  if (PI_THINKING_SET.has(trimmed)) return trimmed;
  return null;
}

/** Encode a Pi `(provider, modelId)` pair into a reversible Crossnode catalog model ID. */
export function formatPiModelId(provider: string, modelId: string): string {
  return `${provider.trim()}/${modelId.trim()}`;
}

/**
 * Parse a Crossnode Pi model identifier (`<provider>/<modelId>`, splitting ONLY at
 * the first `/` so model IDs containing `/` like `openrouter/anthropic/claude-sonnet-4`
 * stay intact).
 */
export function parsePiModelId(
  raw: string | null | undefined,
  defaultProvider?: string | null,
): { provider: string; modelId: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf('/');
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim();
    const modelId = trimmed.slice(slash + 1).trim();
    if (provider && modelId) return { provider, modelId };
  }
  const fallback = defaultProvider?.trim();
  if (fallback) return { provider: fallback, modelId: trimmed };
  return null;
}

function buildPiModelEntry(
  raw: ObjectValue,
  currentKey: string | null,
  currentLevels?: string[],
): CatalogModel | null {
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  const modelId = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!provider || !modelId) return null;
  const id = formatPiModelId(provider, modelId);
  if (!modelIdentifier.test(id)) return null;
  const isCurrent = currentKey === id;
  const reasoning = raw.reasoning === true;
  const rawLevels =
    isCurrent && currentLevels && currentLevels.length > 0
      ? currentLevels
      : reasoning
        ? [...DEFAULT_REASONING_LEVELS]
        : [];
  const efforts = sortReasoningEfforts(
    rawLevels
      .map((lv) => normalizePiThinkingLevel(lv))
      .filter((lv): lv is string => lv !== null)
      .map((lv) => ({ id: lv, name: lv === 'off' ? 'Off' : capitalize(lv) })),
  );
  const defaultEffort =
    efforts.find((e) => e.id === 'medium')?.id ??
    efforts.find((e) => e.id === 'high')?.id ??
    efforts[0]?.id ??
    null;
  const name = cleanLabel(raw.name, modelId);
  return {
    id,
    name: `${name} (${provider})`.slice(0, 200),
    reasoning_efforts: efforts,
    default_reasoning_effort: defaultEffort,
    is_default: isCurrent,
    ...(providerIdPattern.test(provider) ? { provider } : {}),
    ...(modelIdentifier.test(modelId) ? { resolved_model: modelId } : {}),
  };
}

/** Build a resident ModelCatalog from an already-initialized Pi runtime's cached state. */
export function buildPiResidentCatalog(
  nativeSession: Record<string, unknown>,
  fallbackModel?: string,
): ModelCatalog | null {
  const rawModels = Array.isArray(nativeSession.models) ? nativeSession.models : [];
  const state = record(nativeSession.state) ? nativeSession.state : {};
  const curModel = record(state.model) ? state.model : undefined;
  const curProvider = typeof curModel?.provider === 'string' ? curModel.provider.trim() : '';
  const curId = typeof curModel?.id === 'string' ? curModel.id.trim() : '';
  const currentKey =
    curProvider && curId && curProvider !== 'unknown' && curId !== 'unknown'
      ? formatPiModelId(curProvider, curId)
      : fallbackModel && modelIdentifier.test(fallbackModel)
        ? fallbackModel
        : null;
  const currentLevels = Array.isArray(nativeSession.thinkingLevels)
    ? (nativeSession.thinkingLevels as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;

  const models: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const item of rawModels) {
    if (!record(item)) continue;
    const entry = buildPiModelEntry(item, currentKey, currentLevels);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    models.push(entry);
    if (models.length >= 500) break;
  }
  if (models.length === 0) return null;

  const currentEffort = normalizePiThinkingLevel(
    typeof state.thinkingLevel === 'string' ? state.thinkingLevel : null,
  );
  return {
    provider: 'pi',
    models,
    current_model: currentKey && modelIdentifier.test(currentKey) ? currentKey : models[0]!.id,
    current_reasoning_effort: currentEffort,
    source: 'agent',
    reason: null,
    model_called: false,
    checked_at: new Date().toISOString(),
  };
}

/** Probe Pi's configured model catalog via `pi --mode rpc --no-session --offline` without calling any model. */
export async function readPiModelCatalog(
  options: {
    executable: string;
    executable_args?: string[];
    environment_keys?: string[];
    native_config?: PiNativeConfig | null;
    timeout_ms?: number;
  },
  signal?: AbortSignal,
): Promise<ModelCatalog> {
  try {
    signal?.throwIfAborted();
    const env = agentEnvironment(options.environment_keys ?? []);
    const launch = await resolvePiLaunchExecutable(
      options.executable,
      options.executable_args ?? [],
      env,
    );
    const args = [
      ...launch.executableArgs,
      '--mode',
      'rpc',
      '--no-session',
      '--no-approve',
      '--no-extensions',
      '--no-mcp',
      '--offline',
    ];
    const configuredAgentDir = piAgentDirectory(options.native_config, process.env);
    if (configuredAgentDir) {
      args.push('--agent-dir', configuredAgentDir);
    }

    const child = spawn(launch.executable, args, {
      cwd: os.tmpdir(),
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const timeoutMs = options.timeout_ms ?? 15_000;
    let stderrTail = '';
    const lineBuffer = new NativeLineBuffer();
    const pending = new Map<
      string,
      { resolve: (value: ObjectValue) => void; reject: (err: unknown) => void }
    >();
    let finished = false;

    const failAll = (err: unknown) => {
      if (finished) return;
      finished = true;
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    };

    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
    });
    child.once('error', (err) => failAll(err));
    child.once('close', () => failAll(new Error(stderrTail || 'Pi exited before answering')));

    child.stdout.on('data', (chunk: Buffer) => {
      lineBuffer.push(chunk);
      for (;;) {
        const line = lineBuffer.next();
        if (!line) break;
        if (line.bytes > MAX_FRAME_BYTES) {
          failAll(new Error('PI_FRAME_LIMIT'));
          return;
        }
        const raw = line.text.replace(/\r$/, '').trim();
        if (!raw) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        if (
          record(parsed) &&
          parsed.type === 'response' &&
          typeof parsed.id === 'string' &&
          pending.has(parsed.id)
        ) {
          const entry = pending.get(parsed.id)!;
          pending.delete(parsed.id);
          entry.resolve(parsed);
        }
      }
    });

    const timer = setTimeout(() => failAll(new Error('TIMEOUT')), timeoutMs);
    const onAbort = () => failAll(new Error('ABORTED'));
    signal?.addEventListener('abort', onAbort, { once: true });

    const rpc = (id: string, type: string): Promise<ObjectValue> =>
      new Promise((resolve, reject) => {
        if (finished) {
          reject(new Error('CLOSED'));
          return;
        }
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, type }) + '\n');
      });

    try {
      const [modelsRes, stateRes, levelsRes] = await Promise.all([
        rpc('cat-models', 'get_available_models'),
        rpc('cat-state', 'get_state'),
        rpc('cat-levels', 'get_available_thinking_levels').catch(() => ({})),
      ]);
      const modelsData = record(modelsRes.data) && Array.isArray(modelsRes.data.models)
        ? modelsRes.data.models
        : [];
      const stateData = record(stateRes.data) ? stateRes.data : {};
      const levelsData = record((levelsRes as ObjectValue).data) &&
        Array.isArray(((levelsRes as ObjectValue).data as ObjectValue).levels)
        ? (((levelsRes as ObjectValue).data as ObjectValue).levels as unknown[])
        : [];

      const resident = buildPiResidentCatalog({
        models: modelsData,
        state: stateData,
        thinkingLevels: levelsData,
      });
      if (resident) return resident;

      const classified = classifyPiText(stderrTail);
      return emptyModelCatalog('pi', classified ?? 'NO_MODELS_AVAILABLE');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        if (!child.stdin.destroyed) child.stdin.end();
      } catch {
        /* ignore */
      }
      await terminateOwned(child, { gracefulMs: 1000 }).catch(() => {});
    }
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    return emptyModelCatalog('pi', classifyPiText(msg) ?? 'MODEL_CATALOG_UNAVAILABLE');
  }
}
