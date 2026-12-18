import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { parseMarkdown, safeHref, type Block, type Inline } from '../lib-markdown.ts';
import { highlightSafe } from '../lib-highlight.ts';
import { fileRefFromCode, fileRefFromHref, fileName, lineSuffix, type FileRef } from '../lib-file-refs.ts';
import type { AsyncUserInputQuestion } from '../../../contracts/src/assistant-output.ts';
import {
  api,
  describe,
  token,
  stepSummary,
  time,
  useActivity,
  useComposer,
  useSnapshot,
  type Chat,
  type Turn,
  type Device,
  type Summary,
  type Panel,
  type Questions,
  type SelectedFile,
  type Detail,
} from './api.ts';
import { Icon } from './sheet.tsx';
import { reduced, spring } from './motion.ts';

type Open = (panel: Panel) => void;
type Diff = (file: SelectedFile) => void;
const FileContext = createContext<(ref: FileRef) => void>(() => {});
function Reference({ file, children }: { file: FileRef; children?: ReactNode }) {
  const select = useContext(FileContext);
  return (
    <button className="file-ref" onClick={() => select(file)} title={file.path + lineSuffix(file)}>
      <Icon name="file" size={14} />
      <span>{children || fileName(file.path) + lineSuffix(file)}</span>
    </button>
  );
}
function inline(items: Inline[]): ReactNode {
  return items.map((item, i) => {
    switch (item.t) {
      case 'br':
        return <br key={i} />;
      case 'text':
        return item.v;
      case 'math':
        return <code key={i}>{item.v}</code>;
      case 'code': {
        const ref = fileRefFromCode(item.v);
        return ref ? <Reference key={i} file={ref} /> : <code key={i}>{item.v}</code>;
      }
      case 'img':
        return item.alt;
      case 'link': {
        const href = safeHref(item.href);
        if (href)
          return (
            <a key={i} href={href} rel="noreferrer" target="_blank">
              {inline(item.c)}
            </a>
          );
        const ref = fileRefFromHref(item.href);
        return ref ? (
          <Reference key={i} file={ref}>
            {inline(item.c)}
          </Reference>
        ) : (
          <span key={i}>{inline(item.c)}</span>
        );
      }
      default: {
        const Tag = item.t;
        return <Tag key={i}>{inline(item.c)}</Tag>;
      }
    }
  });
}
function blocks(items: Block[]): ReactNode {
  return items.map((item, i) => {
    switch (item.t) {
      case 'heading':
        return <h3 key={i}>{inline(item.c)}</h3>;
      case 'para':
        return <p key={i}>{inline(item.c)}</p>;
      case 'hr':
        return <hr key={i} />;
      case 'math':
        return <pre key={i}>{item.text}</pre>;
      case 'quote':
        return <blockquote key={i}>{blocks(item.blocks)}</blockquote>;
      case 'code':
        return (
          <pre key={i}>
            <code>
              {highlightSafe(item.text, item.lang).map((part, j) => (
                <span key={j} className={part.k}>
                  {part.v}
                </span>
              ))}
            </code>
          </pre>
        );
      case 'table':
        return (
          <div className="table" key={i}>
            <table>
              <thead>
                <tr>
                  {item.head.map((cell, j) => (
                    <th key={j}>{inline(cell)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {item.rows.map((row, j) => (
                  <tr key={j}>
                    {row.map((cell, k) => (
                      <td key={k}>{inline(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'list': {
        const List = item.ordered ? 'ol' : 'ul';
        return (
          <List key={i} start={item.ordered ? item.start : undefined}>
            {item.items.map((li, j) => (
              <li key={j}>
                {li.checked === null ? null : li.checked ? '☑ ' : '☐ '}
                {blocks(li.blocks)}
              </li>
            ))}
          </List>
        );
      }
    }
  });
}
const Markdown = memo(({ text }: { text: string }) => (
  <div className="markdown">{blocks(parseMarkdown(text))}</div>
));

function Copy({ text, show }: { text: string; show?: Open }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // The IP/HTTP mode often lacks async clipboard support.
      const field = document.createElement('textarea');
      field.className = 'copy-target';
      field.readOnly = true;
      field.value = text;
      document.body.append(field);
      try {
        field.select();
        ok = document.execCommand('copy');
      } catch {
        /* Fall through to selectable text. */
      }
      field.remove();
    }
    if (!ok) {
      show?.({ kind: 'text', title: '长按文字即可复制', text });
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1200);
  }
  return (
    <button
      onClick={copy}
      title={copied ? '已复制' : '复制'}
      aria-label={copied ? '已复制' : '复制'}
      className={copied ? 'icon success' : 'icon'}
    >
      <Icon name={copied ? 'check' : 'copy'} size={16} />
    </button>
  );
}
export function TextPanel({ text }: { text: string }) {
  return (
    <div className="text-panel">
      <pre className="selectable">{text}</pre>
      <div>
        <small>可长按选择文字</small>
        <Copy text={text} />
      </div>
    </div>
  );
}
function Disclosure({
  icon,
  label,
  children,
  load,
}: {
  icon: 'activity' | 'plan';
  label: string;
  children: ReactNode;
  load?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const driver = useRef<ReturnType<typeof spring> | null>(null);
  useLayoutEffect(() => {
    const el = box.current!,
      content = el.firstElementChild!;
    const height = (driver.current ??= spring(
      1,
      0.3,
      (x) => {
        el.style.height = x + 'px';
      },
      0,
      0.5,
    ));
    const measure = () => height.to(expanded ? content.getBoundingClientRect().height : 0);
    measure();
    const observer = new ResizeObserver(measure);
    if (expanded) observer.observe(content);
    return () => {
      observer.disconnect();
      height.stop();
    };
  }, [expanded]);
  return (
    <div className="disclosure">
      <button
        className="disclosure-row"
        aria-expanded={expanded}
        onClick={() => {
          load?.();
          setExpanded((v) => !v);
        }}
      >
        <Icon name={icon} size={16} />
        <span>{label}</span>
        <Icon name="right" size={14} />
      </button>
      <div className="reveal" inert={!expanded} ref={box}>
        <div className="disclosure-body">{children}</div>
      </div>
    </div>
  );
}
export function Stats({ value }: { value: { additions: number | null; deletions: number | null } }) {
  return (
    <span className="stats">
      {value.additions != null && <b>+{value.additions}</b>}
      {value.deletions != null && <b>−{value.deletions}</b>}
    </span>
  );
}
function Stamp({ turn, copy, show }: { turn: Turn; copy: string; show: Open }) {
  const [stamp, setStamp] = useState(false);
  const ms = turn.timing?.elapsed_ms;
  const label =
    ms == null
      ? ''
      : ms < 60000
        ? Math.max(1, Math.round(ms / 1000)) + ' 秒'
        : Math.floor(ms / 60000) + ' 分 ' + (Math.floor(ms / 1000) % 60) + ' 秒';
  const timer = useRef<number>(0);
  const clear = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <footer
      className="response-foot"
      onPointerDown={() => {
        clear();
        timer.current = window.setTimeout(() => setStamp(true), 420);
      }}
      onPointerUp={() => {
        clear();
        timer.current = window.setTimeout(() => setStamp(false), 1800);
      }}
      onPointerCancel={clear}
    >
      {copy && <Copy text={copy} show={show} />}
      <span title={time(turn.created_at)}>
        {stamp
          ? time(turn.created_at)
          : [
              turn.status === 'cancelled' ? '已中断' : turn.status === 'failed' ? '失败' : '',
              label && '用时 ' + label,
            ]
              .filter(Boolean)
              .join(' · ')}
      </span>
    </footer>
  );
}
function speaker(turn: Turn, chat: Chat) {
  const profile = turn.session?.agent_profile;
  const raw = turn.session?.provider || chat.agent_profile?.provider || 'Agent';
  const name = raw === 'dsh' ? 'DeepSeek' : raw[0]?.toUpperCase() + raw.slice(1);
  return [name, profile?.model ?? chat.runtime_options?.model ?? chat.agent_profile?.model]
    .filter(Boolean)
    .join(' · ');
}
function Reply({
  turn,
  previous,
  chat,
  show,
  live,
  recent,
  summary,
  operate,
  isLatest,
  reload,
}: {
  turn: Turn;
  previous?: Turn;
  chat: Chat;
  show: Open;
  live: boolean;
  recent: boolean;
  summary?: Summary;
  operate: boolean;
  isLatest: boolean;
  reload: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const structured = turn.assistant_output;
  const messages = structured?.messages.filter((m) => m.text.trim() || m.questions?.length) ?? [];
  const progress = messages.filter(
    (m) =>
      m.id !== structured?.final_message_id &&
      !m.questions?.length &&
      (m.channel === 'progress' || (structured?.final_message_id && m.channel === 'answer')),
  );
  const responses = messages.filter((m) => !progress.includes(m));
  const [retry, setRetry] = useState(0);
  const feed = useActivity(turn.session_id, live, live || recent || opened, retry);
  const steps = feed.steps,
    overview = stepSummary(steps);
  const plan = structured?.plan;
  const last = responses.at(-1);
  const text = messages.length ? responses.map((m) => m.text) : [turn.assistant_text || ''];
  // A delta may overlap the snapshot. Only extend the matching message.
  if (live && feed.text && (!messages.length || (last && !last.questions?.length && (!feed.id || feed.id === last.id)))) {
    const base = text.at(-1) ?? '';
    if (feed.text.startsWith(base)) text[text.length - 1] = feed.text;
  }
  const copy = text.join('\n\n');
  const source = turn.changes_summary?.files.length ? turn.changes_summary : summary;
  const name = speaker(turn, chat);
  return (
    <article className="turn">
      {turn.text && <div className="bubble">{turn.text}</div>}
      {turn.attachments?.map((item) => (
        <small key={item.artifact_id}>附件 · {item.name}</small>
      ))}
      {(!previous || speaker(previous, chat) !== name) && <div className="speaker">{name}</div>}
      {(progress.length > 0 || steps.length > 0 || (!recent && !!turn.session)) && (
        <Disclosure icon="activity" load={() => setOpened(true)} label={overview || '执行过程'}>
          {progress.map((m) => (
            <Markdown key={m.id} text={m.text} />
          ))}
          {steps.map((step, i) => {
            const content = (
              <>
                <span>{step.verb}</span>
                <code>{step.target}</code>
                <small className={step.status === '失败' ? 'failure' : ''}>{step.status}</small>
              </>
            );
            return step.output ? (
              <button
                key={i}
                className="step"
                onClick={() =>
                  show({ kind: 'text', title: '命令输出', text: '$ ' + step.target + '\n\n' + step.output })
                }
              >
                {content}
                <Icon name="right" size={14} />
              </button>
            ) : (
              <div className="step" key={i}>
                {content}
              </div>
            );
          })}
          {feed.error && <button onClick={() => setRetry((n) => n + 1)}>{feed.error} 重试</button>}
          {!steps.length && !progress.length && !feed.error && <small>未记录工具步骤</small>}
        </Disclosure>
      )}
      {plan?.items.length ? (
        <Disclosure
          icon="plan"
          label={
            '计划 ' + plan.items.filter((i) => i.status === 'completed').length + '/' + plan.items.length
          }
        >
          {plan.items.map((i) => (
            <div className="plan-item" key={i.key}>
              {i.status === 'completed' ? (
                <Icon name="check" size={16} />
              ) : (
                <i className={'dot ' + (i.status === 'in_progress' ? 'live' : '')} />
              )}
              {i.text}
            </div>
          ))}
        </Disclosure>
      ) : null}
      <div className={'reply' + (live ? ' streaming' : '')}>
        {text.map((value, i) => {
          const msg = responses[i];
          if (msg?.questions?.length) {
            const canReply = operate && isLatest && (live || !chat.active_session_id);
            const hasLaterInput = !!structured?.input_anchors?.some(
              (anchor) =>
                anchor.event_sequence !== undefined &&
                msg.event_sequence !== undefined &&
                anchor.event_sequence > msg.event_sequence,
            );
            return (
              <MobileAsyncQuestionCard
                key={msg.id}
                chat={chat}
                questions={msg.questions}
                live={live}
                answered={hasLaterInput}
                canReply={canReply && !hasLaterInput}
                reload={reload}
              />
            );
          }
          return value ? <Markdown key={msg?.id ?? i} text={value} /> : null;
        })}
      </div>
      {turn.error && <p className="failure">{turn.error.message}</p>}
      {(structured?.truncated || (!structured && turn.output_truncated)) && (
        <small>记录只保留了部分回复</small>
      )}
      {source && source.files.length > 0 && (
        <button
          className="disclosure-row"
          onClick={() =>
            show({
              kind: 'changes',
              summary: source,
              session_id: source === turn.changes_summary ? turn.session_id : undefined,
            })
          }
        >
          <Icon name="changes" size={16} />
          <span>修改 {source.files.length} 个文件</span>
          <Stats value={source} />
          <Icon name="right" size={14} />
        </button>
      )}
      {!live && <Stamp turn={turn} copy={copy} show={show} />}
    </article>
  );
}

export function Changes({
  summary,
  session_id,
  open,
}: {
  summary: Summary;
  session_id?: string;
  open: Diff;
}) {
  const groups = new Map<string, Summary['files']>();
  for (const f of summary.files) {
    const folder = f.path.slice(0, Math.max(0, f.path.lastIndexOf('/'))) || '项目根目录';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder)!.push(f);
  }
  return (
    <div className="files">
      <div>
        {summary.files.length} 个文件 <Stats value={summary} />
      </div>
      {[...groups].map(([dir, files]) => (
        <section key={dir}>
          <h3>{dir}</h3>
          {files.map((file) => (
            <button className="list-row" key={file.id} onClick={() => open({ file, session_id })}>
              <Icon name="file" size={16} />
              <code>{fileName(file.path)}</code>
              <Stats value={file} />
              <Icon name="right" size={14} />
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

function patch(text: string) {
  let before = 0,
    after = 0,
    inHunk = false;
  return text.split('\n').map((line, i) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inHunk = true;
    }
    if (line.startsWith('diff --git ')) inHunk = false;
    if (!inHunk || hunk || !/^[-+ ]/.test(line))
      return (
        <div className="hunk" key={i}>
          {line}
        </div>
      );
    const add = line[0] === '+',
      del = line[0] === '-';
    return (
      <div className={'patch-row ' + (add ? 'add' : del ? 'del' : '')} key={i}>
        <span>{add ? '' : before++}</span>
        <span>{del ? '' : after++}</span>
        <b>{line[0]}</b>
        <code>{line.slice(1) || ' '}</code>
      </div>
    );
  });
}
export function DiffView({
  selection,
  chatId,
  back,
}: {
  selection: SelectedFile;
  chatId: string;
  back: () => void;
}) {
  const { file, session_id } = selection;
  const [detail, setDetail] = useState<Detail>();
  const [wrap, setWrap] = useState(true),
    [error, setError] = useState(''),
    [tick, retry] = useState(0);
  useEffect(() => {
    let stale = false;
    void api<Detail>('conversations.changes_detail', {
      conversation_id: chatId,
      file_id: file.id,
      session_id,
    })
      .then((data) => {
        if (!stale) {
          setDetail(data);
          setError('');
        }
      })
      .catch((e) => {
        if (!stale) setError(describe(e));
      });
    return () => {
      stale = true;
    };
  }, [file.id, session_id, chatId, tick]);
  return (
    <>
      <header className="topbar thin">
        <button aria-label="返回" className="icon" onClick={back}>
          <Icon name="back" size={22} />
        </button>
        <div className="diff-title">
          <strong>{fileName(file.path)}</strong>
          <Stats value={file} />
        </div>
        <button className="wrap-toggle" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          <Icon name="wrap" size={16} />
          折行
        </button>
      </header>
      <div className="scroller diff-scroll">
        <div className="path">{file.path}</div>
        {error ? (
          <button onClick={() => retry((n) => n + 1)}>{error} 重试</button>
        ) : !detail ? (
          <p>正在读取差异…</p>
        ) : !detail.changes.length ? (
          <p>此文件没有差异记录。</p>
        ) : null}
        {detail?.changes.map((change) => (
          <section key={change.id}>
            <small>
              {time(change.created_at)}
              {change.diff_scope === 'fragment' ? ' · 局部片段' : ''}
              {change.diff_truncated ? ' · 差异记录已截断' : ''}
            </small>
            {change.diff ? (
              <div className={wrap ? 'patch wrap' : 'patch'}>{patch(change.diff)}</div>
            ) : (
              <p>{change.diff === null ? '未记录可显示的差异' : '没有文本变化'}</p>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
type Question = Questions[number];
function MobileAsyncQuestionCard({
  chat,
  questions,
  live,
  answered,
  canReply,
  reload,
}: {
  chat: Chat;
  questions: ReadonlyArray<AsyncUserInputQuestion>;
  live: boolean;
  answered: boolean;
  canReply: boolean;
  reload: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [open, setOpen] = useState(!answered);
  const resolved = answered || sent;
  const interactive = canReply && !resolved;
  return (
    <section className="question">
      <button className="question-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {resolved
          ? '异步提问 · 已回复'
          : live
            ? '异步提问 · 运行中，回复将立即插话'
            : '异步提问'}
        <Icon name={open ? 'down' : 'right'} size={14} />
      </button>
      <form
        hidden={!open}
        className="questions"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!interactive || busy) return;
          const form = new FormData(event.currentTarget);
          const parts = questions
            .map((q, i) => {
              const picked = String(form.get('choice-' + i) ?? '').trim();
              const custom = String(form.get('text-' + i) ?? '').trim();
              const answer = custom || picked;
              if (!answer) return '';
              return questions.length === 1 ? answer : `${i + 1}. ${q.title}: ${answer}`;
            })
            .filter(Boolean);
          const replyText = parts.join('\n').trim();
          if (!replyText) return;
          setBusy(true);
          setError('');
          try {
            if (live) {
              await api('conversations.interject', {
                conversation_id: chat.id,
                id: token(),
                idempotency_key: token(),
                text: replyText,
                mode: 'steer',
                interrupt_if_unsteerable: false,
              });
            } else {
              await api('conversations.send', {
                conversation_id: chat.id,
                id: token(),
                expected_revision: chat.revision,
                idempotency_key: token(),
                text: replyText,
              });
            }
            setSent(true);
            reload();
          } catch (e) {
            setError(describe(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {questions.map((q, i) => (
          <fieldset key={i}>
            <legend>{q.title}</legend>
            {q.options?.map((opt) => (
              <label key={opt}>
                {interactive && <input type="radio" name={'choice-' + i} value={opt} />}
                <span>{opt}</span>
                {interactive && <Icon name="check" />}
              </label>
            ))}
            {interactive && (
              <input name={'text-' + i} placeholder="或输入自定义回答" aria-label={q.title} type="text" />
            )}
          </fieldset>
        ))}
        {interactive && (
          <button className="ink" disabled={busy}>
            {busy ? '发送中…' : live ? '插话回复' : '发送回复'}
          </button>
        )}
        {error && <div role="alert">{error}</div>}
      </form>
    </section>
  );
}
function QuestionCard({ item, operate, reload }: { item: Question; operate: boolean; reload: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);
  if (item.elicitation) return <p className="pill">这是表单/授权请求，需要在电脑端处理</p>;
  return (
    <section className="question">
      <button className="question-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Agent 在等你回答
        <Icon name={open ? 'down' : 'right'} size={14} />
      </button>
      <form
        hidden={!open}
        className="questions"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const answer = item.questions.map((q, i) => ({
            id: q.id,
            selected: form.getAll('choice-' + i),
            custom: form.get('text-' + i) || undefined,
          }));
          setBusy(true);
          try {
            await api('questions.answer', {
              project_id: item.project_id,
              question_id: item.id,
              answer,
              idempotency_key: token(),
            });
            reload();
          } catch (e) {
            setError(describe(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {item.questions.map((q, i) => (
          <fieldset key={q.id}>
            <legend>{q.question}</legend>
            {q.detail && <p>{q.detail}</p>}
            {q.options?.map((opt) => (
              <label key={opt.label}>
                {operate && (
                  <input
                    type={q.multi_select ? 'checkbox' : 'radio'}
                    name={'choice-' + i}
                    value={opt.label}
                  />
                )}
                <span>
                  {opt.label}
                  {opt.description && <small>{opt.description}</small>}
                </span>
                {operate && <Icon name="check" />}
              </label>
            ))}
            {operate && (q.allow_custom || !q.options?.length) && (
              <input
                name={'text-' + i}
                placeholder="输入回答"
                aria-label={q.question}
                type={q.secret ? 'password' : 'text'}
              />
            )}
          </fieldset>
        ))}
        {operate && (
          <button className="ink" disabled={busy}>
            {busy ? '提交中…' : '提交回答'}
          </button>
        )}
        {error && <div role="alert">{error}</div>}
      </form>
    </section>
  );
}

function Composer({
  chat,
  reload,
  device,
  scrollEnd,
}: {
  chat: Chat;
  reload: () => void;
  device: Device;
  scrollEnd: () => void;
}) {
  const composer = useComposer({ chat, reload, device: device.id });
  const { draft, setDraft, busy, pending, forget, send, error, setError, receipt, setReceipt, stopping } =
    composer;
  const stop = !!chat.active_session_id && !draft.trim();
  const text = useRef<HTMLTextAreaElement>(null),
    button = useRef<HTMLSpanElement>(null);
  const shape = useRef<ReturnType<typeof spring> | null>(null);
  useLayoutEffect(() => {
    const field = text.current!;
    field.style.height = 'auto';
    field.style.height = field.scrollHeight + 'px';
  }, [draft]);
  useLayoutEffect(() => {
    const el = button.current!;
    shape.current ??= spring(1, 0.25, (x) => {
      el.style.transform = `scale(${0.8 + 0.2 * x})`;
      el.style.opacity = String(x);
    });
    const anim = shape.current;
    anim.set(0);
    anim.to(1);
    return () => anim.stop();
  }, [stop]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(''), 2200);
    return () => clearTimeout(timer);
  }, [receipt, setReceipt]);
  return (
    <>
      {pending.map((item) => (
        <div className="pill pending" key={item.params.id}>
          <span>
            {busy.includes(item.params.id) ? '发送中' : '未确认'} · {item.params.text}
          </span>
          {!busy.includes(item.params.id) && (
            <>
              <button onClick={() => void send(item)}>重试</button>
              <button onClick={() => forget(item.params.id)}>忽略</button>
            </>
          )}
        </div>
      ))}
      {error && (
        <div className="pill" role="alert">
          {error}
          <button onClick={() => setError('')}>收起</button>
        </div>
      )}
      {receipt && <div className="pill">{receipt}</div>}
      {chat.active_session_id && draft.trim() && <div className="pill">将作为插话发送</div>}
      <form
        className="composer thin"
        onSubmit={(e) => {
          e.preventDefault();
          composer.submit();
          if (!stop) scrollEnd();
        }}
      >
        <textarea
          ref={text}
          aria-label="输入消息"
          rows={1}
          placeholder={chat.active_session_id ? '补充一条消息…' : '给 Agent 发消息…'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          className="send icon"
          aria-label={stop ? '停止' : chat.active_session_id ? '插话' : '发送'}
          disabled={stop ? stopping : !draft.trim()}
        >
          <span ref={button}>
            {stop ? (
              <svg width="14" height="14" viewBox="0 0 14 14">
                <rect x="1" y="1" width="12" height="12" fill="currentColor" rx="2" />
              </svg>
            ) : (
              <Icon name="up" size={20} />
            )}
          </span>
        </button>
      </form>
    </>
  );
}

export function ChatView({
  chat,
  root,
  device,
  tick,
  reload,
  show,
  diff,
  active,
  onQuestions,
}: {
  chat: Chat;
  root: string;
  device: Device;
  tick: number;
  reload: () => void;
  show: Open;
  diff: Diff;
  active: boolean;
  onQuestions: (count: number) => void;
}) {
  const id = chat.id,
    project = chat.project_id;
  const [turns, setTurns] = useState<Turn[]>(),
    [questions, setQuestions] = useState<Questions>([]);
  const [summary, setSummary] = useState<Summary>(),
    [error, setError] = useState('');
  const [more, setMore] = useState(false),
    [loading, setLoading] = useState(false),
    [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null),
    dock = useRef<HTMLDivElement>(null),
    tail = useRef<HTMLDivElement>(null);
  const sticky = useRef(true),
    prepend = useRef<number | null>(null);
  const operate = device.scope === 'operate';
  const follow = useCallback((smooth = false) => {
    const el = scroll.current;
    if (!el) return;
    sticky.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced() ? 'smooth' : 'instant' });
    setAway(false);
  }, []);
  useLayoutEffect(() => {
    const el = scroll.current!,
      composer = dock.current!;
    const resize = new ResizeObserver(() => {
      el.parentElement!.style.setProperty('--dock', composer.offsetHeight + 'px');
      if (sticky.current) follow();
    });
    resize.observe(composer);
    resize.observe(el);
    resize.observe(tail.current!);
    return () => resize.disconnect();
  }, [follow]);
  useLayoutEffect(() => {
    const el = scroll.current!;
    if (prepend.current !== null) {
      el.scrollTop += el.scrollHeight - prepend.current;
      prepend.current = null;
    } else if (sticky.current) follow();
  }, [turns, follow]);
  const key = active ? id : null;
  const fail = (error: unknown) => setError(describe(error));
  const params = { conversation_id: id };
  useSnapshot(
    key,
    tick,
    () => api<Turn[]>('conversations.messages', { ...params, limit: 30 }),
    (rows) => {
      setError('');
      setTurns((prev) => {
        const overlap = prev?.findIndex((turn) => turn.id === rows[0]?.id) ?? -1;
        return overlap > 0 ? [...prev!.slice(0, overlap), ...rows] : rows;
      });
      setMore(rows.length === 30);
    },
    fail,
  );
  useSnapshot(
    key,
    tick,
    () => api<Questions>('questions.list', { ...params, project_id: project }),
    (rows) => {
      setQuestions(rows);
      onQuestions(rows.filter((item) => item.elicitation).length);
    },
    fail,
  );
  useSnapshot(
    key,
    tick,
    () => api<Summary>('conversations.changes_summary', params),
    setSummary,
    fail,
  );
  const earlier = async () => {
    setLoading(true);
    try {
      const rows = await api<Turn[]>('conversations.messages', {
        conversation_id: id,
        before: turns?.[0]?.id,
        limit: 30,
      });
      if (scroll.current) prepend.current = scroll.current.scrollHeight;
      setTurns((prev) => [...rows, ...(prev ?? [])]);
      setMore(rows.length === 30);
    } catch (e) {
      setError(describe(e));
    } finally {
      setLoading(false);
    }
  };
  const choose = useCallback(
    (ref: FileRef) => {
      const normalize = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');
      const absolute = normalize(ref.path),
        prefix = normalize(root).replace(/\/$/, '') + '/';
      const relative = absolute.startsWith(prefix) ? absolute.slice(prefix.length) : absolute;
      const matches =
        summary?.files.filter((f) => normalize(f.path) === relative || normalize(f.path) === absolute) ?? [];
      if (matches.length === 1) diff({ file: matches[0] });
      else show({ kind: 'text', title: fileName(ref.path), text: ref.path + lineSuffix(ref) });
    },
    [diff, show, summary, root],
  );
  const activeTurn = turns?.find((t) => t.session_id === chat.active_session_id);
  const aggregateOnly = turns && !turns.some((t) => t.changes_summary?.files.length);
  return (
    <>
      <div
        className="scroller transcript"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          setAway(!sticky.current);
        }}
      >
        <div ref={tail}>
          {more && (
            <button className="earlier" onClick={earlier} disabled={loading}>
              {loading ? '读取中…' : '查看更早的消息'}
            </button>
          )}
          {error && (
            <button role="alert" onClick={reload}>
              {error} 重试
            </button>
          )}
          {!turns && !error && <small>读取中…</small>}
          {turns?.length === 0 && <p className="empty">会话已就绪</p>}
          <FileContext.Provider value={choose}>
            {turns?.map((turn, i) => (
              <Reply
                key={turn.id}
                turn={turn}
                previous={turns[i - 1]}
                chat={chat}
                live={active && turn === activeTurn}
                recent={active && i >= turns.length - 2}
                show={show}
                summary={aggregateOnly && i === turns.length - 1 ? summary : undefined}
                operate={operate}
                isLatest={i === turns.length - 1}
                reload={reload}
              />
            ))}
          </FileContext.Provider>
          {chat.active_session_id && !activeTurn && <small>运行中…</small>}
        </div>
      </div>
      {away && (
        <button aria-label="回到最新" className="latest thin" onClick={() => follow(true)}>
          <Icon name="bottom" size={19} />
        </button>
      )}
      <div className="dock" ref={dock}>
        <div className="prompts">
          {questions.map((item) => (
            <QuestionCard key={item.id} item={item} operate={operate} reload={reload} />
          ))}
        </div>
        {operate ? (
          <Composer device={device} chat={chat} reload={reload} scrollEnd={follow} />
        ) : (
          <div className="pill">此设备为仅查看</div>
        )}
      </div>
    </>
  );
}
