import type {
  BackgroundTaskCategory,
  BackgroundTaskItem,
  BackgroundTaskTier,
} from '../../client/src/index.ts';
import { t as tr } from './lib-i18n.ts';

export interface BackgroundTasksSummary {
  total: number;
  runningCount: number;
  childRunningCount: number;
  waitingCount: number;
  residentCount: number;
  /** Primary pill number: active execution count when > 0, else waiting count, else 0. */
  primaryCount: number;
}

export interface GroupedBackgroundTasks {
  running: BackgroundTaskItem[];
  waiting: BackgroundTaskItem[];
  resident: BackgroundTaskItem[];
}

export function summarizeBackgroundTasks(
  tasks: readonly BackgroundTaskItem[],
): BackgroundTasksSummary {
  let runningCount = 0;
  let childRunningCount = 0;
  let waitingCount = 0;
  let residentCount = 0;
  const presentIds = new Set(tasks.map((t) => t.id));

  for (const task of tasks) {
    if (task.tier === 'resident') {
      residentCount += 1;
    } else if (task.tier === 'waiting') {
      waitingCount += 1;
    } else if (task.parent_task_id && presentIds.has(task.parent_task_id)) {
      childRunningCount += 1;
    } else {
      runningCount += 1;
    }
  }

  return {
    total: tasks.length,
    runningCount,
    childRunningCount,
    waitingCount,
    residentCount,
    primaryCount: runningCount > 0 ? runningCount : waitingCount,
  };
}

export function groupBackgroundTasks(
  tasks: readonly BackgroundTaskItem[],
): GroupedBackgroundTasks {
  const topRunning: BackgroundTaskItem[] = [];
  const childrenByParent = new Map<string, BackgroundTaskItem[]>();
  const waiting: BackgroundTaskItem[] = [];
  const resident: BackgroundTaskItem[] = [];
  const presentIds = new Set(tasks.map((t) => t.id));

  for (const task of tasks) {
    if (task.tier === 'resident') {
      resident.push(task);
    } else if (task.tier === 'waiting') {
      waiting.push(task);
    } else if (task.parent_task_id && presentIds.has(task.parent_task_id)) {
      const list = childrenByParent.get(task.parent_task_id) ?? [];
      list.push(task);
      childrenByParent.set(task.parent_task_id, list);
    } else {
      topRunning.push(task);
    }
  }

  const running: BackgroundTaskItem[] = [];
  for (const parent of topRunning) {
    running.push(parent);
    const children = childrenByParent.get(parent.id);
    if (children) {
      running.push(...children);
      childrenByParent.delete(parent.id);
    }
  }
  for (const leftovers of childrenByParent.values()) {
    running.push(...leftovers);
  }

  return { running, waiting, resident };
}

export function formatBackgroundTasksPillLabel(
  tasks: readonly BackgroundTaskItem[],
  translate: (zh: string, en: string) => string = tr,
): string {
  const summary = summarizeBackgroundTasks(tasks);
  if (summary.total === 0) return '';
  if (summary.runningCount > 0) {
    return translate(
      `${summary.runningCount} 个运行中`,
      summary.runningCount === 1 ? '1 running' : `${summary.runningCount} running`,
    );
  }
  if (summary.waitingCount > 0) {
    return translate(
      `${summary.waitingCount} 个等待中`,
      summary.waitingCount === 1 ? '1 waiting' : `${summary.waitingCount} waiting`,
    );
  }
  return translate(
    `常驻资源 ${summary.residentCount}`,
    summary.residentCount === 1 ? '1 active resource' : `${summary.residentCount} active resources`,
  );
}

export function formatBackgroundTasksHeaderSummary(
  tasks: readonly BackgroundTaskItem[],
  translate: (zh: string, en: string) => string = tr,
): string {
  const summary = summarizeBackgroundTasks(tasks);
  const parts: string[] = [];
  if (summary.runningCount > 0) {
    parts.push(
      translate(
        `${summary.runningCount} 个运行中`,
        `${summary.runningCount} running`,
      ),
    );
  }
  if (summary.waitingCount > 0) {
    parts.push(
      translate(
        `${summary.waitingCount} 个等待中`,
        `${summary.waitingCount} waiting`,
      ),
    );
  }
  if (summary.residentCount > 0) {
    parts.push(
      translate(
        `${summary.residentCount} 项常驻`,
        `${summary.residentCount} resident`,
      ),
    );
  }
  return parts.join(' · ');
}

export function formatResidentBreakdown(
  residentTasks: readonly BackgroundTaskItem[],
  translate: (zh: string, en: string) => string = tr,
): string {
  let services = 0;
  let terminals = 0;
  let browsers = 0;
  let other = 0;
  for (const task of residentTasks) {
    if (task.kind === 'service') services += 1;
    else if (task.kind === 'terminal') terminals += 1;
    else if (task.kind === 'browser') browsers += 1;
    else other += 1;
  }
  const parts: string[] = [];
  if (services > 0) parts.push(translate(`开发服务 ${services}`, `Services ${services}`));
  if (terminals > 0) parts.push(translate(`终端 ${terminals}`, `Terminals ${terminals}`));
  if (browsers > 0) parts.push(translate(`浏览器 ${browsers}`, `Browsers ${browsers}`));
  if (other > 0) parts.push(translate(`其他 ${other}`, `Other ${other}`));
  return parts.join(' · ');
}

export function formatTierHeading(
  tier: BackgroundTaskTier,
  translate: (zh: string, en: string) => string = tr,
): string {
  switch (tier) {
    case 'running':
      return translate('正在执行', 'Running');
    case 'waiting':
      return translate('等待与计划', 'Waiting & queued');
    case 'resident':
      return translate('常驻资源', 'Resident resources');
  }
}

export function formatDurationCompact(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatTaskTimingLabel(
  task: Pick<BackgroundTaskItem, 'status' | 'started_at'>,
  nowMs: number,
): string {
  if (!task.started_at) return '';
  const startedMs = Date.parse(task.started_at);
  if (!Number.isFinite(startedMs)) return '';
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  return formatDurationCompact(elapsedSec);
}

export function formatTaskStatusBadge(
  status: BackgroundTaskItem['status'],
  translate: (zh: string, en: string) => string = tr,
): string | null {
  switch (status) {
    case 'waiting':
      return translate('等待中', 'Waiting');
    case 'reconnecting':
      return translate('重连中', 'Reconnecting');
    case 'cancelling':
      return translate('停止中', 'Stopping');
    default:
      return null;
  }
}

export type CategoryGlyphType = 'terminal' | 'spark' | 'diamond' | 'hourglass' | 'globe' | 'transfer';

export function categoryGlyphKind(kind: BackgroundTaskCategory): CategoryGlyphType {
  switch (kind) {
    case 'command':
    case 'service':
    case 'terminal':
      return 'terminal';
    case 'model_turn':
    case 'compact':
      return 'spark';
    case 'subagent':
    case 'swarm_member':
      return 'diamond';
    case 'background_wait':
      return 'hourglass';
    case 'browser':
      return 'globe';
    case 'connection':
    case 'workflow':
    default:
      return 'transfer';
  }
}
