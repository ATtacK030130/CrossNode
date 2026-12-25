import { t as agentT, useLocale, getLocale } from './lib-i18n.ts';
import { agentLabels } from './lib-agent-localization.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { href, useResource } from "./lib-hooks.ts";
import { useOnChange } from "./lib-hooks2.ts";
import { read, toApiError, type ApiError, type Data } from "./lib-api.ts";
import { responsibilityLabel } from "./lib-squads.ts";
import { jobStatus, presenceLabel, presenceReason } from "./lib-labels.ts";
import { Avatar } from "./ui-avatar.tsx";
import { Markdown } from "./ui-markdown.tsx";
import { Button, ErrorNote, Pill, Tabs } from "./ui-kit.tsx";
import "./styles-member-detail.css";

type RunMember = Data<"squads.runs.get">["members"][number];
type RosterMember = Data<"teams.get">["roster"][number];
type Job = Data<"teams.jobs">[number];
type Report = Data<"teams.reports">[number];
type Message = Data<"teams.messages">[number];
const pageSize = 60;
const internalTitles: Record<string, string> = agentLabels({
  "Plan the team task": "安排本轮分工",
  "Review completed team work": "汇总与复核本轮工作",
  "Respond to user message": "处理补充信息",
});
const formatTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(getLocale(), {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(date);
};

export interface MemberDetailProps {
  open: boolean;
  onClose: () => void;
  member: RunMember | null;
  profile: Data<"agent_profiles.list">[number] | null | undefined;
  rosterMember?: RosterMember;
  roster?: RosterMember[];
  jobs: Job[];
  reports: Report[];
  bound: boolean;
  projectId: string;
  teamId: string;
  currentSupervisor: string;
  teamRevision?: number;
  teamStatus?: string;
  canOperate?: boolean;
  refreshKey?: number;
  resetKey?: number;
  onChange?: () => void;
}

/** All user instructions are sent through the main supervisor chat. */
export function MemberDetail({open, onClose, member, profile, rosterMember, roster = [], jobs, reports,
  bound, projectId, teamId, currentSupervisor, teamRevision, refreshKey, resetKey}: MemberDetailProps) {
  useLocale();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prependHeight = useRef<number | null>(null);
  const request = useRef<AbortController | null>(null);
  const [tab, setTab] = useState("work");
  const [history, setHistory] = useState<{key: string; rows: Message[]; older: boolean}>({key: "", rows: [], older: false});
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<ApiError>();
  const memberId = member?.member_id ?? "";
  const key = teamId + ":" + memberId + ":" + (resetKey ?? 0);
  const currentKey = useRef(key);
  currentKey.current = key;
  const enabled = open && bound && !!teamId && !!memberId;
  const hasMember = !!member;
  const messages = useResource(enabled ? "member-observation:" + key : null, (signal) =>
    read("teams.messages", {team_id: teamId, member_id: memberId, latest: true, limit: pageSize}, signal));
  useOnChange(() => { if (enabled) messages.reload(); }, [refreshKey, teamRevision]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !hasMember || !dialog) return;
    const opener = document.activeElement;
    dialog.dataset.keyboard = opener instanceof HTMLElement && opener.matches(":focus-visible") ? "true" : "false";
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus({preventScroll: true});
    return () => {
      if (dialog.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll: true});
    };
  }, [open, hasMember]);
  useEffect(() => {
    request.current?.abort(); setHistoryBusy(false); setHistoryError(undefined); setTab("work");
    prependHeight.current = null;
  }, [key, open]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!messages.data) return;
    const incoming = messages.data;
    setHistory((old) => {
      const same = old.key === key && (!incoming.length || !old.rows.length || incoming.at(-1)!.sequence >= old.rows.at(-1)!.sequence);
      const merged = new Map((incoming.length && same ? old.rows : []).map((entry) => [entry.id, entry]));
      incoming.forEach((entry) => merged.set(entry.id, entry));
      return {key, rows: [...merged.values()].sort((a, b) => a.sequence - b.sequence), older: same && old.rows.length ? old.older : incoming.length === pageSize};
    });
  }, [messages.data, key]);
  const rows = history.key === key ? history.rows : [];
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && prependHeight.current !== null) element.scrollTop += element.scrollHeight - prependHeight.current;
    prependHeight.current = null;
  }, [rows.length]);
  const loadOlder = async () => {
    if (historyBusy || !enabled || !rows.length) return;
    const requestKey = key, controller = new AbortController();
    request.current?.abort(); request.current = controller;
    setHistoryBusy(true); setHistoryError(undefined);
    try {
      const older = await read("teams.messages", {team_id: teamId, member_id: memberId, before: rows[0].sequence, latest: true, limit: pageSize}, controller.signal);
      if (controller.signal.aborted || requestKey !== currentKey.current) return;
      prependHeight.current = scrollRef.current?.scrollHeight ?? null;
      setHistory((old) => old.key === requestKey ? {key: requestKey,
        rows: [...new Map([...older, ...old.rows].map((entry) => [entry.id, entry])).values()].sort((a, b) => a.sequence - b.sequence),
        older: older.length === pageSize} : old);
    } catch (error) {
      if (!controller.signal.aborted) setHistoryError(toApiError(error));
    } finally {
      if (!controller.signal.aborted && requestKey === currentKey.current) setHistoryBusy(false);
    }
  };
  if (!open || !member) return null;
  const name = rosterMember?.name ?? profile?.name ?? member.agent_profile_id;
  const state = bound ? rosterMember?.presence.state ?? "unknown" : "standby";
  const who = (id: string | null) => id === null ? agentT("你", "You") : roster.find((entry) => entry.member_id === id)?.name ?? (id === memberId ? name : id);
  const role = (id: string | null) => id === null ? agentT("用户", "User") : id === currentSupervisor ? agentT("主管", "Lead") : agentT("队员", "Member");
  const memberJobs = jobs.filter((job) => job.member_id === memberId);
  const ownReports = reports.filter((report) => report.member_id === memberId);
  return <dialog ref={dialogRef} className="member-detail" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="member-detail-shell">
      <header className="member-detail-header">
        <button type="button" className="member-character-open" aria-label={agentT("查看 {0} 的完整角色动画", "View full character animation for {0}", {"0": name})} onClick={() => setTab("character")}>
          <Avatar seedId={member.agent_profile_id} provider={rosterMember?.provider ?? profile?.provider} label={name} state={state} appearance={rosterMember?.appearance?.appearance} size={64} framing="portrait" />
        </button>
        <div className="member-detail-heading"><span className="member-detail-eyebrow">{memberId === currentSupervisor ? agentT("主管", "Lead") : agentT("队员", "Member")}{agentT("· 工作详情", "· Work details")}</span>
          <h2 id={titleId}>{name}</h2><Pill tone={presenceLabel[state]?.[1] ?? "unknown"}>{!bound ? agentT("尚未开始", "Not started") : presenceLabel[state]?.[0] ?? agentT("状态待更新", "Status pending update")}</Pill>
          {rosterMember?.presence.reason && ["blocked", "failed", "waiting_dependency", "waiting_approval"].includes(state) && <p className="member-detail-muted">{presenceReason[rosterMember.presence.reason] ?? agentT("请查看本轮的工作记录与汇报。", "See this round's work log and report.")}</p>}</div>
        <button ref={closeRef} type="button" className="btn quiet sm member-detail-close" aria-label={agentT("关闭成员详情", "Close member details")} onClick={onClose}>×</button>
      </header>
      <div className="member-detail-tabs"><Tabs value={tab} onChange={setTab} label={agentT("成员详情", "Member details")} items={[
        {id: "work", label: agentT("工作", "Work"), count: memberJobs.length}, {id: "reports", label: agentT("汇报", "Reports"), count: ownReports.length}, {id: "messages", label: agentT("编队沟通", "Squad communication")}, {id: "character", label: agentT("角色", "Character")},
      ]} /><Button small variant="quiet" icon="refresh" onClick={messages.reload} disabled={!enabled || tab !== "messages"} aria-label={agentT("刷新编队沟通", "Refresh squad communication")}>{agentT("刷新", "Refresh")}</Button></div>
      <div className="member-detail-scroll" ref={scrollRef}>
        {tab === "character" ? <div className="member-character-stage"><Avatar seedId={member.agent_profile_id} provider={rosterMember?.provider ?? profile?.provider} label={name} state={state} appearance={rosterMember?.appearance?.appearance} size={280} animated /></div> : tab === "work" ? <>
          <section className="member-detail-section"><h3>{agentT("当前职责", "Current responsibilities")}</h3>
            {rosterMember?.responsibilities.length ? <div className="member-detail-tags">{rosterMember.responsibilities.map((item) => <span key={item.kind + ":" + item.domain}>{responsibilityLabel(item.kind, item.domain)}</span>)}</div> : <p className="member-detail-muted">{agentT("等待主管安排", "Waiting for lead assignment")}</p>}
          </section>
          {memberJobs.length ? [...memberJobs].reverse().map((job) => <section className="member-detail-job" key={job.id}>
            <div className="member-detail-job-heading"><h3>{internalTitles[job.title] ?? job.title}</h3><Pill tone={jobStatus[job.status]?.[1] ?? "muted"}>{jobStatus[job.status]?.[0] ?? job.status}</Pill></div>
            <Markdown text={job.prompt} />
            {job.session_id && <a className="btn quiet sm" href={href({project: projectId, view: "executions", item: job.session_id})}>{agentT("查看执行记录 →", "View execution log →")}</a>}
          </section>) : <p className="member-detail-muted">{agentT("尚未安排工作", "No work assigned")}</p>}
        </> : tab === "reports" ? ownReports.length ? ownReports.map((report) => <article className="member-chat-item" key={report.id}>
          <div className="member-chat-meta"><strong>{who(report.member_id)}</strong><span>{agentT("汇报给主管", "Report to lead")}</span><time>{formatTime(report.created_at)}</time></div>
          <div className="member-chat-body"><Markdown text={report.summary} /></div>
          <span className="member-chat-footnote">{report.reported_status === "completed" ? agentT("已提交完成说明", "Completion report submitted") : report.reported_status === "blocked" ? agentT("有问题需要处理 · 见汇报内容", "Needs attention · See report") : report.reported_status === "failed" ? agentT("报告执行失败", "Report execution failure") : agentT("进展汇报", "Progress report")}</span>
          {!!report.operation_ids.length && <div className="member-detail-records">{report.operation_ids.map((operation) => <a key={operation} href={href({project: projectId, view: "records", item: operation})}>{operation}</a>)}</div>}
        </article>) : <p className="member-detail-muted">{agentT("尚无汇报", "No reports yet")}</p> : <>
          <ErrorNote error={messages.error} onRetry={messages.reload} /><ErrorNote error={historyError} onRetry={() => void loadOlder()} />
          {history.older && rows.length ? <Button small variant="quiet" busy={historyBusy} onClick={() => void loadOlder()}>{agentT("加载更早的消息", "Load earlier messages")}</Button> : null}
          {!bound ? <p className="member-detail-muted">{agentT("开始任务后，队内沟通会显示在这里。", "Team communication appears here after the task starts.")}</p> : !rows.length ? <p className="member-detail-muted">{messages.loading ? agentT("正在读取…", "Loading…") : agentT("尚无队内消息", "No team messages yet")}</p> : null}
          {rows.map((message) => <article key={message.id} className="member-chat-item" data-kind={message.source}>
            <div className="member-chat-meta"><strong>{message.source === "system" ? "Crossnode" : who(message.from_member_id)}</strong><span>{message.source === "system" ? agentT("系统", "System") : role(message.from_member_id)} → {message.to_member_id === null ? agentT("全队", "Whole team") : who(message.to_member_id)}</span><time>{formatTime(message.created_at)}</time></div>
            <div className="member-chat-body"><Markdown text={message.text} /></div>
          </article>)}
        </>}
      </div>
      <footer className="member-detail-readonly"><span>{agentT("要求与调整统一交给主管", "Send requirements and changes to the lead")}</span><Button small variant="quiet" onClick={onClose}>{agentT("返回主管对话", "Back to lead conversation")}</Button></footer>
    </div>
  </dialog>;
}
