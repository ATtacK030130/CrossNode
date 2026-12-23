import { t as tr, useLocale as useChatLocale } from '../lib-i18n.ts';
import { liveLabels } from '../lib-chat-i18n.ts';
import { ModelOptions } from '../ui-model-options.tsx';
import { useState } from 'react';
import { mutate, newId, read, type Data, type Params } from '../lib-api.ts';
import { href, useResource } from '../lib-hooks.ts';
import { clock, field, shortHash } from '../lib-format.ts';
import { opStatus, providerLabel, roleLabel, toolLabel } from '../lib-labels.ts';
import { toast } from '../lib-store.ts';
import type { Profile, Project, Session } from '../lib-types.ts';
import { Avatar } from '../ui-avatar.tsx';
import { ChipSet, Segmented, Steps, lines } from '../ui-forms.tsx';
import { Button, Dialog, ErrorNote, Field, Loading, Notice, useAction } from '../ui-kit.tsx';
import { useAgentProfiles } from '../lib-catalog-resources.ts';
import { Select } from '../ui-select.tsx';
import { MODE_TEXT, type Mode } from './session-helpers.tsx';

export function LinkTaskDialog({
  project,
  session,
  onClose,
  onDone,
}: {
  project: Project;
  session: Session;
  onClose: () => void;
  onDone: () => void;
}) {
  useChatLocale();
  const tasks = useResource('tasks:' + project.id, (signal) =>
    read('tasks.list', { project_id: project.id }, signal),
  );
  const open = (tasks.data ?? []).filter((t) => t.status !== 'accepted');
  const [taskId, setTaskId] = useState('');
  const [role, setRole] = useState<'builder' | 'reviewer' | 'tester'>('builder');
  const action = useAction();
  const chosen = taskId || open[0]?.id || '';
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr('关联到任务', 'Link to task')}
      description={tr(
        '关联后任务进入进行中；只有关联过的会话才能为任务提交交接。',
        'Linking starts the task. Only linked sessions can submit a handoff.',
      )}
      onSubmit={() =>
        chosen &&
        void action
          .run(
            'link',
            () =>
              mutate(
                'tasks.link_session',
                { task_id: chosen, session_id: session.id, role },
                tr('关联会话到任务', 'Link session to task'),
                { project_id: project.id },
              ),
            tr('已关联', 'Linked'),
          )
          .then((r) => r && onDone())
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={!chosen} busy={action.busy === 'link'}>
            {tr('关联', 'Link')}
          </Button>
        </>
      }
    >
      <ErrorNote error={action.error ?? tasks.error} />
      {tasks.data && !open.length ? (
        <Notice tone="wait">
          {tr(
            '没有未验收的任务。先在「任务」里新建一个。',
            'No unaccepted tasks. Create one in Tasks first.',
          )}
        </Notice>
      ) : null}
      <Field label={tr('任务', 'Task')}>
        <Select className="select" value={chosen} onChange={(e) => setTaskId(e.target.value)}>
          {open.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </Select>
      </Field>
      <div className="field">
        <span>{tr('角色', 'Role')}</span>
        <Segmented
          label={tr('角色', 'Role')}
          value={role}
          onChange={setRole}
          options={[
            ['builder', roleLabel.builder],
            ['reviewer', roleLabel.reviewer],
            ['tester', roleLabel.tester],
          ]}
        />
      </div>
    </Dialog>
  );
}


export function HandoffDialog({
  project,
  session,
  tasks,
  operations,
  onClose,
  onDone,
}: {
  project: Project;
  session: Session;
  tasks: Data<'tasks.list'>;
  operations: Array<{ id: string; status: string; tool: string }>;
  onClose: () => void;
  onDone: () => void;
}) {
  useChatLocale();
  // One dialog = one handoff intent; the ID survives retries inside this dialog.
  const [handoffId] = useState(() => newId('handoff'));
  const [taskId, setTaskId] = useState(tasks[0]?.id ?? '');
  const [summary, setSummary] = useState('');
  const [risks, setRisks] = useState('');
  const [picked, setPicked] = useState<string[]>(operations.map((op) => op.id).slice(0, 100));
  const action = useAction();
  const riskList = lines(risks);
  const problems = [
    !taskId && tr('选择任务', 'Select a task'),
    !summary.trim() && tr('填写交接摘要', 'Enter a handoff summary'),
    summary.length > 10000 && tr('摘要最多 10000 字', 'Summary cannot exceed 10,000 characters'),
    riskList.length > 50 && tr('风险最多 50 条', 'Up to 50 risks'),
    riskList.some((r) => r.length > 1000) &&
      tr('每条风险最多 1000 字', 'Each risk can contain up to 1,000 characters'),
  ].filter(Boolean) as string[];
  return (
    <Dialog
      open
      wide
      layout="fixed"
      height="md"
      onClose={onClose}
      title={tr('提交交接', 'Submit handoff')}
      description={tr(
        '交接把这个会话的结果与操作证据提交给父任务，任务进入「等待你验收」。它不是验收本身。',
        'A handoff submits results and evidence to the parent task for your review. It does not accept the task.',
      )}
      onSubmit={() =>
        !problems.length &&
        void action
          .run(
            'handoff',
            () =>
              mutate(
                'tasks.handoff',
                {
                  project_id: project.id,
                  id: handoffId,
                  task_id: taskId,
                  source_session_id: session.id,
                  summary: summary.trim(),
                  operation_ids: picked,
                  risks: riskList,
                },
                tr('提交交接 ', 'Submit handoff ') + handoffId,
                { project_id: project.id },
              ),
            tr('交接已提交，等待你验收', 'Handoff submitted for your acceptance'),
          )
          .then((r) => r && onDone())
      }
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12.5 }}>
            {problems[0] ??
              tr('编号 ', 'ID ') +
                handoffId +
                tr('；重试会沿用同一编号。', '; retries use the same ID.')}
          </span>
          <Button variant="quiet" onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={problems.length > 0}
            busy={action.busy === 'handoff'}
          >
            {tr('提交交接', 'Submit handoff')}
          </Button>
        </>
      }
    >
      <ErrorNote error={action.error} />
      <Field label={tr('父任务', 'Parent task')}>
        <Select className="select" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label={tr('摘要', 'Summary')}
        hint={tr(
          '写清做了什么、怎么验证的、还剩什么',
          'Describe changes, verification, and remaining work',
        )}
      >
        <textarea
          className="textarea"
          value={summary}
          maxLength={10000}
          onChange={(e) => setSummary(e.target.value)}
          style={{ minHeight: 120 }}
        />
      </Field>
      <div className="field">
        <span>
          {tr('附带的操作证据（', 'Attached operation evidence (')}
          {picked.length}/{operations.length}）
        </span>
        {operations.length ? (
          <ChipSet
            label={tr('操作', 'Operations')}
            value={picked}
            onChange={(next) => setPicked(next.slice(0, 100))}
            options={operations.map((op) => ({
              id: op.id,
              label:
                (toolLabel[op.tool] ?? op.tool) + ' · ' + (opStatus[op.status]?.[0] ?? op.status),
              title: op.id,
            }))}
          />
        ) : (
          <span className="hint">
            {tr('这个会话没有产生项目操作。', 'This session has no project operations.')}
          </span>
        )}
      </div>
      <Field label={tr('风险（每行一条，可留空）', 'Risks (one per line, optional)')}>
        <textarea className="textarea" value={risks} onChange={(e) => setRisks(e.target.value)} />
      </Field>
    </Dialog>
  );
}

/* ---------- new session wizard ---------- */


const TIMEOUTS: Array<[string, string, number | null]> = liveLabels(() => [
  ['10', tr('10 分钟', '10 minutes'), 600000],
  ['30', tr('30 分钟', '30 minutes'), 1800000],
  ['60', tr('1 小时', '1 hour'), 3600000],
  ['240', tr('4 小时', '4 hours'), 14400000],
  ['none', tr('不限', 'Unlimited'), null],
]);

export function NewSessionDialog({
  project,
  resume,
  onClose,
  onCreated,
}: {
  project: Project;
  resume: Session | null;
  onClose: () => void;
  onCreated: (session: Session) => void;
}) {
  useChatLocale();
  const profiles = useAgentProfiles(false);
  const nodes = useResource('nodes', (signal) => read('nodes.list', {}, signal));
  const commands = useResource('commands:' + project.id, (signal) =>
    read('commands.list', { project_id: project.id }, signal),
  );
  const browsers = useResource('browsers:' + project.id, (signal) =>
    read('browsers.list', { project_id: project.id }, signal),
  );
  const artifacts = useResource('artifacts:' + project.id, (signal) =>
    read('artifacts.list', { project_id: project.id }, signal),
  );
  const tasks = useResource('tasks:' + project.id, (signal) =>
    read('tasks.list', { project_id: project.id }, signal),
  );

  // Identity of this intent is fixed for the lifetime of the dialog.
  const [sessionId] = useState(() => newId('session'));
  const [idempotencyKey] = useState(() => newId('start'));
  const [grant, setGrant] = useState<Data<'grants.issue'> | null>(null);

  const [step, setStep] = useState(0);
  const [profileId, setProfileId] = useState(resume?.agent_profile?.profile_id ?? '');
  const [inference, setInference] = useState<{
    model: string;
    effort: string;
    provider?: string;
  } | null>(null);
  const [prompt, setPrompt] = useState('');
  const [modes, setModes] = useState<Mode[]>(['read']);
  const [commandIds, setCommandIds] = useState<string[]>([]);
  const [browserIds, setBrowserIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [timeout, setTimeoutChoice] = useState('30');
  const [idle, setIdle] = useState('15');
  const [extMode, setExtMode] = useState<'default' | 'none'>('default');
  const [taskId, setTaskId] = useState('');
  const [role, setRole] = useState<'builder' | 'reviewer' | 'tester'>('builder');
  const action = useAction();

  const profile = profiles.data?.find((p) => p.id === profileId) ?? null;
  // Saved model choices belong to the profile that made them; another profile starts from its own.
  const previousRun = resume?.agent_profile?.profile_id === profileId ? resume : undefined;
  const node =
    profile && profile.node_id !== 'local'
      ? nodes.data?.find((n) => n.id === profile.node_id)
      : null;
  const nodeReady = !profile || profile.node_id === 'local' || !!node?.connected;
  // Newest first from the backend. Session images are capped at 1 MiB; older ones stay in 「环境 → 制品」.
  const images = (artifacts.data ?? [])
    .filter(
      (a) => a.bytes <= 1024 * 1024 && (/\.png$/i.test(a.path) || a.path.startsWith('attachment/')),
    )
    .slice(0, 8);
  const imageLabel = (path: string) =>
    path.startsWith('attachment/')
      ? path.slice('attachment/'.length)
      : path.startsWith('browser/')
        ? tr('浏览器截图', 'Browser screenshot')
        : (path.split('/').pop() ?? path);

  // Kept alive on the confirm step too: its effective hash pins what the session will freeze.
  const preview = useResource(
    step >= 2 && profile
      ? ['ext', sessionId, profile.id, profile.revision, extMode].join(':')
      : null,
    (signal) =>
      read(
        'extensions.preview',
        {
          project_id: project.id,
          session_id: sessionId,
          provider: profile!.provider,
          agent_profile_id: profile!.id,
          ...(extMode === 'none' ? { extension_ids: [] } : {}),
        },
        signal,
      ),
  );

  const problems: string[][] = [
    [
      !profile && tr('选择一个 Agent 档案', 'Select an agent profile'),
      !prompt.trim() && tr('填写要它做的事', 'Enter what you want it to do'),
      prompt.length > 100000 && tr('提示最多 100000 字', 'Prompt cannot exceed 100,000 characters'),
      profile &&
        !nodeReady &&
        tr(
          '运行节点未连接：先到「节点」连接',
          'Execution node disconnected. Connect it in Nodes first.',
        ),
    ].filter(Boolean) as string[],
    [
      !modes.length && tr('至少保留一种权限', 'Keep at least one permission'),
      modes.includes('execute') &&
        !commandIds.length &&
        tr(
          '勾选了运行命令，请至少选一个已登记命令',
          'Select at least one registered command to allow command execution',
        ),
      attachments.length > 3 && tr('最多 3 张图片', 'Up to 3 images'),
    ].filter(Boolean) as string[],
    [
      preview.loading && tr('正在解析扩展', 'Resolving extensions'),
      preview.data &&
        preview.data.blocking_issues.length > 0 &&
        tr('扩展解析有阻塞问题', 'Extension resolution is blocked'),
      preview.error && tr('扩展预览失败', 'Extension preview failed'),
    ].filter(Boolean) as string[],
    [
      !preview.data && tr('正在确认扩展版本', 'Confirming extension versions'),
      preview.data &&
        preview.data.blocking_issues.length > 0 &&
        tr('扩展解析有阻塞问题', 'Extension resolution is blocked'),
    ].filter(Boolean) as string[],
  ];

  const start = async () => {
    if (!profile) return;
    let current = grant;
    if (!current) {
      current =
        (await action.run('grant', () =>
          mutate(
            'grants.issue',
            {
              project_id: project.id,
              session_id: sessionId,
              modes,
              command_profiles: modes.includes('execute') ? commandIds : [],
              browser_ids: browserIds,
              visual_origins: [],
              artifact_ids: attachments,
              approval_tools: [],
              ttl_seconds: 3600,
            },
            tr('准备会话 ', 'Prepare session ') + sessionId,
            { project_id: project.id },
          ),
        )) ?? null;
      if (!current) return;
      setGrant(current);
    }
    const grantId = current.id;
    const params: Params<'sessions.create'> = {
      id: sessionId,
      project_id: project.id,
      grant_id: grantId,
      agent_profile_id: profile.id,
      expected_profile_revision: profile.revision,
      ...(inference
        ? {
            runtime_options: {
              model: inference.model || null,
              reasoning_effort: inference.effort || null,
              model_provider: inference.provider || null,
            },
          }
        : {}),
      prompt: prompt.trim(),
      idempotency_key: idempotencyKey,
      timeout_ms: TIMEOUTS.find(([k]) => k === timeout)?.[2] ?? 1800000,
      idle_warning_ms: idle === 'off' ? null : Number(idle) * 60000,
      ...(attachments.length
        ? { attachments: attachments.map((artifact_id) => ({ artifact_id })) }
        : {}),
      ...(resume ? { resume_from: resume.id } : {}),
      ...(extMode === 'none' ? { extension_ids: [] } : {}),
      ...(preview.data?.effective_hash
        ? { expected_extensions_hash: preview.data.effective_hash }
        : {}),
    };
    const created = await action.run('start', () =>
      mutate('sessions.create', params, tr('启动会话 ', 'Start session ') + sessionId, {
        project_id: project.id,
      }),
    );
    if (!created) return;
    if (taskId) {
      const linked = await action.run('link', () =>
        mutate(
          'tasks.link_session',
          { task_id: taskId, session_id: created.id, role },
          tr('关联会话到任务', 'Link session to task'),
          { project_id: project.id },
        ),
      );
      if (!linked)
        toast(
          tr(
            '会话已启动，但关联任务失败；可在详情里重新关联',
            'Session started, but task linking failed. Retry in session details.',
          ),
          'bad',
        );
    }
    toast(
      tr(
        '会话已受理；模型输出以事件流为准',
        'Session accepted. Model output will appear in the event stream.',
      ),
      'ok',
    );
    onCreated(created);
  };

  const STEP_NAMES = [
    tr('任务', 'Task'),
    tr('权限', 'Permissions'),
    tr('扩展', 'Extensions'),
    tr('确认', 'Confirm'),
  ];
  const blockers = problems[step];
  const locked = grant !== null;

  return (
    <Dialog
      open
      wide
      layout="fixed"
      height="lg"
      onClose={onClose}
      title={
        resume ? tr('接着会话再发一轮', 'Continue session') : tr('新建会话', 'New conversation')
      }
      description={
        <>
          {tr('会话', 'Conversations')}
          <span className="mono">{sessionId}</span>{' '}
          {tr('· 启动后可在执行记录中查看进度。', '· Track progress in execution records after starting.')}
        </>
      }
      subHeader={<Steps items={STEP_NAMES} current={step} />}
      onSubmit={() => {
        if (blockers.length) return;
        if (step < 3) setStep(step + 1);
        else void start();
      }}
      footer={
        <>
          <span
            className="grow"
            style={{
              fontSize: 12.5,
              color: blockers.length ? 'var(--saffron-ink)' : 'var(--ink-3)',
            }}
          >
            {blockers[0] ??
              (step === 3
                ? tr('启动会真实调用模型。', 'Starting will make a real model call.')
                : '')}
          </span>
          {step > 0 ? (
            <Button variant="quiet" onClick={() => setStep(step - 1)}>
              {tr('上一步', 'Back')}
            </Button>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            icon={step === 3 ? 'play' : undefined}
            disabled={blockers.length > 0}
            busy={action.busy === 'grant' || action.busy === 'start' || action.busy === 'link'}
          >
            {step < 3
              ? tr('下一步', 'Next')
              : grant
                ? tr('继续启动', 'Continue startup')
                : tr('启动会话', 'Start session')}
          </Button>
        </>
      }
    >
      <ErrorNote error={action.error ?? profiles.error} />
      {locked ? (
        <Notice tone="wait" title={tr('当前启动请求已保留', 'Startup request retained')}>
          {tr(
            '重试将沿用当前会话编号和执行设置。',
            'Retries keep the same session ID and execution settings.',
          )}
          {' '}<a href={href({project:project.id,view:'sessions',item:sessionId})}>{tr('核对执行记录', 'Check execution records')}</a>
        </Notice>
      ) : null}

      {step === 0 ? (
        <>
          {resume ? (
            <Notice tone="muted" title={tr('续接自 ', 'Resumed from ') + resume.id}>
              {tr(
                '模型和推理强度可为这一轮重新选择。',
                'You can choose a different model and reasoning effort for this turn.',
              )}
            </Notice>
          ) : null}
          <div className="field">
            <span>{tr('Agent 档案', 'Agent profile')}</span>
            {!profiles.data ? (
              <Loading />
            ) : !profiles.data.length ? (
              <Notice tone="wait">
                {tr(
                  '还没有 Agent 档案。先到「成员档案」登记。',
                  'No agent profiles yet. Register one in Agent profiles first.',
                )}
              </Notice>
            ) : (
              <div
                className="grid-cards"
                style={{
                  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                }}
              >
                {profiles.data.map((p) => {
                  const n =
                    p.node_id === 'local' ? null : nodes.data?.find((x) => x.id === p.node_id);
                  const ok = p.node_id === 'local' || !!n?.connected;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="agent-card"
                      aria-pressed={profileId === p.id}
                      disabled={
                        locked ||
                        (!!resume &&
                          (resume.agent_profile?.provider !== p.provider ||
                            resume.agent_profile?.node_id !== p.node_id))
                      }
                      onClick={() => {
                        setProfileId(p.id);
                        setInference(null);
                      }}
                    >
                      <Avatar
                        seedId={p.id}
                        provider={p.provider}
                        state={ok ? 'standby' : 'disconnected'}
                        size={36}
                        label={p.name}
                      />
                      <span className="stack tight" style={{ gap: 0 }}>
                        <b className="wrap" style={{ paddingRight: 22 }}>
                          {p.name}
                        </b>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {providerLabel[p.provider]} ·{' '}
                          {p.node_id === 'local'
                            ? tr('本机', 'This computer')
                            : (n?.name ?? p.node_id)}
                          {ok ? '' : tr(' · 未连接', ' · Disconnected')}
                        </span>
                      </span>
                      <span className="pick" aria-hidden="true">
                        {profileId === p.id ? '✓' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {profile && (
            <ModelOptions
              profile={profile}
              modelProvider={
                inference
                  ? inference.provider
                  : previousRun?.next_options?.revision
                    ? (previousRun.next_options.options.model_provider ?? undefined)
                    : (previousRun?.agent_profile?.runtime.model_provider ?? profile.model_provider)
              }
              model={
                inference?.model ??
                (previousRun?.next_options?.revision
                  ? (previousRun.next_options.options.model ?? '')
                  : (previousRun?.agent_profile?.model ?? profile.model ?? ''))
              }
              effort={
                inference?.effort ??
                (previousRun?.next_options?.revision
                  ? (previousRun.next_options.options.reasoning_effort ?? '')
                  : (previousRun?.agent_profile?.runtime.reasoning_effort ??
                    profile.reasoning_effort ??
                    ''))
              }
              disabled={locked}
              onChange={(model, effort, provider) => setInference({ model, effort, provider })}
            />
          )}
          <Field label={tr('要它做什么', 'What should it do?')} hint={prompt.length + ' / 100000'}>
            <textarea
              className="textarea"
              value={prompt}
              maxLength={100000}
              onChange={(e) => setPrompt(e.target.value)}
              style={{ minHeight: 140 }}
              placeholder={tr(
                '写清目标、边界和验证方式。',
                'Describe the goal, scope, and verification.',
              )}
            />
          </Field>
          <div className="form-grid">
            <Field label={tr('关联任务（可选）', 'Link task (optional)')}>
              <Select className="select" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                <option value="">{tr('不关联', 'Do not link')}</option>
                {(tasks.data ?? [])
                  .filter((t) => t.status !== 'accepted')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </Select>
            </Field>
            {taskId ? (
              <div className="field">
                <span>{tr('在任务中的角色', 'Role in task')}</span>
                <Segmented
                  label={tr('角色', 'Role')}
                  value={role}
                  onChange={setRole}
                  options={[
                    ['builder', roleLabel.builder],
                    ['reviewer', roleLabel.reviewer],
                    ['tester', roleLabel.tester],
                  ]}
                />
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {step === 1 ? (
        <>
          <div className="field">
            <span>{tr('权限上限', 'Permission scope')}</span>
            <ChipSet
              label={tr('权限', 'Permissions')}
              disabled={locked}
              value={modes}
              onChange={(next) => setModes(next.includes('read') ? next : ['read', ...next])}
              options={(['read', 'edit', 'execute'] as Mode[]).map((m) => ({
                id: m,
                label: MODE_TEXT[m],
                disabled: m === 'read',
              }))}
            />
            <span className="hint">
              {tr(
                '读取始终保留。修改和运行命令按所选访问范围执行。',
                'Read access is always retained. Changes and commands use the selected access scope.',
              )}
            </span>
          </div>
          {modes.includes('execute') ? (
            <div className="field">
              <span>{tr('允许的命令', 'Allowed commands')}</span>
              {(commands.data ?? []).length ? (
                <ChipSet
                  label={tr('命令', 'Commands')}
                  disabled={locked}
                  value={commandIds}
                  onChange={setCommandIds}
                  options={(commands.data ?? []).map((c) => ({
                    id: c.id,
                    label: <span className="mono">{c.id}</span>,
                    title: [c.executable, ...c.args].join(' '),
                  }))}
                />
              ) : (
                <span className="hint">
                  {tr('项目还没有登记命令。', 'No commands registered for this project.')}
                </span>
              )}
            </div>
          ) : null}
          {(browsers.data ?? []).length ? (
            <div className="field">
              <span>{tr('可用的隔离浏览器', 'Available isolated browsers')}</span>
              <ChipSet
                label={tr('浏览器', 'Browsers')}
                disabled={locked}
                value={browserIds}
                onChange={setBrowserIds}
                options={(browsers.data ?? []).map((b) => ({
                  id: b.id,
                  label: <span className="mono">{b.id}</span>,
                  title: b.origin,
                }))}
              />
            </div>
          ) : null}
          {images.length ? (
            <div className="field">
              <span>
                {tr(
                  '附带图片（最多 3 张）',
                  'Attached images (up to 3)',
                )}
              </span>
              <ChipSet
                label={tr('图片', 'Images')}
                disabled={locked}
                value={attachments}
                onChange={(next) => setAttachments(next.slice(0, 3))}
                options={images.map((a) => ({
                  id: a.id,
                  label: imageLabel(a.path) + ' · ' + clock(a.created_at),
                  title: a.path + ' · ' + a.id,
                }))}
              />
              <span className="hint">
                {tr(
                  '只列出最近 8 张。',
                  'Only the latest 8 are shown.',
                )}
              </span>
            </div>
          ) : null}
          <div className="form-grid">
            <Field label={tr('运行时限', 'Execution time limit')}>
              <Select
                className="select"
                value={timeout}
                onChange={(e) => setTimeoutChoice(e.target.value)}
              >
                {TIMEOUTS.map(([k, text]) => (
                  <option key={k} value={k}>
                    {text}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={tr('空闲提醒', 'Inactivity reminder')}>
              <Select className="select" value={idle} onChange={(e) => setIdle(e.target.value)}>
                <option value="5">{tr('5 分钟', '5 minutes')}</option>
                <option value="15">{tr('15 分钟', '15 minutes')}</option>
                <option value="60">{tr('1 小时', '1 hour')}</option>
                <option value="off">{tr('关闭', 'Off')}</option>
              </Select>
            </Field>
          </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <div className="field">
            <span>{tr('扩展', 'Extensions')}</span>
            <Segmented
              label={tr('扩展', 'Extensions')}
              value={extMode}
              onChange={setExtMode}
              options={[
                ['default', tr('按分配规则加载', 'Load using assignment rules')],
                ['none', tr('不加载', 'Do not load')],
              ]}
            />
            <span className="hint">
              {tr(
                '只能在已绑定的范围内选择，不会产生新授权。启动时按下方摘要冻结版本。',
                'Choose only from assigned extensions. No new permissions are granted. Versions are pinned at startup using the digest below.',
              )}
            </span>
          </div>
          <ErrorNote error={preview.error} onRetry={preview.reload} />
          {preview.loading && !preview.data ? (
            <Loading label={tr('解析有效扩展', 'Resolving effective extensions')} />
          ) : null}
          {preview.data ? (
            <div className="stack">
              {preview.data.blocking_issues.map((issue, i) => (
                <Notice
                  key={i}
                  tone="bad"
                  title={issue.code}
                  detail={issue.extension_id ?? issue.binding_id}
                >
                  {issue.message}
                </Notice>
              ))}
              <div className="chips">
                {(preview.data.snapshot?.extensions ?? []).map((record) => (
                  <span key={record.definition.id} className="tag">
                    {record.definition.kind === 'mcp' ? 'MCP' : 'Skill'} ·{' '}
                    <span className="mono">{record.definition.id}</span> r{record.revision}
                  </span>
                ))}
                {preview.data.snapshot && !preview.data.snapshot.extensions.length ? (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {tr('不会加载任何扩展。', 'No extensions will be loaded.')}
                  </span>
                ) : null}
              </div>
              <span className="muted" style={{ fontSize: 12 }}>
                {tr('有效摘要', 'Effective digest')}{' '}
                <span className="mono">{shortHash(preview.data.effective_hash)}</span>
              </span>
            </div>
          ) : null}
        </>
      ) : null}

      {step === 3 && profile ? (
        <dl className="kv">
          <dt>Agent</dt>
          <dd>
            {profile.name} · {providerLabel[profile.provider]} {tr('· 档案 r', '· Profile r')}
            {profile.revision}
          </dd>
          <dt>{tr('运行节点', 'Execution node')}</dt>
          <dd className="mono">{profile.node_id}</dd>
          <dt>{tr('工具执行节点', 'Tool execution node')}</dt>
          <dd className="mono">{project.node_id}</dd>
          <dt>{tr('权限', 'Permissions')}</dt>
          <dd>
            {modes.map((m) => MODE_TEXT[m]).join(' / ')}
            {modes.includes('execute')
              ? tr(' · 命令 ', ' · Commands ') + commandIds.join(', ')
              : ''}
          </dd>
          <dt>{tr('运行时限', 'Execution time limit')}</dt>
          <dd>
            {TIMEOUTS.find(([k]) => k === timeout)?.[1]}
          </dd>
          <dt>{tr('扩展', 'Extensions')}</dt>
          <dd>
            {extMode === 'none'
              ? tr('不加载', 'Do not load')
              : (preview.data?.snapshot?.extensions.length ?? 0) + tr(' 个', ' items')}{' '}
            · <span className="mono">{shortHash(preview.data?.effective_hash)}</span>
          </dd>
          {attachments.length ? (
            <>
              <dt>{tr('图片', 'Images')}</dt>
              <dd>
                {attachments.length} {tr('张', ' images')}
              </dd>
            </>
          ) : null}
          {resume ? (
            <>
              <dt>{tr('续接', 'Resume')}</dt>
              <dd className="mono">{resume.id}</dd>
            </>
          ) : null}
          {taskId ? (
            <>
              <dt>{tr('任务', 'Task')}</dt>
              <dd>
                {tasks.data?.find((t) => t.id === taskId)?.title} · {roleLabel[role]}
              </dd>
            </>
          ) : null}
          <dt>{tr('幂等键', 'Idempotency key')}</dt>
          <dd className="mono">{idempotencyKey}</dd>
        </dl>
      ) : null}
    </Dialog>
  );
}
