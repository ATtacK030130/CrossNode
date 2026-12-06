import { Fragment } from 'react';
import { t as tr } from './lib-i18n.ts';
import type { QuotaRatioView, QuotaWindow } from './lib-quota-presentation.ts';
import { quotaResetPending } from './lib-quota-presentation.ts';
import {
  antigravityForecast,
  antigravityForecastText,
  antigravityQuotaGroups,
  antigravityWindowLabel,
  currentAntigravityGroup,
  orderAntigravityGroups,
  type AntigravityQuotaGroup,
} from './lib-antigravity-quota.ts';
import { QuotaRatioRow } from './ui-dashboard-quota-row.tsx';

function rowTitle(group: AntigravityQuotaGroup, view: QuotaRatioView, now: number) {
  const forecast = quotaResetPending(view, now) ? null : antigravityForecast(view, now);
  const hint =
    forecast && forecast.outlook !== 'idle' && (forecast.forecastReady || forecast.warmingUp)
      ? antigravityForecastText(forecast)
      : '';
  return [`${group.name} · ${antigravityWindowLabel(view)}`, hint].filter(Boolean).join('\n');
}

/**
 * Antigravity allowance: one short heading per model family (the current
 * model's first), followed by the panel's ordinary rows. Rows are returned as
 * direct children of the section so they share the panel's column grid.
 */
export function AntigravityQuota({
  windows,
  model,
  now,
  stale,
}: {
  windows: readonly QuotaWindow[];
  model?: string | null;
  now: number;
  stale: boolean;
}) {
  const groups = orderAntigravityGroups(antigravityQuotaGroups(windows), model);
  if (!groups.length) return <p className="dashboard-empty-value">—</p>;
  const current = currentAntigravityGroup(groups, model);
  return (
    <>
      {groups.map((group) => (
        <Fragment key={group.id}>
          <p className="ag-quota-group" data-current={group === current ? 'true' : undefined}>
            <span>{group.name}</span>
            {group === current && <span className="ag-quota-current">{tr('当前模型', 'Current model')}</span>}
          </p>
          {group.views.map((view) => (
            <QuotaRatioRow
              key={view.id}
              view={view}
              now={now}
              stale={stale}
              label={antigravityWindowLabel(view, 'column')}
              title={rowTitle(group, view, now)}
            />
          ))}
        </Fragment>
      ))}
    </>
  );
}
