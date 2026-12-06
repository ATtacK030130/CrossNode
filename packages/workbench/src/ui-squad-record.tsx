import { useState, type ReactNode } from 'react';
import { t as tr, useLocale } from './lib-i18n.ts';
import { href } from './lib-hooks.ts';
import { ago, clock } from './lib-format.ts';
import { responsibilityLabel, runLabel, runTone, type SquadRun } from './lib-squads.ts';
import { memberFieldState } from './lib-squad-field.ts';
import { presenceLabel } from './lib-labels.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import { Pill } from './ui-kit.tsx';
import { DiffStats } from './ui-steps.tsx';
import './styles-squad-record.css';

type Job = {
  id: string;
  member_id: string;
  kind: string;
  title: string;
  status: string;
  created_at: string;
  responsibilities?: Array<{ kind: string; domain: string }>;
};
type Report = {
  id: string;
  member_id: string;
  created_at: string;
  summary: string;
  risks?: string[];
};
type ChangeFile = { path: string; additions: number | null; deletions: number | null };
type Changes = { additions: number | null; deletions: number | null; files: ChangeFile[] } | undefined;

export function SquadRecordHeader({
  run,
  state,
  title,
  updatedAt,
  action,
}: {
  run: SquadRun;
  state: string;
  title: string;
  updatedAt: string;
  action: ReactNode;
}) {
  useLocale();
  return <header className="sr-record-head">
    <a className="sr-record-back" href={href({ project: run.project_id, view: 'squads', item: run.squad_id })}>
      <Icon name="back" size={14} />{run.squad_snapshot.name}
    </a>
    <div className="sr-record-title">
      <h1 title={title}>{title}</h1>
      {action}
    </div>
    <div className="sr-record-meta">
      <Pill tone={runTone(state)}>{run.binding_state === 'pending' ? tr('待启动', 'Waiting to start') : runLabel(state)}</Pill>
      <span>{clock(run.created_at)} {tr('开始', 'started')}</span>
      <span>{tr('更新于', 'Updated')} {ago(updatedAt)}</span>
      <span>{run.members.length} {tr('位成员', 'members')}</span>
    </div>
  </header>;
}

export function SquadRecordOverview({
  run,
  bound,
  jobs,
  reports,
  roster,
  supervisorId,
  nameFor,
  changes,
  onMember,
  onTab,
}: {
  run: SquadRun;
  bound: boolean;
  jobs: Job[];
  reports: Report[];
  roster: Array<{ member_id: string; presence?: { state: string } }>;
  supervisorId: string;
  nameFor: (id: string) => string;
  changes: Changes;
  onMember: (id: string) => void;
  onTab: (tab: string) => void;
}) {
  useLocale();
  const [goalOpen, setGoalOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const goalClamp = run.goal.length > 240 || run.goal.split('\n').length > 5;
  const completed = jobs.filter((job) => ['succeeded', 'failed', 'cancelled'].includes(job.status)).length;
  const running = jobs.filter((job) => ['starting', 'running'].includes(job.status)).length;
  const unknown = jobs.filter((job) => job.status === 'unknown').length;
  const members = [...run.members].sort((a, b) =>
    a.member_id === supervisorId ? -1 : b.member_id === supervisorId ? 1 : 0);
  const updates = [...reports].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 3);
  const files = changes?.files ?? [];
  const shownFiles = filesOpen ? files : files.slice(0, 8);

  return <div className="sr-overview">
    <section className="sr-overview-section">
      <h2>{tr('任务目标', 'Goal')}</h2>
      <p className="sr-goal-text" data-clamped={goalClamp && !goalOpen ? '1' : undefined}>{run.goal}</p>
      {goalClamp ? <button type="button" className="sr-text-action" onClick={() => setGoalOpen((value) => !value)}>
        {goalOpen ? tr('收起', 'Collapse') : tr('展开全部', 'Show all')}
      </button> : null}
    </section>

    {bound ? <section className="sr-metrics" aria-label={tr('执行概览', 'Execution overview')}>
      <div className="sr-metric"><b>{completed} / {jobs.length}</b><span>{tr('回合已结束', 'Turns ended')}</span></div>
      <div className="sr-metric"><b>{running}</b><span>{tr('正在执行', 'Running')}</span></div>
      <div className="sr-metric" data-warn={unknown > 0 ? '1' : undefined}><b>{unknown}</b><span>{tr('待核对', 'To reconcile')}</span></div>
      {changes && (changes.additions || changes.deletions || changes.files.length)
        ? <div className="sr-metric"><b><DiffStats additions={changes.additions} deletions={changes.deletions} /></b><span>{tr('改动行数', 'Lines changed')}</span></div>
        : null}
    </section> : null}

    <section className="sr-overview-section">
      <h2>{tr('参与成员', 'Members')}</h2>
      <div className="sr-record-card">
        {members.map((member) => {
          const memberJobs = jobs.filter((job) => job.member_id === member.member_id);
          const field = memberFieldState(bound, roster.find((item) => item.member_id === member.member_id) as never,
            memberJobs as never);
          const duties = memberJobs[0]?.responsibilities?.map((item) => responsibilityLabel(item.kind, item.domain)).join('、');
          const role = memberJobs[0]?.kind === 'supervisor' ? tr('协作统筹', 'Coordination') : duties ?? '';
          const model = (member.runtime_options as { model?: string } | undefined)?.model;
          return <button type="button" className="sr-member-row" key={member.member_id} onClick={() => onMember(member.member_id)}>
            <Avatar seedId={member.agent_profile_id} state="standby" size={32} label={nameFor(member.member_id)} />
            <span className="sr-member-copy">
              <b>{nameFor(member.member_id)}</b>
              {member.member_id === supervisorId ? <small>{tr('主管', 'Lead')}</small> : null}
              <span>{role ? role + ' · ' : ''}{model ?? tr('跟随 Agent', 'Follows Agent')}</span>
            </span>
            <span className="sr-member-count">{!bound ? tr('待开始', 'Not started') : (presenceLabel[field.state as keyof typeof presenceLabel]?.[0] ?? field.state)}</span>
            <span className="sr-member-count">{memberJobs.length} {tr('回合', 'turns')}</span>
            <Icon name="chev" size={16} />
          </button>;
        })}
      </div>
    </section>

    {updates.length ? <section className="sr-overview-section">
      <h2>{tr('最近进展', 'Recent progress')}<small>{tr('模型自述，验证结果请查看执行记录', 'Agent self-report. See execution records for verification.')}</small></h2>
      {updates.map((report) => <div className="sr-update" key={report.id}>
        <div className="sr-update-head"><Avatar seedId={run.members.find((member) => member.member_id === report.member_id)?.agent_profile_id ?? report.member_id} state="standby" size={20} label={nameFor(report.member_id)} />{nameFor(report.member_id)}<time>{clock(report.created_at)}</time></div>
        <p>{report.summary}</p>
        {report.risks?.map((risk) => <div className="sr-update-risk" key={risk}>{risk}</div>)}
      </div>)}
      {reports.length > 3 ? <button type="button" className="sr-text-action" onClick={() => onTab('work')}>{tr('查看全部工作记录', 'View all work records')}</button> : null}
    </section> : null}

    {files.length ? <section className="sr-overview-section">
      <h2>{tr('改动文件', 'Changed files')}</h2>
      <div className="sr-record-card">
        {shownFiles.map((file) => <div className="sr-file-row" key={file.path}>
          <span className="mono" title={file.path}>{file.path}</span>
          <DiffStats additions={file.additions} deletions={file.deletions} />
        </div>)}
      </div>
      {files.length > 8 ? <button type="button" className="sr-text-action" onClick={() => setFilesOpen((value) => !value)}>
        {filesOpen ? tr('收起', 'Collapse') : tr(`显示全部 ${files.length} 个文件`, `Show all ${files.length} files`)}
      </button> : null}
    </section> : null}
  </div>;
}
