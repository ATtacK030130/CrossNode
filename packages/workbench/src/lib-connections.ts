import { t as agentT } from "./lib-i18n.ts";
import { agentLabels } from "./lib-agent-localization.ts";
import type { Data } from "./lib-api.ts";

export type NodePool = Data<"nodes.pool.get">;
export type Scheduling = Data<"scheduler.status">;
export type ActiveTicket = Scheduling["active"][number];
export type QueuedTicket = Scheduling["queued"][number];
export type Ticket = QueuedTicket | ActiveTicket;
export type Server = {
  id: string;
  name: string;
  address: string;
  node: Data<"nodes.list">[number] | null;
};

export const WAIT_REASON: Record<string, string> = agentLabels({
  GLOBAL_CAPACITY: "已达到任务上限",
  NODE_CAPACITY: "等待节点空位",
  PROVIDER_CAPACITY: "受旧同类限制",
  PROJECT_CAPACITY: "受旧项目限制",
  AGENT_RUNTIME_BUSY: "运行目录正忙",
  NODE_CPU_PRESSURE: "节点 CPU 繁忙",
  WAITING_TURN: "等待调度",
  CHECKOUT_WRITE_LEASE_BUSY: "等待工作区空闲",
  CHECKOUT_LEASE_DRAINING: "等待工作区收尾",
  CHECKOUT_UNAVAILABLE: "工作区暂不可用",
});

const WAIT_REASON_EN: Record<string, string> = {
  GLOBAL_CAPACITY: "At task limit",
  NODE_CAPACITY: "Waiting for node slot",
  PROVIDER_CAPACITY: "Waiting for provider slot",
  PROJECT_CAPACITY: "Waiting for project slot",
  AGENT_RUNTIME_BUSY: "Runtime busy",
  NODE_CPU_PRESSURE: "Node CPU busy",
  WAITING_TURN: "Waiting for scheduling",
  CHECKOUT_WRITE_LEASE_BUSY: "Waiting for workspace",
  CHECKOUT_LEASE_DRAINING: "Waiting for workspace cleanup",
  CHECKOUT_UNAVAILABLE: "Workspace unavailable",
};

/** Who currently prevents a queued turn from starting (see Sessions.describeBlocker). */
export type QueueBlocker = {
  owner_kind: string;
  owner_id: string;
  checkout_id: string | null;
  lease_state: "active" | "draining" | null;
  drain_reason: string | null;
  since: string | null;
  session_status: string | null;
  conversation_id: string | null;
  conversation_title: string | null;
  needs_owner_reconcile: boolean;
};

export type QueueScheduling =
  | { state: string; reason?: string | null; blocker?: QueueBlocker | null }
  | null
  | undefined;

const BLOCKER_RUNNING = new Set(["accepted", "preparing", "running"]);

function shortTitle(title: string): string {
  const clean = title.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return clean.length > 24 ? clean.slice(0, 23) + "…" : clean;
}

/** Human elapsed time since an ISO timestamp, e.g. "3 分 12 秒" / "3m 12s". */
export function elapsedSince(iso: string | null | undefined, now = Date.now()): string | null {
  const started = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(started)) return null;
  const total = Math.max(0, Math.floor((now - started) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return agentT(`${hours} 小时 ${minutes % 60} 分`, `${hours}h ${minutes % 60}m`);
  }
  return minutes
    ? agentT(`${minutes} 分 ${seconds} 秒`, `${minutes}m ${seconds}s`)
    : agentT(`${seconds} 秒`, `${seconds}s`);
}

function blockerName(blocker: QueueBlocker): { zh: string; en: string } {
  if (blocker.conversation_title) {
    const title = shortTitle(blocker.conversation_title);
    return { zh: `「${title}」`, en: `"${title}"` };
  }
  return blocker.owner_kind === "session"
    ? { zh: "另一个会话", en: "another conversation" }
    : { zh: "另一项任务", en: "another task" };
}

/** Short queue label; names the blocking conversation when the backend reports one. */
export function queueWaitLabel(scheduling: QueueScheduling, fallback: string): string {
  const reason = scheduling?.reason ?? "";
  const base = WAIT_REASON[reason] ?? fallback;
  const blocker = scheduling?.blocker;
  if (!blocker) return base;
  const who = blockerName(blocker);
  if (reason === "CHECKOUT_WRITE_LEASE_BUSY")
    return agentT(`等待${who.zh}释放工作区`, `Waiting for ${who.en} to release the workspace`);
  if (reason === "CHECKOUT_LEASE_DRAINING")
    return blocker.needs_owner_reconcile
      ? agentT("工作区待你确认释放", "Workspace needs your confirmation")
      : agentT(`等待${who.zh}收尾`, `Waiting for ${who.en} to finish up`);
  if (reason === "AGENT_RUNTIME_BUSY")
    return agentT(`等待${who.zh}让出运行目录`, `Waiting for ${who.en} to free the runtime`);
  return base;
}

/** Always-English queue label for live spinner / status text widgets regardless of UI locale. */
export function queueWaitLabelEn(scheduling: QueueScheduling, fallback = "Waiting for resources"): string {
  const reason = scheduling?.reason ?? "";
  const base = WAIT_REASON_EN[reason] ?? fallback;
  const blocker = scheduling?.blocker;
  if (!blocker) return base;
  const who = blockerName(blocker);
  if (reason === "CHECKOUT_WRITE_LEASE_BUSY")
    return `Waiting for ${who.en} to release the workspace`;
  if (reason === "CHECKOUT_LEASE_DRAINING")
    return blocker.needs_owner_reconcile
      ? "Workspace needs your confirmation"
      : `Waiting for ${who.en} to finish up`;
  if (reason === "AGENT_RUNTIME_BUSY")
    return `Waiting for ${who.en} to free the runtime`;
  return base;
}

const WAIT_REASON_SHORT: Record<string, [string, string]> = {
  GLOBAL_CAPACITY: ["任务已满", "At task limit"],
  NODE_CAPACITY: ["等待节点空位", "Awaiting node"],
  PROVIDER_CAPACITY: ["同类已满", "Provider full"],
  PROJECT_CAPACITY: ["项目已满", "Project full"],
  AGENT_RUNTIME_BUSY: ["运行目录正忙", "Runtime busy"],
  NODE_CPU_PRESSURE: ["节点 CPU 繁忙", "Node CPU busy"],
  WAITING_TURN: ["等待调度", "Queued"],
  CHECKOUT_WRITE_LEASE_BUSY: ["工作区忙", "Workspace busy"],
  CHECKOUT_LEASE_DRAINING: ["等待收尾", "Cleanup pending"],
  CHECKOUT_UNAVAILABLE: ["工作区暂不可用", "No workspace"],
};

/** Narrow status-strip queue text: the reason only, never the blocking conversation title. */
export function queueShortLabel(scheduling: QueueScheduling): string {
  const reason = scheduling?.reason ?? "";
  if (reason === "CHECKOUT_LEASE_DRAINING" && scheduling?.blocker?.needs_owner_reconcile)
    return agentT("待确认释放", "Confirm release");
  const [zh, en] = WAIT_REASON_SHORT[reason] ?? ["等待资源", "Awaiting slot"];
  return agentT(zh, en);
}

export type QueueBlockerView = {
  detail: string;
  canStop: boolean;
  canReconcile: boolean;
};

/** Explanation and available actions for a queued turn that is blocked by known work. */
export function describeQueueBlocker(
  scheduling: QueueScheduling,
  now = Date.now(),
): QueueBlockerView | null {
  const blocker = scheduling?.state === "queued" ? scheduling.blocker : null;
  if (!blocker) return null;
  const reason = scheduling?.reason ?? "";
  const elapsed = elapsedSince(blocker.since, now);
  const ran = elapsed ? agentT(`（已占用 ${elapsed}）`, ` (held for ${elapsed})`) : "";
  const running = blocker.owner_kind === "session" && BLOCKER_RUNNING.has(blocker.session_status ?? "");
  const canReconcile = blocker.needs_owner_reconcile && !!blocker.checkout_id;
  let detail: string;
  if (canReconcile) {
    detail = agentT(
      "占用工作区的会话执行结果未确认，可能仍有进程在写文件。确认它已经停止后，可以手动释放工作区。",
      "The conversation holding this workspace has an unconfirmed outcome and may still be writing files. Release the workspace once you have confirmed it stopped.",
    );
  } else if (reason === "CHECKOUT_LEASE_DRAINING") {
    detail = agentT(
      `对方这一轮已结束，正在等它启动的命令收尾${ran}，完成后自动开始。`,
      `That turn has ended; waiting for the commands it started to finish${ran}. Starts automatically afterwards.`,
    );
  } else if (reason === "AGENT_RUNTIME_BUSY") {
    detail = agentT(
      `同一运行目录同时只能运行一轮${ran}，对方结束后自动开始。`,
      `Only one turn can use the same runtime directory at a time${ran}. Starts automatically when it ends.`,
    );
  } else {
    detail = agentT(
      `同一个工作区同时只允许一个会话写入${ran}，对方这一轮结束后自动开始。`,
      `Only one conversation can write to a workspace at a time${ran}. Starts automatically when that turn ends.`,
    );
  }
  return { detail, canStop: running && !canReconcile, canReconcile };
}

export function describeWaitReason(
  ticket: QueuedTicket,
  schedule: Scheduling | undefined,
): { label: string; detail: string; canAdjustLimit: boolean } {
  const limit = schedule?.max_active_tasks ?? schedule?.policy?.global_limit ?? null;
  const legacy = schedule?.legacy_constraints ?? null;
  if (ticket.reason === "GLOBAL_CAPACITY") {
    return {
      label: agentT("已达到任务上限", "Task limit reached"),
      detail:
        limit !== null
          ? agentT(
              `已达到你设置的 ${limit} 个任务上限`,
              `Reached your limit of ${limit} concurrent tasks`,
            )
          : agentT("已达到当前工作台并发上限", "Reached the workbench concurrency limit"),
      canAdjustLimit: true,
    };
  }
  if (ticket.reason === "NODE_CPU_PRESSURE") {
    return {
      label: agentT("节点 CPU 繁忙", "Node CPU busy"),
      detail: agentT(
        "此节点 CPU 繁忙，恢复后自动开始",
        "Node CPU is busy; starts automatically once load drops",
      ),
      canAdjustLimit: false,
    };
  }
  if (ticket.reason === "AGENT_RUNTIME_BUSY") {
    return {
      label: agentT("运行目录正忙", "Runtime busy"),
      detail: agentT(
        "同一运行目录或 DSH Home 已有任务运行中，结束后自动开始",
        "Same runtime directory or DSH home is busy; starts automatically when free",
      ),
      canAdjustLimit: false,
    };
  }
  if (ticket.reason === "CHECKOUT_WRITE_LEASE_BUSY" || ticket.reason === "CHECKOUT_LEASE_DRAINING") {
    const draining = ticket.reason === "CHECKOUT_LEASE_DRAINING";
    return {
      label: draining
        ? agentT("等待工作区收尾", "Waiting for workspace cleanup")
        : agentT("等待工作区空闲", "Waiting for workspace"),
      detail: draining
        ? agentT(
            "上一位写入者已结束，正在等待其命令收尾后释放工作区",
            "The previous writer ended; waiting for its commands to finish before releasing the workspace",
          )
        : agentT(
            "同一工作区同时只允许一个会话写入，对方这一轮结束后自动开始",
            "Only one conversation can write to a workspace at a time; starts when that turn ends",
          ),
      canAdjustLimit: false,
    };
  }
  if (ticket.reason === "PROJECT_CAPACITY") {
    return {
      label: agentT("受旧项目限制", "Legacy project limit"),
      detail:
        legacy?.project_limit !== undefined
          ? agentT(
              `受迁移的旧单项目上限（${legacy.project_limit}）约束`,
              `Constrained by migrated per-project limit (${legacy.project_limit})`,
            )
          : agentT("受迁移的旧单项目限制约束", "Constrained by migrated per-project limit"),
      canAdjustLimit: true,
    };
  }
  if (ticket.reason === "PROVIDER_CAPACITY") {
    return {
      label: agentT("受旧同类限制", "Legacy Agent-type limit"),
      detail:
        legacy?.provider_limit !== undefined
          ? agentT(
              `受迁移的旧同类 Agent 上限（${legacy.provider_limit}）约束`,
              `Constrained by migrated per-Agent-type limit (${legacy.provider_limit})`,
            )
          : agentT("受迁移的旧同类 Agent 限制约束", "Constrained by migrated per-Agent-type limit"),
      canAdjustLimit: true,
    };
  }
  if (ticket.reason === "NODE_CAPACITY") {
    if (ticket.constraint_source === "legacy_node_limit") {
      return {
        label: agentT("受旧单节点限制", "Legacy node limit"),
        detail:
          legacy?.node_limit !== undefined
            ? agentT(
                `受迁移的旧单节点上限（${legacy.node_limit}）约束`,
                `Constrained by migrated per-node limit (${legacy.node_limit})`,
              )
            : agentT("受迁移的旧单节点限制约束", "Constrained by migrated per-node limit"),
        canAdjustLimit: true,
      };
    }
    return {
      label: agentT("等待节点空位", "Waiting for node slot"),
      detail: agentT(
        "此节点正按负载自动调度，空位释放或负载允许后自动开始",
        "Scheduled automatically by node load; starts when a slot opens or load allows",
      ),
      canAdjustLimit: false,
    };
  }
  return {
    label: WAIT_REASON[ticket.reason] ?? agentT("等待调度", "Waiting for scheduling"),
    detail: agentT("正在等待调度分配", "Waiting for scheduler turn"),
    canAdjustLimit: false,
  };
}

export function legacyConstraintsSummary(
  constraints: Scheduling["legacy_constraints"] | undefined,
): string | null {
  if (!constraints) return null;
  const parts: string[] = [];
  if (constraints.node_limit !== undefined) {
    parts.push(agentT(`单节点 ${constraints.node_limit}`, `Per node ${constraints.node_limit}`));
  }
  if (constraints.provider_limit !== undefined) {
    parts.push(
      agentT(
        `每节点同类 Agent ${constraints.provider_limit}`,
        `Per Agent type ${constraints.provider_limit}`,
      ),
    );
  }
  if (constraints.project_limit !== undefined) {
    parts.push(agentT(`单项目 ${constraints.project_limit}`, `Per project ${constraints.project_limit}`));
  }
  return parts.length ? parts.join(" · ") : null;
}

export function legacyPoolLimitsSummary(
  limits: NodePool["legacy_limits"] | undefined,
): string | null {
  if (!limits) return null;
  const parts: string[] = [];
  if (limits.max_connections !== undefined) {
    parts.push(agentT(`最多 SSH 连接 ${limits.max_connections}`, `Max SSH connections ${limits.max_connections}`));
  }
  if (limits.channels_per_connection !== undefined) {
    parts.push(
      agentT(
        `单连接通道 ${limits.channels_per_connection}`,
        `Channels per connection ${limits.channels_per_connection}`,
      ),
    );
  }
  return parts.length ? parts.join(" · ") : null;
}

export function groupServers(nodes: Data<"nodes.list">): Server[] {
  return [
    {
      id: "local",
      name: agentT("本机", "This computer"),
      address: agentT("本机执行", "Local execution"),
      node: null,
    },
    ...nodes.map((node) => ({
      id: node.id,
      name: node.name,
      address: node.host + ":" + node.port,
      node,
    })),
  ];
}

export function serverTickets<T extends { node_id: string }>(server: Server, tickets: T[]): T[] {
  return tickets.filter((ticket) => ticket.node_id === server.id);
}
