import { t as tr, useLocale } from './lib-i18n.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import { read } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { useOnChange } from './lib-hooks2.ts';
import { useProjectTick } from './lib-store.ts';
import { ago, clock, field, pretty, shortHash } from './lib-format.ts';
import { opStatus, toolLabel } from './lib-labels.ts';
import { mediaToolMetadata } from './lib-media-tools.ts';
import type { OperationSummary, Project } from './lib-types.ts';
import { Button, CopyId, Empty, ErrorNote, Loading, Notice, Pill, useAction } from './ui-kit.tsx';
import { CommandOutput } from './view-review.tsx';
import { useApp } from './view-shell.tsx';
import {ExecutionAuthorizationDiagnostic} from './ui-execution-authorization.tsx';

type Filter = 'all' | 'unresolved' | 'commands';
const UNRESOLVED = new Set(['unknown', 'partial']);

export function RecordsView({ project, focus }: { project: Project; focus: string | null }) {
  useLocale();
  return (
    <div className="page records-page master-detail-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">{tr("记录", "Records")}</h1>
          <p className="lede">
            {tr("查看节点 ", "Audit operations executed on node ")}
            <span className="mono">{project.node_id}</span>
            {tr(" 上的操作记录。", ".")}
          </p>
        </div>
      </header>
      <Operations project={project} focus={focus}/>
    </div>
  );
}

function Operations({ project, focus }: { project: Project; focus: string | null }) {
  useLocale();
  const { projectTick: appProjectTick } = useApp();
  const projectTick = useProjectTick(project.id, appProjectTick);
  const [pages, setPages] = useState<OperationSummary[][]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const first = useResource('ops:' + project.id, (signal) =>
    read('operations.page', { project_id: project.id, limit: 50 }, signal),
  );
  useOnChange(() => first.reload(), [projectTick]);
  const more = useAction();
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(focus);
  const listRef = useRef<HTMLDivElement>(null);

  const all = [...(first.data?.operations ?? []), ...pages.flat()];
  const nextCursor = pages.length ? cursor : (first.data?.next_cursor ?? null);
  const shown = all.filter((op) =>
    filter === 'all'
      ? true
      : filter === 'unresolved'
        ? UNRESOLVED.has(op.status)
        : op.tool === 'commands_start' || op.tool === 'commands_exec' || op.tool === 'service_start',
  );
  const current = selected ?? shown[0]?.id ?? null;
  const selectedInList = Boolean(current && shown.some((op) => op.id === current));

  useLayoutEffect(() => {
    if (!selectedInList || !current) return;
    const box = listRef.current;
    if (!box || box.clientHeight <= 0) return;
    const item = box.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!item) return;
    const boxRect = box.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < boxRect.top) {
      box.scrollTop += itemRect.top - boxRect.top;
    } else if (itemRect.bottom > boxRect.bottom) {
      box.scrollTop += itemRect.bottom - boxRect.bottom;
    }
  }, [current, selectedInList]);

  return (
    <div className="stack loose master-detail-body">
      <div className="row wrap-row">
        <div className="seg" role="group" aria-label={tr("筛选", "Filter")}>
          {(
            [
              ['all', tr("全部", "All")],
              ['unresolved', tr("未确定", "Uncertain")],
              ['commands', tr("命令", "Command")],
            ] as const
          ).map(([id, text]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {text}
            </button>
          ))}
        </div>
        <span className="grow" />
        <Button small variant="quiet" icon="refresh" onClick={() => (setPages([]), first.reload())}>{tr("刷新", "Refresh")}</Button>
      </div>
      <ErrorNote error={first.error ?? more.error} onRetry={first.reload} />
      {!first.data && first.loading ? (
        <Loading label={tr("读取操作记录", "Loading operation records")} />
      ) : !all.length ? (
        <div className="panel">
          <Empty title={tr("还没有操作记录", "No operation records yet")} seedId={project.id} />
        </div>
      ) : (
        <div className="split split-locked">
          <div className="records-list-col split-pane split-list stack tight" ref={listRef}>
            <div className="list" role="listbox" aria-label={tr("操作", "Action")}>
              {shown.map((op) => (
                <button
                  key={op.id}
                  type="button"
                  className="li"
                  role="option"
                  aria-selected={current === op.id}
                  onClick={() => setSelected(op.id)}
                >
                  <span className="top">
                    <b className="grow">{toolLabel[op.tool] ?? op.tool}</b>
                    <Pill tone={opStatus[op.status]?.[1] ?? 'unknown'}>{opStatus[op.status]?.[0] ?? op.status}</Pill>
                  </span>
                  <span className="sub">
                    <span className="mono">{op.id.slice(0, 11)}</span> · {ago(op.created_at)}
                    {op.reconciliation ? tr(" · 已核对", " · Reconciled") : ''}
                  </span>
                </button>
              ))}
              {!shown.length ? <div className="li muted">{tr("这个筛选下没有操作。", "No operations match this filter.")}</div> : null}
            </div>
            {nextCursor !== null ? (
              <Button
                small
                busy={more.busy === 'more'}
                onClick={() =>
                  void more.run('more', async () => {
                    const page = await read('operations.page', { project_id: project.id, limit: 50, before: nextCursor });
                    setPages((prev) => [...prev, page.operations]);
                    setCursor(page.next_cursor);
                  })
                }
              >{tr("读取更早的操作", "Load earlier operations")}</Button>
            ) : null}
          </div>
          <div className="split-pane split-detail" key={current ?? 'none'}>
            {current ? <OperationDetail key={current} project={project} operationId={current} /> : null}
          </div>
        </div>
      )}
    </div>
  );
}

function OperationDetail({
  project,
  operationId,
}: {
  project: Project;
  operationId: string;
}) {
  useLocale();
  const op = useResource('op:' + operationId, (signal) =>
    read('operations.get', { project_id: project.id, operation_id: operationId }, signal),
  );
  if (!op.data) return op.error ? <ErrorNote error={op.error} onRetry={op.reload} /> : <Loading label={tr("读取操作", "Loading operation")} />;
  const data = op.data;
  const isCommand = data.tool === 'commands_start' || data.tool === 'commands_exec' || data.tool === 'service_start';
  const exit = field<number>(data.result, 'exit_code');
  const { stdout: _o, stderr: _e, ...resultRest } = (data.result && typeof data.result === 'object' ? data.result : {}) as Record<string, unknown>;
  return (
    <section className="panel" aria-label={tr("操作详情", "Operation details")}>
      <div className="panel-head">
        <h2 className="h2 grow">{toolLabel[data.tool] ?? data.tool}</h2>
        <Pill tone={opStatus[data.status]?.[1] ?? 'unknown'}>{opStatus[data.status]?.[0] ?? data.status}</Pill>
      </div>
      <div className="panel-body stack loose">
        <dl className="kv">
          <dt>{tr("操作", "Action")}</dt>
          <dd>
            <CopyId value={data.id} />
          </dd>
          <dt>{tr("意图键", "Idempotency key")}</dt>
          <dd className="mono">{data.key}</dd>
          <dt>{tr("请求摘要", "Request summary")}</dt>
          <dd className="mono">{shortHash(data.request_hash)}</dd>
          <dt>{tr("创建 / 更新", "Created / Updated")}</dt>
          <dd>
            {clock(data.created_at)} / {clock(data.updated_at)}
          </dd>
          {isCommand ? (
            <>
              <dt>{tr("退出码", "Exit code")}</dt>
              <dd>
                {typeof exit === 'number' ? (
                  <Pill tone={exit === 0 ? 'ended' : 'bad'}>{tr("退出 ", "Exit ") + exit}</Pill>
                ) : (
                  <span className="muted">{data.status === 'running' ? tr("运行中", "Running") : tr("未返回", "—")}</span>
                )}
              </dd>
            </>
          ) : null}
        </dl>
        <ExecutionAuthorizationDiagnostic projectId={project.id} grantId={data.grant_id}/>
        {data.reconciliation ? (
          <Notice tone="muted" title={tr("已核对：", "Reconciled: ") + ago(data.reconciliation.created_at)} detail={tr("原状态 ", "Original status ") + data.reconciliation.previous_status}>
            {data.reconciliation.note}
          </Notice>
        ) : null}
        {isCommand ? (
          <div className="stack tight">
            <span className="h3">{tr("输出", "Output")}</span>
            <CommandOutput project={project} operationId={data.id} live={data.status === 'running'} />
          </div>
        ) : null}
        <details>
          <summary className="h3" style={{ cursor: 'pointer' }}>{tr("结果记录", "Result record")}</summary>
          <pre className="pre" style={{ marginTop: 8 }}>
            {pretty(mediaToolMetadata(data.tool, isCommand ? resultRest : data.result))}
          </pre>
        </details>
      </div>
    </section>
  );
}

