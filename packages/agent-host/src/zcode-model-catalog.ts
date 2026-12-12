import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { modelIdentifier } from '../../contracts/src/model-identifier.ts';
import {
  emptyModelCatalog,
  sortReasoningEfforts,
  type CatalogModel,
  type ModelCatalog,
} from './model-catalog.ts';
import { terminateOwned } from './owned-process.ts';
import { agentEnvironment } from './runtime-settings.ts';
import {
  buildZcodeAccountConfigOverlay,
  readZcodeBuiltinConfig,
  readZcodeCredentials,
  readZcodeProviderConfig,
  resolveZcodeLaunchExecutable,
  zcodeDataBaseDir,
  zcodeV2Dir,
  type ZcodeBuiltinConfig,
  type ZcodeCredentialsSnapshot,
  type ZcodeModelSelectionRef,
  type ZcodeProviderConfig,
} from './zcode-credentials.ts';
import { classifyZcodeRpcError, classifyZcodeText } from './zcode-diagnostics.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const effortIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const BLOCKED_EXECUTABLE_ARG_PATTERN =
  /^--(?:dangerously-skip-permissions|permission-mode|yolo|allow-dangerously-skip-permissions)(?:=|$)/i;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const DEFAULT_ZAI_PROVIDER_ID = 'account:zai-individual-coding-plan';
const DEFAULT_BIGMODEL_PROVIDER_ID = 'account:bigmodel-individual-coding-plan';
const ZCODE_PROVIDER = 'zcode' as ModelCatalog['provider'];

const cleanLabel = (value: unknown, fallback: string): string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 200 &&
  !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : fallback;

const cleanDescription = (value: unknown): string | undefined =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 2000 &&
  !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : undefined;

const capitalize = (id: string): string =>
  id.length > 0 ? id.slice(0, 1).toUpperCase() + id.slice(1) : id;

/** Normalize a ZCode reasoning level string into Crossnode's effort identifier format. */
export function normalizeZcodeReasoningLevel(level: string | null | undefined): string | null {
  if (!level) return null;
  const trimmed = level.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'off' || trimmed === 'none' || trimmed === 'disabled') return 'disabled';
  if (trimmed === 'minimal' || trimmed === 'min') return 'low';
  if (effortIdPattern.test(trimmed)) return trimmed;
  return null;
}

/** Encode a ZCode `(providerId, modelId)` pair into a Crossnode catalog model ID. */
export function formatZcodeModelId(providerId: string, modelId: string): string {
  return `${providerId.trim()}/${modelId.trim()}`;
}

/**
 * Parse a Crossnode ZCode model identifier (`<providerId>/<modelId>` or bare `<modelId>`)
 * into a ZCode `{ providerId, modelId }` reference.
 */
export function parseZcodeModelId(
  raw: string | null | undefined,
  defaultProviderId?: string | null,
): { providerId: string; modelId: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf('/');
  if (slash > 0 && slash < trimmed.length - 1) {
    const providerId = trimmed.slice(0, slash).trim();
    const modelId = trimmed.slice(slash + 1).trim();
    if (providerId && modelId) {
      return { providerId, modelId };
    }
  }
  const fallbackProvider = defaultProviderId?.trim();
  if (fallbackProvider) {
    return { providerId: fallbackProvider, modelId: trimmed };
  }
  return null;
}

function resolveDefaultEffort(
  efforts: readonly { id: string; name: string }[],
  candidate?: string | null,
): string | null {
  const normalized = normalizeZcodeReasoningLevel(candidate);
  if (normalized && efforts.some((entry) => entry.id === normalized)) {
    return normalized;
  }
  if (!efforts.length) return null;
  return (
    efforts.find((entry) => entry.id === 'high')?.id ??
    efforts.find((entry) => entry.id === 'medium')?.id ??
    efforts[Math.floor(efforts.length / 2)]!.id
  );
}

function parseReasoningEfforts(raw: unknown): {
  efforts: Array<{ id: string; name: string }>;
  defaultEffort: string | null;
} {
  if (!record(raw)) return { efforts: [], defaultEffort: null };
  const rawLevels = Array.isArray(raw.levels)
    ? raw.levels
    : Array.isArray(raw.available)
      ? raw.available
      : [];
  const seen = new Set<string>();
  const efforts: Array<{ id: string; name: string }> = [];
  for (const item of rawLevels.slice(0, 20)) {
    let rawId: string | undefined;
    let label: string | undefined;
    if (typeof item === 'string') {
      rawId = item;
    } else if (record(item)) {
      rawId =
        typeof item.value === 'string'
          ? item.value
          : typeof item.id === 'string'
            ? item.id
            : undefined;
      label =
        typeof item.label === 'string'
          ? item.label
          : typeof item.name === 'string'
            ? item.name
            : undefined;
    }
    const id = normalizeZcodeReasoningLevel(rawId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    efforts.push({ id, name: cleanLabel(label, capitalize(id)) });
  }
  const candidateDefault =
    typeof raw.defaultLevel === 'string'
      ? raw.defaultLevel
      : typeof raw.current === 'string'
        ? raw.current
        : null;
  const sorted = sortReasoningEfforts(efforts);
  return {
    efforts: sorted,
    defaultEffort: resolveDefaultEffort(sorted, candidateDefault),
  };
}

function formatContextDescription(
  providerLabel: string | undefined,
  contextWindow: number | undefined,
  extraDescription?: string,
): string | undefined {
  const parts: string[] = [];
  if (providerLabel) parts.push(providerLabel);
  if (typeof contextWindow === 'number' && contextWindow > 0) {
    const k = Math.round(contextWindow / 1000);
    parts.push(`${k}K context`);
  }
  if (extraDescription && !parts.includes(extraDescription)) {
    parts.push(extraDescription);
  }
  return cleanDescription(parts.join(' - '));
}

function parseSelectionRef(value: unknown): ZcodeModelSelectionRef | null {
  if (!record(value)) return null;
  const providerId = typeof value.providerId === 'string' ? value.providerId.trim() : '';
  const modelId = typeof value.modelId === 'string' ? value.modelId.trim() : '';
  if (!providerId || !modelId) return null;
  const reasoningLevel =
    record(value.options) && typeof value.options.reasoningLevel === 'string'
      ? value.options.reasoningLevel.trim()
      : undefined;
  return {
    providerId,
    modelId,
    ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
  };
}

function catalogFromAvailableModelOptions(
  availableRaw: unknown,
  currentSelectionRaw: unknown,
  thoughtLevelStateRaw: unknown,
  source: ModelCatalog['source'],
  signedIn?: boolean,
): ModelCatalog {
  const currentRef = parseSelectionRef(currentSelectionRaw);
  const currentId = currentRef ? formatZcodeModelId(currentRef.providerId, currentRef.modelId) : null;
  const sessionReasoning = parseReasoningEfforts(thoughtLevelStateRaw);
  const sessionCurrentEffort =
    record(thoughtLevelStateRaw) && typeof thoughtLevelStateRaw.current === 'string'
      ? normalizeZcodeReasoningLevel(thoughtLevelStateRaw.current)
      : currentRef?.options?.reasoningLevel
        ? normalizeZcodeReasoningLevel(currentRef.options.reasoningLevel)
        : null;

  const models: CatalogModel[] = [];
  const seen = new Set<string>();
  const rows = Array.isArray(availableRaw) ? availableRaw : [];

  for (const row of rows.slice(0, 500)) {
    if (!record(row)) continue;
    const ref = parseSelectionRef(row.ref);
    if (!ref) continue;
    if (typeof row.disabledReason === 'string' && row.disabledReason.trim()) continue;

    const fullId = formatZcodeModelId(ref.providerId, ref.modelId);
    if (!modelIdentifier.test(fullId) || seen.has(fullId)) continue;
    seen.add(fullId);

    const parsedReasoning = parseReasoningEfforts(row.reasoning);
    const efforts =
      parsedReasoning.efforts.length > 0
        ? parsedReasoning.efforts
        : fullId === currentId
          ? sessionReasoning.efforts
          : [];
    const defaultEffort = resolveDefaultEffort(
      efforts,
      parsedReasoning.defaultEffort ?? (fullId === currentId ? sessionCurrentEffort : null),
    );
    const providerLabel = cleanLabel(row.providerLabel, '');
    const contextWindow =
      typeof row.contextWindow === 'number' && row.contextWindow > 0
        ? row.contextWindow
        : undefined;
    const description = formatContextDescription(
      providerLabel || undefined,
      contextWindow,
      cleanDescription(row.description),
    );

    models.push({
      id: fullId,
      name: cleanLabel(row.label, ref.modelId),
      reasoning_efforts: efforts,
      default_reasoning_effort: defaultEffort,
      is_default: currentId ? fullId === currentId : models.length === 0,
      ...(providerIdPattern.test(ref.providerId) ? { provider: ref.providerId } : {}),
      ...(modelIdentifier.test(ref.modelId) ? { resolved_model: ref.modelId } : {}),
      ...(description ? { description } : {}),
    });
  }

  if (models.length === 0) {
    return emptyModelCatalog(ZCODE_PROVIDER, 'MODEL_CATALOG_UNAVAILABLE');
  }
  if (!models.some((model) => model.is_default)) {
    models[0]!.is_default = true;
  }

  const active =
    (currentId ? models.find((model) => model.id === currentId) : undefined) ??
    models.find((model) => model.is_default) ??
    models[0]!;
  const currentEffort = resolveDefaultEffort(
    active.reasoning_efforts,
    sessionCurrentEffort ?? active.default_reasoning_effort,
  );

  return {
    provider: ZCODE_PROVIDER,
    models,
    current_model: active.id,
    current_reasoning_effort: currentEffort,
    ...(active.provider ? { current_model_provider: active.provider } : {}),
    source,
    reason: null,
    model_called: false,
    checked_at: new Date().toISOString(),
    ...(typeof signedIn === 'boolean' ? { account: { signed_in: signedIn } } : {}),
  };
}

/** Build a resident ModelCatalog from a live ZCode runtime's `nativeSession` snapshot. */
export function buildZcodeResidentCatalog(
  nativeSession: Record<string, unknown> | undefined,
): ModelCatalog | null {
  if (!nativeSession) return null;
  const settings = record(nativeSession.settings) ? nativeSession.settings : nativeSession;
  const modelState = record(settings.model) ? settings.model : {};
  const available = modelState.available ?? nativeSession.availableModels;
  const current = modelState.current ?? nativeSession.currentModel;
  const thoughtLevel = settings.thoughtLevel ?? nativeSession.thoughtLevel;
  const catalog = catalogFromAvailableModelOptions(available, current, thoughtLevel, 'agent', true);
  return catalog.models.length > 0 ? catalog : null;
}

function buildLocalConfigCatalog(
  builtin: ZcodeBuiltinConfig | null,
  providerConfig: ZcodeProviderConfig,
  creds: ZcodeCredentialsSnapshot,
  signedIn: boolean,
  reason: string | null = null,
): ModelCatalog {
  const models: CatalogModel[] = [];
  const seen = new Set<string>();

  const defaultSel = providerConfig.defaultModelSelection;
  const defaultFullId = defaultSel
    ? formatZcodeModelId(defaultSel.providerId, defaultSel.modelId)
    : null;

  const preferredAccountProviderId =
    creds.activeProvider === 'bigmodel'
      ? DEFAULT_BIGMODEL_PROVIDER_ID
      : DEFAULT_ZAI_PROVIDER_ID;

  const pushModel = (
    providerId: string,
    providerName: string,
    modelId: string,
    overrideName?: string,
  ) => {
    const fullId = formatZcodeModelId(providerId, modelId);
    if (!modelIdentifier.test(fullId) || seen.has(fullId)) return;
    seen.add(fullId);

    const rule = builtin?.modelConfigRules[modelId];
    const efforts = sortReasoningEfforts(
      (rule?.reasoningLevels ?? [])
        .map((entry) => {
          const id = normalizeZcodeReasoningLevel(entry.value);
          return id ? { id, name: cleanLabel(entry.label, capitalize(id)) } : null;
        })
        .filter((entry): entry is { id: string; name: string } => entry !== null),
    );
    const defaultEffort = resolveDefaultEffort(efforts, rule?.defaultReasoningLevel);
    const description = formatContextDescription(providerName, rule?.contextWindow);

    models.push({
      id: fullId,
      name: cleanLabel(overrideName ?? rule?.displayName, modelId),
      reasoning_efforts: efforts,
      default_reasoning_effort: defaultEffort,
      is_default: defaultFullId ? fullId === defaultFullId : false,
      ...(providerIdPattern.test(providerId) ? { provider: providerId } : {}),
      ...(modelIdentifier.test(modelId) ? { resolved_model: modelId } : {}),
      ...(description ? { description } : {}),
    });
  };

  // 1. Add models from entitled Coding Plan account providers (or active/default account provider as fallback).
  if (builtin) {
    const enabledByProvider = new Map<string, string[]>();
    for (const rule of builtin.builtinProviderModelRules) {
      if (!rule.enabled) continue;
      const list = enabledByProvider.get(rule.providerId) ?? [];
      list.push(rule.modelId);
      enabledByProvider.set(rule.providerId, list);
    }

    const codingPlanProviders = builtin.providerRules.filter(
      (entry) =>
        entry.access?.type === 'zhipu-account' &&
        entry.access.mode === 'individual-coding-plan',
    );
    const entitledProviders = codingPlanProviders.filter(
      (entry) =>
        Boolean(creds.codingPlanKeys[entry.providerId]?.apiKey) ||
        (entry.access?.accountType === 'zai' && Boolean(creds.oauthAccessTokens.zai)) ||
        (entry.access?.accountType === 'bigmodel' && Boolean(creds.oauthAccessTokens.bigmodel)),
    );

    const selectedBuiltinProviders =
      entitledProviders.length > 0
        ? entitledProviders
        : codingPlanProviders.filter((entry) => entry.providerId === preferredAccountProviderId);
    const orderedBuiltinProviders = [...selectedBuiltinProviders].sort((a, b) => {
      if (a.providerId === preferredAccountProviderId) return -1;
      if (b.providerId === preferredAccountProviderId) return 1;
      return 0;
    });

    for (const provider of orderedBuiltinProviders) {
      const modelIds = [
        ...new Set([
          ...provider.builtinModelIds,
          ...(enabledByProvider.get(provider.providerId) ?? []),
        ]),
      ];
      for (const modelId of modelIds) {
        pushModel(provider.providerId, provider.providerName, modelId);
      }
    }
  }

  // 2. Add personal BYOK providers/models from `provider_config.json`.
  const personalProviderNames = new Map<string, string>();
  for (const rule of providerConfig.providerRules) {
    const providerId = typeof rule.providerId === 'string' ? rule.providerId.trim() : '';
    if (!providerId) continue;
    const providerName =
      typeof rule.providerName === 'string' && rule.providerName.trim()
        ? rule.providerName.trim()
        : providerId;
    personalProviderNames.set(providerId, providerName);
    const cfg = record(rule.config) ? rule.config : {};
    if (Array.isArray(cfg.builtinModelIds)) {
      for (const modelId of cfg.builtinModelIds) {
        if (typeof modelId === 'string' && modelId.trim()) {
          pushModel(providerId, providerName, modelId.trim());
        }
      }
    }
  }
  for (const rule of [...providerConfig.providerModelRules, ...providerConfig.manualProviderModelRules]) {
    const providerId = typeof rule.providerId === 'string' ? rule.providerId.trim() : '';
    const modelId = typeof rule.modelId === 'string' ? rule.modelId.trim() : '';
    if (!providerId || !modelId) continue;
    const cfg = record(rule.config) ? rule.config : {};
    if (cfg.enabled === false) continue;
    const providerName = personalProviderNames.get(providerId) ?? providerId;
    const displayName = typeof cfg.displayName === 'string' ? cfg.displayName : undefined;
    pushModel(providerId, providerName, modelId, displayName);
  }

  // 3. Static safety fallback when neither builtin nor personal files could be read.
  if (models.length === 0) {
    const fallbackEfforts = [
      { id: 'disabled', name: 'Disabled' },
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ];
    for (const modelId of ['GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash']) {
      models.push({
        id: formatZcodeModelId(preferredAccountProviderId, modelId),
        name: modelId,
        reasoning_efforts: fallbackEfforts.map((entry) => ({ ...entry })),
        default_reasoning_effort: 'high',
        is_default: models.length === 0,
        provider: preferredAccountProviderId,
        resolved_model: modelId,
      });
    }
  }

  if (!models.some((model) => model.is_default)) {
    models[0]!.is_default = true;
  }

  const active =
    (defaultFullId ? models.find((model) => model.id === defaultFullId) : undefined) ??
    models.find((model) => model.is_default) ??
    models[0]!;
  const currentEffort = resolveDefaultEffort(
    active.reasoning_efforts,
    defaultSel?.options?.reasoningLevel ?? active.default_reasoning_effort,
  );

  return {
    provider: ZCODE_PROVIDER,
    models,
    current_model: active.id,
    current_reasoning_effort: currentEffort,
    ...(active.provider ? { current_model_provider: active.provider } : {}),
    source: 'native_configuration',
    reason,
    model_called: false,
    checked_at: new Date().toISOString(),
    account: { signed_in: signedIn },
  };
}

export interface ReadZcodeModelCatalogProfile {
  provider?: string;
  executable?: string;
  executable_args?: string[];
  environment_keys?: string[];
  native_config?: { kind: string; data_dir?: string; profile?: string } | null;
}

export interface ReadZcodeModelCatalogOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  probeServer?: boolean;
}

async function probeZcodeAppServerCatalog(input: {
  executable: string;
  executableArgs: string[];
  env: NodeJS.ProcessEnv;
  dataDir?: string;
  builtin: ZcodeBuiltinConfig | null;
  creds: ZcodeCredentialsSnapshot;
  signedIn: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<ModelCatalog | null> {
  let tempRoot: string | undefined;
  try {
    input.signal?.throwIfAborted();
    const launch = await resolveZcodeLaunchExecutable(
      input.executable,
      input.executableArgs,
      input.env,
    );
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-zcode-models-'));

    const childEnv: NodeJS.ProcessEnv = { ...input.env };
    if (input.dataDir?.trim()) {
      childEnv.ZCODE_DATA_BASE_DIR = zcodeDataBaseDir(input.env, input.dataDir);
    }
    if (input.builtin) {
      childEnv.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = input.builtin.filePath;
      childEnv.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = path.join(
        zcodeV2Dir(input.env, input.dataDir),
        'provider_config.json',
      );
    }

    const args = [
      ...launch.executableArgs,
      'app-server',
      '--stdio',
      '--surface',
      'terminal',
      '--cwd',
      tempRoot,
    ];
    const child = spawn(launch.executable, args, {
      cwd: tempRoot,
      env: childEnv,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    return await new Promise<ModelCatalog | null>((resolve) => {
      let settled = false;
      let sequence = 0;
      let buffer = '';
      let bytes = 0;
      let stderrText = '';
      const decoder = new StringDecoder('utf8');
      const pending = new Map<
        number,
        { resolve(value: unknown): void; reject(reason: unknown): void }
      >();

      const finish = (value: ModelCatalog | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        for (const entry of pending.values()) {
          entry.reject(Object.assign(new Error('closed'), { code: 'CLOSED' }));
        }
        pending.clear();
        void terminateOwned(child, { gracefulMs: 500 })
          .catch(() => {})
          .finally(() => resolve(value));
      };

      const onAbort = () => finish(null);
      const timer = setTimeout(() => finish(null), input.timeoutMs);
      input.signal?.addEventListener('abort', onAbort, { once: true });

      const sendRaw = (payload: ObjectValue) => {
        if (settled || child.stdin.destroyed) return;
        child.stdin.write(JSON.stringify(payload) + '\n');
      };

      const request = (method: string, params: ObjectValue) =>
        new Promise<unknown>((ok, fail) => {
          if (settled || child.stdin.destroyed) {
            fail(Object.assign(new Error('closed'), { code: 'CLOSED' }));
            return;
          }
          const id = ++sequence;
          pending.set(id, { resolve: ok, reject: fail });
          // ZCode app-server wire format omits `jsonrpc`.
          sendRaw({ id, method, params });
        });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrText = (stderrText + chunk.toString('utf8')).slice(-8192);
      });
      child.stdin.on('error', () => finish(null));
      child.once('error', () => finish(null));
      child.once('close', () => {
        if (!settled) finish(null);
      });

      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_FRAME_BYTES * 2) {
          finish(null);
          return;
        }
        buffer += decoder.write(chunk);
        if (buffer.length > MAX_FRAME_BYTES) {
          finish(null);
          return;
        }
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let frame: unknown;
          try {
            frame = JSON.parse(line);
          } catch {
            continue;
          }
          if (!record(frame)) continue;

          // Answer minimal reverse server->client probes during catalog read.
          if (typeof frame.method === 'string' && (typeof frame.id === 'number' || typeof frame.id === 'string')) {
            if (frame.method === 'session/requestRuntimePreferences') {
              sendRaw({ id: frame.id, result: { nativeSearchEnhancementsEnabled: false } });
            } else if (frame.method === 'session/readReplyLanguage') {
              sendRaw({ id: frame.id, result: { language: null } });
            } else {
              sendRaw({ id: frame.id, error: { code: -32601, message: 'Method not available during catalog probe.' } });
            }
            continue;
          }

          if (typeof frame.id !== 'number') continue;
          const entry = pending.get(frame.id);
          if (!entry) continue;
          pending.delete(frame.id);
          if (record(frame.error)) entry.reject(frame.error);
          else entry.resolve(frame.result);
        }
      });

      void (async () => {
        await request('runtime/capabilities', {});
        const overlay = buildZcodeAccountConfigOverlay(input.creds, input.builtin);
        if (overlay) {
          await request('provider/updateAccountConfig', overlay as unknown as ObjectValue).catch(
            () => {},
          );
        }
        const created = await request('session/create', {
          workspace: { workspacePath: tempRoot!, workspaceKey: tempRoot! },
          persistence: 'deferred',
        });
        const sessionObj = record(created) && record(created.session) ? created.session : undefined;
        const createdSessionId =
          sessionObj && typeof sessionObj.sessionId === 'string' ? sessionObj.sessionId : undefined;

        const catalog = record(created)
          ? buildZcodeResidentCatalog(created)
          : null;

        if (createdSessionId) {
          await Promise.race([
            request('session/close', { sessionId: createdSessionId }).catch(() => {}),
            new Promise((done) => setTimeout(done, 1000)),
          ]);
        }

        if (catalog && catalog.models.length > 0) {
          catalog.account = { signed_in: input.signedIn };
          finish(catalog);
          return;
        }
        finish(null);
      })().catch((cause: unknown) => {
        const classified = classifyZcodeRpcError(cause) ?? classifyZcodeText(stderrText);
        if (classified === 'AUTHENTICATION_REQUIRED') {
          finish(null);
          return;
        }
        finish(null);
      });
    });
  } catch {
    return null;
  } finally {
    if (tempRoot) {
      await fs
        .rm(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
    }
  }
}

/**
 * Cold ZCode model catalog reader:
 * 1. Reads local `zcode-builtin.json`, `provider_config.json`, and `credentials.json`.
 * 2. When `executable` is configured (and `probeServer !== false`), probes `app-server`
 *    (`runtime/capabilities` + `provider/updateAccountConfig` + `session/create`) to retrieve
 *    the live `settings.model.available` list (including personal BYOK models), falling back
 *    cleanly to the zero-spawn local catalog on timeout or unavailability.
 */
export async function readZcodeModelCatalog(
  profile: ReadZcodeModelCatalogProfile,
  options: ReadZcodeModelCatalogOptions = {},
): Promise<ModelCatalog> {
  const signal = options.signal;
  if (signal?.aborted) {
    return emptyModelCatalog(ZCODE_PROVIDER, 'CANCELLED');
  }

  const executableArgs = profile.executable_args ?? [];
  if (executableArgs.some((arg) => BLOCKED_EXECUTABLE_ARG_PATTERN.test(arg))) {
    return emptyModelCatalog(ZCODE_PROVIDER, 'NATIVE_CONFIG_INVALID');
  }

  const nativeConfig =
    profile.native_config?.kind === 'zcode' ? profile.native_config : undefined;
  const env: NodeJS.ProcessEnv = options.env
    ? { ...options.env }
    : profile.environment_keys?.length
      ? agentEnvironment(profile.environment_keys)
      : agentEnvironment([]);

  const [creds, providerConfig, builtin] = await Promise.all([
    readZcodeCredentials(env, nativeConfig?.data_dir),
    readZcodeProviderConfig(env, nativeConfig?.data_dir),
    readZcodeBuiltinConfig(profile.executable, env, nativeConfig?.data_dir),
  ]);

  const signedIn =
    Object.keys(creds.codingPlanKeys).length > 0 ||
    Object.keys(creds.oauthAccessTokens).length > 0 ||
    Object.keys(creds.providerApiKeys).length > 0 ||
    Boolean(creds.jwtToken) ||
    Boolean(
      env.ZCODE_API_KEY?.trim() ||
        env.ZAI_API_KEY?.trim() ||
        env.BIGMODEL_API_KEY?.trim() ||
        env.ZHIPU_API_KEY?.trim(),
    );

  if (profile.executable?.trim() && options.probeServer !== false) {
    const probed = await probeZcodeAppServerCatalog({
      executable: profile.executable.trim(),
      executableArgs,
      env,
      dataDir: nativeConfig?.data_dir,
      builtin,
      creds,
      signedIn,
      timeoutMs: options.timeoutMs ?? 15_000,
      signal,
    });
    if (probed && probed.models.length > 0) {
      return probed;
    }
  }

  if (signal?.aborted) {
    return emptyModelCatalog(ZCODE_PROVIDER, 'CANCELLED');
  }

  return buildLocalConfigCatalog(
    builtin,
    providerConfig,
    creds,
    signedIn,
    signedIn ? null : 'AUTHENTICATION_REQUIRED',
  );
}
