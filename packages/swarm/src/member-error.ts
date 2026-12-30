/**
 * Coordinator-facing projection of a Swarm member's persisted `last_error`.
 *
 * `swarm_members.last_error_json` is written from many failure paths with differing
 * shapes (`{code, message}` plus optional `reason`, `reconciliation_note`,
 * `unreconciled_op_ids`, ...), and `message` may carry raw provider stderr. Agents only
 * ever see this sanitized `{code, message}` summary: extra keys are dropped, control /
 * XML-invalid characters are removed, obvious credentials are redacted, and both fields
 * are bounded by code points so the result is safe to embed in JSON and XML attributes.
 */

import { dshFailureCause } from '../../contracts/src/dsh-failure.ts';

export interface SwarmMemberErrorSummary {
  subcode?: string;
  code: string | null;
  message: string | null;
  /** Set while a usage-limited member waits; Crossnode continues it by itself at this time. */
  resumes_at?: string;
}

/** `last_error.usage_limit_wait`: the member's turn was cut off by a provider usage limit. */
export interface SwarmUsageLimitWait {
  source_session_id: string;
  /** When the member continues by itself. Null once the wait was released, cancelled or given up. */
  resume_at: string | null;
  /** Whether the cut-off turn had already run tools. */
  worked: boolean;
  /** Consecutive limits without any progress; continuing now needs an owner action. */
  chain_limited?: boolean;
}

export function swarmUsageLimitWait(lastError: unknown): SwarmUsageLimitWait | null {
  const raw = (lastError as { usage_limit_wait?: unknown } | null | undefined)?.usage_limit_wait;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.source_session_id !== 'string') return null;
  const resumeAt = typeof record.resume_at === 'string' ? record.resume_at : '';
  return {
    source_session_id: record.source_session_id,
    resume_at: Number.isFinite(Date.parse(resumeAt)) ? resumeAt : null,
    worked: record.worked === true,
    ...(record.chain_limited === true ? { chain_limited: true } : {}),
  };
}

/** Planned continue time of a member that is waiting for its usage limit to reset, else null. */
export function swarmMemberResumeAtMs(member: { member_state: string; last_error?: unknown }): number | null {
  if (member.member_state !== 'queued') return null;
  const resumeAt = swarmUsageLimitWait(member.last_error)?.resume_at;
  return resumeAt ? Date.parse(resumeAt) : null;
}

export const SWARM_MEMBER_ERROR_CODE_MAX_CHARS = 120;
export const SWARM_MEMBER_ERROR_MESSAGE_MAX_CHARS = 512;
export const SWARM_MEMBER_ERROR_ATTR_MAX_CHARS = 240;

// C0/C1 controls, XML-invalid noncharacters, and lone surrogates.
const UNSAFE_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const REDACTED = '[redacted]';

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // Authorization header values.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // key=value / key: value credentials (an `Authorization: Bearer x` value collapses to one marker).
  // Also covers prefixed keys (`client_secret`, `x-api-key`) and quoted JSON keys, including
  // JSON embedded as an escaped string (`{\"api_key\":\"...\"}`).
  [
    /\b([A-Za-z0-9_-]*?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|token|secret|password|passwd|authorization|cookie)\\?["']?\s*[=:]\s*)(?:(?:Bearer|Basic)\s+)?(?:\\?"[^"]*"|\\?'[^']*'|[^\s"'&,;}]+)/gi,
    `$1${REDACTED}`,
  ],
  // Well-known token prefixes (OpenAI/Anthropic-style, GitHub, Google, Slack).
  [/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
];

function redactSecrets(value: string): string {
  let out = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Truncates by Unicode code points (never splits a surrogate pair), appending `…`. */
export function truncateCodePoints(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`;
}

function cleanField(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = redactSecrets(value.replace(UNSAFE_CHARS_RE, ' ')).replace(/\s+/g, ' ').trim();
  return cleaned ? truncateCodePoints(cleaned, maxChars) : null;
}

export function sanitizeSwarmMemberError(raw: unknown): SwarmMemberErrorSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const code = cleanField(record.code, SWARM_MEMBER_ERROR_CODE_MAX_CHARS);
  const message =
    cleanField(record.message, SWARM_MEMBER_ERROR_MESSAGE_MAX_CHARS) ??
    cleanField(record.reason, SWARM_MEMBER_ERROR_MESSAGE_MAX_CHARS);
  if (!code && !message) return null;
  const resumesAt = swarmUsageLimitWait(record)?.resume_at;
  return {
    code,
    message,
    ...(code === 'NATIVE_PROVIDER_FAILED' ? dshFailureCause(record.subcode) : {}),
    ...(resumesAt ? { resumes_at: resumesAt } : {}),
  };
}

export type SwarmWorkerFailureKind = 'authentication' | 'configuration' | 'other';

/** Only selects the "next step" wording; it never blocks, delays or retries a turn. */
export function classifySwarmWorkerFailure(code: string | null | undefined): SwarmWorkerFailureKind {
  if (!code) return 'other';
  if (code === 'NATIVE_CONFIG_CHANGED') return 'configuration';
  return /AUTHENTICATION|AUTH_REQUIRED|AUTH_FAILED|CREDENTIAL/.test(code) ? 'authentication' : 'other';
}

/**
 * Board notice for the member that manages a worker whose turn ended in `failed`, or that
 * waits for a usage limit to reset. The notice says whether any work was done, what stopped
 * it, whether it continues by itself, and what can be done next.
 */
export function buildWorkerFailureNotice(input: {
  member_name: string;
  agent_label: string;
  error: unknown;
  had_tool_activity: boolean;
}): string {
  const summary = sanitizeSwarmMemberError(input.error);
  const agent = cleanField(input.agent_label, SWARM_MEMBER_ERROR_CODE_MAX_CHARS) ?? 'unknown';
  const cause = formatSwarmMemberErrorSummary(summary) ?? 'the turn failed without an error message';
  const work = input.had_tool_activity
    ? `It ran tools before failing: check the current files or swarm_inspect_evidence(member_name="${input.member_name}") before reassigning, so finished work is not repeated.`
    : 'No tool activity was recorded in this turn, so the assignment has not been carried out.';
  if (summary?.resumes_at) {
    return [
      `[Host] Worker "${input.member_name}" hit a provider usage limit. It continues by itself at ${summary.resumes_at}.`,
      `Cause: ${cause}`,
      work,
      `Next step: nothing if the task can wait until then. Otherwise switch this worker to another model, reassign the task to a different Agent, or do it yourself.`,
    ].join('\n');
  }
  const kind = classifySwarmWorkerFailure(summary?.code);
  const next =
    kind === 'authentication'
      ? `Next step: every worker on Agent "${agent}" fails the same way until the user fixes its login or credentials. Reassign the task to a different Agent, do it yourself, or tell the user which Agent needs to sign in.`
      : kind === 'configuration'
        ? `Next step: the configuration of Agent "${agent}" changed after it was approved, and only the user can reload it (this member's card in the Swarm panel). Tell the user, or reassign the task to a different Agent.`
        : 'Next step: re-brief it with a directed swarm_post, reassign the task, do it yourself, or tell the user.';
  return [
    `[Host] Worker "${input.member_name}" stopped and will not continue by itself.`,
    `Cause: ${cause}`,
    work,
    next,
  ].join('\n');
}

/** One-line `CODE: message` summary for the `<roster>` `error` attribute (not yet XML-escaped). */
export function formatSwarmMemberErrorSummary(
  summary: SwarmMemberErrorSummary | null,
): string | null {
  if (!summary) return null;
  const text =
    summary.code && summary.message
      ? `${summary.code}: ${summary.message}`
      : (summary.code ?? summary.message ?? '');
  return text ? truncateCodePoints(text, SWARM_MEMBER_ERROR_ATTR_MAX_CHARS) : null;
}
