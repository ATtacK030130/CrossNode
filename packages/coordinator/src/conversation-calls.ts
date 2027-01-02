import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import type { z } from 'zod';
import { fail, publicError, type Grant } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { permissionAuthorization, type PermissionMode } from '../../contracts/src/permissions.ts';
import { defaultNativeControls } from '../../agent-host/src/native-controls.ts';
import type { InferenceOptions } from '../../agent-host/src/inference-options.ts';
import type { AgentProvider } from '../../agent-host/src/profile.ts';
import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';
import type { AgentProfiles } from './agent-profiles.ts';
import { Artifacts } from './artifacts.ts';
import type { Sessions } from './sessions.ts';
import type { Conversations, Conversation, ConversationTurn } from './conversations.ts';
import type { InterjectionDisplayAnchor } from './conversation-interjections.ts';
import {
  conversationProcedures,
  conversationSettingsSchema,
  type ConversationCallItemInput,
  type ConversationSettings,
} from './conversation-contracts.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';

type Row = Record<string, SQLOutputValue>;
type SendBatchInput = z.infer<(typeof conversationProcedures)['conversations.calls.send']>;
type HostConversationReadArgs = {
  limit: number;
  before_turn_id?: string;
  turn_id?: string;
  query?: string;
  max_chars_per_turn: number;
};
type CallResultReadArgs = {
  call_id: string;
  offset: number;
  limit: number;
};

export interface ConversationCallSeatSummary {
  id: string;
  host_conversation_id: string;
  agent_profile_id: string;
  sidecar_conversation_id: string;
  /** Revision of the persistent sidecar conversation, used for mid-turn interjections. */
  sidecar_revision: number;
  /** Whether the currently running sidecar turn accepts native mid-turn steering. */
  interjection_capability?: { supported: boolean; reason?: string };
  turn_count: number;
  status: string;
  active_session_id: string | null;
  last_session_id: string | null;
  /** Calls on this seat whose reply finished successfully. */
  succeeded_calls: number;
  last_call_id: string | null;
  /** The Owner asked this collaborator to leave the audience; history is kept. */
  dismissed: boolean;
  /** Shown in the audience: used successfully at least once and not dismissed. */
  in_audience: boolean;
  created_at: string;
  updated_at: string;
}

export type ConversationCallPlacement = 'message' | 'reply' | 'after';

export interface ConversationCallRun {
  id: string;
  batch_id: string;
  project_id: string;
  host_conversation_id: string;
  seat_id: string;
  sidecar_conversation_id: string;
  sidecar_turn_id: string;
  agent_profile_id: string;
  agent_name: string;
  provider: AgentProvider;
  anchor_turn_id: string | null;
  /**
   * Where the user sent this call from: with a main message (`message_turn_id`), while a main
   * reply was being written (`display_anchor` marks the spot), or on its own after `anchor_turn_id`.
   */
  placement: ConversationCallPlacement;
  message_turn_id: string | null;
  display_anchor?: InterjectionDisplayAnchor;
  order_index: number;
  included: boolean;
  synced_to_turn_id: string | null;
  runtime_options: InferenceOptions;
  permission_mode: 'full_access' | 'auto' | 'ask' | 'read_only';
  status: string;
  text: string;
  assistant_text: string;
  assistant_output?: AssistantOutput;
  attachments: ConversationTurn['attachments'];
  timing: ConversationTurn['timing'] | null;
  session: ConversationTurn['session'];
  error: { code: string; message: string } | null;
  output_truncated: boolean;
  changed_files: string[];
  created_at: string;
  updated_at: string;
}

export interface ConversationCallsListResult {
  calls: ConversationCallRun[];
  seats: ConversationCallSeatSummary[];
}

export interface ConversationCallPorts {
  host: (projectId: string) => Host;
  refreshDshConfiguration?: (profileId: string) => Promise<unknown>;
  checkExtensions?: (input: {
    project_id: string;
    session_id: string;
    provider: AgentProvider;
    agent_profile_id: string;
    extension_ids?: string[];
    disabled_extension_ids: string[];
  }) => void;
  closeSessionExtensions?: (sessionId: string) => Promise<void>;
  closeSidecarRuntime?: (conversationId: string) => Promise<void>;
  event?: (
    kind: string,
    payload: { project_id: string; conversation_id: string; batch_id?: string; call_id?: string; seat_id?: string },
  ) => void;
}

const ACTIVE_STATUSES = new Set(['accepted', 'preparing', 'running', 'cancelling']);
const SETTLED_FOR_SYNC = new Set(['succeeded', 'failed', 'cancelled']);
const MAX_INLINE_CALL_CHARS = 4000;
const TRUNCATED_INLINE_CALL_CHARS = 3600;
const parseJson = <T>(value: SQLOutputValue | undefined | null, fallback: T): T =>
  value ? (JSON.parse(String(value)) as T) : fallback;

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function clampText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

/**
 * Ad-hoc collaborator ("Call") runs inside ordinary conversations.
 * Each `(host_conversation_id, agent_profile_id)` pair owns one persistent
 * hidden sidecar conversation so 2nd+ calls reuse native context cleanly
 * while per-call attachments and grants remain strictly scoped.
 */
export class ConversationCalls {
  private readonly db: DatabaseSync;
  private readonly conversations: Conversations;
  private readonly sessions: Sessions;
  private readonly profiles: AgentProfiles;
  private readonly ports: ConversationCallPorts;
  private readonly waitingSessions = new Set<string>();
  private selectSeatRunsStmt?: StatementSync;

  constructor(
    db: DatabaseSync,
    conversations: Conversations,
    sessions: Sessions,
    profiles: AgentProfiles,
    ports: ConversationCallPorts,
  ) {
    this.db = db;
    this.conversations = conversations;
    this.sessions = sessions;
    this.profiles = profiles;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_call_seats(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      host_conversation_id TEXT NOT NULL,
      agent_profile_id TEXT NOT NULL,
      sidecar_conversation_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(host_conversation_id, agent_profile_id)
    );
    CREATE TABLE IF NOT EXISTS conversation_call_runs(
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      host_conversation_id TEXT NOT NULL,
      seat_id TEXT NOT NULL,
      sidecar_conversation_id TEXT NOT NULL,
      sidecar_turn_id TEXT NOT NULL UNIQUE,
      agent_profile_id TEXT NOT NULL,
      anchor_turn_id TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      included INTEGER NOT NULL DEFAULT 1,
      synced_to_turn_id TEXT,
      runtime_options_json TEXT NOT NULL,
      permission_mode TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      UNIQUE(host_conversation_id, key)
    );
    CREATE INDEX IF NOT EXISTS conversation_call_runs_host_seq
      ON conversation_call_runs(host_conversation_id, created_at ASC, order_index ASC, id ASC);
    CREATE INDEX IF NOT EXISTS conversation_call_runs_turn
      ON conversation_call_runs(sidecar_turn_id);
    CREATE INDEX IF NOT EXISTS conversation_call_runs_sync
      ON conversation_call_runs(host_conversation_id, included, synced_to_turn_id);`);
    if (!db.prepare('PRAGMA table_info(conversation_call_seats)').all().some((column) => column.name === 'dismissed_at'))
      db.exec('ALTER TABLE conversation_call_seats ADD COLUMN dismissed_at TEXT');
    const runColumns = db.prepare('PRAGMA table_info(conversation_call_runs)').all().map((column) => String(column.name));
    for (const column of ['placement', 'message_turn_id', 'display_anchor_json'])
      if (!runColumns.includes(column)) db.exec(`ALTER TABLE conversation_call_runs ADD COLUMN ${column} TEXT`);
  }

  private assertHostConversation(conversationId: string): Conversation {
    const hostChat = this.conversations.get(conversationId);
    if (this.conversations.sidecarOf(conversationId) !== null)
      fail('INVALID_REQUEST', 'Collaborator calls must target the primary conversation.');
    if (hostChat.deleted) fail('CONVERSATION_DELETED', 'Restore this conversation before calling agents.');
    if (hostChat.archived) fail('CONVERSATION_ARCHIVED', 'Unarchive this conversation before calling agents.');
    return hostChat;
  }

  private changedFilesForGrant(projectId: string, grantId: string | null | undefined): string[] {
    if (!grantId) return [];
    try {
      const host = this.ports.host(projectId);
      if (host.closed) return [];
      const changed = new Set<string>(
        host.store.db
          .prepare(
            `SELECT DISTINCT fc.path FROM file_changes fc
             JOIN operations op ON op.id = fc.operation_id
             WHERE op.grant_id=? AND op.status='succeeded'
             ORDER BY fc.path LIMIT 50`,
          )
          .all(grantId)
          .map((row) => String(row.path)),
      );
      const savedOps = host.store.db
        .prepare(
          `SELECT result_json FROM operations
           WHERE grant_id=? AND tool='artifacts_save' AND status='succeeded'
           ORDER BY created_at LIMIT 50`,
        )
        .all(grantId);
      for (const row of savedOps) {
        try {
          const parsed = JSON.parse(String(row.result_json ?? 'null')) as { path?: unknown } | null;
          if (typeof parsed?.path === 'string' && parsed.path.length > 0) {
            changed.add(parsed.path);
          }
        } catch {
          // Ignore malformed legacy receipts.
        }
      }
      return [...changed].sort().slice(0, 50);
    } catch {
      return [];
    }
  }

  private hydrateRun(row: Row): ConversationCallRun {
    const projectId = String(row.project_id);
    const sidecarTurnId = String(row.sidecar_turn_id);
    const turnRow = this.db
      .prepare('SELECT id,grant_id FROM conversation_turns WHERE id=?')
      .get(sidecarTurnId);
    let turn: ConversationTurn | null = null;
    if (turnRow) {
      try {
        turn = this.conversations.getTurn(sidecarTurnId);
      } catch {
        turn = null;
      }
    }
    const profileId = String(row.agent_profile_id);
    let agentName = profileId;
    let provider: AgentProvider = 'claude';
    try {
      const profile = this.profiles.get(profileId);
      agentName = profile.name;
      provider = profile.provider;
    } catch {
      if (turn?.session?.provider) {
        provider = turn.session.provider as AgentProvider;
        agentName = turn.session.agent_profile?.profile_id ?? provider;
      }
    }
    const grantId = turnRow?.grant_id ? String(turnRow.grant_id) : undefined;
    return {
      id: String(row.id),
      batch_id: String(row.batch_id),
      project_id: projectId,
      host_conversation_id: String(row.host_conversation_id),
      seat_id: String(row.seat_id),
      sidecar_conversation_id: String(row.sidecar_conversation_id),
      sidecar_turn_id: sidecarTurnId,
      agent_profile_id: profileId,
      agent_name: agentName,
      provider,
      anchor_turn_id: row.anchor_turn_id ? String(row.anchor_turn_id) : null,
      placement: row.placement === 'message' || row.placement === 'reply' ? row.placement : 'after',
      message_turn_id: row.message_turn_id ? String(row.message_turn_id) : null,
      ...(row.display_anchor_json
        ? { display_anchor: parseJson<InterjectionDisplayAnchor | undefined>(row.display_anchor_json, undefined) }
        : {}),
      order_index: Number(row.order_index),
      included: Number(row.included) === 1,
      synced_to_turn_id: row.synced_to_turn_id ? String(row.synced_to_turn_id) : null,
      runtime_options: parseJson<InferenceOptions>(row.runtime_options_json, {}),
      permission_mode: String(row.permission_mode) as ConversationCallRun['permission_mode'],
      status: turn?.status ?? 'preparing',
      text: turn?.text ?? '',
      assistant_text: turn?.assistant_text ?? '',
      ...(turn?.assistant_output ? { assistant_output: turn.assistant_output } : {}),
      attachments: turn?.attachments ?? [],
      timing: turn?.timing ?? null,
      session: turn?.session ?? null,
      error: turn?.error ?? null,
      output_truncated: turn?.output_truncated ?? false,
      changed_files: this.changedFilesForGrant(projectId, grantId),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private hydrateSeat(row: Row): ConversationCallSeatSummary {
    const sidecarId = String(row.sidecar_conversation_id);
    let sidecarRevision = 1;
    let turnCount = 0;
    let status = 'empty';
    let activeSessionId: string | null = null;
    let lastSessionId: string | null = null;
    try {
      const sidecar = this.conversations.get(sidecarId);
      sidecarRevision = sidecar.revision;
      turnCount = sidecar.turn_count;
      status = sidecar.status;
      activeSessionId = sidecar.active_session_id;
      lastSessionId = sidecar.last_session_id;
    } catch {
      /* Sidecar row not yet available. */
    }
    let interjectionCapability: { supported: boolean; reason?: string } | undefined;
    if (activeSessionId) {
      try {
        interjectionCapability = this.sessions.conversationRuntimes.interjectionCapability(sidecarId, activeSessionId);
      } catch {
        interjectionCapability = undefined;
      }
    }
    const runs = (this.selectSeatRunsStmt ??= this.db.prepare(
      `SELECT r.id, r.sidecar_turn_id, t.id AS turn_exists, COALESCE(s.status, t.status) AS effective_status
       FROM conversation_call_runs r
       LEFT JOIN conversation_turns t ON t.id = r.sidecar_turn_id
       LEFT JOIN agent_sessions s ON s.id = t.id
       WHERE r.seat_id = ?
       ORDER BY r.created_at ASC, r.order_index ASC, r.id ASC`,
    )).all(String(row.id));
    let succeededCalls = 0;
    for (const run of runs) {
      if (!run.turn_exists) continue;
      const effectiveStatus = String(run.effective_status ?? '');
      if (effectiveStatus === 'succeeded') {
        succeededCalls++;
      } else if (effectiveStatus === 'unknown') {
        try {
          if (this.conversations.getTurn(String(run.sidecar_turn_id)).status === 'succeeded') {
            succeededCalls++;
          }
        } catch {
          /* Turn not yet recorded. */
        }
      }
    }
    const dismissed = !!row.dismissed_at;
    return {
      id: String(row.id),
      host_conversation_id: String(row.host_conversation_id),
      agent_profile_id: String(row.agent_profile_id),
      sidecar_conversation_id: sidecarId,
      sidecar_revision: sidecarRevision,
      ...(interjectionCapability ? { interjection_capability: interjectionCapability } : {}),
      turn_count: turnCount,
      status,
      active_session_id: activeSessionId,
      last_session_id: lastSessionId,
      succeeded_calls: succeededCalls,
      last_call_id: runs.length ? String(runs[runs.length - 1].id) : null,
      dismissed,
      in_audience: succeededCalls > 0 && !dismissed,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  list(input: unknown): ConversationCallsListResult {
    const { conversation_id } = conversationProcedures['conversations.calls.list'].parse(input);
    this.conversations.get(conversation_id);
    const runs = this.db
      .prepare(
        `SELECT * FROM conversation_call_runs
         WHERE host_conversation_id=?
         ORDER BY created_at ASC, order_index ASC, id ASC`,
      )
      .all(conversation_id);
    const seats = this.db
      .prepare(
        `SELECT * FROM conversation_call_seats
         WHERE host_conversation_id=?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(conversation_id);
    return {
      calls: runs.map((row) => this.hydrateRun(row)),
      seats: seats.map((row) => this.hydrateSeat(row)),
    };
  }

  setIncluded(input: unknown): ConversationCallRun {
    const args = conversationProcedures['conversations.calls.set_included'].parse(input);
    this.assertHostConversation(args.conversation_id);
    const row = this.db
      .prepare('SELECT * FROM conversation_call_runs WHERE id=? AND host_conversation_id=?')
      .get(args.call_id, args.conversation_id);
    if (!row) fail('NOT_FOUND', 'Collaborator call record not found.');
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE conversation_call_runs SET included=?,updated_at=? WHERE id=?')
      .run(args.included ? 1 : 0, now, args.call_id);
    this.ports.event?.('conversation.calls.updated', {
      project_id: String(row.project_id),
      conversation_id: args.conversation_id,
      call_id: args.call_id,
    });
    return this.hydrateRun(this.db.prepare('SELECT * FROM conversation_call_runs WHERE id=?').get(args.call_id)!);
  }

  /** Hides a collaborator from the audience. Its sidecar context and call history stay intact. */
  dismissSeat(input: unknown): ConversationCallSeatSummary {
    const args = conversationProcedures['conversations.calls.dismiss_seat'].parse(input);
    this.conversations.get(args.conversation_id);
    const row = this.db
      .prepare('SELECT * FROM conversation_call_seats WHERE id=? AND host_conversation_id=?')
      .get(args.seat_id, args.conversation_id);
    if (!row) fail('NOT_FOUND', 'Collaborator seat not found.');
    if (!row.dismissed_at) {
      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE conversation_call_seats SET dismissed_at=?,updated_at=? WHERE id=?')
        .run(now, now, args.seat_id);
      this.ports.event?.('conversation.calls.updated', {
        project_id: String(row.project_id),
        conversation_id: args.conversation_id,
        seat_id: args.seat_id,
      });
    }
    return this.hydrateSeat(this.db.prepare('SELECT * FROM conversation_call_seats WHERE id=?').get(args.seat_id)!);
  }

  cancel(input: unknown): ConversationCallRun {
    const args = conversationProcedures['conversations.calls.cancel'].parse(input);
    this.conversations.get(args.conversation_id);
    const row = this.db
      .prepare('SELECT * FROM conversation_call_runs WHERE id=? AND host_conversation_id=?')
      .get(args.call_id, args.conversation_id);
    if (!row) fail('NOT_FOUND', 'Collaborator call record not found.');
    this.conversations.cancel(String(row.sidecar_conversation_id), { nativeInterrupt: true });
    this.ports.event?.('conversation.calls.updated', {
      project_id: String(row.project_id),
      conversation_id: args.conversation_id,
      call_id: args.call_id,
    });
    return this.hydrateRun(this.db.prepare('SELECT * FROM conversation_call_runs WHERE id=?').get(args.call_id)!);
  }

  private buildCallSettings(
    provider: AgentProvider,
    commandProfiles: string[],
    item: ConversationCallItemInput,
    baseSettings: ConversationSettings,
  ): ConversationSettings {
    const permissionMode: PermissionMode = item.permission_mode;
    const authorization = permissionAuthorization(permissionMode, commandProfiles);
    const nativeControls =
      item.native_controls ?? defaultNativeControls(provider, permissionMode);
    return conversationSettingsSchema.parse({
      work_mode: 'default',
      native_controls: nativeControls,
      authorization: {
        ...authorization,
        full_access_confirmed:
          permissionMode === 'full_access' ? (item.full_access_confirmed ?? true) : false,
        browser_ids: baseSettings.authorization.browser_ids,
        visual_origins: baseSettings.authorization.visual_origins,
        ttl_seconds: baseSettings.authorization.ttl_seconds,
      },
      extension_ids: baseSettings.extension_ids,
      disabled_extension_ids: baseSettings.disabled_extension_ids,
      timeout_ms: baseSettings.timeout_ms,
      idle_warning_ms: baseSettings.idle_warning_ms,
    });
  }

  private ensureSeat(hostChat: Conversation, profileId: string, profileRevision: number, settings: ConversationSettings, runtimeOptions?: InferenceOptions): {
    seatId: string;
    sidecarConversationId: string;
  } {
    const existing = this.db
      .prepare('SELECT * FROM conversation_call_seats WHERE host_conversation_id=? AND agent_profile_id=?')
      .get(hostChat.id, profileId);
    const now = new Date().toISOString();
    const seatId = existing
      ? String(existing.id)
      : 'callseat-' + hash(`${hostChat.id}:${profileId}`).slice(7, 31);
    const sidecarConversationId = existing
      ? String(existing.sidecar_conversation_id)
      : 'chat-call-' + hash(`${hostChat.id}:${profileId}`).slice(7, 31);
    if (!existing) {
      this.db
        .prepare(
          'INSERT INTO conversation_call_seats(id,project_id,host_conversation_id,agent_profile_id,sidecar_conversation_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        )
        .run(seatId, hostChat.project_id, hostChat.id, profileId, sidecarConversationId, now, now);
    } else if (existing.dismissed_at) {
      // Calling a dismissed collaborator again invites it back to the audience.
      this.db.prepare('UPDATE conversation_call_seats SET dismissed_at=NULL,updated_at=? WHERE id=?').run(now, seatId);
    }
    this.conversations.createSidecar({
      id: sidecarConversationId,
      project_id: hostChat.project_id,
      sidecar_of: hostChat.id,
      agent_profile_id: profileId,
      expected_profile_revision: profileRevision,
      runtime_options: runtimeOptions,
      settings,
    });
    return { seatId, sidecarConversationId };
  }

  /**
   * Records where a batch was sent from. A message sent together with the calls is created after
   * them (so scheduling order is unchanged); the client names its turn ID in advance. If that turn
   * never appears, the calls simply stay after `anchor_turn_id`.
   */
  private callPosition(hostChat: Conversation, anchorTurnId: string | null, messageTurnId?: string): {
    placement: ConversationCallPlacement;
    messageTurnId: string | null;
    displayAnchor?: InterjectionDisplayAnchor;
  } {
    if (messageTurnId) return { placement: 'message', messageTurnId };
    if (anchorTurnId && hostChat.active_session_id === anchorTurnId) {
      try {
        const displayAnchor = this.conversations.captureDisplayAnchor(anchorTurnId);
        if (displayAnchor) return { placement: 'reply', messageTurnId: null, displayAnchor };
      } catch {
        /* The position is presentation only; never fail a call over it. */
      }
    }
    return { placement: 'after', messageTurnId: null };
  }

  async send(input: unknown): Promise<{ batch_id: string } & ConversationCallsListResult> {
    let recorded = false;
    try {
      const args: SendBatchInput = conversationProcedures['conversations.calls.send'].parse(input);
      const hostChat = this.assertHostConversation(args.conversation_id);
      if (args.expected_revision !== undefined && hostChat.revision !== args.expected_revision)
        fail('VERSION_CONFLICT', 'Conversation changed. Reload before calling collaborator agents.');

      const host = this.ports.host(hostChat.project_id);
      if (host.closed || host.maintenance) fail('BUSY', 'This project is closed or being backed up.');
      const artifactStore = new Artifacts(this.db);

      const prepared = await Promise.all(
        args.calls.map(async (item, index) => {
          const itemHash = hash(canonical({ conversation_id: args.conversation_id, item }));
          const existingRun = this.db
            .prepare('SELECT * FROM conversation_call_runs WHERE id=? OR (host_conversation_id=? AND key=?)')
            .get(item.id, args.conversation_id, item.idempotency_key);
          if (existingRun) {
            if (
              existingRun.id !== item.id ||
              existingRun.host_conversation_id !== args.conversation_id ||
              existingRun.request_hash !== itemHash
            )
              fail('IDEMPOTENCY_CONFLICT', 'Collaborator call ID or key is already used by another request.');
            return { kind: 'existing' as const, item, itemHash, existingRun };
          }

          if (
            this.db
              .prepare('SELECT 1 FROM conversation_turns WHERE id=? OR (conversation_id=? AND key=?)')
              .get(item.id, args.conversation_id, item.idempotency_key) ||
            this.db
              .prepare('SELECT 1 FROM agent_sessions WHERE id=? OR key=?')
              .get(item.id, item.idempotency_key)
          )
            fail('IDEMPOTENCY_CONFLICT', 'Collaborator execution ID or key is already in use.');

          let profile = this.profiles.get(item.agent_profile_id);
          if (profile.archived_at)
            fail('AGENT_PROFILE_ARCHIVED', `Agent profile ${profile.name} is archived.`);
          if (
            profile.revision !== item.expected_profile_revision &&
            !this.profiles.matchesExecutionRevision(profile, item.expected_profile_revision)
          )
            fail('AGENT_PROFILE_CHANGED', `Agent profile ${profile.name} changed. Refresh and try again.`);
          if (profile.provider === 'dsh') {
            await this.ports.refreshDshConfiguration?.(profile.id);
            profile = this.profiles.get(profile.id);
          }

          for (const attachment of item.attachments) {
            artifactStore.get(attachment.artifact_id, hostChat.project_id);
          }

          this.ports.checkExtensions?.({
            project_id: hostChat.project_id,
            session_id: item.id,
            provider: profile.provider,
            agent_profile_id: profile.id,
            ...(hostChat.settings.extension_ids === undefined
              ? {}
              : { extension_ids: hostChat.settings.extension_ids }),
            disabled_extension_ids: hostChat.settings.disabled_extension_ids,
          });

          const settings = this.buildCallSettings(
            profile.provider,
            host.config.command_profiles.map((p) => p.id),
            item,
            hostChat.settings,
          );
          const { seatId, sidecarConversationId } = this.ensureSeat(
            hostChat,
            profile.id,
            profile.revision,
            settings,
            item.runtime_options,
          );
          const sidecar = this.conversations.get(sidecarConversationId);
          if (sidecar.active_session_id || ACTIVE_STATUSES.has(sidecar.status) || this.conversations.pending.has(sidecarConversationId))
            fail('BUSY', `${profile.name} is still handling the previous collaborator task.`);

          if (
            sidecar.expected_profile_revision !== profile.revision ||
            canonical(sidecar.settings.authorization) !== canonical(settings.authorization)
          ) {
            if (canonical(sidecar.settings.authorization) !== canonical(settings.authorization)) {
              for (const row of this.db
                .prepare('SELECT grant_id FROM conversation_turns WHERE conversation_id=? AND grant_id IS NOT NULL')
                .all(sidecarConversationId)) {
                await host.revokeGrant(String(row.grant_id), 'permission_changed');
                const sess = this.db
                  .prepare('SELECT id FROM agent_sessions WHERE grant_id=?')
                  .get(row.grant_id);
                if (sess) await this.ports.closeSessionExtensions?.(String(sess.id));
              }
            }
            const { expected_extensions_hash: _hash, ...persistable } = settings;
            this.conversations.update({
              conversation_id: sidecarConversationId,
              expected_revision: sidecar.revision,
              ...(sidecar.expected_profile_revision !== profile.revision
                ? { expected_profile_revision: profile.revision }
                : {}),
              runtime_options: item.runtime_options ?? sidecar.runtime_options,
              settings: persistable,
            });
          }

          return {
            kind: 'launch' as const,
            item,
            index,
            itemHash,
            profile,
            seatId,
            sidecarConversationId,
            settings,
          };
        }),
      );

      const anchorTurnId = this.conversations.activePathLastTurnId(hostChat.id);
      const position = this.callPosition(this.conversations.get(hostChat.id), anchorTurnId, args.message_turn_id);
      const now = new Date().toISOString();

      const results = await Promise.allSettled(
        prepared.map(async (entry) => {
          if (entry.kind === 'existing') {
            const sidecarId = String(entry.existingRun.sidecar_conversation_id);
            const sidecar = this.conversations.get(sidecarId);
            const hasTurn = this.db
              .prepare('SELECT 1 FROM conversation_turns WHERE id=?')
              .get(String(entry.existingRun.sidecar_turn_id));
            if (hasTurn) return;
            // Previous pre-turn attempt failed cleanly before sending; allow explicit replay with same ID.
            await this.conversations.send({
              conversation_id: sidecarId,
              id: entry.item.id,
              expected_revision: sidecar.revision,
              text: entry.item.text,
              runtime_options: entry.item.runtime_options,
              attachments: entry.item.attachments,
              new_context: sidecar.status === 'unknown',
              idempotency_key: entry.item.idempotency_key,
            });
            return;
          }

          const latestSidecar = this.conversations.get(entry.sidecarConversationId);
          const needsNewContext = latestSidecar.turn_count > 0 && latestSidecar.status === 'unknown';
          this.db.exec('BEGIN IMMEDIATE');
          try {
            this.db
              .prepare(
                `INSERT INTO conversation_call_runs(
                  id,batch_id,project_id,host_conversation_id,seat_id,sidecar_conversation_id,sidecar_turn_id,
                  agent_profile_id,anchor_turn_id,order_index,included,synced_to_turn_id,runtime_options_json,
                  permission_mode,created_at,updated_at,key,request_hash,placement,message_turn_id,display_anchor_json
                ) VALUES(?,?,?,?,?,?,?,?,?,?,1,NULL,?,?,?,?,?,?,?,?,?)`,
              )
              .run(
                entry.item.id,
                args.batch_id,
                hostChat.project_id,
                hostChat.id,
                entry.seatId,
                entry.sidecarConversationId,
                entry.item.id,
                entry.profile.id,
                anchorTurnId,
                entry.index,
                JSON.stringify(entry.item.runtime_options ?? {}),
                entry.item.permission_mode,
                now,
                now,
                entry.item.idempotency_key,
                entry.itemHash,
                position.placement,
                position.messageTurnId,
                position.displayAnchor ? JSON.stringify(position.displayAnchor) : null,
              );
            this.db
              .prepare('UPDATE conversation_call_seats SET updated_at=? WHERE id=?')
              .run(now, entry.seatId);
            this.db.exec('COMMIT');
            recorded = true;
          } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
          }

          try {
            await this.conversations.send({
              conversation_id: entry.sidecarConversationId,
              id: entry.item.id,
              expected_revision: latestSidecar.revision,
              text: entry.item.text,
              runtime_options: entry.item.runtime_options,
              settings: entry.settings,
              attachments: entry.item.attachments,
              new_context: needsNewContext,
              idempotency_key: entry.item.idempotency_key,
            });
          } catch (sendError) {
            const turnExists = this.db
              .prepare('SELECT 1 FROM conversation_turns WHERE id=?')
              .get(entry.item.id);
            if (!turnExists) {
              this.db.prepare('DELETE FROM conversation_call_runs WHERE id=?').run(entry.item.id);
            }
            throw sendError;
          }
        }),
      );

      this.ports.event?.('conversation.calls.updated', {
        project_id: hostChat.project_id,
        conversation_id: hostChat.id,
        batch_id: args.batch_id,
      });

      const rejected = results.find((r) => r.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;

      return { batch_id: args.batch_id, ...this.list({ conversation_id: hostChat.id }) };
    } catch (error) {
      if (!recorded) markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Synchronous transaction hook invoked from Conversations.sendIntent inside BEGIN IMMEDIATE.
   * For sidecar collaborator calls: prepends a short instruction about `host_conversation_read`.
   * For main-conversation turns: atomically claims settled, included, unsynced collaborator runs
   * and prepends a `<called_agents_results>` block to the model prompt.
   */
  prepareTurnPrompt(context: {
    conversation_id: string;
    turn_id: string;
    text: string;
    sidecar_of: string | null;
    is_resume: boolean;
    control?: 'compact';
  }): string | null {
    if (context.control === 'compact') return null;
    const baseText = context.text || 'Please inspect the attached files.';

    if (context.sidecar_of) {
      const guidance = context.is_resume
        ? [
            '<call_collaboration_notice>',
            'You are continuing as an on-demand collaborator called by the user inside another primary conversation.',
            'Focus on the <user_subtask> below using the files attached directly to this call and the current project workspace.',
            'Do NOT read the primary conversation unless your sub-task genuinely lacks essential background; if needed, call `host_conversation_read` (start with `limit: 5`, paginate with `before_turn_id`, or search with `query`).',
            'Provide your complete analysis and recommendations when context is sufficient; ask clarifying questions only when a real decision is blocked.',
            '</call_collaboration_notice>',
          ].join('\n')
        : [
            '<call_collaboration_notice>',
            'You have been called as an on-demand specialist collaborator from another primary conversation.',
            'Complete ONLY the <user_subtask> below using the files attached directly to this call and the authorized workspace.',
            'You are NOT automatically given the primary conversation history. Decide for yourself whether prior context is needed — if so, call the read-only `host_conversation_read` tool (start with `limit: 5`, paginate further back with `before_turn_id`, or filter with `query`).',
            'Provide your complete analysis and recommendations when context is sufficient; ask clarifying questions only when a real decision is blocked.',
            '</call_collaboration_notice>',
          ].join('\n');
      return `${guidance}\n\n<user_subtask>\n${baseText}\n</user_subtask>`;
    }

    const candidates = this.db
      .prepare(
        `SELECT r.id, r.project_id, r.agent_profile_id, r.sidecar_turn_id, r.runtime_options_json,
                t.text AS user_task, t.assistant_text, t.status AS turn_status, t.grant_id,
                s.status AS session_status
         FROM conversation_call_runs r
         JOIN conversation_turns t ON t.id = r.sidecar_turn_id
         LEFT JOIN agent_sessions s ON s.id = r.sidecar_turn_id
         WHERE r.host_conversation_id=? AND r.included=1 AND r.synced_to_turn_id IS NULL
         ORDER BY r.created_at ASC, r.order_index ASC, r.id ASC`,
      )
      .all(context.conversation_id);

    const ready = candidates.filter((row) => {
      const effectiveStatus = row.session_status ? String(row.session_status) : String(row.turn_status);
      return SETTLED_FOR_SYNC.has(effectiveStatus);
    });
    if (!ready.length) return null;

    const now = new Date().toISOString();
    const claim = this.db.prepare(
      'UPDATE conversation_call_runs SET synced_to_turn_id=?,updated_at=? WHERE id=? AND synced_to_turn_id IS NULL',
    );
    const sections: string[] = [];
    for (const row of ready) {
      const callId = String(row.id);
      claim.run(context.turn_id, now, callId);

      const profileId = String(row.agent_profile_id);
      let agentName = profileId;
      let provider = 'agent';
      let defaultModel = '';
      try {
        const profile = this.profiles.get(profileId);
        agentName = profile.name;
        provider = profile.provider;
        defaultModel = profile.model ?? '';
      } catch {
        /* Profile archived after run completed. */
      }
      const runtimeOptions = parseJson<InferenceOptions>(row.runtime_options_json, {});
      const model = runtimeOptions.model ?? defaultModel;
      const status = row.session_status ? String(row.session_status) : String(row.turn_status);
      const changedFiles = this.changedFilesForGrant(
        String(row.project_id),
        row.grant_id ? String(row.grant_id) : null,
      );
      const rawOutput = String(row.assistant_text ?? '');
      const truncated = rawOutput.length > MAX_INLINE_CALL_CHARS;
      const inlineOutput = truncated
        ? rawOutput.slice(0, TRUNCATED_INLINE_CALL_CHARS) +
          `\n\n[truncated: ${rawOutput.length} total chars — call \`call_result_read\` with call_id="${callId}" and offset=${TRUNCATED_INLINE_CALL_CHARS} to read the remaining output]`
        : rawOutput;

      const attrs = [
        `call_id="${escapeXmlAttr(callId)}"`,
        `agent="${escapeXmlAttr(agentName)}"`,
        `provider="${escapeXmlAttr(provider)}"`,
        ...(model ? [`model="${escapeXmlAttr(model)}"`] : []),
        `status="${escapeXmlAttr(status)}"`,
      ].join(' ');

      const parts = [
        `<called_agent ${attrs}>`,
        `<subtask>${String(row.user_task ?? '')}</subtask>`,
        ...(changedFiles.length
          ? [`<changed_files>${changedFiles.join(', ')}</changed_files>`]
          : []),
        `<output truncated="${truncated ? 'true' : 'false'}" total_chars="${rawOutput.length}">`,
        inlineOutput || '(no text output produced)',
        '</output>',
        '</called_agent>',
      ];
      sections.push(parts.join('\n'));
    }

    return [
      '<called_agents_results>',
      'The following on-demand collaborator Call results finished and are approved for inclusion in your context. Use them alongside the user message below. If an output is marked truncated="true", call `call_result_read` with its `call_id` to inspect the full text.',
      '',
      ...sections,
      '</called_agents_results>',
      '',
      baseText,
    ].join('\n');
  }

  releaseTurnSync(turnId: string): void {
    this.db
      .prepare('UPDATE conversation_call_runs SET synced_to_turn_id=NULL,updated_at=? WHERE synced_to_turn_id=?')
      .run(new Date().toISOString(), turnId);
  }

  /**
   * Routes a queued `next_turn` interjection on a collaborator sidecar conversation through
   * `conversation_call_runs`, so the follow-up turn appears in the CallPanel and can carry
   * its result back into the primary conversation.
   */
  async routeQueuedInterjection(
    input: {
      conversation_id: string;
      id: string;
      text: string;
      attachments: Array<{ artifact_id: string }>;
    },
    queueId: string,
  ): Promise<boolean> {
    const seat = this.db
      .prepare('SELECT * FROM conversation_call_seats WHERE sidecar_conversation_id=?')
      .get(input.conversation_id);
    if (!seat) return false;

    const hostChat = this.assertHostConversation(String(seat.host_conversation_id));
    const latestRun = this.db
      .prepare(
        `SELECT * FROM conversation_call_runs
         WHERE seat_id=?
         ORDER BY created_at DESC, order_index DESC, id DESC
         LIMIT 1`,
      )
      .get(String(seat.id));
    const latestSidecar = this.conversations.get(input.conversation_id);
    const needsNewContext = latestSidecar.turn_count > 0 && latestSidecar.status === 'unknown';
    const existingRun = this.db
      .prepare('SELECT id FROM conversation_call_runs WHERE id=?')
      .get(input.id);

    const now = new Date().toISOString();
    const batchId = 'callbatch-interject-' + hash(queueId).slice(7, 31);
    const anchorTurnId = hostChat.last_session_id ?? null;
    const permissionMode =
      latestRun?.permission_mode &&
      ['full_access', 'auto', 'ask', 'read_only'].includes(String(latestRun.permission_mode))
        ? String(latestRun.permission_mode)
        : 'full_access';
    const included = latestRun ? Number(latestRun.included) : 1;
    const requestHash = hash(
      canonical({
        conversation_id: hostChat.id,
        queue_id: queueId,
        id: input.id,
        text: input.text,
        attachments: input.attachments,
      }),
    );

    let inserted = false;
    if (!existingRun) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare(
            `INSERT INTO conversation_call_runs(
              id,batch_id,project_id,host_conversation_id,seat_id,sidecar_conversation_id,sidecar_turn_id,
              agent_profile_id,anchor_turn_id,order_index,included,synced_to_turn_id,runtime_options_json,
              permission_mode,created_at,updated_at,key,request_hash,placement,message_turn_id,display_anchor_json
            ) VALUES(?,?,?,?,?,?,?,?,?,0,?,NULL,?,?,?,?,?,?,'after',NULL,NULL)`,
          )
          .run(
            input.id,
            batchId,
            hostChat.project_id,
            hostChat.id,
            String(seat.id),
            input.conversation_id,
            input.id,
            String(seat.agent_profile_id),
            anchorTurnId,
            included,
            JSON.stringify(latestSidecar.runtime_options ?? {}),
            permissionMode,
            now,
            now,
            input.id,
            requestHash,
          );
        this.db
          .prepare('UPDATE conversation_call_seats SET updated_at=? WHERE id=?')
          .run(now, String(seat.id));
        this.db.exec('COMMIT');
        inserted = true;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }

    try {
      await this.conversations.send(
        {
          conversation_id: input.conversation_id,
          id: input.id,
          expected_revision: latestSidecar.revision,
          text: input.text,
          runtime_options: latestSidecar.runtime_options,
          settings: latestSidecar.settings,
          attachments: input.attachments,
          new_context: needsNewContext,
          idempotency_key: input.id,
        },
        queueId,
      );
    } catch (sendError) {
      if (inserted) {
        const turnExists = this.db
          .prepare('SELECT 1 FROM conversation_turns WHERE id=?')
          .get(input.id);
        if (!turnExists) {
          this.db.prepare('DELETE FROM conversation_call_runs WHERE id=?').run(input.id);
        }
      }
      throw sendError;
    }

    this.ports.event?.('conversation.calls.updated', {
      project_id: hostChat.project_id,
      conversation_id: hostChat.id,
      batch_id: batchId,
      call_id: input.id,
    });
    return true;
  }

  notifyCallUpdated(projectId: string, hostConversationId: string, callId: string): void {
    this.ports.event?.('conversation.calls.updated', {
      project_id: projectId,
      conversation_id: hostConversationId,
      call_id: callId,
    });
  }

  observeSession(sessionId: string, kind: string, payload?: unknown): void {
    const run = this.db
      .prepare('SELECT id,project_id,host_conversation_id FROM conversation_call_runs WHERE sidecar_turn_id=?')
      .get(sessionId);
    if (!run) return;
    if (kind === 'session.activity') {
      const phase =
        payload && typeof payload === 'object' ? (payload as { phase?: unknown }).phase : undefined;
      const waiting = phase === 'waiting_input' || phase === 'waiting_approval';
      const wasWaiting = this.waitingSessions.has(sessionId);
      if (waiting === wasWaiting) return;
      if (waiting) this.waitingSessions.add(sessionId);
      else this.waitingSessions.delete(sessionId);
      this.ports.event?.('conversation.calls.updated', {
        project_id: String(run.project_id),
        conversation_id: String(run.host_conversation_id),
        call_id: String(run.id),
      });
      return;
    }
    if (
      [
        'session.started',
        'session.cancelling',
        'session.succeeded',
        'session.failed',
        'session.cancelled',
        'session.unknown',
        'turn.finished',
      ].includes(kind)
    ) {
      if (kind !== 'session.started' && kind !== 'session.cancelling') {
        this.waitingSessions.delete(sessionId);
      }
      this.ports.event?.('conversation.calls.updated', {
        project_id: String(run.project_id),
        conversation_id: String(run.host_conversation_id),
        call_id: String(run.id),
      });
    }
  }

  private assertSessionGrant(grant: Grant) {
    if (grant.id === 'local-owner')
      fail('SCOPE_DENIED', 'Conversation collaboration tools require an authorized session grant.');
    const session = this.db
      .prepare('SELECT id,project_id,grant_id FROM agent_sessions WHERE id=? AND project_id=? AND grant_id=?')
      .get(grant.session_id, grant.workspace_id, grant.id);
    if (!session)
      fail('SCOPE_DENIED', 'This tool request does not match the active session authorization.');
    const turn = this.db
      .prepare(
        `SELECT t.id,t.conversation_id,c.project_id,c.sidecar_of,c.deleted_at
         FROM conversation_turns t
         JOIN conversations c ON c.id = t.conversation_id
         WHERE t.id=? AND c.project_id=?`,
      )
      .get(grant.session_id, grant.workspace_id);
    if (!turn || turn.deleted_at)
      fail('SCOPE_DENIED', 'Session conversation is unavailable in this project.');
    return {
      conversationId: String(turn.conversation_id),
      sidecarOf: turn.sidecar_of === null ? null : String(turn.sidecar_of),
      projectId: String(turn.project_id),
    };
  }

  readHostConversation(grant: Grant, args: HostConversationReadArgs) {
    const scope = this.assertSessionGrant(grant);
    if (!scope.sidecarOf)
      fail('SCOPE_DENIED', 'host_conversation_read is only available to Called collaborator sessions.');
    const hostChat = this.conversations.get(scope.sidecarOf);
    if (hostChat.deleted || hostChat.project_id !== scope.projectId)
      fail('NOT_FOUND', 'Parent conversation is unavailable.');

    const allTurns = this.conversations
      .listActiveTurnsForHost(scope.sidecarOf)
      .filter((turn) => turn.kind !== 'compact');

    if (args.turn_id) {
      const target = allTurns.find((turn) => turn.id === args.turn_id);
      if (!target) fail('NOT_FOUND', 'Requested turn was not found on the active host branch.');
      const user = clampText(target.text, args.max_chars_per_turn);
      const assistant = clampText(target.assistant_text, args.max_chars_per_turn);
      return {
        host_conversation_id: hostChat.id,
        host_title: hostChat.title,
        total_turns: allTurns.length,
        returned_turns: 1,
        has_more: false,
        next_before_turn_id: null,
        turns: [
          {
            turn_id: target.id,
            sequence: target.sequence,
            turn_status: target.status,
            created_at: target.created_at,
            user_text: user.text,
            user_truncated: user.truncated,
            assistant_text: assistant.text,
            assistant_truncated: assistant.truncated,
            attachments: target.attachments,
            changed_files: this.changedFilesForGrant(scope.projectId, target.grant_id),
          },
        ],
      };
    }

    const queryLower = args.query?.toLowerCase();
    let eligible = allTurns;
    if (args.before_turn_id) {
      const idx = eligible.findIndex((turn) => turn.id === args.before_turn_id);
      if (idx < 0)
        fail('INVALID_CURSOR', 'before_turn_id does not exist on the active host conversation branch.');
      eligible = eligible.slice(0, idx);
    }
    if (queryLower) {
      eligible = eligible.filter(
        (turn) =>
          turn.text.toLowerCase().includes(queryLower) ||
          turn.assistant_text.toLowerCase().includes(queryLower) ||
          turn.attachments.some((att) => (att.name ?? '').toLowerCase().includes(queryLower)),
      );
    }
    const start = Math.max(0, eligible.length - args.limit);
    const slice = eligible.slice(start);
    const hasMore = start > 0;
    const nextBeforeTurnId = hasMore ? slice[0]!.id : null;

    return {
      host_conversation_id: hostChat.id,
      host_title: hostChat.title,
      total_turns: allTurns.length,
      returned_turns: slice.length,
      has_more: hasMore,
      next_before_turn_id: nextBeforeTurnId,
      turns: slice.map((turn) => {
        const user = clampText(turn.text, args.max_chars_per_turn);
        const assistant = clampText(turn.assistant_text, args.max_chars_per_turn);
        return {
          turn_id: turn.id,
          sequence: turn.sequence,
          turn_status: turn.status,
          created_at: turn.created_at,
          user_text: user.text,
          user_truncated: user.truncated,
          assistant_text: assistant.text,
          assistant_truncated: assistant.truncated,
          attachments: turn.attachments,
          changed_files: this.changedFilesForGrant(scope.projectId, turn.grant_id),
        };
      }),
    };
  }

  readCallResult(grant: Grant, args: CallResultReadArgs) {
    const scope = this.assertSessionGrant(grant);
    const hostConversationId = scope.sidecarOf ?? scope.conversationId;
    const row = this.db
      .prepare(
        `SELECT r.id,r.project_id,r.host_conversation_id,r.sidecar_turn_id,r.agent_profile_id,r.runtime_options_json,r.included,
                t.text AS user_task,t.assistant_text,t.status AS turn_status,t.grant_id,s.status AS session_status
         FROM conversation_call_runs r
         JOIN conversation_turns t ON t.id = r.sidecar_turn_id
         LEFT JOIN agent_sessions s ON s.id = r.sidecar_turn_id
         WHERE r.id=? AND r.host_conversation_id=? AND r.project_id=?`,
      )
      .get(args.call_id, hostConversationId, scope.projectId);
    if (!row || Number(row.included) !== 1)
      fail('NOT_FOUND', 'Collaborator call result is unavailable or excluded from host context.');

    const fullText = String(row.assistant_text ?? '');
    const start = Math.min(args.offset, fullText.length);
    const end = Math.min(fullText.length, start + args.limit);
    const content = fullText.slice(start, end);
    const profileId = String(row.agent_profile_id);
    let agentName = profileId;
    let provider = 'agent';
    let defaultModel = '';
    try {
      const profile = this.profiles.get(profileId);
      agentName = profile.name;
      provider = profile.provider;
      defaultModel = profile.model ?? '';
    } catch {
      /* Profile archived. */
    }
    const runtimeOptions = parseJson<InferenceOptions>(row.runtime_options_json, {});
    return {
      call_id: String(row.id),
      agent_profile_id: profileId,
      agent_name: agentName,
      provider,
      model: runtimeOptions.model ?? (defaultModel || null),
      call_status: row.session_status ? String(row.session_status) : String(row.turn_status),
      user_task: String(row.user_task ?? ''),
      total_chars: fullText.length,
      offset: start,
      limit: content.length,
      has_more: end < fullText.length,
      next_offset: end,
      content,
      changed_files: this.changedFilesForGrant(
        String(row.project_id),
        row.grant_id ? String(row.grant_id) : null,
      ),
    };
  }

  async onHostDeleted(hostConversationId: string): Promise<void> {
    const seats = this.db
      .prepare('SELECT sidecar_conversation_id FROM conversation_call_seats WHERE host_conversation_id=?')
      .all(hostConversationId);
    for (const row of seats) {
      const sidecarId = String(row.sidecar_conversation_id);
      try {
        const sidecar = this.conversations.get(sidecarId);
        if (!sidecar.deleted) {
          this.conversations.delete({
            conversation_id: sidecarId,
            expected_revision: sidecar.revision,
          });
        }
        await this.ports.closeSidecarRuntime?.(sidecarId);
      } catch {
        /* Sidecar already deleted or absent. */
      }
    }
  }

  async onHostRestored(hostConversationId: string): Promise<void> {
    const seats = this.db
      .prepare('SELECT sidecar_conversation_id FROM conversation_call_seats WHERE host_conversation_id=?')
      .all(hostConversationId);
    for (const row of seats) {
      const sidecarId = String(row.sidecar_conversation_id);
      try {
        const sidecar = this.conversations.get(sidecarId);
        if (sidecar.deleted) {
          this.conversations.restore({
            conversation_id: sidecarId,
            expected_revision: sidecar.revision,
          });
        }
      } catch {
        /* Sidecar absent. */
      }
    }
  }

  async onHostPurged(hostConversationId: string): Promise<void> {
    const seats = this.db
      .prepare('SELECT sidecar_conversation_id FROM conversation_call_seats WHERE host_conversation_id=?')
      .all(hostConversationId);
    for (const row of seats) {
      const sidecarId = String(row.sidecar_conversation_id);
      try {
        await this.ports.closeSidecarRuntime?.(sidecarId);
        const sidecar = this.conversations.get(sidecarId);
        if (!sidecar.deleted) {
          this.conversations.delete({
            conversation_id: sidecarId,
            expected_revision: sidecar.revision,
          });
        }
        const refreshed = this.conversations.get(sidecarId);
        this.conversations.purge({
          conversation_id: sidecarId,
          expected_revision: refreshed.revision,
        });
      } catch {
        /* Sidecar already purged. */
      }
    }
    this.db.prepare('DELETE FROM conversation_call_runs WHERE host_conversation_id=?').run(hostConversationId);
    this.db.prepare('DELETE FROM conversation_call_seats WHERE host_conversation_id=?').run(hostConversationId);
  }
}
