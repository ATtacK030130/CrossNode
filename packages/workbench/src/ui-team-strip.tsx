import { t as tr, useLocale, getLocale } from './lib-i18n.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Job, Message, RosterMember } from './lib-types.ts';
import { presenceLabel, presenceReason } from './lib-labels.ts';
import { isStartupActivity, recordedActivity } from './lib-agent-activity.ts';
import { memberFieldState, type FieldStreamState } from './lib-squad-field.ts';
import { Avatar } from './ui-avatar.tsx';
import { useEventCallback } from './lib-store.ts';
import type { TeamEvent } from '../../teams/src/contracts.ts';
import { handoffComplete, interactionForEvent, type TeamInteraction } from './lib-team-interaction.ts';
import { TeamInteractionVideo } from './ui-team-interaction.tsx';
import {
  addMessageNotices, FLIGHT_DURATION_MS, mergeTeamFlights, observeTeamMessages,
  OVERFLOW_ANCHOR, sampleFlightPath, visibleTeamCount, teamSeatWidth,
  type FlightCursor, type FlightPoint, type MessageNotice, type TeamFlight,
} from './lib-team-flight.ts';
import './styles-team-strip.css';

export interface TeamStripMember { member_id: string; agent_profile_id: string }
export interface TeamStripProps<M extends TeamStripMember = TeamStripMember> {
  members: M[];
  roster: RosterMember[];
  jobs: Job[];
  supervisorId: string;
  nameFor: (memberId: string) => string;
  bound: boolean;
  onMemberClick?: (member: M) => void;
  messages?: Message[];
  streamState?: FieldStreamState;
  status?: string;
  teamId?: string;
  resetKey?: string | number;
  handoffEvents?: TeamEvent[];
}

interface Geometry { width: number; height: number; points: Record<string, FlightPoint> }
const attentionStates = new Set(['waiting_approval', 'blocked', 'failed', 'unknown', 'disconnected', 'stale']);
// Tab switches remount the strip; an already sampled live event must not draw again.
const sampledInteractions = new Map<string, number>();
const titles: Record<string, string> = {
  get 'Plan the team task'() { return tr("安排本轮分工", "Assign this round's work"); },
  get 'Review completed team work'() { return tr("汇总本轮结果", "Summarize this round"); },
  get 'Respond to user message'() { return tr("处理补充要求", "Handle follow-up requirements"); },
};

export function TeamStrip<M extends TeamStripMember>({
  members, roster, jobs, supervisorId, nameFor, bound, onMemberClick,
  messages, streamState = 'offline', teamId = '', resetKey, handoffEvents = [],
}: TeamStripProps<M>) {
  useLocale();
  const barRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDialogElement>(null);
  const anchors = useRef(new Map<string, HTMLElement>());
  const cursor = useRef<FlightCursor | null>(null);
  const [width, setWidth] = useState(0);
  const [geometry, setGeometry] = useState<Geometry>({ width: 0, height: 0, points: {} });
  const [visible, setVisible] = useState(() => !document.hidden);
  const [motion, setMotion] = useState(false);
  const [flights, setFlights] = useState<TeamFlight[]>([]);
  const [notices, setNotices] = useState<Record<string, MessageNotice>>({});
  const [moreOpen, setMoreOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [interaction, setInteraction] = useState<TeamInteraction | null>(null);
  const interactionCursor = useRef({ teamId, sequence: 0 });
  const priority = (member: M) => {
    const status = jobs.find(job => job.member_id === member.member_id)?.status;
    if (status === 'running' || status === 'starting') return 0;
    if (status === 'failed' || status === 'unknown') return 1;
    return 2;
  };
  const ordered = [
    ...members.filter(member => member.member_id === supervisorId),
    ...members
      .filter(member => member.member_id !== supervisorId)
      .sort((a, b) => priority(a) - priority(b)),
  ];
  // Surface the receiving member beside the lead for the duration of this handoff.
  if (interaction) {
    const target = ordered.findIndex(member => member.member_id === interaction.to);
    if (target > 1) ordered.splice(1, 0, ...ordered.splice(target, 1));
  }
  const memberIds = members.map(member => member.member_id);
  const membershipKey = JSON.stringify(memberIds);
  const count = Math.min(ordered.length, Math.max(interaction ? 2 : 0, visibleTeamCount(width, ordered.length)));
  const shown = ordered.slice(0, count);
  const hidden = ordered.slice(count);
  const shownKey = JSON.stringify(shown.map(member => member.member_id));
  const observed = bound && streamState === 'live';

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { setVisible(!document.hidden); setMotion(!media.matches && !document.hidden); };
    update();
    media.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    return () => { media.removeEventListener('change', update); document.removeEventListener('visibilitychange', update); };
  }, []);

  useEffect(() => {
    cursor.current = null;
    interactionCursor.current = { teamId, sequence: sampledInteractions.get(`${teamId}:${resetKey ?? ''}`) ?? 0 };
    setInteraction(null);
    setFlights([]); setNotices({}); setAnnouncement(''); setMoreOpen(false);
  }, [teamId, resetKey]);

  useEffect(() => {
    if (!roster.length) return;
    const providers = roster.map(member => ({ member_id: member.member_id, provider: member.provider }));
    for (const event of handoffEvents) {
      if (event.team_id !== teamId || event.sequence <= interactionCursor.current.sequence) continue;
      interactionCursor.current.sequence = event.sequence;
      sampledInteractions.set(`${teamId}:${resetKey ?? ''}`, event.sequence);
      const candidate = interactionForEvent(event, supervisorId, providers);
      if (candidate && visible && bound) setInteraction(current => current ?? candidate);
    }
  }, [handoffEvents, roster, supervisorId, teamId, resetKey, visible, bound]);

  const memberIdsRef = useRef(memberIds);
  memberIdsRef.current = memberIds;
  const resolveMemberName = useEventCallback(nameFor);
  useEffect(() => {
    void resetKey;
    void membershipKey;
    const ids = memberIdsRef.current;
    const update = observeTeamMessages(cursor.current, { teamId, messages, live: observed, visible, now: Date.now() });
    cursor.current = update.cursor;
    if (update.reset) { setNotices({}); setAnnouncement(''); }
    if (!observed || !visible || update.reset) setFlights([]);
    if (!update.fresh.length) return;
    setNotices(previous => addMessageNotices(previous, update.fresh, ids));
    setFlights(previous => mergeTeamFlights(previous, update.fresh, ids, supervisorId, Date.now()));
    const memberMessages = update.fresh.filter(message => message.source === 'agent' && message.from_member_id && ids.includes(message.from_member_id));
    if (memberMessages.length) {
      const latest = memberMessages.at(-1)!;
      setAnnouncement(tr(`${resolveMemberName(latest.from_member_id!)} 向 ${latest.to_member_id ? resolveMemberName(latest.to_member_id) : tr("全队", "Everyone")} 发出消息`, `${resolveMemberName(latest.from_member_id!)} to ${latest.to_member_id ? resolveMemberName(latest.to_member_id) : tr("全队", "Everyone")} sent a message`));
    }
  }, [messages, observed, visible, teamId, resetKey, membershipKey, supervisorId, resolveMemberName]);

  useEffect(() => {
    if (!flights.length) return;
    const nextExpiry = Math.min(...flights.map(flight => flight.expiresAt));
    const timer = window.setTimeout(() => setFlights(current => current.filter(flight => flight.expiresAt > Date.now())), Math.max(0, nextExpiry - Date.now()) + 10);
    return () => window.clearTimeout(timer);
  }, [flights]);

  useLayoutEffect(() => {
    const bar = barRef.current, row = rowRef.current;
    if (!bar || !row) return;
    const measure = () => {
      const bounds = bar.getBoundingClientRect();
      const points: Record<string, FlightPoint> = {};
      anchors.current.forEach((element, id) => {
        const box = element.getBoundingClientRect();
        points[id] = { x: box.left - bounds.left + box.width / 2, y: box.top - bounds.top + box.height / 2, radius: Math.min(box.width, box.height) / 2 };
      });
      setWidth(current => current === row.clientWidth ? current : row.clientWidth);
      const next = { width: bounds.width, height: bounds.height, points };
      setGeometry(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(bar); resize.observe(row);
    anchors.current.forEach(element => resize.observe(element));
    return () => resize.disconnect();
  }, [shownKey, supervisorId, interaction?.id]);

  useEffect(() => {
    const modal = modalRef.current;
    if (!modal || !moreOpen) return;
    modal.showModal();
    return () => { if (modal.open) modal.close(); };
  }, [moreOpen]);

  const anchor = (id: string) => (element: HTMLSpanElement | null) => {
    if (element) anchors.current.set(id, element); else anchors.current.delete(id);
  };
  const memberState = (member: M) => memberFieldState(bound, roster.find(entry => entry.member_id === member.member_id), jobs.filter(job => job.member_id === member.member_id));
  const hiddenAttention = hidden.filter(member => attentionStates.has(memberState(member).state)).length;
  const hiddenNotices = hidden.reduce((sum, member) => sum + (notices[member.member_id]?.count ?? 0), 0);
  const closeMore = () => { modalRef.current?.close(); setMoreOpen(false); moreRef.current?.focus({ preventScroll: true }); };
  const select = (member: M) => {
    setNotices(current => current[member.member_id] ? { ...current, [member.member_id]: { ...current[member.member_id], count: 0 } } : current);
    // Clear only the page's new-message hint. This is not an Agent read receipt.
    if (moreOpen) { modalRef.current?.close(); setMoreOpen(false); moreRef.current?.focus({ preventScroll: true }); }
    onMemberClick?.(member);
  };
  const renderedFlights = (visible && observed ? flights : []).filter(flight => memberIds.includes(flight.from) && memberIds.includes(flight.to) &&
    (!interaction || ![flight.from, flight.to].some(id => id === interaction.from || id === interaction.to))).map(flight => ({
    flight,
    from: geometry.points[flight.from] ?? geometry.points[OVERFLOW_ANCHOR],
    to: geometry.points[flight.to] ?? geometry.points[OVERFLOW_ANCHOR],
  }));

  const interactionMembers = interaction ? [members.find(member => member.member_id === interaction.from), members.find(member => member.member_id === interaction.to)] : [];
  const pairReady = interaction && interactionMembers.every(Boolean) && interactionMembers.length === 2;
  const portrait = (member: M) => <Avatar seedId={member.agent_profile_id}
    provider={roster.find(entry => entry.member_id === member.member_id)?.provider}
    size={74} framing="portrait" state="standby" label={nameFor(member.member_id)} />;
  const pair = pairReady ? <div key={interaction.id} className="ts-interaction" data-testid="team-interaction" role="group"
    aria-label={tr(`${nameFor(interaction.from)} 向 ${nameFor(interaction.to)} 交接任务`, `${nameFor(interaction.from)} handing off to ${nameFor(interaction.to)}`)}>
    <TeamInteractionVideo interaction={interaction} complete={handoffComplete(interaction, jobs, handoffEvents)} visible={visible} moving={motion}
      fromAvatar={portrait(interactionMembers[0]!)} toAvatar={portrait(interactionMembers[1]!)}
      onFinish={() => setInteraction(current => current?.id === interaction.id ? null : current)} />
    <span className="ts-interaction-copy">{tr('交接任务中', 'Handing off')}</span>
  </div> : null;

  const seat = (member: M, inList = false) => {
    const live = roster.find(entry => entry.member_id === member.member_id);
    const { state, action, job } = memberState(member);
    const activity = observed && ['starting', 'working'].includes(state)
      ? recordedActivity((live as (RosterMember & { activity?: unknown }) | undefined)?.activity) : null;
    const starting = isStartupActivity(activity?.phase);
    const label = activity?.label ?? (!bound ? tr("待开始", "Not started") : state === 'working'
      ? action === 'planning' ? tr("安排与统筹", "Planning and coordination") : action === 'reviewing' ? tr("复核中", "Reviewing") : action === 'testing' ? tr("测试中", "Testing") : tr("工作中", "Working")
      : ({failed:tr("回复中断", "Reply interrupted"),cancelled:tr("已停止", "Stopped"),paused:tr("待命", "Standing by"),completed:tr("待命", "Standing by"),waiting_approval:tr("核对执行权限", "Checking execution permissions"),waiting_dependency:tr("等待协作", "Waiting for collaborators"),blocked:tr("等待补充", "Waiting for input")} as Record<string,string>)[state] ?? presenceLabel[state][0]);
    const figureState = starting ? 'starting' as const : ['failed','cancelled','paused','completed'].includes(state) ? 'standby' as const : state;
    const newMessages = notices[member.member_id]?.count ?? 0;
    const outgoing = flights.find(flight => flight.from === member.member_id);
    const incoming = flights.find(flight => flight.to === member.member_id);
    const direction = outgoing ? (ordered.findIndex(entry => entry.member_id === outgoing.to) > ordered.indexOf(member) ? 1 : -1) : 1;
    const taskTitle = job?.title ? titles[job.title] ?? job.title : '';
    return <button type="button" key={member.member_id} className={'ts-seat' + (inList ? ' ts-list-seat' : '')}
      aria-label={tr(`${nameFor(member.member_id)}，${member.member_id === supervisorId ? tr("主管，", "Lead, ") : ''}${label}${newMessages ? `，${newMessages} 条新消息` : ''}，查看工作详情`, `${nameFor(member.member_id)}, ${member.member_id === supervisorId ? tr("主管, ", "Lead, ") : ''}${label}${newMessages ? `, ${newMessages} new messages` : ''}, view work details`)}
      title={[nameFor(member.member_id), taskTitle, live?.presence ? presenceReason[live.presence.reason] : ''].filter(Boolean).join(' · ')}
      disabled={!onMemberClick} onClick={() => select(member)} data-state={starting ? 'starting' : state} data-action={starting ? 'starting' : action}
      data-send={!inList && !!outgoing} data-notice={!inList && !!incoming} style={{ '--ts-direction': direction } as CSSProperties}>
      <span className="ts-avatar" ref={inList ? undefined : anchor(member.member_id)}>
        <span className="ts-figure"><Avatar seedId={member.agent_profile_id} provider={live?.provider} size={74} framing="portrait" animated label={nameFor(member.member_id)} state={figureState} activityState={state} activityPhase={activity?.phase} appearance={live?.appearance?.appearance} /></span>
        {!starting && state === 'working' && (action === 'working' || action === 'testing') && <svg className="ts-keyboard" viewBox="0 0 34 14" aria-hidden="true"><path d="M5 4h24l3 8H2Z" /><path className="ts-key-lines" d="M7 8h20M11 5l-1 5M17 5v5M23 5l1 5" /><ellipse className="ts-hand-one" cx="11" cy="4" rx="4" ry="2" /><ellipse className="ts-hand-two" cx="24" cy="4" rx="4" ry="2" /></svg>}
        {newMessages > 0 && <span className="ts-new-message" title={tr("本页新消息提示", "New messages on this page")} aria-hidden="true">{newMessages > 9 ? '9+' : newMessages}</span>}
      </span>
      <span className="ts-seat-copy"><span className="ts-name"><b>{nameFor(member.member_id)}</b>{member.member_id === supervisorId && <small>{tr("主管", "Lead")}</small>}</span><span className="ts-state" data-tone={presenceLabel[state][1]}><i key={`tone:${presenceLabel[state][1]}`} aria-hidden="true" /><span key={`label:${label}`} className="ts-state-text">{label}</span></span></span>
    </button>;
  };

  return <section className="team-strip solo-agent-strip" aria-label={tr("本次编队", "This squad")} data-motion={motion && visible && observed ? 'on' : 'off'} data-observed={observed}>
    <div className="ts-track" ref={barRef}>
      <div className="ts-members" ref={rowRef} style={{ '--ts-seat-width': `${teamSeatWidth(width)}px` } as CSSProperties}>
        {pair}
        {shown.filter(member => !pair || (member.member_id !== interaction!.from && member.member_id !== interaction!.to)).map(member => seat(member))}
        {hidden.length > 0 && <button type="button" className="ts-more" ref={moreRef} aria-haspopup="dialog" aria-expanded={moreOpen}
          aria-label={tr(`查看其余 ${hidden.length} 位成员${hiddenAttention ? `，${hiddenAttention} 位需要关注` : ''}${hiddenNotices ? `，${hiddenNotices} 条新消息` : ''}`, `View remaining ${hidden.length} members${hiddenAttention ? `, ${hiddenAttention} need attention` : ''}${hiddenNotices ? `, ${hiddenNotices} new messages` : ''}`)}
          onClick={() => setMoreOpen(true)}>
          <span className="ts-more-circle" ref={anchor(OVERFLOW_ANCHOR)}>+{hidden.length}</span>
          {hiddenAttention > 0 ? <span className="ts-hidden-alert">{hiddenAttention}{tr("位需关注", " need attention")}</span> : hiddenNotices > 0 ? <span className="ts-hidden-new">{hiddenNotices > 99 ? '99+' : hiddenNotices}{tr("条消息", " messages")}</span> : <span>{tr("全部成员", "All members")}</span>}
        </button>}
        {ordered.length === 0 && <span className="ts-empty">{tr("尚未选择成员", "No member selected")}</span>}
      </div>
      <div className="ts-flights" aria-hidden="true">
        {renderedFlights.map(({ flight, from, to }) => from && to && from !== to ? <PaperFlight key={flight.id} flight={flight} from={from} to={to} height={geometry.height} moving={motion && visible && observed} /> : null)}
      </div>
    </div>
    {bound && !observed && <span className="ts-sync-note">{tr("状态更新中", "Updating status")}</span>}
    <span className="sr" aria-live="polite" aria-atomic="true">{announcement}</span>
    {moreOpen && <dialog ref={modalRef} className="ts-members-dialog" aria-label={tr("本次编队成员", "Squad participants")} onCancel={event => { event.preventDefault(); closeMore(); }} onClick={event => { if (event.target === event.currentTarget) closeMore(); }}>
      <div className="ts-dialog-heading"><strong>{tr("本次编队 ·", "This squad ·")}{ordered.length}{tr("人", " people")}</strong><button type="button" className="btn quiet sm" onClick={closeMore}>{tr("关闭", "Close")}</button></div>
      <div className="ts-dialog-list">{ordered.map(member => seat(member, true))}</div>
    </dialog>}
  </section>;
}

function PaperFlight({ flight, from, to, height, moving }: { flight: TeamFlight; from: FlightPoint; to: FlightPoint; height: number; moving: boolean }) {
  const locale = useLocale();
  const element = useRef<HTMLSpanElement>(null);
  const { x: fromX, y: fromY, radius: fromRadius } = from;
  const { x: toX, y: toY, radius: toRadius } = to;
  const samples = useMemo(() => {
    void locale;
    return sampleFlightPath(
      { x: fromX, y: fromY, radius: fromRadius },
      { x: toX, y: toY, radius: toRadius },
      height,
      flight.returning,
    );
  }, [fromX, fromY, fromRadius, toX, toY, toRadius, height, flight.returning, locale]);
  useEffect(() => {
    if (!moving || !element.current || !samples.length) return;
    const first = samples[0], last = samples[samples.length - 1];
    const transform = (point: typeof first, scale = 1) => `translate(${point.x - 10}px, ${point.y - 10}px) rotate(${point.angle}deg) scale(${scale})`;
    const frames: Keyframe[] = [
      { transform: transform(first, .86), opacity: 0, offset: 0 },
      ...samples.map(point => ({ transform: transform(point), opacity: 1, offset: point.offset })),
      { transform: transform(last, .88), opacity: 0, offset: 1 },
    ];
    const animation = element.current.animate(frames, { duration: FLIGHT_DURATION_MS, easing: 'cubic-bezier(.35,0,.18,1)', fill: 'both' });
    animation.currentTime = Math.max(0, Date.now() - flight.startedAt);
    return () => animation.cancel();
  }, [samples, moving, flight.startedAt]);
  if (!samples.length) return null;
  const middle = samples[Math.floor(samples.length / 2)];
  if (!moving) return <span className="ts-static-flight" style={{ left: middle.x, top: middle.y }}>{to.x > from.x ? '→' : '←'}{flight.count > 1 ? ` ${flight.count}` : ''}</span>;
  return <span ref={element} className="ts-paper-flight" data-count={flight.count}>
    <svg viewBox="0 0 20 20" aria-hidden="true"><path className="ts-plane-tail" d="M0 7h4M0 12h3" /><path className="ts-plane-body" d="M3 3l15 7-15 7 3-7Z" /><path className="ts-plane-fold" d="M6 10h12M6 10l-3 7" /></svg>
    {flight.count > 1 && <span className="ts-flight-count">{flight.count > 9 ? '9+' : flight.count}</span>}
  </span>;
}
