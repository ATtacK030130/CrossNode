import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { MenuButton, type MenuItem } from './ui-menu.tsx';
import './styles-composer-modes.css';

export type SubagentPolicy = 'off' | 'balanced' | 'aggressive';
export type WebSearchMode = 'disabled' | 'cached' | 'live';

/** One, two or three parallel strokes. Unused ones stay as faint slots, so the box never changes. */
export function SubagentIcon({ mode }: { mode: SubagentPolicy }) {
  const level = mode === 'off' ? 'off' : mode === 'aggressive' ? 'max' : 'mid';
  return (
    <svg className="mode-icon" data-level={level} width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
        <path d="M2.2 12.9 4.8 3.1" />
        <path className="mode-lane" data-on={mode !== 'off' || undefined} d="M6.7 12.9 9.3 3.1" />
        <path className="mode-lane" data-on={mode === 'aggressive' || undefined} d="M11.2 12.9 13.8 3.1" />
      </g>
    </svg>
  );
}

/** A globe; the cached index adds a dot at its corner. */
export function WebSearchIcon({ mode }: { mode: WebSearchMode }) {
  const level = mode === 'disabled' ? 'off' : mode === 'live' ? 'max' : 'mid';
  return (
    <svg className="mode-icon" data-level={level} width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.7" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M2.5 8h11M8 2.3c1.6 1.5 2.4 3.5 2.4 5.7S9.6 12.2 8 13.7C6.4 12.2 5.6 10.2 5.6 8S6.4 3.8 8 2.3Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {mode === 'cached' ? <circle cx="14.1" cy="14.1" r="1.7" fill="currentColor" /> : null}
    </svg>
  );
}

type Choice<T> = { id: T; label: string; description: string };

/**
 * Picking the member's own default clears the conversation's override, so the default is marked in
 * the list instead of having a "follow the default" entry of its own.
 */
function choiceItems<T extends string>(
  choices: Array<Choice<T>>,
  current: T,
  fallback: T,
  onChange: (next: T | null) => void,
): MenuItem[] {
  return choices.map(({ id, label, description }) => ({
    id,
    label,
    description,
    meta: id === fallback ? tr('默认', 'Default') : undefined,
    checked: id === current,
    onSelect: () => {
      if (id !== current) onChange(id === fallback ? null : id);
    },
  }));
}

/**
 * Subagent policy and web search for the next turns, as two small buttons between the model and
 * the effort chip. They are the only place to change either, so no toolbar level hides them.
 */
export function ModeButtons({
  provider,
  subagent,
  web,
  disabled,
  busy,
  running,
}: {
  provider: string;
  /** `fallback` is the member's saved default; without `onChange` the control is not offered. */
  subagent: { mode: SubagentPolicy; fallback: SubagentPolicy; onChange?: (mode: SubagentPolicy | null) => void };
  web: { mode: WebSearchMode; fallback: WebSearchMode; onChange?: (mode: WebSearchMode | null) => void };
  disabled?: boolean;
  busy?: boolean;
  running?: boolean;
}) {
  useChatLocale();
  if (!subagent.onChange && !web.onChange) return null;
  const isCodex = provider === 'codex';
  const waiting = running
    ? ' · ' + tr('回复进行中，结束后可更改', 'Reply in progress; wait to finish before changing')
    : '';
  const policies: Array<Choice<SubagentPolicy>> = [
    {
      id: 'off',
      label: tr('单兵', 'Solo'),
      description: isCodex
        ? tr('不派子任务；进出这一档会重启常驻进程，对话自动续接', 'No subagents; entering or leaving restarts the resident process and resumes')
        : provider === 'antigravity'
          ? tr('不派子任务（生图除外），由主 Agent 自己做', 'No subagents except image generation; the main Agent does the work')
          : tr('不派子任务，全部由主 Agent 自己做', 'No subagents; the main Agent does everything'),
    },
    {
      id: 'balanced',
      label: tr('平衡', 'Balanced'),
      description: tr('按任务大小自行判断要不要派', 'Decides by the size of the task'),
    },
    {
      id: 'aggressive',
      label: tr('优先并行', 'Prefer parallel'),
      description: tr('能拆开的任务优先拆开同时做', 'Splits work and runs it in parallel when it can'),
    },
  ];
  const searches: Array<Choice<WebSearchMode>> = [
    {
      id: 'disabled',
      label: tr('关闭', 'Off'),
      description: tr('不用原生联网搜索（会话浏览器不受影响）', 'No native web search (the task browser is separate)'),
    },
    {
      id: 'cached',
      label: tr('缓存优先', 'Cached'),
      description: tr('使用 Codex 缓存的搜索索引', 'Uses the cached Codex search index'),
    },
    {
      id: 'live',
      label: tr('实时联网', 'Live'),
      description: tr('每次都搜索最新网页', 'Searches the live web'),
    },
  ];
  const live = web.mode === 'live';
  const toggleHint = running
    ? waiting
    : ' · ' +
      (live ? tr('点击关闭', 'click to turn off') : tr('点击开启', 'click to turn on')) +
      (provider === 'antigravity'
        ? ''
        : tr('（会重启常驻进程，对话自动续接）', ' (restarts the resident process and resumes)'));
  return (
    <span className="mode-buttons">
      {subagent.onChange ? (
        <MenuButton
          className="mode-button"
          title={tr('子任务策略：', 'Subagents: ') + policies.find((item) => item.id === subagent.mode)!.label + waiting}
          label={<SubagentIcon mode={subagent.mode} />}
          align="end"
          disabled={disabled}
          busy={busy}
          quiet
          chevron={false}
          sections={[
            {
              label: tr('子任务策略', 'Subagents'),
              items: choiceItems(policies, subagent.mode, subagent.fallback, subagent.onChange),
            },
          ]}
        />
      ) : null}
      {!web.onChange ? null : isCodex ? (
        <MenuButton
          className="mode-button"
          title={tr('联网搜索：', 'Web search: ') + searches.find((item) => item.id === web.mode)!.label + waiting}
          label={<WebSearchIcon mode={web.mode} />}
          align="end"
          disabled={disabled}
          busy={busy}
          quiet
          chevron={false}
          sections={[
            {
              label: tr('联网搜索', 'Web search'),
              hint: tr('切换会重启常驻进程', 'Restarts the process'),
              items: choiceItems(searches, web.mode, web.fallback, web.onChange),
            },
          ]}
        />
      ) : (
        <button
          type="button"
          className="menu-trigger mode-button"
          aria-label={tr('联网搜索', 'Web search')}
          aria-pressed={live}
          aria-busy={busy || undefined}
          title={(live ? tr('联网搜索：已开启', 'Web search: on') : tr('联网搜索：已关闭', 'Web search: off')) + toggleHint}
          disabled={disabled}
          onClick={() => {
            if (busy) return;
            const next = live ? 'disabled' : 'live';
            web.onChange!(next === web.fallback ? null : next);
          }}
        >
          <WebSearchIcon mode={web.mode} />
        </button>
      )}
    </span>
  );
}
