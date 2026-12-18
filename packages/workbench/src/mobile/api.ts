import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type {
  Conversation,
  ConversationTurn,
  ProjectSummary,
  RpcData,
  SessionEvent,
} from '../../../client/src/index.ts';
import { extractLiveTextDelta } from '../lib-live-stream.ts';
export type { MobileDevice as Device } from '../../../coordinator/src/mobile-access.ts';
export type Chat = Conversation;
export type Turn = ConversationTurn;
export type Project = ProjectSummary;
export type Questions = RpcData<'questions.list'>;
export type Pending = RpcData<'pending.summary'>;
export type Summary = RpcData<'conversations.changes_summary'>;
export type FileRow = Summary['files'][number];
export type Detail = RpcData<'conversations.changes_detail'>;
export type SelectedFile = { file: FileRow; session_id?: string };
export type Panel =
  | { kind: 'changes'; summary: Summary; session_id?: string }
  | { kind: 'text'; title: string; text: string }
  | { kind: 'status' }
  | { kind: 'switch' };

export function readLocal(key: string) {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
export function writeLocal(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* Private browsing can still use in-memory drafts. */
  }
}
export const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0')).join('');
export const time = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
export const describe = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError) && e.name !== 'TimeoutError'
    ? e.message
    : '连接中断，请检查网络和电脑端手机访问状态后重试。';

export async function api<T>(method: string, params?: unknown): Promise<T> {
  const response = await fetch('./api/' + method, {
    ...(params === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Crossnode-Mobile': '1' },
          body: JSON.stringify(params),
        }),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 401 && method !== 'pair/redeem') window.dispatchEvent(new Event('unpaired'));
  if (!response.ok)
    throw Object.assign(new Error(result?.message || '电脑端未连接，请检查访问设置后重试。'), {
      rejected: result?.outcome === 'rejected',
      status: response.status,
    });
  if (result === null) throw Error('未收到完整结果，请刷新查看。');
  return result;
}

/** One active read and one trailing invalidation per resource. A slow read can still
 * update the screen when more events arrive, without holding up unrelated resources. */
export function snapshotReader(read: (current: () => boolean) => Promise<void>) {
  let closed = false, running = false, pending = false;
  const current = () => !closed;
  const refresh = async () => {
    if (closed || document.hidden) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      do {
        pending = false;
        await read(current);
      } while (pending && !closed && !document.hidden);
    } finally {
      running = false;
    }
  };
  return { refresh, close: () => { closed = true; } };
}

export function useSnapshot<T>(
  key: string | null,
  tick: number,
  load: () => Promise<T>,
  apply: (value: T, current: () => boolean) => void | Promise<void>,
  fail: (error: unknown) => void,
) {
  const run = useEffectEvent(async (current: () => boolean) => {
    try {
      const value = await load();
      if (current()) await apply(value, current);
    } catch (error) {
      if (current()) fail(error);
    }
  });
  const reader = useRef<ReturnType<typeof snapshotReader> | null>(null);
  useEffect(() => {
    if (key === null) return;
    const resource = snapshotReader((current) => run(current));
    reader.current = resource;
    return () => {
      resource.close();
      reader.current = null;
    };
  }, [key]);
  useEffect(() => { void reader.current?.refresh(); }, [key, tick]);
}

/** Restore a fresh snapshot even if the gateway cannot replay events missed while hidden. */
export function watchMobileChanges(projectId: string | undefined, reload: () => void, offline: (value: boolean) => void) {
  let stream: EventSource | undefined;
  let timer: number | undefined;
  const changed = () => {
    if (document.hidden || timer !== undefined) return;
    // Visibility, focus, online and SSE often arrive together on phone unlock.
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!document.hidden) reload();
    }, 100);
  };
  const close = () => {
    stream?.removeEventListener('changed', changed);
    stream?.close();
    stream = undefined;
    clearTimeout(timer);
    timer = undefined;
  };
  const connect = () => {
    if (stream || document.hidden) return;
    const source = new EventSource(
      './api/events' + (projectId ? '?project_id=' + encodeURIComponent(projectId) : ''),
    );
    stream = source;
    source.onopen = () => {
      if (source !== stream) return;
      offline(false);
      changed();
    };
    source.onerror = () => {
      if (source !== stream) return;
      offline(true);
      void api('session').catch(() => {});
    };
    source.addEventListener('changed', changed);
  };
  const visibility = () => {
    if (document.hidden) close();
    else {
      connect();
      changed();
    }
  };
  connect();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('online', changed);
  window.addEventListener('focus', changed);
  return () => {
    close();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('online', changed);
    window.removeEventListener('focus', changed);
  };
}

type Intent = {
  method: 'conversations.send' | 'conversations.interject';
  params: {
    conversation_id: string;
    id: string;
    idempotency_key: string;
    text: string;
    expected_revision?: number;
  };
};
export function useComposer({ chat, reload, device }: { chat: Chat; reload: () => void; device: string }) {
  const storage = 'mobile:' + device + ':' + chat.id + ':';
  const key = 'mobile-draft:' + device + ':' + chat.id;
  const [draft, setDraft] = useState(() => readLocal(key));
  useEffect(() => {
    writeLocal(key, draft);
  }, [key, draft]);
  const [pending, setPending] = useState<Intent[]>(() => {
    try {
      return Object.keys(localStorage)
        .filter((key) => key.startsWith(storage))
        .map((key) => JSON.parse(localStorage.getItem(key)!));
    } catch {
      return [];
    }
  });
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [stopping, setStopping] = useState(false);
  const forget = useCallback(
    (id: string) => {
      try {
        localStorage.removeItem(storage + id);
      } catch {
        /* Storage unavailable in private mode. */
      }
      setPending((items) => items.filter((item) => item.params.id !== id));
    },
    [storage],
  );
  const send = async (item: Intent) => {
    const { id } = item.params;
    setBusy((old) => [...old, id]);
    setError('');
    setReceipt('');
    try {
      localStorage.setItem(storage + id, JSON.stringify(item));
    } catch {
      setError('浏览器无法存储待确认消息，请在离开前核对发送结果。');
    }
    setPending((old) => (old.some((i) => i.params.id === id) ? old : [...old, item]));
    try {
      const result = await api<{ status?: string; error?: { message: string } }>(item.method, item.params);
      if (result.status === 'unknown') throw Error('插话状态未确认，请在会话中核对。');
      if (result.status === 'rejected')
        throw Object.assign(Error(result.error?.message || '这次插话未送达，请检查后重试。'), {
          rejected: true,
        });
      if (item.method === 'conversations.interject')
        setReceipt(result.status === 'queued' ? '插话已排队' : '已提交插话');
      forget(id);
      reload();
    } catch (e) {
      if ((e as { rejected?: boolean }).rejected) {
        forget(id);
        setDraft((value) =>
          value && value !== item.params.text ? item.params.text + '\n' + value : item.params.text,
        );
        setError(describe(e));
      } else {
        if (item.method === 'conversations.send') {
          const found = await api<Turn[]>('conversations.messages', {
            conversation_id: chat.id,
            turn_id: id,
          }).catch(() => []);
          if (found.some((turn) => turn.id === id)) {
            forget(id);
            setError('');
            reload();
          }
        }
      }
    } finally {
      setBusy((old) => old.filter((k) => k !== id));
    }
  };
  const cancel = async () => {
    setStopping(true);
    try {
      await api('conversations.cancel', { conversation_id: chat.id });
      reload();
    } catch (e) {
      setError(describe(e));
    } finally {
      setStopping(false);
    }
  };
  function submit() {
    if (!draft.trim()) {
      if (chat.active_session_id && !stopping) void cancel();
      return;
    }
    const params = { conversation_id: chat.id, id: token(), idempotency_key: token(), text: draft };
    setDraft('');
    void send(
      chat.active_session_id
        ? { method: 'conversations.interject', params }
        : { method: 'conversations.send', params: { ...params, expected_revision: chat.revision } },
    );
  }
  return {
    draft,
    setDraft,
    pending,
    busy,
    error,
    setError,
    receipt,
    setReceipt,
    stopping,
    forget,
    send,
    submit,
  };
}

type Step = { verb: string; target: string; status: string; output: string };
const str = (v: unknown) => (typeof v === 'string' ? v : '');
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
// Project tool evidence only, never serialize the native event or reasoning payload into the UI.
function observe(steps: Map<string, Step>, event: SessionEvent) {
  const p = record(event.payload),
    n = record(p.native),
    params = record(n.params);
  const item = record(params.item),
    update = record(params.update);
  function add(id: unknown, raw: unknown, input: unknown, status: string, output: unknown = '') {
    const key = String(id ?? event.sequence),
      prev = steps.get(key),
      a = record(input);
    const name = str(raw).replace(/^(mcp__crossnode__|crossnode_|mcp_crossnode_)/, '');
    const verb = /^(commands_exec|commands_start|Bash|commandExecution)$/.test(name)
      ? '运行'
      : /^(Read|files_read|images_read)$/.test(name)
        ? '读取'
        : /^(Write|Edit|changes_apply|fileChange)$/.test(name)
          ? '修改'
          : /^(files_search|Grep|Glob)$/.test(name)
            ? '搜索'
            : (prev?.verb ?? '调用');
    const paths = Array.isArray(a.paths) ? a.paths.filter((path) => typeof path === 'string').join('、') : '';
    const cmd = [a.executable, ...(Array.isArray(a.args) ? a.args : [])].map(str).filter(Boolean).join(' ');
    const target =
      str(a.command) ||
      cmd ||
      paths ||
      str(a.path) ||
      str(a.file_path) ||
      str(a.query) ||
      prev?.target ||
      name;
    if (!target) return;
    const data = record(record(output).data ?? output),
      result = record(data.result),
      io = record(result.output ?? data.output);
    const body =
      str(output) ||
      [str(io.stdout ?? data.stdout), str(io.stderr ?? data.stderr)].filter(Boolean).join('\n');
    const failed =
      data.error ||
      result.error ||
      data.status === 'failed' ||
      (typeof result.exit_code === 'number' && result.exit_code !== 0);
    const active = data.status === 'running' || data.status === 'accepted';
    steps.set(key, {
      verb,
      target,
      status: failed ? '失败' : active ? '运行中' : status,
      output: verb === '运行' ? body : '',
    });
  }
  if (event.kind === 'host.tool_result') add(p.request_id, p.tool, p.input, '已完成', p.result);
  if (item.type === 'commandExecution' || item.type === 'fileChange')
    add(
      item.id,
      item.type,
      item,
      item.status === 'failed' || Number(item.exitCode) > 0
        ? '失败'
        : n.method === 'item/completed'
          ? '已完成'
          : '运行中',
      item.aggregatedOutput,
    );
  if (n.method === 'item/tool/call') add(params.callId ?? n.id, params.tool, params.arguments, '运行中');
  if (n.method === 'crossnode/toolResult')
    add(params.callId ?? params.request_id, params.tool, params.input, '已完成', params.result);
  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
    add(
      update.toolCallId,
      update.name ?? update.title,
      update.rawInput,
      update.status === 'failed' ? '失败' : update.status === 'completed' ? '已完成' : '运行中',
      update.rawOutput,
    );
  const content = record(n.message).content;
  if (Array.isArray(content))
    for (const block of content.map(record)) {
      if (block.type === 'tool_use') add(block.id, block.name, block.input, '运行中');
      if (block.type === 'tool_result')
        add(block.tool_use_id, null, {}, block.is_error ? '失败' : '已完成', block.content);
    }
}
export function stepSummary(steps: Step[]) {
  const count = (verb: string) => steps.filter((s) => s.verb === verb).length;
  return [
    ['运行', '条命令'],
    ['读取', '个文件'],
    ['修改', '个文件'],
    ['搜索', '次'],
    ['调用', '个工具'],
  ]
    .filter(([verb]) => count(verb))
    .map(([verb, unit]) => verb + ' ' + count(verb) + ' ' + unit)
    .join(' · ');
}
/** Pause between pages, keeping the in-memory cursor through background/foreground cycles. */
export function pollActivity(live: boolean, read: () => Promise<number>, fail: (error: unknown) => void) {
  let timer: number | undefined;
  let closed = false, reading = false, done = false;
  async function poll() {
    if (closed || reading || done || document.hidden) return;
    reading = true;
    let delay = 2500;
    try {
      const count = await read();
      done = !live && count < 200;
      delay = count === 200 ? 0 : 750;
    } catch (error) {
      if (!closed) fail(error);
      done = !live;
    } finally {
      reading = false;
    }
    if (done) document.removeEventListener('visibilitychange', visibility);
    else if (!closed && !document.hidden) timer = window.setTimeout(poll, delay);
  }
  function visibility() {
    clearTimeout(timer);
    if (!document.hidden) void poll();
  }
  document.addEventListener('visibilitychange', visibility);
  void poll();
  return () => {
    closed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibility);
  };
}

export function useActivity(session: string, live: boolean, load: boolean, retry: number) {
  const [view, setView] = useState({ steps: [] as Step[], text: '', id: '', error: '' });
  useEffect(() => {
    if (!load || !session) return;
    let closed = false,
      after = 0,
      text = '',
      id = '';
    const steps = new Map<string, Step>();
    const stop = pollActivity(
      live,
      async () => {
        const events = await api<SessionEvent[]>('sessions.events', {
          session_id: session,
          after,
          limit: 200,
        });
        if (closed) return 0;
        for (const event of events) {
          observe(steps, event);
          if (live) {
            const part = extractLiveTextDelta(session, event);
            if (part.kind === 'delta') {
              if (part.messageId && part.messageId !== id) {
                id = part.messageId;
                text = '';
              }
              text += part.text;
            } else if (part.kind === 'structural') {
              const native = record(record(event.payload).native);
              if (record(native.event).type === 'message_start' || native.method === 'item/started') {
                id = '';
                text = '';
              }
            }
          }
          after = event.sequence;
        }
        setView({
          steps: [...steps.values()].map((step) =>
            !live && step.status === '运行中' ? { ...step, status: '未确认' } : step,
          ),
          text,
          id,
          error: '',
        });
        return events.length;
      },
      (e) => setView((old) => ({ ...old, error: describe(e) })),
    );
    return () => {
      closed = true;
      stop();
    };
  }, [session, live, load, retry]);
  return view;
}
