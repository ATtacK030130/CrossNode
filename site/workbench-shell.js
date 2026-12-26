import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, Mark } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { ClaudeAccount } from '../packages/workbench/src/ui-claude-account.tsx';
import { SoloAgentStrip } from '../packages/workbench/src/ui-solo-agent-strip.tsx';
import { AgentIcon } from '../packages/workbench/src/ui-live-row.tsx';
import '../packages/workbench/src/styles-conversation-status.css';
import '../packages/workbench/src/styles-titlebar.css';
import '../packages/workbench/src/styles-changes-summary.css';
import { DemoSeat } from './desk-adapters.js';
import { t, members, nodeOf } from './i18n.js';
import { NodeChip } from './node-route.js';

export function useWindowMode(covered) {
  const [view, setView] = useState(() => (location.hash === '#workbench' ? 'full' : 'page'));
  const [controls, show] = useState(false);
  const expanded = view === 'full';
  const tour = useRef(null);
  // Let the workbench own this viewport while the section is aligned to its top.
  useLayoutEffect(() => {
    const section = tour.current;
    function align() {
      const bounds = section.getBoundingClientRect();
      section.toggleAttribute(
        'data-focus',
        expanded || (bounds.top < 68 && bounds.bottom > innerHeight * 0.6),
      );
    }
    align();
    addEventListener('scroll', align, { passive: true });
    addEventListener('resize', align);
    return () => {
      removeEventListener('scroll', align);
      removeEventListener('resize', align);
    };
  }, [expanded]);
  function display(next) {
    show(false);
    setView(next);
    if (next !== 'full' && location.hash === '#workbench') history.replaceState(null, '', '#tour');
  }
  useEffect(() => {
    const navigate = () => {
      if (location.hash === '#workbench') display('full');
      else if (location.hash === '#tour') display('page');
    };
    addEventListener('hashchange', navigate);
    return () => removeEventListener('hashchange', navigate);
  }, []);
  useLayoutEffect(() => {
    if (!expanded) return;
    const section = tour.current;
    const previous = document.activeElement;
    const siblings = [];
    for (let el = section; el && el !== document.body; el = el.parentElement) {
      for (const child of el.parentElement.children)
        if (child !== el && !child.inert) {
          siblings.push(child);
          child.inert = true;
        }
    }
    section.focus({ preventScroll: true });
    return () => {
      siblings.forEach((el) => {
        el.inert = false;
      });
      if (previous && previous !== document.body) previous.focus({ preventScroll: true });
      requestAnimationFrame(() => section.scrollIntoView({ behavior: 'instant', block: 'start' }));
    };
  }, [expanded]);
  useEffect(() => {
    if (!expanded || covered) return;
    const escape = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (controls) show(false);
        else display('page');
      }
    };
    addEventListener('keydown', escape);
    return () => removeEventListener('keydown', escape);
  }, [expanded, covered, controls]);
  return { view, expanded, display, show, controls, tour };
}

export const modelNames = [
  'Opus 5.6',
  'gpt-6.2-sol',
  'DeepSeek Harness',
  'Gemini',
  'MiniMax',
  'Grok',
  'GLM',
  'Pi',
];

export function AgentHeader({ member, index, done, stopped, paused, open, split, title }) {
  const account =
    !split && (member.id === 'codex' || member.id === 'claude') ? (
      <ClaudeAccount provider={member.id} profileId={member.id} />
    ) : null;
  return (
    <div
      className="agent-line identity solo-chat-header"
      onClick={(event) => {
        if (member.motif && !event.target.closest('button,.claude-account')) open(index);
      }}
    >
      <DemoSeat.Provider value={{ open, frozen: paused }}>
        <SoloAgentStrip
          name={member.name}
          profileId={member.id}
          provider={member.id}
          state={done || stopped ? 'completed' : 'working'}
          activityLabel={
            stopped
              ? t('已停止', 'Stopped')
              : done
                ? t('回复完成', 'Reply complete')
                : t('正在工作', 'Working')
          }
          activityTone={stopped ? 'muted' : done ? 'ended' : 'active'}
          title={title}
          model={modelNames[index]}
          badge={<NodeChip node={nodeOf(member.id)} />}
          account={account}
          compact={split}
        />
      </DemoSeat.Provider>
    </div>
  );
}

export function Titlebar({
  view,
  rail,
  setRail,
  mode,
  story,
  tabs,
  film,
  switchTo,
  wide,
  setWide,
}) {
  const { expanded, display, show, controls } = view;
  const fullscreen = () => display(expanded ? 'page' : 'full');
  const maximize = t('最大化工作台', 'Maximize workbench'),
    restore = t('还原窗口', 'Restore window');
  const add = Math.round(story[5] * (film?.change ?? 1)) + (film?.extra || 0);
  const remove = Math.round(story[6] * (film?.change ?? 1));
  return (
    <header
      className="titlebar app-titlebar"
      onDoubleClick={(e) => {
        if (!e.target.closest('button')) fullscreen();
      }}
    >
      <div className="app-name app-titlebar-left" data-rail-open={!rail}>
        <span className="app-titlebar-brand">
          <Mark size={19} />
          <span>Crossnode</span>
        </span>
        <button
          className="app-titlebar-rail-toggle"
          aria-label={t('切换侧栏', 'Toggle sidebar')}
          onClick={() => setRail(!rail)}
        >
          <Icon name="panelLeft" size={16} />
        </button>
      </div>
      <div className="app-titlebar-center">
        <span className="conversation-title-text">{story[0]}</span>
        <Icon className="name-chevron" name="chev" size={14} />
        <span className="branch">
          <Icon name="branch" size={13} />
          main
        </span>
      </div>
      <div className="app-titlebar-right">
        <div className="tools app-titlebar-tools-inner">
          {[1, 2, 3, 4, 0, 5].map((i) => {
            const label =
              i === 4
                ? t('文件变更', 'Changes')
                : i === 5
                  ? t('项目文件', 'Project files')
                  : tabs[i][1];
            return (
              <button
                key={i}
                className="chat-header-tool"
                data-tool={i}
                title={label}
                aria-label={label}
                aria-pressed={mode === i}
                onClick={() => switchTo(i)}
              >
                <Icon name={i === 4 ? 'diff' : i === 5 ? 'folder' : tabs[i][0]} size={16} />
                {i === 4 && (
                  <span className="diff-stats">
                    <em>+{add}</em> <b>−{remove}</b>
                  </span>
                )}
                {i === 0 && <span className="chat-header-tool-count">1</span>}
              </button>
            );
          })}
          <button
            className="chat-header-tool widen"
            title={t('切换对话宽度', 'Toggle chat width')}
            aria-label={t('切换对话宽度', 'Toggle chat width')}
            aria-pressed={wide}
            onClick={() => setWide(!wide)}
          >
            <Icon name={wide ? 'shrink' : 'expand'} size={16} />
          </button>
          {expanded && (
            <button
              data-display
              className="chat-header-tool player-toggle"
              title={t('播放控制', 'Playback controls')}
              aria-label={t('播放控制', 'Playback controls')}
              aria-pressed={controls}
              onClick={() => show(!controls)}
            >
              <Icon name="play" size={16} />
            </button>
          )}
        </div>
        <span className="app-titlebar-sep" />
        <div className="win-controls" data-display>
          <button
            className="win-ctrl"
            data-action="minimize"
            aria-label={t('最小化演示', 'Minimize demo')}
            title={t('最小化演示', 'Minimize demo')}
            onClick={() => display('mini')}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
            >
              <path strokeWidth="1.4" d="M3.5 11.5h9" />
              <path opacity=".5" d="M6 7.5h4" />
            </svg>
          </button>
          <button
            className="win-ctrl"
            data-action="maximize"
            aria-label={expanded ? restore : maximize}
            title={expanded ? restore : maximize}
            onClick={fullscreen}
          >
            <Icon name={expanded ? 'shrink' : 'expand'} size={16} />
          </button>
          <button
            className="win-ctrl"
            data-action="close"
            aria-label={t('退出演示窗口', 'Close demo window')}
            title={t('退出演示窗口', 'Close demo window')}
            onClick={() => display(expanded ? 'page' : 'mini')}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
    </header>
  );
}

export function Sidebar({ tasks, live, frozen, index, onSelect, view, settings }) {
  const [filter, search] = useState('');
  const [panel, setPanel] = useState('');
  const [folded, fold] = useState(false);
  const input = useRef(null);
  const text = filter.trim().toLowerCase();
  const list = members
    .map((m, i) => ({ ...m, i, title: tasks[i][0] }))
    .filter((m) => (m.title + ' ' + m.name).toLowerCase().includes(text));
  const pick = (i) => {
    setPanel('');
    fold(false);
    search('');
    onSelect(i);
  };
  const show = (target) => setPanel((previous) => (previous === target ? '' : target));
  useEffect(() => {
    function onKey(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        input.current?.offsetWidth &&
        (view.expanded || input.current.closest('.desktop').contains(document.activeElement))
      ) {
        e.preventDefault();
        input.current.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [view.expanded]);
  return (
    <aside
      className="rail"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (panel || filter)) {
          setPanel('');
          search('');
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div className="rail-top">
        <button onClick={() => show('new')}>
          <Icon name="plus" size={16} />
          {t('新建会话', 'New conversation')}
        </button>
        <label className="session-search">
          <Icon name="search" size={16} />
          <input
            ref={input}
            value={filter}
            onChange={(e) => search(e.target.value)}
            placeholder={t('搜索会话…', 'Search chats…')}
            onFocus={() => {
              setPanel('');
              fold(false);
            }}
            type="search"
          />
          {!filter && <kbd>Ctrl K</kbd>}
        </label>
        <button onClick={() => show('project')}>
          <Icon name="folder" size={16} />
          {t('打开项目', 'Open project')}
        </button>
      </div>
      <div className="rail-rule" />
      {panel && (
        <div className="rail-panel">
          <div>
            <strong>
              {
                {
                  new: t('选择演示成员', 'Pick an agent'),
                  project: t('演示项目', 'Demo project'),
                  memory: t('项目记忆', 'Project memory'),
                  settings: t('显示设置', 'Display'),
                }[panel]
              }
            </strong>
            <button aria-label={t('关闭', 'Close')} onClick={() => setPanel('')}>
              <Icon name="close" size={14} />
            </button>
          </div>
          {panel === 'new' &&
            members.map((m, i) => (
              <button key={m.id} onClick={() => pick(i)}>
                <ProviderMark provider={m.id} />
                {m.name}
              </button>
            ))}
          {panel === 'project' && (
            <button onClick={() => pick(0)}>
              <Icon name="folderOpen" size={16} />
              field-notes
            </button>
          )}
          {panel === 'memory' && (
            <p>
              {t(
                '山野手记 · 手动选过主题时优先沿用上次的设置。',
                'Field Notes · Keep a manual theme selection between visits.',
              )}
            </p>
          )}
          {panel === 'settings' && (
            <>
              <button onClick={() => settings.theme(!settings.dark)}>
                <Icon name={settings.dark ? 'sun' : 'moon'} size={16} />
                {t('切换深浅主题', 'Toggle color theme')}
              </button>
              <button onClick={() => settings.language(settings.lang === 'zh' ? 'en' : 'zh')}>
                <Icon name="globe" size={16} />
                {t('English', '简体中文')}
              </button>
            </>
          )}
        </div>
      )}
      <div className="rail-scroll">
        <button className="project" aria-expanded={!folded} onClick={() => fold(!folded)}>
          field-notes <Icon name="chev" size={13} />
        </button>
        {!folded &&
          list.map(({ id, i, title }) => (
            <button className="session" key={id} aria-pressed={index === i} onClick={() => pick(i)}>
              <ProviderMark provider={id} size={16} />
              <span>{title}</span>
              {live[i] ? (
                <span className="cs-slot" role="img" aria-label={t('正在工作', 'Working')}>
                  {frozen ? <span className="cs-dot" /> : <AgentIcon provider={id} state={live[i]} />}
                </span>
              ) : (
                index === i && <Icon name="more" size={14} />
              )}
            </button>
          ))}
        {!list.length && <p>{t('没有匹配的会话', 'No matching chats')}</p>}
      </div>
      <div className="rail-bottom">
        <button onClick={() => input.current.focus()}>
          <Icon name="search" size={16} />
          {t('搜索历史', 'Search history')}
        </button>
        <button onClick={() => show('memory')}>
          <Icon name="memory" size={16} />
          {t('长期记忆', 'Memories')}
        </button>
        <button onClick={() => show('settings')}>
          <Icon name="system" size={16} />
          {t('设置', 'Settings')}
        </button>
      </div>
    </aside>
  );
}

// Match the native embedded dock range. The browser can be resized while
// reading or typing without remounting either pane or restarting the tour.
export function DockDivider({ stage }) {
  const [size, resize] = useState(480);
  const start = useRef(null);
  const apply = (px) => {
    const width = Math.round(Math.max(320, Math.min(960, px)));
    stage.current.style.setProperty('--dock-size', width + 'px');
    resize(width);
  };
  return (
    <div
      className="dock-divider"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('调整工具区宽度', 'Resize tool pane')}
      aria-valuenow={size}
      aria-valuemin={320}
      aria-valuemax={960}
      title={t('拖动调整宽度，双击还原', 'Drag to resize, double-click to reset')}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const width = e.currentTarget.parentElement.getBoundingClientRect().width + 8;
        start.current = { x: e.clientX, width };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (start.current) apply(start.current.width + start.current.x - e.clientX);
      }}
      onLostPointerCapture={() => {
        start.current = null;
      }}
      onDoubleClick={() => apply(480)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          apply(size + (e.key === 'ArrowLeft' ? 16 : -16));
        } else if (e.key === 'Home') apply(480);
      }}
    />
  );
}
