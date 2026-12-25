import { t as agentT, useLocale } from "./lib-i18n.ts";
import { useState } from "react";
import { mutate, read, type Data } from "./lib-api.ts";
import { useCapabilities } from "./lib-caps.ts";
import { useCoalesced, useResource, href } from "./lib-hooks.ts";
import { useOnChange, useVisiblePoll } from "./lib-hooks2.ts";
import { ago } from "./lib-format.ts";
import { providerLabel, type Tone } from "./lib-labels.ts";
import {
  describeWaitReason,
  groupServers,
  legacyConstraintsSummary,
  legacyPoolLimitsSummary,
  serverTickets,
  type ActiveTicket,
  type NodePool,
  type QueuedTicket,
  type Server,
  type Ticket,
} from "./lib-connections.ts";
import {
  Button,
  Dialog,
  ErrorNote,
  Field,
  Loading,
  Pill,
  useAction,
} from "./ui-kit.tsx";
import { Icon } from "./ui-icons.tsx";
import { useApp } from "./view-shell.tsx";
import { useSystemTick } from "./lib-store.ts";

type DotState = "local" | "live" | "active" | "wait" | "bad" | "unknown" | "idle";

function toneToDot(serverId: string, tone: Tone): DotState {
  if (serverId === "local") return "local";
  if (tone === "ended") return "live";
  if (tone === "active") return "active";
  if (tone === "wait") return "wait";
  if (tone === "bad") return "bad";
  if (tone === "unknown") return "unknown";
  return "idle";
}

export function ConnectionsView() {
  useLocale();
  const { projects, project, systemTick: appSystemTick, go } = useApp();
  const systemTick = useSystemTick(appSystemTick);
  const caps = useCapabilities();
  const hostSupportsAuto = caps.data
    ? (caps.data.features as Record<string, unknown> | undefined)
        ?.automatic_execution_scheduling === true
    : null;

  const nodes = useResource("connection-nodes", (signal) =>
    read("nodes.list", {}, signal),
  );
  const profiles = useResource("connection-profiles", (signal) =>
    read("agent_profiles.list", {}, signal),
  );
  const schedule = useResource("connection-schedule", (signal) =>
    read("scheduler.status", {}, signal),
  );

  const [selected, setSelected] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  const servers = groupServers(nodes.data ?? []);
  const remoteServers = servers.filter((server) => server.id !== "local");
  const current =
    servers.find((server) => server.id === selected) ??
    servers.find((server) => server.id !== "local") ??
    servers[0];

  // Read-only SSH pool diagnostics: 0 requests while collapsed, at most 1 when expanded on a remote node.
  const poolKey =
    diagnosticsOpen && current.id !== "local"
      ? "connection-node-pool:" + current.id
      : null;
  const poolDetail = useResource<NodePool>(poolKey, (signal) =>
    read("nodes.pool.get", { node_id: current.id }, signal),
  );

  const reload = useCoalesced(() => {
    nodes.reload();
    schedule.reload();
    poolDetail.reload();
  }, 600);
  useOnChange(() => {
    nodes.reload();
    profiles.reload();
  }, [systemTick]);
  useVisiblePoll(reload, 5000);

  const active = schedule.data
    ? serverTickets(current, schedule.data.active)
    : [];
  const queued = schedule.data
    ? serverTickets(current, schedule.data.queued)
    : [];
  const action = useAction();

  const stale = !!(
    nodes.error ||
    schedule.error ||
    (diagnosticsOpen && current.id !== "local" && poolDetail.error)
  );

  const isManuallyStopped = (server: Server) =>
    !!server.node?.manually_stopped ||
    server.node?.lifecycle?.state === "stopped";
  const isConnected = (server: Server) =>
    !!server.node?.connected || server.node?.lifecycle?.state === "connected";
  const connectedRemoteCount = remoteServers.filter((server) =>
    isConnected(server),
  ).length;

  const status = (server: Server): [string, Tone] => {
    if (server.id === "local")
      return [agentT("本机", "This computer"), "muted"];
    if (server.node?.lifecycle?.state === "unknown")
      return [agentT("状态未确认", "Status unconfirmed"), "unknown"];
    if (isManuallyStopped(server))
      return [agentT("已手动断开", "Manually stopped"), "muted"];
    if (server.node?.lifecycle?.state === "connecting")
      return [agentT("连接中", "Connecting"), "wait"];
    if (isConnected(server)) return [agentT("已连接", "Connected"), "ended"];
    return [agentT("按需连接", "Connect on demand"), "muted"];
  };

  const tasks: Array<
    { ticket: ActiveTicket; waiting: false } | { ticket: QueuedTicket; waiting: true }
  > = [
    ...active.map((ticket) => ({ ticket, waiting: false as const })),
    ...queued.map((ticket) => ({ ticket, waiting: true as const })),
  ];

  const projectName = (id: string) =>
    projects.find((item) => item.id === id)?.name ?? id;
  const agentName = (ticket: Ticket) =>
    profiles.data?.find((profile) => profile.id === ticket.runtime)?.name ??
    providerLabel[ticket.provider] ??
    ticket.provider;

  const [currentLabel, currentTone] = status(current);
  const projectCount = schedule.data
    ? new Set([...active, ...queued].map((ticket) => ticket.project_id)).size
    : "—";

  const activeTotal = schedule.data?.active.length ?? 0;
  const queuedTotal = schedule.data?.queued.length ?? 0;
  const userLimit =
    schedule.data?.max_active_tasks !== undefined
      ? schedule.data.max_active_tasks
      : null;
  const draining =
    schedule.data?.draining ?? (userLimit !== null && activeTotal > userLimit);
  const legacySummary = legacyConstraintsSummary(
    schedule.data?.legacy_constraints,
  );
  const currentNodeSchedule = schedule.data?.nodes?.find(
    (entry) => entry.node_id === current.id,
  );
  const showStatusStrip =
    draining ||
    userLimit !== null ||
    !!legacySummary ||
    hostSupportsAuto === false;

  const summaryLine =
    nodes.data && schedule.data
      ? agentT(
          `${connectedRemoteCount} 台远端节点在线 · ${activeTotal} 个任务运行中 · ${queuedTotal} 个等待`,
          `${connectedRemoteCount} remote nodes online · ${activeTotal} tasks running · ${queuedTotal} waiting`,
        )
      : agentT("自动调度运行中", "Automatic scheduling active");

  return (
    <div className="page connection-page master-detail-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">
            {agentT("连接与调度", "Connections & scheduling")}
          </h1>
          <p className="lede">{summaryLine}</p>
        </div>
        <div className="connection-head-actions">
          <Button
            variant="quiet"
            icon="manage"
            disabled={
              hostSupportsAuto === false || !schedule.data || !!schedule.error
            }
            onClick={() => setAdvancedOpen(true)}
          >
            {agentT("高级设置", "Advanced settings")}
          </Button>
          <Button variant="quiet" icon="refresh" onClick={reload}>
            {agentT("刷新", "Refresh")}
          </Button>
        </div>
      </header>
      <ErrorNote
        error={nodes.error}
        onRetry={nodes.reload}
        title={agentT("节点读取失败", "Failed to read nodes")}
      />
      <ErrorNote
        error={schedule.error}
        onRetry={schedule.reload}
        title={agentT("调度状态读取失败", "Failed to read scheduler status")}
      />
      {stale && (
        <div className="connection-stale" role="status">
          {agentT("部分状态未更新", "Some statuses are out of date")}
        </div>
      )}
      {hostSupportsAuto === false && (
        <div className="connection-notice" role="status">
          <span>
            {agentT(
              "当前连接的 Host 版本较旧，暂不支持自动调度上限设置；请升级 Host。",
              "The connected Host is an older version that does not support automatic scheduling limit settings; upgrade the Host.",
            )}
          </span>
        </div>
      )}
      <section
        className="connection-scheduler-card"
        aria-label={agentT("工作台状态", "Workbench status")}
      >
        <div className="connection-metrics">
          <div>
            <span>{agentT("运行中任务", "Active tasks")}</span>
            <b>
              {schedule.data ? activeTotal : "—"}
              {schedule.data && userLimit !== null && (
                <small>{" / " + userLimit}</small>
              )}
            </b>
          </div>
          <div>
            <span>{agentT("等待中", "Waiting")}</span>
            <b data-queued={queuedTotal > 0 ? "1" : "0"}>
              {schedule.data ? queuedTotal : "—"}
            </b>
          </div>
          <div>
            <span>{agentT("远端节点", "Remote nodes")}</span>
            <b>
              {nodes.data ? remoteServers.length : "—"}
              {nodes.data && remoteServers.length > 0 && (
                <small>
                  {" · " +
                    connectedRemoteCount +
                    " " +
                    agentT("在线", "online")}
                </small>
              )}
            </b>
          </div>
        </div>
        {showStatusStrip && (
          <div className="connection-policy-bar">
            <div className="connection-policy-items">
              {draining && userLimit !== null ? (
                <span className="connection-drain-note" role="status">
                  {agentT(
                    `${activeTotal} 个运行中，上限已调为 ${userLimit}，现有任务将自然完成`,
                    `${activeTotal} running; limit lowered to ${userLimit}, active tasks will finish naturally`,
                  )}
                </span>
              ) : userLimit !== null ? (
                <span>
                  {agentT("任务上限", "Task limit")}{" "}
                  <b>{userLimit}</b>
                </span>
              ) : null}
              {legacySummary && (
                <>
                  {(draining || userLimit !== null) && (
                    <span className="connection-dot" aria-hidden="true">
                      ·
                    </span>
                  )}
                  <span>
                    {agentT("保留的旧范围限制：", "Legacy scope limits: ")}
                    <b>{legacySummary}</b>
                  </span>
                </>
              )}
              {hostSupportsAuto === false && !draining && userLimit === null && !legacySummary && (
                <span className="muted">
                  {agentT("需要升级 Host 以启用自动调度上限设置", "Upgrade Host to configure automatic scheduling")}
                </span>
              )}
            </div>
            {hostSupportsAuto !== false && schedule.data && (
              <Button
                small
                variant="quiet"
                disabled={!!schedule.error}
                onClick={() => setAdvancedOpen(true)}
              >
                {agentT("调整设置", "Adjust settings")}
              </Button>
            )}
          </div>
        )}
      </section>
      {!nodes.data && nodes.loading ? (
        <Loading label={agentT("读取节点", "Load nodes")} />
      ) : (
        <div className="connection-layout">
          <aside
            className="connection-node-list"
            aria-label={agentT("执行节点", "Execution node")}
          >
            <div className="connection-section-title connection-list-head">
              <h2 className="h3">{agentT("执行节点", "Execution node")}</h2>
              <Button
                small
                variant="quiet"
                onClick={() => go({ view: "nodes", item: null })}
              >
                {agentT("管理节点", "Manage nodes")}
              </Button>
            </div>
            <div className="connection-node-items">
              {servers.map((server) => {
                const [label, tone] = status(server);
                const dot = toneToDot(server.id, tone);
                const activeCount = schedule.data
                  ? serverTickets(server, schedule.data.active).length
                  : 0;
                const queuedCount = schedule.data
                  ? serverTickets(server, schedule.data.queued).length
                  : 0;
                return (
                  <button
                    type="button"
                    className="connection-node"
                    key={server.id}
                    aria-pressed={server.id === current.id}
                    onClick={() => setSelected(server.id)}
                  >
                    <span className="connection-node-top">
                      <span
                        className="connection-status-dot"
                        data-state={dot}
                        aria-hidden="true"
                      />
                      <b className="connection-node-name">{server.name}</b>
                      <span
                        className="connection-node-state"
                        data-state={dot}
                      >
                        {label}
                      </span>
                    </span>
                    <span className="connection-node-sub">
                      <span className="connection-node-address">
                        {server.address}
                      </span>
                      <span className="connection-node-counts">
                        {schedule.data ? (
                          <>
                            {activeCount} {agentT("运行中", "Running")}
                            <span aria-hidden="true">·</span>
                            {queuedCount} {agentT("等待", "Waiting")}
                          </>
                        ) : (
                          "—"
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>
          <section
            className="connection-node-detail"
            aria-label={current.name}
          >
            <div className="connection-detail-head">
              <div className="connection-detail-identity">
                <div className="connection-detail-title">
                  <h2 className="h2">{current.name}</h2>
                  <Pill tone={currentTone}>{currentLabel}</Pill>
                </div>
                <div className="connection-detail-meta">
                  <span className="mono">{current.address}</span>
                  <span className="connection-dot" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    <b>{projectCount}</b>{" "}
                    {agentT("活跃项目", "Active projects")}
                  </span>
                  {currentNodeSchedule && (active.length > 0 || queued.length > 0) && (
                    <>
                      <span className="connection-dot" aria-hidden="true">
                        ·
                      </span>
                      <span>
                        {agentT("自动窗口", "Auto window")}{" "}
                        <b>{currentNodeSchedule.window}</b>
                      </span>
                      {currentNodeSchedule.cpu_percent !== null &&
                        !currentNodeSchedule.sample_stale && (
                          <>
                            <span className="connection-dot" aria-hidden="true">
                              ·
                            </span>
                            <span>
                              CPU{" "}
                              <b>
                                {Math.round(currentNodeSchedule.cpu_percent)}%
                              </b>
                            </span>
                          </>
                        )}
                    </>
                  )}
                </div>
              </div>
              <div className="connection-detail-actions">
                {isManuallyStopped(current) && (
                  <Button
                    small
                    disabled={!!action.busy}
                    busy={action.busy === "resume"}
                    onClick={() =>
                      void action
                        .run(
                          "resume",
                          () =>
                            mutate(
                              "nodes.connect",
                              { node_id: current.id },
                              agentT("恢复节点连接", "Reconnect node"),
                            ),
                          agentT("已连接", "Connected"),
                        )
                        .then(reload)
                    }
                  >
                    {agentT("恢复连接", "Reconnect")}
                  </Button>
                )}
                {current.node && (
                  <Button
                    small
                    variant="quiet"
                    onClick={() => go({ view: "nodes", item: current.id })}
                  >
                    {agentT("节点设置", "Node settings")}
                  </Button>
                )}
              </div>
            </div>
            {action.error && (
              <div className="connection-detail-error">
                <ErrorNote error={action.error} />
              </div>
            )}
            <div className="connection-detail-section">
              <div className="connection-section-title">
                <h3 className="h3">{agentT("运行与等待任务", "Running & waiting tasks")}</h3>
                <span className="connection-section-meta">
                  {tasks.length
                    ? tasks.length + agentT(" 个", " items")
                    : agentT("空闲", "Idle")}
                </span>
              </div>
              {!schedule.data && schedule.loading ? (
                <Loading label={agentT("读取任务", "Load tasks")} />
              ) : !schedule.data ? (
                <div className="connection-empty-row">
                  <span className="connection-empty-text">
                    {agentT(
                      "暂时无法读取调度状态。",
                      "Scheduler status temporarily unavailable.",
                    )}
                  </span>
                </div>
              ) : !tasks.length ? (
                <div className="connection-empty-row">
                  <span className="connection-empty-text">
                    <Icon name="terminal" size={16} />
                    <span>
                      {agentT(
                        "此节点当前没有运行中或等待中的任务。",
                        "No running or waiting tasks on this node.",
                      )}
                    </span>
                  </span>
                  {project && (
                    <a
                      className="btn sm quiet"
                      href={href({
                        project: project.id,
                        view: "sessions",
                        item: null,
                      })}
                    >
                      {agentT("前往会话", "Go to sessions")}
                    </a>
                  )}
                </div>
              ) : (
                <div className="connection-tickets">
                  {tasks.map((entry) => {
                    const { ticket, waiting } = entry;
                    const waitInfo = waiting
                      ? describeWaitReason(entry.ticket, schedule.data)
                      : null;
                    return (
                      <div className="connection-ticket" key={ticket.id}>
                        <div className="connection-ticket-agent">
                          <b>{agentName(ticket)}</b>
                          <span>{projectName(ticket.project_id)}</span>
                          {waitInfo && (
                            <span className="connection-ticket-reason">
                              {waitInfo.detail}
                              {waitInfo.canAdjustLimit &&
                                hostSupportsAuto !== false && (
                                  <button
                                    type="button"
                                    className="connection-inline-link"
                                    onClick={() => setAdvancedOpen(true)}
                                  >
                                    {agentT("前往高级设置", "Open advanced settings")}
                                  </button>
                                )}
                            </span>
                          )}
                        </div>
                        <div className="connection-ticket-state">
                          <Pill tone={waiting ? "wait" : "active"}>
                            {waitInfo
                              ? waitInfo.label
                              : agentT("运行中", "Running")}
                          </Pill>
                          <time dateTime={ticket.since}>
                            {waiting
                              ? agentT("已等待 ", "Waiting ")
                              : agentT("开始于 ", "Started ")}
                            {ago(ticket.since)}
                          </time>
                        </div>
                        <a
                          className="btn sm quiet"
                          href={href({
                            project: ticket.project_id,
                            view: "executions",
                            item: ticket.id,
                          })}
                        >
                          {agentT("查看", "View")}
                        </a>
                        <Button
                          small
                          variant="quiet"
                          disabled={!!action.busy || !!schedule.error}
                          busy={action.busy === ticket.id}
                          onClick={() => {
                            void action
                              .run(
                                ticket.id,
                                () =>
                                  mutate(
                                    "sessions.cancel",
                                    { session_id: ticket.id },
                                    agentT("取消会话", "Cancel session"),
                                  ),
                                agentT("已取消", "Cancelled"),
                              )
                              .then(reload);
                          }}
                        >
                          {waiting
                            ? agentT("取消", "Cancel")
                            : agentT("停止", "Stop")}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="connection-detail-section connection-pool-section">
              <div className="connection-section-title">
                <h3 className="h3">
                  {agentT("连接诊断", "Connection diagnostics")}
                </h3>
                {current.id !== "local" && (
                  <Button
                    small
                    variant="quiet"
                    aria-expanded={diagnosticsOpen}
                    onClick={() => setDiagnosticsOpen((open) => !open)}
                  >
                    {diagnosticsOpen
                      ? agentT("收起诊断", "Hide diagnostics")
                      : agentT("展开诊断", "Show diagnostics")}
                  </Button>
                )}
              </div>
              {current.id === "local" ? (
                <div className="connection-pool-note">
                  {agentT(
                    "本机执行直接启动本地进程，无需建立 SSH 连接池。",
                    "Local execution runs directly on this computer without an SSH connection pool.",
                  )}
                </div>
              ) : !diagnosticsOpen ? (
                <div className="connection-pool-note">
                  {agentT(
                    "按需查看该节点的 SSH 连接、通道、等待与最近错误。SSH 连接池由系统自动管理。",
                    "Expand to inspect SSH connections, channels, queued waits, and recent errors on demand. SSH pooling is managed automatically.",
                  )}
                </div>
              ) : (
                <div className="connection-pool-list">
                  <ErrorNote
                    error={poolDetail.error}
                    onRetry={poolDetail.reload}
                    title={agentT(
                      "连接诊断读取失败",
                      "Failed to read connection diagnostics",
                    )}
                  />
                  {!poolDetail.data && poolDetail.loading && (
                    <div className="connection-pool-note">
                      {agentT(
                        "正在读取连接诊断…",
                        "Reading connection diagnostics…",
                      )}
                    </div>
                  )}
                  {poolDetail.data && (
                    <DiagnosticsPanel
                      pool={poolDetail.data}
                      busy={action.busy === "clear-pool-legacy"}
                      onClearLegacy={
                        poolDetail.data.legacy_limits ||
                        poolDetail.data.role_conflict
                          ? () =>
                              void action
                                .run(
                                  "clear-pool-legacy",
                                  () =>
                                    mutate(
                                      "nodes.pool.clear_legacy_limits",
                                      {
                                        node_id: poolDetail.data!.node_id,
                                        expected_revision:
                                          poolDetail.data!.revision,
                                      },
                                      agentT(
                                        "清除继承的连接池限制",
                                        "Clear inherited SSH pool limits",
                                      ),
                                    ),
                                  agentT("已恢复自动连接池", "Automatic SSH pool restored"),
                                )
                                .then(reload)
                          : undefined
                      }
                    />
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      {advancedOpen && schedule.data && (
        <AdvancedSettingsDialog
          value={schedule.data}
          hostSupportsAuto={hostSupportsAuto !== false}
          onClose={() => setAdvancedOpen(false)}
          onDone={() => {
            setAdvancedOpen(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

function DiagnosticsPanel({
  pool,
  busy,
  onClearLegacy,
}: {
  pool: NodePool;
  busy: boolean;
  onClearLegacy?: () => void;
}) {
  useLocale();
  const legacySummary = legacyPoolLimitsSummary(pool.legacy_limits);
  return (
    <div className="connection-diagnostics-body">
      <div className="connection-pool-row">
        <div className="connection-pool-meta">
          <b>{agentT("SSH 连接池（自动管理）", "SSH connection pool (automatic)")}</b>
          <span>
            {agentT("活跃通道按需复用，空闲连接自动回收", "Channels are reused on demand and idle connections retire automatically")}
            {pool.opening > 0
              ? " · " + agentT(`建连中 ${pool.opening}`, `Opening ${pool.opening}`)
              : ""}
          </span>
        </div>
        <div className="connection-pool-stats">
          <span className="connection-pool-stat">
            <em>{agentT("连接", "Conn")}</em>
            <b>
              {pool.connections}
              <small> / {pool.policy.max_connections}</small>
            </b>
          </span>
          <span className="connection-pool-stat">
            <em>{agentT("通道", "Channels")}</em>
            <b>{pool.active_channels}</b>
          </span>
          <span
            className="connection-pool-stat"
            data-queued={pool.queued > 0 ? "1" : "0"}
          >
            <em>{agentT("等待", "Waiting")}</em>
            <b>{pool.queued}</b>
          </span>
        </div>
      </div>
      <div className="connection-diagnostics-error-row">
        <span>{agentT("最近错误", "Last error")}</span>
        {pool.last_error ? (
          <span className="connection-diagnostics-error-text">
            <b>{pool.last_error.code}</b>: {pool.last_error.message}{" "}
            <time dateTime={pool.last_error.at}>({ago(pool.last_error.at)})</time>
          </span>
        ) : (
          <span className="muted">{agentT("无", "None")}</span>
        )}
      </div>
      {(pool.role_conflict || legacySummary) && (
        <div className="connection-legacy-box">
          <div className="connection-legacy-copy">
            {pool.role_conflict && (
              <p className="connection-legacy-warning">
                {agentT(
                  "当前继承的连接数上限为 1，与云端控制通道／工具数据通道分离需求冲突，可能导致任务无法启动。",
                  "The inherited 1-connection pool limit conflicts with separate cloud control and tool data channels.",
                )}
              </p>
            )}
            {legacySummary && (
              <p className="muted">
                {agentT("继承的旧连接池限制：", "Inherited legacy pool limits: ")}
                <b>{legacySummary}</b>
              </p>
            )}
          </div>
          {onClearLegacy && (
            <Button small variant="quiet" busy={busy} disabled={busy} onClick={onClearLegacy}>
              {agentT("清除继承的连接池限制", "Clear inherited pool limits")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function AdvancedSettingsDialog({
  value,
  hostSupportsAuto,
  onClose,
  onDone,
}: {
  value: Data<"scheduler.status">;
  hostSupportsAuto: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  useLocale();
  const initialLimit =
    value.max_active_tasks !== undefined ? value.max_active_tasks : null;
  const [limitText, setLimitText] = useState(
    initialLimit === null ? "" : String(initialLimit),
  );
  const [revision, setRevision] = useState(value.revision);
  const [legacyConstraints, setLegacyConstraints] = useState(
    value.legacy_constraints ?? null,
  );
  const action = useAction();

  const trimmed = limitText.trim();
  const parsedLimit =
    trimmed === ""
      ? null
      : /^\d+$/.test(trimmed)
        ? Number.parseInt(trimmed, 10)
        : NaN;
  const valid =
    hostSupportsAuto &&
    (parsedLimit === null ||
      (Number.isInteger(parsedLimit) && parsedLimit >= 1));
  const legacySummary = legacyConstraintsSummary(legacyConstraints);

  const save = () =>
    valid &&
    void action
      .run(
        "save",
        () =>
          mutate(
            "scheduler.limit.set",
            {
              expected_revision: revision,
              max_active_tasks: parsedLimit,
            },
            agentT("更新任务上限", "Update max active tasks"),
          ),
        agentT("已保存", "Saved"),
      )
      .then((result) => result && onDone());

  const clearLegacy = () =>
    void action
      .run(
        "clear-legacy",
        () =>
          mutate(
            "scheduler.limit.set",
            {
              expected_revision: revision,
              clear_legacy_constraints: true,
            },
            agentT("移除旧范围限制", "Remove legacy scope limits"),
          ),
        agentT("已移除旧范围限制", "Legacy scope limits removed"),
      )
      .then((result) => {
        if (!result) return;
        setRevision(result.revision);
        setLegacyConstraints(result.legacy_constraints ?? null);
      });

  return (
    <Dialog
      open
      title={agentT("高级设置", "Advanced settings")}
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {agentT("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={!valid || !!action.error?.uncertain}
            busy={action.busy === "save"}
          >
            {agentT("保存", "Save")}
          </Button>
        </>
      }
    >
      <ErrorNote error={action.error} />
      {!hostSupportsAuto ? (
        <p className="muted">
          {agentT(
            "当前 Host 版本较旧，不支持自动调度上限设置；请升级 Host。",
            "The connected Host version does not support automatic scheduling limit settings; upgrade the Host.",
          )}
        </p>
      ) : (
        <>
          <Field
            label={agentT(
              "最多同时运行的任务数（可选）",
              "Max concurrent tasks (optional)",
            )}
          >
            <div className="connection-limit-input-row">
              <input
                className="input"
                type="number"
                min={1}
                step={1}
                placeholder={agentT("不设上限（自动调度）", "Unlimited (automatic)")}
                value={limitText}
                onChange={(event) => setLimitText(event.target.value)}
              />
              {trimmed !== "" && (
                <Button
                  small
                  variant="quiet"
                  type="button"
                  onClick={() => setLimitText("")}
                >
                  {agentT("清除上限", "Clear limit")}
                </Button>
              )}
            </div>
          </Field>
          {trimmed !== "" && !valid && (
            <span className="err">
              {agentT(
                "请输入大于或等于 1 的整数，或留空表示不设上限。",
                "Enter an integer of 1 or greater, or leave blank for unlimited.",
              )}
            </span>
          )}
          <p className="muted">
            {agentT(
              "默认不设上限，适用于本机和所有节点，Crossnode 会按负载自动调整。降低上限时，运行中的任务会自然完成。",
              "Unlimited by default. Applies across this computer and all remote nodes; Crossnode adjusts concurrency automatically based on load. Lowering the limit lets active tasks finish naturally.",
            )}
          </p>
          {legacySummary && (
            <div className="connection-legacy-box">
              <div className="connection-legacy-copy">
                <p className="muted">
                  {agentT(
                    "升级保留的旧范围限制：",
                    "Migrated legacy scope limits: ",
                  )}
                  <b>{legacySummary}</b>
                </p>
              </div>
              <Button
                small
                variant="quiet"
                type="button"
                busy={action.busy === "clear-legacy"}
                disabled={!!action.busy}
                onClick={clearLegacy}
              >
                {agentT("移除旧范围限制", "Remove legacy scope limits")}
              </Button>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
