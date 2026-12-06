import { t as tr, useLocale } from './lib-i18n.ts';
import { useState } from 'react';
import { read, type Data } from './lib-api.ts';
import { useLocal, useResource } from './lib-hooks.ts';
import { ago, clock } from './lib-format.ts';
import type { Tone } from './lib-labels.ts';
import type { Project } from './lib-types.ts';
import { Button, ErrorNote, Notice, Pill, useAction } from './ui-kit.tsx';

type BrowserRow = Data<'browsers.list'>[number];
const PAGE = 100;

export const BROWSER_STATUS: Record<string, [string, Tone]> = {
  get creating(): [string, Tone] { return [tr("创建中", "Creating"), 'active']; },
  get running(): [string, Tone] { return [tr("运行中", "Running"), 'active']; },
  get closed(): [string, Tone] { return [tr("已关闭", "Closed"), 'muted']; },
  get closed_after_restart(): [string, Tone] { return [tr("后端重启后关闭", "Closed after backend restart"), 'unknown']; },
  get closed_unexpected(): [string, Tone] { return [tr("异常断开", "Unexpected disconnect"), 'bad']; },
  get failed(): [string, Tone] { return [tr("启动失败", "Failed to start"), 'bad']; },
};

/**
 * Closed browser history (`include_closed:true`), paged by `before` = last id. History rows
 * are read-only: snapshot/action/screenshot/events still need a live instance and a closed
 * ID is never recreated.
 */
export function BrowserHistory({ project }: { project: Project }) {
  useLocale();
  const [open, setOpen] = useLocal('crossnode.lab.browser-history', false);
  const first = useResource(open ? 'browsers-history:' + project.id : null, (signal) =>
    read('browsers.list', { project_id: project.id, include_closed: true, limit: PAGE }, signal),
  );
  const [older, setOlder] = useState<BrowserRow[]>([]);
  const [end, setEnd] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const more = useAction();
  const all = [...(first.data ?? []), ...older.filter((o) => !(first.data ?? []).some((f) => f.id === o.id))];
  const closed = all.filter((b) => b.active === false);
  const canMore = !end && (older.length > 0 || (first.data?.length ?? 0) >= PAGE);
  const loadMore = () => {
    const last = all[all.length - 1];
    if (!last) return;
    void more.run('more', async () => {
      const page = await read('browsers.list', { project_id: project.id, include_closed: true, limit: PAGE, before: last.id });
      setOlder((prev) => [...prev, ...page]);
      if (page.length < PAGE) setEnd(true);
    });
  };
  const current = closed.find((b) => b.id === picked) ?? null;
  return (
    <div className="stack tight">
      <label className="check" style={{ fontSize: 12.5 }}>
        <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />{tr("显示已关闭的历史", "Show closed browsers")}</label>
      {open ? (
        <>
          <ErrorNote error={first.error} onRetry={first.reload} title={tr("历史没有读到", "History unavailable")} />
          {first.data && !closed.length ? <span className="muted" style={{ fontSize: 12.5 }}>{tr("没有已关闭的浏览器记录。", "No closed browser records.")}</span> : null}
          {closed.length ? (
            <div className="list" role="listbox" aria-label={tr("已关闭的浏览器", "Closed browsers")}>
              {closed.map((b) => {
                const [text, tone] = BROWSER_STATUS[b.status] ?? [b.status, 'unknown'];
                return (
                  <button key={b.id} type="button" className="li" role="option" aria-selected={picked === b.id} onClick={() => setPicked(picked === b.id ? null : b.id)}>
                    <span className="top">
                      <b className="mono grow ellipsis">{b.id}</b>
                      <Pill tone={tone}>{text}</Pill>
                    </span>
                    <span className="sub">
                      <span className="mono">{b.last_url ?? b.url}</span>{tr("· 创建", "· Created")}{ago(b.created_at)}
                      {b.closed_at ? tr(" · 关闭 ", " · Closed ") + clock(b.closed_at) : tr(" · 关闭时间未记录", " · Closure time not recorded")}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {current ? (
            <Notice tone="muted" title={current.id + tr("（已关闭）", " (closed)")}>{tr("只读历史记录；历史地址已省略查询参数与启动令牌。", "Read-only history. Query parameters and launch tokens are omitted from saved URLs.")}<span className="mono" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>{tr("来源 ", "Source ")}{current.origin}{tr(" · 创建 ", " · Created ")}{clock(current.created_at)}{tr(" · 更新 ", " · Updated ")}{clock(current.updated_at)}
              </span>
            </Notice>
          ) : null}
          <ErrorNote error={more.error} onRetry={loadMore} title={tr("更早的记录没有读到", "Earlier records unavailable")} />
          {canMore ? (
            <Button small variant="quiet" busy={more.busy === 'more'} onClick={loadMore}>{tr("加载更早的记录", "Load earlier records")}</Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
