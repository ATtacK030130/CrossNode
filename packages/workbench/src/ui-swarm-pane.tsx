import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { mutate, newId, read, type Params } from './lib-api.ts';
import { useAgentProfiles } from './lib-catalog-resources.ts';
import { ago } from './lib-format.ts';
import { getLocale, t as tr, useLocale } from './lib-i18n.ts';
import { modelCatalogLookupProfile } from './lib-model-catalog-profile.ts';
import { modelOptionDescription, modelOptionLabel } from './lib-model-display.ts';
import {
  computeSwarmBoardOlderPageQuery,
  countSwarmAttentionItems,
  deriveSwarmIdleUnfinished,
  filterSwarmBoardMessages,
  isCoordinatorCalmStandby,
  isSwarmRoundStandby,
  mergeSwarmBoardMessages,
  parseSwarmBoardBodyPrefix,
  partitionSwarmMembers,
  sortSwarmBoardMessagesNewestFirst,
  summarizeSwarmWorkstreams,
  type PartitionedSwarmMembers,
  type SwarmIdleUnfinishedSummary,
  type SwarmWorkstreamSummary,
} from './lib-swarm-core.ts';
import { exchangesOf, swarmExchanges } from './lib-swarm-graph.ts';
import {
  boardKindLabel,
  formatSwarmAccessScope,
  isSwarmOpen,
  landingStatusLabel,
  memberTone,
  swarmStatusLabel,
  swarmMemberPresence,
  useSwarmSnapshot,
  workstreamStatusLabel,
  type EffectiveWorkstreamStatus,
  type SwarmBoardMessage,
  type SwarmMember,
  type SwarmSnapshot,
} from './lib-swarm.ts';
import {
  bumpMemorySignal,
  consumeDockToolOpen,
  consumeHistoryJump,
  dockToolOpenStore,
  historyJumpStore,
  toast,
  useEventCallback,
  useStore,
} from './lib-store.ts';
import type { PresenceState, Profile } from './lib-types.ts';
import { Avatar } from './ui-avatar.tsx';
import { useContextMenuState } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Field, Loading, Tabs, useAction } from './ui-kit.tsx';
import { lazyView } from './ui-lazy-view.tsx';
import { Markdown } from './ui-markdown.tsx';
import { menuIcon } from './ui-menu-items.tsx';
import { effortName, useModelCatalog } from './ui-model-options.tsx';
import { PlanMark } from './ui-plan.tsx';
import { Select } from './ui-select.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { SwarmMemberTelemetryPopover } from './ui-swarm-member-telemetry.tsx';
import { SwarmMemberChatDrawer } from './ui-swarm-member-chat.tsx';
import { SwarmGraph } from './ui-swarm-graph.tsx';
import { MemberFigure, memberRoleLabel, MemberName, SectionHead } from './ui-swarm-parts.tsx';
import { RosterSubagentBadge, SpotlightSubagents, useSwarmSubagents, type SwarmSubagents } from './ui-swarm-subagents.tsx';
import { modelIdentifier } from '../../contracts/src/model-identifier-pattern.ts';
import {
  classifySwarmWorkerFailure,
  swarmMemberResumeAtMs,
  type SwarmWorkerFailureKind,
} from '../../swarm/src/member-error.ts';
import { formatUsageLimitClock } from './lib-usage-limit-continue.ts';
import type { CatalogModel } from '../../agent-host/src/model-catalog.ts';

const ConfigProfileEditor = lazyView(
  async () => ({ default: (await import('./form-profile.tsx')).ProfileEditor }),
  { compact: true },
);

export interface SwarmHostConfig {
  projectId: string;
  conversationId: string;
  swarmId: string;
}

type Tab = 'overview' | 'board' | 'members' | 'graph';
type WorktreeAction = 'require_landed' | 'keep_branch' | 'force_discard';

const presenceOf = swarmMemberPresence;

function excerpt(text: string | null | undefined, max = 120) {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

/** Flatten a Markdown summary into one plain-text line for compact list rows. */
function plainSummary(text: string | null | undefined, max = 600) {
  const plain = (text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2');
  return excerpt(plain, max);
}

function memberRetryFeedback(result: { queued: boolean; reason: string | null }): {
  message: string;
  tone: 'ok' | 'info' | 'bad';
} {
  if (result.queued) {
    return { message: tr('已重新触发', 'Retried'), tone: 'ok' };
  }
  switch (result.reason) {
    case 'no_pending_task':
      return { message: tr('该成员没有待重试的任务', 'No pending task to retry'), tone: 'info' };
    case 'already_active':
      return { message: tr('该成员已在运行中', 'Member is already active'), tone: 'info' };
    case 'member_not_failed':
      return { message: tr('该成员当前不处于失败状态', 'Member is not in a failed state'), tone: 'info' };
    case 'swarm_paused':
      return { message: tr('编队已暂停，请先继续编队', 'Swarm is paused; resume swarm first'), tone: 'bad' };
    case 'budget_exhausted':
      return { message: tr('本轮唤醒额度已用完，请先补充额度', 'Wake budget exhausted; add more wakes first'), tone: 'bad' };
    default:
      return { message: tr('当前无法重新触发该成员', 'Cannot retry this member right now'), tone: 'bad' };
  }
}

async function retryMemberAction(
  action: ReturnType<typeof useAction>,
  swarmId: string,
  targetName: string,
  scope: { project_id: string },
  onChanged: () => void,
) {
  const result = await action.run('retry:' + targetName, () =>
    mutate(
      'swarm.member_retry',
      { swarm_id: swarmId, target_name: targetName, idempotency_key: newId('swret') },
      tr('重试失败成员', 'Retry failed member'),
      scope,
    ),
  );
  if (result) {
    const feedback = memberRetryFeedback(result);
    toast(feedback.message, feedback.tone);
  }
  onChanged();
}

function formatFullTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Date(ms).toLocaleString(getLocale());
  } catch {
    return iso;
  }
}

function memberErrorCode(member: SwarmMember): string | null {
  const code = member.last_error?.code;
  return typeof code === 'string' && code.trim() ? code.trim() : null;
}

function memberErrorText(member: SwarmMember): string | null {
  const err = member.last_error;
  if (!err || typeof err !== 'object') return null;
  const code = memberErrorCode(member);
  const message = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : null;
  if (message && code) return `${message} (${code})`;
  return message ?? code;
}

/** A member that hit a usage limit and continues by itself after the reset. */
function memberUsageLimitText(member: SwarmMember): string | null {
  const resumeAtMs = swarmMemberResumeAtMs(member);
  if (resumeAtMs === null) return null;
  const time = formatUsageLimitClock(new Date(resumeAtMs).toISOString());
  return tr(`额度已用尽，${time} 自动继续`, `Usage limit reached. Continues automatically at ${time}`);
}

function memberFailureKind(member: SwarmMember): SwarmWorkerFailureKind | null {
  return member.member_state === 'failed' ? classifySwarmWorkerFailure(memberErrorCode(member)) : null;
}

/** What has to be fixed before a retry can succeed. Retry itself stays available. */
function memberFailureHint(member: SwarmMember): string | null {
  switch (memberFailureKind(member)) {
    case 'authentication':
      return tr(
        '使用这个 Agent 的成员都会这样失败。修复它的登录或凭据后，再点「重试」。',
        'Every member on this Agent fails the same way. Fix its sign-in or credentials, then choose Retry.',
      );
    case 'configuration':
      return tr(
        '这个 Agent 的本机配置有变化，需要你核对并重新加载。保存后会自动重试受影响的成员。',
        'The native configuration of this Agent changed and needs your review. Affected members are retried after you reload and save it.',
      );
    default:
      return null;
  }
}

/** Reload an Agent's changed native configuration from a failed member, then retry the members it stopped. */
function useMemberConfigReload(members: readonly SwarmMember[], retry: (memberName: string) => Promise<void>) {
  const profiles = useAgentProfiles(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const button = (member: SwarmMember, disabled: boolean) => {
    const profile = memberFailureKind(member) === 'configuration'
      ? profiles.data?.find((p) => p.id === member.agent_profile_id)
      : undefined;
    return profile ? (
      <Button small icon="refresh" disabled={disabled} onClick={() => setEditing(profile)}>
        {tr('重新加载配置', 'Reload configuration')}
      </Button>
    ) : null;
  };
  const retryAffected = async (profileId: string) => {
    for (const member of members) {
      if (member.agent_profile_id === profileId && memberFailureKind(member) === 'configuration') await retry(member.name);
    }
  };
  const editor = editing ? (
    <ConfigProfileEditor
      profile={editing}
      knownProfiles={profiles.data ?? []}
      onClose={() => setEditing(null)}
      onDone={() => {
        setEditing(null);
        profiles.reload();
        void retryAffected(editing.id);
      }}
    />
  ) : null;
  return { button, editor };
}

// --- swarm-model-switch-helpers:start ---
const FALLBACK_EFFORT_PRESETS: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'low', name: 'low' },
  { id: 'medium', name: 'medium' },
  { id: 'high', name: 'high' },
];

/** Compact display of a Swarm member's model and reasoning effort, e.g. `opus · high`. */
export function formatMemberModelEffort(
  model: string | null | undefined,
  effort: string | null | undefined,
): string | null {
  const m = typeof model === 'string' ? model.trim() : '';
  const e = typeof effort === 'string' ? effort.trim() : '';
  if (m && e) return `${m} · ${e}`;
  return m || e || null;
}

/** Compact label for a queued next-turn model/effort switch. */
export function formatPendingSwitchLabel(
  pending: { model: string | null; reasoning_effort: string | null } | null | undefined,
  currentModel?: string | null,
): string | null {
  if (!pending) return null;
  const formatted = formatMemberModelEffort(pending.model ?? currentModel, pending.reasoning_effort);
  if (formatted) return formatted;
  return 'default';
}

export interface MemberSwitchTargetState {
  model: string;
  reasoning_effort: string | null;
  hasPending: boolean;
}

/** Initial dialog draft state: pre-fills from pending_model_switch when present, else current member values. */
export function resolveMemberSwitchInitialTarget(member: {
  model: string | null;
  reasoning_effort: string | null;
  pending_model_switch?: {
    model: string | null;
    reasoning_effort: string | null;
  } | null;
}): MemberSwitchTargetState {
  const pending = member.pending_model_switch ?? null;
  if (pending) {
    return {
      model: (pending.model ?? member.model ?? '').trim(),
      reasoning_effort: pending.reasoning_effort ? pending.reasoning_effort.trim() : null,
      hasPending: true,
    };
  }
  return {
    model: (member.model ?? '').trim(),
    reasoning_effort: member.reasoning_effort ? member.reasoning_effort.trim() : null,
    hasPending: false,
  };
}

export type CatalogModelOption = Pick<
  CatalogModel,
  'id' | 'name' | 'reasoning_efforts' | 'default_reasoning_effort' | 'is_default' | 'resolved_model'
>;

export interface ResolvedEffortOptions {
  matchedModel: CatalogModelOption | null;
  options: Array<{ id: string; name: string }>;
  defaultEffort: string | null;
  fromCatalog: boolean;
}

/** Resolve reasoning effort choices for the chosen model, preserving any current value and providing fallback presets. */
export function resolveEffortOptionsForModel(
  catalogModels: ReadonlyArray<CatalogModelOption>,
  selectedModelId: string,
  currentEffort: string | null,
): ResolvedEffortOptions {
  const trimmedId = selectedModelId.trim();
  const matchedModel =
    (trimmedId ? catalogModels.find((m) => m.id === trimmedId) : catalogModels.find((m) => m.is_default)) ?? null;
  const catalogEfforts = matchedModel?.reasoning_efforts ?? [];
  const fromCatalog = catalogEfforts.length > 0;
  const baseOptions = fromCatalog ? [...catalogEfforts] : [...FALLBACK_EFFORT_PRESETS];
  const trimmedEffort = currentEffort?.trim() || null;
  if (trimmedEffort && !baseOptions.some((opt) => opt.id === trimmedEffort)) {
    baseOptions.push({ id: trimmedEffort, name: trimmedEffort });
  }
  return {
    matchedModel,
    options: baseOptions,
    defaultEffort: matchedModel?.default_reasoning_effort ?? null,
    fromCatalog,
  };
}

/** Keep previous effort if the newly selected model supports it; otherwise fall back to the model's default (or null). */
export function nextEffortForModelChange(
  catalogModels: ReadonlyArray<Pick<CatalogModel, 'id' | 'reasoning_efforts' | 'default_reasoning_effort'>>,
  nextModelId: string,
  previousEffort: string | null,
): string | null {
  const trimmedId = nextModelId.trim();
  const nextModel = trimmedId ? catalogModels.find((m) => m.id === trimmedId) : undefined;
  if (!nextModel) return previousEffort;
  if (previousEffort === null) return null;
  if (nextModel.reasoning_efforts.some((e) => e.id === previousEffort)) {
    return previousEffort;
  }
  return nextModel.default_reasoning_effort ?? null;
}

/** Build a clean display string for a model catalog <option> without duplicating identical name/id. */
export function catalogModelOptionText(
  model: Pick<CatalogModel, 'id' | 'name' | 'is_default' | 'resolved_model'>,
  defaultSuffix = ' · Default',
): string {
  const base = modelOptionLabel(model as CatalogModel);
  const withId = base === model.id || base.includes(model.id) ? base : `${base} (${model.id})`;
  return model.is_default ? `${withId}${defaultSuffix}` : withId;
}

export interface BuildSwitchPayloadInput {
  swarmId: string;
  member: {
    name: string;
    role: string;
    member_state: string;
    model: string | null;
    reasoning_effort: string | null;
    pending_model_switch?: {
      model: string | null;
      reasoning_effort: string | null;
    } | null;
  };
  nextModel: string;
  nextEffort: string | null;
  cancelActiveTurn: boolean;
  reason?: string;
  idempotencyKey: string;
}

export type MemberSwitchModelPayload = Params<'swarm.member_switch_model'>;

/**
 * Compute the minimal valid `swarm.member_switch_model` payload, or `null` when nothing
 * changed relative to the current/pending state or when the input is invalid.
 */
export function buildMemberSwitchModelPayload(
  input: BuildSwitchPayloadInput,
): MemberSwitchModelPayload | null {
  if (input.member.member_state === 'killed') return null;
  const baseline = resolveMemberSwitchInitialTarget(input.member);
  const currentModel = (input.member.model ?? '').trim();
  const currentEffort = input.member.reasoning_effort ? input.member.reasoning_effort.trim() : null;
  const nextModel = input.nextModel.trim();
  const nextEffort = input.nextEffort && input.nextEffort.trim() ? input.nextEffort.trim() : null;

  // Clearing a non-empty model to empty is not representable by the RPC schema (`model?: min(1)`).
  if (!nextModel && baseline.model) return null;
  if (nextModel && !modelIdentifier.test(nextModel)) return null;

  const canCancelActiveTurn =
    input.member.member_state === 'working' && input.member.role !== 'coordinator' && input.cancelActiveTurn;
  const modelChangedFromBaseline = nextModel !== baseline.model;
  const effortChangedFromBaseline = nextEffort !== baseline.reasoning_effort;
  const promotePendingNow = baseline.hasPending && canCancelActiveTurn;

  if (!modelChangedFromBaseline && !effortChangedFromBaseline && !promotePendingNow) {
    return null;
  }

  const includeModel =
    nextModel.length > 0 && (modelChangedFromBaseline || nextModel !== currentModel || promotePendingNow);
  const includeEffort =
    effortChangedFromBaseline || nextEffort !== currentEffort || (promotePendingNow && !includeModel);

  if (!includeModel && !includeEffort) return null;

  return {
    swarm_id: input.swarmId,
    target_name: input.member.name,
    ...(includeModel ? { model: nextModel } : {}),
    ...(includeEffort ? { reasoning_effort: nextEffort } : {}),
    ...(canCancelActiveTurn ? { cancel_active_turn: true } : {}),
    reason: input.reason ?? 'Switched from Swarm panel.',
    idempotency_key: input.idempotencyKey,
  };
}
// --- swarm-model-switch-helpers:end ---

/** A member's latest words, without the marker agents may put in front of them. */
function memberBrief(excerptText: string | null | undefined): string {
  return excerptText ? parseSwarmBoardBodyPrefix(excerptText).body.trim() : '';
}

/** Who a member is, and its model beneath. Same in every tab. */
function MemberIdentity({ member, calmStandby, past = false, state }: {
  member: SwarmMember;
  calmStandby?: boolean;
  past?: boolean;
  state?: ReactNode;
}) {
  const modelEffort = formatMemberModelEffort(member.model, member.reasoning_effort);
  // `state` marks a member that is gone: it has no next turn to switch for.
  const pendingLabel = state ? null : formatPendingSwitchLabel(member.pending_model_switch, member.model);
  return (
    <>
      <MemberName
        member={member}
        calmStandby={calmStandby}
        tag={past ? <span className="overview-inline-tag">{tr('往期', 'Standby')}</span> : null}
        state={state}
      />
      {modelEffort || pendingLabel ? (
        <span className="swarm-member-model">
          {modelEffort ? <span title={modelEffort}>{modelEffort}</span> : null}
          {pendingLabel ? (
            <span
              className="swarm-pending-model-pill"
              title={member.pending_model_switch?.reason || pendingLabel}
            >
              {tr('下轮 → ', 'Next → ')}
              {pendingLabel}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

export function SwarmPane({ host, active = true }: { host: SwarmHostConfig; active?: boolean }) {
  useLocale();
  const snapshot = useSwarmSnapshot(host.projectId, host.swarmId);
  const [tab, setTab] = useState<Tab>('overview');
  const [boardMemberFilter, setBoardMemberFilter] = useState<string | null>(null);
  const action = useAction();
  const [shutdownOpen, setShutdownOpen] = useState(false);
  const [switchingMemberName, setSwitchingMemberName] = useState<string | null>(null);
  const [chatMemberName, setChatMemberName] = useState<string | null>(null);
  const [chatSubagentId, setChatSubagentId] = useState<string | null>(null);
  // Counts requests, so asking again returns to the running ones after another filter was picked.
  const [chatShowRunning, setChatShowRunning] = useState(0);
  const subagents = useSwarmSubagents(host.projectId, host.swarmId);
  const [telemetryTarget, setTelemetryTarget] = useState<{ memberName: string; anchorEl: HTMLElement } | null>(null);
  const pendingHistoryJump = useStore(historyJumpStore);
  const pendingDockOpen = useStore(dockToolOpenStore);
  const data = snapshot.data;
  const memberTiers = useMemo(
    () => (data ? partitionSwarmMembers(data.members, data.swarm.overview.workstreams) : null),
    [data],
  );

  const openMemberChat = useEventCallback((memberName: string, subagentId: string | null = null, showRunning = false) => {
    setTelemetryTarget(null);
    setChatSubagentId(subagentId);
    setChatShowRunning(previous => showRunning ? previous + 1 : 0);
    setChatMemberName(memberName);
  });

  useEffect(() => {
    setChatMemberName(null);
    setTelemetryTarget(null);
  }, [host.swarmId]);

  useEffect(() => {
    if (!active) setTelemetryTarget(null);
  }, [active]);

  useEffect(() => {
    if (!data || !pendingHistoryJump) return;
    if (pendingHistoryJump.swarmId !== data.swarm.id || pendingHistoryJump.boardSeq == null) return;
    setChatMemberName(null);
    setTelemetryTarget(null);
    setBoardMemberFilter(null);
    setTab('board');
  }, [data, pendingHistoryJump]);

  useEffect(() => {
    if (
      !pendingDockOpen ||
      pendingDockOpen.tool !== 'swarm' ||
      !pendingDockOpen.memberName ||
      (pendingDockOpen.swarmId && pendingDockOpen.swarmId !== host.swarmId)
    ) {
      return;
    }
    openMemberChat(pendingDockOpen.memberName, pendingDockOpen.subagentId ?? null, pendingDockOpen.runningSubagents ?? false);
    consumeDockToolOpen(pendingDockOpen.nonce);
  }, [pendingDockOpen, host.swarmId, openMemberChat]);

  if (!data || !memberTiers) {
    return (
      <div className="swarm-pane">
        {snapshot.error ? <ErrorNote error={snapshot.error} onRetry={snapshot.reload} /> : <Loading label={tr('读取协作编队', 'Loading swarm')} />}
      </div>
    );
  }

  const swarm = data.swarm;
  const open = isSwarmOpen(swarm);
  const scope = { project_id: host.projectId };
  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    const result = await action.run(key, work, done);
    snapshot.reload();
    return result;
  };
  const pause = () => run('pause', () => mutate('swarm.pause', { swarm_id: swarm.id }, tr('暂停协作编队', 'Pause swarm'), scope), tr('已暂停', 'Paused'));
  const resume = () => run('resume', () => mutate('swarm.resume', { swarm_id: swarm.id }, tr('继续协作编队', 'Resume swarm'), scope), tr('已继续', 'Resumed'));
  const openBoard = (memberName: string | null = null) => {
    setChatMemberName(null);
    setTelemetryTarget(null);
    setBoardMemberFilter(memberName);
    setTab('board');
  };
  const openMemberTelemetry = (memberName: string, anchorEl: HTMLElement) => {
    setTelemetryTarget((prev) =>
      prev && prev.memberName === memberName && prev.anchorEl === anchorEl
        ? null
        : { memberName, anchorEl },
    );
  };

  const title = swarm.title || excerpt(swarm.overview.goal || swarm.goal, 60) || 'Swarm';
  const budget = data.budget;
  const live = memberTiers.current.filter((m) => memberTone(m) === 'live').length;
  const attentionCount = countSwarmAttentionItems(data);
  const wsSummary = summarizeSwarmWorkstreams(swarm.overview.workstreams, data.members);
  const standby = isSwarmRoundStandby(data);
  const idleUnfinished = deriveSwarmIdleUnfinished(data, wsSummary);
  const visibleBoardCount = data.recent_messages.filter((m) => !(m.sender_name === null && m.kind === 'directive')).length;

  const budgetTooltip = tr(
    `第 ${budget.epoch} 轮 · 唤醒 ${budget.wake_count}/${budget.wake_limit} · 剩余 ${budget.remaining} 次`,
    `Epoch ${budget.epoch} · Wakes ${budget.wake_count}/${budget.wake_limit} · ${budget.remaining} left`,
  );
  const showBudgetWarn = open && (budget.exhausted || budget.utilization_ratio >= 0.7);

  let headerStatusTone: 'needs_attention' | 'standby' | 'active' | 'paused' | 'completed' | 'ended';
  let headerStatusText: string;
  if (swarm.status === 'needs_attention' || (open && attentionCount > 0)) {
    headerStatusTone = 'needs_attention';
    headerStatusText = attentionCount > 0 ? tr(`需处理 · ${attentionCount}`, `Needs attention · ${attentionCount}`) : tr('需处理', 'Needs attention');
  } else if (standby) {
    headerStatusTone = 'standby';
    headerStatusText =
      wsSummary.total === 0
        ? tr('协作组待命', 'Standby')
        : wsSummary.cancelled > 0
          ? tr('本轮已结束 · 待命', 'Round ended · Standby')
          : tr('本轮已完成 · 待命', 'Done · Standby');
  } else if (idleUnfinished) {
    headerStatusTone = 'paused';
    headerStatusText = tr(
      `当前无人执行 · ${idleUnfinished.count} 项未结`,
      `Idle · ${idleUnfinished.count} unfinished`,
    );
  } else if (swarm.status === 'active') {
    headerStatusTone = 'active';
    headerStatusText = live > 0
      ? tr(`进行中 · ${live} 位工作中`, `Running · ${live} working`)
      : tr('进行中', 'Running');
  } else if (swarm.status === 'paused') {
    headerStatusTone = 'paused';
    headerStatusText = tr('已暂停', 'Paused');
  } else if (swarm.status === 'completed') {
    headerStatusTone = wsSummary.done === wsSummary.total ? 'completed' : 'ended';
    headerStatusText = headerStatusTone === 'completed' ? tr('已完成', 'Completed') : tr('已结束', 'Ended');
  } else {
    headerStatusTone = 'ended';
    headerStatusText = swarmStatusLabel(swarm.status);
  }

  return (
    <div className="swarm-pane" data-status={swarm.status}>
      <header className="swarm-head">
        <div className="swarm-head-main">
          <span className="swarm-head-title" title={swarm.overview.goal || swarm.goal || undefined}>{title}</span>
          <span className="swarm-head-meta">
            <span className="swarm-status" data-status={headerStatusTone} title={budgetTooltip}>
              {headerStatusTone === 'completed' || (standby && wsSummary.total > 0 && !wsSummary.cancelled) ? (
                <Icon name="check" size={12} />
              ) : (
                <i aria-hidden="true" />
              )}
              {headerStatusText}
            </span>
            {showBudgetWarn ? (
              <span className="overview-inline-tag" data-tone={budget.exhausted ? 'bad' : 'warn'} title={budgetTooltip}>
                {budget.exhausted
                  ? tr('唤醒额度已满', 'Budget full')
                  : tr(`唤醒 ${budget.wake_count}/${budget.wake_limit}`, `Wakes ${budget.wake_count}/${budget.wake_limit}`)}
              </span>
            ) : null}
          </span>
        </div>
        <div className="swarm-head-actions">
          {swarm.status === 'active' ? (
            <Button small variant="quiet" icon="pause" busy={action.busy === 'pause'} disabled={!!action.busy} onClick={() => void pause()}>{tr('暂停', 'Pause')}</Button>
          ) : null}
          {swarm.status === 'paused' ? (
            <Button small variant="quiet" icon="play" busy={action.busy === 'resume'} disabled={!!action.busy} onClick={() => void resume()}>{tr('继续', 'Resume')}</Button>
          ) : null}
          {open ? (
            <Button small variant="quiet" icon="stop" disabled={!!action.busy} onClick={() => setShutdownOpen(true)}>{tr('结束', 'End')}</Button>
          ) : null}
        </div>
      </header>
      <div className="swarm-tabs">
        <Tabs
          label={tr('协作编队', 'Swarm')}
          value={tab}
          onChange={(next) => { setTelemetryTarget(null); setTab(next as Tab); }}
          items={[
            { id: 'overview', label: tr('概览', 'Overview') },
            { id: 'board', label: tr('看板', 'Board'), count: visibleBoardCount || undefined },
            { id: 'members', label: tr('成员', 'Members'), count: memberTiers.current.length },
            { id: 'graph', label: tr('协作图', 'Graph') },
          ]}
        />
      </div>
      <ErrorNote error={action.error} onRetry={snapshot.reload} />
      <div className="swarm-body overview-pane-body">
        {tab === 'overview' ? (
          <OverviewTab
            data={data}
            wsSummary={wsSummary}
            idle={idleUnfinished}
            tiers={memberTiers}
            host={host}
            onChanged={snapshot.reload}
            onOpenBoard={openBoard}
            onOpenChat={openMemberChat}
            subagents={subagents}
            onOpenTelemetry={openMemberTelemetry}
            onSwitchModel={(member) => setSwitchingMemberName(member.name)}
          />
        ) : null}
        {tab === 'board' ? (
          <BoardTab
            data={data}
            memberFilter={boardMemberFilter}
            onChangeMemberFilter={setBoardMemberFilter}
          />
        ) : null}
        {tab === 'members' ? (
          <MembersTab
            data={data}
            tiers={memberTiers}
            host={host}
            onChanged={snapshot.reload}
            onOpenBoard={openBoard}
            onOpenChat={openMemberChat}
            onOpenTelemetry={openMemberTelemetry}
            onSwitchModel={(member) => setSwitchingMemberName(member.name)}
          />
        ) : null}
        {tab === 'graph' ? (
          <GraphTab
            data={data}
            tiers={memberTiers}
            onOpenBoard={openBoard}
            onOpenChat={openMemberChat}
            onOpenTelemetry={openMemberTelemetry}
            onSwitchModel={(member) => setSwitchingMemberName(member.name)}
          />
        ) : null}
      </div>
      {shutdownOpen ? (
        <ShutdownDialog data={data} host={host} onClose={() => setShutdownOpen(false)} onDone={() => { setShutdownOpen(false); snapshot.reload(); }} />
      ) : null}
      {switchingMemberName ? (() => {
        const switchingMember = data.members.find((m) => m.name === switchingMemberName) ?? null;
        return switchingMember ? (
          <SwitchMemberModelDialog
            key={`switch-model:${switchingMember.name}`}
            member={switchingMember}
            swarmId={data.swarm.id}
            scope={scope}
            onClose={() => setSwitchingMemberName(null)}
            onDone={() => {
              setSwitchingMemberName(null);
              snapshot.reload();
            }}
          />
        ) : null;
      })() : null}
      {/* Namespace sibling overlay keys so opening telemetry/dialog for the same member never collides with the chat drawer. */}
      {chatMemberName ? (() => {
        const chatMember = data.members.find((m) => m.name === chatMemberName) ?? null;
        return chatMember ? (
          <SwarmMemberChatDrawer
            key={`chat:${chatMember.name}`}
            active={active}
            projectId={host.projectId}
            conversationId={host.conversationId}
            swarm={data}
            member={chatMember}
            subagents={subagents}
            subagentId={chatSubagentId}
            showRunningSubagents={chatShowRunning}
            onOpenSubagent={setChatSubagentId}
            onClose={() => { setTelemetryTarget(null); setChatMemberName(null); }}
            onChanged={snapshot.reload}
            onOpenTelemetry={(anchorEl) => openMemberTelemetry(chatMember.name, anchorEl)}
            onFilterBoard={(memberName) => openBoard(memberName)}
          />
        ) : null;
      })() : null}
      {telemetryTarget ? (() => {
        const telemetryMember = data.members.find((m) => m.name === telemetryTarget.memberName) ?? null;
        return telemetryMember ? (
          <SwarmMemberTelemetryPopover
            key={`telemetry:${telemetryMember.name}`}
            projectId={host.projectId}
            conversationId={host.conversationId}
            swarmId={data.swarm.id}
            member={telemetryMember}
            calmStandby={isCoordinatorCalmStandby(telemetryMember, data)}
            accessScope={data.member_summaries[telemetryMember.name]?.access_scope}
            anchorEl={telemetryTarget.anchorEl}
            onClose={() => setTelemetryTarget(null)}
            onOpenChat={(memberName) => openMemberChat(memberName)}
            onFilterBoard={(memberName) => openBoard(memberName)}
          />
        ) : null;
      })() : null}
    </div>
  );
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/* The goal always leads the overview. The pane's header already carries the short title, so this is
   the goal itself; anything past three lines folds behind a quiet link. */
function GoalSection({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => setExpanded(false), [text]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <section className="overview-section" aria-label={tr('目标', 'Goal')}>
      <SectionHead title={tr('目标', 'Goal')} />
      <div
        ref={ref}
        className="swarm-goal swarm-md-compact"
        data-clamped={expanded ? undefined : 'true'}
        data-overflowing={overflowing && !expanded ? 'true' : undefined}
      >
        <Markdown text={text} />
      </div>
      {overflowing || expanded ? (
        <button type="button" className="overview-quiet-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? tr('收起', 'Show less') : tr('展开', 'Show more')}
        </button>
      ) : null}
    </section>
  );
}

/** A Swarm task wears the marks of the task checklist (ui-plan.tsx). */
const WORKSTREAM_MARK: Record<EffectiveWorkstreamStatus, string> = {
  pending: 'pending',
  in_progress: 'in_progress',
  review: 'review',
  verified: 'completed',
  completed: 'completed',
  landed: 'completed',
  blocked: 'interrupted',
  failed: 'failed',
  stopped: 'skipped',
  cancelled: 'skipped',
};

/** The shared status dot (styles-overview.css) of a landing; the ones still moving stay grey. */
const LANDING_DOT: Record<string, string> = { landed: 'open', held_for_user: 'warn', conflict: 'bad', failed: 'bad' };

/**
 * The one menu of a Swarm member, for a right-click anywhere on its card or tile (portrait
 * included). It acts on that member without selecting it: the spotlight and board stay as they are.
 */
function useMemberMenu({ canSwitchModel, busy = false, onOpenChat, onOpenTelemetry, onSwitchModel, onOpenBoard }: {
  canSwitchModel: boolean;
  busy?: boolean;
  onOpenChat: (memberName: string) => void;
  onOpenTelemetry: (memberName: string, anchorEl: HTMLElement) => void;
  onSwitchModel: (member: SwarmMember) => void;
  onOpenBoard: (memberName: string) => void;
}) {
  const menu = useContextMenuState();
  const open = (event: MouseEvent<HTMLElement>, member: SwarmMember, retired = false) => {
    const card = event.currentTarget;
    // The status popover points at the portrait; a roster tile is its own anchor.
    const anchor = card.querySelector<HTMLElement>('.swarm-figure') ?? card;
    menu.show(event, {
      label: tr('成员', 'Member'),
      header: { title: tr('成员', 'Member'), meta: memberRoleLabel(member), preview: '@' + member.name },
      groups: [[
        { id: 'chat', label: tr('对话', 'Chat'), icon: menuIcon('sideQuestion'), onSelect: () => onOpenChat(member.name) },
        ...(retired ? [] : [{ id: 'status', label: tr('状态', 'Status'), icon: menuIcon('usage'), onSelect: () => onOpenTelemetry(member.name, anchor) }]),
        ...(canSwitchModel && !retired ? [{ id: 'model', label: tr('切换模型', 'Switch model'), icon: menuIcon('manage'), disabled: busy, onSelect: () => onSwitchModel(member) }] : []),
        { id: 'messages', label: tr('查看消息', 'View messages'), icon: menuIcon('records'), onSelect: () => onOpenBoard(member.name) },
      ]],
    }, { highlight: card });
  };
  return { open, element: menu.element };
}

function OverviewTab({
  data,
  wsSummary,
  idle,
  tiers,
  host,
  onChanged,
  onOpenBoard,
  onOpenChat,
  subagents,
  onOpenTelemetry,
  onSwitchModel,
}: {
  data: SwarmSnapshot;
  wsSummary: SwarmWorkstreamSummary<SwarmSnapshot['swarm']['overview']['workstreams'][number], SwarmMember>;
  idle: SwarmIdleUnfinishedSummary | null;
  tiers: PartitionedSwarmMembers<SwarmMember>;
  host: SwarmHostConfig;
  onChanged: () => void;
  onOpenBoard: (memberName?: string | null) => void;
  onOpenChat: (memberName: string, subagentId?: string | null, showRunning?: boolean) => void;
  subagents: SwarmSubagents;
  onOpenTelemetry: (memberName: string, anchorEl: HTMLElement) => void;
  onSwitchModel: (member: SwarmMember) => void;
}) {
  const swarm = data.swarm;
  const action = useAction();
  // null = follow progress (open while work is in flight, collapsed once every task is done).
  const [workstreamsOpenOverride, setWorkstreamsOpenOverride] = useState<boolean | null>(null);
  const [selectedMemberName, setSelectedMemberName] = useState<string | null>(null);
  const [standbyOpen, setStandbyOpen] = useState(false);
  const memberMenu = useMemberMenu({ canSwitchModel: isSwarmOpen(swarm), onOpenChat, onOpenTelemetry, onSwitchModel, onOpenBoard });

  useEffect(() => {
    setStandbyOpen(false);
    setSelectedMemberName(null);
  }, [swarm.id]);

  const scope = { project_id: host.projectId };
  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    await action.run(key, work, done);
    onChanged();
  };

  const configReload = useMemberConfigReload(data.members, (name) => retryMemberAction(action, swarm.id, name, scope, onChanged));

  const currentTeam = tiers.current;
  const standbyTeam = tiers.standby;
  const failed = data.members.filter((m) => m.member_state === 'failed');
  const unknown = data.members.filter((m) => m.member_state === 'unknown');
  const held = data.landings.filter((l) => l.status === 'held_for_user');
  const conflicts = data.landings.filter((l) => l.status === 'conflict');
  const pausedEdges = data.active_loop_edges.filter((e) => e.paused);
  const workstreams = swarm.overview.workstreams;
  const budgetOut = data.budget.exhausted || swarm.attention_reason === 'EPOCH_WAKE_BUDGET_EXHAUSTED';
  const attentionCount = failed.length + unknown.length + held.length + conflicts.length + pausedEdges.length + (budgetOut ? 1 : 0);

  const goalTitle = (swarm.title ?? '').trim();
  const goalText = (swarm.overview.goal || swarm.goal || '').trim();
  const echoesGoal = (s: string | null | undefined) =>
    !!s && ((!!goalText && sameText(s, goalText)) || (!!goalTitle && sameText(s, goalTitle)));

  const defaultSpotlight =
    currentTeam.find((m) => memberTone(m) === 'live' || m.runtime_state === 'reconnecting') ??
    currentTeam.find((m) => m.role === 'coordinator') ??
    currentTeam[0] ??
    null;
  const selectableTeam = standbyOpen ? [...currentTeam, ...standbyTeam] : currentTeam;
  const focusedMember =
    (selectedMemberName ? selectableTeam.find((m) => m.name === selectedMemberName) : undefined) ??
    defaultSpotlight;
  const isFocusedStandby = Boolean(
    focusedMember && standbyTeam.some((m) => m.name === focusedMember.name),
  );
  const focusedCalmStandby = focusedMember ? isCoordinatorCalmStandby(focusedMember, data) : false;
  const focusedSummary = focusedMember ? data.member_summaries[focusedMember.name] : undefined;
  const focusedError = focusedMember && (focusedMember.member_state === 'failed' || focusedMember.member_state === 'unknown')
    ? memberErrorText(focusedMember)
    : null;
  const focusedTask = focusedSummary?.active_workstream_title;
  const focusedBrief = memberBrief(focusedSummary?.brief_excerpt);

  const wsPct = wsSummary.total > 0 ? Math.round((wsSummary.done / wsSummary.total) * 100) : 0;
  const wsAllTerminal = wsSummary.total > 0 && wsSummary.unfinished === 0;
  const wsAllDone = wsAllTerminal && wsSummary.cancelled === 0;
  const wsRunning = swarm.status === 'active' && !idle;
  const wsFailed = wsSummary.items.filter((item) => item.effectiveStatus === 'failed').length;
  const wsBlocked = wsSummary.attention - wsFailed;

  // What the folded list still has to say, most pressing first. Unfolded, every row says it itself.
  const wsNotes: Array<{ text: string; tone?: 'bad' | 'warn' }> = [];
  if (wsFailed) wsNotes.push({ tone: 'bad', text: tr(`${wsFailed} 项失败`, `${wsFailed} failed`) });
  if (wsBlocked) wsNotes.push({ tone: 'warn', text: tr(`${wsBlocked} 项受阻`, `${wsBlocked} blocked`) });
  if (wsRunning && wsSummary.active) wsNotes.push({ text: tr(`${wsSummary.active} 项进行中`, `${wsSummary.active} in progress`) });
  if (idle?.review) wsNotes.push({ text: tr(`${idle.review} 项待验收`, `${idle.review} awaiting review`) });
  if (wsSummary.stopped) wsNotes.push({ text: tr(`${wsSummary.stopped} 项已停下`, `${wsSummary.stopped} stopped`) });
  if (wsSummary.cancelled) wsNotes.push({ text: tr(`${wsSummary.cancelled} 项已取消`, `${wsSummary.cancelled} cancelled`) });

  // A cancelled task closes the round too, but never earns a completion checkmark.
  const prevTerminalRef = useRef(wsAllTerminal);
  useEffect(() => {
    if (prevTerminalRef.current === wsAllTerminal) return;
    prevTerminalRef.current = wsAllTerminal;
    setWorkstreamsOpenOverride(null);
  }, [wsAllTerminal]);
  const workstreamsOpen = workstreamsOpenOverride ?? !wsAllTerminal;

  const renderRosterTile = (member: SwarmMember, tier?: 'standby') => {
    const calmStandby = isCoordinatorCalmStandby(member, data);
    return (
      <button
        key={member.name}
        type="button"
        className="swarm-roster-tile"
        data-tier={tier}
        aria-pressed={focusedMember?.name === member.name}
        title={memberErrorText(member) ?? data.member_summaries[member.name]?.brief_excerpt ?? `@${member.name}`}
        onClick={() => setSelectedMemberName(member.name)}
        onContextMenu={(e) => memberMenu.open(e, member)}
      >
        <span className="swarm-roster-avatar">
          <Avatar
            seedId={member.agent_profile_id}
            provider={member.provider}
            size={48}
            framing="portrait"
            surface="board"
            animated
            label={member.name}
            state={presenceOf(member, swarm.status, calmStandby)}
            waitingForUser={member.member_state === 'waiting_for_user' && !calmStandby}
          />
          <i className="swarm-roster-dot" data-tone={memberTone(member, { calmStandby })} aria-hidden="true" />
          <RosterSubagentBadge subagents={subagents} memberName={member.name} />
        </span>
        <span className="swarm-roster-name">{member.name}</span>
      </button>
    );
  };

  return (
    <div className="swarm-overview">
      {memberMenu.element}
      {configReload.editor}
      <ErrorNote error={action.error} onRetry={onChanged} />

      {/* 1. Needs you — only rendered when owner action is required */}
      {attentionCount ? (
        <section className="overview-section">
          <SectionHead title={tr('需要你处理', 'Needs you')} count={attentionCount} />
          <div className="swarm-cards">
            {budgetOut && isSwarmOpen(swarm) ? (
              <div className="swarm-card" data-tone="attention">
                <div><b>{tr('本轮唤醒额度已用完', 'Wake budget used up')}</b><p>{tr('成员之间的自动唤醒已暂停，补充额度后继续。', 'Automatic wakes are paused until you add more.')}</p></div>
                <div className="swarm-card-actions">
                  <Button small busy={action.busy === 'refill'} disabled={!!action.busy}
                    onClick={() => void run('refill', () => mutate('swarm.refill_budget', { swarm_id: swarm.id, extra_wakes: 20, open_new_epoch: false }, tr('补充唤醒额度', 'Add wake budget'), scope), tr('已补充 20 次', 'Added 20 wakes'))}>
                    {tr('补充 20 次', 'Add 20')}
                  </Button>
                </div>
              </div>
            ) : null}
            {failed.map((member) => {
              const errText = memberErrorText(member);
              const hint = isSwarmOpen(swarm) ? memberFailureHint(member) : null;
              return (
                <div key={member.name} className="swarm-card" data-tone="bad">
                  <div>
                    <b>@{member.name} {tr('执行失败', 'failed')}</b>
                    <p>{errText ?? tr('本轮运行异常中止，请查看成员详情或重试。', 'This turn ended with an error. Inspect details or retry.')}</p>
                    {hint ? <p>{hint}</p> : null}
                  </div>
                  {isSwarmOpen(swarm) ? (
                    <div className="swarm-card-actions">
                      {configReload.button(member, !!action.busy)}
                      <Button small busy={action.busy === 'retry:' + member.name} disabled={!!action.busy}
                        onClick={() => void retryMemberAction(action, swarm.id, member.name, scope, onChanged)}>
                        {tr('重试', 'Retry')}
                      </Button>
                      <Button small variant="quiet" busy={action.busy === 'dismiss:' + member.name} disabled={!!action.busy}
                        onClick={() => void run('dismiss:' + member.name, () => mutate('swarm.member_cancel', { swarm_id: swarm.id, target_name: member.name, reason: 'Dismissed failed member by owner.', idempotency_key: newId('swcan') }, tr('跳过失败成员', 'Dismiss failed member'), scope), tr('已跳过', 'Dismissed'))}>
                        {tr('跳过', 'Dismiss')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {unknown.map((member) => (
              <div key={member.name} className="swarm-card" data-tone="attention">
                <div>
                  <b>@{member.name} {tr('状态未知，已单独隔离', 'state unknown, isolated')}</b>
                  <p>{tr('它的工作区暂时只读，其他成员不受影响。确认它已经停下后再恢复。', 'Its workspace is held; other members keep going. Confirm it has stopped to release it.')}</p>
                </div>
                <div className="swarm-card-actions">
                  <Button small busy={action.busy === 'stop:' + member.name} disabled={!!action.busy}
                    onClick={() => void run('stop:' + member.name, () => mutate('swarm.reconcile_unknown', { swarm_id: swarm.id, member_name: member.name, resolution: 'stopped', idempotency_key: newId('swrec') }, tr('确认成员已停下', 'Confirm member stopped'), scope))}>
                    {tr('确认已停下', 'It stopped')}
                  </Button>
                  <Button small variant="quiet" busy={action.busy === 'kill:' + member.name} disabled={!!action.busy}
                    onClick={() => void run('kill:' + member.name, () => mutate('swarm.reconcile_unknown', { swarm_id: swarm.id, member_name: member.name, resolution: 'kill', worktree_action: 'keep_branch', idempotency_key: newId('swrec') }, tr('移除未知成员', 'Remove unknown member'), scope))}>
                    {tr('移除并保留分支', 'Remove, keep branch')}
                  </Button>
                </div>
              </div>
            ))}
            {held.map((landing) => (
              <div key={landing.id} className="swarm-card" data-tone="attention">
                <div>
                  <b>{tr('落地等你确认', 'Landing awaits you')}</b>
                  <p>{landing.member_names.map((n) => '@' + n).join(' ')} · {tr('主工作区里这些文件有还没合并的新改动，暂未写入，以免盖掉它们。', 'These files have newer changes in the primary workspace, so nothing was written over them.')}</p>
                  <p className="swarm-mono">{(landing.conflict_files ?? []).join('、') || '—'}</p>
                  <p>{tr('要保留新改动：点「放弃」，提交它们，再让主控重新合入；成员的改动仍在各自的工作树里。如果已经撤销新改动，点「确认落地」。', 'To keep the newer changes: choose Abort, commit them, then ask the coordinator to land again; member changes stay in their worktrees. If you have reverted the newer changes, choose Land.')}</p>
                </div>
                <div className="swarm-card-actions">
                  <Button small variant="primary" busy={action.busy === 'land:' + landing.id} disabled={!!action.busy}
                    onClick={() => void run('land:' + landing.id, () => mutate('swarm.landing_confirm', { project_id: host.projectId, swarm_id: swarm.id, landing_id: landing.id, idempotency_key: newId('swland') }, tr('确认落地', 'Confirm landing'), scope), tr('已落地', 'Landed'))}>
                    {tr('确认落地', 'Land')}
                  </Button>
                  <Button small variant="quiet" busy={action.busy === 'abort:' + landing.id} disabled={!!action.busy}
                    onClick={() => void run('abort:' + landing.id, () => mutate('swarm.landing_abort', { project_id: host.projectId, swarm_id: swarm.id, landing_id: landing.id, idempotency_key: newId('swland') }, tr('放弃落地', 'Abort landing'), scope))}>
                    {tr('放弃', 'Abort')}
                  </Button>
                </div>
              </div>
            ))}
            {conflicts.map((landing) => (
              <div key={landing.id} className="swarm-card" data-tone="bad">
                <div>
                  <b>{tr('合并有冲突', 'Merge conflict')} · {landing.member_names.map((n) => '@' + n).join(' ')}</b>
                  <p className="swarm-mono">{(landing.conflict_files ?? []).slice(0, 4).join('、') || '—'}</p>
                </div>
              </div>
            ))}
            {pausedEdges.map((edge) => (
              <button key={edge.pair_key} type="button" className="swarm-card" data-tone="attention" onClick={() => onOpenBoard(null)}>
                <div>
                  <b>{edge.pair_key.split('|').map((n) => '@' + n).join(' ↔ ')} {tr('已暂停互相唤醒', 'stopped waking each other')}</b>
                  <p>{tr('连续没有实质进展的来回对话已被拦下，主控会接手。', 'Back-and-forth without progress was stopped; the coordinator takes over.')}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* 2. Goal */}
      {goalText || goalTitle ? <GoalSection text={goalText || goalTitle} /> : null}

      {/* 3. Tasks, folded to one line once the round is over */}
      {workstreams.length ? (
        <section className="overview-section">
          <button
            type="button"
            className="overview-section-head swarm-tasks-toggle"
            aria-expanded={workstreamsOpen}
            onClick={() => setWorkstreamsOpenOverride(!workstreamsOpen)}
          >
            <span className="overview-section-title">{tr('任务', 'Tasks')}</span>
            <Icon name="chev" size={12} className="overview-chev" data-open={workstreamsOpen ? 'true' : undefined} />
            <span className="swarm-tasks-summary">
              {workstreamsOpen ? null : wsNotes.slice(0, 2).map((note) => (
                <span key={note.text} className="swarm-tasks-note" data-tone={note.tone}>{note.text}</span>
              ))}
              <span className="swarm-tasks-count">{wsSummary.done}/{wsSummary.total}</span>
              <span className="swarm-mini" data-tone={wsAllDone ? 'done' : undefined} aria-hidden="true"><i style={{ width: `${wsPct}%` }} /></span>
            </span>
          </button>

          <SmoothHeight>
            {workstreamsOpen ? (
              <div className="swarm-ws" role="list" aria-label={tr('任务', 'Tasks')}>
                {wsSummary.items.map(({ workstream: ws, owner, effectiveStatus, finished }) => {
                  const summary = plainSummary(ws.summary);
                  const working = effectiveStatus === 'in_progress';
                  return (
                    <div key={ws.id} className="swarm-ws-row" data-finished={finished ? 'true' : undefined} role="listitem">
                      <span
                        className="turn-plan-head-mark swarm-ws-mark"
                        data-status={WORKSTREAM_MARK[effectiveStatus]}
                        data-provider={working ? owner?.provider : undefined}
                        data-live={working && wsRunning && owner && memberTone(owner) === 'live' ? 'true' : undefined}
                      >
                        <PlanMark provider={working ? owner?.provider : undefined} />
                      </span>
                      <span className="swarm-ws-text">
                        <span className="swarm-ws-title" title={ws.title}>{ws.title}</span>
                        {summary || !finished ? (
                          <span className="swarm-ws-note" title={summary || undefined}>
                            {finished ? null : <span className="swarm-ws-status" data-status={effectiveStatus}>{workstreamStatusLabel(effectiveStatus)}</span>}
                            {summary && !finished ? ' · ' : null}
                            {summary}
                          </span>
                        ) : null}
                      </span>
                      {ws.owner ? (
                        <button
                          type="button"
                          className="swarm-owner"
                          title={tr(`查看 @${ws.owner} 的看板消息`, `View @${ws.owner}'s board messages`)}
                          onClick={() => onOpenBoard(ws.owner ?? null)}
                        >
                          {owner ? (
                            <span className="swarm-owner-avatar" aria-hidden="true">
                              <Avatar
                                seedId={owner.agent_profile_id}
                                provider={owner.provider}
                                state="standby"
                                size={18}
                                framing="portrait"
                                label={owner.name}
                              />
                            </span>
                          ) : null}
                          <span className="swarm-owner-name">{ws.owner}</span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </SmoothHeight>
        </section>
      ) : null}

      {/* 4. The team: one member up close, the others in a strip to switch between */}
      {currentTeam.length || standbyTeam.length ? (
        <section className="overview-section">
          <SectionHead title={tr('团队', 'The team')} count={currentTeam.length}>
            <span className="swarm-head-links">
              {standbyTeam.length > 0 ? (
                <button
                  type="button"
                  className="overview-quiet-link"
                  aria-expanded={standbyOpen}
                  onClick={() => {
                    const next = !standbyOpen;
                    setStandbyOpen(next);
                    if (!next && selectedMemberName && !currentTeam.some((m) => m.name === selectedMemberName)) {
                      setSelectedMemberName(null);
                    }
                  }}
                >
                  {tr(`往期 ${standbyTeam.length}`, `Standby ${standbyTeam.length}`)}
                  <Icon name="chev" size={12} className="overview-chev" data-open={standbyOpen ? 'true' : undefined} />
                </button>
              ) : null}
              <button
                type="button"
                className="overview-quiet-link"
                title={tr('查看全部团队看板消息', 'View all team board messages')}
                onClick={() => onOpenBoard(null)}
              >
                {tr('全部消息', 'All messages')}
              </button>
            </span>
          </SectionHead>

          {focusedMember ? (
            <div
              className="swarm-spotlight"
              onContextMenu={(e) => memberMenu.open(e, focusedMember)}
            >
              <MemberFigure member={focusedMember} swarmStatus={swarm.status} size={64} calmStandby={focusedCalmStandby} />
              <div className="swarm-spotlight-copy">
                <MemberIdentity member={focusedMember} calmStandby={focusedCalmStandby} past={isFocusedStandby} />
                {focusedError ? <p className="swarm-member-error">{focusedError}</p> : null}
                {/* What only restates the goal says nothing the section above doesn't. */}
                {focusedTask && !echoesGoal(focusedTask) ? <p className="swarm-member-task">{focusedTask}</p> : null}
                {focusedBrief && !echoesGoal(focusedBrief) ? <p className="swarm-member-brief" data-lines="3">{focusedBrief}</p> : null}
                <SpotlightSubagents
                  key={focusedMember.name}
                  subagents={subagents}
                  memberName={focusedMember.name}
                  onOpen={(id) => onOpenChat(focusedMember.name, id, id === null)}
                />
                <div className="swarm-spotlight-foot">
                  <button
                    type="button"
                    className="swarm-spotlight-action"
                    onClick={() => onOpenChat(focusedMember.name)}
                  >
                    {tr('对话', 'Chat')}
                  </button>
                  <button
                    type="button"
                    className="swarm-spotlight-action"
                    onClick={(e) => onOpenTelemetry(focusedMember.name, e.currentTarget)}
                  >
                    {tr('状态', 'Status')}
                  </button>
                  {isSwarmOpen(swarm) ? (
                    <button
                      type="button"
                      className="swarm-spotlight-action"
                      onClick={() => onSwitchModel(focusedMember)}
                    >
                      {tr('切换模型', 'Model')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="swarm-spotlight-action"
                    onClick={() => onOpenBoard(focusedMember.name)}
                  >
                    {tr('查看消息', 'View messages')}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {currentTeam.length > 1 || (standbyOpen && currentTeam.length) ? (
            <div className="swarm-roster-strip" role="group" aria-label={tr('切换成员', 'Switch member')}>
              {currentTeam.map((member) => renderRosterTile(member))}
            </div>
          ) : null}
          <SmoothHeight>
            {standbyOpen && standbyTeam.length > 0 ? (
              <>
                <p className="swarm-roster-label">{tr('往期可复用', 'Standby')}</p>
                <div className="swarm-roster-strip" role="group" aria-label={tr('往期成员', 'Standby members')}>
                  {standbyTeam.map((member) => renderRosterTile(member, 'standby'))}
                </div>
              </>
            ) : null}
          </SmoothHeight>
        </section>
      ) : null}

      {/* 5. Decisions & landings */}
      {swarm.overview.decisions.length ? (
        <section className="overview-section">
          <SectionHead title={tr('关键决定', 'Decisions')} count={swarm.overview.decisions.length}>
            <Button
              small
              variant="quiet"
              icon="memory"
              className="swarm-head-btn"
              busy={action.busy === 'promote-memory'}
              disabled={!!action.busy}
              onClick={() =>
                void run(
                  'promote-memory',
                  async () => {
                    const promoted = await mutate(
                      'memory.promote_swarm_decisions',
                      {
                        project_id: host.projectId,
                        swarm_id: swarm.id,
                        ...(swarm.title ? { swarm_title: swarm.title } : {}),
                        decisions: swarm.overview.decisions,
                        idempotency_key: newId('memdec'),
                      },
                      tr('沉淀关键决定到项目记忆', 'Save decisions to project memory'),
                      scope,
                    );
                    bumpMemorySignal();
                    return promoted;
                  },
                  tr('已沉淀到项目长期记忆', 'Saved to project memory'),
                )
              }
            >
              {tr('沉淀到项目记忆', 'Save to memory')}
            </Button>
          </SectionHead>
          <ul className="swarm-decisions">
            {swarm.overview.decisions.map((decision, i) => (
              <li key={i} className="swarm-md-compact">
                <Markdown text={decision} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.landings.length ? (
        <section className="overview-section">
          <SectionHead title={tr('落地记录', 'Landings')} count={data.landings.length} />
          {data.landings.map((l) => (
            <div key={l.id} className="swarm-landing-row">
              <i className="overview-status-dot" data-status={LANDING_DOT[l.status]} aria-hidden="true" />
              <span className="swarm-landing-status">{landingStatusLabel(l.status)}</span>
              <span className="swarm-landing-members">
                {l.member_names.map((name) => (
                  <button key={name} type="button" className="swarm-owner" onClick={() => onOpenBoard(name)}>@{name}</button>
                ))}
              </span>
              {l.landed_commit_oid ? <span className="swarm-mono">{l.landed_commit_oid.slice(0, 8)}</span> : null}
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

const COLLAPSE_MAX_HEIGHT = 132;
const COLLAPSE_THRESHOLD = 158;
const INTERACTIVE_POST_SELECTOR = 'a, button, input, label, summary, select, textarea, [role="button"], [role="link"]';
/** Gap kept above a post when collapsing it scrolls its header back into view. */
const POST_COLLAPSE_SCROLL_GAP = 8;

/**
 * True when the click landed on something with its own behaviour (links, filter chips,
 * copy buttons…). The post body itself carries `data-post-toggle` and does not count.
 */
function isInteractivePostTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  while (node && node !== boundary) {
    if (!node.hasAttribute('data-post-toggle') && node.matches(INTERACTIVE_POST_SELECTOR)) return true;
    node = node.parentElement;
  }
  return false;
}

interface SwarmBoardPostProps {
  message: SwarmBoardMessage;
  sender: SwarmMember | undefined;
  senderPresence: PresenceState;
  senderWaitingForUser: boolean;
  memberFilter: string | null;
  onToggleMemberFilter: (name: string) => void;
}

/**
 * One board post. Each post owns its collapse state and is memoized, so expanding or
 * collapsing a long post re-renders only that post — never the rest of the timeline.
 */
const SwarmBoardPost = memo(function SwarmBoardPost({
  message,
  sender,
  senderPresence,
  senderWaitingForUser,
  memberFilter,
  onToggleMemberFilter,
}: SwarmBoardPostProps) {
  const articleRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const keepHeaderInViewRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  const parsedBody = useMemo(() => parseSwarmBoardBodyPrefix(message.body), [message.body]);
  const body = parsedBody.body;
  // Markdown is the expensive part of a post; keep the same element so toggling skips it.
  const markdown = useMemo(() => (body ? <Markdown text={body} /> : null), [body]);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;

    // scrollHeight reports the full content height whether or not the body is clamped.
    const measure = () => {
      const contentEl = el.firstElementChild as HTMLElement | null;
      const height = Math.max(el.scrollHeight, contentEl ? contentEl.scrollHeight : 0);
      const next = height > COLLAPSE_THRESHOLD;
      setOverflows((prev) => (prev === next ? prev : next));
    };

    measure();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const contentEl = el.firstElementChild;
    if (contentEl) observer.observe(contentEl);
    return () => observer.disconnect();
  }, [body]);

  // After collapsing a post that was read past its header, pull the header back into view
  // before the browser paints, so there is no frame showing the wrong part of the board.
  useLayoutEffect(() => {
    if (expanded || !keepHeaderInViewRef.current) return;
    keepHeaderInViewRef.current = false;
    const article = articleRef.current;
    if (!article) return;
    const scroller = article.closest<HTMLElement>('.swarm-body');
    if (!scroller) {
      article.scrollIntoView({ block: 'nearest' });
      return;
    }
    const offset = article.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (offset < 0) scroller.scrollTop += offset - POST_COLLAPSE_SCROLL_GAP;
  }, [expanded]);

  const collapsible = Boolean(body) && overflows;
  const isCollapsed = collapsible && !expanded;
  const isExpanded = collapsible && expanded;

  const collapse = () => {
    keepHeaderInViewRef.current = true;
    setExpanded(false);
  };

  // Antigravity-style: a click anywhere on a long post that isn't a link/button/text
  // selection toggles it, so an expanded post folds without scrolling to "Show less".
  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if (!collapsible || event.defaultPrevented || event.button !== 0) return;
    // The 2nd/3rd click of a double/triple-click is selecting text, not toggling.
    if (event.detail > 1) return;
    if (isInteractivePostTarget(event.target, event.currentTarget)) return;
    if (window.getSelection?.()?.toString()) return;
    if (expanded) collapse();
    else setExpanded(true);
  };

  const handleCollapsedKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isCollapsed || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setExpanded(true);
    }
  };

  const fullTime = formatFullTime(message.created_at);
  const replaceKindWithDone =
    parsedBody.done &&
    (message.kind === 'status_update' || message.kind === 'result' || message.kind === 'ack');

  return (
    <article
      ref={articleRef}
      data-seq={message.seq}
      className="swarm-post"
      data-kind={message.kind}
      data-done={parsedBody.done ? 'true' : undefined}
      data-urgent={message.priority === 'urgent' ? 'true' : undefined}
      data-collapsible={collapsible ? 'true' : undefined}
      data-expanded={isExpanded ? 'true' : undefined}
      onClick={handleClick}
    >
      {sender && message.sender_name ? (
        <button
          type="button"
          className="swarm-post-avatar"
          data-active={memberFilter === message.sender_name ? 'true' : undefined}
          title={tr(`按 @${message.sender_name} 筛选`, `Filter by @${message.sender_name}`)}
          aria-label={tr(`按 @${message.sender_name} 筛选`, `Filter by @${message.sender_name}`)}
          onClick={() => onToggleMemberFilter(message.sender_name!)}
        >
          <Avatar
            seedId={sender.agent_profile_id}
            provider={sender.provider}
            size={36}
            framing="portrait"
            surface="board"
            animated
            label={sender.name}
            state={senderPresence}
            waitingForUser={senderWaitingForUser}
          />
        </button>
      ) : (
        <span className="swarm-post-avatar" aria-hidden="true">
          <Icon name={message.sender_name ? 'person' : 'system'} size={16} />
        </span>
      )}

      <div className="swarm-post-content">
        <header className="swarm-post-head">
          <div className="swarm-post-head-left">
            {message.sender_name ? (
              <button
                type="button"
                className="swarm-post-sender"
                data-active={memberFilter === message.sender_name ? 'true' : undefined}
                title={tr(`按 @${message.sender_name} 筛选`, `Filter by @${message.sender_name}`)}
                onClick={() => onToggleMemberFilter(message.sender_name!)}
              >
                @{message.sender_name}
              </button>
            ) : (
              <b className="swarm-post-system">{tr('系统', 'System')}</b>
            )}
            {message.mentions.length ? (
              <span className="swarm-post-mentions">
                <span aria-hidden="true">→</span>
                {message.mentions.map((target) => (
                  <button
                    key={target}
                    type="button"
                    className="swarm-post-mention"
                    data-active={memberFilter === target ? 'true' : undefined}
                    title={target === 'all' ? tr('查看全部消息', 'Show all messages') : tr(`按 @${target} 筛选`, `Filter by @${target}`)}
                    onClick={() => onToggleMemberFilter(target)}
                  >
                    @{target}
                  </button>
                ))}
              </span>
            ) : null}
            {!replaceKindWithDone ? (
              <span className="swarm-post-kind" data-kind={message.kind} title={message.kind}>{boardKindLabel(message.kind)}</span>
            ) : null}
            {parsedBody.done ? (
              <span className="swarm-post-kind" data-kind="done" title={tr('已完成并收口', 'Completed')}>
                <Icon name="check" size={12} />
                {tr('已完成', 'Done')}
              </span>
            ) : null}
          </div>
          <div className="swarm-post-head-right">
            {isExpanded ? (
              <button
                type="button"
                className="overview-quiet-link"
                title={tr('收起（也可点击消息任意空白处）', 'Show less (or click anywhere on the message)')}
                onClick={collapse}
              >
                {tr('收起', 'Show less')}
              </button>
            ) : null}
            <span>#{message.seq}</span>
            <time dateTime={message.created_at} title={fullTime}>{ago(message.created_at)}</time>
          </div>
        </header>

        {body ? (
          <div className="swarm-post-body-wrap">
            <div
              ref={bodyRef}
              className={`swarm-post-body${isCollapsed ? ' is-collapsed' : ''}`}
              style={isCollapsed ? ({ '--swarm-post-collapse-max': `${COLLAPSE_MAX_HEIGHT}px` } as CSSProperties) : undefined}
              data-post-toggle="true"
              role={isCollapsed ? 'button' : undefined}
              tabIndex={isCollapsed ? 0 : undefined}
              aria-expanded={isCollapsed ? false : undefined}
              aria-label={isCollapsed ? tr('展开全文', 'Show more') : undefined}
              onKeyDown={isCollapsed ? handleCollapsedKeyDown : undefined}
            >
              {markdown}
            </div>
            {isCollapsed ? (
              <span className="swarm-post-expand-hint" aria-hidden="true">
                {tr('展开全文', 'Show more')}
              </span>
            ) : null}
            {isExpanded ? (
              <button type="button" className="overview-quiet-link" onClick={collapse}>
                {tr('收起', 'Show less')}
              </button>
            ) : null}
          </div>
        ) : parsedBody.done ? (
          <p className="swarm-post-done-note">{tr('已标记本轮协作完成。', 'Marked this round complete.')}</p>
        ) : null}
      </div>
    </article>
  );
});

function BoardTab({
  data,
  memberFilter,
  onChangeMemberFilter,
}: {
  data: SwarmSnapshot;
  memberFilter: string | null;
  onChangeMemberFilter: (member: string | null) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  const [search, setSearch] = useState('');
  const [retainedState, setRetainedState] = useState<{ swarmId: string; messages: SwarmBoardMessage[] }>(() => ({
    swarmId: data.swarm.id,
    messages: data.recent_messages,
  }));
  const [noOlderForSwarm, setNoOlderForSwarm] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const boardRootRef = useRef<HTMLDivElement | null>(null);
  const pendingHistoryJump = useStore(historyJumpStore);
  const jumpAttemptsRef = useRef<{ nonce: number; count: number; gapTried: boolean }>({
    nonce: 0,
    count: 0,
    gapTried: false,
  });

  useEffect(() => {
    setRetainedState((current) => {
      if (current.swarmId !== data.swarm.id) {
        return { swarmId: data.swarm.id, messages: data.recent_messages };
      }
      return {
        swarmId: data.swarm.id,
        messages: mergeSwarmBoardMessages(current.messages, data.recent_messages),
      };
    });
  }, [data.swarm.id, data.recent_messages]);

  const providers = useMemo(() => new Map(data.members.map((m) => [m.name, m])), [data.members]);
  const messages = useMemo(() => {
    const base = retainedState.swarmId === data.swarm.id ? retainedState.messages : [];
    return mergeSwarmBoardMessages(base, data.recent_messages);
  }, [retainedState, data.swarm.id, data.recent_messages]);

  const totalAgentMessages = useMemo(
    () => messages.filter((m) => !(m.sender_name === null && m.kind === 'directive')).length,
    [messages],
  );
  const shown = useMemo(
    () => sortSwarmBoardMessagesNewestFirst(filterSwarmBoardMessages(messages, { mode: filter, member: memberFilter, query: search })),
    [messages, filter, memberFilter, search],
  );

  const hasActiveFilter = filter !== 'all' || Boolean(memberFilter) || Boolean(search.trim());
  const oldestSeq = messages[0]?.seq ?? 1;
  const hasOlder = oldestSeq > 1 && noOlderForSwarm !== data.swarm.id;

  const loadOlder = async () => {
    const query = computeSwarmBoardOlderPageQuery(oldestSeq, 50);
    if (!query) return;
    const swarmId = data.swarm.id;
    setLoadingOlder(true);
    try {
      const page = await read('swarm.board_read', { swarm_id: swarmId, ...query });
      if (page.messages.length === 0) {
        setNoOlderForSwarm(swarmId);
        return;
      }
      setRetainedState((current) => {
        if (current.swarmId !== swarmId) return current;
        return {
          swarmId,
          messages: mergeSwarmBoardMessages(page.messages, current.messages),
        };
      });
    } catch {
      toast(tr('读取更早的消息失败', 'Could not load older messages'), 'bad');
    } finally {
      setLoadingOlder(false);
    }
  };

  const loadSeqRange = async (fromSeq: number, toSeq: number) => {
    const swarmId = data.swarm.id;
    setLoadingOlder(true);
    try {
      const page = await read('swarm.board_read', {
        swarm_id: swarmId,
        from_seq: Math.max(1, fromSeq),
        to_seq: Math.max(1, toSeq),
        limit: 50,
      });
      if (page.messages.length > 0) {
        setRetainedState((current) => {
          if (current.swarmId !== swarmId) return current;
          return {
            swarmId,
            messages: mergeSwarmBoardMessages(page.messages, current.messages),
          };
        });
      }
    } catch {
      toast(tr('读取更早的消息失败', 'Could not load older messages'), 'bad');
    } finally {
      setLoadingOlder(false);
    }
  };

  const toggleMemberFilter = (name: string) => {
    if (name === 'all') {
      onChangeMemberFilter(null);
      return;
    }
    onChangeMemberFilter(memberFilter === name ? null : name);
  };

  const toggleMemberFilterStable = useEventCallback(toggleMemberFilter);
  const loadOlderStable = useEventCallback(loadOlder);
  const loadSeqRangeStable = useEventCallback(loadSeqRange);
  const onChangeMemberFilterStable = useEventCallback(onChangeMemberFilter);

  useEffect(() => {
    if (!pendingHistoryJump || pendingHistoryJump.swarmId !== data.swarm.id || pendingHistoryJump.boardSeq == null) {
      return;
    }
    const targetSeq = pendingHistoryJump.boardSeq;
    if (filter !== 'all' || search || memberFilter) {
      if (filter !== 'all') setFilter('all');
      if (search) setSearch('');
      if (memberFilter) onChangeMemberFilterStable(null);
      return;
    }
    const el = boardRootRef.current?.querySelector<HTMLElement>(`[data-seq="${targetSeq}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('history-jump-highlight');
      const timer = window.setTimeout(() => el.classList.remove('history-jump-highlight'), 2400);
      consumeHistoryJump(pendingHistoryJump.nonce);
      return () => window.clearTimeout(timer);
    }
    if (jumpAttemptsRef.current.nonce !== pendingHistoryJump.nonce) {
      jumpAttemptsRef.current = { nonce: pendingHistoryJump.nonce, count: 0, gapTried: false };
    }
    if (loadingOlder) return;
    const hasTarget = messages.some((m) => m.seq === targetSeq);
    if (targetSeq < oldestSeq && hasOlder && jumpAttemptsRef.current.count < 20) {
      jumpAttemptsRef.current.count += 1;
      void loadOlderStable();
      return;
    }
    if (!hasTarget && !jumpAttemptsRef.current.gapTried && targetSeq >= 1) {
      jumpAttemptsRef.current.gapTried = true;
      void loadSeqRangeStable(Math.max(1, targetSeq - 24), targetSeq + 25);
      return;
    }
    consumeHistoryJump(pendingHistoryJump.nonce);
  }, [
    pendingHistoryJump,
    data.swarm.id,
    filter,
    search,
    memberFilter,
    messages,
    oldestSeq,
    hasOlder,
    loadingOlder,
    shown.length,
    loadOlderStable,
    loadSeqRangeStable,
    onChangeMemberFilterStable,
  ]);

  return (
    <div className="swarm-board" ref={boardRootRef}>
      <div className="swarm-board-toolbar">
        <label className="overview-subagent-search swarm-board-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tr('搜索消息、成员、文件…', 'Search messages, members, files…')}
            aria-label={tr('搜索看板消息', 'Search board messages')}
          />
          {search ? (
            <button
              type="button"
              className="overview-subagent-search-clear"
              aria-label={tr('清空搜索', 'Clear search')}
              onClick={() => setSearch('')}
            >
              <Icon name="close" size={11} />
            </button>
          ) : null}
        </label>
        <div className="overview-subagent-tabs" role="group" aria-label={tr('筛选类型', 'Filter messages')}>
          {([['all', tr('全部', 'All')], ['attention', tr('需关注', 'Attention')]] as const).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className="overview-subagent-tab"
              data-selected={filter === mode ? 'true' : undefined}
              aria-pressed={filter === mode}
              onClick={() => setFilter(mode)}
            >
              {label}
            </button>
          ))}
        </div>
        {memberFilter ? (
          <button
            type="button"
            className="overview-subagent-tab"
            data-selected="true"
            title={tr('清除成员筛选', 'Clear member filter')}
            aria-label={tr(`清除成员筛选 @${memberFilter}`, `Clear member filter @${memberFilter}`)}
            onClick={() => onChangeMemberFilter(null)}
          >
            @{memberFilter}
            <Icon name="close" size={11} />
          </button>
        ) : null}
        {hasActiveFilter ? (
          <span className="swarm-board-count">{tr(`${shown.length} 条`, `${shown.length}`)}</span>
        ) : null}
      </div>

      <p className="swarm-board-note">
        {tr(
          '看板消息和附件全组可见，请勿发送凭证。需要外部资料时，可请主控在授权范围内核对并转交可公开的摘录。',
          'Board posts and attachments are visible to all Swarm members—avoid secrets; ask @coordinator to relay public external excerpts.',
        )}
      </p>

      {shown.length ? shown.map((message) => {
        const sender = message.sender_name ? providers.get(message.sender_name) : undefined;
        const calmStandby = sender ? isCoordinatorCalmStandby(sender, data) : false;
        return (
          <SwarmBoardPost
            key={message.seq}
            message={message}
            sender={sender}
            senderPresence={sender ? presenceOf(sender, data.swarm.status, calmStandby) : 'standby'}
            senderWaitingForUser={sender?.member_state === 'waiting_for_user' && !calmStandby}
            memberFilter={memberFilter}
            onToggleMemberFilter={toggleMemberFilterStable}
          />
        );
      }) : (
        <div className="swarm-empty">
          <p>
            {totalAgentMessages === 0
              ? tr('等待团队成员发布协作消息…', 'Waiting for team members to post collaboration messages…')
              : tr('没有匹配当前筛选条件的协作消息', 'No board messages match the current filters')}
          </p>
          {hasActiveFilter ? (
            <Button
              small
              variant="quiet"
              onClick={() => {
                setFilter('all');
                setSearch('');
                onChangeMemberFilter(null);
              }}
            >
              {tr('清除筛选', 'Clear filters')}
            </Button>
          ) : null}
        </div>
      )}

      {hasOlder ? (
        <div className="swarm-board-older">
          <Button small variant="quiet" busy={loadingOlder} onClick={() => void loadOlder()}>{tr('加载更早的消息', 'Load older messages')}</Button>
        </div>
      ) : null}
    </div>
  );
}

function MembersTab({
  data,
  tiers,
  host,
  onChanged,
  onOpenBoard,
  onOpenChat,
  onOpenTelemetry,
  onSwitchModel,
}: {
  data: SwarmSnapshot;
  tiers: PartitionedSwarmMembers<SwarmMember>;
  host: SwarmHostConfig;
  onChanged: () => void;
  onOpenBoard: (memberName: string) => void;
  onOpenChat: (memberName: string) => void;
  onOpenTelemetry: (memberName: string, anchorEl: HTMLElement) => void;
  onSwitchModel: (member: SwarmMember) => void;
}) {
  const action = useAction();
  const [removing, setRemoving] = useState<SwarmMember | null>(null);
  const [standbyOpen, setStandbyOpen] = useState(false);
  const [retiredOpen, setRetiredOpen] = useState(false);

  useEffect(() => {
    setStandbyOpen(false);
    setRetiredOpen(false);
  }, [data.swarm.id]);

  const open = isSwarmOpen(data.swarm);
  const memberMenu = useMemberMenu({ canSwitchModel: open, busy: !!action.busy, onOpenChat, onOpenTelemetry, onSwitchModel, onOpenBoard });
  const scope = { project_id: host.projectId };
  const configReload = useMemberConfigReload(data.members, (name) => retryMemberAction(action, data.swarm.id, name, scope, onChanged));
  const currentMembers = [...tiers.current].sort((a, b) => a.depth - b.depth);
  const standbyMembers = [...tiers.standby].sort((a, b) => a.depth - b.depth);
  const retiredMembers = [...tiers.retired].sort((a, b) => a.depth - b.depth);
  const budget = data.budget;

  const renderMemberCard = (member: SwarmMember) => {
    const summary = data.member_summaries[member.name];
    const scopeDisplay = formatSwarmAccessScope(member, summary?.access_scope);
    const busy = member.member_state === 'working' || member.member_state === 'queued';
    const isFailed = member.member_state === 'failed';
    const calmStandby = isCoordinatorCalmStandby(member, data);
    const errorText = isFailed || member.member_state === 'unknown' ? memberErrorText(member) : null;
    const failureHint = open ? memberFailureHint(member) : null;
    const usageLimitText = open ? memberUsageLimitText(member) : null;
    const brief = memberBrief(summary?.brief_excerpt);
    return (
      <div
        key={member.name}
        className="swarm-member"
        onContextMenu={(e) => memberMenu.open(e, member)}
      >
        <MemberFigure member={member} swarmStatus={data.swarm.status} size={48} calmStandby={calmStandby} />
        <div className="swarm-member-copy">
          <MemberIdentity member={member} calmStandby={calmStandby} />
          {errorText ? <p className="swarm-member-error">{errorText}</p> : null}
          {failureHint ? <p className="swarm-member-facts">{failureHint}</p> : null}
          {usageLimitText ? <p className="swarm-member-facts">{usageLimitText}</p> : null}
          {summary?.active_workstream_title ? <p className="swarm-member-task">{summary.active_workstream_title}</p> : null}
          {brief ? <p className="swarm-member-brief">{brief}</p> : null}
          <p className="swarm-member-facts">
            <span title={member.workspace_mode}>{member.workspace_mode === 'worktree' ? tr('独立工作树', 'Own worktree') : member.workspace_mode === 'target_checkout' ? tr('指定工作区', 'Target checkout') : tr('共用工作区', 'Shared workspace')}</span>
            {' · '}
            <span title={scopeDisplay.title}>{scopeDisplay.summary}</span>
            {member.spawned_by ? <> · <span>{tr('由', 'by')} @{member.spawned_by}</span></> : null}
          </p>
          <div className="swarm-member-actions">
            <Button small variant="quiet" onClick={() => onOpenChat(member.name)}>
              {tr('对话', 'Chat')}
            </Button>
            <Button small variant="quiet" onClick={(e) => onOpenTelemetry(member.name, e.currentTarget)}>
              {tr('状态', 'Status')}
            </Button>
            {open ? (
              <Button small variant="quiet" disabled={!!action.busy} onClick={() => onSwitchModel(member)}>
                {tr('切换模型', 'Model')}
              </Button>
            ) : null}
            <Button small variant="quiet" onClick={() => onOpenBoard(member.name)}>
              {tr('查看消息', 'Messages')}
            </Button>
            {open && busy ? (
              <Button small variant="quiet" busy={action.busy === 'cancel:' + member.name} disabled={!!action.busy}
                onClick={() => void action.run('cancel:' + member.name, () => mutate('swarm.member_cancel', { swarm_id: data.swarm.id, target_name: member.name, idempotency_key: newId('swcan') }, tr('停止成员本轮', 'Stop member turn'), scope), tr('已停止本轮', 'Turn stopped')).then(onChanged)}>
                {tr('停止本轮', 'Stop turn')}
              </Button>
            ) : null}
            {open && member.role !== 'coordinator' ? (
              <Button small variant="quiet" disabled={!!action.busy} onClick={() => setRemoving(member)}>{tr('移除', 'Remove')}</Button>
            ) : null}
            {open ? configReload.button(member, !!action.busy) : null}
            {open && (isFailed || usageLimitText) ? (
              <Button
                small
                busy={action.busy === 'retry:' + member.name}
                disabled={!!action.busy}
                onClick={() => void retryMemberAction(action, data.swarm.id, member.name, scope, onChanged)}
              >
                {usageLimitText ? tr('立即继续', 'Continue now') : tr('重试', 'Retry')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="swarm-members">
      {memberMenu.element}
      {configReload.editor}
      <ErrorNote error={action.error} onRetry={onChanged} />

      <div className="swarm-members-budget" data-warn={budget.warning_80pct || budget.exhausted ? 'true' : undefined}>
        <span>
          {tr(
            `第 ${budget.epoch} 轮 · 成员唤醒 ${budget.wake_count} / ${budget.wake_limit}（剩余 ${budget.remaining}）`,
            `Epoch ${budget.epoch} · Wakes ${budget.wake_count} / ${budget.wake_limit} (${budget.remaining} left)`,
          )}
        </span>
        {open && budget.exhausted ? (
          <Button
            small
            variant="quiet"
            className="swarm-head-btn"
            busy={action.busy === 'refill'}
            disabled={!!action.busy}
            onClick={() =>
              void action
                .run(
                  'refill',
                  () =>
                    mutate(
                      'swarm.refill_budget',
                      { swarm_id: data.swarm.id, extra_wakes: 20, open_new_epoch: false },
                      tr('补充唤醒额度', 'Add wake budget'),
                      scope,
                    ),
                  tr('已补充 20 次', 'Added 20 wakes'),
                )
                .then(onChanged)
            }
          >
            {tr('补充 20 次', 'Add 20')}
          </Button>
        ) : (
          <span className="swarm-mini" data-tone={budget.warning_80pct || budget.exhausted ? 'warn' : undefined} aria-hidden="true">
            <i style={{ width: `${Math.min(100, Math.round(budget.utilization_ratio * 100))}%` }} />
          </span>
        )}
      </div>

      {currentMembers.map(renderMemberCard)}

      {standbyMembers.length > 0 ? (
        <section className="swarm-tier">
          <SectionHead
            title={tr('待命可复用', 'Standby')}
            count={standbyMembers.length}
            open={standbyOpen}
            onToggle={() => setStandbyOpen((v) => !v)}
          />
          <SmoothHeight>{standbyOpen ? standbyMembers.map(renderMemberCard) : null}</SmoothHeight>
        </section>
      ) : null}

      {retiredMembers.length > 0 ? (
        <section className="swarm-tier">
          <SectionHead
            title={tr('历史已退役', 'Retired')}
            count={retiredMembers.length}
            open={retiredOpen}
            onToggle={() => setRetiredOpen((v) => !v)}
          />
          <SmoothHeight>
            {retiredOpen ? retiredMembers.map((member) => {
              const summary = data.member_summaries[member.name];
              const brief = memberBrief(summary?.brief_excerpt);
              return (
                <div key={member.name} className="swarm-member swarm-member-retired" onContextMenu={(e) => memberMenu.open(e, member, true)}>
                  <MemberFigure member={member} swarmStatus={data.swarm.status} size={36} />
                  <div className="swarm-member-copy">
                    <MemberIdentity
                      member={member}
                      state={<span className="swarm-state" data-tone="off"><i aria-hidden="true" />{tr('已退役', 'Retired')}</span>}
                    />
                    {summary?.active_workstream_title ? <p className="swarm-member-task">{summary.active_workstream_title}</p> : null}
                    {brief ? <p className="swarm-member-brief">{brief}</p> : null}
                    <div className="swarm-member-actions">
                      <Button small variant="quiet" onClick={() => onOpenChat(member.name)}>
                        {tr('对话', 'Chat')}
                      </Button>
                      <Button small variant="quiet" onClick={() => onOpenBoard(member.name)}>
                        {tr('查看消息', 'Messages')}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            }) : null}
          </SmoothHeight>
        </section>
      ) : null}

      {removing ? (
        <RemoveMemberDialog member={removing} swarmId={data.swarm.id} scope={scope} hasChildren={data.members.some((m) => m.spawned_by === removing.name && m.member_state !== 'killed')}
          onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); onChanged(); }} />
      ) : null}
    </div>
  );
}

function SwitchMemberModelDialog({
  member,
  swarmId,
  scope,
  onClose,
  onDone,
}: {
  member: SwarmMember;
  swarmId: string;
  scope: { project_id: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const action = useAction();
  const profiles = useAgentProfiles(true);
  const profile = useMemo(
    () => profiles.data?.find((p) => p.id === member.agent_profile_id) ?? null,
    [profiles.data, member.agent_profile_id],
  );
  const fallbackLookup = useMemo<Params<'agent_profiles.models'>['profile']>(
    () => ({
      node_id: 'local',
      provider: member.provider,
      executable_args: [],
      web_search: 'disabled',
      environment_keys: [],
    }),
    [member.provider],
  );
  const lookupProfile = useMemo(
    () => (profile ? modelCatalogLookupProfile(profile) : fallbackLookup),
    [profile, fallbackLookup],
  );
  const { catalog, error: catalogError, loading: catalogLoading, reload: reloadCatalog } = useModelCatalog(
    lookupProfile,
    { enabled: Boolean(profile) },
  );

  const initialTarget = useMemo(() => resolveMemberSwitchInitialTarget(member), [member]);
  const [selectedModel, setSelectedModel] = useState<string>(() => initialTarget.model);
  const [selectedEffort, setSelectedEffort] = useState<string | null>(() => initialTarget.reasoning_effort);
  const [customMode, setCustomMode] = useState(false);
  const [cancelActiveTurn, setCancelActiveTurn] = useState(false);

  const choices = useMemo(() => catalog?.models ?? [], [catalog?.models]);
  const effectiveCustomMode = customMode || (!catalogLoading && choices.length === 0);
  const trimmedModel = selectedModel.trim();
  const modelInCatalog = choices.some((m) => m.id === trimmedModel);
  const modelValid = !trimmedModel || modelIdentifier.test(trimmedModel);

  const effortInfo = useMemo(
    () => resolveEffortOptionsForModel(choices, trimmedModel || profile?.model || '', selectedEffort),
    [choices, trimmedModel, profile?.model, selectedEffort],
  );

  const isWorking = member.member_state === 'working';
  const canCancelTurn = isWorking && member.role !== 'coordinator';
  const currentSummary = formatMemberModelEffort(member.model, member.reasoning_effort);
  const pendingSummary = formatPendingSwitchLabel(member.pending_model_switch, member.model);

  const previewPayload = useMemo(
    () =>
      buildMemberSwitchModelPayload({
        swarmId,
        member,
        nextModel: selectedModel,
        nextEffort: selectedEffort,
        cancelActiveTurn,
        reason: 'Switched from Swarm panel.',
        idempotencyKey: 'preview',
      }),
    [swarmId, member, selectedModel, selectedEffort, cancelActiveTurn],
  );

  const handleModelSelectChange = (nextValue: string) => {
    if (nextValue === '__custom') {
      setCustomMode(true);
      return;
    }
    setCustomMode(false);
    setSelectedModel(nextValue);
    setSelectedEffort((prev) => nextEffortForModelChange(choices, nextValue, prev));
  };

  const submit = async () => {
    const payload = buildMemberSwitchModelPayload({
      swarmId,
      member,
      nextModel: selectedModel,
      nextEffort: selectedEffort,
      cancelActiveTurn,
      reason: 'Switched from Swarm panel.',
      idempotencyKey: newId('swmod'),
    });
    if (!payload) return;
    const result = await action.run('switch-model', () =>
      mutate('swarm.member_switch_model', payload, tr('切换成员模型', 'Switch member model'), scope),
    );
    if (result) {
      toast(
        result.applied === 'deferred'
          ? tr('已预约下轮切换模型', 'Model switch queued for next turn')
          : tr('已切换模型', 'Model switched'),
        'ok',
      );
      onDone();
    }
  };

  const descriptionParts = [
    profile ? `${profile.name} (${member.provider})` : member.provider,
    currentSummary ? tr(`当前：${currentSummary}`, `Current: ${currentSummary}`) : null,
  ].filter(Boolean);

  return (
    <Dialog
      open
      onClose={onClose}
      title={tr(`切换 @${member.name} 的模型`, `Switch model for @${member.name}`)}
      description={descriptionParts.join(' · ')}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button
            variant="primary"
            busy={action.busy === 'switch-model'}
            disabled={!previewPayload || !modelValid || !!action.busy}
            onClick={() => void submit()}
          >
            {isWorking && !canCancelTurn
              ? tr('预约下轮生效', 'Queue for next turn')
              : isWorking && !cancelActiveTurn
                ? tr('预约下轮生效', 'Queue for next turn')
                : tr('确认切换', 'Switch model')}
          </Button>
        </>
      }
    >
      <div className="swarm-switch-form">
        <ErrorNote error={action.error} />

        {pendingSummary ? (
          <div className="swarm-switch-callout" data-tone="queued">
            <b>{tr('当前已预约下轮切换', 'Switch already queued for next turn')}</b>
            <span>{tr(`目标：${pendingSummary}`, `Target: ${pendingSummary}`)}</span>
          </div>
        ) : null}

        <Field label={tr('模型', 'Model')} group>
          {!effectiveCustomMode ? (
            <Select
              className="select"
              disabled={!!action.busy}
              value={trimmedModel}
              onChange={(event) => handleModelSelectChange(event.target.value)}
            >
              {!initialTarget.model ? (
                <option value="">
                  {profile?.model ?? tr('跟随档案', 'Use profile')}
                </option>
              ) : null}
              {trimmedModel && !modelInCatalog ? (
                <option value={trimmedModel}>{trimmedModel}</option>
              ) : null}
              {choices.map((m) => (
                <option key={m.id} value={m.id}>
                  {catalogModelOptionText(m, '')}
                </option>
              ))}
              <option value="__custom">{tr('自定义模型 ID…', 'Custom model ID…')}</option>
            </Select>
          ) : (
            <input
              className="input mono"
              value={selectedModel}
              maxLength={200}
              placeholder={tr('输入模型 ID，例如 claude-sonnet-4-6', 'Enter model ID, e.g. claude-sonnet-4-6')}
              aria-invalid={!modelValid}
              disabled={!!action.busy}
              onChange={(event) => setSelectedModel(event.target.value)}
            />
          )}
          {!modelValid ? (
            <span className="err">
              {tr('请输入有效的模型 ID（支持原生 [1m] 后缀）。', 'Enter a valid model ID (native [1m] suffix supported).')}
            </span>
          ) : effortInfo.matchedModel && !effectiveCustomMode ? (
            <span className="hint" style={{ overflowWrap: 'anywhere' }}>
              {modelOptionDescription(effortInfo.matchedModel as CatalogModel)}
            </span>
          ) : null}
          <div className="swarm-switch-status">
            <span className="swarm-switch-status-text">
              {catalogLoading
                ? choices.length
                  ? tr(`${choices.length} 个模型 · 更新中…`, `${choices.length} models · Updating…`)
                  : tr('正在读取模型目录…', 'Loading model catalog…')
                : catalogError
                  ? catalogError
                  : !profile
                    ? profiles.loading
                      ? tr('正在读取成员档案…', 'Loading agent profile…')
                      : tr('未找到成员档案，可手动输入模型 ID。', 'Agent profile unavailable; enter a model ID manually.')
                    : choices.length
                      ? tr(`共 ${choices.length} 个可选模型`, `${choices.length} models available`)
                      : tr('模型目录为空，可手动输入模型 ID。', 'No catalog models available; enter a model ID manually.')}
            </span>
            <div className="swarm-switch-status-actions">
              {choices.length > 0 ? (
                <Button
                  small
                  variant="quiet"
                  disabled={!!action.busy}
                  onClick={() => setCustomMode((v) => !v)}
                >
                  {customMode ? tr('从列表选择', 'Use list') : tr('手动输入', 'Custom ID')}
                </Button>
              ) : null}
              {profile ? (
                <Button
                  small
                  variant="quiet"
                  icon="refresh"
                  busy={catalogLoading}
                  disabled={!!action.busy || catalogLoading}
                  onClick={reloadCatalog}
                >
                  {tr('刷新', 'Refresh')}
                </Button>
              ) : null}
            </div>
          </div>
        </Field>

        <Field label={tr('推理强度', 'Reasoning effort')} group>
          <div className="chips" role="group" aria-label={tr('推理强度', 'Reasoning effort')}>
            {effortInfo.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="chip"
                aria-pressed={(selectedEffort ?? effortInfo.defaultEffort) === opt.id}
                disabled={!!action.busy}
                onClick={() => setSelectedEffort(opt.id)}
              >
                {opt.name || opt.id}
              </button>
            ))}
          </div>
          {!effortInfo.fromCatalog ? (
            <span className="hint">
              {tr(
                '模型目录未提供该模型的推理强度列表，可选择常用档位。',
                'Catalog lists no reasoning levels for this model; pick a standard preset.',
              )}
            </span>
          ) : null}
        </Field>

        {isWorking ? (
          <div className="swarm-switch-callout" data-tone="working">
            <span>
              {tr(
                '该成员正在执行当前轮次，默认将在本轮结束后自动生效（下轮生效）。',
                'This member is currently working. Changes will automatically apply on the next turn.',
              )}
            </span>
            {canCancelTurn ? (
              <label className="swarm-switch-check">
                <input
                  type="checkbox"
                  checked={cancelActiveTurn}
                  disabled={!!action.busy}
                  onChange={(event) => setCancelActiveTurn(event.target.checked)}
                />
                <span>{tr('立即停止当前轮次并马上切换', 'Stop current turn and switch immediately')}</span>
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

function WorktreeChoice({ value, onChange }: { value: WorktreeAction; onChange: (next: WorktreeAction) => void }) {
  const options: Array<[WorktreeAction, string, string]> = [
    ['keep_branch', tr('保留分支', 'Keep branch'), tr('改动留在分支上，之后可以手动合并。', 'Changes stay on a branch you can merge later.')],
    ['require_landed', tr('必须已落地', 'Must be landed'), tr('还有未落地的改动时拒绝操作。', 'Refuse while changes are not landed.')],
    ['force_discard', tr('丢弃改动', 'Discard changes'), tr('删除工作树和未落地的改动，无法恢复。', 'Deletes the worktree and unlanded changes. Cannot be undone.')],
  ];
  return (
    <div className="swarm-choice" role="radiogroup">
      {options.map(([key, label, hint]) => (
        <label key={key} data-danger={key === 'force_discard' ? 'true' : undefined}>
          <input type="radio" checked={value === key} onChange={() => onChange(key)} />
          <span><b>{label}</b><small>{hint}</small></span>
        </label>
      ))}
    </div>
  );
}

function RemoveMemberDialog({ member, swarmId, scope, hasChildren, onClose, onDone }: {
  member: SwarmMember; swarmId: string; scope: { project_id: string }; hasChildren: boolean; onClose: () => void; onDone: () => void;
}) {
  const action = useAction();
  const [choice, setChoice] = useState<WorktreeAction>('keep_branch');
  const [key] = useState(() => newId('swkill'));
  const worktree = member.workspace_mode === 'worktree';
  const submit = async () => {
    const result = await action.run('kill', () => mutate('swarm.member_kill', { swarm_id: swarmId, target_name: member.name, worktree_action: worktree ? choice : 'keep_branch', idempotency_key: key }, tr('移除成员', 'Remove member'), scope), tr('已移除', 'Removed'));
    if (result) onDone();
  };
  return (
    <Dialog open onClose={onClose} title={tr(`移除 @${member.name}？`, `Remove @${member.name}?`)}
      description={hasChildren ? tr('它拉起的助手不会被一起移除，会交给主控接管。', 'Helpers it started stay and are handed to the coordinator.') : undefined}
      footer={<>
        <Button variant="quiet" onClick={onClose}>{tr('取消', 'Cancel')}</Button>
        <Button variant={worktree && choice === 'force_discard' ? 'danger' : 'primary'} busy={action.busy === 'kill'} onClick={() => void submit()}>{tr('移除', 'Remove')}</Button>
      </>}>
      <ErrorNote error={action.error} />
      {worktree ? <WorktreeChoice value={choice} onChange={setChoice} /> : <p>{tr('它当前的这一轮会被停止。', 'Its current turn will be stopped.')}</p>}
    </Dialog>
  );
}

function ShutdownDialog({ data, host, onClose, onDone }: { data: SwarmSnapshot; host: SwarmHostConfig; onClose: () => void; onDone: () => void }) {
  const action = useAction();
  const [choice, setChoice] = useState<WorktreeAction>('keep_branch');
  const [key] = useState(() => newId('swend'));
  const [memKey] = useState(() => newId('swmem'));
  const decisions = data.swarm.overview.decisions;
  const [saveDecisions, setSaveDecisions] = useState(() => decisions.length > 0);
  const worktreeMembers = data.members.filter((m) => m.workspace_mode === 'worktree' && m.member_state !== 'killed');
  const unknown = data.members.filter((m) => m.member_state === 'unknown');
  const submit = async () => {
    const worktree_actions = Object.fromEntries(worktreeMembers.map((m) => [m.name, choice]));
    const result = await action.run('end', () => mutate('swarm.shutdown', { swarm_id: data.swarm.id, worktree_actions, idempotency_key: key }, tr('结束协作编队', 'End swarm'), { project_id: host.projectId }), tr('协作编队已结束', 'Swarm ended'));
    if (result) {
      if (saveDecisions && decisions.length > 0) {
        try {
          await mutate(
            'memory.promote_swarm_decisions',
            {
              project_id: host.projectId,
              swarm_id: data.swarm.id,
              ...(data.swarm.title ? { swarm_title: data.swarm.title } : {}),
              decisions,
              idempotency_key: memKey,
            },
            tr('沉淀关键决定到项目记忆', 'Save decisions to project memory'),
            { project_id: host.projectId },
          );
          bumpMemorySignal();
          toast(tr('关键决定已沉淀到项目记忆', 'Key decisions saved to project memory'), 'ok');
        } catch {
          toast(tr('编队已结束，但沉淀关键决定失败', 'Swarm ended, but saving decisions to memory failed'), 'bad');
        }
      }
      onDone();
    }
  };
  return (
    <Dialog open onClose={onClose} title={tr('结束这个协作编队？', 'End this swarm?')}
      description={tr('所有成员停止工作。结束后可以在这个会话里用 /swarm 重新开始。', 'All members stop. You can start again in this conversation with /swarm.')}
      footer={<>
        <Button variant="quiet" onClick={onClose}>{tr('取消', 'Cancel')}</Button>
        <Button variant={choice === 'force_discard' && worktreeMembers.length ? 'danger' : 'primary'} busy={action.busy === 'end'} disabled={unknown.length > 0} onClick={() => void submit()}>{tr('结束', 'End')}</Button>
      </>}>
      <ErrorNote error={action.error} />
      {unknown.length ? (
        <p className="swarm-warn">{tr(`先处理状态未知的成员：${unknown.map((m) => '@' + m.name).join(' ')}`, `Resolve unknown members first: ${unknown.map((m) => '@' + m.name).join(' ')}`)}</p>
      ) : null}
      {worktreeMembers.length ? (
        <>
          <p>{tr(`${worktreeMembers.length} 位成员有独立工作树，它们的改动：`, `${worktreeMembers.length} members have their own worktree. Their changes:`)}</p>
          <WorktreeChoice value={choice} onChange={setChoice} />
        </>
      ) : null}
      {decisions.length > 0 ? (
        <div className="memory-promote-box">
          <label className="memory-promote-check">
            <input
              type="checkbox"
              checked={saveDecisions}
              onChange={(event) => setSaveDecisions(event.target.checked)}
            />
            <span>
              {tr(
                `将本次 ${decisions.length} 条关键决定沉淀到项目长期记忆`,
                `Save ${decisions.length} key decision(s) to Project Memory`,
              )}
            </span>
          </label>
        </div>
      ) : null}
    </Dialog>
  );
}

/** The team drawn out, with one member up close below once it is picked. */
function GraphTab({ data, tiers, onOpenBoard, onOpenChat, onOpenTelemetry, onSwitchModel }: {
  data: SwarmSnapshot;
  tiers: PartitionedSwarmMembers<SwarmMember>;
  onOpenBoard: (memberName: string) => void;
  onOpenChat: (memberName: string) => void;
  onOpenTelemetry: (memberName: string, anchorEl: HTMLElement) => void;
  onSwitchModel: (member: SwarmMember) => void;
}) {
  const open = isSwarmOpen(data.swarm);
  const detailRef = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const memberMenu = useMemberMenu({ canSwitchModel: open, onOpenChat, onOpenTelemetry, onSwitchModel, onOpenBoard });
  const exchanges = useMemo(
    () => swarmExchanges(data.active_loop_edges, new Set(data.members.map((member) => member.name))),
    [data.active_loop_edges, data.members],
  );
  useEffect(() => setSelected(null), [data.swarm.id]);
  // The detail covers the bottom of the view, so a member picked down there moves up above it.
  useLayoutEffect(() => {
    const detail = detailRef.current;
    const body = detail?.closest('.swarm-body');
    const seat = selected ? body?.querySelector(`[data-member="${CSS.escape(selected)}"]`) : null;
    if (!detail || !body || !seat) return;
    const box = seat.getBoundingClientRect();
    const hidden = box.bottom + 10 - detail.getBoundingClientRect().top;
    const above = box.top - 10 - body.getBoundingClientRect().top;
    const top = hidden > 0 ? hidden : above < 0 ? above : 0;
    if (top) body.scrollBy({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [selected]);

  const member = selected ? data.members.find((candidate) => candidate.name === selected) : undefined;
  const calmStandby = member ? isCoordinatorCalmStandby(member, data) : false;
  const summary = member ? data.member_summaries[member.name] : undefined;
  const error = member && (member.member_state === 'failed' || member.member_state === 'unknown') ? memberErrorText(member) : null;
  const brief = summary?.active_workstream_title || memberBrief(summary?.brief_excerpt);
  const lead = data.members.find((candidate) => candidate.depth === 0)?.name;
  // The coordinator talks to everyone; the members that sought each other out come first.
  const peers = member
    ? [...exchangesOf(new Set([member.name]), exchanges)]
        .map(([name, peer]) => ({ name, ...peer }))
        .sort((a, b) => Number(a.name === lead) - Number(b.name === lead))
    : [];
  const named = peers.slice(0, peers.length > 4 ? 3 : 4);

  return (
    <div onKeyDown={(event) => { if (event.key === 'Escape' && selected) { event.stopPropagation(); setSelected(null); } }}>
      {memberMenu.element}
      <div className="swarm-graph-body">
        <SwarmGraph
          data={data}
          tiers={tiers}
          exchanges={exchanges}
          selected={member ? member.name : null}
          onSelect={setSelected}
          onMenu={memberMenu.open}
        />
      </div>
      {member ? (
        <section ref={detailRef} className="swarm-graph-detail" aria-label={'@' + member.name}>
          <div className="swarm-spotlight" onContextMenu={(e) => memberMenu.open(e, member)}>
            <MemberFigure member={member} swarmStatus={data.swarm.status} size={48} calmStandby={calmStandby} />
            <div className="swarm-spotlight-copy">
              <MemberName member={member} calmStandby={calmStandby} />
              {error ? <p className="swarm-member-error">{error}</p> : null}
              {brief ? <p className="swarm-member-brief" title={brief}>{brief}</p> : null}
              {peers.length ? (
                <p className="swarm-graph-peers">
                  <span>{tr('来往', 'Messages')}</span>
                  {named.map((peer) => (
                    <button key={peer.name} type="button" className="swarm-owner" data-paused={peer.paused ? 'true' : undefined} onClick={() => setSelected(peer.name)}>
                      {peer.name === lead ? tr('主控', 'Coordinator') : '@' + peer.name}{' '}
                      {peer.paused ? tr(`${peer.count} 次，已暂停`, `${peer.count}, paused`) : tr(`${peer.count} 次`, `${peer.count}`)}
                    </button>
                  ))}
                  {peers.length > named.length ? <span>{tr(`另有 ${peers.length - named.length} 位`, `${peers.length - named.length} more`)}</span> : null}
                </p>
              ) : null}
              <div className="swarm-spotlight-foot">
                <button type="button" className="swarm-spotlight-action" onClick={() => onOpenChat(member.name)}>{tr('对话', 'Chat')}</button>
                <button type="button" className="swarm-spotlight-action" onClick={(e) => onOpenTelemetry(member.name, e.currentTarget)}>{tr('状态', 'Status')}</button>
                {open ? <button type="button" className="swarm-spotlight-action" onClick={() => onSwitchModel(member)}>{tr('切换模型', 'Model')}</button> : null}
                <button type="button" className="swarm-spotlight-action" onClick={() => onOpenBoard(member.name)}>{tr('查看消息', 'View messages')}</button>
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
