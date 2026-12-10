import { Fragment, useMemo, useState } from 'react';
import { t, useLocale, type Locale } from './lib-i18n.ts';
import { Button, ErrorNote, Loading } from './ui-kit.tsx';
import { Select } from './ui-select.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { Icon } from './ui-icons.tsx';
import type { ApiError } from './lib-api.ts';
import { resolveEffectiveContextLimit } from './lib-dashboard-reading.ts';
import './styles-context-breakdown.css';

export { resolveEffectiveContextLimit };

export type ContextBreakdownCategoryId =
  | 'system_prompt'
  | 'system_tools'
  | 'mcp_tools'
  | 'mcp_instructions'
  | 'skills'
  | 'memory'
  | 'messages'
  | 'autocompact_buffer'
  | 'free'
  | 'deferred_mcp_tools'
  | 'deferred_system_tools'
  | 'other';

export type ContextBreakdownKind = 'used' | 'free' | 'buffer' | 'deferred';
export type ContextBreakdownQuality = 'reported' | 'estimated';

export interface ContextBreakdownCategory {
  id: ContextBreakdownCategoryId;
  tokens: number;
  kind: ContextBreakdownKind;
  quality: ContextBreakdownQuality;
  /** Optional backend label; the panel keeps its own localized names. */
  label?: string;
}

/** How the `messages` category splits into user, assistant, tool and attachment tokens. */
export interface ContextMessageBreakdown {
  tool_call_tokens: number;
  tool_result_tokens: number;
  attachment_tokens: number;
  assistant_tokens: number;
  user_tokens: number;
}

export interface ContextBreakdownDetails {
  mcp_tools?: Array<{ server: string; name: string; tokens: number; deferred?: boolean }>;
  memory_files?: Array<{ path: string; tokens: number }>;
  skills?: { total: number; included: number; tokens: number };
  message_breakdown?: ContextMessageBreakdown;
}

export interface ContextBreakdownData {
  basis: 'native' | 'estimated';
  categories: ContextBreakdownCategory[];
  details?: ContextBreakdownDetails;
  auto_compact?: {
    enabled: boolean;
    threshold_tokens: number | null;
    source: 'native' | 'host';
    /** Compaction ran but usage stayed above the threshold, so auto-compact is paused. */
    ineffective?: boolean;
    /** The new threshold is enforced by the host fallback until the runtime restarts. */
    pending_restart?: boolean;
  };
}

/** Per-conversation auto-compact setting (`conversation_options.auto_compact`). */
export interface AutoCompactSetting {
  mode: 'default' | 'off' | 'window';
  window_tokens?: number;
}

export interface AutoCompactOption {
  value: string;
  mode: 'default' | 'off' | 'window';
  windowTokens: number | null;
}

// --- context-breakdown-helpers:start ---
const COMPACT_WINDOW_PRESETS: readonly number[] = [100_000, 200_000, 400_000, 600_000, 1_000_000];

export function buildAutoCompactPresets(windowTokens: number | null | undefined): AutoCompactOption[] {
  const modelWindow =
    typeof windowTokens === 'number' && Number.isFinite(windowTokens) && windowTokens > 0
      ? Math.floor(windowTokens)
      : null;
  const presets: AutoCompactOption[] = [{ value: 'default', mode: 'default', windowTokens: null }];
  for (const candidate of COMPACT_WINDOW_PRESETS) {
    // A threshold larger than the model's own window can never trigger, so it is not offered.
    if (modelWindow !== null && candidate > modelWindow) continue;
    presets.push({ value: 'window:' + candidate, mode: 'window', windowTokens: candidate });
  }
  presets.push({ value: 'off', mode: 'off', windowTokens: null });
  return presets;
}

function trimUnit(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

export function formatCompactTokens(tokens: number, locale: 'zh-CN' | 'zh-TW' | 'en'): string {
  const value = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  if (locale === 'en') {
    if (value >= 1_000_000) return trimUnit(value / 1_000_000) + 'M';
    if (value >= 1_000) return trimUnit(value / 1_000) + 'K';
    return String(value);
  }
  if (value >= 10_000) return trimUnit(value / 10_000) + '万';
  return String(value);
}

export function autoCompactSelection(setting: AutoCompactSetting | null | undefined): string {
  if (!setting) return 'default';
  if (setting.mode === 'off') return 'off';
  if (
    setting.mode === 'window' &&
    typeof setting.window_tokens === 'number' &&
    Number.isFinite(setting.window_tokens) &&
    setting.window_tokens > 0
  ) {
    return 'window:' + Math.floor(setting.window_tokens);
  }
  return 'default';
}

export function autoCompactFromSelection(value: string): AutoCompactSetting {
  if (value === 'off') return { mode: 'off' };
  if (value.startsWith('window:')) {
    const tokens = Number(value.slice('window:'.length));
    if (Number.isFinite(tokens) && tokens > 0) return { mode: 'window', window_tokens: Math.floor(tokens) };
  }
  return { mode: 'default' };
}
// --- context-breakdown-helpers:end ---

const CATEGORY_ORDER: readonly ContextBreakdownCategoryId[] = [
  'system_prompt',
  'system_tools',
  'mcp_tools',
  'mcp_instructions',
  'skills',
  'memory',
  'messages',
  'autocompact_buffer',
  'deferred_mcp_tools',
  'deferred_system_tools',
  'other',
  'free',
];

function categoryLabel(id: ContextBreakdownCategoryId): string {
  switch (id) {
    case 'system_prompt': return t('系统提示词', 'System prompt');
    case 'system_tools': return t('系统工具', 'System tools');
    case 'mcp_tools': return t('MCP 工具', 'MCP tools');
    case 'mcp_instructions': return t('MCP 指令', 'MCP instructions');
    case 'skills': return t('技能', 'Skills');
    case 'memory': return t('记忆', 'Memory');
    case 'messages': return t('消息', 'Messages');
    case 'autocompact_buffer': return t('自动压缩缓冲', 'Auto-compact buffer');
    case 'free': return t('可用', 'Free');
    case 'deferred_mcp_tools': return t('延迟 MCP 工具', 'Deferred MCP tools');
    case 'deferred_system_tools': return t('延迟系统工具', 'Deferred system tools');
    default: return t('其他', 'Other');
  }
}

function autoCompactLabel(option: AutoCompactOption, locale: Locale): string {
  if (option.mode === 'default') return t('模型默认', 'Model default');
  if (option.mode === 'off') return t('关闭', 'Off');
  return formatCompactTokens(option.windowTokens ?? 0, locale);
}

type MessagePartId = 'user' | 'assistant' | 'tool_call' | 'tool_result' | 'attachment';

function messagePartLabel(id: MessagePartId): string {
  switch (id) {
    case 'user': return t('用户消息', 'User messages');
    case 'assistant': return t('助手回复', 'Assistant replies');
    case 'tool_call': return t('工具调用', 'Tool calls');
    case 'tool_result': return t('工具结果', 'Tool results');
    default: return t('附件', 'Attachments');
  }
}

export interface ContextBreakdownPanelProps {
  variant: 'sidebar' | 'popover';
  breakdown?: ContextBreakdownData | null;
  usedTokens?: number | null;
  windowTokens?: number | null;
  autoCompact?: AutoCompactSetting | null;
  onChangeAutoCompact?: (next: AutoCompactSetting) => void;
  onCompactNow?: () => void;
  /** A turn is running: compacting now would fight the live reply, so the button explains itself instead. */
  turnActive?: boolean;
  compacting?: boolean;
  busy?: boolean;
  loading?: boolean;
  error?: ApiError | null;
  onRetry?: () => void;
}

/**
 * Context usage breakdown plus the auto-compact threshold control. `sidebar` is the full
 * inspector block; `popover` is the compact bottom-bar sheet and omits the detail lists.
 * Every number keeps its reported/estimated honesty: nothing is rounded into a fake total.
 */
export function ContextBreakdownPanel({
  variant,
  breakdown = null,
  usedTokens = null,
  windowTokens = null,
  autoCompact = null,
  onChangeAutoCompact,
  onCompactNow,
  turnActive = false,
  compacting = false,
  busy = false,
  loading = false,
  error = null,
  onRetry,
}: ContextBreakdownPanelProps) {
  const locale = useLocale();
  const [detailsOpen, setDetailsOpen] = useState(false);

  const categories = useMemo(() => {
    const reported = breakdown?.categories ?? [];
    const byId = new Map(reported.map((category) => [category.id, category]));
    const ordered = CATEGORY_ORDER.flatMap((id) => {
      const category = byId.get(id);
      return category ? [category] : [];
    });
    const known = new Set<string>(CATEGORY_ORDER);
    // A category the backend adds later still shows, in its reported order.
    return [...ordered, ...reported.filter((category) => !known.has(category.id))];
  }, [breakdown]);

  const categoryTotal = useMemo(
    () =>
      categories.reduce(
        (sum, category) => sum + (Number.isFinite(category.tokens) ? Math.max(0, category.tokens) : 0),
        0,
      ),
    [categories],
  );

  const { modelWindow, effectiveLimit, thresholdApplied } = resolveEffectiveContextLimit(
    windowTokens,
    autoCompact,
    breakdown?.auto_compact ?? null,
  );
  const used =
    typeof usedTokens === 'number' && Number.isFinite(usedTokens) ? Math.max(0, Math.round(usedTokens)) : null;
  const denominator = effectiveLimit ?? (categoryTotal > 0 ? categoryTotal : null);
  const percent = used !== null && denominator ? Math.min(100, Math.round((used / denominator) * 100)) : null;

  // When a lower auto-compact threshold (e.g. 600K) is active, scale the `free` headroom row
  // to reflect remaining room before compaction instead of the unused portion of the raw 1M window.
  const displayCategories = useMemo(() => {
    if (!thresholdApplied || effectiveLimit === null || used === null) return categories;
    const freeToThreshold = Math.max(0, effectiveLimit - used);
    return categories.map((category) =>
      category.id === 'free' ? { ...category, tokens: freeToThreshold } : category,
    );
  }, [categories, thresholdApplied, effectiveLimit, used]);

  const selection = autoCompactSelection(autoCompact);
  const options = useMemo(() => {
    const presets = buildAutoCompactPresets(modelWindow);
    if (presets.some((preset) => preset.value === selection)) return presets;
    // A saved threshold outside the preset ladder stays selectable instead of silently resetting.
    const current: AutoCompactOption = {
      value: selection,
      mode: 'window',
      windowTokens: Number(selection.slice('window:'.length)),
    };
    return [
      ...presets.filter((preset) => preset.mode !== 'off'),
      current,
      ...presets.filter((preset) => preset.mode === 'off'),
    ];
  }, [modelWindow, selection]);

  const segments = useMemo(
    () =>
      displayCategories
        .filter((category) => Number.isFinite(category.tokens) && category.tokens > 0 && category.kind !== 'deferred')
        .map((category) => ({
          category,
          width: denominator ? Math.max(0, Math.min(100, (category.tokens / denominator) * 100)) : 0,
        })),
    [displayCategories, denominator],
  );

  const details = breakdown?.details;
  const messageBreakdown = details?.message_breakdown;
  // Zero parts are dropped: an empty row would read as "reported and empty" instead of "not reported".
  const messageParts = messageBreakdown
    ? (
        [
          ['user', messageBreakdown.user_tokens],
          ['assistant', messageBreakdown.assistant_tokens],
          ['tool_call', messageBreakdown.tool_call_tokens],
          ['tool_result', messageBreakdown.tool_result_tokens],
          ['attachment', messageBreakdown.attachment_tokens],
        ] as Array<[MessagePartId, number]>
      )
        .filter(([, tokens]) => Number.isFinite(tokens) && tokens > 0)
        .map(([id, tokens]) => ({ id, tokens, label: messagePartLabel(id) }))
    : [];
  const messageMix = messageParts
    .map((part) => part.label + ' ' + formatCompactTokens(part.tokens, locale))
    .join(' · ');
  const messageRowTitle = messageMix ? t(`消息构成：${messageMix}`, `Message mix: ${messageMix}`) : undefined;
  // The popover strip keeps all five parts so the hues stay stable; a zero part collapses to no width.
  const messageMixSegments = messageBreakdown
    ? (() => {
        const rows: Array<[MessagePartId, number]> = [
          ['user', messageBreakdown.user_tokens],
          ['assistant', messageBreakdown.assistant_tokens],
          ['tool_call', messageBreakdown.tool_call_tokens],
          ['tool_result', messageBreakdown.tool_result_tokens],
          ['attachment', messageBreakdown.attachment_tokens],
        ];
        const total = rows.reduce((sum, [, raw]) => sum + (Number.isFinite(raw) && raw > 0 ? raw : 0), 0);
        return rows.map(([id, raw]) => {
          const tokens = Number.isFinite(raw) && raw > 0 ? raw : 0;
          return {
            id,
            tokens,
            label: messagePartLabel(id),
            width: total > 0 ? Math.max(0, Math.min(100, (tokens / total) * 100)) : 0,
          };
        });
      })()
    : [];
  const showMessageMix = variant === 'popover' && messageMixSegments.length > 0;
  const messageMixLabel = messageMix
    ? t(`消息构成：${messageMix}`, `Message mix: ${messageMix}`)
    : t('消息构成未上报。', 'Message mix not reported.');
  const showDetails =
    variant === 'sidebar' &&
    Boolean(
      details &&
        ((details.mcp_tools?.length ?? 0) > 0 ||
          (details.memory_files?.length ?? 0) > 0 ||
          details.skills ||
          messageParts.length > 0),
    );

  // One badge is enough when every category is estimated; per-row badges only help when sources are mixed.
  const breakdownCategories = breakdown?.categories ?? [];
  const allEstimated =
    breakdownCategories.length > 0 && breakdownCategories.every((category) => category.quality === 'estimated');

  if (loading && !breakdown) {
    return (
      <section className='ctx-breakdown' data-variant={variant} aria-label={t('上下文占用', 'Context usage')}>
        <Loading label={t('读取上下文占用', 'Loading context usage')} />
      </section>
    );
  }

  const suppressMidTurnError = Boolean(turnActive && error && (breakdown || used !== null));

  return (
    <section className='ctx-breakdown' data-variant={variant} aria-label={t('上下文占用', 'Context usage')}>
      {!suppressMidTurnError ? <ErrorNote error={error} onRetry={onRetry} /> : null}
      <header className='ctx-head'>
        <span className='ctx-pct' data-over={percent !== null && percent >= 95 ? '1' : undefined}>
          {percent === null ? '—' : percent + '%'}
        </span>
        <span
          className='ctx-used'
          title={
            thresholdApplied && modelWindow !== null && effectiveLimit !== null
              ? t(
                  `按自动压缩门槛 ${formatCompactTokens(effectiveLimit, locale)} 计算（模型窗口 ${formatCompactTokens(modelWindow, locale)}）`,
                  `Calculated against the ${formatCompactTokens(effectiveLimit, locale)} auto-compact threshold (model window ${formatCompactTokens(modelWindow, locale)})`,
                )
              : undefined
          }
        >
          {used === null
            ? t('用量未上报', 'Usage not reported')
            : formatCompactTokens(used, locale) +
              (denominator === null ? '' : ' / ' + formatCompactTokens(denominator, locale))}
        </span>
        {breakdown?.basis ? (
          <span
            className='ctx-basis'
            data-basis={allEstimated ? 'estimated' : breakdown.basis}
            title={
              allEstimated || breakdown.basis !== 'native'
                ? t(
                    '分类由 Crossnode 估算，总量以 Provider 上报为准。',
                    'Categories are estimated by Crossnode; the total follows the provider report.',
                  )
                : t('分类由 Provider 原生上报。', 'Categories are reported natively by the provider.')
            }
          >
            {allEstimated || breakdown.basis !== 'native' ? t('估算', 'Estimated') : t('原生', 'Native')}
          </span>
        ) : null}
      </header>
      {thresholdApplied && modelWindow !== null && effectiveLimit !== null ? (
        <p className='ctx-window-note'>
          {t(
            `按压缩门槛 ${formatCompactTokens(effectiveLimit, locale)} 计 · 模型上限 ${formatCompactTokens(modelWindow, locale)}`,
            `Scaled to ${formatCompactTokens(effectiveLimit, locale)} compact threshold · Model max ${formatCompactTokens(modelWindow, locale)}`,
          )}
        </p>
      ) : null}
      {turnActive ? (
        <p className='ctx-live-note' role='status'>
          {suppressMidTurnError
            ? t(
                '本轮进行中，暂显示上次读数，回合结束后自动刷新。',
                'Turn in progress; showing last reading and refreshing automatically once it finishes.',
              )
            : t(
                '本轮进行中 · 回合结束后自动同步最新明细',
                'Turn in progress · refreshes automatically when the turn finishes',
              )}
        </p>
      ) : null}

      {breakdown ? (
        <>
          <div
            className='ctx-bar'
            role='img'
            aria-label={t(`上下文占用 ${percent ?? 0}%`, `Context usage ${percent ?? 0}%`)}
          >
            {segments.map(({ category, width }) => (
              <span
                key={category.id}
                className='ctx-seg'
                data-id={category.id}
                data-kind={category.kind}
                style={{ width: width.toFixed(2) + '%' }}
                title={categoryLabel(category.id) + ' · ' + formatCompactTokens(category.tokens, locale)}
              />
            ))}
          </div>
          <ol className='ctx-list'>
            {displayCategories.map((category) => (
              <Fragment key={category.id}>
                <li
                  className='ctx-row'
                  data-id={category.id}
                  data-kind={category.kind}
                  title={category.id === 'messages' ? messageRowTitle : undefined}
                >
                  <i className='ctx-swatch' data-id={category.id} aria-hidden='true' />
                  <span className='ctx-row-label'>{categoryLabel(category.id)}</span>
                  {!allEstimated && category.quality === 'estimated' ? (
                    <span className='ctx-row-quality' title={t('该项为估算值。', 'This value is estimated.')}>
                      {t('估算', 'Estimated')}
                    </span>
                  ) : null}
                  <span className='ctx-row-tokens'>{formatCompactTokens(category.tokens, locale)}</span>
                  <span className='ctx-row-share'>
                    {denominator
                      ? Math.max(0, Math.min(100, Math.round((category.tokens / denominator) * 100))) + '%'
                      : '—'}
                  </span>
                </li>
                {showMessageMix && category.id === 'messages' ? (
                  <li className='ctx-mix-row' role='presentation'>
                    <span className='ctx-mix' role='img' aria-label={messageMixLabel} title={messageRowTitle}>
                      {messageMixSegments.map((part) => (
                        <span
                          key={part.id}
                          className='ctx-mix-seg'
                          data-id={part.id}
                          data-zero={part.tokens > 0 ? undefined : '1'}
                          style={{ width: part.width.toFixed(2) + '%' }}
                          title={part.label + ' · ' + formatCompactTokens(part.tokens, locale)}
                        />
                      ))}
                    </span>
                  </li>
                ) : null}
              </Fragment>
            ))}
          </ol>
        </>
      ) : (
        <p className='ctx-empty'>
          {t('该会话暂未上报上下文分类。', 'This session has not reported a context breakdown yet.')}
        </p>
      )}

      {showDetails && details ? (
        <div className='ctx-details'>
          <button
            type='button'
            className='ctx-details-toggle'
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <Icon name='chev' size={13} className='ctx-details-chev' />
            {detailsOpen ? t('收起明细', 'Hide details') : t('查看明细', 'Show details')}
          </button>
          <SmoothHeight>
            {detailsOpen ? (
              <div className='ctx-details-body'>
                {details.mcp_tools?.length ? (
                  <div className='ctx-detail-group'>
                    <h4>{t('MCP 工具', 'MCP tools')}</h4>
                    <ul>
                      {details.mcp_tools.map((tool) => (
                        <li key={tool.server + ':' + tool.name}>
                          <span className='ctx-detail-name'>{tool.server + ' · ' + tool.name}</span>
                          <span className='ctx-detail-tokens'>{formatCompactTokens(tool.tokens, locale)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {details.memory_files?.length ? (
                  <div className='ctx-detail-group'>
                    <h4>{t('记忆文件', 'Memory files')}</h4>
                    <ul>
                      {details.memory_files.map((file) => (
                        <li key={file.path}>
                          <span className='ctx-detail-name'>{file.path}</span>
                          <span className='ctx-detail-tokens'>{formatCompactTokens(file.tokens, locale)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {details.skills ? (
                  <div className='ctx-detail-group'>
                    <h4>{t('技能', 'Skills')}</h4>
                    <p className='ctx-detail-line'>
                      {t(
                        `已加载 ${details.skills.included} / ${details.skills.total} 个 · ${formatCompactTokens(details.skills.tokens, locale)}`,
                        `${details.skills.included} of ${details.skills.total} loaded · ${formatCompactTokens(details.skills.tokens, locale)}`,
                      )}
                    </p>
                  </div>
                ) : null}
                {messageParts.length ? (
                  <div className='ctx-detail-group'>
                    <h4>{t('消息构成', 'Message mix')}</h4>
                    <ul>
                      {messageParts.map((part) => (
                        <li key={part.id}>
                          <span className='ctx-detail-name'>{part.label}</span>
                          <span className='ctx-detail-tokens'>{formatCompactTokens(part.tokens, locale)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </SmoothHeight>
        </div>
      ) : null}

      <div className='ctx-autocompact'>
        {/* Without a writer the dropdown would only look editable, so it is not rendered at all. */}
        {onChangeAutoCompact ? (
          <>
            <label className='ctx-field'>
              <span>{t('自动压缩门槛', 'Auto-compact threshold')}</span>
              <Select
                value={selection}
                disabled={busy}
                onChange={(event) => onChangeAutoCompact(autoCompactFromSelection(event.target.value))}
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {autoCompactLabel(option, locale)}
                  </option>
                ))}
              </Select>
            </label>
            <p className='ctx-hint'>
              {t(
                '数值越低越早摘要旧消息，越省用量额度。',
                'A lower value summarizes old messages sooner and saves more quota.',
              )}
            </p>
          </>
        ) : null}
        {breakdown?.auto_compact ? (
          <p className='ctx-hint' data-tone='muted'>
            {breakdown.auto_compact.enabled
              ? t(
                  `当前生效门槛 ${breakdown.auto_compact.threshold_tokens === null ? '未上报' : formatCompactTokens(breakdown.auto_compact.threshold_tokens, locale)}（${breakdown.auto_compact.source === 'native' ? '原生' : '宿主兜底'}）`,
                  `Active threshold ${breakdown.auto_compact.threshold_tokens === null ? 'not reported' : formatCompactTokens(breakdown.auto_compact.threshold_tokens, locale)} (${breakdown.auto_compact.source === 'native' ? 'native' : 'host fallback'})`,
                )
              : t('自动压缩当前已关闭。', 'Auto-compact is currently off.')}
          </p>
        ) : null}
        {breakdown?.auto_compact?.ineffective ? (
          <p className='ctx-hint' data-tone='warn'>
            {t(
              '压缩后仍高于门槛，自动压缩已暂停。可手动压缩，或调高门槛后重试。',
              'Usage stayed above the threshold after compaction, so auto-compact is paused. Compact manually, or raise the threshold and retry.',
            )}
          </p>
        ) : null}
        {breakdown?.auto_compact?.pending_restart ? (
          <p className='ctx-hint' data-tone='info'>
            {t(
              '新门槛已由宿主兜底生效；重启运行时后改由 Provider 原生压缩。',
              'The new threshold is enforced by the host fallback; it becomes provider-native after the runtime restarts.',
            )}
          </p>
        ) : null}
        {onCompactNow ? (
          <Button
            small
            variant='quiet'
            busy={compacting}
            disabled={busy || compacting || turnActive}
            title={
              turnActive
                ? t('当前回合进行中，结束后可压缩。', 'A turn is running; compacting is available once it ends.')
                : undefined
            }
            onClick={onCompactNow}
          >
            {t('立即压缩', 'Compact now')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
