import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { DashboardQuota } from '../../contracts/src/dashboard.ts';
import {
  ANTIGRAVITY_FILE_LOGIN_TOKEN,
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  copyAntigravityFileLogin,
  findAntigravityFileLogin,
  findAntigravityUnifiedSessionFlag,
  prepareAntigravityChildEnvironment,
} from './antigravity-runtime.ts';
import { terminateOwned } from './owned-process.ts';
import {
  quotaReaderResultSchema,
  unavailableQuota,
  type QuotaReaderResult,
} from './quota-reader-contract.ts';
import { agentEnvironment, type RuntimeSettings } from './runtime-settings.ts';

export interface AntigravityQuotaOptions {
  executable: string;
  executable_args?: string[];
  runtime: RuntimeSettings;
  timeout_ms?: number;
  /** Optional override for tests; defaults to fast non-interactive static credential pre-check on real `agy` binaries. */
  verifyAuth?: (signal: AbortSignal) => Promise<'available' | 'unauthenticated' | 'unavailable' | 'missing'>;
}

const MAX_BUFFER_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 40_000;
const VERSION_TIMEOUT_MS = 5_000;
const CREDENTIAL_PROBE_TIMEOUT_MS = 3_000;
const MAX_TOKEN_FILE_BYTES = 1024 * 1024;
const MAX_VERSION_CACHE_ENTRIES = 16;
const MAX_UNSUPPORTED_RUNTIME_ENTRIES = 64;
const FULL_WINDOW_FAKE_COUNTDOWN_TOLERANCE_MS = 60_000;
const MIN_ANTIGRAVITY_USAGE_VERSION: readonly [number, number, number] = [1, 1, 11];

const BLOCKED_ARG_PATTERN =
  /^--(?:dangerously-skip-permissions|gemini-dir|app-data-dir|include-default-customizations|config|permission|mode|disable-slash-commands)(?:=|$)/;
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const INTERACTIVE_AUTH_PROMPT_PATTERN =
  /(?:open this (?:link|url) in a browser|paste the authorization code|enter the authorization code|authentication required\.?\s*please visit the url|please visit the url|authentication required|not (?:logged|signed) in|please sign in|run\s+['"`]?(?:\/login|agy(?:\.exe)?\s+login))/i;

type ObjectRecord = Record<string, unknown>;
type SemverParts = { raw: string; major: number; minor: number; patch: number };
type BinaryFingerprint = {
  resolvedPath: string;
  statKey: string | null;
  exists: boolean | null;
};
type CachedVersionEntry = {
  version: string | null;
  supported: boolean;
};
type StaticCredentialResult = {
  status: 'present' | 'absent' | 'unknown';
  tokenFile?: string;
};
type ExecCommandResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errnoCode?: string;
  killed?: boolean;
  aborted?: boolean;
};
type InternalParseOutcome = {
  result: QuotaReaderResult;
  didRunModelTurn: boolean;
};

/** Bounded stat-fingerprinted cache for `agy --version` checks (max 16 entries). */
const versionCache = new Map<string, CachedVersionEntry>();
/**
 * Process-level billing-protection circuit breaker.
 * If a runtime ever executes a model turn (`num_turns > 0` or non-empty `conversation_id`)
 * instead of returning a valid `/usage` JSON command payload, blacklist that executable
 * fingerprint so subsequent quota probes short-circuit immediately without incurring usage.
 */
const unsupportedUsageRuntimes = new Set<string>();

function isObjectRecord(value: unknown): value is ObjectRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function realAntigravityBinary(executable: string): boolean {
  return /^agy(?:\.exe)?$/i.test(path.basename(executable));
}

function getEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key];
  if (process.platform !== 'win32') return undefined;
  const upper = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper && v !== undefined) return v;
  }
  return undefined;
}

function resolveOwnerHome(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return getEnvValue(env, 'USERPROFILE') || getEnvValue(env, 'HOME') || os.homedir();
  }
  return getEnvValue(env, 'HOME') || os.homedir();
}

/**
 * Strip all case variants of `AGY_CLI_DISABLE_AUTO_UPDATE` (important on Windows
 * where environment keys are case-insensitive) and force it to literal `'true'`.
 */
function withDisableAutoUpdate(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE') continue;
    next[key] = value;
  }
  next.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  return next;
}

function parseSemver(text: string): SemverParts | null {
  const match = text.match(/\bv?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:[-+][A-Za-z0-9.-]{1,60})?\b/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { raw: `${major}.${minor}.${patch}`, major, minor, patch };
}

function isVersionAtLeast(version: SemverParts, minimum: readonly [number, number, number]): boolean {
  if (version.major !== minimum[0]) return version.major > minimum[0];
  if (version.minor !== minimum[1]) return version.minor > minimum[1];
  return version.patch >= minimum[2];
}

function getCachedVersion(statKey: string): CachedVersionEntry | undefined {
  const entry = versionCache.get(statKey);
  if (!entry) return undefined;
  versionCache.delete(statKey);
  versionCache.set(statKey, entry);
  return entry;
}

function setCachedVersion(statKey: string, entry: CachedVersionEntry): void {
  if (versionCache.has(statKey)) versionCache.delete(statKey);
  versionCache.set(statKey, entry);
  while (versionCache.size > MAX_VERSION_CACHE_ENTRIES) {
    const oldest = versionCache.keys().next().value;
    if (oldest === undefined) break;
    versionCache.delete(oldest);
  }
}

function rememberUnsupportedUsageRuntime(runtimeKey: string): void {
  if (unsupportedUsageRuntimes.has(runtimeKey)) return;
  if (unsupportedUsageRuntimes.size >= MAX_UNSUPPORTED_RUNTIME_ENTRIES) {
    const oldest = unsupportedUsageRuntimes.values().next().value;
    if (oldest !== undefined) unsupportedUsageRuntimes.delete(oldest);
  }
  unsupportedUsageRuntimes.add(runtimeKey);
}

function buildRuntimeCircuitBreakerKey(
  fingerprint: BinaryFingerprint,
  executableArgs: string[],
  version: string | null,
): string {
  return [fingerprint.resolvedPath, ...executableArgs, fingerprint.statKey ?? '', version ?? ''].join('\0');
}

function parseIsoTimestamp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

/**
 * Filter out `1970-01-01` / epoch-zero sentinels (`resetMs <= 0`) and untouched
 * full-window fake countdowns (`usedPercent === 0` with reset at/before observation
 * or within +/-60s of `observedAt + windowMinutes`).
 */
function normalizeResetTimestamp(
  raw: string | undefined,
  usedPercent: number,
  windowMinutes: number | undefined,
  observedAtMs: number,
): string | undefined {
  const iso = parseIsoTimestamp(raw);
  if (!iso) return undefined;
  const resetMs = Date.parse(iso);
  if (!Number.isFinite(resetMs) || resetMs <= 0) return undefined;
  if (usedPercent === 0 && Number.isFinite(observedAtMs)) {
    if (resetMs <= observedAtMs) return undefined;
    if (
      windowMinutes !== undefined &&
      windowMinutes > 0 &&
      Math.abs(resetMs - (observedAtMs + windowMinutes * 60_000)) <=
        FULL_WINDOW_FAKE_COUNTDOWN_TOLERANCE_MS
    ) {
      return undefined;
    }
  }
  return iso;
}

function inferWindowMinutes(label: string): number | undefined {
  if (/(?:five\s*hour|5\s*h\b|5\s*hours?)/i.test(label)) return 300;
  if (/(?:seven\s*day|7\s*d\b|week(?:ly)?)/i.test(label)) return 10080;
  if (/(?:daily|24\s*h\b|1\s*d\b|per\s*day)/i.test(label)) return 1440;
  const hours = label.match(/\b(\d{1,3})\s*(?:h|hours?)\b/i);
  if (hours) {
    const n = Number(hours[1]);
    if (Number.isFinite(n) && n > 0 && n <= 720) return n * 60;
  }
  return undefined;
}

function inferBucketWindowMinutes(windowValue: unknown, label: string): number | undefined {
  if (typeof windowValue === 'string') {
    const normalized = windowValue.trim().toLowerCase();
    if (normalized === '5h' || normalized === '5_h' || normalized === 'five_hour') return 300;
    if (
      normalized === 'weekly' ||
      normalized === 'week' ||
      normalized === '7d' ||
      normalized === '7_d' ||
      normalized === 'seven_day'
    ) {
      return 10080;
    }
    if (normalized === 'daily' || normalized === 'day' || normalized === '24h' || normalized === '1d') {
      return 1440;
    }
    const inferredFromWindow = inferWindowMinutes(normalized);
    if (inferredFromWindow !== undefined) return inferredFromWindow;
  }
  return inferWindowMinutes(label);
}

function envelopeShowsModelTurn(envelope: ObjectRecord): boolean {
  const numTurns = envelope.num_turns;
  if (typeof numTurns === 'number' && Number.isFinite(numTurns) && numTurns > 0) {
    return true;
  }
  const conversationId = envelope.conversation_id;
  if (typeof conversationId === 'string' && conversationId.trim().length > 0) {
    return true;
  }
  return false;
}

function isUsageSuccessEnvelope(
  envelope: ObjectRecord,
): envelope is ObjectRecord & { command: { name: 'usage'; data: { groups: unknown[] } } } {
  if (envelope.status !== 'SUCCESS') return false;
  if (!isObjectRecord(envelope.command) || envelope.command.name !== 'usage') return false;
  if (!isObjectRecord(envelope.command.data) || !Array.isArray(envelope.command.data.groups)) {
    return false;
  }
  return true;
}

function extractStructuredErrorDetails(payload: ObjectRecord): {
  codes: Array<string | number>;
  text: string;
} {
  const codes: Array<string | number> = [];
  const parts: string[] = [];

  const collect = (node: unknown, depth: number) => {
    if (depth > 3 || node === null || node === undefined) return;
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (trimmed) parts.push(trimmed);
      return;
    }
    if (typeof node === 'number' && Number.isFinite(node)) {
      codes.push(node);
      parts.push(String(node));
      return;
    }
    if (!isObjectRecord(node)) return;
    for (const key of ['code', 'status_code', 'http_status', 'type', 'reason', 'status']) {
      const val = node[key];
      if (typeof val === 'string' && val.trim()) {
        codes.push(val.trim());
        parts.push(val.trim());
      } else if (typeof val === 'number' && Number.isFinite(val)) {
        codes.push(val);
        parts.push(String(val));
      }
    }
    for (const key of ['message', 'detail', 'details', 'error']) {
      if (node[key] !== undefined) collect(node[key], depth + 1);
    }
    if (isObjectRecord(node.command) && node.command.error !== undefined) {
      collect(node.command.error, depth + 1);
    }
  };

  collect(payload, 0);
  return { codes, text: parts.join(' ') };
}

function classifyAntigravityError(
  text: string,
  structuredCodes: Array<string | number> = [],
): 'auth_required' | 'permission_required' | 'rate_limited' | 'read_failed' {
  const tokens = structuredCodes.map((code) => String(code).trim().toUpperCase());
  if (
    tokens.some((c) => c === 'UNAUTHENTICATED' || c === '401' || c === 'UNAUTHORIZED') ||
    /(?:UNAUTHENTICATED|\b401\b|authentication required|please visit the url|not logged in|please sign in|signed out|logged out|run\s+\/login|unauthorized|invalid_grant)/i.test(
      text,
    )
  ) {
    return 'auth_required';
  }
  if (
    tokens.some((c) => c === 'PERMISSION_DENIED' || c === '403' || c === 'FORBIDDEN') ||
    /(?:PERMISSION_DENIED|\b403\b|permission denied|forbidden|access denied)/i.test(text)
  ) {
    return 'permission_required';
  }
  if (
    tokens.some((c) => c === 'RESOURCE_EXHAUSTED' || c === '429' || c === 'RATE_LIMITED') ||
    /(?:RESOURCE_EXHAUSTED|\b429\b|rate[- ]?limit|too many requests|quota.*exceeded)/i.test(text)
  ) {
    return 'rate_limited';
  }
  return 'read_failed';
}

function extractAgyErrorPayloads(text: string): ObjectRecord[] {
  const results: ObjectRecord[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const idx = rawLine.indexOf('AGY_ERROR:');
    if (idx === -1) continue;
    const candidate = rawLine.slice(idx + 'AGY_ERROR:'.length).trim();
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isObjectRecord(parsed)) results.push(parsed);
    } catch {
      // Ignore malformed error JSON fragment.
    }
  }
  return results;
}

function extractJsonEnvelopes(stdout: string): ObjectRecord[] {
  const envelopes: ObjectRecord[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isObjectRecord(parsed)) envelopes.push(parsed);
    } catch {
      // Tolerate non-JSON log lines starting with `{`.
    }
  }
  if (envelopes.length > 0) return envelopes;

  // Fallback for pretty-printed multi-line JSON envelopes.
  const trimmedAll = stdout.trim();
  if (trimmedAll.startsWith('{') && trimmedAll.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmedAll);
      if (isObjectRecord(parsed)) envelopes.push(parsed);
    } catch {
      // Not a single JSON object.
    }
  }
  return envelopes;
}

function parseAntigravityQuotaOutputInternal(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  observedAt = new Date().toISOString(),
): InternalParseOutcome {
  const cleanOut = stripAnsi(stdout);
  const cleanErr = stripAnsi(stderr);
  const observedAtMs = Date.parse(observedAt);
  const windows: DashboardQuota['windows'] = [];
  const seen = new Set<string>();
  let assignedPrimaryFiveHour = false;

  const pushWindow = (
    group: string | undefined,
    label: string,
    usedPercentRaw: number,
    windowMinutes: number | undefined,
    rawResetsAt?: string,
    explicitBucketId?: string,
  ) => {
    if (windows.length >= 20 || !Number.isFinite(usedPercentRaw)) return;
    const clampedUsed = Math.max(0, Math.min(100, usedPercentRaw));
    const usedPercent = Math.round(clampedUsed * 10) / 10 || 0;
    const cleanScope = group?.trim() ? group.trim().slice(0, 60).trim() || undefined : undefined;
    const cleanLabel = label.trim().slice(0, 100).trim() || undefined;
    const resetsAt = normalizeResetTimestamp(rawResetsAt, usedPercent, windowMinutes, observedAtMs);
    const isGeminiPrimary5h =
      !assignedPrimaryFiveHour &&
      windowMinutes === 300 &&
      (!cleanScope || /gemini/i.test(cleanScope));

    let id: string;
    if (isGeminiPrimary5h) {
      assignedPrimaryFiveHour = true;
      id = 'five_hour';
    } else {
      const cleanedExplicit = explicitBucketId ? slug(explicitBucketId) : '';
      const fallbackId = slug([cleanScope, label].filter(Boolean).join('_'));
      id =
        (cleanedExplicit && cleanedExplicit !== 'five_hour' ? cleanedExplicit : '') ||
        fallbackId ||
        cleanedExplicit ||
        `quota_${windows.length + 1}`;
    }
    const dedupeKey = `${id}\0${cleanScope ?? ''}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    windows.push({
      id,
      ...(cleanLabel ? { label: cleanLabel } : {}),
      ...(cleanScope ? { scope: cleanScope } : {}),
      unit: 'percent',
      used_percent: usedPercent,
      ...(windowMinutes ? { window_minutes: windowMinutes } : {}),
      ...(resetsAt ? { resets_at: resetsAt } : {}),
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  };

  // 1. Prefer structured JSON envelopes from `agy -p /usage --output-format json`.
  const jsonEnvelopes = extractJsonEnvelopes(cleanOut);
  const agyErrors = [...extractAgyErrorPayloads(cleanOut), ...extractAgyErrorPayloads(cleanErr)];

  const usageEnvelope = jsonEnvelopes.find(isUsageSuccessEnvelope);
  if (usageEnvelope) {
    for (const rawGroup of usageEnvelope.command.data.groups) {
      if (!isObjectRecord(rawGroup) || !Array.isArray(rawGroup.buckets)) continue;
      const groupScope =
        (typeof rawGroup.name === 'string' && rawGroup.name.trim()) ||
        (typeof rawGroup.label === 'string' && rawGroup.label.trim()) ||
        (typeof rawGroup.display_name === 'string' && rawGroup.display_name.trim()) ||
        (typeof rawGroup.title === 'string' && rawGroup.title.trim()) ||
        (typeof rawGroup.id === 'string' && rawGroup.id.trim()) ||
        undefined;

      for (const rawBucket of rawGroup.buckets) {
        if (!isObjectRecord(rawBucket)) continue;
        if (rawBucket.disabled === true) continue;
        const remainingFraction = rawBucket.remaining_fraction;
        if (typeof remainingFraction !== 'number' || !Number.isFinite(remainingFraction)) continue;

        const clampedUsedFraction = Math.max(0, Math.min(1, 1 - remainingFraction));
        const usedPercent = Math.round(clampedUsedFraction * 1000) / 10 || 0;
        const bucketLabel =
          (typeof rawBucket.name === 'string' && rawBucket.name.trim()) ||
          (typeof rawBucket.label === 'string' && rawBucket.label.trim()) ||
          (typeof rawBucket.window === 'string' && rawBucket.window.trim()) ||
          (typeof rawBucket.id === 'string' && rawBucket.id.trim()) ||
          '';
        const windowMinutes = inferBucketWindowMinutes(rawBucket.window, bucketLabel);
        const rawReset =
          typeof rawBucket.resets_at === 'string'
            ? rawBucket.resets_at
            : typeof rawBucket.reset_time === 'string'
              ? rawBucket.reset_time
              : typeof rawBucket.reset_at === 'string'
                ? rawBucket.reset_at
                : typeof rawBucket.resetsAt === 'string'
                  ? rawBucket.resetsAt
                  : typeof rawBucket.resetTime === 'string'
                    ? rawBucket.resetTime
                    : undefined;
        const explicitId = typeof rawBucket.id === 'string' ? rawBucket.id : undefined;

        pushWindow(groupScope, bucketLabel, usedPercent, windowMinutes, rawReset, explicitId);
      }
    }

    if (windows.length > 0) {
      return {
        didRunModelTurn: false,
        result: quotaReaderResultSchema.parse({
          update: {
            version: 1,
            provider: 'antigravity',
            observed_at: observedAt,
            quota: {
              status: 'available',
              provider_label: 'Antigravity',
              windows,
            },
          },
          source: 'antigravity_cli_quota',
          model_called: false,
        }),
      };
    }

    return {
      didRunModelTurn: false,
      result: unavailableQuota('antigravity', 'not_reported'),
    };
  }

  // 2. Billing guard: non-usage JSON envelope showing a model turn was executed.
  if (jsonEnvelopes.some(envelopeShowsModelTurn)) {
    return {
      didRunModelTurn: true,
      result: unavailableQuota('antigravity', 'unsupported_provider'),
    };
  }

  // 3. Structured `AGY_ERROR:{...}` lines or JSON `status === 'ERROR'` envelopes.
  const errorEnvelopes = jsonEnvelopes.filter((env) => env.status === 'ERROR');
  const structuredErrors = [...agyErrors, ...errorEnvelopes];
  if (structuredErrors.length > 0) {
    const allCodes: Array<string | number> = [];
    const textParts: string[] = [];
    for (const payload of structuredErrors) {
      const details = extractStructuredErrorDetails(payload);
      allCodes.push(...details.codes);
      if (details.text) textParts.push(details.text);
    }
    const reason = classifyAntigravityError(
      `${textParts.join('\n')}\n${cleanErr}\n${cleanOut}`,
      allCodes,
    );
    return {
      didRunModelTurn: false,
      result: unavailableQuota('antigravity', reason),
    };
  }

  // 4. Plain-text table / inline regex fallback when no JSON envelope was emitted.
  if (jsonEnvelopes.length === 0) {
    for (const rawLine of cleanOut.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^[-=_|+]{3,}$/.test(line)) continue;
      const tabCols = line
        .split(/\t+/)
        .map((col) => col.trim())
        .filter(Boolean);
      const cols =
        tabCols.length >= 2
          ? tabCols
          : line
              .split(/\s{2,}/)
              .map((col) => col.trim())
              .filter(Boolean);

      const pctIndex = cols.findIndex((col) => /^(\d+(?:\.\d+)?)\s*%$/.test(col));
      if (pctIndex >= 1) {
        const match = cols[pctIndex]!.match(/^(\d+(?:\.\d+)?)\s*%$/);
        if (!match) continue;
        const group = pctIndex >= 2 ? cols[0] : undefined;
        const label = cols[pctIndex - 1]!;
        const usedMode = /\bused\b/i.test(label) && !/remaining/i.test(label);
        const pct = Math.max(0, Math.min(100, Number(match[1])));
        const usedPercent = usedMode ? pct : 100 - pct;
        const resetsAt = cols.slice(pctIndex + 1).find((col) => parseIsoTimestamp(col) !== undefined);
        pushWindow(group, label, usedPercent, inferWindowMinutes(label), resetsAt);
        continue;
      }

      const inline = line.match(
        /^(?:([A-Za-z0-9 ._-]{1,60})[:|]\s*)?([^:%\r\n]{2,80}?)\s*[:=-]\s*(\d+(?:\.\d+)?)\s*%(?:\s+(?:resets?\s*(?:at)?\s*)?(\d{4}-\d{2}-\d{2}T[^\s]+))?/i,
      );
      if (inline) {
        const label = inline[2]!.trim();
        const usedMode = /\bused\b/i.test(label) && !/remaining/i.test(label);
        const pct = Math.max(0, Math.min(100, Number(inline[3])));
        const usedPercent = usedMode ? pct : 100 - pct;
        pushWindow(inline[1], label, usedPercent, inferWindowMinutes(label), inline[4]);
      }
    }

    if (windows.length > 0) {
      return {
        didRunModelTurn: false,
        result: quotaReaderResultSchema.parse({
          update: {
            version: 1,
            provider: 'antigravity',
            observed_at: observedAt,
            quota: {
              status: 'available',
              provider_label: 'Antigravity',
              windows,
            },
          },
          source: 'antigravity_cli_quota',
          model_called: false,
        }),
      };
    }
  }

  const combined = `${cleanErr}\n${cleanOut}`;
  const classified = classifyAntigravityError(combined);
  if (classified !== 'read_failed') {
    return {
      didRunModelTurn: false,
      result: unavailableQuota('antigravity', classified),
    };
  }
  if (exitCode !== 0) {
    return {
      didRunModelTurn: false,
      result: unavailableQuota('antigravity', 'read_failed'),
    };
  }
  return {
    didRunModelTurn: false,
    result: unavailableQuota('antigravity', 'not_reported'),
  };
}

/**
 * Pure parser for `agy -p /usage --output-format json` (preferred) and legacy
 * plain-text table/inline output fallback.
 */
export function parseAntigravityQuotaOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  observedAt = new Date().toISOString(),
): QuotaReaderResult {
  return parseAntigravityQuotaOutputInternal(stdout, stderr, exitCode, observedAt).result;
}

function execCommand(
  file: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxBuffer?: number;
    signal?: AbortSignal;
  },
): Promise<ExecCommandResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({ exitCode: null, stdout: '', stderr: '', aborted: true });
  }
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        shell: false,
        windowsHide: true,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer ?? 64 * 1024,
        signal: options.signal,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : '';
        const err = typeof stderr === 'string' ? stderr : '';
        if (!error) {
          resolve({ exitCode: 0, stdout: out, stderr: err });
          return;
        }
        const aborted = error.name === 'AbortError' || error.code === 'ABORT_ERR';
        const exitCode = typeof error.code === 'number' ? error.code : null;
        const errnoCode = typeof error.code === 'string' ? error.code : undefined;
        resolve({
          exitCode,
          stdout: out,
          stderr: err,
          errnoCode,
          killed: Boolean(error.killed),
          aborted,
        });
      },
    );
  });
}

async function isValidTokenFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(filePath);
    return (
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.size > 0 &&
      stat.size <= MAX_TOKEN_FILE_BYTES
    );
  } catch {
    return false;
  }
}

async function hasValidLinuxDbus(env: NodeJS.ProcessEnv): Promise<boolean> {
  const addr = env.DBUS_SESSION_BUS_ADDRESS?.trim();
  if (addr) {
    const pathMatch = addr.match(/(?:^|[,;])unix:path=([^,;]+)/);
    if (pathMatch) {
      try {
        await fs.stat(pathMatch[1]!);
        return true;
      } catch {
        return false;
      }
    }
    return !/^disabled:?$/i.test(addr);
  }
  const runtimeDir =
    env.XDG_RUNTIME_DIR?.trim() ||
    (typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : '');
  if (!runtimeDir) return false;
  try {
    const stat = await fs.stat(path.join(runtimeDir, 'bus'));
    return stat.isSocket();
  } catch {
    return false;
  }
}

function isSshOrWslSession(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    getEnvValue(env, 'SSH_CONNECTION') ||
      getEnvValue(env, 'SSH_CLIENT') ||
      getEnvValue(env, 'SSH_TTY') ||
      getEnvValue(env, 'WSL_DISTRO_NAME') ||
      getEnvValue(env, 'WSL_INTEROP'),
  );
}

/**
 * Parse `cmdkey.exe /list:<target>` output across Windows locales (English, Chinese, etc.).
 * Note that `cmdkey /list:<target>` echoes `<target>` in its first header line even when
 * no credential exists (`* NONE *` / `* 无 *`), whereas an actual stored entry appears on
 * an indented detail line (`    Target: LegacyGeneric:target=...` / `    目标: ...`).
 */
export function hasWindowsCmdkeyTarget(stdout: string, target: string): boolean {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const detailLine = new RegExp(`^\\s+[^\\r\\n:]+:\\s*(?:[^\\r\\n]*=)?${escaped}(?:\\s|$)`, 'im');
  return detailLine.test(stdout);
}

function buildTokenCandidates(
  runtime: RuntimeSettings,
  env: NodeJS.ProcessEnv,
  includeSessionAppDirFallback: boolean,
  unifiedSessionActive = false,
): string[] {
  const ownerHome = resolveOwnerHome(env);
  const native = runtime.native_config?.kind === 'antigravity' ? runtime.native_config : undefined;
  const candidates: string[] = [];
  const pushUnique = (target: string) => {
    const normalized = path.resolve(target);
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };

  if (unifiedSessionActive) {
    if (native?.gemini_dir) {
      pushUnique(path.join(native.gemini_dir, ANTIGRAVITY_UNIFIED_TOKEN_FILE));
      pushUnique(path.join(native.gemini_dir, 'antigravity-cli', ANTIGRAVITY_UNIFIED_TOKEN_FILE));
      pushUnique(path.join(native.gemini_dir, native.app_data_dir ?? 'crossnode', ANTIGRAVITY_UNIFIED_TOKEN_FILE));
    }
    pushUnique(path.join(ownerHome, '.gemini', ANTIGRAVITY_UNIFIED_TOKEN_FILE));
    pushUnique(path.join(ownerHome, '.gemini', 'antigravity-cli', ANTIGRAVITY_UNIFIED_TOKEN_FILE));
    pushUnique(path.join(ownerHome, '.gemini', 'crossnode', ANTIGRAVITY_UNIFIED_TOKEN_FILE));
  }

  if (native?.gemini_dir) {
    pushUnique(path.join(native.gemini_dir, native.app_data_dir ?? 'crossnode', ANTIGRAVITY_LEGACY_TOKEN_FILE));
    pushUnique(path.join(native.gemini_dir, 'antigravity-cli', ANTIGRAVITY_LEGACY_TOKEN_FILE));
  } else if (native?.app_data_dir && native.app_data_dir !== 'crossnode') {
    pushUnique(path.join(ownerHome, '.gemini', native.app_data_dir, ANTIGRAVITY_LEGACY_TOKEN_FILE));
  }
  if (includeSessionAppDirFallback) {
    const sourceGeminiDir = native?.gemini_dir ?? path.join(ownerHome, '.gemini');
    const sourceAppDir = native?.app_data_dir ?? 'crossnode';
    pushUnique(path.join(sourceGeminiDir, sourceAppDir, ANTIGRAVITY_LEGACY_TOKEN_FILE));
    pushUnique(path.join(ownerHome, '.gemini', 'crossnode', ANTIGRAVITY_LEGACY_TOKEN_FILE));
  }
  pushUnique(path.join(ownerHome, '.gemini', 'antigravity-cli', ANTIGRAVITY_LEGACY_TOKEN_FILE));
  return candidates;
}

async function findValidTokenFile(candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (await isValidTokenFile(candidate)) return candidate;
  }
  return undefined;
}

/** The token file this profile signs in with; `agy login` files only count in file storage mode. */
async function findTokenFile(
  runtime: RuntimeSettings,
  env: NodeJS.ProcessEnv,
  fileStorageMode: boolean,
  unifiedSessionActive: boolean,
): Promise<string | undefined> {
  if (fileStorageMode) {
    const ownerHome = resolveOwnerHome(env);
    const native = runtime.native_config?.kind === 'antigravity' ? runtime.native_config : undefined;
    const login = await findAntigravityFileLogin(
      ownerHome,
      native?.gemini_dir ?? path.join(ownerHome, '.gemini'),
      native?.app_data_dir ?? 'crossnode',
    );
    if (login) return path.join(login, ANTIGRAVITY_FILE_LOGIN_TOKEN);
  }
  return findValidTokenFile(buildTokenCandidates(runtime, env, fileStorageMode, unifiedSessionActive));
}

/**
 * Fast non-interactive static credential pre-check (~30ms, zero `agy` process cold start,
 * zero browser/OS key-access popups).
 */
async function checkStaticAntigravityCredentials(
  runtime: RuntimeSettings,
  hostEnv: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<StaticCredentialResult> {
  const sshOrWsl = isSshOrWslSession(hostEnv);
  const forceFileTokenStorage = Boolean(getEnvValue(hostEnv, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'));
  const linuxHasDbus = process.platform === 'linux' ? await hasValidLinuxDbus(hostEnv) : false;
  const fileStorageMode = sshOrWsl || forceFileTokenStorage || (process.platform === 'linux' && !linuxHasDbus);

  const ownerHome = resolveOwnerHome(hostEnv);
  const native = runtime.native_config?.kind === 'antigravity' ? runtime.native_config : undefined;
  const unifiedSessionActive = Boolean(await findAntigravityUnifiedSessionFlag(ownerHome, native?.gemini_dir));

  const tokenFile = await findTokenFile(runtime, hostEnv, fileStorageMode, unifiedSessionActive);
  if (tokenFile) {
    return { status: 'present', tokenFile };
  }
  if (fileStorageMode) {
    return { status: 'absent' };
  }

  if (process.platform === 'win32') {
    const systemRoot = getEnvValue(hostEnv, 'SYSTEMROOT');
    const cmdkeyExe = systemRoot ? path.join(systemRoot, 'System32', 'cmdkey.exe') : 'cmdkey';
    // When `antigravity-unified-session` is active, agy strictly reads the unified keyring slot
    // (`gemini:antigravity-unified`) and ignores the legacy `gemini:antigravity` slot.
    const target = unifiedSessionActive ? 'gemini:antigravity-unified' : 'gemini:antigravity';
    const res = await execCommand(cmdkeyExe, [`/list:${target}`], {
      env: hostEnv,
      timeoutMs: CREDENTIAL_PROBE_TIMEOUT_MS,
      signal,
    });
    if (res.aborted) return { status: 'unknown' };
    if (res.exitCode === 0) {
      return hasWindowsCmdkeyTarget(res.stdout, target)
        ? { status: 'present' }
        : { status: 'absent' };
    }
    return { status: 'unknown' };
  }

  if (process.platform === 'darwin') {
    // NEVER pass `-w` to `security find-generic-password`: metadata-only lookup never prompts.
    const queries: string[][] = unifiedSessionActive
      ? [
          ['find-generic-password', '-s', 'gemini', '-a', 'antigravity-unified'],
          ['find-generic-password', '-s', 'com.google.antigravity.cli'],
        ]
      : [
          ['find-generic-password', '-s', 'com.google.antigravity.cli'],
          ['find-generic-password', '-s', 'gemini', '-a', 'antigravity'],
        ];
    let sawCleanMiss = true;
    for (const args of queries) {
      const res = await execCommand('security', args, {
        env: hostEnv,
        timeoutMs: CREDENTIAL_PROBE_TIMEOUT_MS,
        signal,
      });
      if (res.aborted) return { status: 'unknown' };
      if (res.exitCode === 0) return { status: 'present' };
      if (res.exitCode !== 44) {
        sawCleanMiss = false;
      }
    }
    return sawCleanMiss ? { status: 'absent' } : { status: 'unknown' };
  }

  if (process.platform === 'linux') {
    // Non-interactive `secret-tool search` queries item attributes without reading secrets.
    const queries: string[][] = unifiedSessionActive
      ? [
          ['search', 'service', 'gemini', 'username', 'antigravity-unified'],
          ['search', 'service', 'com.google.antigravity.cli'],
        ]
      : [
          ['search', 'service', 'com.google.antigravity.cli'],
          ['search', 'service', 'gemini', 'username', 'antigravity'],
        ];
    let sawCleanMiss = true;
    for (const args of queries) {
      const res = await execCommand('secret-tool', args, {
        env: hostEnv,
        timeoutMs: CREDENTIAL_PROBE_TIMEOUT_MS,
        signal,
      });
      if (res.aborted) return { status: 'unknown' };
      if (res.errnoCode === 'ENOENT' || res.errnoCode === 'EACCES') {
        // `secret-tool` is absent; token files were already checked above.
        return { status: 'unknown' };
      }
      if (res.exitCode === 0 && res.stdout.trim().length > 0) {
        return { status: 'present' };
      }
      const isCleanMiss =
        (res.exitCode === 0 && res.stdout.trim().length === 0) ||
        (res.exitCode === 1 && res.stderr.trim().length === 0);
      if (!isCleanMiss) {
        sawCleanMiss = false;
      }
    }
    return sawCleanMiss ? { status: 'absent' } : { status: 'unknown' };
  }

  return { status: 'unknown' };
}

async function inspectExecutableFingerprint(
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<BinaryFingerprint> {
  const hasPathSep =
    executable.includes('/') || executable.includes('\\') || /^[A-Za-z]:/.test(executable);
  if (hasPathSep) {
    const resolvedPath = path.resolve(executable);
    try {
      const stat = await fs.stat(resolvedPath);
      if (!stat.isFile()) {
        return { resolvedPath, statKey: null, exists: false };
      }
      return {
        resolvedPath,
        statKey: `${resolvedPath}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
        exists: true,
      };
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES') {
        return { resolvedPath, statKey: null, exists: false };
      }
      return { resolvedPath, statKey: null, exists: null };
    }
  }

  const pathEnv = getEnvValue(env, 'PATH') ?? getEnvValue(process.env, 'PATH') ?? '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === 'win32'
      ? path.extname(executable)
        ? ['']
        : (getEnvValue(env, 'PATHEXT') ?? getEnvValue(process.env, 'PATHEXT') ?? '.EXE;.CMD;.BAT;.COM')
            .split(';')
            .filter(Boolean)
      : [''];

  for (const dir of pathDirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${executable}${ext}`);
      try {
        const stat = await fs.stat(candidate);
        if (!stat.isFile()) continue;
        const resolvedPath = path.resolve(candidate);
        return {
          resolvedPath,
          statKey: `${resolvedPath}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
          exists: true,
        };
      } catch {
        // Keep scanning PATH entries.
      }
    }
  }
  return { resolvedPath: executable, statKey: null, exists: null };
}

async function verifyAntigravityVersion(
  executable: string,
  executableArgs: string[],
  fingerprint: BinaryFingerprint,
  safeEnv: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<
  | { status: 'supported'; version: string }
  | { status: 'unsupported'; version: string | null }
  | { status: 'missing' }
  | { status: 'failed' }
> {
  if (fingerprint.statKey) {
    const cached = getCachedVersion(fingerprint.statKey);
    if (cached) {
      return cached.supported && cached.version
        ? { status: 'supported', version: cached.version }
        : { status: 'unsupported', version: cached.version };
    }
  }

  const res = await execCommand(executable, [...executableArgs, '--version'], {
    env: withDisableAutoUpdate(safeEnv),
    timeoutMs: VERSION_TIMEOUT_MS,
    signal,
  });
  if (res.aborted) return { status: 'failed' };
  if (res.errnoCode === 'ENOENT' || res.errnoCode === 'EACCES') return { status: 'missing' };
  if (res.killed) return { status: 'failed' };

  const semver = parseSemver(`${stripAnsi(res.stdout)}\n${stripAnsi(res.stderr)}`);
  if (semver) {
    const supported = isVersionAtLeast(semver, MIN_ANTIGRAVITY_USAGE_VERSION);
    if (fingerprint.statKey) {
      setCachedVersion(fingerprint.statKey, { version: semver.raw, supported });
    }
    return supported
      ? { status: 'supported', version: semver.raw }
      : { status: 'unsupported', version: semver.raw };
  }

  if (res.exitCode === 0) {
    return { status: 'unsupported', version: null };
  }
  return { status: 'failed' };
}

/**
 * Execute `agy -p /usage --output-format json --print-timeout 20s` in an isolated
 * temporary child environment across platforms.
 * Never calls a model (`model_called: false`) and guards against billing turns and
 * interactive browser auth popups.
 */
export async function readAntigravityQuota(
  options: AntigravityQuotaOptions,
  signal?: AbortSignal,
): Promise<QuotaReaderResult> {
  if (!options.executable || options.executable.includes('\0')) {
    return unavailableQuota('antigravity', 'read_failed');
  }
  const executableArgs = options.executable_args ?? [];
  if (executableArgs.some((arg) => BLOCKED_ARG_PATTERN.test(arg))) {
    return unavailableQuota('antigravity', 'read_failed');
  }
  if (signal?.aborted) return unavailableQuota('antigravity', 'read_failed');

  let tempRoot: string | undefined;
  const controller = new AbortController();
  const timeoutMs = Math.max(1_000, Math.min(MAX_TIMEOUT_MS, options.timeout_ms ?? DEFAULT_TIMEOUT_MS));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

  try {
    const safeEnv = agentEnvironment(options.runtime.environment_keys, process.env);
    const isRealAgy = realAntigravityBinary(options.executable);
    const fingerprint = await inspectExecutableFingerprint(options.executable, safeEnv);
    if (combined.aborted) return unavailableQuota('antigravity', 'read_failed');

    let precheckedTokenFile: string | undefined;
    if (options.verifyAuth) {
      const state = await options.verifyAuth(combined);
      if (state === 'unauthenticated') return unavailableQuota('antigravity', 'auth_required');
      if (state === 'missing') return unavailableQuota('antigravity', 'reader_unavailable');
      if (state === 'unavailable') return unavailableQuota('antigravity', 'read_failed');
    } else if (isRealAgy) {
      if (fingerprint.exists === false) {
        return unavailableQuota('antigravity', 'reader_unavailable');
      }
      const cred = await checkStaticAntigravityCredentials(options.runtime, process.env, combined);
      if (combined.aborted) return unavailableQuota('antigravity', 'read_failed');
      if (cred.status === 'absent') {
        return unavailableQuota('antigravity', 'auth_required');
      }
      precheckedTokenFile = cred.tokenFile;
    }

    let detectedVersion: string | null = null;
    if (isRealAgy) {
      const versionCheck = await verifyAntigravityVersion(
        options.executable,
        executableArgs,
        fingerprint,
        safeEnv,
        combined,
      );
      if (versionCheck.status === 'missing') {
        return unavailableQuota('antigravity', 'reader_unavailable');
      }
      if (versionCheck.status === 'unsupported') {
        return unavailableQuota('antigravity', 'unsupported_provider');
      }
      if (versionCheck.status === 'failed') {
        return unavailableQuota('antigravity', 'read_failed');
      }
      detectedVersion = versionCheck.version;
    }

    const runtimeKey = buildRuntimeCircuitBreakerKey(fingerprint, executableArgs, detectedVersion);
    if (unsupportedUsageRuntimes.has(runtimeKey)) {
      return unavailableQuota('antigravity', 'unsupported_provider');
    }

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-quota-'));
    const native = options.runtime.native_config?.kind === 'antigravity' ? options.runtime.native_config : undefined;
    const preparedEnv = await prepareAntigravityChildEnvironment(tempRoot, safeEnv, {}, {
      hostEnv: process.env,
      geminiDir: native?.gemini_dir,
    });
    const childEnv = withDisableAutoUpdate(preparedEnv);
    if (combined.aborted) return unavailableQuota('antigravity', 'read_failed');

    // Preserve desktop DBus / WSL markers stripped by `agentEnvironment` so `agy` resolves
    // the same credential backend inside the isolated child environment.
    if (process.platform === 'linux') {
      if (process.env.DBUS_SESSION_BUS_ADDRESS && !childEnv.DBUS_SESSION_BUS_ADDRESS) {
        childEnv.DBUS_SESSION_BUS_ADDRESS = process.env.DBUS_SESSION_BUS_ADDRESS;
      }
      if (process.env.XDG_RUNTIME_DIR && !childEnv.XDG_RUNTIME_DIR) {
        childEnv.XDG_RUNTIME_DIR = process.env.XDG_RUNTIME_DIR;
      }
    }
    const hostSshConnection = getEnvValue(process.env, 'SSH_CONNECTION') || getEnvValue(safeEnv, 'SSH_CONNECTION');
    const hostSshClient = getEnvValue(process.env, 'SSH_CLIENT') || getEnvValue(safeEnv, 'SSH_CLIENT');
    const hostSshTty = getEnvValue(process.env, 'SSH_TTY') || getEnvValue(safeEnv, 'SSH_TTY');
    const hostWslDistro = getEnvValue(process.env, 'WSL_DISTRO_NAME') || getEnvValue(safeEnv, 'WSL_DISTRO_NAME');
    const hostWslInterop = getEnvValue(process.env, 'WSL_INTEROP') || getEnvValue(safeEnv, 'WSL_INTEROP');
    if (hostWslDistro && !childEnv.WSL_DISTRO_NAME) childEnv.WSL_DISTRO_NAME = hostWslDistro;
    if (hostWslInterop && !childEnv.WSL_INTEROP) childEnv.WSL_INTEROP = hostWslInterop;

    const inSshSession = Boolean(hostSshConnection || hostSshClient || hostSshTty);
    const inWslSession = Boolean(hostWslDistro || hostWslInterop);
    const linuxNoDbus = process.platform === 'linux' && !(await hasValidLinuxDbus(process.env));
    const forceFileStorage = Boolean(
      getEnvValue(process.env, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE') ||
        getEnvValue(safeEnv, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'),
    );
    const fileStorageMode = inSshSession || inWslSession || linuxNoDbus || forceFileStorage;
    const ownerHome = resolveOwnerHome(process.env);
    const unifiedSessionActive = Boolean(await findAntigravityUnifiedSessionFlag(ownerHome, native?.gemini_dir));

    // Over OpenSSH / WSL / headless Linux (or explicit file token storage), stage the owner's
    // token file into the isolated child HOME/USERPROFILE. On Windows desktop sessions outside
    // SSH, never force `SSH_CONNECTION` so stale file tokens do not override Windows Credential
    // Manager under LOGON_WITH_PROFILE.
    const tokenToStage =
      precheckedTokenFile ??
      (await findTokenFile(options.runtime, process.env, fileStorageMode, unifiedSessionActive));
    if (tokenToStage) {
      const isolatedHome =
        process.platform === 'win32'
          ? childEnv.USERPROFILE || childEnv.HOME
          : childEnv.HOME || childEnv.USERPROFILE;
      if (isolatedHome) {
        try {
          const tokenName = path.basename(tokenToStage);
          const targetDir = path.join(isolatedHome, '.gemini', 'antigravity-cli');
          if (tokenName === ANTIGRAVITY_FILE_LOGIN_TOKEN) {
            await copyAntigravityFileLogin(path.dirname(tokenToStage), targetDir);
          } else {
            await fs.mkdir(targetDir, { recursive: true, mode: 0o700 });
            await fs.copyFile(tokenToStage, path.join(targetDir, tokenName));
          }
          if (tokenName === ANTIGRAVITY_UNIFIED_TOKEN_FILE) {
            await fs.copyFile(tokenToStage, path.join(isolatedHome, '.gemini', tokenName));
          }
          if (inSshSession) {
            childEnv.SSH_CONNECTION = hostSshConnection || 'crossnode-file-token';
          }
        } catch {
          // Non-fatal: let `agy` proceed and report auth state cleanly.
        }
      }
    }

    // Never pass `--disable-slash-commands` (would turn `/usage` into a billable prompt)
    // and never pass ACP-only flags (`--gemini-dir`, `--app-data-dir`, etc.).
    const child = spawn(
      options.executable,
      [...executableArgs, '-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'],
      {
        cwd: tempRoot,
        env: childEnv,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    child.stdin.on('error', () => {});
    child.stdin.end();

    return await new Promise<QuotaReaderResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let outBytes = 0;
      let errBytes = 0;
      let settled = false;
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');

      const cleanup = () => {
        combined.removeEventListener('abort', onAbort);
      };
      const waitForCloseBrief = () =>
        new Promise<void>((done) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            done();
            return;
          }
          const guard = setTimeout(() => done(), 500);
          child.once('close', () => {
            clearTimeout(guard);
            done();
          });
        });
      const finish = (result: QuotaReaderResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (child.exitCode === null && child.signalCode === null) {
          void terminateOwned(child)
            .catch(() => {})
            .then(() => waitForCloseBrief())
            .finally(() => resolve(result));
          return;
        }
        resolve(result);
      };
      const onAbort = () => {
        finish(unavailableQuota('antigravity', 'read_failed'));
      };
      combined.addEventListener('abort', onAbort, { once: true });

      const abortIfAuthPrompt = (text: string) => {
        const clean = stripAnsi(text);
        // Never misclassify a JSON envelope carrying model-turn metadata as an interactive
        // auth prompt; let close-time parsing inspect it and trip the billing circuit breaker.
        if (/"(?:num_turns|conversation_id)"\s*:/.test(clean)) return false;
        if (!INTERACTIVE_AUTH_PROMPT_PATTERN.test(clean)) return false;
        finish(unavailableQuota('antigravity', 'auth_required'));
        return true;
      };

      child.stdout.on('data', (chunk: Buffer) => {
        outBytes += chunk.length;
        if (outBytes > MAX_BUFFER_BYTES) {
          finish(unavailableQuota('antigravity', 'read_failed'));
          return;
        }
        stdout += outDecoder.write(chunk);
        abortIfAuthPrompt(stdout);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        errBytes += chunk.length;
        if (errBytes > MAX_BUFFER_BYTES) {
          finish(unavailableQuota('antigravity', 'read_failed'));
          return;
        }
        stderr += errDecoder.write(chunk);
        abortIfAuthPrompt(stderr);
      });
      child.once('error', (cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT' || cause.code === 'EACCES') {
          finish(unavailableQuota('antigravity', 'reader_unavailable'));
          return;
        }
        finish(unavailableQuota('antigravity', 'read_failed'));
      });
      child.once('close', (code) => {
        stdout += outDecoder.end();
        stderr += errDecoder.end();
        const parsed = parseAntigravityQuotaOutputInternal(
          stdout,
          stderr,
          code,
          new Date().toISOString(),
        );
        if (parsed.didRunModelTurn) {
          rememberUnsupportedUsageRuntime(runtimeKey);
          finish(unavailableQuota('antigravity', 'unsupported_provider'));
          return;
        }
        finish(parsed.result);
      });
    });
  } catch {
    return unavailableQuota('antigravity', 'read_failed');
  } finally {
    clearTimeout(timer);
    if (tempRoot) {
      await fs
        .rm(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
    }
  }
}
