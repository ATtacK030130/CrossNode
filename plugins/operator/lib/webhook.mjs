export const OPERATOR_WEBHOOK_EVENTS = [
  'turn_finished',
  'question_asked',
  'approval_requested',
  'swarm_attention',
  'swarm_settled',
  'usage_limit',
];

const WEBHOOK_EVENT_ALIASES = new Map([
  ['turn_finished', 'turn_finished'],
  ['turn_failed', 'turn_finished'],
  ['question_asked', 'question_asked'],
  ['question', 'question_asked'],
  ['approval_requested', 'approval_requested'],
  ['approval', 'approval_requested'],
  ['swarm_attention', 'swarm_attention'],
  ['swarm_settled', 'swarm_settled'],
  ['usage_limit', 'usage_limit'],
]);

export function normalizeWebhookEventsList(events) {
  if (!Array.isArray(events)) return [...OPERATOR_WEBHOOK_EVENTS];
  const out = [];
  for (const item of events) {
    const mapped = WEBHOOK_EVENT_ALIASES.get(String(item ?? '').trim());
    if (mapped && !out.includes(mapped)) {
      out.push(mapped);
    }
  }
  return out;
}

export function classifyOperatorWebhookEvent(event) {
  if (!event || typeof event.kind !== 'string') return null;
  const { kind, payload } = event;
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;

  if (kind === 'conversation.turn_finished') {
    return 'turn_finished';
  }

  if (
    kind === 'question.requested' ||
    kind === 'question.created' ||
    kind === 'user_input.requested'
  ) {
    return 'question_asked';
  }

  if (
    kind === 'approval.requested' ||
    kind === 'operation.awaiting_approval' ||
    kind === 'approval.legacy_migration_repaired'
  ) {
    return 'approval_requested';
  }

  if (
    kind === 'conversation.usage_limit_continue.error' ||
    kind === 'swarm.usage_limit.waiting' ||
    kind === 'usage_limit' ||
    kind.startsWith('usage_limit.')
  ) {
    return 'usage_limit';
  }
  if (kind === 'conversation.usage_limit_continue.updated') {
    if (!record || !Object.hasOwn(record, 'state')) return 'usage_limit';
    const state = record.state;
    if (!state || typeof state !== 'object') return null;
    if (state.state === 'cancelled' || state.state === 'ready') return null;
    return 'usage_limit';
  }

  if (
    kind === 'swarm.round_settled' ||
    kind === 'swarm.settled' ||
    kind === 'swarm.standby'
  ) {
    return 'swarm_settled';
  }

  if (
    kind === 'swarm.paused' ||
    kind === 'swarm.needs_attention' ||
    kind === 'swarm.waiting_for_user' ||
    kind === 'swarm.budget_exhausted' ||
    kind === 'swarm.failed' ||
    kind === 'swarm.landing.held_for_user' ||
    kind === 'swarm.landing.conflict' ||
    kind === 'swarm.dispatch.error' ||
    kind === 'swarm.watchdog.error' ||
    kind === 'swarm.recovery.fenced_unknown' ||
    kind === 'swarm.watchdog.stall_unresolved' ||
    kind === 'swarm.watchdog.silent_hang' ||
    kind === 'swarm.watchdog.queue_starvation' ||
    kind === 'swarm.worker_failure_notice.error' ||
    kind === 'swarm.permission_narrowing_revocation_failed' ||
    kind === 'swarm.quota.deferred' ||
    kind === 'swarm.quota.cooldown'
  ) {
    return 'swarm_attention';
  }

  if (kind === 'swarm.member.state_changed') {
    const memberState = typeof record?.member_state === 'string' ? record.member_state : '';
    const runtimeState = typeof record?.runtime_state === 'string' ? record.runtime_state : '';
    if (
      memberState === 'failed' ||
      memberState === 'unknown' ||
      runtimeState === 'error' ||
      runtimeState === 'failed'
    ) {
      return 'swarm_attention';
    }
    return null;
  }

  if (kind === 'swarm.board.posted') {
    const postKind = typeof record?.kind === 'string' ? record.kind : '';
    if (record?.budget_exhausted === true || postKind === 'blocker') {
      return 'swarm_attention';
    }
    return null;
  }

  return null;
}

export function isSwarmSnapshotTriggerEvent(kind) {
  if (typeof kind !== 'string' || !kind.startsWith('swarm.')) return false;
  return (
    kind === 'swarm.member.state_changed' ||
    kind === 'swarm.board.posted' ||
    kind === 'swarm.overview_updated' ||
    kind === 'swarm.started' ||
    kind === 'swarm.resumed' ||
    kind === 'swarm.paused' ||
    kind === 'swarm.shutdown' ||
    kind === 'swarm.cancelled' ||
    kind.startsWith('swarm.landing.')
  );
}

const READ_ONLY_RPC_EXACT = new Set([
  'mobile.status',
  'mobile.devices.list',
  'system.capabilities',
  'system.diagnostics',
  'system.events',
  'system.fonts.list',
  'system.preferences.get',
  'projections.thread_shells',
  'projections.unread_summary',
  'events.state',
  'trash.count',
  'pending.summary',
  'conversations.metadata',
  'conversations.activity',
  'conversations.unread_counts',
  'conversations.interjections',
  'conversations.messages',
  'conversations.branches',
  'conversations.edit_preview',
  'conversations.rewind_preview',
  'teams.presence',
  'teams.jobs',
  'teams.get_job',
  'teams.messages',
  'teams.chat',
  'teams.interjections',
  'teams.reports',
  'teams.reviews',
  'teams.events',
  'skills.installs',
  'skills.install_status',
  'character_animations.catalogue',
  'character_media.import_status',
  'character_bindings.resolve',
  'agent_profiles.models',
  'agent_profiles.controls',
  'agent_profiles.account',
  'agent_profiles.preview',
  'agent_profiles.probe',
  'agent_profiles.diagnose',
  'agent_updates.inventory',
  'agent_updates.get',
  'workspaces.changes',
  'workspaces.compare',
  'git.status',
  'git.diff',
  'git.summary',
  'git.worktrees',
  'git.branches',
  'git.log',
  'files.preview',
  'files.locate',
  'files.locate_batch',
  'files.external_capabilities',
]);

const READ_ONLY_NODE_TOOLS = new Set([
  'workspace_info',
  'files_list',
  'files_read',
  'files_stat',
  'files_search',
  'documents_read',
  'images_read',
  'video_frames',
  'git_status',
  'git_diff',
  'rules_read',
  'operations_get',
  'operations_lookup',
  'events_list',
  'changes_get',
  'changes_preview',
  'commands_status',
  'commands_output',
  'browser_snapshot',
  'browser_tabs',
  'browser_screenshot',
  'visual_capture',
  'artifacts_read',
  'host_conversation_read',
  'call_result_read',
  'extensions_list',
  'skills_read',
  'skills_install_status',
  'memory_list',
  'memory_read',
  'history_search',
  'history_read',
  'swarm_status',
  'swarm_read_board',
  'swarm_inspect_evidence',
]);

export function isOperatorReadOnlyRpc(method, params = {}) {
  const m = String(method ?? '');
  if (m === 'tools.invoke') {
    const req = params && typeof params === 'object' ? params.request : null;
    const tool = req && typeof req === 'object' && typeof req.tool === 'string' ? req.tool : '';
    return READ_ONLY_NODE_TOOLS.has(tool);
  }
  if (READ_ONLY_RPC_EXACT.has(m)) return true;
  if (m.startsWith('dashboard.') || m.startsWith('usage.') || m.startsWith('history.')) {
    return true;
  }
  return /\.(list|list_deleted|list_archived|list_pinned|get|history|revisions|snapshot|status|changes_summary|changes_detail|board_read|read|search|stat|diff|inspect|preview|lookup|discover|catalogue|models|controls|account|inventory|capabilities|diagnostics|summary|events|land_plan|member_sessions|inspect_evidence)$/.test(
    m,
  );
}

export function summarizeOperatorActivity(method, params = {}) {
  const safeParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const parts = [];
  if (method === 'tools.invoke' && safeParams.request && typeof safeParams.request === 'object') {
    const tool = safeParams.request.tool;
    if (typeof tool === 'string' && tool.trim()) {
      parts.push(`tool=${tool.trim().slice(0, 64)}`);
    }
  }
  for (const key of [
    'project_id',
    'workspace_id',
    'conversation_id',
    'swarm_id',
    'question_id',
    'operation_id',
    'tool',
    'slug',
    'member_name',
    'target_name',
    'name',
    'id',
  ]) {
    const val = safeParams[key];
    if (typeof val === 'string' && val.trim()) {
      const entry = `${key}=${val.trim().slice(0, 64)}`;
      if (!parts.includes(entry)) parts.push(entry);
    }
    if (parts.length >= 3) break;
  }
  return parts.join(' ');
}
