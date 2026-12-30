import { useEffect, useMemo } from 'react';
import { read, type Data } from './lib-api.ts';
import { useCoalesced, useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t as tr } from './lib-i18n.ts';
import { useSwarmTick } from './lib-store.ts';
import type { PresenceState } from './lib-types.ts';
import { isSwarmOpen, pickConversationSwarm, type EffectiveWorkstreamStatus } from './lib-swarm-core.ts';
import {
  deriveSwarmMemberAccessScope,
  type SwarmMemberAccessScope,
} from '../../swarm/src/contracts.ts';

export {
  extractSwarmSlots,
  isSwarmOpen,
  pickConversationSwarm,
  swarmSlotCandidates,
  swarmSlotFromProfile,
} from './lib-swarm-core.ts';
export type { EffectiveWorkstreamStatus, SwarmSlotInput } from './lib-swarm-core.ts';

export type SwarmSnapshot = Data<'swarm.snapshot'>;
export type SwarmRecord = SwarmSnapshot['swarm'];
export type SwarmMember = SwarmSnapshot['members'][number];
export type SwarmMemberSummary = SwarmSnapshot['member_summaries'][string];
export type SwarmBoardMessage = SwarmSnapshot['recent_messages'][number];
export type SwarmLanding = SwarmSnapshot['landings'][number];
export type SwarmWorkstream = SwarmRecord['overview']['workstreams'][number];

/** Lightweight: which Swarm (if any) belongs to this conversation. Refreshes on `swarm.*` events. */
export function useConversationSwarmRecord(projectId: string | null, conversationId: string | null) {
  const tick = useSwarmTick(projectId);
  const list = useResource(
    projectId && conversationId ? `swarm-list:${projectId}:${conversationId}` : null,
    (signal) =>
      read('swarm.list', { project_id: projectId!, host_conversation_id: conversationId!, include_closed: true }, signal),
  );
  const refresh = useCoalesced(() => list.reload(), 300);
  useEffect(() => { if (tick) refresh(); }, [tick, refresh]);
  const swarm = useMemo(() => pickConversationSwarm(list.data?.swarms ?? []), [list.data]);
  return { swarm, loading: list.loading, error: list.error, reload: list.reload };
}

/** Full snapshot for the Swarm panel; `swarm.*` events are coalesced into one refetch. */
export function useSwarmSnapshot(projectId: string | null, swarmId: string | null) {
  const tick = useSwarmTick(projectId);
  const snapshot = useResource(
    swarmId ? 'swarm-snapshot:' + swarmId : null,
    (signal) => read('swarm.snapshot', { swarm_id: swarmId!, recent_messages_limit: 120 }, signal),
  );
  const refresh = useCoalesced(() => snapshot.reload(), 250);
  useEffect(() => { if (tick) refresh(); }, [tick, refresh]);
  // Safety net while the event stream reconnects.
  useVisiblePoll(() => { if (isSwarmOpen(snapshot.data?.swarm)) refresh(); }, 8000);
  return snapshot;
}

export function swarmStatusLabel(status: string): string {
  switch (status) {
    case 'active': return tr('进行中', 'Running');
    case 'paused': return tr('已暂停', 'Paused');
    case 'needs_attention': return tr('需要处理', 'Needs attention');
    case 'completed': return tr('已完成', 'Completed');
    case 'cancelled': return tr('已取消', 'Cancelled');
    case 'shutdown': return tr('已结束', 'Ended');
    default: return status;
  }
}

export function memberStateLabel(state: string, options?: { calmStandby?: boolean }): string {
  switch (state) {
    case 'spawning': return tr('启动中', 'Starting');
    case 'queued': return tr('排队中', 'Queued');
    case 'working': return tr('工作中', 'Working');
    case 'waiting': return tr('等待中', 'Waiting');
    case 'waiting_for_user':
      return options?.calmStandby ? tr('待命中', 'Standby') : tr('等你处理', 'Needs you');
    case 'stopped': return tr('已停下', 'Stopped');
    case 'failed': return tr('失败', 'Failed');
    case 'unknown': return tr('状态未知', 'Unknown');
    case 'killing': return tr('正在移除', 'Removing');
    case 'killed': return tr('已移除', 'Removed');
    default: return state;
  }
}

export function runtimeStateLabel(state: string): string {
  switch (state) {
    case 'warm': return tr('热待命', 'Warm');
    case 'cold': return tr('冷待命', 'Cold');
    case 'active': return tr('运行中', 'Active');
    case 'reconnecting': return tr('重连中 · 不重复执行', 'Reconnecting · no re-run');
    default: return state;
  }
}

export function boardKindLabel(kind: string): string {
  switch (kind) {
    case 'brief': return tr('任务说明', 'Brief');
    case 'directive': return tr('指令', 'Directive');
    case 'handoff': return tr('交接', 'Handoff');
    case 'question': return tr('提问', 'Question');
    case 'blocker': return tr('受阻', 'Blocker');
    case 'review_request': return tr('请求复核', 'Review request');
    case 'result': return tr('结果', 'Result');
    case 'ack': return tr('收到', 'Ack');
    case 'status_update': return tr('进度', 'Status');
    case 'system_notice': return tr('系统通知', 'System');
    case 'system_fallback': return tr('系统兜底', 'Fallback');
    case 'circuit_breaker': return tr('防循环暂停', 'Loop breaker');
    case 'member_event': return tr('成员变动', 'Member event');
    default: return kind;
  }
}

export function workstreamStatusLabel(status: EffectiveWorkstreamStatus): string {
  switch (status) {
    case 'pending': return tr('待开始', 'Pending');
    case 'in_progress': return tr('进行中', 'In progress');
    case 'review': return tr('复核中', 'In review');
    case 'verified':
    case 'completed': return tr('已完成', 'Completed');
    case 'landed': return tr('已落地', 'Landed');
    case 'blocked': return tr('受阻', 'Blocked');
    case 'failed': return tr('失败', 'Failed');
    case 'stopped': return tr('已停下', 'Stopped');
    case 'cancelled': return tr('已取消', 'Cancelled');
    default: return status;
  }
}

export function landingStatusLabel(status: string): string {
  switch (status) {
    case 'planning': return tr('规划中', 'Planning');
    case 'staging': return tr('暂存合并中', 'Staging');
    case 'conflict': return tr('有冲突', 'Conflict');
    case 'verifying': return tr('验证中', 'Verifying');
    case 'landed': return tr('已落地', 'Landed');
    case 'held_for_user': return tr('等你确认', 'Awaiting you');
    case 'failed': return tr('失败', 'Failed');
    case 'aborted': return tr('已放弃', 'Aborted');
    default: return status;
  }
}

/** Avatar presence for a member; shared by the Swarm panel and the host conversation strip. */
export function swarmMemberPresence(
  member: Pick<SwarmMember, 'member_state' | 'runtime_state'>,
  swarmStatus: string,
  calmStandby = false,
): PresenceState {
  if (swarmStatus === 'paused' && member.member_state !== 'killed') return 'paused';
  if (member.runtime_state === 'reconnecting') return 'disconnected';
  switch (member.member_state) {
    case 'spawning': return 'starting';
    case 'queued': return 'queued';
    case 'working': return 'working';
    case 'waiting_for_user': return calmStandby ? 'standby' : 'waiting_approval';
    case 'failed': return 'failed';
    case 'unknown': return 'unknown';
    case 'killing':
    case 'killed': return 'cancelled';
    default: return 'standby';
  }
}

/** Visual tone for a member: drives the avatar ring and status dot. */
export type SwarmTone = 'live' | 'ready' | 'idle' | 'attention' | 'bad' | 'off';
export function memberTone(
  member: Pick<SwarmMember, 'member_state' | 'runtime_state'>,
  options?: { calmStandby?: boolean },
): SwarmTone {
  if (member.member_state === 'unknown' || member.runtime_state === 'reconnecting') return 'attention';
  if (member.member_state === 'waiting_for_user') return options?.calmStandby ? 'ready' : 'attention';
  if (member.member_state === 'failed') return 'bad';
  if (member.member_state === 'killed' || member.member_state === 'killing') return 'off';
  if (member.member_state === 'working' || member.member_state === 'spawning' || member.member_state === 'queued') return 'live';
  return 'idle';
}

export function formatSwarmAccessScope(
  member: Pick<SwarmMember, 'role' | 'permission' | 'active_grant_id' | 'allow_external_read' | 'task_read_grant'>,
  scope?: SwarmMemberAccessScope | null,
): {
  label: string;
  externalLabel: string;
  browserLabel: string;
  summary: string;
  title: string;
} {
  const effective = scope ?? deriveSwarmMemberAccessScope(member);
  const label =
    member.role === 'coordinator'
      ? effective.write_access
        ? tr('主控可写', 'Lead write')
        : tr('主控只读', 'Lead read-only')
      : effective.write_access
        ? effective.external_dirs === 'host_policy'
          ? tr('项目与节点可写', 'Project & node write')
          : tr('项目内可写', 'Project write')
        : tr('项目内只读', 'Project read-only');
  const scopedDirs = effective.external_read_dirs ?? [];
  const publicOrigins = effective.public_web_origins ?? [];
  const externalLabel =
    effective.external_dirs === 'host_policy'
      ? tr('外部按主会话策略', 'External: host policy')
      : effective.external_dirs === 'read_only'
        ? tr('外部只读', 'External: read-only')
        : effective.external_dirs === 'scoped_read_only'
          ? tr(`指定目录只读 (${scopedDirs.length || 1})`, `Scoped dirs (${scopedDirs.length || 1})`)
          : tr('外部不可读', 'No external dirs');
  const browserLabel =
    effective.task_browser === 'unavailable'
      ? tr('无浏览器', 'No browser')
      : effective.task_browser === 'public_read_only'
        ? publicOrigins.length > 0
          ? tr(`公开网页只读 (${publicOrigins.length})`, `Public web read-only (${publicOrigins.length})`)
          : tr('公开网页只读', 'Public web read-only')
        : effective.task_browser_reason === 'read_only'
          ? tr('主会话网页只读', 'Host tabs read-only')
          : tr('主会话浏览器', 'Host browser');
  const summary =
    member.role === 'coordinator'
      ? [label, browserLabel].join(' · ')
      : [label, externalLabel, browserLabel].join(' · ');
  const fsText =
    effective.filesystem_scope === 'execution_node'
      ? tr('文件范围：执行节点', 'Files: execution node')
      : tr('文件范围：仅项目内', 'Files: project only');
  const cmdText = effective.command_execution
    ? tr('命令执行：允许', 'Commands: allowed')
    : tr('命令执行：禁止', 'Commands: disabled');
  const extText =
    effective.external_dirs === 'host_policy'
      ? tr('外部目录：按节点策略', 'External dirs: node policy')
      : effective.external_dirs === 'read_only'
        ? tr('外部目录：非敏感路径只读', 'External dirs: read-only')
        : effective.external_dirs === 'scoped_read_only'
          ? tr(
              `外部目录：按任务只读（${scopedDirs.join(', ') || '已限定目录'}，任务结束自动回收）`,
              `External dirs: task-scoped read-only (${scopedDirs.join(', ') || 'scoped'}, reclaimed on task end)`,
            )
          : tr('外部目录：不可读', 'External dirs: denied');
  const browserText =
    effective.task_browser === 'unavailable'
      ? tr('任务浏览器：未开放（成员隔离）', 'Task browser: unavailable (worker isolation)')
      : effective.task_browser === 'public_read_only'
        ? tr(
            `任务浏览器：无登录态公开网页只读（${publicOrigins.length > 0 ? publicOrigins.join(', ') : '禁止本地端口与跨源跳出'}，任务结束自动回收）`,
            `Task browser: zero-login public web read-only (${publicOrigins.length > 0 ? publicOrigins.join(', ') : 'no local ports or cross-origin hops'}, reclaimed on task end)`,
          )
        : effective.task_browser_reason === 'read_only'
          ? tr('任务浏览器：仅可查看主会话已授权页面', 'Task browser: view authorized host tabs only')
          : tr('任务浏览器：取决于本轮主会话绑定和浏览器设置', 'Task browser: subject to host turn binding and browser settings');
  const policy = member.active_grant_id
    ? tr('本轮访问策略', 'Turn access policy')
    : tr('执行时访问策略（当前无活动授权）', 'Execution policy (no active grant)');
  return {
    label,
    externalLabel,
    browserLabel,
    summary,
    title: [policy, fsText, cmdText, extText, browserText].join(' · '),
  };
}
