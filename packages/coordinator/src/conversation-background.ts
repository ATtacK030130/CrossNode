import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { publicError } from '../../contracts/src/index.ts';
import { isUsageLimitError } from '../../contracts/src/usage-limit.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { Conversation, ConversationTurn } from './conversations.ts';
import type { Sessions } from './sessions.ts';

type Row = Record<string, SQLOutputValue>;
type Session = ReturnType<Sessions['get']>;
type State = 'waiting' | 'preparing' | 'recorded' | 'cancelled' | 'not_started';
export interface BackgroundContinuationState {
  source_session_id: string;
  state: State;
  reason: string | null;
  operation_ids: string[];
  continuation_count: number;
  max_continuations: number | null;
}
export interface ActiveBackgroundContinuation {
  source_session_id: string;
  conversation_id: string;
  task_turn_id: string;
  target_turn_id: string;
  operation_ids: string[];
  state: 'waiting' | 'preparing';
  created_at: string;
  updated_at: string;
}

export interface CancelledBackgroundContinuation {
  source_session_id: string;
  conversation_id: string;
  target_turn_id: string;
}
interface Ports {
  get(id: string): Conversation;
  session(id: string): Session | null;
  latest(id: string): Row | undefined;
  path?(id: string): Row[];
  hasNativeContext?(id: string): boolean;
  host(project: string): Host;
  send(input: unknown): Promise<{ conversation: Conversation; turn: ConversationTurn }>;
  allowed(id: string): boolean;
  live(id: string): boolean;
  emit(id: string, state: BackgroundContinuationState): void;
  profileRevisionCompatible(profileId: string, revision: number): boolean;
  bindingCompatible(chat: Conversation, saved: string, binding: (chat: Conversation) => string): boolean;
}
const terminal = new Set(['succeeded', 'failed', 'cancelled']);
const commands = new Set(['commands_start', 'commands_exec']);
const parse = <T>(value: SQLOutputValue | undefined, fallback: T): T =>
  value ? JSON.parse(String(value)) : fallback;
const parseOperationIds = (value: SQLOutputValue | undefined): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};
const ownerStops = new Set([
  'owner_revoked',
  'session_cancelled',
  'task_cancelled',
  'permission_changed',
  'authorization_invalid',
  'OWNER_STOPPED',
  'APPROVAL_CANCELLED',
]);

/** Durable evidence of commands still running when the native turn ended.
 * It never starts or retries a command. The ordinary send path owns all grants,
 * native context, scheduler admission, cancellation and uncertain-send recovery.
 */
export class ConversationBackground {
  private db: DatabaseSync;
  private ports: Ports;
  private reconciliation?: Promise<void>;
  private closed = false;
  private lastDiscoverySignature?: string;
  private lastDiscoveryAt = 0;
  constructor(db: DatabaseSync, ports: Ports) {
    this.db = db;
    this.ports = ports;
    const installed = !!db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_background_continuations'",
      )
      .get();
    db.exec('SAVEPOINT conversation_background_install');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS conversation_background_continuations(
      source_session_id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,task_turn_id TEXT NOT NULL,
      target_turn_id TEXT NOT NULL UNIQUE,operation_ids_json TEXT NOT NULL,binding_hash TEXT NOT NULL,
      state TEXT NOT NULL,reason TEXT,request_json TEXT,receipts_json TEXT,error_json TEXT,
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS conversation_background_chat ON conversation_background_continuations(conversation_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS conversation_background_observed_sessions(source_session_id TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS conversation_turns_seq_id_chat ON conversation_turns(sequence DESC,id,conversation_id);
    `);
      // Enabling the feature must not wake historical requests. Existing active
      // sessions can still register their subsequent terminal event; later boots
      // recover only snapshots produced after this installation boundary.
      if (!installed)
        db.exec(`INSERT OR IGNORE INTO conversation_background_observed_sessions
        SELECT t.id FROM conversation_turns t JOIN agent_sessions s ON s.id=t.id WHERE s.status IN ('succeeded','failed')`);
      // Older builds stopped after a fixed number of rounds. Those durable
      // records are resumed under the unbounded policy; owner controls remain
      // the only way to stop the task.
      db.prepare(
        "UPDATE conversation_background_continuations SET state='waiting',reason=NULL WHERE state='manual_continue'",
      ).run();
      db.exec('RELEASE conversation_background_install');
    } catch (error) {
      db.exec('ROLLBACK TO conversation_background_install');
      db.exec('RELEASE conversation_background_install');
      throw error;
    }
  }
  private taskTurn(id: string): string {
    const visited = new Set<string>();
    for (let depth = 0; depth < 128 && !visited.has(id); depth++) {
      visited.add(id);
      const background = this.db
        .prepare(
          'SELECT task_turn_id FROM conversation_background_continuations WHERE target_turn_id=?',
        )
        .get(id);
      if (background) return String(background.task_turn_id);
      const approval = this.db
        .prepare(
          'SELECT source_session_id FROM conversation_approval_continuations WHERE target_turn_id=?',
        )
        .get(id);
      if (!approval) return id;
      id = String(approval.source_session_id);
    }
    return id;
  }
  private binding(chat: Conversation) {
    return hash(
      canonical({
        project: chat.project_id,
        profile: chat.agent_profile_id,
        expected_profile_revision: chat.expected_profile_revision,
        actual_profile_revision: chat.agent_profile?.revision,
        archived: chat.agent_profile?.archived_at ?? null,
        runtime: chat.runtime_options,
        settings: chat.settings,
        branch: chat.branch_id ?? null,
      }),
    );
  }
  private count(task: string) {
    return Number(
      this.db
        .prepare(
          "SELECT COUNT(*) n FROM conversation_background_continuations WHERE task_turn_id=? AND state='recorded'",
        )
        .get(task)!.n,
    );
  }
  private dto(row: Row): BackgroundContinuationState {
    return {
      source_session_id: String(row.source_session_id),
      state: String(row.state) as State,
      reason: row.reason ? String(row.reason) : null,
      operation_ids: parse(row.operation_ids_json, []),
      continuation_count: this.count(String(row.task_turn_id)),
      max_continuations: null,
    };
  }
  state(chat: string): BackgroundContinuationState | null {
    const active = this.db
      .prepare(
        `SELECT b.* FROM conversation_background_continuations b
         JOIN conversation_turns t ON t.id=b.source_session_id
         WHERE b.conversation_id=? AND b.state IN ('preparing','waiting')
         ORDER BY CASE b.state WHEN 'preparing' THEN 0 ELSE 1 END, t.sequence DESC`,
      )
      .all(chat);
    if (active.length) {
      const primary = active[0];
      const operation_ids = [
        ...new Set(active.flatMap((row) => parseOperationIds(row.operation_ids_json))),
      ];
      return {
        ...this.dto(primary),
        operation_ids,
      };
    }
    const row = this.db
      .prepare(
        'SELECT b.* FROM conversation_background_continuations b JOIN conversation_turns t ON t.id=b.source_session_id WHERE b.conversation_id=? ORDER BY t.sequence DESC LIMIT 1',
      )
      .get(chat);
    return row ? this.dto(row) : null;
  }
  turn(id: string) {
    const row = this.db
      .prepare(
        'SELECT source_session_id,task_turn_id FROM conversation_background_continuations WHERE target_turn_id=?',
      )
      .get(id);
    return {
      background_resume: !!row,
      background_source_session_id: row ? String(row.source_session_id) : null,
      background_task_turn_id: row ? String(row.task_turn_id) : null,
    };
  }
  private change(row: Row, state: State, reason: string | null = null, error?: unknown): boolean {
    if (row.state === state && row.reason === reason && !error) return true;
    const result = this.db
      .prepare(
        "UPDATE conversation_background_continuations SET state=?,reason=?,error_json=?,updated_at=? WHERE source_session_id=? AND state IN ('waiting','preparing')",
      )
      .run(
        state,
        reason,
        error ? JSON.stringify(error) : null,
        new Date().toISOString(),
        row.source_session_id,
      );
    if (Number(result.changes ?? 0) === 0) return false;
    row.state = state;
    row.reason = reason;
    this.lastDiscoverySignature = undefined;
    const chatId = String(row.conversation_id);
    this.ports.emit(chatId, this.state(chatId) ?? this.dto(row));
    return true;
  }
  ownsSource(id: string): boolean {
    const row = this.db
      .prepare('SELECT state FROM conversation_background_continuations WHERE source_session_id=?')
      .get(id);
    return !!row && row.state !== 'cancelled';
  }
  cancel(chat: string, reason: string, exceptTarget?: string) {
    for (const row of this.db
      .prepare(
        "SELECT * FROM conversation_background_continuations WHERE conversation_id=? AND state IN ('waiting','preparing')",
      )
      .all(chat))
      if (row.target_turn_id !== exceptTarget) this.change(row, 'cancelled', reason);
  }
  listActive(): ActiveBackgroundContinuation[] {
    return this.db
      .prepare(
        "SELECT source_session_id,conversation_id,task_turn_id,target_turn_id,operation_ids_json,state,created_at,updated_at FROM conversation_background_continuations WHERE state IN ('waiting','preparing') ORDER BY created_at DESC",
      )
      .all()
      .map((row) => ({
        source_session_id: String(row.source_session_id),
        conversation_id: String(row.conversation_id),
        task_turn_id: String(row.task_turn_id),
        target_turn_id: String(row.target_turn_id),
        operation_ids: parseOperationIds(row.operation_ids_json),
        state: String(row.state) as 'waiting' | 'preparing',
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
      }));
  }
  isTargetActive(targetTurnId: string): boolean {
    const row = this.db
      .prepare('SELECT state FROM conversation_background_continuations WHERE target_turn_id=?')
      .get(targetTurnId);
    return !!row && (row.state === 'waiting' || row.state === 'preparing');
  }
  cancelByOperation(
    projectId: string,
    operationId: string,
    reason: string,
  ): CancelledBackgroundContinuation[] {
    const cancelled: CancelledBackgroundContinuation[] = [];
    for (const row of this.db
      .prepare(
        `SELECT b.*
         FROM conversation_background_continuations b
         JOIN conversations c ON c.id = b.conversation_id
         WHERE c.project_id = ? AND b.state IN ('waiting','preparing')`,
      )
      .all(projectId)) {
      if (parseOperationIds(row.operation_ids_json).includes(operationId)) {
        if (this.change(row, 'cancelled', reason)) {
          cancelled.push({
            source_session_id: String(row.source_session_id),
            conversation_id: String(row.conversation_id),
            target_turn_id: String(row.target_turn_id),
          });
        }
      }
    }
    return cancelled;
  }
  cancelSource(sourceSessionId: string, reason: string): CancelledBackgroundContinuation | null {
    const row = this.db
      .prepare('SELECT * FROM conversation_background_continuations WHERE source_session_id=?')
      .get(sourceSessionId);
    if (!row || (row.state !== 'waiting' && row.state !== 'preparing')) return null;
    if (!this.change(row, 'cancelled', reason)) return null;
    return {
      source_session_id: String(row.source_session_id),
      conversation_id: String(row.conversation_id),
      target_turn_id: String(row.target_turn_id),
    };
  }
  isObserved(id: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM conversation_background_observed_sessions WHERE source_session_id=?')
        .get(id),
    );
  }
  /** Called synchronously from the terminal session event, before cleanup can race a command exit. */
  capture(id: string) {
    if (this.closed || this.isObserved(id)) return;
    const source = this.ports.session(id);
    if (!source || !['succeeded', 'failed'].includes(source.status)) return;
    this.db
      .prepare('INSERT OR IGNORE INTO conversation_background_observed_sessions VALUES(?)')
      .run(id);
    this.lastDiscoverySignature = undefined;
    if (source.result?.model_started === false) return;
    // Never fire an immediate background continuation into an exhausted quota —
    // usageLimitContinue owns recovery after the quota window resets.
    if (source.status === 'failed' && isUsageLimitError(source.result?.error)) return;
    if (
      this.db
        .prepare('SELECT 1 FROM conversation_background_continuations WHERE source_session_id=?')
        .get(id)
    )
      return;
    const operations = source.result?.project_operations;
    if (!Array.isArray(operations)) return;
    const ids = [
      ...new Set<string>(
        operations
          .filter(
            (op) =>
              op &&
              typeof op.id === 'string' &&
              commands.has(op.tool) &&
              ['accepted', 'running'].includes(op.status),
          )
          .map((op) => op.id),
      ),
    ];
    if (!ids.length) return;
    const turn = this.db.prepare('SELECT * FROM conversation_turns WHERE id=?').get(id);
    if (!turn || turn.kind === 'compact') return;
    const chat = this.ports.get(String(turn.conversation_id));
    if (chat.deleted || chat.archived || this.ports.latest(chat.id)?.id !== id) return;
    const boundary = this.db
      .prepare(
        'SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?',
      )
      .get(chat.id);
    if (Number(turn.sequence) <= Number(boundary?.through_sequence ?? 0)) return;
    const request = parse<Record<string, any>>(
      this.db.prepare('SELECT request_json FROM agent_sessions WHERE id=?').get(id)?.request_json,
      {},
    );
    // Recovery may discover a terminal snapshot after settings changed. Never bind it to the new authority.
    const settings = parse<Record<string, unknown>>(turn.settings_json, chat.settings);
    const { expected_extensions_hash: _oldHash, ...savedSettings } = settings;
    const { expected_extensions_hash: _newHash, ...currentSettings } = chat.settings;
    const changed =
      (request.agent_profile_id && request.agent_profile_id !== chat.agent_profile_id) ||
      (request.expected_profile_revision &&
        request.expected_profile_revision !== chat.expected_profile_revision &&
        !this.ports.profileRevisionCompatible(chat.agent_profile_id, request.expected_profile_revision)) ||
      (request.runtime_options &&
        canonical(request.runtime_options) !== canonical(chat.runtime_options)) ||
      canonical(savedSettings) !== canonical(currentSettings);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO conversation_background_continuations
      (source_session_id,conversation_id,task_turn_id,target_turn_id,operation_ids_json,binding_hash,state,reason,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        chat.id,
        this.taskTurn(id),
        'background-turn-' + hash(id).slice(7, 47),
        JSON.stringify(ids),
        this.binding(chat),
        changed ? 'cancelled' : 'waiting',
        changed ? 'conversation_changed' : null,
        now,
        now,
      );
    this.ports.emit(chat.id, this.state(chat.id)!);
  }
  reconcile(): Promise<void> {
    if (this.reconciliation) return this.reconciliation;
    const work = Promise.resolve().then(() => this.run());
    this.reconciliation = work;
    void work
      .finally(() => {
        if (this.reconciliation === work) this.reconciliation = undefined;
      })
      .catch(() => {});
    return work;
  }
  private discoverySignature(): string {
    const succeeded = Number(
      this.db.prepare("SELECT COUNT(*) AS n FROM agent_sessions WHERE status='succeeded'").get()!.n,
    );
    const failed = Number(
      this.db.prepare("SELECT COUNT(*) AS n FROM agent_sessions WHERE status='failed'").get()!.n,
    );
    const observed = Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM conversation_background_observed_sessions').get()!.n,
    );
    const boundaries = Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM conversation_auto_resume_boundaries').get()!.n,
    );
    const maxSeq = Number(
      this.db.prepare('SELECT COALESCE(MAX(sequence), 0) AS m FROM conversation_turns').get()!.m,
    );
    return `${succeeded}:${failed}:${observed}:${boundaries}:${maxSeq}`;
  }
  private async run() {
    if (this.closed) return;
    // The saved end-of-turn snapshot is the only recovery evidence; current running
    // processes or assistant text never create continuation intent on their own.
    const sig = this.discoverySignature();
    if (sig !== this.lastDiscoverySignature || Date.now() - this.lastDiscoveryAt >= 30_000) {
      for (const row of this.db
        .prepare(
          `SELECT t.id FROM conversation_turns t JOIN conversations c ON c.id=t.conversation_id
        JOIN agent_sessions s ON s.id=t.id WHERE c.deleted_at IS NULL AND s.status IN ('succeeded','failed')
        AND NOT EXISTS(SELECT 1 FROM conversation_background_continuations b WHERE b.source_session_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM conversation_background_observed_sessions o WHERE o.source_session_id=t.id)
        AND t.sequence>COALESCE((SELECT through_sequence FROM conversation_auto_resume_boundaries b WHERE b.conversation_id=c.id),0)
        AND s.result_json IS NOT NULL AND json_type(s.result_json,'$.project_operations')='array'
        ORDER BY t.sequence DESC LIMIT 200`,
        )
        .all())
        this.capture(String(row.id));
      this.lastDiscoverySignature = this.discoverySignature();
      this.lastDiscoveryAt = Date.now();
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM conversation_background_continuations WHERE state IN ('waiting','preparing') ORDER BY created_at,source_session_id",
      )
      .all();
    for (const row of rows) {
      if (this.closed) return;
      const fresh = this.db
        .prepare('SELECT state FROM conversation_background_continuations WHERE source_session_id=?')
        .get(row.source_session_id);
      if (!fresh || (fresh.state !== 'waiting' && fresh.state !== 'preparing')) continue;
      row.state = fresh.state;
      const chat = this.ports.get(String(row.conversation_id));
      const target = this.db
        .prepare('SELECT 1 FROM conversation_turns WHERE id=?')
        .get(row.target_turn_id);
      if (target) {
        this.change(row, 'recorded');
        continue;
      }
      const source = this.ports.session(String(row.source_session_id));
      const path = this.ports.path
        ? this.ports.path(chat.id)
        : (() => {
            const latest = this.ports.latest(chat.id);
            return latest ? [latest] : [];
          })();
      const sourceIndex = path.findIndex((turn) => String(turn.id) === String(row.source_session_id));
      const sourceTurn = sourceIndex >= 0 ? path[sourceIndex] : undefined;
      const latestTurn = path.at(-1);
      const boundary = this.db
        .prepare(
          'SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?',
        )
        .get(chat.id);
      const resetAfterSource =
        sourceIndex >= 0 &&
        path.slice(sourceIndex + 1).some((turn) => Number(turn.context_reset) === 1);
      if (
        chat.deleted ||
        chat.archived ||
        !sourceTurn ||
        !latestTurn ||
        resetAfterSource ||
        Number(sourceTurn.sequence) <= Number(boundary?.through_sequence ?? 0)
      ) {
        this.change(
          row,
          'cancelled',
          chat.deleted
            ? 'conversation_deleted'
            : chat.archived
              ? 'conversation_archived'
              : resetAfterSource
                ? 'context_reset'
                : 'conversation_superseded',
        );
        continue;
      }
      if (
        !source ||
        !['succeeded', 'failed'].includes(source.status) ||
        chat.status === 'unknown'
      ) {
        this.change(row, 'cancelled', 'source_result_unconfirmed');
        continue;
      }
      if (
        !chat.agent_profile ||
        chat.agent_profile.archived_at ||
        (this.binding(chat) !== row.binding_hash &&
          !this.ports.bindingCompatible(chat, String(row.binding_hash), value => this.binding(value)))
      ) {
        this.change(row, 'cancelled', 'conversation_changed');
        continue;
      }
      if (
        chat.active_session_id ||
        this.ports.live(source.id) ||
        this.ports.live(String(latestTurn.id))
      )
        continue;
      const latestSession =
        String(latestTurn.id) === String(row.source_session_id)
          ? source
          : this.ports.session(String(latestTurn.id));
      if (!latestSession) {
        const latestTurnStatus = String(latestTurn.status ?? '');
        if (['cancelled', 'unknown'].includes(latestTurnStatus)) {
          this.change(row, 'cancelled', 'conversation_superseded');
          continue;
        }
        if (latestTurnStatus !== 'failed') continue;
      } else {
        if (['cancelled', 'unknown'].includes(latestSession.status)) {
          this.change(row, 'cancelled', 'conversation_superseded');
          continue;
        }
        if (!['succeeded', 'failed'].includes(latestSession.status)) continue;
      }
      const contextSession = latestSession ?? source;
      const hasNativeContext = this.ports.hasNativeContext
        ? this.ports.hasNativeContext(chat.id)
        : Boolean(
            contextSession.native_session_id &&
              typeof this.db
                .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
                .get(contextSession.id)?.runtime_directory === 'string',
          );
      if (!hasNativeContext) {
        this.change(row, 'not_started', 'native_context_unavailable');
        continue;
      }
      if (!this.ports.allowed(chat.id)) continue;
      let host: Host;
      try {
        host = this.ports.host(chat.project_id);
      } catch {
        continue;
      }
      if (host.closed || host.maintenance) continue;
      const grantId = String(sourceTurn.grant_id ?? source.grant_id);
      const revoked = host.store.revocationReason(grantId);
      if (revoked && revoked !== 'session_finished') {
        this.change(row, 'cancelled', 'grant_revoked');
        continue;
      }
      const ids = parse<string[]>(row.operation_ids_json, []),
        receipts: Array<Record<string, unknown>> = [];
      let waiting = false,
        unconfirmed = false,
        stopped = false;
      for (const id of ids) {
        const operation = host.store.db
          .prepare('SELECT id,grant_id,tool,status,result_json FROM operations WHERE id=?')
          .get(id);
        if (!operation || operation.grant_id !== grantId || !commands.has(String(operation.tool))) {
          unconfirmed = true;
          break;
        }
        const status = String(operation.status);
        if (['accepted', 'running'].includes(status)) {
          waiting = true;
          continue;
        }
        if (!terminal.has(status)) {
          unconfirmed = true;
          break;
        }
        const parsed = parse<unknown>(operation.result_json, {});
        const result =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, any>)
            : {};
        if (
          ownerStops.has(result.reason) ||
          ownerStops.has(result.stop_reason) ||
          ownerStops.has(result.error?.code)
        ) {
          stopped = true;
          break;
        }
        receipts.push({
          operation_id: id,
          tool: operation.tool,
          status,
          exit_code: result.exit_code ?? null,
          output_cursor: { stdout_offset: 0, stderr_offset: 0 },
          truncated: result.truncated === true,
        });
      }
      if (stopped) {
        this.change(row, 'cancelled', 'owner_stopped');
        continue;
      }
      if (unconfirmed) {
        this.change(row, 'cancelled', 'operation_result_unconfirmed');
        continue;
      }
      if (waiting) continue;
      const original = this.db
        .prepare('SELECT text FROM conversation_turns WHERE id=?')
        .get(row.task_turn_id);
      const request = row.request_json
        ? { ...JSON.parse(String(row.request_json)), expected_revision: chat.revision }
        : {
            conversation_id: chat.id,
            id: String(row.target_turn_id),
            idempotency_key: String(row.target_turn_id),
            expected_revision: chat.revision,
            new_context: false,
            attachments: [],
            text:
              'Server-managed background command continuation for the existing task. Continue from the confirmed command outcomes in the existing native context. Do not submit the same command again. Read retained command details with commands_status and commands_output using operation_id and the output cursor below (operations_get is also available). If no further work remains, report the result directly.\n\nOriginal task:\n' +
              String(original?.text ?? '').slice(0, 20000) +
              '\n\nConfirmed command receipts:\n' +
              JSON.stringify(receipts),
          };
      const prepared = this.db
        .prepare(
          "UPDATE conversation_background_continuations SET request_json=?,receipts_json=? WHERE source_session_id=? AND state IN ('waiting','preparing')",
        )
        .run(JSON.stringify(request), JSON.stringify(receipts), row.source_session_id);
      if (Number(prepared.changes ?? 0) === 0) continue;
      this.change(row, 'preparing');
      try {
        await this.ports.send(request);
        this.change(row, 'recorded');
      } catch (error) {
        const safe = publicError(error);
        const recorded = this.db
          .prepare('SELECT 1 FROM conversation_turns WHERE id=?')
          .get(row.target_turn_id);
        this.change(
          row,
          recorded ? 'recorded' : safe.code === 'BUSY' ? 'waiting' : 'not_started',
          recorded ? null : safe.code,
          safe,
        );
      }
    }
  }
  stop() {
    this.closed = true;
  }
}
