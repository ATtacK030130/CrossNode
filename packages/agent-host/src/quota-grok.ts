import { execFile } from 'node:child_process';
import type { DashboardQuota } from '../../contracts/src/dashboard.ts';
import {
  prepareGrokChildEnvironment,
  type GrokNativeConfig,
} from './grok-account.ts';
import { classifyGrokText } from './grok-diagnostics.ts';
import { probeGrokAcp } from './grok-acp-probe.ts';
import { terminateOwned } from './owned-process.ts';
import {
  quotaReaderResultSchema,
  unavailableQuota,
  type QuotaReaderResult,
} from './quota-reader-contract.ts';
import { agentEnvironment, type RuntimeSettings } from './runtime-settings.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60; // 10080

export interface GrokQuotaOptions {
  executable: string;
  executable_args?: string[];
  runtime: RuntimeSettings;
  timeout_ms?: number;
}

const MAX_SAFE_EPOCH_MS = 8.64e15;

function normalizeResetIso(rawIso: unknown, rawMs: unknown): string | null {
  if (typeof rawIso === 'string' && rawIso.trim()) {
    const ms = Date.parse(rawIso.trim());
    if (Number.isFinite(ms) && ms > 0 && ms <= MAX_SAFE_EPOCH_MS) {
      const date = new Date(ms);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
  }
  if (typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 0 && rawMs <= MAX_SAFE_EPOCH_MS) {
    const date = new Date(rawMs);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

function clampPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

/**
 * Shared parser for both `grok usage --json` CLI output and ACP `_x.ai/account/usage` response.
 * Neither path ever calls a model.
 */
export function parseGrokUsageToQuota(payload: unknown): DashboardQuota | null {
  if (!record(payload)) return null;
  // Reject explicit error envelopes even if numeric fields exist.
  if (payload.status === 'error' || payload.error != null) return null;
  // CLI returns { status: "ok", plan, period, usedPercent, resetsAt, payAsYouGo }
  // ACP `_x.ai/account/usage` returns { kind: "planUsage", plan, period, usedPercent, resetsAtMs, onDemand }
  const isOkCli = payload.status === 'ok';
  const isAcpPlanUsage = payload.kind === 'planUsage';
  if (!isOkCli && !isAcpPlanUsage) return null;

  const plan =
    typeof payload.plan === 'string' && payload.plan.trim().length > 0
      ? payload.plan.trim().slice(0, 80)
      : undefined;
  const period =
    typeof payload.period === 'string' ? payload.period.trim().toLowerCase() : 'weekly';
  const rawUsedPercent =
    typeof payload.usedPercent === 'number' && Number.isFinite(payload.usedPercent)
      ? payload.usedPercent
      : null;
  const usedPercent = clampPercent(rawUsedPercent);
  if (payload.partialFailure && usedPercent === null) return null;
  const resetsAt = normalizeResetIso(payload.resetsAt, payload.resetsAtMs);

  const windows: DashboardQuota['windows'] = [];
  if (usedPercent !== null && rawUsedPercent !== null) {
    const isMonthly = period === 'monthly' || period === 'month';
    windows.push({
      id: isMonthly ? 'monthly' : 'weekly',
      label: isMonthly ? 'Monthly' : 'Weekly',
      unit: 'percent',
      used_percent: usedPercent,
      ...(resetsAt ? { resets_at: resetsAt } : {}),
      ...(isMonthly ? { calendar_period: 'month' as const } : { window_minutes: WEEKLY_WINDOW_MINUTES }),
      ...(rawUsedPercent >= 100 ? { limited: true } : {}),
    });
  }

  const extra = record(payload.payAsYouGo)
    ? payload.payAsYouGo
    : record(payload.onDemand)
      ? payload.onDemand
      : null;
  if (extra) {
    const mode = typeof extra.mode === 'string' ? extra.mode.trim().toLowerCase() : '';
    const usedCents =
      typeof extra.usedCents === 'number' && Number.isFinite(extra.usedCents) && extra.usedCents >= 0
        ? extra.usedCents
        : null;
    const limitCents =
      typeof extra.limitCents === 'number' &&
      Number.isFinite(extra.limitCents) &&
      extra.limitCents > 0
        ? extra.limitCents
        : null;
    const enabled = mode !== '' && mode !== 'disabled' && mode !== 'off';
    if (usedCents !== null || limitCents !== null || enabled) {
      windows.push({
        id: 'extra_usage',
        label: 'Additional usage',
        unit: 'USD',
        enabled,
        used: usedCents !== null ? Math.round(usedCents) / 100 : 0,
        ...(limitCents !== null ? { limit: Math.round(limitCents) / 100 } : {}),
      });
    }
  }

  if (windows.length === 0) {
    return {
      status: 'unavailable',
      ...(plan ? { provider_label: plan } : {}),
      windows: [],
      reason: 'not_reported',
    };
  }
  return {
    status: 'available',
    ...(plan ? { provider_label: plan } : {}),
    windows,
  };
}

export function grokQuotaResultFromAcp(payload: unknown): QuotaReaderResult | null {
  const quota = parseGrokUsageToQuota(payload);
  if (!quota) return null;
  return quotaReaderResultSchema.parse({
    update: {
      version: 1,
      provider: 'grok',
      observed_at: new Date().toISOString(),
      quota,
    },
    source: 'grok_acp_usage',
    model_called: false,
  });
}

function parseJsonObject(raw: string): ObjectValue | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return record(parsed) ? parsed : null;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(trimmed.slice(start, end + 1));
        return record(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function readGrokQuota(
  options: GrokQuotaOptions,
  signal?: AbortSignal,
): Promise<QuotaReaderResult> {
  if (signal?.aborted) return unavailableQuota('grok', 'read_failed');
  const nativeConfig: GrokNativeConfig | undefined =
    options.runtime.native_config?.kind === 'grok' ? options.runtime.native_config : undefined;
  const baseEnv = agentEnvironment(options.runtime.environment_keys ?? []);
  const env = await prepareGrokChildEnvironment(baseEnv, nativeConfig, {
    isolateExternalIntegrations: false,
    executable: options.executable,
  });
  const timeoutMs = Math.min(Math.max(options.timeout_ms ?? 35_000, 5_000), 45_000);

  const result = await new Promise<{
    stdout: string;
    stderr: string;
    error?: Error;
  }>((resolve) => {
    let onAbort: (() => void) | undefined;
    const child = execFile(
      options.executable,
      [...(options.executable_args ?? []), 'usage', '--json'],
      {
        env,
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          ...(error ? { error } : {}),
        });
      },
    );
    if (signal) {
      onAbort = () => {
        if (child.stdin && child.stdout && child.stderr) {
          void terminateOwned(child as Parameters<typeof terminateOwned>[0], { gracefulMs: 500 }).catch(() => {});
        } else {
          try { child.kill(); } catch { /* ignore */ }
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  if (signal?.aborted) return unavailableQuota('grok', 'read_failed');

  const parsed = parseJsonObject(result.stdout);
  if (parsed) {
    const quota = parseGrokUsageToQuota(parsed);
    if (quota) {
      return quotaReaderResultSchema.parse({
        update: {
          version: 1,
          provider: 'grok',
          observed_at: new Date().toISOString(),
          quota,
        },
        source: 'grok_usage_cli',
        model_called: false,
      });
    }
  }

  const combined = `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}`;
  const classified = classifyGrokText(combined);
  if (classified === 'AUTHENTICATION_REQUIRED') {
    return unavailableQuota('grok', 'auth_required');
  }
  if (classified === 'GROK_RATE_LIMITED') {
    return unavailableQuota('grok', 'rate_limited');
  }
  if (
    result.error &&
    'code' in result.error &&
    (result.error as NodeJS.ErrnoException).code === 'ENOENT'
  ) {
    return unavailableQuota('grok', 'reader_unavailable');
  }

  // Fallback for Grok `[stable]` releases (e.g. 1.0.106) where `grok usage --json` errors out:
  // query `_x.ai/account/usage` over ACP stdio.
  const acpProbe = await probeGrokAcp({
    executable: options.executable,
    executableArgs: options.executable_args,
    env,
    timeoutMs,
    signal,
    readUsage: true,
  });
  if (signal?.aborted) return unavailableQuota('grok', 'read_failed');
  if (acpProbe.usage) {
    const acpQuota = grokQuotaResultFromAcp(acpProbe.usage);
    if (acpQuota) return acpQuota;
  }
  if (acpProbe.authError === 'AUTHENTICATION_REQUIRED') {
    return unavailableQuota('grok', 'auth_required');
  }
  if (acpProbe.authError === 'GROK_RATE_LIMITED') {
    return unavailableQuota('grok', 'rate_limited');
  }
  if (acpProbe.enoent) {
    return unavailableQuota('grok', 'reader_unavailable');
  }
  return unavailableQuota('grok', 'read_failed');
}
