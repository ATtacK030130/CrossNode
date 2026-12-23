import { t as tr, useLocale, getLocale } from './lib-i18n.ts';
import { useEffect, useState } from 'react';
import { ID_PATTERN, mutate, newId, read, toApiError, type Data } from './lib-api.ts';
import { useLocal, useResource } from './lib-hooks.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { ago, bytes, clock, pretty, shortHash } from './lib-format.ts';
import { opStatus } from './lib-labels.ts';
import { toast, useProjectTick } from './lib-store.ts';
import type { Project } from './lib-types.ts';
import { FileDrop, Segmented, fileBase64, isAbsolutePath } from './ui-forms.tsx';
import { Button, CopyId, Dialog, Empty, ErrorNote, Field, Loading, Notice, Pill, Tabs, useAction } from './ui-kit.tsx';
import { CommandOutput } from './view-review.tsx';
import { useApp } from './view-shell.tsx';
import { BROWSER_STATUS, BrowserHistory } from './view-lab-browsers.tsx';
import { Select } from './ui-select.tsx';
import { WorktreeDialog } from './sessions/WorktreeDialog.tsx';

type LabTab = 'services' | 'browsers' | 'workspaces' | 'artifacts';

/** Project-scoped sandboxes the Agent can be granted: dev services, isolated browsers, worktrees, artifacts. */
export function LabView({ project }: { project: Project }) {
  useLocale();
  const [tab, setTab] = useLocal<LabTab>('crossnode.lab.tab', 'services');
  return (
    <div className="page lab-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">{tr("环境", "Environment")}</h1>
          <p className="lede">
            {tr("管理节点 ", "Manage resources on node ")}
            <span className="mono">{project.node_id}</span>
            {tr(" 上的开发服务、隔离浏览器、Git 工作区与制品快照。", ": development services, isolated browsers, Git worktrees, and artifact snapshots.")}
          </p>
        </div>
      </header>
      <div className="lab-tabs">
        <Tabs
          label={tr("环境分类", "Environment sections")}
          value={tab}
          onChange={(id) => setTab(id as LabTab)}
          items={[
            { id: 'services', label: tr("开发服务", "Development services") },
            { id: 'browsers', label: tr("隔离浏览器", "Isolated browsers") },
            { id: 'workspaces', label: tr("工作区", "Workspaces") },
            { id: 'artifacts', label: tr("制品", "Artifacts") },
          ]}
        />
      </div>
      {tab === 'services' ? (
        <Services project={project} />
      ) : tab === 'browsers' ? (
        <Browsers project={project} />
      ) : tab === 'workspaces' ? (
        <Workspaces project={project} />
      ) : (
        <Artifacts project={project} />
      )}
    </div>
  );
}

/* ---------- services ---------- */

type Service = Data<'services.list'>[number];

function Services({ project }: { project: Project }) {
  useLocale();
  const { projectTick: appProjectTick } = useApp();
  const projectTick = useProjectTick(project.id, appProjectTick);
  const list = useResource('services:' + project.id, (signal) => read('services.list', { project_id: project.id }, signal));
  const commands = useResource('commands:' + project.id, (signal) => read('commands.list', { project_id: project.id }, signal));
  useOnChange(() => list.reload(), [projectTick]);
  const [registering, setRegistering] = useState(false);
  return (
    <div className="stack">
      <div className="row wrap-row">
        <span className="muted grow" style={{ fontSize: 12.5 }}>{tr("开发服务是绑定到已登记命令的本机 127.0.0.1 端口。隔离浏览器只能访问登记过的服务同源地址。", "Development services bind registered commands to local 127.0.0.1 ports. Isolated browsers only access registered same-origin services.")}</span>
        <Button variant="primary" icon="plus" onClick={() => setRegistering(true)}>{tr("登记服务", "Register service")}</Button>
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.data && list.loading ? (
        <Loading label={tr("读取服务", "Loading services")} />
      ) : !list.data?.length ? (
        <div className="panel">
          <Empty title={tr("还没有开发服务", "No development services yet")} seedId={project.id}>{tr("先在项目里登记一个启动命令（例如 npm run dev），再把它登记为服务。", "Register a start command (e.g. npm run dev) in the project, then bind it to a service.")}</Empty>
        </div>
      ) : (
        <div className="stack">
          {list.data.map((service) => (
            <ServiceCard key={service.id} project={project} service={service} onChanged={list.reload} />
          ))}
        </div>
      )}
      {registering ? (
        <RegisterServiceDialog
          project={project}
          commands={commands.data ?? []}
          onClose={() => setRegistering(false)}
          onDone={() => {
            setRegistering(false);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function ServiceCard({ project, service, onChanged }: { project: Project; service: Service; onChanged: () => void }) {
  useLocale();
  const action = useAction();
  const [health, setHealth] = useState<{ at: string; data: Data<'services.health'> } | null>(null);
  const op = service.operation;
  const running = op?.status === 'running';
  useVisiblePoll(() => running && onChanged(), 8000);
  return (
    <article className="panel">
      <div className="panel-head">
        <div className="lab-card-title grow">
          <b className="mono">{service.id}</b>
          <span className="muted mono">{service.url}</span>
        </div>
        {op ? <Pill tone={opStatus[op.status]?.[1] ?? 'unknown'}>{opStatus[op.status]?.[0] ?? op.status}</Pill> : <Pill tone="muted">{tr("未启动", "Not started")}</Pill>}
      </div>
      <div className="panel-body stack">
        <dl className="kv lab-kv">
          <dt>{tr("启动命令", "Start command")}</dt>
          <dd className="mono">{service.profile_id}</dd>
          <dt>{tr("最长运行", "Maximum runtime")}</dt>
          <dd>{Math.round(service.max_duration_ms / 60000)}{tr(" 分钟", " min")}</dd>
          {op ? (
            <>
              <dt>{tr("最近运行", "Latest run")}</dt>
              <dd>
                <span className="mono">{op.id}</span> · {ago(op.updated_at)}
              </dd>
            </>
          ) : null}
        </dl>
        <div className="row wrap-row">
          {running ? (
            <Button
              variant="danger"
              icon="stop"
              busy={action.busy === 'stop'}
              onClick={() =>
                void action
                  .run('stop', () => mutate('services.stop', { project_id: project.id, service_id: service.id }, tr("停止服务 ", "Stop service ") + service.id, { project_id: project.id }), tr("已请求停止", "Stop requested"))
                  .then(onChanged)
              }
            >{tr("停止", "Stop")}</Button>
          ) : (
            <Button
              variant="primary"
              icon="play"
              busy={action.busy === 'start'}
              onClick={() =>
                void action
                  .run('start', async () => {
                    const result = await mutate(
                      'services.start',
                      { project_id: project.id, service_id: service.id, idempotency_key: newId('svc') },
                      tr("启动服务 ", "Start service ") + service.id,
                      { project_id: project.id },
                    );
                    if (result.status === 'failed') toast(tr("服务未启动：", "Service did not start: ") + String((result.result as { error?: { message?: string } } | null)?.error?.message ?? tr("见操作记录", "See operation record")), 'bad');
                    return result;
                  })
                  .then(onChanged)
              }
            >{tr("启动", "Start")}</Button>
          )}
          <Button
            icon="shield"
            busy={action.busy === 'health'}
            onClick={() =>
              void action.run('health', async () => {
                const data = await read('services.health', { project_id: project.id, service_id: service.id });
                setHealth({ at: new Date().toISOString(), data });
              })
            }
          >{tr("健康检查", "Health check")}</Button>
          {health ? (
            <span className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <Pill tone={health.data.reachable ? ('healthy' in health.data && health.data.healthy ? 'ended' : 'wait') : 'bad'}>
                {health.data.reachable ? 'HTTP ' + health.data.status : tr("不可达", "Unreachable")}
              </Pill>
              <span className="muted">
                {'reason' in health.data && health.data.reason ? health.data.reason + ' · ' : ''}
                {ago(health.at)}
              </span>
            </span>
          ) : null}
        </div>
        <ErrorNote error={action.error} />
        {op ? (
          <details open={running}>
            <summary className="h3" style={{ cursor: 'pointer' }}>{tr("服务输出", "Service output")}</summary>
            <div style={{ marginTop: 8 }}>
              <CommandOutput project={project} operationId={op.id} live={running} />
            </div>
          </details>
        ) : null}
      </div>
    </article>
  );
}

function RegisterServiceDialog({
  project,
  commands,
  onClose,
  onDone,
}: {
  project: Project;
  commands: Data<'commands.list'>;
  onClose: () => void;
  onDone: () => void;
}) {
  useLocale();
  const [id, setId] = useState(() => newId('svc').slice(0, 24));
  const [profileId, setProfileId] = useState(commands[0]?.id ?? '');
  const [port, setPort] = useState('5173');
  const [path, setPath] = useState('/');
  const [minutes, setMinutes] = useState(60);
  const action = useAction();
  const url = 'http://127.0.0.1:' + port + (path.startsWith('/') ? path : '/' + path);
  const problems = [
    !ID_PATTERN.test(id) && tr("服务 ID 只能包含字母、数字、_ 和 -", "Service IDs may contain letters, digits, _ and - only"),
    !profileId && tr("选择启动命令", "Select a start command"),
    !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535 ? tr("端口 1–65535", "Port must be 1–65535") : false,
    /[#?]/.test(path) && tr("路径里不要带 # 或查询", "Path cannot contain # or a query"),
  ].filter(Boolean) as string[];
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("登记开发服务", "Register development service")}
      description={tr("只接受本机 127.0.0.1 的 HTTP 地址；服务进程由已登记命令启动，超时后自动结束。", "Only local 127.0.0.1 HTTP addresses are accepted. The registered command starts the service; it stops after the timeout.")}
      onSubmit={() =>
        !problems.length &&
        void action
          .run(
            'register',
            () =>
              mutate(
                'services.register',
                { project_id: project.id, id, profile_id: profileId, url, max_duration_ms: minutes * 60000 },
                tr("登记服务 ", "Register service ") + id,
                { project_id: project.id },
              ),
            tr("服务已登记", "Service registered"),
          )
          .then((r) => r && onDone())
      }
      footer={
        <>
          <span className="grow" style={{ fontSize: 12.5, color: 'var(--saffron-ink)' }}>
            {problems[0]}
          </span>
          <Button variant="quiet" onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={problems.length > 0} busy={action.busy === 'register'}>{tr("登记", "Register")}</Button>
        </>
      }
    >
      <ErrorNote error={action.error} />
      {!commands.length ? <Notice tone="wait">{tr("项目还没有登记命令，无法绑定服务。", "This project has no registered commands to bind.")}</Notice> : null}
      <div className="form-grid">
        <Field label={tr("服务 ID", "Service ID")} hint={tr("登记后不可复用", "Cannot be reused after registration")}>
          <input className="input mono" value={id} maxLength={100} onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label={tr("启动命令", "Start command")}>
          <Select className="select" value={profileId} onChange={(e) => setProfileId(e.target.value)}>
            {commands.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr("端口", "Port")}>
          <input className="input mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.trim())} />
        </Field>
        <Field label={tr("健康检查路径", "Health check path")}>
          <input className="input mono" value={path} onChange={(e) => setPath(e.target.value.trim())} />
        </Field>
        <Field label={tr("最长运行（分钟）", "Maximum runtime (minutes)")} hint="1–1440">
          <input
            className="input"
            type="number"
            min={1}
            max={1440}
            value={minutes}
            onChange={(e) => setMinutes(Math.min(1440, Math.max(1, Math.round(Number(e.target.value) || 1))))}
          />
        </Field>
      </div>
      <span className="muted mono" style={{ fontSize: 12 }}>
        {url}
      </span>
    </Dialog>
  );
}

/* ---------- isolated browsers ---------- */

type BrowserRow = Data<'browsers.list'>[number];

function Browsers({ project }: { project: Project }) {
  useLocale();
  const list = useResource('browsers:' + project.id, (signal) => read('browsers.list', { project_id: project.id }, signal));
  const services = useResource('services:' + project.id, (signal) => read('services.list', { project_id: project.id }, signal));
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // Default list mode returns active instances only; restart leftovers never show as running.
  const rows = (list.data ?? []).filter((b) => b.active !== false);
  const current = rows.find((b) => b.id === selected) ?? rows[0] ?? null;
  return (
    <div className="stack">
      <div className="row wrap-row">
        <span className="muted grow" style={{ fontSize: 12.5 }}>{tr("无头、独立配置文件，只允许访问所绑定服务的同源地址；弹窗、下载和 service worker 一律拦截。最多同时 3 个。", "Headless, isolated profiles with same-origin access only. Popups, downloads, and service workers are blocked. Up to 3 at once.")}</span>
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{tr("打开浏览器", "Open browser")}</Button>
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.data && list.loading ? (
        <Loading label={tr("读取浏览器", "Loading browsers")} />
      ) : !rows.length ? (
        <div className="panel">
          <Empty title={tr("没有运行中的隔离浏览器", "No running isolated browsers")} seedId={project.id}>{tr("浏览器在后端重启后会关闭，其 ID 不可复用。先启动一个开发服务，再打开浏览器；已关闭的记录可在下方历史里查看。", "Browsers close on backend restart and their IDs cannot be reused. Start a development service first. Closed instances remain in history below.")}</Empty>
        </div>
      ) : (
        <div className="split">
          <div className="list" role="listbox" aria-label={tr("浏览器", "Browser")}>
            {rows.map((b) => {
              const [text, tone] = BROWSER_STATUS[b.status] ?? [tr("运行中", "Running"), 'active'];
              return (
                <button key={b.id} type="button" className="li" role="option" aria-selected={current?.id === b.id} onClick={() => setSelected(b.id)}>
                  <span className="top">
                    <b className="mono grow ellipsis">{b.id}</b>
                    <Pill tone={tone}>{text}</Pill>
                  </span>
                  <span className="sub mono">{b.url}</span>
                </button>
              );
            })}
          </div>
          {current ? <BrowserPanel key={current.id} project={project} browser={current} onClosed={() => (setSelected(null), list.reload())} /> : null}
        </div>
      )}
      <BrowserHistory project={project} />
      {creating ? (
        <CreateBrowserDialog
          project={project}
          services={services.data ?? []}
          onClose={() => setCreating(false)}
          onDone={(id) => {
            setCreating(false);
            setSelected(id);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function BrowserPanel({ project, browser, onClosed }: { project: Project; browser: BrowserRow; onClosed: () => void }) {
  useLocale();
  const snapshot = useResource('bsnap:' + browser.id, (signal) =>
    read('browsers.snapshot', { project_id: project.id, browser_id: browser.id }, signal),
  );
  const [shot, setShot] = useState<{ url: string; at: string; artifact: string } | null>(null);
  const [events, setEvents] = useState<Data<'browsers.events'> | null>(null);
  const [url, setUrl] = useState('');
  const [verb, setVerb] = useState<'click' | 'fill' | 'select' | 'press'>('click');
  const [selector, setSelector] = useState('');
  const [value, setValue] = useState('');
  const action = useAction();
  useEffect(() => () => {
    if (shot) URL.revokeObjectURL(shot.url);
  }, [shot]);

  const capture = () =>
    void action.run('shot', async () => {
      const meta = await read('browsers.screenshot', { project_id: project.id, browser_id: browser.id });
      const blob = await readArtifactBlob(project.id, meta.id, 'image/png');
      setShot({ url: URL.createObjectURL(blob), at: meta.created_at, artifact: meta.id });
    });

  return (
    <section className="panel" aria-label={browser.id}>
      <div className="panel-head">
        <span className="grow stack tight" style={{ gap: 0 }}>
          <b className="mono">{browser.id}</b>
          <span className="muted mono" style={{ fontSize: 12 }}>{tr("来源 ", "Source ")}{browser.origin}
          </span>
        </span>
        <Button
          small
          variant="danger"
          busy={action.busy === 'close'}
          onClick={() => {
            if (!confirm(tr("关闭后这个浏览器 ID 不能再用，引用它的授权也就失效。继续？", "Closing invalidates this browser ID and any grants referencing it. Continue?"))) return;
            void action
              .run('close', () => mutate('browsers.close', { project_id: project.id, browser_id: browser.id }, tr("关闭浏览器 ", "Close browser ") + browser.id, { project_id: project.id }), tr("已关闭", "Closed"))
              .then((r) => r && onClosed());
          }}
        >{tr("关闭", "Close")}</Button>
      </div>
      <div className="panel-body stack loose">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!url.trim()) return;
            void action
              .run(
                'nav',
                () =>
                  mutate(
                    'browsers.navigate',
                    { project_id: project.id, browser_id: browser.id, url: url.trim(), idempotency_key: newId('nav') },
                    tr("浏览器导航 ", "Navigate browser ") + url.trim(),
                    { project_id: project.id },
                  ),
                tr("已导航", "Navigated"),
              )
              .then(() => snapshot.reload());
          }}
        >
          <input className="input mono grow" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={snapshot.data?.url ?? browser.url} aria-label={tr("地址", "Address")} />
          <Button type="submit" busy={action.busy === 'nav'} icon="send">{tr("前往", "Go")}</Button>
        </form>
        <span className="muted" style={{ fontSize: 12 }}>{tr("仅限导航到 ", "Navigation limited to ")}<span className="mono">{browser.origin}</span>{tr(" 下的路径。", ".")}</span>

        <div className="stack tight">
          <span className="h3">{tr("页面操作", "Page actions")}</span>
          <div className="row wrap-row" style={{ alignItems: 'flex-end' }}>
            <Segmented
              label={tr("操作", "Action")}
              value={verb}
              onChange={setVerb}
              options={[
                ['click', tr("点击", "Click")],
                ['fill', tr("填写", "Fill")],
                ['select', tr("选择", "Select")],
                ['press', tr("按键", "Key")],
              ]}
            />
            <input className="input mono grow" style={{ minWidth: 180 }} value={selector} onChange={(e) => setSelector(e.target.value)} placeholder={tr("CSS 选择器（须恰好命中一个元素）", "CSS selector (must match exactly one element)")} aria-label={tr("选择器", "Selector")} />
            {verb !== 'click' ? (
              <input className="input" style={{ width: 180 }} value={value} onChange={(e) => setValue(e.target.value)} placeholder={verb === 'press' ? 'Enter' : tr("值", "Value")} aria-label={tr("值", "Value")} />
            ) : null}
            <Button
              busy={action.busy === 'act'}
              disabled={!selector.trim()}
              onClick={() =>
                void action
                  .run(
                    'act',
                    () =>
                      mutate(
                        'browsers.action',
                        {
                          project_id: project.id,
                          browser_id: browser.id,
                          action: verb,
                          selector: selector.trim(),
                          ...(verb !== 'click' ? { value } : {}),
                          idempotency_key: newId('act'),
                        },
                        tr("浏览器", "Browser") + verb + ' ' + selector.trim(),
                        { project_id: project.id },
                      ),
                    tr("已执行", "Executed"),
                  )
                  .then(() => snapshot.reload())
              }
            >{tr("执行", "Execution")}</Button>
          </div>
        </div>
        <ErrorNote error={action.error} onRetry={snapshot.reload} />

        <div className="row wrap-row">
          <Button icon="refresh" onClick={snapshot.reload} busy={snapshot.loading}>{tr("读取页面", "Read page")}</Button>
          <Button icon="eye" busy={action.busy === 'shot'} onClick={capture}>{tr("截图", "Screenshot")}</Button>
          <Button
            variant="quiet"
            icon="records"
            busy={action.busy === 'events'}
            onClick={() =>
              void action.run('events', async () =>
                setEvents(await read('browsers.events', { project_id: project.id, browser_id: browser.id, after: 0 })),
              )
            }
          >{tr("控制台与请求", "Console and requests")}</Button>
        </div>

        {shot ? (
          <figure className="stack tight" style={{ margin: 0 }}>
            <img className="shot" src={shot.url} alt={tr("浏览器 ", "Browser ") + browser.id + tr(" 截图", " screenshot")} />
            <figcaption className="muted" style={{ fontSize: 12 }}>
              {clock(shot.at)}{tr(" · 已存为制品 ", " · Saved as artifact ")}<span className="mono">{shot.artifact}</span>
            </figcaption>
          </figure>
        ) : null}

        <ErrorNote error={snapshot.error} onRetry={snapshot.reload} />
        {snapshot.data ? (
          <div className="stack tight">
            <span className="h3">
              {snapshot.data.title || tr("（无标题）", "(untitled)")} · <span className="mono">{snapshot.data.url}</span>
            </span>
            <details>
              <summary className="muted" style={{ cursor: 'pointer', fontSize: 12.5 }}>{tr("可见文字", "Visible text")}{snapshot.data.truncated ? tr("（已截断）", " (truncated)") : ''}
              </summary>
              <pre className="pre" style={{ marginTop: 6 }}>
                {snapshot.data.text}
              </pre>
            </details>
            <details>
              <summary className="muted" style={{ cursor: 'pointer', fontSize: 12.5 }}>{tr("控件（", "Controls (")}{snapshot.data.elements.length}）
              </summary>
              <div className="stream" style={{ marginTop: 6 }}>
                {snapshot.data.elements.map((el, i) => (
                  <div key={i} className="ln">
                    <span className="s">{el.tag}</span>
                    <span className="k">{el.id ? '#' + el.id : (el.name ?? '')}</span>
                    <span className="p">{el.text}</span>
                  </div>
                ))}
              </div>
            </details>
          </div>
        ) : null}

        {events ? (
          <div className="stack tight">
            <span className="h3">{tr("最近事件（", "Recent events (")}{events.events.length}）</span>
            {events.events_dropped ? <Notice tone="wait">{tr("更早的事件已被丢弃（只保留最近 300 条）。", "Earlier events were discarded (latest 300 retained).")}</Notice> : null}
            <div className="stream">
              {events.events.map((ev) => (
                <div key={ev.sequence} className="ln">
                  <span className="s">#{ev.sequence}</span>
                  <span className="k">{ev.kind}</span>
                  <span className="p">{pretty(ev.data, 400)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function CreateBrowserDialog({
  project,
  services,
  onClose,
  onDone,
}: {
  project: Project;
  services: Service[];
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  useLocale();
  const [id, setId] = useState(() => newId('browser').slice(0, 24));
  const running = services.filter((s) => s.operation?.status === 'running');
  const [serviceId, setServiceId] = useState(running[0]?.id ?? services[0]?.id ?? '');
  const [channel, setChannel] = useState<'msedge' | 'chrome'>('msedge');
  const [size, setSize] = useState('1280x800');
  const action = useAction();
  const [width, height] = size.split('x').map(Number);
  const problems = [!ID_PATTERN.test(id) && tr("浏览器 ID 格式不对", "Invalid browser ID"), !serviceId && tr("选择一个服务", "Select a service")].filter(Boolean) as string[];
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("打开隔离浏览器", "Open isolated browser")}
      description={tr("浏览器会打开所选服务的地址，并把访问范围固定在该服务同源。ID 一经使用不可复用。", "The browser opens the service URL with same-origin scope. IDs cannot be reused.")}
      onSubmit={() =>
        !problems.length &&
        void action
          .run(
            'create',
            () =>
              mutate(
                'browsers.create',
                { project_id: project.id, id, service_id: serviceId, channel, width, height },
                tr("打开浏览器 ", "Open browser ") + id,
                { project_id: project.id },
              ),
            tr("浏览器已打开", "Browser opened"),
          )
          .then((r) => r && onDone(id))
      }
      footer={
        <>
          <span className="grow" style={{ fontSize: 12.5, color: 'var(--saffron-ink)' }}>
            {problems[0]}
          </span>
          <Button variant="quiet" onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={problems.length > 0} busy={action.busy === 'create'}>{tr("打开", "Open")}</Button>
        </>
      }
    >
      <ErrorNote error={action.error} />
      {!services.length ? <Notice tone="wait">{tr("先在「开发服务」里登记并启动一个服务。", "Register and start a development service first.")}</Notice> : null}
      <div className="form-grid">
        <Field label={tr("浏览器 ID", "Browser ID")}>
          <input className="input mono" value={id} maxLength={100} onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label={tr("服务", "Service")} hint={running.some((s) => s.id === serviceId) ? tr("服务运行中", "Service running") : tr("服务未运行，打开可能失败", "Service is stopped; opening may fail")}>
          <Select className="select" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} · {s.url}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr("内核", "Engine")}>
          <Select className="select" value={channel} onChange={(e) => setChannel(e.target.value as 'msedge' | 'chrome')}>
            <option value="msedge">Microsoft Edge</option>
            <option value="chrome">Google Chrome</option>
          </Select>
        </Field>
        <Field label={tr("视口", "Viewport")}>
          <Select className="select" value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="1280x800">{tr("桌面 1280×800", "Desktop 1280×800")}</option>
            <option value="1440x900">{tr("桌面 1440×900", "Desktop 1440×900")}</option>
            <option value="768x1024">{tr("平板 768×1024", "Tablet 768×1024")}</option>
            <option value="390x844">{tr("窄屏 390×844", "Narrow 390×844")}</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

/* ---------- managed worktrees ---------- */

function Workspaces({ project }: { project: Project }) {
  useLocale();
  const list = useResource('worktrees:' + project.id, (signal) => read('workspaces.list', { project_id: project.id }, signal));
  const [creating, setCreating] = useState(false);
  const [managingId, setManagingId] = useState<string | null>(null);
  const removeAction = useAction();
  const managingWorkspace = managingId ? (list.data?.find((w) => w.id === managingId) ?? null) : null;
  const removeWorktree = async (w: Data<'workspaces.list'>[number], force = false) => {
    const label = w.branch_ref?.replace(/^refs\/heads\//, '') || w.id;
    const isManagedBranch = !!w.branch_ref?.startsWith('refs/heads/crossnode/');
    if (
      !force &&
      !confirm(
        isManagedBranch
          ? tr(`删除工作树「${label}」及其托管分支？`, `Remove worktree "${label}" and its managed branch?`)
          : tr(`删除工作树「${label}」？`, `Remove worktree "${label}"?`),
      )
    ) {
      return;
    }
    try {
      const done = await removeAction.run(
        'remove:' + w.id,
        () =>
          mutate(
            'workspaces.remove',
            { project_id: project.id, workspace_id: w.id, force, delete_branch: isManagedBranch },
            tr('删除工作区 ', 'Remove workspace ') + w.id,
            { project_id: project.id },
          ),
        tr('工作区已删除', 'Workspace removed'),
      );
      if (done) list.reload();
    } catch (error) {
      const apiErr = toApiError(error);
      if (!force && apiErr.code === 'VERSION_CONFLICT' && /uncommitted changes/i.test(apiErr.message)) {
        if (
          confirm(
            tr(
              '该工作树仍有未提交改动，确认强制删除并丢弃未提交内容吗？',
              'This worktree has uncommitted changes. Force remove and discard them?',
            ),
          )
        ) {
          void removeWorktree(w, true);
        }
      }
    }
  };
  return (
    <div className="stack">
      <WorktreePolicySettings project={project} />
      <div className="row wrap-row">
        <span className="muted grow" style={{ fontSize: 12.5 }}>{tr("从指定提交检出独立 Git worktree；改动会自动扫描并可一键带回主目录，用完可直接清理。", "Check out isolated Git worktrees from a commit; changes are auto-discovered for one-click integration and cleanup.")}</span>
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{tr("新建工作区", "New workspace")}</Button>
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      <ErrorNote error={removeAction.error} />
      {!list.data && list.loading ? (
        <Loading label={tr("读取工作区", "Loading workspaces")} />
      ) : !list.data?.length ? (
        <div className="panel">
          <Empty title={tr("还没有管理的工作区", "No managed workspaces yet")} seedId={project.id}>{tr("项目需要在 Git 仓库里。新对话输入框左下角勾选「工作树」即可自动创建；在项目根目录放一个 .worktreeinclude 可以把 .env 等未跟踪文件一起复制过去。", "The project must be inside a Git repository. Toggle \"Worktree\" in a new conversation's composer to create one automatically; a .worktreeinclude file in the project root copies untracked files such as .env.")}</Empty>
        </div>
      ) : (
        <div className="list">
          {list.data.map((w) => (
            <div key={w.id} className="li" style={{ cursor: 'default' }}>
              <span className="top">
                <b className="mono grow">{w.branch_ref ? w.branch_ref.replace(/^refs\/heads\//, '') : w.id}</b>
                <Pill tone={w.status === 'ready' ? 'ended' : w.status === 'ready_degraded' ? 'wait' : w.status === 'unknown' ? 'unknown' : 'active'}>
                  {w.status === 'ready' ? tr("就绪", "Ready") : w.status === 'ready_degraded' ? tr("降级就绪", "Ready (degraded)") : w.status === 'unknown' ? tr("结果未知", "Unknown outcome") : w.status === 'creating' ? tr("创建中", "Creating") : w.status}
                </Pill>
                <Button small disabled={w.status !== 'ready' && w.status !== 'ready_degraded'} onClick={() => setManagingId(w.id)}>{tr("改动与整合", "Changes & apply")}</Button>
                <Button
                  small
                  variant="danger"
                  busy={removeAction.busy === 'remove:' + w.id}
                  disabled={!!removeAction.busy}
                  onClick={() => void removeWorktree(w, false)}
                >
                  {tr("删除", "Remove")}
                </Button>
              </span>
              <span className="sub">
                <span className="mono">{w.code_root || w.root}</span>{tr(" · 基于 ", " · Based on ")}<span className="mono">{w.base_commit.slice(0, 10)}</span> · {ago(w.created_at)}
                {w.bootstrap_status === 'running' ? tr(' · 正在运行准备命令', ' · Running the setup command') : null}
              </span>
              {w.bootstrap_error ? (
                <span className="sub mono" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'var(--saffron-ink)' }}>
                  {w.bootstrap_error}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {creating ? (
        <CreateWorkspaceDialog
          project={project}
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            list.reload();
          }}
        />
      ) : null}
      {managingId ? (
        <WorktreeDialog
          projectId={project.id}
          workspaceId={managingId}
          workspace={managingWorkspace}
          onClose={() => setManagingId(null)}
          onChanged={list.reload}
          onRemoved={() => {
            setManagingId(null);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** Project-level choices for sharing the primary directory and the default work location. */
function WorktreePolicySettings({ project }: { project: Project }) {
  useLocale();
  const policy = useResource('worktree-policy:' + project.id, (signal) =>
    read('workspaces.policy.get', { project_id: project.id }, signal),
  );
  const action = useAction();
  const save = (patch: {
    primary_write_policy?: 'parallel' | 'exclusive';
    default_work_location?: 'primary' | 'new_worktree';
    bootstrap_command?: string | null;
  }) =>
    void action
      .run(
        'policy',
        () =>
          mutate('workspaces.policy.set', { project_id: project.id, ...patch }, tr('保存工作区设置', 'Save workspace settings'), {
            project_id: project.id,
          }),
        tr('已保存', 'Saved'),
      )
      .then(() => policy.reload());
  if (!policy.data) return <ErrorNote error={policy.error} onRetry={policy.reload} />;
  return (
    <div className="panel pad stack">
      <ErrorNote error={action.error} />
      <div className="form-grid">
        <Field
          label={tr('多个对话同时写主目录', 'Several conversations writing the primary directory')}
          hint={
            policy.data.primary_write_policy === 'parallel'
              ? tr('同时运行；改同一文件时后写入的一方会校验失败并重读。', 'Run side by side; the later write to the same file fails its version check and re-reads.')
              : tr('后发的对话排队，等前一个对话这一轮结束。', 'Later conversations queue until the current turn ends.')
          }
        >
          <Select
            className="select"
            value={policy.data.primary_write_policy}
            disabled={!!action.busy}
            onChange={(e) => save({ primary_write_policy: e.target.value as 'parallel' | 'exclusive' })}
          >
            <option value="parallel">{tr('并行（默认）', 'Parallel (default)')}</option>
            <option value="exclusive">{tr('排队', 'Queue')}</option>
          </Select>
        </Field>
        <Field
          label={tr('新会话默认工作位置', 'Default work location for new conversations')}
          hint={tr('创建会话时仍可以单独选择。', 'You can still choose per conversation.')}
        >
          <Select
            className="select"
            value={policy.data.default_work_location}
            disabled={!!action.busy}
            onChange={(e) => save({ default_work_location: e.target.value as 'primary' | 'new_worktree' })}
          >
            <option value="primary">{tr('当前目录', 'Current directory')}</option>
            <option value="new_worktree">{tr('新工作树', 'New worktree')}</option>
          </Select>
        </Field>
      </div>
      <Field
        label={tr('新工作树的准备命令', 'Setup command for new worktrees')}
        hint={tr(
          '工作树里没有 node_modules 等被 Git 忽略的文件。填写后，每个新工作树建好会先用系统默认 shell 运行一次，成员或新会话等它结束再开始；失败不影响使用，原因会显示在下方列表并告诉成员。留空则不运行。',
          'A worktree has no Git-ignored files such as node_modules. This command runs once in every new worktree with the default system shell, and the worker or conversation starts after it ends. If it fails, the worktree stays usable, and the reason is shown in the list below and given to the worker. Leave empty to run nothing.',
        )}
      >
        <input
          key={policy.data.bootstrap_command ?? ''}
          className="input mono"
          defaultValue={policy.data.bootstrap_command ?? ''}
          placeholder="npm ci"
          maxLength={4000}
          spellCheck={false}
          disabled={!!action.busy}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const command = e.target.value.trim() || null;
            if (command !== (policy.data?.bootstrap_command ?? null)) save({ bootstrap_command: command });
          }}
        />
      </Field>
    </div>
  );
}

function CreateWorkspaceDialog({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: () => void }) {
  useLocale();
  const [id, setId] = useState(() => newId('wt').slice(0, 20));
  const [root, setRoot] = useState('');
  const [ref, setRef] = useState('HEAD');
  const action = useAction();
  const problems = [
    !ID_PATTERN.test(id) && tr("ID 格式不对", "Invalid ID"),
    !!root.trim() && !isAbsolutePath(root.trim()) && tr("填写执行节点上不存在的绝对路径，或留空自动选择", "Enter a new absolute path on the execution node, or leave it empty"),
    !ref.trim() && tr("填写提交或引用", "Enter a commit or ref"),
  ].filter(Boolean) as string[];
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("新建工作区", "New workspace")}
      description={tr("目录必须尚不存在，并且在项目源目录和状态目录之外。", "The directory must not exist and must be outside project and state directories.")}
      onSubmit={() =>
        !problems.length &&
        void action
          .run(
            'create',
            () => mutate('workspaces.create', { project_id: project.id, id, ...(root.trim() ? { root: root.trim() } : {}), ref: ref.trim(), create_branch: true }, tr("新建工作区 ", "Create workspace ") + id, { project_id: project.id }),
            tr("工作区已创建（不含未提交修改）", "Workspace created (without uncommitted changes)"),
          )
          .then((r) => r && onDone())
      }
      footer={
        <>
          <span className="grow" style={{ fontSize: 12.5, color: 'var(--saffron-ink)' }}>
            {problems[0]}
          </span>
          <Button variant="quiet" onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={problems.length > 0} busy={action.busy === 'create'}>{tr("创建", "Create")}</Button>
        </>
      }
    >
      <ErrorNote error={action.error} />
      <Field label="ID">
        <input className="input mono" value={id} onChange={(e) => setId(e.target.value)} />
      </Field>
      <Field label={tr("目录（可选，执行节点上的绝对路径）", "Directory (optional, absolute path on execution node)")} hint={tr("留空时自动放在项目旁边的 .crossnode-worktrees 里", "When empty, it goes under .crossnode-worktrees next to the project")}>
        <input className="input mono" value={root} onChange={(e) => setRoot(e.target.value)} placeholder="D:\worktrees\feature-a" />
      </Field>
      <Field label={tr("提交或引用", "Commit or ref")} hint={tr("例如 HEAD、main、提交哈希", "For example HEAD, main, or a commit hash")}>
        <input className="input mono" value={ref} maxLength={200} onChange={(e) => setRef(e.target.value)} />
      </Field>
    </Dialog>
  );
}

/* ---------- artifacts ---------- */

async function readArtifactBlob(projectId: string, artifactId: string, type: string) {
  const parts: Uint8Array[] = [];
  let offset: number | null = 0;
  for (let guard = 0; offset !== null && guard < 64; guard++) {
    const chunk: Data<'artifacts.read'> = await read('artifacts.read', { project_id: projectId, artifact_id: artifactId, offset, limit: 262144 });
    const binary = atob(chunk.content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    parts.push(bytes);
    offset = chunk.next_offset;
  }
  return new Blob(parts as BlobPart[], { type });
}

function Artifacts({ project }: { project: Project }) {
  useLocale();
  const list = useResource('artifacts:' + project.id, (signal) => read('artifacts.list', { project_id: project.id }, signal));
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);
  const action = useAction();
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);

  const importPng = (files: File[]) => {
    const file = files.find((f) => f.type === 'image/png' || /\.png$/i.test(f.name));
    if (!file) return toast(tr("只接受 PNG 图片", "PNG images only"), 'bad');
    if (file.size > 1024 * 1024) return toast(tr("图片超过 1 MiB", "Image exceeds 1 MiB"), 'bad');
    const label = file.name.replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 150) || 'image.png';
    void action
      .run(
        'import',
        async () =>
          mutate(
            'artifacts.import_image',
            { project_id: project.id, label, mime_type: 'image/png', image_base64: await fileBase64(file) },
            tr("导入图片 ", "Import image ") + label,
            { project_id: project.id },
          ),
        tr("图片已导入为制品", "Image imported as artifact"),
      )
      .then(list.reload);
  };

  return (
    <div className="stack">
      <div className="section-grid">
        <div className="panel pad stack tight">
          <h2 className="h2" style={{ margin: 0 }}>{tr("导入 PNG 图片", "Import PNG image")}</h2>
          <FileDrop accept="image/png" onFiles={importPng}>
            <b style={{ color: 'var(--ink)' }}>{tr("拖入或点击选择", "Drop or click to choose")}</b>
            <span>{tr("单张 ≤ 1 MiB；可作为会话附件（需写入会话授权）", "Up to 1 MiB per image; session attachments require a session grant")}</span>
          </FileDrop>
        </div>
        <form
          className="panel pad stack tight"
          onSubmit={(e) => {
            e.preventDefault();
            if (!path.trim()) return;
            void action
              .run('register', () => mutate('artifacts.register', { project_id: project.id, path: path.trim() }, tr("登记制品 ", "Register artifact ") + path.trim(), { project_id: project.id }), tr("已登记制品快照", "Artifact snapshot recorded"))
              .then((r) => {
                if (r) setPath('');
                list.reload();
              });
          }}
        >
          <h2 className="h2" style={{ margin: 0 }}>{tr("把项目文件存为制品", "Save a project file as an artifact")}</h2>
          <input className="input mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder={tr("相对项目根目录，例如 dist/report.html", "Relative to project root, e.g. dist/report.html")} aria-label={tr("文件路径", "File path")} />
          <span className="muted" style={{ fontSize: 12 }}>{tr("保存当前内容的只读副本与哈希，之后文件再变化也不影响它。", "Saves a read-only snapshot and hash, unaffected by subsequent file changes.")}</span>
          <div>
            <Button type="submit" small disabled={!path.trim()} busy={action.busy === 'register'}>{tr("登记", "Register")}</Button>
          </div>
        </form>
      </div>
      <ErrorNote error={action.error ?? list.error} onRetry={list.reload} />
      {preview ? (
        <figure className="panel pad stack tight" style={{ margin: 0 }}>
          <div className="row">
            <span className="mono grow">{preview.id}</span>
            <Button small variant="quiet" iconOnly icon="close" onClick={() => setPreview(null)}>{tr("关闭预览", "Close preview")}</Button>
          </div>
          <img className="shot" src={preview.url} alt={tr("制品 ", "Artifact ") + preview.id} />
        </figure>
      ) : null}
      {!list.data && list.loading ? (
        <Loading label={tr("读取制品", "Loading artifacts")} />
      ) : !list.data?.length ? (
        <div className="panel">
          <Empty title={tr("还没有制品", "No artifacts yet")} seedId={project.id}>{tr("浏览器截图、导入的图片和登记的文件快照都会出现在这里。", "Browser screenshots, imported images, and file snapshots appear here.")}</Empty>
        </div>
      ) : (
        <div className="list">
          {list.data.map((artifact) => {
            const image = /\.png$/i.test(artifact.path) || artifact.path.startsWith('attachment/');
            return (
              <div key={artifact.id} className="li" style={{ cursor: 'default' }}>
                <span className="top">
                  <span className="tag">{artifact.path.startsWith('browser/') ? tr("截图", "Screenshot") : artifact.path.startsWith('attachment/') ? tr("图片", "Image") : tr("文件", "Files")}</span>
                  <b className="mono grow ellipsis" title={artifact.path}>
                    {artifact.path}
                  </b>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {bytes(artifact.bytes)} · {ago(artifact.created_at)}
                  </span>
                  {image && artifact.bytes <= 8 * 1024 * 1024 ? (
                    <Button
                      small
                      variant="quiet"
                      icon="eye"
                      busy={action.busy === 'view:' + artifact.id}
                      onClick={() =>
                        void action.run('view:' + artifact.id, async () =>
                          setPreview({ id: artifact.id, url: URL.createObjectURL(await readArtifactBlob(project.id, artifact.id, 'image/png')) }),
                        )
                      }
                    >{tr("预览", "Preview")}</Button>
                  ) : null}
                </span>
                <span className="sub">
                  <CopyId value={artifact.id} /> · <span className="mono">{shortHash(artifact.hash)}</span>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
