import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  isAntigravityQuotaNoticeLine,
  parseAntigravityQuotaNotice,
  parseClaudeLimitLine,
  parseCodexResetTime,
  parseRelativeResetWaitMs,
  USAGE_LIMIT_CONTINUE_PROMPT,
  USAGE_LIMIT_GRACE_MS,
  USAGE_LIMIT_MAX_CHAIN,
  USAGE_LIMIT_MAX_OVERDUE_MS,
  USAGE_LIMIT_READING_WAIT_MS,
} from '../packages/contracts/src/usage-limit.ts';
import { DashboardQuotas } from '../packages/coordinator/src/dashboard-quota.ts';
import { claudeNativeResultError } from '../packages/agent-host/src/claude.ts';
import { codexNativeTurnError } from '../packages/agent-host/src/codex-native-error.ts';
import { normalizeAntigravityEvent } from '../packages/agent-host/src/antigravity-events.ts';
import {
  ConversationUsageLimitContinue,
  type CachedQuotaReading,
  type QuotaResetVerification,
} from '../packages/coordinator/src/conversation-usage-limit.ts';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';

function setupDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE conversations(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      agent_profile_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      archived_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE conversation_turns(
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      status TEXT NOT NULL,
      error_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE agent_sessions(
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      result_json TEXT
    );
  `);
  return db;
}

function seedFailedTurn(
  db: DatabaseSync,
  args: {
    conversationId: string;
    sessionId: string;
    sequence?: number;
    profileId?: string;
    provider?: string;
    error: Record<string, unknown>;
    nowIso?: string;
  },
) {
  const nowIso = args.nowIso ?? new Date().toISOString();
  db.prepare(
    'INSERT OR IGNORE INTO conversations(id,project_id,agent_profile_id,revision) VALUES(?,?,?,1)',
  ).run(args.conversationId, 'proj-1', args.profileId ?? 'prof-claude');
  db.prepare(
    'INSERT INTO conversation_turns(id,conversation_id,sequence,status,error_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
  ).run(
    args.sessionId,
    args.conversationId,
    args.sequence ?? 1,
    'failed',
    JSON.stringify(args.error),
    nowIso,
    nowIso,
  );
  db.prepare(
    'INSERT INTO agent_sessions(id,provider,status,result_json) VALUES(?,?,?,?)',
  ).run(
    args.sessionId,
    args.provider ?? 'claude',
    'failed',
    JSON.stringify({ error: args.error }),
  );
}

test('usage-limit parsers normalize Claude, Codex, and Antigravity notices and exclude billing errors', () => {
  const now = Date.parse('2026-12-03T10:00:00.000Z');

  assert.equal(parseRelativeResetWaitMs('Quota resets in 2h 15m 30s'), ((2 * 60 + 15) * 60 + 30) * 1000);
  assert.equal(parseRelativeResetWaitMs('Please retry in 45s'), 45_000);

  const claudeLegacy = parseClaudeLimitLine('Claude AI usage limit reached|1796295600', now);
  assert.equal(claudeLegacy?.window, 'session');
  assert.equal(claudeLegacy?.resets_at, new Date(1796295600 * 1000).toISOString());

  const claudePooled = parseClaudeLimitLine(
    'All available accounts have exhausted a shared session or weekly usage limit; earliest reset at 2026-12-03T12:30:00Z',
    now,
  );
  assert.equal(claudePooled?.window, 'weekly');
  assert.equal(claudePooled?.resets_at, '2026-12-03T12:30:00.000Z');

  const claudeError = claudeNativeResultError(
    {
      type: 'result',
      is_error: true,
      terminal_reason: 'api_error',
      api_error_status: 429,
      session_id: 's1',
      result: "You've hit your session limit · resets in 30m",
    },
    [
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'rejected',
          rateLimitType: 'five_hour',
          resetsAt: Math.floor((now + 1_800_000) / 1000),
        },
      },
    ],
  );
  assert.equal(claudeError?.code, 'CLAUDE_RATE_LIMITED');
  assert.equal(claudeError?.usage_limit?.window, 'session');
  assert.equal(claudeError?.usage_limit?.resets_at, new Date(now + 1_800_000).toISOString());

  const codexReset = parseCodexResetTime('You have hit your usage limit. Please try again at Dec 3rd, 2026 11:15 AM UTC.', now);
  assert.equal(codexReset, '2026-12-03T11:16:00.000Z');

  const codexErr = codexNativeTurnError({
    method: 'turn/completed',
    params: {
      turn: {
        status: 'failed',
        error: {
          codexErrorInfo: 'usageLimitExceeded',
          message: 'Usage limit reached; try again in 20m',
        },
      },
    },
  });
  assert.equal(codexErr?.code, 'CODEX_USAGE_LIMIT');
  assert.ok(codexErr?.usage_limit?.resets_at);

  const agyLine = '⚠ Individual quota reached for this model. Resets in 1h 5m.';
  assert.equal(isAntigravityQuotaNoticeLine(agyLine), true);
  const agyMeta = parseAntigravityQuotaNotice(agyLine, now);
  assert.equal(agyMeta?.resets_at, new Date(now + 65 * 60_000).toISOString());

  // Real agy 1.6 notice: units follow each other without spaces.
  const compact = '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h1m21s.\n';
  assert.equal(isAntigravityQuotaNoticeLine(compact), true);
  assert.equal(parseAntigravityQuotaNotice(compact, now)?.resets_at, new Date(now + (61 * 60 + 21) * 1000).toISOString());
  assert.equal(parseRelativeResetWaitMs('resets in 2d3h'), 51 * 3_600_000);
  assert.equal(parseRelativeResetWaitMs('retry in 1500ms'), 1500);
  assert.equal(parseRelativeResetWaitMs('resets in 5 monkeys'), null);

  // Billing / 402 errors must NOT be classified as auto-resumable usage limits.
  assert.equal(parseAntigravityQuotaNotice('HTTP 402 payment required: insufficient balance', now), null);
  assert.equal(parseClaudeLimitLine("You've hit your limit - upgrade your plan to add a payment method", now), null);

  const normalizedAgyFail = normalizeAntigravityEvent({
    method: 'crossnode/antigravity',
    params: {
      event: 'turn_finished',
      sessionId: 'agy-1',
      status: 'failed',
      stopReason: 'rate_limit',
      error: { code: 'ANTIGRAVITY_RATE_LIMITED', message: 'limit', usage_limit: agyMeta },
    },
  });
  assert.equal(normalizedAgyFail.kind, 'turn.finished');
  assert.ok('status' in normalizedAgyFail);
  assert.equal(normalizedAgyFail.status, 'failed');
  assert.equal(normalizedAgyFail.error?.code, 'ANTIGRAVITY_RATE_LIMITED');
});

test('ConversationUsageLimitContinue schedules with 15s grace, verifies quota after reset, dispatches max 2/pass, and persists cancellation across restarts', async () => {
  const db = setupDb();
  let clock = Date.parse('2026-12-03T10:00:00.000Z');
  let autoEnabled = true;
  const sends: Array<Record<string, unknown>> = [];
  const emitted: Array<{ conversationId: string; state: unknown }> = [];
  let cachedReading: CachedQuotaReading | null = null;
  let verifyResult: QuotaResetVerification = { status: 'clear' };

  const makeService = () =>
    new ConversationUsageLimitContinue(db, {
      get: (id) => ({ id, project_id: 'proj-1', revision: 1, active_session_id: null } as any),
      path: (id) =>
        db
          .prepare(
            `SELECT t.*, s.status AS session_status
             FROM conversation_turns t LEFT JOIN agent_sessions s ON s.id=t.id
             WHERE t.conversation_id=? ORDER BY t.sequence`,
          )
          .all(id) as any,
      profile: (profileId) =>
        ({ id: profileId, provider: profileId.includes('agy') ? 'antigravity' : 'claude' } as any),
      send: async (input) => {
        const req = input as Record<string, unknown>;
        sends.push(req);
        const turnId = String(req.id);
        const convId = String(req.conversation_id);
        const seq = Number(
          (db.prepare('SELECT COALESCE(MAX(sequence),0) n FROM conversation_turns WHERE conversation_id=?').get(convId) as any).n,
        ) + 1;
        db.prepare(
          'INSERT INTO conversation_turns(id,conversation_id,sequence,status,error_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        ).run(turnId, convId, seq, 'running', null, new Date(clock).toISOString(), new Date(clock).toISOString());
        return { conversation: { id: convId } as any, turn: { id: turnId } as any };
      },
      allowed: () => true,
      isAutoContinueEnabled: () => autoEnabled,
      peekCachedQuotaSync: () => cachedReading,
      peekCachedQuota: async () => cachedReading,
      verifyQuotaAfterReset: async () => verifyResult,
      emit: (conversationId, state) => emitted.push({ conversationId, state }),
      now: () => clock,
    });

  const resetAt = new Date(clock + 60_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-1',
    sessionId: 'sess-1',
    error: {
      code: 'CLAUDE_RATE_LIMITED',
      message: 'Claude limit hit',
      usage_limit: { window: 'session', resets_at: resetAt },
    },
  });

  const service = makeService();

  // Before reset + 15s grace -> scheduled, nothing dispatched.
  const initial = await service.getState('conv-1');
  assert.equal(initial?.state, 'scheduled');
  assert.equal(initial?.resets_at, resetAt);
  assert.equal(initial?.continue_at, new Date(Date.parse(resetAt) + USAGE_LIMIT_GRACE_MS).toISOString());

  await service.reconcile();
  assert.equal(sends.length, 0);

  // At reset + 10s (still within 15s grace) -> still scheduled.
  clock += 70_000;
  await service.reconcile();
  assert.equal(sends.length, 0);

  // At reset + 15s, if quota reading says still_limited with a later reset, extend wait instead of firing.
  clock += 5_000;
  const extendedReset = new Date(clock + 120_000).toISOString();
  verifyResult = { status: 'still_limited', resets_at: extendedReset };
  await service.reconcile();
  assert.equal(sends.length, 0);
  const delayed = service.state('conv-1');
  assert.equal(delayed?.state, 'scheduled');
  assert.equal(delayed?.resets_at, extendedReset);
  assert.equal(delayed?.reason, 'STILL_LIMITED');

  // Advance past extended reset + grace with clear verification -> dispatches "Continue where you left off.".
  clock = Date.parse(extendedReset) + USAGE_LIMIT_GRACE_MS;
  verifyResult = { status: 'clear' };
  await service.reconcile();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].conversation_id, 'conv-1');
  assert.equal(sends[0].text, USAGE_LIMIT_CONTINUE_PROMPT);
  assert.equal(sends[0].idempotency_key, 'usage-limit-continue-sess-1');
  assert.equal(service.state('conv-1'), null);

  // Cancellation persists across service restart, while resumeNow still allows explicit manual continuation.
  const reset2 = new Date(clock + 30_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-2',
    sessionId: 'sess-2',
    error: { code: 'ANTIGRAVITY_RATE_LIMITED', message: 'Quota hit', usage_limit: { resets_at: reset2 } },
  });
  const cancelled = service.cancel('conv-2');
  assert.equal(cancelled?.state, 'cancelled');
  assert.equal(cancelled?.reason, 'USER_CANCELLED');

  // Simulate coordinator restart with a brand new service instance.
  const restarted = makeService();
  clock = Date.parse(reset2) + USAGE_LIMIT_GRACE_MS + 5_000;
  assert.equal(restarted.state('conv-2')?.state, 'cancelled');
  await restarted.reconcile();
  assert.equal(sends.length, 1, 'cancelled cut must stay cancelled after restart');

  // Manual resumeNow still works after cancellation.
  await restarted.resumeNow('conv-2', 'sess-2');
  assert.equal(sends.length, 2);
  assert.equal(sends[1].conversation_id, 'conv-2');

  // Preference toggle off -> manual_only (DISABLED).
  autoEnabled = false;
  const reset3 = new Date(clock + 30_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-3',
    sessionId: 'sess-3',
    error: { code: 'CODEX_USAGE_LIMIT', message: 'Codex limit', usage_limit: { resets_at: reset3 } },
  });
  assert.equal(restarted.state('conv-3')?.state, 'manual_only');
  assert.equal(restarted.state('conv-3')?.reason, 'DISABLED');

  // Overdue (>24h) -> manual_only (OVERDUE).
  autoEnabled = true;
  clock = Date.parse(reset3) + USAGE_LIMIT_MAX_OVERDUE_MS + 1000;
  assert.equal(restarted.state('conv-3')?.state, 'manual_only');
  assert.equal(restarted.state('conv-3')?.reason, 'OVERDUE');

  // Chain limit (5) stops further auto-continue.
  const reset4 = new Date(clock + 30_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-4',
    sessionId: 'sess-chain-5',
    error: { code: 'CLAUDE_RATE_LIMITED', message: 'limit', usage_limit: { resets_at: reset4 } },
  });
  db.prepare(
    'INSERT INTO conversation_usage_limit_chains(target_turn_id,conversation_id,source_session_id,root_session_id,chain_index,created_at) VALUES(?,?,?,?,?,?)',
  ).run('sess-chain-5', 'conv-4', 'sess-chain-4', 'sess-chain-0', USAGE_LIMIT_MAX_CHAIN, new Date(clock).toISOString());
  assert.equal(restarted.state('conv-4')?.state, 'failed');
  assert.equal(restarted.state('conv-4')?.reason, 'CHAIN_LIMIT');

  // Rate limiting: at most 2 due conversations dispatched per reconcile pass.
  const dueReset = new Date(clock - 30_000).toISOString();
  for (const idx of [5, 6, 7]) {
    seedFailedTurn(db, {
      conversationId: `conv-${idx}`,
      sessionId: `sess-${idx}`,
      error: { code: 'CLAUDE_RATE_LIMITED', message: 'limit', usage_limit: { resets_at: dueReset } },
    });
  }
  const beforeBatch = sends.length;
  await restarted.reconcile();
  assert.equal(sends.length - beforeBatch, 2, 'at most 2 due chats dispatched per pass');
  await restarted.reconcile();
  assert.equal(sends.length - beforeBatch, 3, 'third due chat dispatches on next pass');
  assert.ok(emitted.length > 0);
});

test('a wait owned by the Swarm is shown but never sent by the conversation service', async () => {
  const db = setupDb();
  let clock = Date.parse('2026-12-03T10:00:00.000Z');
  const sends: unknown[] = [];
  const cancelledWaits: string[] = [];
  const resetsAt = new Date(clock + 60_000).toISOString();
  const wait = {
    source_session_id: 'sess-swarm',
    provider: 'antigravity',
    window: null,
    resets_at: resetsAt,
    resume_at: new Date(clock + 60_000 + USAGE_LIMIT_GRACE_MS).toISOString() as string | null,
    paused: false,
    chain_limited: false,
    error_message: 'limit',
  };
  let swarmOwns = true;
  const service = new ConversationUsageLimitContinue(db, {
    get: (id) => ({ id, revision: 1, active_session_id: null }) as any,
    path: (id) =>
      db.prepare(
        `SELECT t.*, s.status AS session_status FROM conversation_turns t
         LEFT JOIN agent_sessions s ON s.id=t.id WHERE t.conversation_id=? ORDER BY t.sequence`,
      ).all(id) as any,
    profile: () => ({ id: 'prof-agy', provider: 'antigravity' }) as any,
    send: async (input) => {
      sends.push(input);
      return {} as any;
    },
    allowed: () => true,
    isAutoContinueEnabled: () => true,
    peekCachedQuotaSync: () => null,
    peekCachedQuota: async () => null,
    verifyQuotaAfterReset: async () => ({ status: 'clear' }),
    swarmWait: () => (swarmOwns ? wait : null),
    cancelSwarmWait: (id) => {
      cancelledWaits.push(id);
      swarmOwns = false;
    },
    emit: () => {},
    now: () => clock,
  });
  seedFailedTurn(db, {
    conversationId: 'conv-swarm',
    sessionId: 'sess-swarm',
    error: { code: 'ANTIGRAVITY_RATE_LIMITED', message: 'limit', usage_limit: { resets_at: resetsAt } },
    nowIso: new Date(clock).toISOString(),
  });

  assert.equal(service.state('conv-swarm')?.state, 'scheduled');
  assert.equal(service.isHolding('conv-swarm'), true);
  clock += 60_000 + USAGE_LIMIT_GRACE_MS;
  await service.reconcile();
  assert.equal(sends.length, 0, 'the Swarm restarts its coordinator, a second message would run beside it');

  wait.resume_at = null;
  await service.reconcile();
  assert.equal(service.state('conv-swarm'), null);
  assert.equal(sends.length, 0, 'a coordinator that is being restarted is still owned by the Swarm');

  wait.chain_limited = true;
  assert.equal(service.state('conv-swarm')?.reason, 'CHAIN_LIMIT');
  wait.chain_limited = false;
  wait.resume_at = new Date(clock).toISOString();
  wait.paused = true;
  await service.reconcile();
  assert.equal(service.state('conv-swarm'), null);
  assert.equal(sends.length, 0, 'a paused Swarm stays paused');

  // An ordinary reply that hit the limit while the Swarm is paused still continues by itself.
  seedFailedTurn(db, {
    conversationId: 'conv-swarm',
    sessionId: 'sess-ordinary',
    sequence: 2,
    error: { code: 'ANTIGRAVITY_RATE_LIMITED', message: 'limit', usage_limit: { resets_at: resetsAt } },
    nowIso: new Date(clock).toISOString(),
  });
  await service.reconcile();
  assert.equal(sends.length, 1);

  wait.paused = false;
  service.cancel('conv-swarm', 'sess-swarm');
  assert.deepEqual(cancelledWaits, ['conv-swarm']);
  assert.equal(service.state('conv-swarm')?.state, 'cancelled');
  await service.reconcile();
  assert.equal(sends.length, 1, 'cancelling the Swarm wait must not hand it to the conversation service');
});

test('WorkbenchPreferences defaults usage_limit_auto_continue to true and persists updates', () => {
  const db = new DatabaseSync(':memory:');
  const prefs = new WorkbenchPreferences(db);
  assert.equal(prefs.get().usage_limit_auto_continue, true);
  const disabled = prefs.set('zh-CN', undefined, undefined, undefined, undefined, false);
  assert.equal(disabled.usage_limit_auto_continue, false);
  assert.equal(prefs.get().usage_limit_auto_continue, false);
  const reenabled = prefs.set('zh-CN', undefined, undefined, undefined, undefined, true);
  assert.equal(reenabled.usage_limit_auto_continue, true);
});

test('usage-limit regression guards: no zombie resurrection, boundary fencing, conflict on stale resume, still_limited backoff, and detail retention', async () => {
  const db = setupDb();
  let clock = Date.parse('2026-12-04T08:00:00.000Z');
  let boundarySeq = 0;
  const sends: Array<Record<string, unknown>> = [];
  const emitted: Array<{ conversationId: string; state: unknown }> = [];
  let cachedQuota: CachedQuotaReading | null = {
    observedAtMs: clock,
    quota: {
      status: 'available',
      windows: [
        { id: 'five_hour', label: '5h', unit: 'percent', used_percent: 100, limited: true, resets_at: new Date(clock + 3_600_000).toISOString() },
      ],
    },
  };
  let verifyCalls = 0;
  let verifyResult: QuotaResetVerification = { status: 'still_limited', resets_at: null };

  const makeService = () =>
    new ConversationUsageLimitContinue(db, {
      get: (id) => ({ id, revision: 1, active_session_id: null } as any),
      path: (id) =>
        db.prepare(
          `SELECT t.*, s.status AS session_status FROM conversation_turns t
           LEFT JOIN agent_sessions s ON s.id=t.id WHERE t.conversation_id=? ORDER BY t.sequence`,
        ).all(id) as any,
      profile: () => ({ id: 'prof-claude', provider: 'claude' } as any),
      send: async (input) => {
        const rec = input as Record<string, unknown>;
        sends.push(rec);
        db.prepare(
          'INSERT INTO conversation_turns(id,conversation_id,sequence,status,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        ).run(String(rec.id), String(rec.conversation_id), 99, 'succeeded', new Date(clock).toISOString(), new Date(clock).toISOString());
        return { conversation: { id: String(rec.conversation_id), active_session_id: String(rec.id) } as any, turn: { id: String(rec.id) } as any };
      },
      allowed: () => true,
      isAutoContinueEnabled: () => true,
      peekCachedQuotaSync: () => cachedQuota,
      peekCachedQuota: async () => cachedQuota,
      verifyQuotaAfterReset: async () => {
        verifyCalls += 1;
        return verifyResult;
      },
      boundarySequence: () => boundarySeq,
      emit: (conversationId, state) => emitted.push({ conversationId, state }),
      now: () => clock,
    });

  // 1. An 11-day-old failed turn with no resets_at must NEVER adopt today's live profile quota.
  const elevenDaysAgo = new Date(clock - 11 * 86_400_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-ancient',
    sessionId: 'sess-ancient',
    nowIso: elevenDaysAgo,
    error: { code: 'CLAUDE_RATE_LIMITED', message: 'Generic limit message' },
  });
  const service = makeService();
  const ancientState = service.state('conv-ancient');
  assert.equal(ancientState?.state, 'manual_only');
  assert.equal(ancientState?.reason, 'OVERDUE');
  assert.equal(ancientState?.resets_at, null);
  assert.equal(service.isHolding('conv-ancient'), false);

  // Reconciling inert historical cuts after restart must not spam management_events.
  await service.reconcile();
  assert.equal(emitted.filter((e) => e.conversationId === 'conv-ancient').length, 0);

  // 2. Fresh cut with detail keeps provider detail in error_message and respects boundary fencing.
  const freshReset = new Date(clock + 60_000).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-fresh',
    sessionId: 'sess-fresh',
    sequence: 5,
    nowIso: new Date(clock).toISOString(),
    error: {
      code: 'CLAUDE_RATE_LIMITED',
      message: 'Claude 模型服务达到用量或速率上限',
      usage_limit: { window: 'session', resets_at: freshReset, detail: "You've hit your 5-hour limit · resets 9:30am (UTC)" },
    },
  });
  const freshState = service.state('conv-fresh');
  assert.equal(freshState?.state, 'scheduled');
  assert.equal(service.isHolding('conv-fresh'), true);
  assert.match(freshState?.error_message ?? '', /You've hit your 5-hour limit/);

  // 3. still_limited without a newer resets_at backs off instead of hammering every 10s.
  cachedQuota = null;
  clock = Date.parse(freshReset) + USAGE_LIMIT_GRACE_MS + 1000;
  await service.reconcile();
  assert.equal(verifyCalls, 1);
  assert.equal(service.state('conv-fresh')?.state, 'scheduled');
  assert.equal(service.state('conv-fresh')?.reason, 'STILL_LIMITED');
  // 10s later: still in 60s backoff, verifyQuotaAfterReset is NOT called again.
  clock += 10_000;
  await service.reconcile();
  assert.equal(verifyCalls, 1);

  // 4. Boundary fencing clears the cut, and resumeNow rejects stale sourceSessionId with CONFLICT.
  boundarySeq = 5;
  assert.equal(service.state('conv-fresh'), null);
  await assert.rejects(
    () => service.resumeNow('conv-fresh', 'sess-fresh'),
    (err: any) => err?.code === 'CONFLICT',
  );
});

test('DashboardQuotas.verifyQuotaAfterReset awaits refresh and never stalls on 429/read_failed/unsupported or retained observations', async () => {
  const db = new DatabaseSync(':memory:');
  let clock = Date.parse('2026-12-04T09:31:15.000Z');
  const resetsAtMs = Date.parse('2026-12-04T09:31:00.000Z');
  let readerCalls = 0;
  let nextResponse: any = null;
  const quotas = new DashboardQuotas(
    db,
    {} as any,
    async () => {
      readerCalls += 1;
      return nextResponse();
    },
    () => clock,
  );
  const profile = {
    id: 'p-claude',
    name: 'Claude Code',
    provider: 'claude' as const,
    node_id: 'local',
    executable: 'claude',
    executable_args: [],
    environment_keys: [],
    web_search: 'disabled' as const,
  };

  // 1. Fresh post-reset reading resolves 'clear' on the very first call (awaits refresh instead of returning pending).
  nextResponse = () => ({
    update: {
      version: 1,
      provider: 'claude',
      observed_at: new Date(clock).toISOString(),
      quota: {
        status: 'available',
        windows: [
          { id: 'five_hour', unit: 'percent', used_percent: 0, resets_at: null, window_minutes: 300 },
          { id: 'seven_day', unit: 'percent', used_percent: 24, resets_at: '2026-12-09T00:00:00.000Z', window_minutes: 10080 },
        ],
      },
    },
    source: 'claude_cli_usage',
    model_called: false,
  });
  const first = await quotas.verifyQuotaAfterReset(profile, resetsAtMs);
  assert.equal(first.status, 'clear');
  assert.equal(readerCalls, 1);

  // 2. Post-reset probe returning 429 rate_limited falls back to 'clear' immediately (no 2-min stall or 10s spam).
  const resets2 = clock + 60_000;
  clock = resets2 + 15_000;
  nextResponse = () => ({
    update: {
      version: 1,
      provider: 'claude',
      observed_at: new Date(clock).toISOString(),
      quota: { status: 'error', windows: [], reason: 'rate_limited' },
    },
    source: 'claude_cli_usage',
    model_called: false,
  });
  const rateLimited = await quotas.verifyQuotaAfterReset(profile, resets2);
  assert.equal(rateLimited.status, 'clear');
  assert.equal(readerCalls, 2);

  // 3. Subsequent verification during 429 cooldown immediately returns 'clear' without hammering the endpoint.
  clock += 10_000;
  const duringCooldown = await quotas.verifyQuotaAfterReset(profile, resets2 + 5_000);
  assert.equal(duringCooldown.status, 'clear');
  assert.equal(readerCalls, 2);

  // 4. Retained older observation with an active future weekly 100% window still reports 'still_limited'.
  const weeklyReset = new Date(clock + 48 * 3_600_000).toISOString();
  clock += 200_000; // past 429 cooldown
  const resets4 = clock - 15_000;
  nextResponse = () => ({
    update: {
      version: 1,
      provider: 'claude',
      observed_at: new Date(resets4 - 30_000).toISOString(),
      quota: {
        status: 'available',
        windows: [
          { id: 'five_hour', unit: 'percent', used_percent: 100, resets_at: new Date(resets4).toISOString(), window_minutes: 300 },
          { id: 'seven_day', unit: 'percent', used_percent: 100, resets_at: weeklyReset, window_minutes: 10080 },
        ],
      },
    },
    source: 'claude_statusline_cache',
    model_called: false,
  });
  const stillWeekly = await quotas.verifyQuotaAfterReset(profile, resets4);
  assert.equal(stillWeekly.status, 'still_limited');
  assert.equal(stillWeekly.resets_at, weeklyReset);

  await quotas.close();
});

test('ConversationUsageLimitContinue anchors pending quota wait to due time so restarts never extend wait', async () => {
  const db = setupDb();
  const baseTime = Date.parse('2026-12-04T09:31:00.000Z');
  let clock = baseTime;
  const sends: Array<Record<string, unknown>> = [];
  const resetIso = new Date(baseTime).toISOString();
  seedFailedTurn(db, {
    conversationId: 'conv-restart',
    sessionId: 'sess-restart',
    nowIso: new Date(baseTime - 60_000).toISOString(),
    error: {
      code: 'CLAUDE_RATE_LIMITED',
      message: 'limit',
      usage_limit: { window: 'session', resets_at: resetIso },
    },
  });

  const makeService = () =>
    new ConversationUsageLimitContinue(db, {
      get: (id) => ({ id, revision: 1, active_session_id: null }) as any,
      path: (id) =>
        db
          .prepare('SELECT id,sequence,status,error_json,created_at,updated_at FROM conversation_turns WHERE conversation_id=? ORDER BY sequence ASC')
          .all(id) as any,
      profile: () => ({ id: 'p-1', provider: 'claude' }) as any,
      send: async (input) => {
        sends.push(input as Record<string, unknown>);
        return { conversation: { id: 'conv-restart' } as any, turn: { id: 'turn-new' } as any };
      },
      allowed: () => true,
      isAutoContinueEnabled: () => true,
      peekCachedQuotaSync: () => null,
      peekCachedQuota: async () => null,
      verifyQuotaAfterReset: async () => ({ status: 'pending' }),
      emit: () => {},
      now: () => clock,
    });

  // 5s past due: enters AWAITING_QUOTA_CHECK.
  clock = baseTime + USAGE_LIMIT_GRACE_MS + 5_000;
  const svc1 = makeService();
  await svc1.reconcile();
  assert.equal(sends.length, 0);
  assert.equal(svc1.state('conv-restart')?.reason, 'AWAITING_QUOTA_CHECK');

  // Simulate restart past USAGE_LIMIT_READING_WAIT_MS from due time: new instance dispatches immediately.
  clock = baseTime + USAGE_LIMIT_GRACE_MS + USAGE_LIMIT_READING_WAIT_MS + 1_000;
  const svc2 = makeService();
  await svc2.reconcile();
  assert.equal(sends.length, 1);
});
