import {
  subagentTerminal,
  type NativeAgentSource,
  type NativeSubagentUpdate,
  type SeededSubagent,
  type SubagentObservationState,
} from '../../contracts/src/native-subagents.ts';

type Event = Record<string, any>;
type Child = NativeSubagentUpdate & {
  turn?: string;
  stopId?: string;
  runId?: string;
  backgroundReport?: 'pending' | 'passive' | 'received';
  stream?: string;
  attemptSeq: number;
  aliasSet: Set<string>;
  codexQueuedTurn?: { after?: string };
  messages: Map<string, string>;
};
type ProvisionalClaudeCall = {
  id: string;
  parent: string;
  kind?: NativeSubagentUpdate['kind'];
  workflow_name?: string;
  title: string;
  task?: string;
  model?: string;
  startedAt: string;
};
const string = (value: unknown): string | undefined => typeof value === 'string' && value.length ? value : undefined;
const text = (content: unknown): string => Array.isArray(content)
  ? content.filter((part: any) => part?.type === 'text' && typeof part.text === 'string').map((part: any) => part.text).join('\n') : typeof content === 'string' ? content : '';

const codexStatusMap: Record<string, NativeSubagentUpdate['status']> = {
  pendingInit: 'running',
  running: 'running',
  interrupted: 'cancelled',
  completed: 'completed',
  errored: 'failed',
  shutdown: 'cancelled',
  notFound: 'unknown',
};

/** Per-process native ancestry. Nothing here grants authority to an arbitrary thread id. */
export class ProviderSubagents {
  readonly children = new Map<string, Child>();
  private aliases = new Map<string, string>();
  private provisional = new Map<string, ProvisionalClaudeCall>();
  private waiting = new Map<string, { input: number; approval: number }>();
  private backgroundTasks = new Map<string, { runId?: string; ambient: boolean }>();
  private codexInputs = new Map<string, { turns: Map<string, string | undefined>; settled: boolean }>();
  /** Claude addresses a subagent by the `name` it was launched with. */
  private claudeNames = new Map<string, Set<string>>();
  /** Tool-use and agent ids with a native launch receipt, so a rejected launch never claims its name. */
  private claudeLaunched = new Set<string>();
  readonly provider: 'codex' | 'claude';
  private root: () => string | undefined;
  private emit: (event: Event) => void;
  constructor(provider: 'codex' | 'claude', root: () => string | undefined, emit: (event: Event) => void) {
    this.provider = provider; this.root = root; this.emit = emit;
  }

  get(id: unknown): Child | undefined {
    const key = string(id);
    return key ? this.children.get(this.aliases.get(key) ?? key) : undefined;
  }
  owns(id: unknown) { return id === this.root() || !!this.get(id); }
  /** Whether a Claude `SendMessage` recipient is a subagent launched inside this session. */
  ownsClaudeRecipient(to: string): boolean {
    for (const call of this.claudeNames.get(to) ?? [])
      if (this.claudeLaunched.has(call) || this.get(call)?.stopId) return true;
    return this.claudeLaunched.has(to) || !!this.get(to);
  }
  source(id: unknown): NativeAgentSource | undefined {
    const child = this.get(id) ?? this.promoteProvisional(id);
    return child ? { native_id: child.native_id, ...(child.parent_native_id ? { parent_native_id: child.parent_native_id } : {}), title: child.title } : undefined;
  }
  get running() {
    return [...this.children.values()].some(child => child.codexQueuedTurn || !subagentTerminal(child.status)) ||
      this.awaitingClaudeBackgroundReport;
  }
  get awaitingClaudeBackgroundReport() {
    return [...this.children.values()].some(child => child.backgroundReport === 'pending') ||
      [...this.backgroundTasks].some(([id, task]) => {
        const child = this.get(id);
        return !task.ambient && (!child || (!!task.runId && !!child.runId && task.runId > child.runId));
      });
  }
  matchesTurn(threadId: unknown, turnId: unknown) {
    const child = this.get(threadId);
    return !!child && !subagentTerminal(child.status) && !!child.turn && child.turn === turnId;
  }
  private bindAlias(alias: string | undefined, canonicalId: string) {
    if (!alias) return;
    this.aliases.set(alias, canonicalId);
    const child = this.children.get(canonicalId);
    if (child && alias !== canonicalId) child.aliasSet.add(alias);
  }
  private publish(child: Child) {
    const {
      turn: _turn, stopId: _stop, runId: _run, backgroundReport: _backgroundReport, stream: _stream,
      attemptSeq, aliasSet, codexQueuedTurn: _queued, messages: _messages, ...rest
    } = child;
    const aliases = [...aliasSet].filter(alias => alias !== child.native_id);
    const params: NativeSubagentUpdate = {
      ...rest,
      attempt_seq: attemptSeq,
      ...(child.attempt_id ? { attempt_id: child.attempt_id } : {}),
      ...(aliases.length ? { aliases } : {}),
    };
    this.emit({ method: 'crossnode/subagent', params });
  }
  private createChild(id: string, parent: string, patch: Partial<NativeSubagentUpdate> = {}): Child | undefined {
    const rootId = this.root();
    if (!rootId || id === rootId || !this.owns(parent)) return undefined;
    const existing = this.get(id);
    const child: Child = existing ?? {
      provider: this.provider,
      native_id: id,
      parent_native_id: parent,
      root_native_id: rootId,
      title: this.provider === 'claude' ? 'Claude subagent' : 'Codex subagent',
      status: 'running',
      started_at: new Date().toISOString(),
      can_stop: false,
      observation_state: 'live',
      observation_reason: null,
      attemptSeq: patch.attempt_seq ?? 1,
      aliasSet: new Set(patch.aliases ?? []),
      messages: new Map(),
    };
    if (patch.aliases) {
      for (const alias of patch.aliases) {
        if (alias !== child.native_id) {
          child.aliasSet.add(alias);
          this.aliases.set(alias, child.native_id);
        }
      }
    }
    const { aliases: _aliases, attempt_seq: patchSeq, ...rest } = patch;
    if (patchSeq && patchSeq > child.attemptSeq) child.attemptSeq = patchSeq;
    Object.assign(child, rest);
    this.children.set(child.native_id, child);
    return child;
  }
  private register(id: string, parent: string, patch: Partial<NativeSubagentUpdate> = {}) {
    const child = this.createChild(id, parent, patch);
    if (!child) return undefined;
    this.publish(child);
    return child;
  }
  private startAttempt(child: Child, nextAttemptId?: string) {
    child.attemptSeq += 1;
    child.attempt_id = nextAttemptId;
    child.status = 'running';
    child.ended_at = null;
    child.observation_state = 'live';
    child.observation_reason = null;
    child.messages.clear();
  }
  private promoteProvisional(id: unknown): Child | undefined {
    const key = string(id);
    if (!key) return undefined;
    const pending = this.provisional.get(key);
    if (!pending) return undefined;
    this.provisional.delete(key);
    return this.register(pending.id, pending.parent, {
      ...(pending.kind ? { kind: pending.kind } : {}),
      ...(pending.workflow_name ? { workflow_name: pending.workflow_name } : {}),
      title: pending.title,
      ...(pending.task ? { task: pending.task } : {}),
      ...(pending.model !== undefined ? { model: pending.model } : {}),
      started_at: pending.startedAt,
    });
  }
  /** Seed verified ancestry on cold resume without republishing stale cards or claiming liveness. */
  seedKnownChildren(entries: SeededSubagent[]) {
    const rootId = this.root();
    if (!rootId || !entries.length) return;
    let remaining = [...entries];
    for (let pass = 0; pass < 8 && remaining.length; pass++) {
      const next: SeededSubagent[] = [];
      let progressed = false;
      for (const entry of remaining) {
        if (!entry.native_id || entry.native_id === rootId) continue;
        if (this.get(entry.native_id)) {
          for (const alias of entry.aliases ?? []) this.bindAlias(alias, this.get(entry.native_id)!.native_id);
          continue;
        }
        const parent = entry.parent_native_id ?? rootId;
        if (!this.owns(parent)) { next.push(entry); continue; }
        const settledStatus = entry.status && subagentTerminal(entry.status) ? entry.status : 'unknown';
        const child = this.createChild(entry.native_id, parent, {
          ...(entry.kind ? { kind: entry.kind } : {}),
          ...(entry.workflow_name !== undefined ? { workflow_name: entry.workflow_name } : {}),
          ...(entry.title ? { title: entry.title } : {}),
          ...(entry.task ? { task: entry.task } : {}),
          ...(entry.model !== undefined ? { model: entry.model } : {}),
          status: settledStatus,
          can_stop: false,
          ...(entry.attempt_id ? { attempt_id: entry.attempt_id } : {}),
          ...(entry.attempt_seq ? { attempt_seq: entry.attempt_seq } : {}),
          ...(entry.aliases ? { aliases: entry.aliases } : {}),
          observation_state: settledStatus === 'unknown' ? 'detached' : 'ended',
        });
        if (child) progressed = true;
      }
      if (!progressed) break;
      remaining = next;
    }
  }
  update(id: unknown, patch: Partial<NativeSubagentUpdate>) {
    const child = this.get(id);
    if (!child) return;
    if (subagentTerminal(child.status) && patch.status && !subagentTerminal(patch.status)) return;
    if (patch.attempt_seq && patch.attempt_seq < child.attemptSeq) return;
    Object.assign(child, patch);
    if (patch.attempt_seq && patch.attempt_seq > child.attemptSeq) child.attemptSeq = patch.attempt_seq;
    if (subagentTerminal(child.status)) {
      child.can_stop = false;
      child.ended_at ??= new Date().toISOString();
      child.observation_state ??= child.status === 'unknown' ? 'detached' : 'ended';
    } else {
      child.observation_state = patch.observation_state ?? 'live';
      child.observation_reason = patch.observation_reason ?? null;
    }
    this.publish(child);
  }
  wait(id: unknown, kind: 'input' | 'approval') {
    const child = this.get(id) ?? this.promoteProvisional(id);
    if (!child) return () => {};
    const pending = this.waiting.get(child.native_id) ?? { input: 0, approval: 0 };
    this.waiting.set(child.native_id, pending); pending[kind]++;
    this.update(child.native_id, { status: pending.input ? 'waiting_input' : 'waiting_approval' });
    return () => { pending[kind]--; this.update(child.native_id,
      { status: pending.input ? 'waiting_input' : pending.approval ? 'waiting_approval' : 'running' }); };
  }
  end(
    status: 'cancelled' | 'unknown',
    observation?: { state?: SubagentObservationState; reason?: string; activity?: string },
  ) {
    for (const child of this.children.values()) {
      const queued = child.codexQueuedTurn;
      child.codexQueuedTurn = undefined;
      child.backgroundReport = undefined;
      if (queued || !subagentTerminal(child.status)) {
        this.update(child.native_id, {
          status,
          ...(observation?.activity ? { activity: observation.activity } : {}),
          observation_state: observation?.state ?? (status === 'cancelled' ? 'ended' : 'detached'),
          observation_reason: observation?.reason ?? (status === 'cancelled' ? null : 'SUBAGENT_RESULT_UNCONFIRMED'),
        });
      }
    }
    this.provisional.clear();
    this.codexInputs.clear();
    this.backgroundTasks.clear();
  }
  private output(child: Child, id: string, value: string, delta = false) {
    child.messages.set(id, delta ? (child.messages.get(id) ?? '') + value : value);
    child.output = [...child.messages.values()].join('\n\n');
    // Deltas already have their own detail channel; snapshot only at message/progress boundaries.
    if (!delta) this.publish(child);
  }
  private detail(child: Child, event: Event) {
    // Preserve child records in their own channel; never reinterpret them as root messages.
    this.emit({ method: 'crossnode/subagentEvent', params: { native_id: child.native_id, event } });
  }
  record(id: unknown, event: Event) { const child = this.get(id); if (child) this.detail(child, event); }

  codex(event: Event): boolean {
    const p = event.params ?? {}, thread = p.thread;
    if (event.method === 'thread/started' && thread) {
      const parent = string(thread.parentThreadId) ?? string(thread.source?.subAgent?.thread_spawn?.parent_thread_id);
      if (parent && string(thread.id)) this.register(thread.id, parent, {
        title: string(thread.name) ?? string(thread.agentNickname) ?? string(thread.agentRole) ?? 'Codex subagent',
        task: string(thread.preview), model: string(thread.model),
      });
    }
    const item = p.item;
    if (item?.type === 'collabAgentToolCall' && this.owns(item.senderThreadId) && p.threadId === item.senderThreadId) {
      const inputKey = JSON.stringify([item.senderThreadId, p.turnId, item.id]);
      let input = item.tool === 'sendInput' ? this.codexInputs.get(inputKey) : undefined;
      if (item.tool === 'sendInput' && !input) {
        input = {
          turns: new Map((item.receiverThreadIds ?? []).filter((id: unknown) => typeof id === 'string')
            .map((id: string) => [id, this.get(id)?.turn])),
          settled: false,
        };
        this.codexInputs.set(inputKey, input);
      }
      for (const id of item.receiverThreadIds ?? []) {
        if (typeof id !== 'string') continue;
        const state = item.agentsStates?.[id];
        if (item.tool === 'spawnAgent') {
          this.register(id, item.senderThreadId, {
            ...(string(item.prompt) ? { task: item.prompt } : {}),
            ...(string(item.model) ? { model: item.model } : {}),
          });
        } else if (!this.get(id) && ['sendInput', 'resumeAgent', 'followupTask', 'wait', 'closeAgent'].includes(item.tool)) {
          // Resumed Codex threads may reference pre-existing children via collab calls.
          const initialStatus = codexStatusMap[state?.status] ?? (item.tool === 'closeAgent' ? 'running' : 'completed');
          this.createChild(id, item.senderThreadId, {
            ...(string(item.prompt) ? { task: item.prompt } : {}),
            ...(string(item.model) ? { model: item.model } : {}),
            status: initialStatus,
            can_stop: false,
          });
          if (input && !input.turns.has(id)) input.turns.set(id, undefined);
        }
        const child = this.get(id);
        if (!child) continue;
        // sendInput and closeAgent expose the status from before the operation,
        // not an authoritative new turn outcome. Real 0.165/0.167 may emit the
        // next turn/started on either side of the sendInput completion receipt.
        if (item.tool === 'sendInput') {
          if (event.method === 'item/completed' && item.status === 'completed' && input && !input.settled &&
            child.turn === input.turns.get(id)) {
            child.codexQueuedTurn = { after: child.turn };
            if (subagentTerminal(child.status)) {
              child.turn = undefined;
              this.startAttempt(child, undefined);
              this.update(id, { status: 'running', can_stop: false });
            }
          }
          continue;
        }
        if (item.tool === 'closeAgent') continue;
        if (['resumeAgent', 'followupTask'].includes(item.tool) && event.method === 'item/completed' && item.status === 'completed') {
          child.turn = undefined;
          this.startAttempt(child, undefined);
        }
        const status = codexStatusMap[state?.status];
        if (status) this.update(id, { status, ...(string(state.message) ? { output: state.message } : {}) });
      }
      if (input && event.method === 'item/completed') input.settled = true;
    }
    const child = this.get(p.threadId ?? thread?.id);
    if (!child) return false;
    if (event.method === 'turn/started' && string(p.turn?.id)) {
      if (child.codexQueuedTurn?.after === p.turn.id) return true;
      const wasQueuedBlankAttempt = !!child.codexQueuedTurn && !child.attempt_id && !subagentTerminal(child.status);
      const isNextAttempt = (!!child.turn && child.turn !== p.turn.id) ||
        (!!child.attempt_id && child.attempt_id !== p.turn.id) ||
        subagentTerminal(child.status);
      child.codexQueuedTurn = undefined;
      if (isNextAttempt && !wasQueuedBlankAttempt) {
        this.startAttempt(child, p.turn.id);
      } else {
        child.attempt_id = p.turn.id;
        child.status = 'running';
        child.ended_at = null;
        child.observation_state = 'live';
        child.observation_reason = null;
      }
      child.turn = p.turn.id;
      this.update(child.native_id, { status: 'running', can_stop: true, attempt_id: p.turn.id });
    }
    if (p.turnId && child.turn && p.turnId !== child.turn) return true;
    if (event.method === 'turn/completed' && (!child.turn || child.turn === p.turn?.id)) {
      if (child.codexQueuedTurn && child.codexQueuedTurn.after === p.turn?.id) {
        child.turn = undefined;
        this.startAttempt(child, undefined);
        this.update(child.native_id, { status: 'running', can_stop: false });
      } else {
        child.codexQueuedTurn = undefined;
        const status = p.turn?.status === 'completed' ? 'completed' : p.turn?.status === 'interrupted' ? 'cancelled' : 'failed';
        this.update(child.native_id, {
          status,
          ...(string(p.turn?.id) ? { attempt_id: p.turn.id } : {}),
          observation_state: 'ended',
          observation_reason: null,
        });
      }
    }
    if (event.method === 'item/agentMessage/delta' && typeof p.delta === 'string') this.output(child, string(p.itemId) ?? 'message', p.delta, true);
    if (event.method === 'item/completed' && item?.type === 'agentMessage' && typeof item.text === 'string') this.output(child, string(item.id) ?? 'message', item.text);
    if (event.method === 'item/started' && item && item.type !== 'reasoning' && item.type !== 'agentMessage')
      this.update(child.native_id, { activity: string(item.tool) ?? string(item.name) ?? item.type });
    if (!event.method?.includes('reasoning')) this.detail(child, event);
    return true;
  }

  private expectClaudeBackgroundReport(child: Child, passive = false) {
    if (child.backgroundReport === 'received') return;
    if (passive) child.backgroundReport = 'passive';
    else child.backgroundReport ??= 'pending';
  }
  claude(event: Event): boolean {
    const ownerKey = string(event.parent_tool_use_id) ?? string(event.agent_id);
    const owner = this.get(ownerKey) ?? (ownerKey && this.provisional.has(ownerKey) ? this.promoteProvisional(ownerKey) : undefined);
    const parent = owner?.native_id ?? this.root();
    const blocks = event.message?.content;
    if (event.type === 'assistant' && parent && (!event.parent_tool_use_id || owner) && Array.isArray(blocks)) {
      for (const block of blocks) if (block?.type === 'tool_use' && ['Agent', 'Task', 'Workflow'].includes(block.name) && string(block.id)) {
        const name = block.name === 'Workflow' ? undefined : string(block.input?.name);
        if (name) this.claudeNames.set(name, (this.claudeNames.get(name) ?? new Set()).add(block.id));
        if (!this.get(block.id) && !this.provisional.has(block.id)) {
          const isWorkflow = block.name === 'Workflow';
          const workflowName = isWorkflow ? string(block.input?.name) ?? string(block.input?.workflow_name) : undefined;
          // Keep tool_use provisional until linked by tool_use_id, child traffic, or sync tool_result
          // so a task_started omitting optional tool_use_id never splits into two concurrent records.
          this.provisional.set(block.id, {
            id: block.id,
            parent,
            kind: isWorkflow ? 'workflow' : 'subagent',
            ...(workflowName ? { workflow_name: workflowName } : {}),
            title: isWorkflow
              ? (string(block.input?.description) ?? workflowName ?? string(block.input?.title) ?? 'Claude workflow')
              : (string(block.input?.description) ?? string(block.input?.subagent_type) ?? 'Claude subagent'),
            task: string(block.input?.prompt) ?? (isWorkflow ? (string(block.input?.goal) ?? string(block.input?.description)) : undefined),
            model: string(block.input?.model),
            startedAt: new Date().toISOString(),
          });
        }
      }
    }
    if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
      const live = new Map<string, { runId?: string; ambient: boolean }>();
      for (const task of event.tasks ?? []) if ((task.task_type === 'local_agent' || task.task_type === 'local_workflow') && string(task.task_id)) {
        live.set(task.task_id, { runId: string(task.run_id), ambient: task.ambient === true });
        const child = this.get(task.task_id);
        // The level can precede task_started: do not manufacture a second row before tool-use aliases are known.
        if (child && !subagentTerminal(child.status)) {
          child.stopId = task.task_id;
          this.expectClaudeBackgroundReport(child, task.ambient === true);
          this.update(child.native_id, { can_stop: true });
        }
      }
      // A snapshot can discover running tasks. The matching completion notification
      // releases a tracked task's pending report, even if its status changed first.
      this.backgroundTasks = live;
    }
    if (event.type === 'system' && event.subtype === 'task_started' && string(event.task_id)) {
      // task_started is also emitted for shell/MCP tasks. They are not subagents or workflows.
      const toolUseId = string(event.tool_use_id);
      let old = this.get(toolUseId) ?? this.get(event.task_id);
      if (!old && toolUseId && this.provisional.has(toolUseId)) {
        old = this.promoteProvisional(toolUseId);
      }
      const incomingRunId = string(event.run_id);
      if (old?.runId && incomingRunId && incomingRunId < old.runId) return true;
      const workflowName = string(event.workflow_name);
      const isWorkflow = event.task_type === 'local_workflow' || !!workflowName;
      if (old || event.task_type === 'local_agent' || isWorkflow || string(event.subagent_type)) {
        const isNextRun = !!old && ((!!incomingRunId && !!old.runId && incomingRunId > old.runId) ||
          (!!incomingRunId && !old.runId && subagentTerminal(old.status)) ||
          (!incomingRunId && subagentTerminal(old.status)));
        const child = old ?? this.register(event.task_id, this.get(event.parent_task_id)?.native_id ?? this.root()!, {
          ...(isWorkflow ? { kind: 'workflow', title: string(event.description) ?? workflowName ?? 'Claude workflow' } : {}),
          ...(workflowName ? { workflow_name: workflowName } : {}),
          ...(incomingRunId ? { attempt_id: incomingRunId } : {}),
        });
        if (child) {
          this.bindAlias(event.task_id, child.native_id);
          if (toolUseId) this.bindAlias(toolUseId, child.native_id);
          if (isNextRun) {
            this.startAttempt(child, incomingRunId);
            child.backgroundReport = undefined;
          } else {
            if (incomingRunId) child.attempt_id = incomingRunId;
            child.status = 'running';
            child.ended_at = null;
            child.observation_state = 'live';
            child.observation_reason = null;
          }
          child.stopId = event.task_id;
          child.runId = incomingRunId ?? child.runId;
          const backgroundTask = this.backgroundTasks.get(event.task_id);
          const passive = event.skip_transcript === true || event.ambient === true || backgroundTask?.ambient === true;
          if (event.is_backgrounded === true || backgroundTask || passive) this.expectClaudeBackgroundReport(child, passive);
          this.update(child.native_id, {
            ...(isWorkflow ? { kind: 'workflow' as const } : {}),
            ...(workflowName ? { workflow_name: workflowName } : {}),
            title: string(event.description) ?? workflowName ?? child.title,
            task: string(event.prompt) ?? child.task,
            parent_native_id: this.get(event.parent_task_id)?.native_id ?? child.parent_native_id,
            can_stop: true,
            status: 'running',
            ...(child.attempt_id ? { attempt_id: child.attempt_id } : {}),
          });
        }
      }
    }
    const task = this.get(event.task_id);
    if (task && string(event.run_id) && task.runId && event.run_id < task.runId) return true;
    if (task && event.type === 'system') {
      if (event.subtype === 'task_progress') this.update(task.native_id, { activity: string(event.summary) ?? string(event.last_tool_name) ?? event.description });
      if (event.subtype === 'task_notification' && ['completed', 'failed', 'stopped'].includes(event.status)) {
        task.backgroundReport = 'received';
        this.update(task.native_id, {
          status: event.status === 'completed' ? 'completed' : event.status === 'stopped' ? 'cancelled' : 'failed',
          output: event.summary ?? task.output,
          ...(string(event.run_id) ? { attempt_id: event.run_id } : {}),
          observation_state: 'ended',
          observation_reason: null,
        });
      }
      if (event.subtype === 'task_updated') {
        if (event.patch?.is_backgrounded === true) this.expectClaudeBackgroundReport(task);
        const status = ({ completed: 'completed', failed: 'failed', killed: 'cancelled' } as Record<string, NativeSubagentUpdate['status']>)[event.patch?.status];
        this.update(task.native_id, {
          ...(status ? { status, observation_state: 'ended', observation_reason: null } : {}),
          ...(string(event.patch?.description) ? { title: event.patch.description } : {}),
        });
      }
    }
    if (event.type === 'user' && Array.isArray(blocks)) for (const block of blocks) {
      if (block?.type !== 'tool_result' || !string(block.tool_use_id)) continue;
      const toolUseId = block.tool_use_id as string;
      const linkedId = string(event.tool_use_result?.agentId) ?? string(event.tool_use_result?.task_id)
        ?? string(event.tool_use_result?.taskId) ?? string(block.agent_id);
      const isAsyncLaunch = event.tool_use_result?.isAsync === true || event.tool_use_result?.status === 'async_launched';
      const pending = this.provisional.get(toolUseId);
      if (linkedId && (pending || this.get(toolUseId))) {
        this.claudeLaunched.add(toolUseId);
        this.claudeLaunched.add(linkedId);
      }
      if (pending) {
        const linked = linkedId ? this.get(linkedId) : undefined;
        if (linked) {
          this.provisional.delete(toolUseId);
          this.bindAlias(toolUseId, linked.native_id);
          if (isAsyncLaunch) this.expectClaudeBackgroundReport(linked);
          const patch: Partial<NativeSubagentUpdate> = {};
          if (!linked.kind && pending.kind) patch.kind = pending.kind;
          if (!linked.workflow_name && pending.workflow_name) patch.workflow_name = pending.workflow_name;
          if (!linked.task && pending.task) patch.task = pending.task;
          if ((!linked.title || linked.title === 'Claude subagent' || linked.title === 'Claude workflow') && pending.title) patch.title = pending.title;
          if (!linked.model && pending.model) patch.model = pending.model;
          if (Object.keys(patch).length) this.update(linked.native_id, patch);
          else this.publish(linked);
          continue;
        }
        if (isAsyncLaunch && linkedId) {
          // A launch receipt can arrive before task_started. Keep its identity
          // attached so the root result cannot overtake the new background task.
          const launched = this.promoteProvisional(toolUseId);
          if (launched) {
            this.bindAlias(linkedId, launched.native_id);
            this.expectClaudeBackgroundReport(launched);
            this.publish(launched);
          }
          continue;
        }
        if (isAsyncLaunch) continue;
        this.provisional.delete(toolUseId);
        const promoted = this.register(pending.id, pending.parent, {
          ...(pending.kind ? { kind: pending.kind } : {}),
          ...(pending.workflow_name ? { workflow_name: pending.workflow_name } : {}),
          title: pending.title,
          ...(pending.task ? { task: pending.task } : {}),
          ...(pending.model !== undefined ? { model: pending.model } : {}),
          started_at: pending.startedAt,
        });
        if (promoted) {
          this.update(promoted.native_id, {
            status: block.is_error ? 'failed' : 'completed',
            output: text(block.content),
            observation_state: 'ended',
            observation_reason: null,
          });
        }
        continue;
      }
      const target = this.get(toolUseId);
      if (target && isAsyncLaunch) {
        this.expectClaudeBackgroundReport(target);
        continue;
      }
      // A background tool's initial receipt is not task completion.
      if (target && !target.stopId) this.update(target.native_id, {
        status: block.is_error ? 'failed' : 'completed',
        output: text(block.content),
        observation_state: 'ended',
        observation_reason: null,
      });
    }
    if (owner) {
      if (event.type === 'stream_event' && event.event?.type === 'message_start') owner.stream = string(event.event.message?.id);
      if (event.type === 'assistant') this.output(owner, string(event.message?.id) ?? string(event.uuid) ?? 'message', text(blocks));
      if (event.type === 'stream_event' && event.event?.delta?.type === 'text_delta')
        this.output(owner, owner.stream ?? 'message', event.event.delta.text ?? '', true);
      if (event.type === 'tool_progress') this.update(owner.native_id, { activity: event.tool_name });
      if (!(event.type === 'stream_event' && event.event?.delta?.type?.includes('thinking'))) this.detail(owner, event);
    }
    return !!owner || !!event.parent_tool_use_id || (event.type === 'system' && ['task_started', 'task_progress', 'task_notification', 'task_updated', 'background_tasks_changed'].includes(event.subtype));
  }
}
