import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { fail, publicError } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { conversationProcedures } from './conversation-contracts.ts';
import type { Conversation, Conversations, ConversationTurn } from './conversations.ts';
import {codexNativeGoalStateSchema,codexNativeGoalResultSchema,type CodexGoalPauseOrigin,type CodexNativeGoalState} from '../../contracts/src/codex-native-goal.ts';

type NativeGoalOutcome = {
  state: 'complete' | 'paused' | 'blocked' | 'cleared' | 'budgetLimited' | 'usageLimited' | 'active' | undefined;
  pauseOrigin?: CodexGoalPauseOrigin;
};

function codexPauseReason(origin?: CodexGoalPauseOrigin): string {
  switch (origin) {
    case 'user_pause': return 'user_paused';
    case 'user_stop': return 'user_stopped';
    case 'runtime_shutdown': return 'native_goal_paused_runtime_shutdown';
    case 'turn_error': return 'native_goal_paused_turn_error';
    case 'resume_guard': return 'native_goal_paused_resume_guard';
    case 'fork_guard': return 'native_goal_paused_fork_guard';
    default: return 'native_goal_paused';
  }
}

type Row = Record<string, SQLOutputValue>;
export interface ConversationGoal {
  id: string;
  conversation_id: string;
  objective: string;
  engine: 'native' | 'crossnode';
  native_iterations: number;
  status: 'active' | 'paused' | 'blocked' | 'completed' | 'stopped';
  revision: number;
  round_count: number;
  max_rounds: number | null;
  current_turn_id: string | null;
  reason: string | null;
  summary: string | null;
  completion_source: 'agent_report' | null;
  created_at: string;
  updated_at: string;
}
type ConversationPort = Pick<Conversations, 'get' | 'getTurn' | 'messages' | 'send' | 'cancel' | 'matchesContinuationBinding'>;
type GoalPorts = { host(project: string): Host; canRun(): boolean; nativeGoalSupported?(chat: Conversation): boolean;
  controlGoal?(sessionId:string,action:'pause'|'clear',requestId:string,interrupt?:boolean):Promise<{status:'accepted'|'rejected'|'unknown';reason?:string}> };
const reportSchema = z
  .object({
    status: z.enum(['continue', 'complete', 'blocked']),
    summary: z.string().trim().min(1).max(2000),
    progress: z.boolean(),
  })
  .strict();

/** A goal schedules ordinary, separately scoped turns. It never grants tool authority. */
export class ConversationGoals {
  private db: DatabaseSync;
  private conversations: ConversationPort;
  private ports: GoalPorts;
  private closed = false;
  private ticking?: Promise<void>;
  private nativeUpdates = new Map<string,Promise<ConversationGoal>>();
  private hasConversationsTable?: boolean;
  constructor(
    db: DatabaseSync,
    conversations: ConversationPort,
    ports: GoalPorts,
  ) {
    this.db = db;
    this.conversations = conversations;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_goals(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,conversation_id TEXT NOT NULL,
      objective TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
      round_count INTEGER NOT NULL DEFAULT 0,max_rounds INTEGER,current_turn_id TEXT,
      reason TEXT,summary TEXT,completion_source TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
      create_hash TEXT NOT NULL,binding_hash TEXT NOT NULL,anchor_turn_id TEXT,report_marker TEXT NOT NULL,
      processed_turn_id TEXT,last_report_hash TEXT,no_progress INTEGER NOT NULL DEFAULT 0,
      interrupt_requested INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS conversation_goals_chat ON conversation_goals(conversation_id,sequence DESC);
      CREATE TABLE IF NOT EXISTS conversation_goal_turns(
      turn_id TEXT PRIMARY KEY,goal_id TEXT NOT NULL,round_number INTEGER NOT NULL);`);
    if (
      !db
        .prepare('PRAGMA table_info(conversation_goals)')
        .all()
        .some((column) => column.name === 'interrupt_requested')
    )
      db.exec(
        'ALTER TABLE conversation_goals ADD COLUMN interrupt_requested INTEGER NOT NULL DEFAULT 0',
      );
    const columns = db.prepare('PRAGMA table_info(conversation_goals)').all();
    // Existing goals retain their original controller; upgrading must not switch a live objective's engine.
    if (!columns.some((column) => column.name === 'engine'))
      db.exec("ALTER TABLE conversation_goals ADD COLUMN engine TEXT NOT NULL DEFAULT 'crossnode'");
    if (!columns.some((column) => column.name === 'native_iterations'))
      db.exec(
        'ALTER TABLE conversation_goals ADD COLUMN native_iterations INTEGER NOT NULL DEFAULT 0',
      );
    if (!columns.some((column) => column.name === 'native_goal_id'))
      db.exec('ALTER TABLE conversation_goals ADD COLUMN native_goal_id TEXT');
    if (!columns.some((column) => column.name === 'native_interval_iterations'))
      db.exec('ALTER TABLE conversation_goals ADD COLUMN native_interval_iterations INTEGER NOT NULL DEFAULT 0');
    db.prepare(
      "UPDATE conversation_goals SET status='paused',reason='app_restarted',revision=revision+1,updated_at=? WHERE status='active'",
    ).run(new Date().toISOString());
  }
  private dto(row: Row): ConversationGoal {
    return {
      id: String(row.id),
      conversation_id: String(row.conversation_id),
      objective: String(row.objective),
      engine: row.engine === 'native' ? 'native' : 'crossnode',
      native_iterations: Number(row.native_iterations ?? 0),
      status: String(row.status) as ConversationGoal['status'],
      revision: Number(row.revision),
      round_count: Number(row.round_count),
      max_rounds: row.max_rounds === null ? null : Number(row.max_rounds),
      current_turn_id: row.current_turn_id === null ? null : String(row.current_turn_id),
      reason: row.reason === null ? null : String(row.reason),
      summary: row.summary === null ? null : String(row.summary),
      completion_source: row.completion_source === 'agent_report' ? 'agent_report' : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }
  private row(id: string) {
    const row = this.db.prepare('SELECT * FROM conversation_goals WHERE id=?').get(id);
    if (!row) fail('NOT_FOUND', 'Conversation goal not found.');
    return row;
  }
  get(conversationId: string): ConversationGoal | null {
    this.conversations.get(conversationId);
    const row = this.db
      .prepare(
        'SELECT * FROM conversation_goals WHERE conversation_id=? ORDER BY sequence DESC LIMIT 1',
      )
      .get(conversationId);
    return row ? this.dto(row) : null;
  }
  /**
   * Goal shown to clients. A finished (completed/stopped) goal stays visible as the
   * outcome of the latest work, but is retired once the conversation has moved on to a
   * newer turn that does not belong to that goal.
   */
  visible(conversationId: string): ConversationGoal | null {
    const goal = this.get(conversationId);
    if (!goal || (goal.status !== 'completed' && goal.status !== 'stopped')) return goal;
    const last = this.last(conversationId);
    if (!last || last.goal?.id === goal.id) return goal;
    const endedAt = Date.parse(goal.updated_at);
    const lastAt = Date.parse(last.created_at);
    return Number.isFinite(endedAt) && Number.isFinite(lastAt) && lastAt > endedAt ? null : goal;
  }
  private last(conversationId: string): ConversationTurn | undefined {
    return this.conversations.messages({ conversation_id: conversationId, limit: 1 }, { includeChanges: false }).at(-1);
  }
  private binding(chat: Conversation) {
    return hash(
      canonical({
        project: chat.project_id,
        profile: chat.agent_profile_id,
        profile_revision: chat.expected_profile_revision,
        actual_profile_revision: chat.agent_profile?.revision,
        profile_archived: chat.agent_profile?.archived_at ?? null,
        runtime: chat.runtime_options,
        settings: chat.settings,
        branch: chat.branch_id ?? null,
      }),
    );
  }
  private change(id: string, status: ConversationGoal['status'], reason: string | null) {
    this.db
      .prepare(
        "UPDATE conversation_goals SET status=?,reason=?,revision=revision+1,updated_at=? WHERE id=? AND status NOT IN ('completed','stopped') AND (status<>? OR reason IS NOT ?)",
      )
      .run(status, reason, new Date().toISOString(), id, status, reason);
  }
  private assertReady(chat: Conversation, allowOwnedActive = false) {
    if (this.closed || !this.ports.canRun()) fail('BUSY', 'The workbench is stopping.');
    if (chat.deleted) fail('CONVERSATION_DELETED', 'The conversation is deleted.');
    if (chat.archived) fail('CONVERSATION_ARCHIVED', 'Unarchive the conversation before continuing its goal.');
    if (chat.status === 'unknown')
      fail('CONVERSATION_RESULT_UNKNOWN', 'Resolve the uncertain conversation result first.');
    if (chat.active_session_id && !allowOwnedActive)
      fail('BUSY', 'The conversation already has a running turn.');
    const host = this.ports.host(chat.project_id);
    if (host.closed || host.maintenance)
      fail('BUSY', 'The project is not ready for another turn.');
  }
  set(input: unknown): ConversationGoal {
    let mutated = false;
    try {
      const args = conversationProcedures['conversations.goal.set'].parse(input),
        fingerprint = hash(canonical(args));
      const existing = this.db.prepare('SELECT * FROM conversation_goals WHERE id=?').get(args.id);
      if (existing) {
        if (existing.create_hash !== fingerprint)
          fail('IDEMPOTENCY_CONFLICT', 'The goal ID belongs to a different request.');
        return this.dto(existing);
      }
      const chat = this.conversations.get(args.conversation_id);
      const engine = chat.agent_profile?.provider === 'claude' ||
        ['dsh','codex'].includes(chat.agent_profile?.provider??'') && args.max_rounds === null && this.ports.nativeGoalSupported?.(chat) === true ? 'native' : 'crossnode';
      if (['claude','codex'].includes(chat.agent_profile?.provider??'') && engine === 'native' &&
        (chat.agent_profile?.provider==='codex'?Array.from(args.objective).length:args.objective.length)>4000)
        fail('INVALID_ARGUMENT', 'This native goal objective is limited to 4,000 characters.');
      if (engine === 'native' && args.max_rounds !== null)
        fail(
          'UNSUPPORTED',
          'A native goal owns its continuation loop; specify its stopping condition in the objective.',
        );
      if (chat.revision !== args.expected_revision)
        fail('VERSION_CONFLICT', 'Conversation settings changed. Reload before starting.');
      this.assertReady(chat);
      if (this.get(chat.id)?.status === 'active')
        fail('BUSY', 'Pause or stop the current goal first.');
      const last = this.last(chat.id),
        host = this.ports.host(chat.project_id);
      if (
        last?.session?.grant_id &&
        host.store.pendingApprovals().some((item) => item.grant_id === last.session!.grant_id)
      )
        fail('BUSY', 'Resolve the pending conversation approval first.');
      const now = new Date().toISOString();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare(
            "UPDATE conversation_goals SET status='stopped',reason='replaced',revision=revision+1,updated_at=? WHERE conversation_id=? AND status IN ('paused','blocked')",
          )
          .run(now, chat.id);
        this.db
          .prepare(
            `INSERT INTO conversation_goals(id,conversation_id,objective,status,max_rounds,created_at,updated_at,
          create_hash,binding_hash,anchor_turn_id,report_marker,engine) VALUES(?,?,?,'active',?,?,?,?,?,?,?,?)`,
          )
          .run(
            args.id,
            chat.id,
            args.objective,
            args.max_rounds,
            now,
            now,
            fingerprint,
            this.binding(chat),
            last?.id ?? null,
            randomUUID().replaceAll('-', ''),
            engine,
          );
        this.db.exec('COMMIT');
        mutated = true;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      return this.dto(this.row(args.id));
    } catch (error) {
      if (!mutated) markRequestRejected(error);
      throw error;
    }
  }
  private backgroundContinuation(turn: string, byTarget = false): Row | undefined {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_background_continuations'",
        )
        .get()
    )
      return undefined;
    return this.db
      .prepare(
        'SELECT * FROM conversation_background_continuations WHERE ' +
          (byTarget ? 'target_turn_id' : 'source_session_id') +
          '=?',
      )
      .get(turn);
  }
  private activeBackgroundContinuations(conversationId: string): Row[] {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_background_continuations'",
        )
        .get()
    )
      return [];
    return this.db
      .prepare(
        "SELECT * FROM conversation_background_continuations WHERE conversation_id=? AND state IN ('waiting','preparing') ORDER BY created_at DESC",
      )
      .all(conversationId);
  }
  /** Only durable server-continuation links establish ownership. */
  private owner(turnId: string | null | undefined): Row | undefined {
    const seen = new Set<string>();
    let current = turnId;
    while (current && seen.size < 128 && !seen.has(current)) {
      seen.add(current);
      const goal = this.db
        .prepare(
          `SELECT g.* FROM conversation_goal_turns t JOIN conversation_goals g ON g.id=t.goal_id
        WHERE t.turn_id=?`,
        )
        .get(current);
      if (goal) return goal;
      const continuation = this.db
        .prepare(
          'SELECT source_session_id FROM conversation_approval_continuations WHERE target_turn_id=?',
        )
        .get(current);
      const background = !continuation ? this.backgroundContinuation(current, true) : undefined;
      current = continuation
        ? String(continuation.source_session_id)
        : background
          ? String(background.source_session_id)
          : null;
    }
    return undefined;
  }
  private cancelOwned(goal: Row) {
    const chat = this.conversations.get(String(goal.conversation_id));
    const ownsPendingBackground = this.activeBackgroundContinuations(chat.id).some(
      (row) => this.owner(String(row.source_session_id))?.id === goal.id,
    );
    if (
      !chat.deleted &&
      ((chat.active_session_id && this.owner(chat.active_session_id)?.id === goal.id) ||
        ownsPendingBackground)
    )
      this.conversations.cancel(chat.id);
  }
  update(input: unknown): ConversationGoal {
    let mutated = false;
    try {
      const args = conversationProcedures['conversations.goal.update'].parse(input),
        row = this.row(args.goal_id);
      if (row.conversation_id !== args.conversation_id)
        fail('SCOPE_DENIED', 'The goal belongs to a different conversation.');
      const desired =
        args.action === 'resume' ? 'active' : args.action === 'stop' ? 'stopped' : 'paused';
      if (row.revision !== args.expected_revision) {
        if (Number(row.revision) === args.expected_revision + 1 && row.status === desired)
          return this.dto(row);
        fail('VERSION_CONFLICT', 'The goal changed. Reload before updating.');
      }
      if (args.action === 'resume') {
        if (!['paused', 'blocked'].includes(String(row.status)))
          fail('INVALID_STATE', 'Only a paused or blocked goal can resume.');
        if (row.max_rounds !== null && Number(row.round_count) >= Number(row.max_rounds))
          fail(
            'GOAL_ROUND_LIMIT',
            'This goal has reached its round limit. Start a new goal to continue.',
          );
        const chat = this.conversations.get(args.conversation_id),
          last = this.last(chat.id);
        this.assertReady(chat, this.owner(chat.active_session_id)?.id === row.id);
        const own = last && this.owner(last.id)?.id === row.id;
        const receipts = last?.session?.grant_id
          ? this.ports.host(chat.project_id).store.approvalOutcomes(last.session.grant_id)
          : [];
        const waiting =
          this.unsettled(receipts) ||
          this.activeBackgroundContinuations(chat.id).length > 0;
        this.db
          .prepare(
            `UPDATE conversation_goals SET status='active',reason=NULL,revision=revision+1,updated_at=?,binding_hash=?,
          anchor_turn_id=?,current_turn_id=?,processed_turn_id=?,no_progress=0,last_report_hash=NULL,interrupt_requested=0 WHERE id=?`,
          )
          .run(
            new Date().toISOString(),
            this.binding(chat),
            last?.id ?? null,
            own ? last.id : null,
            own ? (chat.active_session_id || waiting ? row.processed_turn_id : last.id) : null,
            row.id,
          );
        mutated = true;
      } else {
        if (['completed', 'stopped'].includes(String(row.status)))
          fail('INVALID_STATE', 'The goal is already finished.');
        this.change(
          String(row.id),
          desired,
          args.action === 'stop' ? 'user_stopped' : 'user_paused',
        );
        mutated = true;
        this.db
          .prepare('UPDATE conversation_goals SET interrupt_requested=? WHERE id=?')
          .run(args.interrupt ? 1 : 0, row.id);
        if (args.interrupt) this.cancelOwned(row);
      }
      return this.dto(this.row(String(row.id)));
    } catch (error) {
      if (!mutated) markRequestRejected(error);
      throw error;
    }
  }
  /** Owner goal buttons use the native state command while its turn is alive.
   * A transport failure never becomes a second command or an implicit kill. */
  async updateWithNativeControl(input: unknown): Promise<ConversationGoal> {
    const args=conversationProcedures['conversations.goal.update'].parse(input),row=this.row(args.goal_id);
    if(row.conversation_id!==args.conversation_id) fail('SCOPE_DENIED','The goal belongs to a different conversation.');
    const chat=this.conversations.get(args.conversation_id);
    if(args.action==='resume'||row.engine!=='native'||!['dsh','codex'].includes(chat.agent_profile?.provider??'')||
      !chat.active_session_id||this.owner(chat.active_session_id)?.id!==row.id) return this.update(args);
    const initialTurn=this.last(chat.id);
    // No SDK goal exists while the owned turn is still queued. Preparation
    // without an observed goal can also be stopped through its existing owner.
    if(initialTurn?.id===chat.active_session_id && ['accepted','preparing'].includes(initialTurn.session?.status ?? '') &&
      !initialTurn.session?.native_session_id) return this.update(args);
    const key=hash(canonical(args)),existing=this.nativeUpdates.get(key);
    if(existing)return existing;
    if(row.revision!==args.expected_revision) {
      const desired=args.action==='stop'?'stopped':'paused';
      if(Number(row.revision)===args.expected_revision+1 && row.status===desired)return this.dto(row);
      fail('VERSION_CONFLICT','The goal changed. Reload before updating.');
    }
    if(!this.ports.controlGoal)fail('UNSUPPORTED','The active runtime does not expose native goal controls.');
    const sessionId=chat.active_session_id,action=args.action==='stop'?'clear':'pause';
    const task=(async()=>{
      const result=await this.ports.controlGoal!(sessionId,action,'goal-control-'+key,args.interrupt);
      const current=this.row(args.goal_id);
      if(['completed','stopped'].includes(String(current.status)))return this.dto(current);
      const last=this.last(chat.id);
      const state=last?.id===sessionId?this.nativeOutcome(current,last).state:undefined;
      if(result.status!=='accepted'&&state!==(action==='pause'?'paused':'cleared'))
        fail(result.status==='unknown'?'GOAL_CONTROL_UNCONFIRMED':'GOAL_CONTROL_REJECTED',
          'Native goal control was not confirmed; no command was replayed and the runtime was not terminated.');
      return this.update({...args,expected_revision:Number(this.row(args.goal_id).revision),interrupt:false});
    })();
    this.nativeUpdates.set(key,task);
    try{return await task;}finally{if(this.nativeUpdates.get(key)===task)this.nativeUpdates.delete(key);}
  }
  pauseForUser(conversationId: string, reason = 'user_action') {
    const goal = this.get(conversationId);
    if (goal?.status === 'active') this.change(goal.id, 'paused', reason);
  }
  /** Mirror commands on the same native goal without creating or resubmitting it. */
  observeNativeState(sessionId: string, payload: unknown) {
    const native=(payload as {native?:{method?:string;params?:Record<string,any>}})?.native;
    const value=native?.params;
    if(native?.method==='crossnode/nativeGoalState'&&value?.provider==='codex'){
      const parsed=codexNativeGoalStateSchema.safeParse(value);if(!parsed.success)return;
      const row=this.owner(sessionId);if(!row||row.engine!=='native'||row.current_turn_id!==sessionId||row.id!==parsed.data.goal_id)return;
      const chat=this.conversations.get(String(row.conversation_id)),turn=this.conversations.getTurn(sessionId);
      if(chat.agent_profile?.provider!=='codex'||turn.session?.native_session_id!==parsed.data.native_session_id)return;
      this.recordCodexState(row,parsed.data);
      return;
    }
    if(native?.method!=='crossnode/nativeControlState'||value?.provider!=='dsh'||typeof value.native_session_id!=='string')return;
    const rows=this.db.prepare(`SELECT * FROM conversation_goals g WHERE engine='native'
      AND sequence=(SELECT MAX(sequence) FROM conversation_goals WHERE conversation_id=g.conversation_id)`).all();
    for(const row of rows) {
      const chat=this.conversations.get(String(row.conversation_id));
      if(chat.agent_profile?.provider!=='dsh'||!row.current_turn_id)continue;
      const latest=this.last(chat.id),original=this.conversations.getTurn(String(row.current_turn_id));
      if(latest?.id!==sessionId||latest.session?.native_session_id!==value.native_session_id||
        original.session?.native_session_id!==value.native_session_id)continue;
      const goal=value.goal;
      if(!row.native_goal_id) {
        if(latest.id!==row.current_turn_id||!goal||typeof goal.id!=='string'||goal.objective!==row.objective)continue;
        this.db.prepare('UPDATE conversation_goals SET native_goal_id=? WHERE id=?').run(goal.id,row.id);
        row.native_goal_id=goal.id;
      }
      // Restore preserves the controller's paused state. Execution needs explicit resume.
      if(value.source==='restore')continue;
      if(latest.id===row.current_turn_id)continue;
      if(value.source!=='command'||typeof value.command_id!=='string')continue;
      if(goal===null) {this.change(String(row.id),'stopped','user_stopped');continue;}
      if(!goal||goal.id!==row.native_goal_id||typeof goal.objective!=='string'||!goal.objective.trim()||
        !Number.isSafeInteger(goal.roundsStarted)||goal.roundsStarted<0||
        !['active','paused','blocked','complete'].includes(goal.phase))continue;
      if(latest.id!==row.current_turn_id) {
        if(value.source!=='command'||typeof value.command_id!=='string')continue;
        this.db.prepare('INSERT OR IGNORE INTO conversation_goal_turns(turn_id,goal_id,round_number) VALUES(?,?,?)')
          .run(latest.id,row.id,Number(row.round_count));
        this.db.prepare('UPDATE conversation_goals SET current_turn_id=? WHERE id=?').run(latest.id,row.id);
      }
      this.db.prepare(`UPDATE conversation_goals SET objective=?,native_iterations=?,revision=revision+1,updated_at=?
        WHERE id=? AND (objective<>? OR native_iterations<>?)`).run(goal.objective,goal.roundsStarted,new Date().toISOString(),row.id,goal.objective,goal.roundsStarted);
      if(goal.phase==='paused'||goal.phase==='blocked')this.change(String(row.id),goal.phase,goal.phase==='paused'?'native_goal_paused':'agent_reported_blocked');
      else if(latest.id!==row.current_turn_id&&value.source==='command') {
        this.change(String(row.id),goal.phase==='active'&&goal.activation!=='armed'?'paused':'active',goal.phase==='active'&&goal.activation!=='armed'?'native_goal_paused':null);
      }
    }
  }
  canAutoResume(conversationId: string): boolean {
    if (!this.hasConversationsTable) {
      this.hasConversationsTable = Boolean(
        this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations'")
          .get(),
      );
    }
    if (this.hasConversationsTable) {
      const row = this.db
        .prepare('SELECT deleted_at, archived_at FROM conversations WHERE id=?')
        .get(conversationId);
      if (!row || row.deleted_at || row.archived_at) return false;
    } else {
      const chat = this.conversations.get(conversationId);
      if (chat.deleted || chat.archived) return false;
    }
    if (
      !this.db
        .prepare('SELECT 1 FROM conversation_goals WHERE conversation_id=? LIMIT 1')
        .get(conversationId)
    ) {
      return true;
    }
    const last = this.last(conversationId),
      owner = this.owner(last?.id);
    return (
      !owner ||
      (!this.closed &&
        this.ports.canRun() &&
        owner.status === 'active' &&
        owner.processed_turn_id !== last?.id)
    );
  }
  private unsettled(receipts: ReturnType<Host['store']['approvalOutcomes']>) {
    return receipts.some(
      (receipt) =>
        !['approved', 'denied'].includes(receipt.approval_state) ||
        !['succeeded', 'failed', 'denied'].includes(receipt.operation_status),
    );
  }
  private noNativeGoalSubmitted(goalId: string) {
    const turns=this.db.prepare('SELECT turn_id FROM conversation_goal_turns WHERE goal_id=?').all(goalId);
    return turns.length>0 && turns.every(row=>{
      try {
        const result=this.conversations.getTurn(String(row.turn_id)).session?.result;
        return !!result && typeof result==='object' && result.model_started===false;
      } catch { return false; }
    });
  }
  private instruction(row: Row, receiptContext = '') {
    const tag = `crossnode-goal-${row.report_marker}`;
    // Keep the protocol first: bounded approval continuations retain the beginning of the request.
    return (
      `Continue the user's goal. Do one useful round, then stop. ` +
      `At the very end, output exactly one <${tag}>JSON</${tag}> report. ` +
      `JSON must have only {"status":"continue"|"complete"|"blocked","summary":"brief factual result","progress":true|false}. ` +
      `Use complete when the goal is achieved, and blocked when user input or permission is required. Do not claim progress from plans alone.\n\n` +
      `User goal:\n${row.objective}\n\nRound ${Number(row.round_count) + 1}.` +
      (row.summary ? `\nPrevious round report: ${row.summary}` : '') +
      receiptContext
    );
  }
  private parseReport(text: string, marker: string) {
    const open = `<crossnode-goal-${marker}>`,
      close = `</crossnode-goal-${marker}>`,
      trimmed = text.trimEnd();
    if (!trimmed.endsWith(close)) return null;
    const start = trimmed.lastIndexOf(open);
    if (start < 0 || trimmed.indexOf(open) !== start) return null;
    const json = trimmed.slice(start + open.length, -close.length);
    if (json.length > 8000) return null;
    try {
      return reportSchema.parse(JSON.parse(json));
    } catch {
      return null;
    }
  }
  /** Structured native telemetry is authoritative about activity, not proof of completion.
   * Claude active_goal:null also means clear/impossible, so it must never imply success. */
  private nativeOutcome(row: Row, turn: ConversationTurn | undefined): NativeGoalOutcome {
    if (
      !turn ||
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'")
        .get()
    )
      return {state: undefined};
    if (turn.session?.provider === 'codex') return this.codexNativeOutcome(row, turn);
    return {state: turn.session?.provider === 'dsh' ? this.dshNativeState(row, turn) : this.claudeNativeState(row, turn)};
  }
  private claudeNativeState(row: Row, turn: ConversationTurn) {
    const event = this.db
      .prepare(
        `SELECT payload_json FROM session_events WHERE session_id=? AND kind='native.event'
      AND json_extract(payload_json,'$.native.type')='active_goal' ORDER BY seq DESC LIMIT 1`,
      )
      .get(turn.session_id ?? turn.id);
    if (!event) return undefined;
    let message: { value?: unknown };
    try {
      message = JSON.parse(String(event.payload_json)).native;
    } catch {
      return undefined;
    }
    if (!message || message.value === undefined) return undefined;
    if (message.value === null) return 'cleared' as const;
    if (typeof message.value !== 'object') return undefined;
    const value = message.value as Record<string, unknown>;
    if (
      value.condition !== row.objective ||
      typeof value.iterations !== 'number' ||
      !Number.isSafeInteger(value.iterations) ||
      value.iterations < 0
    )
      return undefined;
    const summary = typeof value.last_reason === 'string' ? value.last_reason.slice(0, 2000) : null;
    this.db
      .prepare(
        `UPDATE conversation_goals SET native_iterations=?,summary=?,revision=revision+1,updated_at=?
      WHERE id=? AND (native_iterations<>? OR summary IS NOT ?)`,
      )
      .run(value.iterations, summary, new Date().toISOString(), row.id, value.iterations, summary);
    return 'active' as const;
  }
  private dshNativeState(row: Row, turn: ConversationTurn) {
    if (!turn.session?.native_session_id || !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'").get()) return undefined;
    const rows = this.db.prepare(`SELECT payload_json FROM session_events WHERE session_id=? AND kind='native.event'
      AND json_extract(payload_json,'$.native.method')='crossnode/nativeControlState' ORDER BY seq`).all(turn.session_id ?? turn.id);
    let selected: Record<string, unknown> | null | undefined;
    let terminal: 'complete' | 'paused' | 'blocked' | undefined;
    for (const item of rows) {
      let params: Record<string, any>;
      try { params = JSON.parse(String(item.payload_json)).native?.params; } catch { continue; }
      if (!params || params.provider !== 'dsh' || params.native_session_id !== turn.session.native_session_id) continue;
      const value = params.goal;
      if (value === null) { if (!terminal) selected = null; continue; }
      if (!value || typeof value !== 'object' || value.objective !== row.objective || typeof value.id !== 'string' ||
          row.native_goal_id && value.id !== row.native_goal_id ||
          !['active','complete','paused','blocked'].includes(value.phase) || !Number.isSafeInteger(value.roundsStarted) || value.roundsStarted < 0) continue;
      if (selected?.id !== value.id) terminal = undefined;
      selected = value;
      // A restored terminal snapshot precedes the explicit resume command. It
      // does not settle the new activity interval by itself.
      if (!terminal && params.source !== 'restore' && ['complete','paused','blocked'].includes(value.phase)) terminal = value.phase;
    }
    if (selected === undefined) return undefined;
    if (selected === null) return 'cleared' as const;
    const summary = typeof (selected.blockedReason as any)?.message === 'string'
      ? String((selected.blockedReason as any).message).slice(0, 2000) : null;
    this.db.prepare(`UPDATE conversation_goals SET native_iterations=?,summary=?,revision=revision+1,updated_at=?
      WHERE id=? AND (native_iterations<>? OR summary IS NOT ?)`).run(
      selected.roundsStarted as number, summary, new Date().toISOString(), row.id, selected.roundsStarted as number, summary);
    return terminal ?? 'active';
  }
  private recordCodexState(row:Row,value:CodexNativeGoalState):boolean {
    if (row.status === 'completed' || row.status === 'stopped') return false;
    if(value.goal_id!==row.id||value.source==='restore')return false;
    const goal=value.goal;
    if(goal){
      const key=JSON.stringify([goal.threadId,goal.createdAt]);
      if(row.native_goal_id&&row.native_goal_id!==key)return false;
      if(!row.native_goal_id&&goal.objective!==row.objective)return false;
      if(!row.native_goal_id){
        this.db.prepare('UPDATE conversation_goals SET native_goal_id=? WHERE id=?').run(key,row.id);
        row.native_goal_id=key;
      }
    }else if(!row.native_goal_id)return false;
    const prior=Number(row.native_interval_iterations??0),next=Math.max(prior,value.iterations);
    if(next!==prior){
      this.db.prepare(`UPDATE conversation_goals SET native_iterations=native_iterations+?,native_interval_iterations=?,revision=revision+1,updated_at=? WHERE id=?`)
        .run(next-prior,next,new Date().toISOString(),row.id);
      row.native_interval_iterations=next;
    }
    // The native metadata can precede the last response/tool. It changes the
    // observed progress only; final result/owned worker completion settles it.
    return true;
  }
  private codexNativeOutcome(row: Row, turn: ConversationTurn): NativeGoalOutcome {
    if(!turn.session?.native_session_id)return {state:undefined};
    const events=this.db.prepare(`SELECT payload_json FROM session_events WHERE session_id=?
      AND json_extract(payload_json,'$.native.method') IN ('crossnode/nativeGoalState','crossnode/nativeGoalResult') ORDER BY seq`).all(turn.session_id??turn.id);
    let observed: CodexNativeGoalState | undefined;
    for(const item of events){
      let native:Record<string,any>;try{native=JSON.parse(String(item.payload_json)).native;}catch{continue;}
      if(native?.method==='crossnode/nativeGoalState'){
        const state=codexNativeGoalStateSchema.safeParse(native.params);
        if(state.success&&state.data.native_session_id===turn.session.native_session_id&&this.recordCodexState(row,state.data)){
          observed = state.data;
        }
      }else{
        const result=codexNativeGoalResultSchema.safeParse(native?.params);
        if(!result.success||!observed||result.data.goal_id!==row.id||result.data.native_session_id!==turn.session.native_session_id)continue;
        // The owned receipt ends this interval. Never borrow an earlier pause after reactivation.
        const { status, goal_status } = result.data;
        if (goal_status === 'budgetLimited' || goal_status === 'usageLimited') return { state: goal_status };
        if (goal_status === 'complete') return { state: status === 'completed' ? 'complete' : 'blocked' };
        if (goal_status === 'blocked') return { state: 'blocked' };
        const sameState = goal_status === (observed.goal?.status ?? 'cleared');
        const pauseOrigin = result.data.pause_origin ?? (sameState ? observed.pause_origin : undefined);
        if (goal_status === 'cleared' && pauseOrigin === 'user_stop') return { state: 'cleared', pauseOrigin };
        return { state: status === 'failed' ? 'blocked' : goal_status, pauseOrigin };
      }
    }
    // Shutdown may persist a pause without publishing a final receipt. This is diagnostic
    // evidence, never confirmation of a pending control operation or goal completion.
    return {
      state: observed ? 'active' : undefined,
      pauseOrigin: observed?.goal?.status === 'paused' ? observed.pause_origin : undefined,
    };
  }
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    if (this.closed || !this.ports.canRun()) return Promise.resolve();
    const pending = this.runTick();
    this.ticking = pending;
    void pending
      .finally(() => {
        if (this.ticking === pending) this.ticking = undefined;
      })
      .catch(() => {});
    return pending;
  }
  private async runTick() {
    const rows = this.db
      .prepare("SELECT id FROM conversation_goals WHERE status='active' ORDER BY sequence")
      .all();
    for (const item of rows) {
      if (this.closed || !this.ports.canRun()) break;
      try {
        await this.advance(String(item.id));
      } catch (error) {
        if (this.row(String(item.id)).status === 'active')
          this.change(String(item.id), 'blocked', 'controller_' + publicError(error).code);
      }
    }
  }
  private async advance(id: string) {
    let row = this.row(id);
    if (row.status !== 'active') return;
    const chat = this.conversations.get(String(row.conversation_id));
    if (chat.deleted || chat.archived || (this.binding(chat) !== row.binding_hash &&
      !this.conversations.matchesContinuationBinding(chat, String(row.binding_hash), value => this.binding(value)))) {
      this.change(id, 'paused', chat.deleted ? 'conversation_deleted' : chat.archived ? 'conversation_archived' : 'configuration_changed');
      return;
    }
    const last = this.last(chat.id),
      owned = last && this.owner(last.id)?.id === row.id;
    if (last && !owned && last.id !== row.anchor_turn_id) {
      this.change(id, 'paused', 'conversation_changed');
      return;
    }
    // Live Codex state is already mirrored by observeNativeState. Re-read the
    // authoritative log at settlement/recovery, not every second during generation.
    if (chat.active_session_id && last?.session?.provider === 'codex') return;
    const outcome = row.engine === 'native' && owned ? this.nativeOutcome(row, last) : undefined;
    const nativeState = outcome?.state;
    if (chat.active_session_id) return;
    const host = this.ports.host(chat.project_id);
    if (host.closed || host.maintenance) return;
    if (chat.status === 'unknown') {
      this.change(id, 'blocked', chat.context_recovery?.reason === 'operation_outcome_unconfirmed'
        ? 'unresolved_operations' : 'result_unknown');
      return;
    }
    let receiptContext = '';
    if (owned) {
      if (row.current_turn_id !== last.id) {
        this.db
          .prepare(
            'UPDATE conversation_goals SET current_turn_id=?,revision=revision+1,updated_at=? WHERE id=?',
          )
          .run(last.id, new Date().toISOString(), id);
        row = this.row(id);
      }
      const grant = last.session?.grant_id,
        receipts = grant ? host.store.approvalOutcomes(grant) : [];
      if (this.unsettled(receipts)) return;
      if (receipts.length)
        receiptContext =
          '\nConfirmed previous operation outcomes. Do not repeat these operations:\n' +
          JSON.stringify(
            receipts.map((receipt) => ({
              operation_id: receipt.operation_id,
              approval_state: receipt.approval_state,
              operation_status: receipt.operation_status,
              result: JSON.stringify(receipt.result ?? null).slice(0, 2000),
            })),
          ).slice(0, 10000);
      if (row.processed_turn_id !== last.id) {
        const background = this.backgroundContinuation(last.id);
        if (background) {
          // A background continuation has no implicit round limit. Failed
          // internal submissions remain blocked until an owner retries them.
          if (background.state === 'not_started')
            this.change(id, 'blocked', 'background_resume_failed');
          else if (background.state === 'cancelled')
            this.change(id, 'blocked', 'background_resume_cancelled');
          return; // The background controller owns this successor, including its bounded failure state.
        }
        if (this.activeBackgroundContinuations(chat.id).length > 0) return;
        const continuation = this.db
          .prepare(
            'SELECT state FROM conversation_approval_continuations WHERE source_session_id=?',
          )
          .get(last.id);
        if (continuation?.state === 'not_started') {
          this.change(id, 'blocked', 'approval_resume_failed');
          return;
        }
        if (continuation) return; // Reconciliation owns this successor; never race it with a goal send.
        const decision = Math.max(
          ...receipts.map((receipt) => Date.parse(receipt.decided_at ?? '')),
        );
        if (
          receipts.length &&
          (last.status !== 'succeeded' ||
            !Number.isFinite(decision) ||
            Date.parse(last.updated_at) < decision)
        )
          return;
        const origin = outcome?.pauseOrigin;
        const nativePauseReason = codexPauseReason(origin);
        if (origin === 'user_stop' && nativeState === 'cleared') {
          this.change(id, 'stopped', 'user_stopped');
          return;
        }
        if (!['succeeded', 'completed'].includes(last.status)) {
          this.change(id, nativeState === 'paused' ? 'paused' : 'blocked',
            nativeState === 'paused' || origin === 'turn_error' || origin === 'runtime_shutdown'
              ? nativePauseReason : nativeState === 'blocked' ? 'agent_reported_blocked' :
              nativeState==='usageLimited'||nativeState==='budgetLimited'?'native_goal_'+nativeState:'turn_' + last.status);
          return;
        }
        if (row.engine === 'native') {
          this.db
            .prepare('UPDATE conversation_goals SET processed_turn_id=? WHERE id=?')
            .run(last.id, id);
          if (nativeState === 'complete') {
            this.db.prepare("UPDATE conversation_goals SET completion_source='agent_report' WHERE id=?").run(id);
            this.change(id, 'completed', null);
            return;
          }
          if (nativeState === 'blocked') { this.change(id, 'blocked', 'agent_reported_blocked'); return; }
          if(nativeState==='usageLimited'||nativeState==='budgetLimited'){this.change(id,'blocked','native_goal_'+nativeState);return;}
          this.change(
            id,
            'paused',
            nativeState === 'active' || nativeState === 'paused'
              ? nativePauseReason
              : nativeState === 'cleared'
                ? 'native_goal_ended_unverified'
                : 'native_goal_status_unavailable',
          );
          return;
        }
        const report =
          !last.output_truncated &&
          this.parseReport(last.assistant_text, String(row.report_marker));
        if (!report) {
          this.change(id, 'paused', 'report_missing');
          return;
        }
        const reportHash = hash(report.summary.trim().replace(/\s+/g, ' ').toLowerCase());
        const noProgress =
          !report.progress || reportHash === row.last_report_hash ? Number(row.no_progress) + 1 : 0;
        this.db
          .prepare(
            `UPDATE conversation_goals SET processed_turn_id=?,summary=?,last_report_hash=?,no_progress=?,
          revision=revision+1,updated_at=? WHERE id=?`,
          )
          .run(last.id, report.summary, reportHash, noProgress, new Date().toISOString(), id);
        if (report.status === 'complete') {
          this.db
            .prepare("UPDATE conversation_goals SET completion_source='agent_report' WHERE id=?")
            .run(id);
          this.change(id, 'completed', 'agent_reported_complete');
          return;
        }
        if (report.status === 'blocked') {
          this.change(id, 'blocked', 'agent_reported_blocked');
          return;
        }
        if (noProgress >= 2) {
          this.change(id, 'paused', 'no_progress');
          return;
        }
        row = this.row(id);
      }
    }
    if (row.max_rounds !== null && Number(row.round_count) >= Number(row.max_rounds)) {
      this.change(id, 'paused', 'round_limit');
      return;
    }
    if (this.closed || !this.ports.canRun() || this.row(id).status !== 'active') return;
    if (row.engine === 'native' && ['dsh','codex'].includes(chat.agent_profile?.provider??'') && this.ports.nativeGoalSupported?.(chat) !== true) {
      this.change(id, 'blocked', 'native_goal_unavailable');
      return;
    }
    const turnId = 'goal-turn-' + randomUUID(),
      resumeNativeGoal = Number(row.round_count)>0 && !this.noNativeGoalSubmitted(id),
      text =
        row.engine === 'native' ? String(row.objective) : this.instruction(row, receiptContext);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('INSERT INTO conversation_goal_turns VALUES(?,?,?)')
        .run(turnId, id, Number(row.round_count) + 1);
      this.db
        .prepare(
          `UPDATE conversation_goals SET current_turn_id=?,round_count=round_count+1,native_interval_iterations=0,
        revision=revision+1,updated_at=? WHERE id=?`,
        )
        .run(turnId, new Date().toISOString(), id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    try {
      await this.conversations.send({
        conversation_id: chat.id,
        id: turnId,
        expected_revision: chat.revision,
        idempotency_key: turnId,
        text,
        ...(row.engine === 'native' ? { native_goal: String(row.objective),
          ...(chat.agent_profile?.provider==='codex'?{native_goal_id:String(row.id)}:{}),
          ...(['dsh','codex'].includes(chat.agent_profile?.provider??'') && resumeNativeGoal ? {native_goal_action:'resume' as const} : {}) } : {}),
      }, undefined, 'system');
    } catch (error) {
      if (this.row(id).status === 'active')
        this.change(id, 'blocked', 'send_' + publicError(error).code);
    } finally {
      const current = this.row(id);
      if (this.closed || current.interrupt_requested === 1) this.cancelOwned(current);
    }
  }
  async close() {
    if (!this.closed) {
      this.closed = true;
      for (const row of this.db
        .prepare("SELECT * FROM conversation_goals WHERE status='active'")
        .all()) {
        this.change(String(row.id), 'paused', 'app_closed');
        this.db
          .prepare('UPDATE conversation_goals SET interrupt_requested=1 WHERE id=?')
          .run(row.id);
        this.cancelOwned(row);
      }
    }
    await this.ticking;
    await Promise.allSettled([...this.nativeUpdates.values()]);
  }
}
