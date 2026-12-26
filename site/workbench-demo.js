import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { Portrait } from './cards-3d.js';
import { members, nodeOf, t } from './i18n.js';
import { NodeChip, RouteStrip } from './node-route.js';
import { AgentIcon, LiveWords } from '../packages/workbench/src/ui-live-row.tsx';
import { SubagentIcon, WebSearchIcon } from '../packages/workbench/src/ui-composer-modes.tsx';
import '../packages/workbench/src/styles-task-browser.css';
import { BROWSER_VIEWPORT_PRESETS } from '../packages/workbench/src/lib-browser-stream.ts';
import { Terminal } from './terminal-demo.js';
import {
  AgentHeader,
  Titlebar,
  Sidebar,
  useWindowMode,
  modelNames,
  DockDivider,
} from './workbench-shell.js';
import { useTourScroll, ScrollSwitch } from './tour-scroll.js';
import { Landscape } from './landscape.js';

import {
  chapters,
  type,
  smooth,
  ramp,
  Pointer,
  Player,
  sceneAt,
  mobileShowsChat,
  usePlayback,
} from './tour-renderer.js';
import { animatePaneCell } from '../packages/workbench/src/lib-split-motion.ts';

// Members whose sessions are still at work when the page opens. The others have finished.
const busy = new Set(['claude', 'codex', 'dsh', 'grok', 'pi']);
// These take a follow-up in the middle of a turn. The others get it when the turn ends.
const steerable = new Set(['claude', 'codex', 'dsh', 'antigravity', 'minimax']);
// Example readings of the 5-hour and weekly limits, for the plans that have them.
const quotas = { claude: [31, 46], codex: [18, 27] };
const liveState = { reading: 'read', editing: 'edit', testing: 'run' };

function isWorking(member, film, session) {
  if (session?.stopped) return false;
  if (session?.sent?.length) return true;
  return film ? !film.complete : busy.has(member.id);
}

// The desktop's live row: the agent's own glyph and the operation in progress.
// Its glyph is only drawn while the demo is in view.
function Activity({ member, paused, phase = 'testing', file }) {
  const state = liveState[phase];
  const line = {
    state,
    verb: { read: t('读取', 'Read'), edit: t('修改', 'Edit'), run: t('运行', 'Run') }[state],
    target: state === 'run' ? 'npm test' : file,
    code: state === 'run',
  };
  const ref = useRef(null);
  const [active, setActive] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setActive(entry.isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="working turn-work" data-provider={member.id} data-live="1" ref={ref}>
      {active && !paused ? (
        <AgentIcon provider={member.id} state={state} />
      ) : (
        <span className="live-icon">
          <ProviderMark provider={member.id} size={18} />
        </span>
      )}
      <LiveWords line={line} />
    </div>
  );
}

function scenes() {
  return [
    [
      'globe',
      t('任务浏览器', 'Task browser'),
      t(
        '点击预览里的标题、插画或按钮，引用会出现在输入框里。',
        'Pick the title, art or button in the preview to reference it in chat.',
      ),
    ],
    [
      'split',
      t('分屏对话', 'Split view'),
      t(
        '左侧切换会话，右侧查看搭档的进度。桌面端最多可开四个窗格。',
        'Switch chats on the left while a second agent works alongside. The desktop supports up to four panes.',
      ),
    ],
    [
      'squads',
      t('Swarm 协作', 'Swarm'),
      t(
        '选择一位成员，检查独立工作树、修改和测试结果。',
        'Select a member to inspect their worktree, changes and test results.',
      ),
    ],
    [
      'terminal',
      t('SSH 终端', 'SSH terminal'),
      t(
        '切换执行节点，点击终端中的地址，查看端口转发和页面预览。',
        'Switch nodes and open the terminal link to try port forwarding and preview the result.',
      ),
    ],
  ];
}

function stories() {
  return [
    [
      t('设计旅行手记首页', 'Travel journal cover'),
      t(
        '给旅行手记画一幅秋天的富士山，日落后切换到夜景。',
        'Draw Mount Fuji in autumn for my travel journal. Switch to a night scene after sunset.',
      ),
      t(
        '山、松林和湖面分成了三层。点预览里的月亮，看看夜景。',
        'I layered the mountain, pines and lake. Press the moon above the print to see it at night.',
      ),
      'Cover.tsx',
      'landscape.svg',
      86,
      12,
    ],
    [
      t('实现日落主题切换', 'Sunset theme switch'),
      t('手动选过主题，就记住我的选择。', 'Remember my theme when I switch manually.'),
      t(
        '已保存手动选择。第一次打开时，封面会根据当地时间切换。',
        'Manual preferences persist. On first visit, the cover follows local time.',
      ),
      'useSunset.ts',
      'sunset.test.ts',
      47,
      8,
    ],
    [
      t('优化插画加载', 'Optimize artwork'),
      t('首屏加载时，别让图片撑开页面。', 'Keep the page still while the illustration loads.'),
      t(
        '已为插画预留固定比例的空间，窄屏下也能完整显示山顶。',
        'The cover now reserves space before loading, with the summit visible even on narrow screens.',
      ),
      'journal.css',
      'Cover.tsx',
      29,
      9,
    ],
    [
      t('适配移动端布局', 'Mobile layout'),
      t('帮我检查一下手机上的标题和按钮。', 'Check the title and button on a phone.'),
      t(
        '在窄屏上缩小了标题，放大了切换按钮的点击区域。',
        'I reduced the title size and enlarged the theme button’s hit area on phones.',
      ),
      'mobile.css',
      'Header.tsx',
      34,
      11,
    ],
    [
      t('添加阅读音效', 'Reading sounds'),
      t('给翻页加上轻微的纸张声，默认静音。', 'Add a subtle page sound. Keep it muted by default.'),
      t(
        '声音只在手动开启后播放，切换章节也会保留设置。',
        'Page sounds start on request and the preference persists across chapters.',
      ),
      'sound.ts',
      'Player.tsx',
      38,
      3,
    ],
    [
      t('检查无障碍体验', 'Keyboard review'),
      t('用键盘走一遍目录和正文。', 'Check keyboard navigation through the journal.'),
      t(
        '补上了跳到正文的链接和目录的焦点样式。',
        'I added a skip link and focus rings to the chapter index.',
      ),
      'Index.tsx',
      'focus.css',
      18,
      4,
    ],
    [
      t('整理发布说明', 'Release notes'),
      t('把本次更新整理成中英双语。', 'Draft the release notes in English and Chinese.'),
      t(
        '已写好两份更新说明，包括新封面、夜间模式和快捷键。',
        'Both drafts cover the new artwork, night mode and keyboard shortcuts.',
      ),
      'CHANGELOG.md',
      'zh-CN.md',
      31,
      0,
    ],
    [
      t('补全图片说明', 'Image descriptions'),
      t('给每张插画补上替代文字。', 'Add alt text to every illustration.'),
      t(
        '三张插画都有了中英双语的说明，读屏软件会跟随页面语言。',
        'All three illustrations now have descriptions in both languages, matching the page.',
      ),
      'captions.ts',
      'Figure.tsx',
      24,
      2,
    ],
  ];
}

function Usage({ film, member }) {
  const amount = film?.usage ?? 38;
  const quota = quotas[member.id];
  const [expanded, show] = useState(false);
  return (
    <div
      className="usage"
      onBlur={() => show(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') show(false);
      }}
    >
      <button
        type="button"
        aria-expanded={expanded || !!film?.details}
        aria-label={t('上下文用量 {0}%', 'Context usage {0}%', [amount])}
        onClick={() => show(!expanded)}
      >
        <span className="ring" style={{ '--fill': amount + '%' }} />
        {amount}%
        {quota && (
          <span className="quota">
            5h {quota[0]}% · {t('周', 'wk')} {quota[1]}%
          </span>
        )}
        <span className="speed">58 t/s</span>
      </button>
      {(expanded || film?.details) && (
        <dl className="telemetry">
          <dt>{t('上下文占用', 'Context used')}</dt>
          <dd>{amount}%</dd>
          <dt>{t('缓存命中率', 'Cache hit rate')}</dt>
          <dd>92%</dd>
          <dt>{t('输出速度', 'Output speed')}</dt>
          <dd>58 t/s</dd>
          {quota && (
            <>
              <dt>{t('5 小时额度', '5-hour limit')}</dt>
              <dd>{quota[0]}%</dd>
              <dt>{t('每周额度', 'Weekly limit')}</dt>
              <dd>{quota[1]}%</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

// Subagent policy and web search, the two small buttons beside the model.
function Modes() {
  const [policy, setPolicy] = useState(1);
  const [online, setOnline] = useState(true);
  const names = [t('单兵', 'Solo'), t('平衡', 'Balanced'), t('优先并行', 'Prefer parallel')];
  const subagents = t('子任务策略：', 'Subagents: ') + names[policy];
  return (
    <span className="mode-buttons">
      <button
        className="menu-trigger mode-button"
        title={subagents}
        aria-label={subagents}
        onClick={() => setPolicy((policy + 1) % 3)}
      >
        <SubagentIcon mode={['off', 'balanced', 'aggressive'][policy]} />
      </button>
      <button
        className="menu-trigger mode-button"
        title={online ? t('联网搜索：已开启', 'Web search: on') : t('联网搜索：已关闭', 'Web search: off')}
        aria-label={t('联网搜索', 'Web search')}
        aria-pressed={online}
        onClick={() => setOnline(!online)}
      >
        <WebSearchIcon mode={online ? 'live' : 'disabled'} />
      </button>
    </span>
  );
}

function conversationFrame(peer, story, s) {
  const elapsed = peer ? s - 15 : s;
  const typing = type(story[2], elapsed, 0.75, 2.82);
  const running = !peer && s >= 8 && s < 10.5;
  const complete = peer ? s >= 19.3 : s >= 12.4;
  const read = elapsed < 0.75;
  const editing = (elapsed >= 0.75 && elapsed < 2.4) || running;
  const phase = read ? 'reading' : editing ? 'editing' : 'testing';
  const steer = t('加上湖面倒影，让船动起来。', 'Reflect the sky and sail the boat.');
  const change = smooth(ramp(elapsed, 1.28, 3.28));
  const note = !peer && s >= 7.87 ? '@e4 ' + steer : '';
  const first = elapsed < (read ? 0.4 : 1.8);
  const result =
    !peer && s >= 8.48
      ? type(
          t('湖面会随日落变色，帆船也会顺着水波起伏。', 'Light and waves now move with the boat.'),
          s,
          8.48,
          10.5,
        )
      : '';
  return {
    phase,
    complete,
    note,
    delivered: s >= 8.3,
    file: running || first ? story[3] : story[4],
    result,
    reply: typing,
    change,
    prompt: !peer && s >= 4.68 && s < 7.87 ? '@e4 ' + type(steer, s, 5.14, 7.12) : '',
    typing: (!read && elapsed < 2.82) || running,
    total: peer ? 12 : 6,
    extra: !peer ? Math.round(smooth(ramp(s, 8, 9.5)) * 18) : 0,
    usage: Math.round((peer ? 21 : 29) + 9 * change + (!peer && s >= 8 ? 3 : 0)),
    details: peer && s >= 19.54 && s < 21.2,
    // Finished work only. What is still running has its own row at the foot of the turn.
    log: read
      ? ''
      : elapsed < 2.4
        ? t('读取了 3 个文件', 'Read 3 files')
        : t('读取了 3 个文件，修改了 2 个文件', 'Read 3 files, changed 2 files'),
  };
}

function Chat({
  index,
  story,
  peer,
  session,
  patch,
  showChanges,
  open,
  paused,
  halted,
  film,
  split,
}) {
  const member = members[index];
  const { draft = '', queue = [], sent = [], stopped } = session;
  const setDraft = (draft) => patch({ draft });
  const [steps, expand] = useState(false);
  const sample = t('再补一条切换主题的测试', 'Add a theme switch test');
  const working = isWorking(member, film, session);
  const done = !working && !stopped;
  // A follow-up joins the running turn. An agent that cannot take it there gets it afterwards.
  function submit() {
    const message = draft.trim();
    if (!message) return;
    if (working && !steerable.has(member.id)) patch({ queue: [...queue, message], draft: '' });
    else patch({ sent: [...sent, message], draft: '', stopped: false });
  }
  function sendAll() {
    const all = [...queue, draft.trim()].filter(Boolean);
    if (all.length) patch({ sent: [...sent, ...all], queue: [], draft: '', stopped: false });
  }
  function takeBack() {
    patch({ draft: queue.join(' '), queue: [] });
  }
  const transcript = useRef(null);
  // Keep the newest line in view on narrow sheets without moving the page.
  useLayoutEffect(() => {
    if (!film || steps) return;
    const body = transcript.current;
    const overflow = body.scrollHeight - body.clientHeight;
    body.scrollTop = overflow < 16 ? 0 : overflow;
  }, [film?.reply, film?.note, film?.result, film?.complete, steps]);
  useLayoutEffect(() => {
    if (sent.length) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [sent.length]);
  const visible = !film || film.change > 0;
  const progress = film?.change ?? 1;
  return (
    <div className={'sheet' + (peer ? ' peer' : '')} data-done={!!done}>
      <AgentHeader {...{ member, index, done, stopped, paused, open, split }} title={story[0]} />
      <div className="transcript" ref={transcript}>
        <div className="ask">{story[1]}</div>
        <div className="bubble-meta">
          <time>12-14 09:36</time>
          <button
            aria-label={t('编辑示例问题', 'Edit sample request')}
            onClick={() => setDraft(story[1])}
          >
            <Icon name="rename" size={15} />
          </button>
        </div>
        {film?.log !== '' && (
          <button className="worklog" aria-expanded={steps} onClick={() => expand(!steps)}>
            {film?.log ?? t('读取了 3 个文件，修改了 2 个文件', 'Read 3 files, changed 2 files')}
            <Icon name="chev" size={13} />
          </button>
        )}
        {steps && film?.log !== '' && (
          <code className="steps">
            files_read　src/
            <br />
            changes_apply　{story[3]}
            <br />
            commands_exec　npm test
          </code>
        )}
        {(film?.reply ?? story[2]) && (
          <p className={film?.typing && !film?.note ? 'ink-trail' : ''}>
            {film?.reply ?? story[2]}
          </p>
        )}
        {film?.note && (
          <div className="ask steered-note" data-delivered={film.delivered}>
            {film.note}
          </div>
        )}
        {film?.result && <p className={film.typing ? 'ink-trail' : ''}>{film.result}</p>}
        {(done || (film?.complete && sent.length > 0)) && (
          <div className="passed">
            <Icon name="check" size={16} />
            {t('{0} 项测试全部通过', 'All {0} tests passed', [film?.total ?? 9])}
          </div>
        )}
        {sent.map((message, i) => (
          <div key={i} className="ask steered-note fresh">
            {message}
          </div>
        ))}
        {stopped && <div className="halted">{t('已停止', 'Stopped')}</div>}
        {working && (
          <Activity
            member={member}
            paused={halted}
            phase={film?.complete ? 'testing' : film?.phase}
            file={film?.file}
          />
        )}
        {visible && (
          <section className="conversation-changes-card">
            <div className="conversation-changes-head">
              <strong>{t('已更改 2 个文件', 'Changed 2 files')}</strong>
            </div>
            <div className="conversation-changes-files">
              {[3, 4].map((i, n) => (
                <button key={i} className="conversation-change-row" onClick={showChanges}>
                  <span className="conversation-change-symbol">
                    <Icon name="file" size={15} />
                  </span>
                  <span className="conversation-change-path">
                    <span className="conversation-change-directory">src/</span>
                    <span className="conversation-change-name">{story[i]}</span>
                  </span>
                  <span className="diff-stats">
                    <em>
                      +
                      {Math.round(
                        (n ? Math.floor(story[5] / 2) : Math.ceil(story[5] / 2)) * progress,
                      ) + (n ? film?.extra || 0 : 0)}
                    </em>
                    <b>
                      −
                      {Math.round(
                        (n ? Math.floor(story[6] / 2) : Math.ceil(story[6] / 2)) * progress,
                      )}
                    </b>
                  </span>
                </button>
              ))}
            </div>
            <div className="conversation-changes-footer">
              <button className="conversation-changes-more files" onClick={showChanges}>
                {t('查看全部', 'See all')}
              </button>
              <span className="diff-stats">
                <em>+{Math.round(story[5] * progress) + (film?.extra || 0)}</em>
                <b>−{Math.round(story[6] * progress)}</b>
              </span>
            </div>
          </section>
        )}
      </div>
      <div className="messages" aria-live="polite">
        {queue.map((message, i) => (
          <div key={i}>
            <i />
            <span>{message}</span>
            <button
              onClick={() => patch({ queue: queue.filter((_, n) => n !== i) })}
              aria-label={t('取消排队消息', 'Cancel queued message')}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
      <div className={'composer' + (film?.prompt ? ' typing' : '')}>
        <button
          onClick={() => setDraft(sample)}
          title={sample}
          aria-label={t('填入示例', 'Use example')}
        >
          <Icon name="plus" size={17} />
        </button>
        <div className="entry">
          <input
            aria-label={t('演示输入框', 'Demo message')}
            placeholder={
              queue.length
                ? t(
                    '↑ 取回排队消息 · Ctrl+Enter 全部立即发出',
                    '↑ edits queued messages · Ctrl+Enter sends all now',
                  )
                : t('输入消息，或输入 / 查看命令', 'Message, or type / for commands')
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.ctrlKey || e.metaKey) sendAll();
                else submit();
              }
              if (e.key === 'ArrowUp' && !draft && queue.length) {
                e.preventDefault();
                takeBack();
              }
              if (e.key === 'Escape' && queue.length) {
                e.preventDefault();
                sendAll();
              }
            }}
          />
          {film?.prompt && (
            <span aria-hidden="true">
              <span className="ink-trail">{film.prompt}</span>
            </span>
          )}
        </div>
        <div className="send-group">
          {working && (
            <button
              className="stop"
              title={t('停止回复', 'Stop response')}
              aria-label={t('停止回复', 'Stop response')}
              onClick={() => patch({ stopped: true, sent: [] })}
            >
              <Icon name="stop" size={15} />
            </button>
          )}
          {(!working || draft || film?.prompt) && (
            <button
              className="send"
              disabled={!draft && !film?.prompt}
              title={t('发送 · Enter', 'Send · Enter')}
              aria-label={t('发送', 'Send')}
              onClick={submit}
            >
              <Icon name="send" size={16} />
            </button>
          )}
          {working && queue.length > 0 && (
            <button
              className="send-now"
              title={t('全部立即发出 · Ctrl+Enter', 'Send all now · Ctrl+Enter')}
              aria-label={t('全部立即发出', 'Send all now')}
              onClick={sendAll}
            >
              <Icon name="bolt" size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="lower">
        <span>{t('项目访问', 'Project access')}</span>
        <Usage film={film} member={member} />
        <span className="model">{modelNames[index]}</span>
        <Modes />
        <span className="effort">
          <svg viewBox="0 0 26 12" width="26" height="12">
            <path
              d="M1 8Q13 1 25 8"
              fill="none"
              stroke="var(--persimmon)"
              strokeWidth="1.5"
              strokeDasharray="3 2"
            />
          </svg>
          {t('深思', 'High')}
        </span>
      </div>
    </div>
  );
}

// A responsive viewport for the local journal. Presets affect only the sample
// page, leaving the workbench chrome, chat and pointer at native scale.
function JournalWindow({
  children,
  forwarded,
  title,
  reading,
  read,
  reset,
  picker,
  pick,
  setPicker,
}) {
  const [preset, choose] = useState('fit');
  const [size, setSize] = useState('');
  const [tabs, add] = useState([1]);
  const [active, select] = useState(1);
  const view = useRef(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) =>
      setSize(Math.round(r.width) + ' × ' + Math.round(r.height)),
    );
    observer.observe(view.current);
    return () => observer.disconnect();
  }, []);
  const sizes = {
    fit: t('适应', 'Fit'),
    desktop: t('桌面', 'Desktop'),
    laptop: t('笔记本', 'Laptop'),
    tablet: t('平板', 'Tablet'),
    mobile: t('手机', 'Mobile'),
  };
  const dims = BROWSER_VIEWPORT_PRESETS[preset];
  const url = 'http://127.0.0.1:5173/' + (reading ? 'fuji' : '');
  const openTab = (n) => {
    select(n);
    read(n % 2 === 0);
    pick(null);
  };
  const origin = forwarded ? 'linux-us' : 'win-local';
  return (
    <div className="pane browser task-browser-panel">
      <div className="browser-tabs task-browser-subhead">
        <div className="task-browser-pills" role="tablist">
          {tabs.map((n) => (
            <span key={n} className="task-browser-pill" data-selected={active === n}>
              <button role="tab" aria-selected={active === n} onClick={() => openTab(n)}>
                <span className="task-browser-tab-label">
                  {n % 2 === 1 ? title : t('富士山', 'Mount Fuji')}
                </span>
                <span className="task-browser-tab-origin">{origin} · 5173</span>
              </button>
              <button
                className="task-browser-tab-close"
                aria-label={t('关闭标签页', 'Close tab')}
                onClick={() => {
                  const next = tabs.filter((i) => i !== n);
                  add(next);
                  if (next.length && active === n) openTab(next.at(-1));
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
        <button
          className="new-journal-tab"
          onClick={() => {
            const n = (tabs.at(-1) || 0) + 1;
            add([...tabs, n]);
            openTab(n);
          }}
        >
          <Icon name="plus" size={15} />
          {t('新标签', 'New tab')}
        </button>
      </div>
      <div className="address task-browser-address" hidden={!tabs.length}>
        <button onClick={() => read(false)} disabled={!reading} aria-label={t('后退', 'Back')}>
          <Icon name="back" size={15} />
        </button>
        <button onClick={() => read(true)} disabled={reading} aria-label={t('前进', 'Forward')}>
          <Icon name="back" size={15} style={{ rotate: '180deg' }} />
        </button>
        <button onClick={reset} aria-label={t('重置预览', 'Reset preview')}>
          <Icon name="refresh" size={15} />
        </button>
        <code>{url}</code>
        <button
          className="picker"
          onClick={() => {
            setPicker(!picker);
            pick(null);
          }}
          aria-pressed={picker}
          title={t('拾取页面元素', 'Pick an element')}
        >
          <Icon name="target" size={15} />
          {t('拾取', 'Pick')}
        </button>
      </div>
      <div className="task-browser-control" hidden={!tabs.length}>
        <i />
        {t('实时', 'Live')}
      </div>
      {forwarded && tabs.length > 0 && (
        <div className="forward-note">
          <NodeChip node="linux-us" />
          <code>:5173</code>
          <span aria-hidden="true">→</span>
          {t('本机任务浏览器', 'Local task browser')}
          <small>{t('SSH 端口转发', 'SSH port forward')}</small>
        </div>
      )}
      <div className="journal-window" ref={view}>
        {tabs.length ? (
          <div
            className="journal-document"
            style={dims && { width: dims.width, height: dims.height }}
          >
            {children}
          </div>
        ) : (
          <button
            className="restore-desk"
            onClick={() => {
              add([1]);
              openTab(1);
            }}
          >
            <Icon name="globe" />
            {title} · 5173
          </button>
        )}
      </div>
      <div className="task-browser-footer">
        <span>{dims ? dims.width + ' × ' + dims.height : size} · 1×</span>
        <div
          className="task-browser-viewport-presets"
          role="radiogroup"
          aria-label={t('页面尺寸', 'Page size')}
        >
          {Object.entries(sizes).map(([key, name]) => (
            <button
              key={key}
              aria-checked={preset === key}
              role="radio"
              onClick={() => choose(key)}
            >
              {name}
            </button>
          ))}
        </div>
        <span className="task-browser-footer-hint">
          {picker
            ? t('点选元素引用到对话', 'Pick an element to reference it in chat')
            : t('点击页面后输入', 'Click the page to type')}
        </span>
      </div>
    </div>
  );
}

function Journal({ pick, night, setNight, forwarded, selection, clock, at }) {
  const [picker, setPicker] = useState(true);
  const [reading, read] = useState(false);
  const title = t('山野手记', 'Field Notes');
  const labels = [
    t('封面标题', 'Cover title'),
    t('富士山插画', 'Fuji illustration'),
    t('阅读按钮', 'Read button'),
  ];
  const action = (i, normal) => ({
    'data-picked': picker && (selection === i || (i === 1 && at >= 4.14 && at < 5.67)),
    onClick: () => (picker ? pick(i, labels[i]) : normal()),
  });
  return (
    <JournalWindow
      {...{ forwarded, title, reading, read, picker, pick, setPicker }}
      reset={() => {
        read(false);
        setNight(false);
        pick(null);
      }}
    >
      <div className={'journal' + (night ? ' dusk' : '') + (picker ? ' picking' : '')}>
        <header>
          <svg viewBox="0 0 24 16" width="23" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="m1 14 8-12 7 12H1Zm11-7 3-4 8 11h-7" />
          </svg>
          <button {...action(0, () => read(false))}>{title}</button>
          <button
            className="sunset"
            aria-label={t('切换插画昼夜', 'Toggle day and night')}
            aria-pressed={night}
            onClick={() => setNight(!night)}
          >
            <Icon name={night ? 'sun' : 'moon'} size={18} />
          </button>
        </header>
        <button className="cover" {...action(1, () => setNight(!night))} aria-label={labels[1]}>
          <Landscape night={night} clock={clock} />
          {at >= 4.14 && at < 5.67 && (
            <span className="pick-ref" aria-hidden="true">
              e4 · {labels[1]}
            </span>
          )}
        </button>
        <div className="chapter">
          <small>01　/　Yamanashi</small>
          <h3>
            {night
              ? t('月下，河口湖', 'Kawaguchi by moonlight')
              : t('在富士山下等日落', 'Sunset at Mount Fuji')}
          </h3>
          {reading && (
            <p>
              {t(
                '最后一班渡船划过湖面，山顶还留着一小片金光。',
                'The last ferry crosses the lake. A little gold lingers on the summit.',
              )}
            </p>
          )}
          <button {...action(2, () => read(!reading))}>
            {reading ? t('收起', 'Close') : t('开始阅读', 'Read entry')}
            <Icon name="chev" size={14} />
          </button>
        </div>
      </div>
    </JournalWindow>
  );
}

function Swarm({ at, person, setPerson, frozen }) {
  const ready = at >= 24.85;
  const merged = at >= 26.1;
  const tasks = [
    [
      t('协调', 'Lead'),
      'main',
      t(
        '封面和主题都已就绪。等窄屏测试结束，再一起合入。',
        'Both changes are ready. I’ll wait for the mobile checks before merging.',
      ),
      '2 worktrees',
    ],
    [
      t('主题', 'Theme'),
      'wt/sunset',
      t(
        '手动选过主题后，下次打开会优先使用上次的设置。',
        'The theme now remembers a manual selection between visits.',
      ),
      '+47 −8  ·  12/12 passed',
    ],
    [
      t('适配', 'Layout'),
      'wt/layout',
      t(
        '已核对 390 和 768 像素下的标题和插画，正在检查最窄的屏幕。',
        'I checked the cover at 390 and 768 pixels. Testing smaller screens now.',
      ),
      '+29 −9  ·  8/9 checked',
    ],
  ];
  if (ready) {
    tasks[2][2] = t(
      '320、390 和 768 像素的布局检查都通过了。',
      'Layout checks passed at 320, 390 and 768 pixels.',
    );
    tasks[2][3] = '+29 −9  ·  9/9 passed';
    tasks[0][2] = t(
      '主题和布局的改动都已提交，两个分支可以一起审阅。',
      'Both changes are ready. Review the theme and layout branches together.',
    );
    tasks[0][3] = t('2 个分支 · 21 项测试通过', '2 branches · 21 tests passed');
  }
  const current = tasks[person];
  const checks = ['320 px', '390 px', '768 px'];
  return (
    <div className="pane swarm">
      <h4>
        <Icon name="squads" />
        Swarm　{t('讨论板', 'Board')}
      </h4>
      {tasks.map(([role, branch], i) => (
        <button
          className={'worker-' + i}
          key={branch}
          aria-pressed={i === person}
          onClick={() => setPerson(i)}
        >
          <Portrait
            member={members[i]}
            play={person === i}
            frozen={frozen}
            state={ready ? 'milestone-a' : 'working'}
          />
          <span>
            {members[i].label} · {role}
            <small>
              {branch}
              <NodeChip node={nodeOf(members[i].id)} />
            </small>
          </span>
          <span className={'worker-state' + (i === 1 || ready ? ' ok' : '')}>
            {i === 0
              ? merged
                ? t('可审阅', 'Review')
                : t('协调中', 'Active')
              : i === 1
                ? '12/12'
                : ready
                  ? '9/9'
                  : '8/9'}
          </span>
        </button>
      ))}
      <div key={person + String(ready)} className="report">
        <b>@{members[person].label}</b>
        <p>{current[2]}</p>
        {person === 2 && (
          <details className="subs">
            <summary>
              <SubagentIcon mode="aggressive" />
              {ready
                ? t('3 个子任务已完成', '3 subagents finished')
                : t('1 个子任务运行中', '1 subagent running')}
              <Icon name="chev" size={12} />
            </summary>
            <ul>
              {checks.map((name, i) => (
                <li key={name} data-running={!ready && i === 0}>
                  <i />
                  {t('检查 {0} 布局', 'Check the layout at {0}', [name])}
                </li>
              ))}
            </ul>
          </details>
        )}
        <code>{current[3]}</code>
      </div>
    </div>
  );
}

// Reuse the workstation's clipped pane transition to keep text sharp during a split.
function usePaneMotion(stage, mode, rail, skip) {
  const last = useRef();
  useLayoutEffect(() => {
    const el = stage.current.querySelector(':scope > .sheet');
    const { clientWidth: width, clientHeight: height } = stage.current;
    const box = {
      left: el.offsetLeft / width,
      top: el.offsetTop / height,
      width: el.offsetWidth / width,
      height: el.offsetHeight / height,
      visible: !!el.offsetWidth,
    };
    const before = last.current;
    last.current = box;
    if (!skip && before?.visible && box.visible && width > 720) {
      const anim = animatePaneCell(el, before, box, { width, height });
      return () => anim?.cancel();
    }
  }, [stage, mode, rail, skip]);
}

export function Workbench({ open, covered, settings }) {
  const view = useWindowMode(covered);
  const [wide, setWide] = useState(false);
  const stage = useRef(null);
  const playback = usePlayback(stage, covered);
  const { time: s, guided, clock, frozen, reduced } = playback;
  const interaction = useTourScroll(view, playback, stage, covered);
  const [manualMode, choose] = useState(0);
  const [agent, select] = useState(0);
  const [sessions, update] = useState({});
  const [manualNight, setNight] = useState(false);
  const [ssh, connect] = useState(false);
  const [tunnel, forward] = useState(false);
  const [worker, setPerson] = useState(1);
  const [selection, setSelection] = useState(null);
  const [rail, setRail] = useState(false);
  const [chat, setChat] = useState(false);

  const mode = guided ? sceneAt(s) : manualMode;
  const index = guided ? 0 : agent;
  const mobileChat = guided ? mobileShowsChat(s) : chat;
  const night = guided ? s >= 11 && s < 37.5 : manualNight;
  const remote = guided ? s >= 30.25 : ssh;
  const forwarded = guided ? s >= 37.5 : tunnel;
  // The project follows the terminal: once the dev server runs on linux-us, so does field-notes.
  const home = remote ? 'linux-us' : 'win-local';
  const person = guided ? (s >= 26.1 ? 0 : s >= 23.78 ? 2 : 1) : worker;
  const tabs = scenes(),
    tasks = stories(),
    story = tasks[index],
    peer = index === 1 ? 0 : 1;
  // A completed response remains visible when the visitor takes over.
  const film = guided
    ? conversationFrame(false, story, s)
    : index === 0 && s >= 8
      ? conversationFrame(false, story, Math.max(10.51, s))
      : null;
  usePaneMotion(stage, mode, rail, reduced || frozen);

  function begin(n) {
    setRail(false);
    setSelection(null);
    clock.seek(chapters[n] ?? 0, 'playing');
  }
  // Commit only the visible navigation state on handoff. Auto-typed text, tool
  // results and cursor clicks never enter the visitor's drafts or message queue.
  function takeover() {
    interaction.enter();
    if (!guided) return;
    choose(mode);
    select(index);
    setChat(mobileChat);
    setNight(night);
    connect(remote);
    forward(forwarded);
    setPerson(person);
    clock.set('manual');
  }
  // takeover() runs first in the capture phase; these later updates win the batch.
  function flip() {
    connect(!remote);
    forward(!remote);
  }
  function switchTo(n) {
    choose(n);
    setChat(false);
    setRail(false);
  }
  function patch(id, fields) {
    update((prev) => ({ ...prev, [id]: { ...prev[id], ...fields } }));
  }
  function pick(el, label) {
    setSelection(el);
    if (el === null) return;
    const ref = ['e1', 'e4', 'e7'][el];
    const previous = sessions[index]?.draft ?? '';
    const reference = '@' + ref + ' ' + label + '　';
    patch(index, { draft: previous.startsWith(reference) ? previous : reference + previous });
    if (matchMedia('(max-width: 720px)').matches) setChat(true);
  }
  const side = (id, other) => (
    <Chat
      key={'conversation-' + id}
      paused={frozen}
      halted={halted}
      film={other ? (guided ? conversationFrame(true, tasks[id], s) : null) : film}
      index={id}
      story={tasks[id]}
      open={open}
      peer={other}
      split={mode === 1}
      session={guided ? {} : (sessions[id] ?? {})}
      patch={(fields) => patch(id, fields)}
      showChanges={() => {
        if (other) select(id);
        switchTo(4);
      }}
    />
  );
  // The glyphs hold still by themselves for visitors who prefer reduced motion.
  const halted = frozen && !reduced;
  // What each conversation's agent is doing, for its glyph in the list.
  const live = members.map((member, i) => {
    if (guided && i === 1 && (s < 15 || s >= 19.3)) return null;
    const own = i === index ? film : null;
    if (!isWorking(member, own, guided ? null : sessions[i])) return null;
    return liveState[own && !own.complete ? own.phase : 'testing'];
  });
  const railContent = (
    <Sidebar
      tasks={tasks}
      live={live}
      frozen={halted}
      index={index}
      view={view}
      settings={settings}
      onSelect={(i) => {
        select(i);
        setRail(false);
        setChat(true);
        setSelection(null);
      }}
    />
  );
  return (
    <div className="tour-track" ref={interaction.track}>
      <section
        className="tour"
        id="tour"
        tabIndex={-1}
        ref={view.tour}
        data-view={view.view}
        data-engaged={interaction.engaged}
        data-following={interaction.following}
        data-controls={view.controls}
        aria-label={t('工作台交互演示', 'Workbench demo')}
      >
        <div className="tour-head">
          <ScrollSwitch interaction={interaction} />
          <div className="scene-nav" role="group" aria-label={t('演示场景', 'Scenes')}>
            {tabs.map(([icon, name], i) => (
              <button
                key={icon}
                aria-pressed={i === mode}
                onClick={() => {
                  if (view.view === 'mini') view.display('page');
                  if (guided && playback.status === 'playing') begin(i);
                  else {
                    takeover();
                    switchTo(i);
                  }
                  if (stage.current.getBoundingClientRect().bottom > window.innerHeight) {
                    stage.current.closest('section').scrollIntoView({ block: 'start' });
                  }
                }}
              >
                <Icon name={icon} size={17} />
                {name}
              </button>
            ))}
          </div>
          <button className="expand-desktop" onClick={() => view.display('full')}>
            <Icon name="expand" size={16} />
            {t('展开工作台', 'Expand workbench')}
          </button>
        </div>
        {view.view === 'mini' && (
          <button className="restore-desk" onClick={() => view.display('page')}>
            <Icon name="panelLeft" />
            {t('重新打开工作台', 'Reopen workbench')}
          </button>
        )}
        <div
          data-wide={wide}
          className={'desktop' + (frozen ? ' paused' : '')}
          data-playback={playback.status}
          onPointerDownCapture={(e) => {
            if (e.target.closest('[data-display]')) return;
            if (guided && e.target.matches('input')) takeover();
            else if (playback.status === 'playing' && e.pointerType !== 'touch')
              clock.set('paused');
          }}
          onFocusCapture={(e) => {
            if (e.target.closest('[data-display]')) return;
            if (e.target.matches('input,:focus-visible') && !e.target.closest('.mobile-toggle'))
              takeover();
          }}
          onClickCapture={(e) => {
            if (!e.target.closest('[data-display]')) takeover();
          }}
          onKeyDownCapture={(e) => {
            if (!e.target.closest('[data-display]') && e.key !== 'Escape') takeover();
          }}
          ref={stage}
          data-scene={mode}
          data-chat={mobileChat}
          data-rail={rail}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setRail(false);
          }}
        >
          <Titlebar
            {...{ view, rail, setRail, mode, story, tabs, film, switchTo, wide, setWide }}
          />
          <RouteStrip
            main={members[index]}
            peer={members[peer]}
            home={home}
            at={guided ? s : null}
            flip={flip}
          />
          <div className="mobile-toggle">
            <button
              aria-pressed={mobileChat}
              onClick={() => {
                setChat(true);
                setRail(false);
              }}
            >
              <ProviderMark provider={members[index].id} />
              {members[index].label}
            </button>
            <button
              aria-pressed={!mobileChat}
              onClick={() => {
                setChat(false);
                setRail(false);
              }}
            >
              {mode === 1 ? members[peer].label : (tabs[mode]?.[1] ?? t('改动', 'Changes'))}
            </button>
          </div>
          {railContent}
          {side(index, false)}
          <div key={'tool-' + mode} className="aux">
            {mode !== 1 && <DockDivider stage={stage} />}
            {mode === 0 && (
              <Journal
                {...{ pick, night, setNight, forwarded, selection, clock }}
                at={guided ? s : null}
              />
            )}
            {mode === 1 && side(peer, true)}
            {mode === 2 && <Swarm at={s} {...{ person, setPerson, frozen }} />}
            {mode === 3 && (
              <Terminal
                attach={(text) => {
                  patch(index, { draft: [sessions[index]?.draft, text].filter(Boolean).join(' ') });
                  setChat(true);
                }}
                at={guided ? s : null}
                remote={remote}
                toggle={connect}
                preview={() => {
                  forward(remote);
                  switchTo(0);
                }}
              />
            )}
            {mode === 5 && (
              <div className="pane file-tree">
                <h4>
                  <Icon name="folderOpen" />
                  field-notes / src
                </h4>
                {tasks.flatMap((item, agent) =>
                  item.slice(3, 5).map((name) => (
                    <button
                      key={agent + name}
                      onClick={() => {
                        select(agent);
                        switchTo(4);
                      }}
                    >
                      <Icon name="file" size={15} />
                      {name}
                    </button>
                  )),
                )}
              </div>
            )}
            {mode === 4 && (
              <div className="pane review">
                <h4>
                  <Icon name="diff" />
                  {t('会话改动', 'Session changes')}
                </h4>
                {[3, 4].map((f) => (
                  <details key={f} open>
                    <summary>{story[f]}</summary>
                    <pre>
                      {t('@@ 第 18 行', '@@ Line 18')}
                      <del>− {changes[index][f - 3][0]}</del>
                      <ins>+ {changes[index][f - 3][1]}</ins>
                    </pre>
                  </details>
                ))}
                <a className="textlink" href="#safety">
                  {t('体验回滚', 'Try rollback')}
                  <Icon name="arrowDown" size={15} />
                </a>
              </div>
            )}
          </div>
          {guided && !reduced && <Pointer clock={clock} stage={stage} />}
        </div>
        <Player
          playback={playback}
          mode={mode}
          begin={begin}
          hint={
            tabs[mode]?.[2] ?? t('展开文件查看具体改动。', 'Open each file to see the changes.')
          }
        />
      </section>
    </div>
  );
}

const changes = [
  [
    ['<Cover />', '<Cover theme={sunset} />'],
    ['fill="#111"', 'fill="url(#sunset)"'],
  ],
  [
    ['return preset', 'return saved ?? preset'],
    ['useTheme()', 'useTheme("dusk")'],
  ],
  [
    ['height: auto', 'aspect-ratio: 600 / 385'],
    ['<img />', '<img width="600" height="385" />'],
  ],
  [
    ['font-size: 28px', 'font-size: 22px'],
    ['size={32}', 'size={44}'],
  ],
  [
    ['muted: false', 'muted: true'],
    ['play()', 'enabled && play()'],
  ],
  [
    ['<main>', '<main id="story">'],
    ['outline: none', 'outline: 2px solid'],
  ],
  [
    ['# Journal', '# Field Notes'],
    ['# 手记', '# 山野手记'],
  ],
  [
    ['fuji: ""', 'fuji: "Mount Fuji at dusk"'],
    ['alt=""', 'alt={captions[lang][id]}'],
  ],
];
