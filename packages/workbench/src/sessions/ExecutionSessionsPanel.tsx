import { t as tr, useLocale as useChatLocale } from '../lib-i18n.ts';
import { SessionModelSettings } from '../ui-model-options.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SessionEvent } from '../../../client/src/index.ts';
import { client, mutate, read } from '../lib-api.ts';
import { href, useCoalesced, useEventStream, useResource } from '../lib-hooks.ts';
import { useOnChange, useVisiblePoll } from '../lib-hooks2.ts';
import { ago, clock, field, pretty, shortHash } from '../lib-format.ts';
import { opStatus, providerLabel, roleLabel, sessionStatus, toolLabel } from '../lib-labels.ts';
import { useProjectTick, useSystemTick } from '../lib-store.ts';
import type { Profile, Project, Session } from '../lib-types.ts';
import { Avatar } from '../ui-avatar.tsx';
import { Button, CopyId, Empty, ErrorNote, Loading, Notice, Pill, useAction } from '../ui-kit.tsx';
import { Beacon, useApp } from '../view-shell.tsx';
import { QueueBlockerNotice } from './QueueBlockerNotice.tsx';
import { useAgentProfiles } from '../lib-catalog-resources.ts';
import { BridgeStartupDetails } from '../ui-bridge-startup.tsx';
import { ExecutionAuthorizationDiagnostic } from '../ui-execution-authorization.tsx';
import { ACTIVE, PAGE, RESUMABLE, chatFocus, mergeSessions, profileName, type Conversation } from './session-helpers.tsx';
import { HandoffDialog, LinkTaskDialog, NewSessionDialog } from './SessionDialogs.tsx';
import { resultRuntimeDiagnostic } from '../lib-runtime-diagnostic.ts';
import { RuntimeDiagnosticDetail } from '../ui-runtime-diagnostic.tsx';

export function ExecutionSessionsView({
  project,
  focus,
  onNew,
}: {
  project: Project;
  focus: string | null;
  onNew: () => void;
}) {
  useChatLocale();
  const { projectTick: appProjectTick, systemTick: appSystemTick, go, returnToConversation } = useApp();
  const projectTick = useProjectTick(project.id, appProjectTick);
  const systemTick = useSystemTick(appSystemTick);
  const list = useResource('sessions:' + project.id, (signal) =>
    read('sessions.list', { project_id: project.id }, signal),
  );
  const profiles = useAgentProfiles(true);
  useOnChange(() => list.reload(), [projectTick, systemTick]);
  useVisiblePoll(() => list.reload(), 12000);
  const [creating, setCreating] = useState<{ resume?: Session } | null>(null);
  // Older pages are read on demand with `before` = last loaded id; the first page keeps refreshing.
  const [older, setOlder] = useState<Session[]>([]);
  const [reachedEnd, setReachedEnd] = useState(false);
  const more = useAction();
  const first = list.data ?? [];
  const sessions = mergeSessions(first, older);
  const canLoadMore = !reachedEnd && (older.length > 0 || first.length >= PAGE);
  const loadMore = () => {
    const last = sessions[sessions.length - 1];
    if (!last) return;
    void more.run('more', async () => {
      const page = await read('sessions.list', {
        project_id: project.id,
        limit: PAGE,
        before: last.id,
      });
      setOlder((prev) => [...prev, ...page]);
      if (page.length < PAGE) setReachedEnd(true);
    });
  };
  const focused = useResource(
    focus && !sessions.some((s) => s.id === focus)
      ? 'focused-session:' + project.id + ':' + focus
      : null,
    (signal) => read('sessions.get', { session_id: focus! }, signal),
  );
  const current =
    sessions.find((s) => s.id === focus) ??
    (focused.data?.project_id === project.id ? focused.data : null) ??
    (focus ? null : (sessions[0] ?? null));
  const active = sessions.filter((s) => ACTIVE.has(s.status)).length;
  const listRef = useRef<HTMLDivElement>(null);
  const currentId = current?.id ?? null;
  const selectedInList = Boolean(currentId && sessions.some((s) => s.id === currentId));

  useLayoutEffect(() => {
    if (!selectedInList || !currentId) return;
    const box = listRef.current;
    if (!box || box.clientHeight <= 0) return;
    const item = box.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!item) return;
    const boxRect = box.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < boxRect.top) {
      box.scrollTop += itemRect.top - boxRect.top;
    } else if (itemRect.bottom > boxRect.bottom) {
      box.scrollTop += itemRect.bottom - boxRect.bottom;
    }
  }, [currentId, selectedInList]);

  return (
    <div className="page execution-sessions-page master-detail-page">
      <header className="page-head">
        <div className="titles">
          <div className="eyebrow">{project.name}</div>
          <h1 className="h1">{tr('执行记录', 'Execution records')}</h1>
        </div>
        <div className="execution-sessions-head-actions">
          <div className="hstat">
            <span>
              <b>{active}</b>
              {tr('运行中', ' running')}
            </span>
            <span>
              <b>{sessions.length}</b>
              {tr('已载入', ' loaded')}
            </span>
          </div>
          <Button
            small
            icon="back"
            onClick={() => {
              if (returnToConversation) void returnToConversation(project.id);
              else go({ project: project.id, view: 'sessions', item: null });
            }}
          >
            {tr('返回对话', 'Back to chat')}
          </Button>
        </div>
      </header>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.data && list.loading ? (
        <Loading label={tr('读取会话', 'Loading conversation')} />
      ) : !sessions.length && !focus ? (
        <div className="panel">
          <Empty
            title={tr('这个项目还没有会话', 'No conversations in this project yet')}
            seedId={project.id}
            action={
              <Button variant="primary" icon="plus" onClick={onNew}>
                {tr('新建会话', 'New conversation')}
              </Button>
            }
          >
            {tr(
              '手动会话适合一次性的探查或单点修改。',
              'Manual sessions suit one-off investigations or focused changes.',
            )}
          </Empty>
        </div>
      ) : (
        <div className="split split-locked">
          <div className="split-pane split-list stack tight" ref={listRef} style={{ minWidth: 0 }}>
            <div className="list" role="listbox" aria-label={tr('会话', 'Conversations')}>
              {sessions.map((session) => {
                const [text, tone] =
                  session.scheduling?.state === 'queued'
                    ? ([tr('排队中', 'Queued'), 'wait'] as const)
                    : (sessionStatus[session.status] ?? [session.status, 'unknown']);
                return (
                  <button
                    key={session.id}
                    type="button"
                    className="li"
                    role="option"
                    aria-selected={current?.id === session.id}
                    onClick={() => go({ view: 'executions', item: session.id })}
                  >
                    <span className="top">
                      <Avatar
                        seedId={session.agent_profile?.profile_id ?? session.provider}
                        provider={session.provider}
                        state={
                          ACTIVE.has(session.status)
                            ? 'working'
                            : session.status === 'failed'
                              ? 'failed'
                              : session.status === 'unknown'
                                ? 'unknown'
                                : 'standby'
                        }
                        size={35}
                        label={profileName(session, profiles.data)}
                      />
                      <b className="grow ellipsis">{profileName(session, profiles.data)}</b>
                      <Pill tone={tone}>{text}</Pill>
                    </span>
                    <span className="sub">
                      <span className="mono">{session.id.slice(0, 22)}</span>{' '}
                      {tr('· 节点', '· Node ')}
                      <span className="mono">{session.node_id}</span> · {ago(session.created_at)}
                    </span>
                  </button>
                );
              })}
            </div>
            <ErrorNote
              error={more.error}
              onRetry={loadMore}
              title={tr('更早的会话没有读到', 'Could not load earlier conversations')}
            />
            {canLoadMore ? (
              <Button
                small
                variant="quiet"
                icon="chev"
                busy={more.busy === 'more'}
                onClick={loadMore}
              >
                {tr('加载更早的会话', 'Load earlier conversations')}
              </Button>
            ) : older.length ? (
              <span className="muted" style={{ fontSize: 12, padding: '0 4px' }}>
                {tr(
                  '已到最早的会话。分页不是快照，期间新增的会话会出现在顶部。',
                  'You have reached the earliest conversation. New conversations may appear at the top while browsing.',
                )}
              </span>
            ) : null}
          </div>
          <div className="split-pane split-detail" key={current?.id ?? focus ?? 'none'}>
            {focus && !current && (
              <div className="panel panel-body">
                <ErrorNote
                  error={focused.error}
                  onRetry={focused.reload}
                  title={tr('会话读取失败', 'Could not load conversation')}
                />
                {focused.loading ? (
                  <Loading label={tr('读取会话', 'Loading conversation')} />
                ) : !focused.error ? (
                  <Notice
                    title={tr('此会话不属于当前项目', 'This conversation belongs to another project')}
                  />
                ) : null}
              </div>
            )}
            {current ? (
              <SessionDetail
                key={current.id}
                project={project}
                sessionId={current.id}
                profiles={profiles.data}
                onChanged={list.reload}
                onResume={(session) => setCreating({ resume: session })}
              />
            ) : null}
          </div>
        </div>
      )}
      {creating ? (
        <NewSessionDialog
          project={project}
          resume={creating.resume ?? null}
          onClose={() => setCreating(null)}
          onCreated={(session) => {
            setCreating(null);
            list.reload();
            go({ view: 'executions', item: session.id });
          }}
        />
      ) : null}
    </div>
  );
}

/* ---------- detail ---------- */


export function SessionDetail({
  project,
  sessionId,
  profiles,
  onChanged,
  onResume,
}: {
  project: Project;
  sessionId: string;
  profiles: Profile[] | undefined;
  onChanged: () => void;
  onResume: (session: Session) => void;
}) {
  useChatLocale();
  const session = useResource('session:' + sessionId, (signal) =>
    read('sessions.get', { session_id: sessionId }, signal),
  );
  const linkedConversationId = session.data?.conversation_id ?? null;
  const linkedConversation = useResource(
    linkedConversationId && chatFocus(linkedConversationId)
      ? 'execution-conversation:' + linkedConversationId
      : null,
    (signal) => read('conversations.get', { conversation_id: linkedConversationId! }, signal),
  );
  const tasks = useResource('tasks:' + project.id, (signal) =>
    read('tasks.list', { project_id: project.id }, signal),
  );
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const history = useResource('session-events:' + sessionId, (signal) =>
    read('sessions.events', { session_id: sessionId, latest: true, limit: 200 }, signal),
  );
  useEffect(() => {
    const loaded = history.data;
    if (loaded) setEvents((prev) => merge(prev, loaded));
  }, [history.data]);
  const refresh = useCoalesced(() => session.reload(), 500);
  const stream = useEventStream<SessionEvent>(
    'session:' + sessionId,
    (after, signal, onOpen, options) =>
      client.sessionEvents(
        sessionId,
        Math.max(after, lastSequence(history.data)),
        signal,
        onOpen,
        options,
      ),
    (event) => {
      setEvents((prev) => merge(prev, [event]));
      if (event.kind.startsWith('session.') && event.kind !== 'session.runtime_stopped') refresh();
    },
    () => {
      history.reload();
      session.reload();
    },
    () => {
      setEvents([]);
      history.reload();
      session.reload();
    },
    { trackLastAt: true },
  );
  useVisiblePoll(() => {
    if (stream.status !== 'live') {
      history.reload();
      session.reload();
    }
  }, 5000);
  const action = useAction();
  const [linking, setLinking] = useState(false);
  const [handing, setHanding] = useState(false);

  if (!session.data)
    return session.error ? (
      <ErrorNote error={session.error} onRetry={session.reload} />
    ) : (
      <Loading label={tr('读取会话', 'Loading conversation')} />
    );
  const s = session.data;
  const [statusText, statusTone] =
    s.scheduling?.state === 'queued'
      ? ([tr('排队中', 'Queued'), 'wait'] as const)
      : (sessionStatus[s.status] ?? [s.status, 'unknown']);
  const result = (s.result ?? null) as Record<string, unknown> | null;
  const exit = field<number | null>(result, 'exit_code');
  const ops = (
    field<Array<{ id: string; status: string; tool: string }>>(result, 'project_operations') ?? []
  ).slice();
  const error = field<{ code: string; message: string }>(result, 'error');
  const diagnostic = resultRuntimeDiagnostic(result);
  const linked = (tasks.data ?? []).filter((task) =>
    task.sessions.some((link) => String(link.session_id) === s.id),
  );
  const active = ACTIVE.has(s.status);

  return (
    <section className="panel" aria-label={tr('会话详情', 'Conversation details')}>
      <div className="panel-head">
        <span className="grow stack tight" style={{ gap: 0 }}>
          <h2 className="h2 wrap">{profileName(s, profiles)}</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            {providerLabel[s.provider] ?? s.provider} {tr('· 创建于', '· Created ')}{' '}
            {clock(s.created_at)}
          </span>
        </span>
        <Pill tone={statusTone} large>
          {statusText}
        </Pill>
      </div>
      <div className="panel-body stack loose">
        <BridgeStartupDetails sessionId={s.id} events={events} createdAt={s.created_at} firstResponseAt={s.first_response_at} />
        {s.scheduling?.state === 'queued' && (
          <QueueBlockerNotice
            scheduling={s.scheduling}
            projectId={project.id}
            currentConversationId={s.conversation_id}
            fallbackTitle={tr('等待调度', 'Waiting for scheduling')}
            onChanged={() => (session.reload(), onChanged())}
          />
        )}
        {s.agent_profile && profiles?.find((p) => p.id === s.agent_profile?.profile_id) && (
          <SessionModelSettings
            key={s.id + ':' + (s.next_options?.revision ?? 0)}
            session={s}
            profile={profiles.find((p) => p.id === s.agent_profile?.profile_id)!}
            onChanged={() => {
              session.reload();
              onChanged();
            }}
          />
        )}
        {s.runtime.inactivity_warning ? (
          <Notice tone="wait" title={tr('一段时间没有观察到新活动', 'No recent activity')}>
            {tr(
              '会话仍在运行，可能在思考或等待外部结果。不会自动停止。',
              'The session is still running. It may be thinking or waiting for external results and will not stop automatically.',
            )}
          </Notice>
        ) : null}
        {s.status === 'unknown' ? (
          <Notice tone="unknown" title={tr('结果未确认', 'Outcome unconfirmed')}>
            {error
              ? error.message + '（' + error.code + '）'
              : tr(
                  '连接或进程在结束前中断。',
                  'The connection or process was interrupted before completion.',
                )}{' '}
            {tr(
              '模型不会被自动重跑；请到「记录」核对它产生的操作。',
              'The model will not run again automatically. Reconcile its operations in Records.',
            )}
          </Notice>
        ) : null}

        <div className="row wrap-row">
          {active ? (
            <Button
              variant="danger"
              icon="stop"
              busy={action.busy === 'cancel'}
              onClick={() => {
                void action
                  .run(
                    'cancel',
                    () =>
                      mutate(
                        'sessions.cancel',
                        { session_id: s.id },
                        tr('停止会话 ', 'Stop session ') + s.id,
                        { project_id: project.id },
                      ),
                    tr('已请求停止', 'Stop requested'),
                  )
                  .then(() => (session.reload(), onChanged()));
              }}
            >
              {tr('停止会话', 'Stop session')}
            </Button>
          ) : null}
          {s.conversation_id && chatFocus(s.conversation_id) ? (
            linkedConversation.data?.deleted || linkedConversation.error?.code === 'NOT_FOUND' ? (
              <Pill tone="muted">{tr('原对话已删除', 'Original chat deleted')}</Pill>
            ) : (
              <a
                className="btn"
                href={href({
                  project: project.id,
                  view: 'sessions',
                  item: s.conversation_id,
                })}
              >
                {tr('返回对话', 'Back to chat')}
              </a>
            )
          ) : !s.conversation_id && RESUMABLE.has(s.status) && s.native_session_id && s.agent_profile ? (
            <Button icon="send" onClick={() => onResume(s)}>
              {tr('接着这个会话再发一轮', 'Continue with another turn')}
            </Button>
          ) : null}
          <Button variant="quiet" icon="link" onClick={() => setLinking(true)}>
            {tr('关联到任务', 'Link to task')}
          </Button>
          {linked.length && RESUMABLE.has(s.status) ? (
            <Button variant="quiet" icon="flag" onClick={() => setHanding(true)}>
              {tr('提交交接', 'Submit handoff')}
            </Button>
          ) : null}
          <span className="grow" />
          <Beacon
            status={stream.status}
            lastAt={stream.lastAt}
            label={tr('会话事件', 'Session events')}
          />
        </div>
        <ErrorNote error={action.error} />

        <dl className="kv">
          <dt>{tr('会话', 'Conversations')}</dt>
          <dd>
            <CopyId value={s.id} />
          </dd>
          <dt>{tr('运行节点', 'Execution node')}</dt>
          <dd>
            <span className="mono">{s.node_id}</span>
            <span className="muted"> {tr('· Agent 进程所在', '· Hosts the agent process')}</span>
          </dd>
          <dt>{tr('工具执行节点', 'Tool execution node')}</dt>
          <dd>
            <span className="mono">
              {String(field(result, 'execution_node_id') ?? project.node_id)}
            </span>
            <span className="muted">
              {' '}
              {tr('· 项目文件与命令所在', '· Hosts project files and commands')}
            </span>
          </dd>
          {s.agent_profile ? (
            <>
              <dt>{tr('档案快照', 'Profile snapshot')}</dt>
              <dd>
                <span className="mono">{s.agent_profile.profile_id}</span> r
                {s.agent_profile.profile_revision} {tr('· 运行摘要', '· Runtime digest ')}{' '}
                <span className="mono">{shortHash(s.agent_profile.runtime_hash)}</span>
              </dd>
              <dt>{tr('模型', 'Model')}</dt>
              <dd className="mono">{s.agent_profile.model ?? tr('原生默认', 'Native default')}</dd>
            </>
          ) : null}
          <dt>{tr('原生会话', 'Native session')}</dt>
          <dd className="mono">{s.native_session_id ?? '—'}</dd>
          <dt>{tr('运行策略', 'Execution policy')}</dt>
          <dd>
            {tr('时限', 'Time limit')}{' '}
            {s.run_policy.timeout_ms === null
              ? tr('不限', 'Unlimited')
              : Math.round(s.run_policy.timeout_ms / 60000) + tr(' 分钟', ' min')}{' '}
            {tr('· 空闲提醒', '· Inactivity reminder ')}{' '}
            {s.run_policy.idle_warning_ms === null
              ? tr('关闭', 'Close')
              : Math.round(s.run_policy.idle_warning_ms / 60000) + tr(' 分钟', ' min')}
          </dd>
          <dt>{tr('最近活动', 'Last activity')}</dt>
          <dd>{ago(s.runtime.last_activity_at)}</dd>
          {!active && result ? (
            <>
              <dt>{tr('进程退出码', 'Process exit code')}</dt>
              <dd>
                {typeof exit === 'number' ? (
                  <Pill tone={exit === 0 ? 'ended' : 'bad'}>{tr('退出 ', 'Exit ') + exit}</Pill>
                ) : (
                  <span className="muted">{active ? tr('运行中', 'Running') : tr('未返回', '—')}</span>
                )}
                {field(result, 'stop_reason') ? (
                  <span className="muted">
                    {' '}
                    {tr('· 停止原因', '· Stop reason ')}
                    {String(field(result, 'stop_reason'))}
                  </span>
                ) : null}
              </dd>
            </>
          ) : null}
        </dl>

        <ExecutionAuthorizationDiagnostic projectId={project.id} grantId={s.grant_id} />

        {linked.length ? (
          <div className="stack tight">
            <span className="h3">{tr('关联任务', 'Linked tasks')}</span>
            {linked.map((task) => (
              <span key={task.id} style={{ fontSize: 13 }}>
                {task.title} ·{' '}
                <span className="muted">
                  {roleLabel[
                    String(task.sessions.find((link) => String(link.session_id) === s.id)?.role)
                  ] ?? ''}{' '}
                  · r{task.revision} · {task.handoffs.length} {tr('条交接', ' handoffs')}
                </span>
              </span>
            ))}
          </div>
        ) : null}

        {s.extensions ? (
          <div className="stack tight">
            <span className="h3">
              {tr('冻结的扩展（', 'Pinned extensions (')}
              {s.extensions.extensions.length}）
            </span>
            <div className="chips">
              {s.extensions.extensions.map((ext) => (
                <span key={ext.id} className="tag">
                  {ext.kind === 'mcp' ? 'MCP' : 'Skill'} · <span className="mono">{ext.id}</span> r
                  {ext.revision}
                </span>
              ))}
              {!s.extensions.extensions.length ? (
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {tr('未加载扩展', 'No extensions loaded')}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {ops.length ? (
          <div className="stack tight">
            <span className="h3">
              {tr('项目操作（命令与写入证据）', 'Project operations (command and write evidence)')}
            </span>
            <div className="list">
              {ops.map((op) => (
                <a
                  key={op.id}
                  className="li"
                  href={href({
                    project: project.id,
                    view: 'records',
                    item: op.id,
                  })}
                  style={{ textDecoration: 'none' }}
                >
                  <span className="top">
                    <b className="grow">{toolLabel[op.tool] ?? op.tool}</b>
                    <Pill tone={opStatus[op.status]?.[1] ?? 'unknown'}>
                      {opStatus[op.status]?.[0] ?? op.status}
                    </Pill>
                  </span>
                  <span className="sub mono">{op.id}</span>
                </a>
              ))}
            </div>
          </div>
        ) : null}

        <div className="stack tight">
          <div className="row">
            <span className="h3 grow">
              {tr('事件流（最近', 'Event stream (latest ')}
              {events.length} {tr('条）', ' items)')}
            </span>
            <Button small variant="quiet" icon="refresh" onClick={history.reload}>
              {tr('重新读取', 'Reload')}
            </Button>
          </div>
          <ErrorNote error={history.error} onRetry={history.reload} />
          {events.length ? (
            <div className="stream" role="log" aria-live="polite">
              {events.map((event) => (
                <div key={event.sequence} className="ln">
                  <span className="s">#{event.sequence}</span>
                  <span className="k" title={event.kind}>
                    {event.kind}
                  </span>
                  <span className="p">{summarize(event.payload)}</span>
                </div>
              ))}
            </div>
          ) : (
            <span className="muted" style={{ fontSize: 12.5 }}>
              {history.loading ? tr('读取中…', 'Loading…') : tr('还没有事件。', 'No events yet.')}
            </span>
          )}
        </div>

        {/* Raw process stderr is never rendered: it may hold unredacted paths or secrets. */}
        {diagnostic ? (
          <div className="stack tight">
            <span className="h3">{tr('运行诊断', 'Runtime diagnostics')}</span>
            <RuntimeDiagnosticDetail diagnostic={diagnostic} />
          </div>
        ) : result && field(result, 'stderr') ? (
          <span className="muted" style={{ fontSize: 12.5 }}>
            {tr('这条旧记录保存了原始进程输出，为避免泄露敏感信息不再显示。', 'This older record kept raw process output, which is no longer shown to avoid exposing sensitive data.')}
          </span>
        ) : null}
      </div>
      {linking ? (
        <LinkTaskDialog
          project={project}
          session={s}
          onClose={() => setLinking(false)}
          onDone={() => {
            setLinking(false);
            tasks.reload();
          }}
        />
      ) : null}
      {handing ? (
        <HandoffDialog
          project={project}
          session={s}
          tasks={linked}
          operations={ops}
          onClose={() => setHanding(false)}
          onDone={() => {
            setHanding(false);
            tasks.reload();
          }}
        />
      ) : null}
    </section>
  );
}


function lastSequence(list: SessionEvent[] | undefined) {
  return list?.length ? list[list.length - 1].sequence : 0;
}
function merge(prev: SessionEvent[], next: SessionEvent[]) {
  const map = new Map(prev.map((event) => [event.sequence, event]));
  for (const event of next) map.set(event.sequence, event);
  return [...map.values()].sort((a, b) => a.sequence - b.sequence).slice(-400);
}
function pauseOriginLabel(origin: string): string {
  switch (origin) {
    case 'user_pause': return tr('用户暂停目标', 'Paused by user');
    case 'user_stop': return tr('用户停止目标', 'Stopped by user');
    case 'turn_error': return tr('回合异常自动暂停', 'Auto-paused after turn error');
    case 'runtime_shutdown': return tr('运行环境关闭自动暂停', 'Auto-paused on runtime shutdown');
    case 'resume_guard': return tr('恢复线程保护自动暂停', 'Auto-paused by thread resume guard');
    case 'fork_guard': return tr('分支保护自动暂停', 'Auto-paused by branch fork guard');
    case 'agent_or_unknown': return tr('来源未确认', 'Source unconfirmed');
    default: return origin;
  }
}
function summarize(payload: unknown) {
  if (payload === null || payload === undefined) return '';
  const record = payload as Record<string, unknown>;
  const pauseOrigin = field<string>(record, 'pause_origin');
  const nativeType = field<string>(record, 'native_type');
  if (pauseOrigin && (nativeType === 'crossnode/nativeGoalGuard' || nativeType === 'crossnode/nativeGoalState' || field<string>(record, 'codex_goal_id'))) {
    const label = tr(`目标变更：${pauseOriginLabel(pauseOrigin)}`, `Goal change: ${pauseOriginLabel(pauseOrigin)}`);
    const error = field<{ message?: string }>(record, 'error');
    return error?.message ? `${label} · ${error.message}`.slice(0, 600) : label;
  }
  const text = field<string>(record, 'text') ?? field<string>(record, 'message');
  if (typeof text === 'string') return text.length > 600 ? text.slice(0, 600) + '…' : text;
  const { native: _native, ...rest } = record;
  const out = pretty(rest, 600);
  return out === '{}' ? '' : out;
}

/* ---------- link & handoff ---------- */
