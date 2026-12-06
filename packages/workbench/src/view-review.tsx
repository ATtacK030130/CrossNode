import { t as tr, useLocale } from './lib-i18n.ts';
import { useCallback, useEffect, useState } from 'react';
import { ownerTool } from './lib-api.ts';
import { href, useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { ago, field } from './lib-format.ts';
import { opStatus } from './lib-labels.ts';
import type { Project } from './lib-types.ts';
import { Button, ErrorNote, Pill, useAction } from './ui-kit.tsx';

const RUNNING_OP = new Set(['accepted', 'running']);

interface OwnerCheck {
  operation_id: string;
  profile_id: string;
  at: string;
}
interface CheckResult {
  status: string;
  exit: number | null;
}

function CheckRow({
  project,
  check,
  onResult,
}: {
  project: Project;
  check: OwnerCheck;
  onResult: (id: string, result: CheckResult) => void;
}) {
  useLocale();
  const status = useResource('check:' + check.operation_id, (signal) =>
    ownerTool(project.id, 'commands_status', { operation_id: check.operation_id }, signal),
  );
  const st = field<string>(status.data?.data, 'status');
  const exitRaw = field<unknown>(status.data?.data, 'result', 'exit_code');
  const exit = typeof exitRaw === 'number' ? exitRaw : null;
  useVisiblePoll(() => {
    if (!st || RUNNING_OP.has(st)) status.reload();
  }, 1500);
  useEffect(() => {
    if (st) onResult(check.operation_id, { status: st, exit });
  }, [st, exit, check.operation_id, onResult]);
  const [open, setOpen] = useState(false);
  const tone = !st || RUNNING_OP.has(st) ? 'active' : exit === 0 ? 'ended' : exit === null ? 'unknown' : 'bad';
  return (
    <div className="msg">
      <div className="row wrap-row">
        <Pill tone={tone}>
          {!st ? tr("读取中", "Loading") : RUNNING_OP.has(st) ? (opStatus[st]?.[0] ?? st) : exit === null ? (opStatus[st]?.[0] ?? st) : tr("退出 ", "Exit ") + exit}
        </Pill>
        <span className="mono grow">{check.profile_id}</span>
        <span className="muted" style={{ fontSize: 12 }}>
          {ago(check.at)}
        </span>
        <Button small variant="quiet" onClick={() => setOpen(!open)}>
          {open ? tr("收起输出", "Hide output") : tr("查看输出", "View output")}
        </Button>
      </div>
      {st && !RUNNING_OP.has(st) && exit === null ? (
        <a className="btn sm" style={{ width: 'max-content' }} href={href({ project: project.id, view: 'records', item: check.operation_id })}>{tr("查看操作记录", "View operation record")}</a>
      ) : null}
      <ErrorNote error={status.error} />
      {open ? <CommandOutput project={project} operationId={check.operation_id} live={!st || RUNNING_OP.has(st)} /> : null}
    </div>
  );
}
void CheckRow;

/** Paged stdout/stderr via commands_output; offsets are UTF-16 code units as documented. */
export function CommandOutput({
  project,
  operationId,
  live,
}: {
  project: Project;
  operationId: string;
  live: boolean;
}) {
  useLocale();
  const [stdout, setStdout] = useState('');
  const [stderr, setStderr] = useState('');
  const [offsets, setOffsets] = useState({ out: 0, err: 0 });
  const [more, setMore] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const action = useAction();
  const load = useCallback(
    (from: { out: number; err: number }) =>
      void action.run('out', async () => {
        const envelope = await ownerTool(project.id, 'commands_output', {
          operation_id: operationId,
          stdout_offset: from.out,
          stderr_offset: from.err,
          limit: 16384,
        });
        const data = envelope.data;
        const out = field<string>(data, 'stdout') ?? '';
        const err = field<string>(data, 'stderr') ?? '';
        setStdout((prev) => (from.out === 0 ? out : prev + out));
        setStderr((prev) => (from.err === 0 ? err : prev + err));
        const next = {
          out: field<number>(data, 'next_stdout_offset') ?? from.out + out.length,
          err: field<number>(data, 'next_stderr_offset') ?? from.err + err.length,
        };
        setOffsets(next);
        setMore(out.length > 0 || err.length > 0);
        setTruncated(field<boolean>(data, 'truncated') === true);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project.id, operationId],
  );
  useEffect(() => {
    load({ out: 0, err: 0 });
  }, [load]);
  useVisiblePoll(() => {
    if (live) load(offsets);
  }, 2500);
  return (
    <div className="stack tight">
      <ErrorNote error={action.error} />
      <span className="muted" style={{ fontSize: 12 }}>stdout</span>
      <pre className="pre">{stdout || tr("（空）", "(empty)")}</pre>
      {stderr ? (
        <>
          <span className="muted" style={{ fontSize: 12 }}>stderr</span>
          <pre className="pre">{stderr}</pre>
        </>
      ) : null}
      <div className="row">
        {truncated ? <span className="muted grow" style={{ fontSize: 12 }}>{tr("后端已截断输出", "Output truncated by backend")}</span> : <span className="grow" />}
        {more ? (
          <Button small busy={action.busy === 'out'} onClick={() => load(offsets)}>{tr("继续读取", "Load more")}</Button>
        ) : null}
      </div>
    </div>
  );
}
