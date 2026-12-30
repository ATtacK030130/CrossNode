import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  api,
  describe,
  readLocal,
  time,
  writeLocal,
  useSnapshot,
  watchMobileChanges,
  type Chat,
  type Device,
  type Panel,
  type Pending,
  type Project,
  type SelectedFile,
} from './api.ts';
import { project, reduced, spring, standalone, velocityTracker } from './motion.ts';
import { Icon, Segments, Sheet } from './sheet.tsx';
import { Changes, ChatView, DiffView, TextPanel } from './chat.tsx';
import './mobile.css';

let pairToken = new URLSearchParams(location.hash.slice(1)).get('pair');
if (pairToken) history.replaceState(null, '', location.pathname + location.search);
document.addEventListener('touchstart', () => {}, { passive: true });
document.documentElement.classList.toggle('standalone-mode', standalone());
const colors = ['auto', 'light', 'dark'];
const appearance = () => Math.max(0, colors.indexOf(readLocal('mobile-appearance')));

function Pair({ onDevice }: { onDevice: (device: Device) => void }) {
  const [code, setCode] = useState(''),
    [error, setError] = useState('');
  const [checking, setChecking] = useState(true);
  const login = useCallback(
    async (value?: string) => {
      setChecking(true);
      setError('');
      try {
        const device = await (value ? api<Device>('pair/redeem', { code: value }) : api<Device>('session'));
        onDevice(device);
      } catch (e) {
        if (value || (e as { status?: number }).status !== 401) setError(describe(e));
      } finally {
        setChecking(false);
      }
    },
    [onDevice],
  );
  useEffect(() => {
    const value = pairToken;
    pairToken = null;
    void login(value || undefined);
  }, [login]);
  const installed = standalone();
  const field = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!checking && code.length === 8) void login(code);
      }}
    >
      <input
        aria-label="配对码"
        autoComplete="one-time-code"
        inputMode="numeric"
        placeholder="8 位配对码"
        value={code.replace(/^(\d{4})(\d+)/, '$1 $2')}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '').slice(0, 8);
          setCode(next);
          setError('');
          if (next.length === 8 && !checking) void login(next);
        }}
      />
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => void login(code.length === 8 ? code : undefined)} type="button">
            重试
          </button>
        </div>
      )}
      {checking && <small role="status">正在连接…</small>}
    </form>
  );
  return (
    <main className={'pair-page' + (installed ? ' standalone' : '')}>
      <div>
        {installed && (
          <>
            <h1>输入配对码</h1>
            {field}
          </>
        )}
        <svg
          className="link-art"
          aria-hidden="true"
          viewBox="0 0 320 144"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <rect x="26" y="23" width="150" height="92" rx="10" />
          <path d="M82 129h38M101 116v12M46 47l14 12-14 12m24 0h15" />
          <rect x="224" y="11" width="70" height="118" rx="13" />
          <path d="M249 23h20m-20 94h20" />
          <path
            stroke="var(--persimmon)"
            strokeWidth="6"
            d="M115 80h22l10-15 12 30 12-15h60l13-15 12 30 10-15h10"
          />
        </svg>
        {!installed && <h1>连接到电脑</h1>}
        <p>
          {installed
            ? '主屏 App 可能需要独立配对。请在电脑端「设置 › 手机访问」生成新码。'
            : '在电脑端打开「设置 › 手机访问」，扫描二维码或输入配对码。'}
        </p>
        {!installed && field}
      </div>
    </main>
  );
}

type Route = { project?: string; chat?: string; file?: SelectedFile };
const depth = (r: Route) => (r.file ? 3 : r.chat ? 2 : r.project ? 1 : 0);
const parentOf = (r: Route): Route =>
  r.file ? { project: r.project, chat: r.chat } : r.chat ? { project: r.project } : {};
function useNavigation() {
  const [route, setRoute] = useState<Route>(() => history.state?.mobile ?? {});
  const level = depth(route);
  const stage = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof spring> | null>(null);
  const pushFrom = useRef<number | null>(null);
  const inApp = useRef(false);
  const clear = useCallback(() => {
    motion.current?.stop();
    stage.current?.querySelectorAll<HTMLElement>('.page').forEach((el) => {
      el.style.transform = '';
      el.style.visibility = '';
      el.style.opacity = '';
      el.style.removeProperty('--dim');
    });
  }, []);
  const transition = useCallback((top: number, under: number, out: boolean) => {
    const pages = stage.current!.children;
    const current = pages[top] as HTMLElement,
      previous = pages[under] as HTMLElement;
    const width = stage.current!.clientWidth;
    current.style.visibility = previous.style.visibility = 'visible';
    const driver = spring(
      1,
      0.35,
      (x) => {
        const progress = x / width;
        if (reduced()) {
          current.style.opacity = String(1 - progress);
          previous.style.opacity = String(progress);
        } else {
          current.style.transform = `translateX(${x}px)`;
          previous.style.transform = `translateX(${(x - width) * 0.3}px)`;
          previous.style.setProperty('--dim', String((1 - progress) * 0.06));
        }
      },
      0,
      0.5,
    );
    driver.set(out ? 0 : width);
    motion.current = driver;
    return driver;
  }, []);
  useLayoutEffect(() => {
    const from = pushFrom.current;
    pushFrom.current = null;
    if (from !== null && level > from) {
      transition(level, from, false).to(0, { fade: 200, done: clear });
    }
    return clear;
  }, [level, route, clear, transition]);

  const go = useCallback(
    (next: Route) => {
      clear();
      pushFrom.current = level;
      history.pushState({ mobile: next, previous: route }, '');
      setRoute(next);
    },
    [route, level, clear],
  );
  const returnTo = useCallback(
    (next: Route, native = false) => {
      if (native || depth(next) >= level) {
        clear();
        setRoute(next);
        const el = stage.current!.children[depth(next)];
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
        return;
      }
      if (!motion.current?.moving) clear();
      const driver = motion.current?.moving ? motion.current : transition(level, depth(next), true);
      driver.to(stage.current!.clientWidth, {
        fade: 200,
        done: () => {
          clear();
          setRoute(next);
        },
      });
    },
    [clear, level, transition],
  );
  const back = useCallback(() => {
    if (history.state?.previous) {
      inApp.current = true;
      history.back();
    } else {
      const next = parentOf(route);
      history.replaceState({ mobile: next }, '');
      returnTo(next);
    }
  }, [returnTo, route]);
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      returnTo(event.state?.mobile ?? {}, !inApp.current);
      inApp.current = false;
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [returnTo]);
  useEffect(() => {
    if (!level || !standalone()) return;
    const el = stage.current!;
    let x = 0,
      y = 0,
      watching = false,
      drag: ReturnType<typeof spring> | null = null,
      tracker = velocityTracker();
    const down = (e: PointerEvent) => {
      if (depth(history.state?.previous ?? parentOf(route)) >= level) return;
      if (e.clientX - el.getBoundingClientRect().left > 20 || !e.isPrimary || reduced()) return;
      x = e.clientX;
      y = e.clientY;
      watching = true;
      tracker = velocityTracker();
      tracker.push(x, e.timeStamp);
    };
    const move = (e: PointerEvent) => {
      if (!watching) return;
      const dx = e.clientX - x;
      if (!drag) {
        if (Math.abs(e.clientY - y) > Math.max(10, dx)) {
          watching = false;
          return;
        }
        if (dx < 10) return;
        el.setPointerCapture(e.pointerId);
        clear();
        drag = transition(level, depth(history.state?.previous ?? parentOf(route)), true);
      }
      tracker.push(e.clientX, e.timeStamp);
      drag.set(Math.max(0, dx));
    };
    const end = (e: PointerEvent) => {
      watching = false;
      if (!drag) return;
      const v = tracker.velocity(e.timeStamp);
      const commit = e.type === 'pointerup' && drag.value + project(v) > el.clientWidth / 2;
      drag.to(commit ? el.clientWidth : 0, {
        velocity: v,
        done: () => {
          clear();
          if (!commit) return;
          if (history.state?.previous) history.back();
          else {
            const next = parentOf(route);
            history.replaceState({ mobile: next }, '');
            setRoute(next);
          }
        },
      });
      drag = null;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
    };
  }, [level, route, clear, transition]);
  return { route, go, back, stage, level };
}

const needs = (c: Chat) => c.attention === 'input' || c.attention === 'failed';
const title = (c: Chat) => c.title || '新会话';
function ChatRow({
  chat,
  choose,
  selected = false,
  projectName,
}: {
  chat: Chat;
  choose: (c: Chat) => void;
  selected?: boolean;
  projectName?: string;
}) {
  const active = !!chat.active_session_id,
    waiting = chat.attention === 'input';
  const mark = waiting
    ? 'wait'
    : chat.attention === 'failed'
      ? 'failed'
      : active
        ? 'live'
        : chat.unread
          ? 'unread'
          : '';
  const status = waiting
    ? '待回答'
    : chat.attention === 'failed'
      ? '失败'
      : active
        ? '运行中'
        : chat.unread
          ? '未读'
          : '';
  return (
    <button className={'list-row' + (selected ? ' selected' : '')} onClick={() => choose(chat)}>
      <i className={'dot ' + mark} />
      <span className="row-text">
        <strong>{title(chat)}</strong>
        <small>
          {[projectName || chat.agent_profile?.name, status, time(chat.last_activity_at)]
            .filter(Boolean)
            .join(' · ')}
        </small>
      </span>
      <Icon name="right" size={15} />
    </button>
  );
}
function ChatList({
  rows,
  select,
  selected,
  more,
  creating,
  create,
  recent,
  home,
}: {
  rows: Chat[];
  select: (c: Chat) => void;
  selected?: string;
  more?: () => void;
  creating: boolean;
  create?: () => void;
  recent?: ReactNode;
  home?: () => void;
}) {
  const [filter, setFilter] = useState(0),
    [query, setQuery] = useState('');
  const result = rows.filter(
    (c) =>
      (filter === 1 ? !!c.active_session_id : filter === 2 ? needs(c) : filter === 3 ? c.unread : true) &&
      title(c).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <Segments items={['全部', '运行中', '待处理', '未读']} index={filter} select={setFilter} />
      {rows.length > 10 && (
        <input
          className="search"
          type="search"
          value={query}
          placeholder="搜索会话"
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {!query && filter === 0 && recent}
      <div className="list-heading">
        <h2>项目会话</h2>
        {create && (
          <button className="create" disabled={creating} onClick={create}>
            <span>
              <Icon name="plus" size={14} />
              {creating ? '新建中…' : '新建'}
            </span>
          </button>
        )}
      </div>
      <div className="group">
        {result.map((chat) => (
          <ChatRow key={chat.id} chat={chat} choose={select} selected={chat.id === selected} />
        ))}
      </div>
      {!result.length && <p className="empty">{query || filter ? '没有符合条件的会话' : '此项目暂无会话'}</p>}
      {more && (
        <button className="earlier" onClick={more}>
          查看更早会话
        </button>
      )}
      {home && (
        <button className="all-projects" onClick={home}>
          <Icon name="folder" />
          所有项目
          <Icon name="right" size={14} />
        </button>
      )}
    </>
  );
}
function Page({ active, children, read = false }: { active: boolean; children: ReactNode; read?: boolean }) {
  return (
    <section
      className={'page' + (read ? ' reading' : '')}
      inert={!active}
      aria-hidden={!active}
      onScrollCapture={(event) => {
        const el = event.target as HTMLElement;
        if (!el.classList.contains('scroller')) return;
        event.currentTarget.classList.toggle('scrolled', el.scrollTop > 0);
        event.currentTarget.style.setProperty(
          '--collapse',
          String(Math.min(1, Math.max(0, el.scrollTop / 40))),
        );
      }}
    >
      {children}
    </section>
  );
}
function Header({
  back,
  label,
  detail,
  pending,
  menu,
  choose,
}: {
  back?: () => void;
  label: string;
  detail?: ReactNode;
  pending: boolean;
  menu: () => void;
  choose?: () => void;
}) {
  return (
    <header className="topbar thin">
      {back ? (
        <button className="icon" aria-label="返回" onClick={back}>
          <Icon name="back" size={22} />
        </button>
      ) : (
        <span className="icon" />
      )}
      {choose ? (
        <button className="nav-title" onClick={choose}>
          <strong>
            <span>{label}</span>
            <Icon name="down" size={12} />
          </strong>
          <small>{detail}</small>
        </button>
      ) : (
        <strong className="small-title">{label}</strong>
      )}
      <button className={'icon dots' + (pending ? ' flagged' : '')} aria-label="状态与设置" onClick={menu}>
        <span>
          <Icon name="more" size={20} />
        </span>
      </button>
    </header>
  );
}

function Status({
  device,
  offline,
  plain,
  pending,
  elicitation,
  theme,
  appearance,
  refresh,
}: {
  device: Device;
  offline: boolean;
  plain: boolean;
  pending?: Pending['projects'][number];
  elicitation: number;
  theme: number;
  appearance: (n: number) => void;
  refresh: () => void;
}) {
  const [operatorEnabled, setOperatorEnabled] = useState<boolean | null>(null);
  const [operatorBusy, setOperatorBusy] = useState(false);
  const [operatorError, setOperatorError] = useState('');
  const loadOperatorStatus = useCallback(async () => {
    setOperatorBusy(true);
    setOperatorError('');
    try {
      const res = await api<{ enabled: boolean }>('operator.status', {});
      if (typeof res?.enabled === 'boolean') {
        setOperatorEnabled(res.enabled);
      } else {
        setOperatorError('未能读取电脑外部接管状态。');
      }
    } catch (e) {
      setOperatorError(describe(e));
    } finally {
      setOperatorBusy(false);
    }
  }, []);
  useEffect(() => {
    let active = true;
    setOperatorBusy(true);
    setOperatorError('');
    void api<{ enabled: boolean }>('operator.status', {})
      .then((res) => {
        if (!active) return;
        if (typeof res?.enabled === 'boolean') {
          setOperatorEnabled(res.enabled);
        } else {
          setOperatorError('未能读取电脑外部接管状态。');
        }
      })
      .catch((e) => {
        if (active) setOperatorError(describe(e));
      })
      .finally(() => {
        if (active) setOperatorBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const toggleOperator = async () => {
    if (operatorEnabled === null || operatorBusy) return;
    setOperatorBusy(true);
    setOperatorError('');
    try {
      const next = await api<{ enabled: boolean }>('operator.set_enabled', {
        enabled: !operatorEnabled,
      });
      if (typeof next?.enabled === 'boolean') setOperatorEnabled(next.enabled);
    } catch (e) {
      setOperatorError(describe(e));
    } finally {
      setOperatorBusy(false);
    }
  };
  const tasks = [
    pending?.approvals && pending.approvals + ' 项审批',
    pending?.reconciliation && pending.reconciliation + ' 项结果待核对',
    elicitation && elicitation + ' 个表单或授权请求',
  ].filter(Boolean);
  return (
    <div className="settings">
      <div>
        <strong>实时同步</strong>
        <span>{offline ? '正在重连…' : '已连接'}</span>
      </div>
      <div>
        <strong>传输方式</strong>
        <span>{plain ? '未加密（HTTP）' : '已加密（HTTPS）'}</span>
      </div>
      {plain && <p>公共网络可能截获消息。可在电脑端「设置 › 手机访问」配置证书或外部 HTTPS 反代。</p>}
      <div>
        <strong>电脑端待处理</strong>
        <span>{tasks.length ? tasks.join('、') : pending?.error ? '暂未读取' : '暂无'}</span>
      </div>
      <div>
        <strong>{device.name}</strong>
        <span>{device.scope === 'operate' ? '可操作' : '仅查看'}</span>
      </div>
      <div>
        <strong>电脑外部接管</strong>
        <span>
          {operatorEnabled !== null
            ? operatorEnabled
              ? '启用中'
              : '已暂停'
            : operatorError
              ? '暂未读取'
              : '读取中…'}
        </span>
      </div>
      {operatorError && <p role="alert">{operatorError}</p>}
      {(operatorEnabled === null || (operatorError && device.scope !== 'operate')) && (
        <button
          className="setting-action"
          disabled={operatorBusy}
          onClick={() => void loadOperatorStatus()}
        >
          <Icon name="refresh" size={17} />
          重试读取外部接管状态
        </button>
      )}
      {operatorEnabled !== null && device.scope === 'operate' && (
        <button className="setting-action" disabled={operatorBusy} onClick={() => void toggleOperator()}>
          <Icon name="terminal" size={17} />
          {operatorEnabled ? '暂停电脑外部接管' : '恢复电脑外部接管'}
        </button>
      )}
      <h3>外观</h3>
      <Segments items={['自动', '浅色', '深色']} index={theme} select={appearance} />
      <button className="setting-action" onClick={refresh}>
        <Icon name="refresh" size={17} />
        立即刷新
      </button>
      <h3>
        <Icon name="share" size={16} />
        添加到主屏幕
      </h3>
      <p>
        在 Safari 中点按「分享」，选择「添加到主屏幕」。首次从主屏幕打开时，若提示配对，请在电脑端生成新码。
      </p>
    </div>
  );
}

function Workspace({
  device,
  theme,
  changeTheme,
}: {
  device: Device;
  theme: number;
  changeTheme: (n: number) => void;
}) {
  const { route, go, back, stage, level } = useNavigation();
  const [projects, setProjects] = useState<Project[]>([]),
    [recent, setRecent] = useState<Chat[]>([]);
  const [chats, setChats] = useState<Chat[]>([]),
    [chat, setChat] = useState<Chat>();
  const [more, setMore] = useState(false),
    [creating, setCreating] = useState(false);
  const [summary, setSummary] = useState<Pending>(),
    [elicitation, setElicitation] = useState(0);
  const [offline, setOffline] = useState(false),
    [reconnecting, setReconnecting] = useState(false);
  const [panel, setPanel] = useState<Panel>(),
    [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [poll, setPoll] = useState(0);
  const chatTick = tick + poll;
  const plain = location.protocol === 'http:';
  const warningKey = 'mobile-http-notice:' + device.id;
  const [warning, setWarning] = useState(() => plain && !readLocal(warningKey));
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const projectId = route.project,
    chatId = route.chat;
  const currentProject = projects.find((p) => p.id === projectId);
  const current =
    chat?.id === chatId ? chat : (chats.find((c) => c.id === chatId) ?? recent.find((c) => c.id === chatId));
  const rows = chats.filter((c) => c.project_id === projectId);
  const pending = summary?.projects.find((p) => p.project_id === projectId);
  const session = current?.active_session_id;
  const flagged =
    offline ||
    !!pending?.approvals ||
    !!pending?.reconciliation ||
    !!elicitation ||
    (!projectId && !!(summary?.approvals || summary?.reconciliation));
  const menu = () => {
    setWarning(false);
    setPanel({ kind: 'status' });
  };
  useEffect(() => {
    if (!warning) return;
    writeLocal(warningKey, '1');
    const timer = window.setTimeout(() => setWarning(false), 3000);
    return () => clearTimeout(timer);
  }, [warning, warningKey]);
  useEffect(() => {
    if (!offline) {
      setReconnecting(false);
      return;
    }
    const timer = window.setTimeout(() => setReconnecting(true), 3000);
    return () => clearTimeout(timer);
  }, [offline]);
  useEffect(() => watchMobileChanges(projectId, reload, setOffline), [projectId, reload]);
  useEffect(() => {
    if (!session || level !== 2) return;
    // A change notification already refreshes the active chat. Only poll after a quiet gap.
    const timer = window.setTimeout(() => {
      if (!document.hidden) setPoll((n) => n + 1);
    }, 2500);
    return () => clearTimeout(timer);
  }, [session, level, chatTick]);
  useEffect(() => {
    setElicitation(0);
  }, [chatId]);
  useEffect(() => setError(''), [projectId, chatId, chatTick]);
  const fail = (error: unknown) => setError(describe(error));
  const showProjectList = level === 1 || panel?.kind === 'switch';
  const showRecent = level === 0 || panel?.kind === 'switch';
  // In a quiet, connected chat the fallback only needs the current conversation and pending work.
  const directoryTick = showProjectList || offline || !currentProject?.open ? chatTick : tick;
  useSnapshot(
    JSON.stringify([projectId, showProjectList]),
    directoryTick,
    () => api<Project[]>('projects.list', {}),
    async (items, current) => {
      setProjects(items);
      if (!projectId || document.hidden) return;
      if (!items.find((p) => p.id === projectId)?.open) {
        await api('projects.open', { project_id: projectId });
        if (!current()) return;
        setProjects(items.map((p) => (p.id === projectId ? { ...p, open: true } : p)));
      }
      if (!showProjectList || document.hidden) return;
      const page = await api<Chat[]>('conversations.list', { project_id: projectId, limit: 50 });
      if (!current()) return;
      setChats((prev) => [
        ...page,
        ...prev.slice(50).filter((c) => c.project_id === projectId && !page.some((item) => item.id === c.id)),
      ]);
      setMore(page.length === 50);
    },
    fail,
  );
  useSnapshot('pending', chatTick, () => api<Pending>('pending.summary', {}), setSummary, fail);
  useSnapshot(
    showRecent ? 'recent' : null,
    chatTick,
    () => api<Chat[]>('conversations.list', { limit: 100 }),
    (value) => setRecent(value.sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at)).slice(0, 6)),
    fail,
  );
  useSnapshot(
    chatId ?? null,
    chatTick,
    () => api<Chat>('conversations.get', { conversation_id: chatId }),
    (next, current) => {
      setChat(next);
      if (next.unread && device.scope === 'operate' && !document.hidden)
        void api('conversations.mark_read', { conversation_id: chatId }).catch((error) => {
          if (current()) fail(error);
        });
    },
    fail,
  );
  const choose = (row: Chat) => {
    setPanel(undefined);
    if (row.id === chatId) return;
    setChat(row);
    go({ project: row.project_id, chat: row.id });
  };
  const diff = useCallback(
    (file: SelectedFile) => {
      setPanel(undefined);
      go({ project: projectId, chat: chatId, file });
    },
    [go, projectId, chatId],
  );
  const create = async () => {
    if (!projectId) return;
    setCreating(true);
    try {
      const policy = await api<{ default_work_location?: 'primary' | 'new_worktree' }>(
        'workspaces.policy.get',
        { project_id: projectId },
      ).catch(() => undefined);
      const workLocation =
        policy?.default_work_location === 'new_worktree' ? 'new_worktree' : 'primary';
      const row = await api<Chat>('conversations.create', {
        project_id: projectId,
        work_location: { kind: workLocation },
      });
      if (history.state?.mobile?.project === projectId) choose(row);
    } catch (e) {
      setPanel(undefined);
      setError(describe(e));
    } finally {
      setCreating(false);
    }
  };
  const earlier = async () => {
    try {
      const older = await api<Chat[]>('conversations.list', {
        project_id: projectId,
        before: rows.at(-1)?.id,
        limit: 50,
      });
      if (projectId !== history.state?.mobile?.project) return;
      setChats((prev) => [...prev, ...older.filter((row) => !prev.some((c) => c.id === row.id))]);
      setMore(older.length === 50);
    } catch (e) {
      setError(describe(e));
    }
  };
  const recents = (title: string) => (
    <>
      <h2>{title}</h2>
      <div className="group">
        {recent.map((c) => (
          <ChatRow
            key={c.id}
            chat={c}
            selected={chatId === c.id}
            projectName={projects.find((p) => p.id === c.project_id)?.name}
            choose={choose}
          />
        ))}
      </div>
    </>
  );
  const listProps = {
    rows,
    creating,
    create: device.scope === 'operate' ? create : undefined,
    more: more ? earlier : undefined,
    select: choose,
  };
  const actions = { pending: flagged, menu };
  return (
    <>
      <div className="stage" ref={stage}>
        <Page active={level === 0}>
          <Header label="最近" {...actions} />
          <div className="scroller catalog">
            <h1>最近</h1>
            {recents('最近会话')}
            <h2>项目</h2>
            <div className="group">
              {projects.map((p) => {
                const info = summary?.projects.find((row) => row.project_id === p.id);
                const desktop = (info?.approvals ?? 0) + (info?.reconciliation ?? 0);
                return (
                  <button className="list-row" key={p.id} onClick={() => go({ project: p.id })}>
                    <Icon name="folder" />
                    <span className="row-text">
                      <strong>{p.name}</strong>
                      <small>{p.root}</small>
                    </span>
                    {!!info?.questions && <small>{info.questions} 待回答</small>}
                    {!!desktop && <small>电脑端 {desktop}</small>}
                    <Icon name="right" size={15} />
                  </button>
                );
              })}
            </div>
          </div>
        </Page>
        <Page active={level === 1}>
          <Header back={back} label={currentProject?.name ?? '项目'} {...actions} />
          <div className="scroller catalog" key={projectId}>
            <h1>{currentProject?.name ?? '项目'}</h1>
            {projectId && <ChatList {...listProps} />}
          </div>
        </Page>
        <Page active={level === 2} read>
          <Header
            label={current ? title(current) : '会话'}
            back={back}
            choose={() => setPanel({ kind: 'switch' })}
            detail={
              <>
                <span>
                  {[currentProject?.name, current?.agent_profile?.name].filter(Boolean).join(' · ')}
                </span>
                {session && (
                  <>
                    <i className="dot live" />
                    运行中
                  </>
                )}
              </>
            }
            {...actions}
          />
          {current && (
            <ChatView
              key={current.id}
              chat={current}
              root={currentProject?.root ?? ''}
              device={device}
              show={setPanel}
              diff={diff}
              reload={reload}
              tick={chatTick}
              active={level === 2}
              onQuestions={setElicitation}
            />
          )}
        </Page>
        <Page active={level === 3} read>
          {route.file && route.chat && <DiffView selection={route.file} chatId={route.chat} back={back} />}
        </Page>
        {reconnecting && (
          <div className="status-strip thin" role="status">
            正在重连…
          </div>
        )}
        {!reconnecting && warning && (
          <div className="http-toast thin">
            HTTP 明文连接，公共网络有风险<button onClick={menu}>了解</button>
          </div>
        )}
        {error && (
          <div role="alert" className="load-error">
            {error}
            <button onClick={reload}>重试</button>
          </div>
        )}
      </div>
      {panel && (
        <Sheet
          title={
            panel.kind === 'status'
              ? '状态与设置'
              : panel.kind === 'switch'
                ? '切换会话'
                : panel.kind === 'changes'
                  ? '文件变更'
                  : panel.title
          }
          size={panel.kind === 'status' ? 'content' : panel.kind === 'text' ? 'large' : 'list'}
          dismiss={() => setPanel(undefined)}
        >
          {panel.kind === 'status' ? (
            <Status
              device={device}
              pending={
                projectId ? pending : summary && { ...summary, project_id: '', open: true, error: null }
              }
              offline={offline}
              plain={plain}
              elicitation={elicitation}
              theme={theme}
              appearance={changeTheme}
              refresh={() => {
                setPanel(undefined);
                reload();
              }}
            />
          ) : panel.kind === 'switch' ? (
            <ChatList
              {...listProps}
              selected={chatId}
              recent={recents('最近')}
              home={() => {
                setPanel(undefined);
                go({});
              }}
            />
          ) : panel.kind === 'changes' ? (
            <Changes summary={panel.summary} session_id={panel.session_id} open={diff} />
          ) : (
            <TextPanel text={panel.text} />
          )}
        </Sheet>
      )}
    </>
  );
}

function App() {
  const [device, setDevice] = useState<Device | null>(null),
    [theme, setTheme] = useState(appearance);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = colors[theme];
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta, i) => {
      meta.content = (theme === 0 ? i === 1 : theme === 2) ? '#0a0a0a' : '#f0eee6';
    });
  }, [theme]);
  useEffect(() => {
    const reset = () => {
      setDevice(null);
      history.replaceState(null, '');
    };
    const viewport = window.visualViewport;
    const resize = () => {
      const root = document.getElementById('root')!;
      const active = viewport && viewport.scale === 1;
      root.style.height = active ? viewport.height + 'px' : '';
      root.style.top = active ? viewport.offsetTop + 'px' : '';
    };
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('unpaired', reset);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('unpaired', reset);
    };
  }, []);
  return device ? (
    <Workspace
      device={device}
      theme={theme}
      changeTheme={(n) => {
        writeLocal('mobile-appearance', colors[n]);
        setTheme(n);
      }}
    />
  ) : (
    <Pair onDevice={setDevice} />
  );
}
createRoot(document.getElementById('root')!).render(<App />);
