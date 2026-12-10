import { Fragment, useMemo, useState } from 'react';
import type { DashboardContextBreakdown } from '../../contracts/src/dashboard.ts';
import { t, useLocale } from './lib-i18n.ts';
import {
  buildContextBreakdownModel,
  CONTEXT_BREAKDOWN_CATEGORY_ORDER,
  contextCategoryLabel,
  formatCompactTokens,
  messagePartLabel,
  orderContextBreakdownCategories,
  type ContextBreakdownModel,
  type ContextBreakdownSegment,
  type ContextMessageMixSegment,
  type ContextMessagePartId,
} from './lib-dashboard-reading.ts';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-context-breakdown.css';

export {
  buildContextBreakdownModel,
  CONTEXT_BREAKDOWN_CATEGORY_ORDER,
  contextCategoryLabel,
  formatCompactTokens,
  messagePartLabel,
  orderContextBreakdownCategories,
  type ContextBreakdownModel,
  type ContextBreakdownSegment,
  type ContextMessageMixSegment,
  type ContextMessagePartId,
};

export interface ContextBreakdownPanelProps {
  variant?: 'popover' | 'sidebar';
  breakdown?: DashboardContextBreakdown | null;
  usedTokens?: number | null;
  windowTokens?: number | null;
  stale?: boolean;
  defaultExpanded?: boolean;
}

/**
 * Segmented context breakdown bar and category table shared across all 7 providers.
 * Every category keeps its native/estimated provenance honestly without fabricating totals.
 */
export function ContextBreakdownPanel({
  variant = 'popover',
  breakdown = null,
  usedTokens = null,
  windowTokens = null,
  stale = false,
  defaultExpanded = true,
}: ContextBreakdownPanelProps) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const model = useMemo(
    () => buildContextBreakdownModel({ breakdown, usedTokens, windowTokens }),
    [breakdown, usedTokens, windowTokens],
  );
  const {
    categories,
    used,
    denominator,
    percent,
    segments,
    allEstimated,
    messageParts,
    messageMixSegments,
    hasDetails,
  } = model;

  const details = breakdown?.details;
  const messageMix = messageParts
    .map((part) => `${part.label} ${formatCompactTokens(part.tokens, locale)}`)
    .join(' · ');
  const messageRowTitle = messageMix
    ? t(`消息构成：${messageMix}`, `Message mix: ${messageMix}`)
    : undefined;
  const messageMixLabel = messageMix
    ? t(`消息构成：${messageMix}`, `Message mix: ${messageMix}`)
    : t('消息构成未上报。', 'Message mix not reported.');
  const showMessageMix = messageMixSegments.length > 0 && messageParts.length > 0;

  return (
    <div
      className="ctx-breakdown"
      data-variant={variant}
      data-stale={stale ? 'true' : undefined}
      aria-label={t('上下文占用构成', 'Context usage breakdown')}
    >
      <header className="ctx-head">
        <span className="ctx-pct" data-over={percent !== null && percent >= 90 ? '1' : undefined}>
          {percent === null ? '—' : `${percent}%`}
        </span>
        <span className="ctx-used">
          {used === null
            ? t('用量未上报', 'Usage not reported')
            : `${formatCompactTokens(used, locale)}${denominator === null ? '' : ` / ${formatCompactTokens(denominator, locale)}`}`}
        </span>
        {breakdown?.basis ? (
          <span
            className="ctx-basis"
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
            {allEstimated || breakdown.basis !== 'native'
              ? t('估算', 'Estimated')
              : t('原生', 'Native')}
          </span>
        ) : null}
        {categories.length > 0 ? (
          <button
            type="button"
            className="ctx-collapse-btn"
            aria-expanded={expanded}
            aria-label={expanded ? t('收起上下文分类', 'Collapse context breakdown') : t('展开上下文分类', 'Expand context breakdown')}
            title={expanded ? t('收起分类', 'Collapse') : t('展开分类', 'Expand')}
            onClick={() => setExpanded((open) => !open)}
          >
            <Icon name="chev" size={12} className="ctx-details-chev" />
          </button>
        ) : null}
      </header>

      {breakdown && categories.length > 0 ? (
        <>
          <div
            className="ctx-bar"
            role="img"
            aria-label={t(`上下文占用 ${percent ?? 0}%`, `Context usage ${percent ?? 0}%`)}
          >
            {segments.map(({ category, width }) => (
              <span
                key={category.id}
                className="ctx-seg"
                data-id={category.id}
                data-kind={category.kind}
                style={{ width: `${width.toFixed(2)}%` }}
                title={`${contextCategoryLabel(category.id)} · ${formatCompactTokens(category.tokens, locale)}`}
              />
            ))}
          </div>

          <SmoothHeight>
            {expanded ? (
              <div className="ctx-body">
                <ol className="ctx-list">
                  {categories.map((category) => (
                    <Fragment key={category.id}>
                      <li
                        className="ctx-row"
                        data-id={category.id}
                        data-kind={category.kind}
                        title={category.id === 'messages' ? messageRowTitle : undefined}
                      >
                        <i className="ctx-swatch" data-id={category.id} aria-hidden="true" />
                        <span className="ctx-row-label">{contextCategoryLabel(category.id)}</span>
                        {!allEstimated && category.quality === 'estimated' ? (
                          <span
                            className="ctx-row-quality"
                            title={t('该项为估算值。', 'This value is estimated.')}
                          >
                            {t('估算', 'Est.')}
                          </span>
                        ) : null}
                        <span className="ctx-row-tokens">
                          {formatCompactTokens(category.tokens, locale)}
                        </span>
                        <span className="ctx-row-share">
                          {denominator
                            ? `${Math.max(0, Math.min(100, Math.round((category.tokens / denominator) * 100)))}%`
                            : '—'}
                        </span>
                      </li>
                      {showMessageMix && category.id === 'messages' ? (
                        <li className="ctx-mix-row" role="presentation">
                          <span
                            className="ctx-mix"
                            role="img"
                            aria-label={messageMixLabel}
                            title={messageRowTitle}
                          >
                            {messageMixSegments.map((part) => (
                              <span
                                key={part.id}
                                className="ctx-mix-seg"
                                data-id={part.id}
                                data-zero={part.tokens > 0 ? undefined : '1'}
                                style={{ width: `${part.width.toFixed(2)}%` }}
                                title={`${part.label} · ${formatCompactTokens(part.tokens, locale)}`}
                              />
                            ))}
                          </span>
                        </li>
                      ) : null}
                    </Fragment>
                  ))}
                </ol>

                {hasDetails && details ? (
                  <div className="ctx-details">
                    <button
                      type="button"
                      className="ctx-details-toggle"
                      aria-expanded={detailsOpen}
                      onClick={() => setDetailsOpen((open) => !open)}
                    >
                      <Icon name="chev" size={12} className="ctx-details-chev" />
                      {detailsOpen ? t('收起明细', 'Hide details') : t('查看明细', 'Show details')}
                    </button>
                    <SmoothHeight>
                      {detailsOpen ? (
                        <div className="ctx-details-body">
                          {details.mcp_tools?.length ? (
                            <div className="ctx-detail-group">
                              <h5>{t('MCP 工具', 'MCP tools')}</h5>
                              <ul>
                                {details.mcp_tools.map((tool) => (
                                  <li key={`${tool.server}:${tool.name}`}>
                                    <span className="ctx-detail-name">
                                      {`${tool.server} · ${tool.name}`}
                                    </span>
                                    <span className="ctx-detail-tokens">
                                      {formatCompactTokens(tool.tokens, locale)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {details.memory_files?.length ? (
                            <div className="ctx-detail-group">
                              <h5>{t('记忆文件', 'Memory files')}</h5>
                              <ul>
                                {details.memory_files.map((file) => (
                                  <li key={file.path}>
                                    <span className="ctx-detail-name">{file.path}</span>
                                    <span className="ctx-detail-tokens">
                                      {formatCompactTokens(file.tokens, locale)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {details.skills ? (
                            <div className="ctx-detail-group">
                              <h5>{t('技能', 'Skills')}</h5>
                              <p className="ctx-detail-line">
                                {t(
                                  `已加载 ${details.skills.included} / ${details.skills.total} 个 · ${formatCompactTokens(details.skills.tokens, locale)}`,
                                  `${details.skills.included} of ${details.skills.total} loaded · ${formatCompactTokens(details.skills.tokens, locale)}`,
                                )}
                              </p>
                            </div>
                          ) : null}
                          {messageParts.length ? (
                            <div className="ctx-detail-group">
                              <h5>{t('消息构成', 'Message mix')}</h5>
                              <ul>
                                {messageParts.map((part) => (
                                  <li key={part.id}>
                                    <span className="ctx-detail-name">{part.label}</span>
                                    <span className="ctx-detail-tokens">
                                      {formatCompactTokens(part.tokens, locale)}
                                    </span>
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
              </div>
            ) : null}
          </SmoothHeight>
        </>
      ) : (
        <p className="ctx-empty">
          {t('该会话暂未上报上下文分类。', 'This session has not reported a context breakdown yet.')}
        </p>
      )}
    </div>
  );
}
