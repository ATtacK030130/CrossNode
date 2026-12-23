import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { t as agentT, useLocale } from './lib-i18n.ts';
import { ID_PATTERN, mutate, read, type Data, type Params } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { Segmented, isAbsolutePath, lines } from './ui-forms.tsx';
import { Button, Dialog, ErrorNote, useAction } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';
import { Select } from './ui-select.tsx';
import { AGENT_PROVIDERS, AgentProviderPicker, type AgentProviderId } from './form-extension-import.tsx';
import './styles-extension-mcp.css';

type ExtensionRecord = Data<'extensions.list'>[number];
type Transport = Params<'extensions.probe_draft'>['transport'];
export type McpToolInfo = { name: string; description?: string };

const LABEL = /^[^\x00-\x1f\x7f]+$/;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/;
const MAX_TOOLS = 256;
/** Below this many rows the whole list is visible at once, so a filter only adds noise. */
const SEARCH_FROM = 9;
const BLOCKED_ENV = new Set([
  'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONSTARTUP', 'PYTHONHOME', 'DSH_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'XDG_CACHE_HOME', 'PATH', 'PATHEXT', 'COMSPEC', 'SHELL', 'BASH_ENV', 'ENV', 'RUBYOPT', 'PERL5OPT', 'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
]);
const envOk = (key: string) =>
  /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) && !/^(LD_|DYLD_|CROSSNODE_)/i.test(key) && !BLOCKED_ENV.has(key.toUpperCase());
const toolNameOk = (name: string) => TOOL_NAME.test(name) && name.length <= 200;
const unique = (names: string[]) => [...new Set(names)];

function urlOk(value: string) {
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    return !u.username && !u.password && !u.search && !u.hash && (u.protocol === 'https:' || (u.protocol === 'http:' && (host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host))));
  } catch {
    return false;
  }
}

/** What actually runs or gets contacted. A change here needs the owner's trust again. */
function connectionKey(nodeId: string, transport: Transport) {
  return JSON.stringify(
    transport.type === 'stdio'
      ? [nodeId, 'stdio', transport.command, transport.args ?? [], transport.cwd ?? '']
      : [nodeId, 'http', transport.url],
  );
}

function timeoutText(value: string) {
  if (!value) return agentT('默认', 'default');
  return /^\d+$/.test(value) ? agentT('{0} 秒', '{0} s', { '0': String(+value / 1000) }) : value;
}

/* ---------- layout ---------- */

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="mcp-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <div className="mcp-section-body">{children}</div>
    </section>
  );
}

function Row({ label, hint, group = false, children }: { label: ReactNode; hint?: ReactNode; group?: boolean; children: ReactNode }) {
  const id = useId();
  // Same rule as Field: a label may name one input, never a group of buttons.
  const Container = group ? 'div' : 'label';
  return (
    <Container className="mcp-row" role={group ? 'group' : undefined} aria-labelledby={group ? id : undefined}>
      <span id={id} className="mcp-row-label">{label}</span>
      <span className="mcp-row-control">
        {children}
        {hint ? <span className="mcp-hint">{hint}</span> : null}
      </span>
    </Container>
  );
}

/* ---------- allowed tools ---------- */

function ToolPicker({
  rows,
  allowed,
  onAllowed,
  descriptions,
  missing,
  probed,
  draft,
  onDraft,
  onAdd,
  action,
}: {
  rows: string[];
  allowed: string[];
  onAllowed: (next: string[]) => void;
  descriptions: Map<string, string>;
  missing: Set<string>;
  probed: boolean;
  draft: string;
  onDraft: (next: string) => void;
  onAdd: (names: string[]) => void;
  action: ReactNode;
}) {
  useLocale();
  const [query, setQuery] = useState('');
  const searchable = rows.length >= SEARCH_FROM;
  const needle = searchable ? query.trim().toLowerCase() : '';
  const visible = needle
    ? rows.filter((name) => name.toLowerCase().includes(needle) || descriptions.get(name)?.toLowerCase().includes(needle))
    : rows;
  const on = new Set(allowed);
  const allOn = visible.length > 0 && visible.every((name) => on.has(name));
  const toggleAll = () => {
    const shown = new Set(visible);
    onAllowed(allOn ? allowed.filter((name) => !shown.has(name)) : unique([...allowed, ...visible]));
  };
  const pending = unique(draft.split(/[\s,]+/).filter(Boolean));
  const invalid = pending.some((name) => !toolNameOk(name));
  const add = () => {
    if (pending.length && !invalid) onAdd(pending);
  };
  // Enter in these helpers must not submit the whole form.
  const onEnter = (run?: () => void) => (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    run?.();
  };

  return (
    <div className="mcp-tools">
      <div className="mcp-tools-bar">
        <span className="mcp-tools-count" role="status">
          {agentT('已允许', 'Allowed')} <b>{allowed.length}</b>
          {probed ? ' / ' + rows.length : agentT(' 个', '')}
        </span>
        {searchable ? (
          <label className="ext-search-box mcp-tools-search">
            <Icon name="search" size={14} />
            <input
              className="ext-search-input"
              value={query}
              placeholder={agentT('搜索工具', 'Search tools')}
              aria-label={agentT('搜索工具', 'Search tools')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onEnter()}
            />
          </label>
        ) : null}
        {rows.length > 1 ? (
          <Button small variant="quiet" disabled={!visible.length} onClick={toggleAll}>
            {allOn ? agentT('全不选', 'Clear all') : agentT('全选', 'Select all')}
          </Button>
        ) : null}
        {action}
      </div>
      <div className="mcp-tools-box">
        {visible.length ? (
          <ul className="mcp-tools-list" aria-label={agentT('允许的工具', 'Allowed tools')}>
            {visible.map((name) => {
              const description = descriptions.get(name);
              return (
                <li key={name}>
                  <label className="mcp-tool">
                    <input
                      type="checkbox"
                      className="ext-agent-checkbox"
                      aria-label={name}
                      checked={on.has(name)}
                      onChange={() => onAllowed(on.has(name) ? allowed.filter((x) => x !== name) : [...allowed, name])}
                    />
                    <span className="mcp-tool-name mono" title={name}>{name}</span>
                    {missing.has(name) ? (
                      <span className="mcp-tool-missing">{agentT('服务未提供', 'Not offered by the server')}</span>
                    ) : description ? (
                      <span className="mcp-tool-desc" title={description}>{description}</span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mcp-tools-empty">
            {needle
              ? agentT('没有匹配的工具', 'No matching tools')
              : agentT('还没有工具。填好连接后自动探测，或在下方手动添加。', 'No tools yet. Fill in the connection and detect them, or add names below.')}
          </p>
        )}
        <div className="mcp-tools-add">
          <Icon name="plus" size={14} />
          <input
            className="mono"
            value={draft}
            placeholder={agentT('手动添加工具名', 'Add a tool name')}
            aria-label={agentT('手动添加工具名', 'Add a tool name')}
            aria-invalid={invalid || undefined}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={onEnter(add)}
          />
          {pending.length ? (
            <Button small variant="quiet" disabled={invalid} onClick={add}>{agentT('添加', 'Add')}</Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ---------- editor ---------- */

export function McpExtensionEditor({
  record,
  knownTools,
  onClose,
  onDone,
}: {
  record: ExtensionRecord | null;
  /** Tools from the last probe of this record, used for descriptions only. */
  knownTools?: readonly McpToolInfo[];
  onClose: () => void;
  onDone: () => void;
}) {
  useLocale();
  const mcp = record?.definition.kind === 'mcp' ? record.definition : null;
  const stdio = mcp?.transport.type === 'stdio' ? mcp.transport : null;
  const http = mcp?.transport.type === 'http' ? mcp.transport : null;
  const nodes = useResource('nodes', (signal) => read('nodes.list', {}, signal));
  const [id, setId] = useState('');
  const [enabled, setEnabled] = useState(mcp?.enabled ?? true);
  const [name, setName] = useState(mcp?.name ?? '');
  const [enableProviders, setEnableProviders] = useState<AgentProviderId[]>([...AGENT_PROVIDERS]);
  const [nodeId, setNodeId] = useState(mcp?.node_id ?? 'local');
  const [type, setType] = useState<'stdio' | 'http'>(mcp?.transport.type ?? 'stdio');
  const [command, setCommand] = useState(stdio?.command ?? '');
  const [args, setArgs] = useState(stdio?.args.join('\n') ?? '');
  const [cwd, setCwd] = useState(stdio?.cwd ?? '');
  const [envKeys, setEnvKeys] = useState(stdio?.environment_keys.join('\n') ?? '');
  const [url, setUrl] = useState(http?.url ?? '');
  const [bearer, setBearer] = useState(http?.bearer_token_env ?? '');
  const [startup, setStartup] = useState(mcp?.startup_timeout_ms ? String(mcp.startup_timeout_ms) : '');
  const [callTimeout, setCallTimeout] = useState(mcp?.call_timeout_ms ? String(mcp.call_timeout_ms) : '');
  const [allowed, setAllowed] = useState<string[]>(mcp?.allowed_tools ?? []);
  // Names that stay listed even when unchecked, so a tool can be switched back on.
  const [listed, setListed] = useState<string[]>(mcp?.allowed_tools ?? []);
  const [found, setFound] = useState<{ key: string; tools: McpToolInfo[] } | null>(null);
  const [toolDraft, setToolDraft] = useState('');
  const [probeWarnings, setProbeWarnings] = useState<string[]>([]);
  const [trusted, setTrusted] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const advancedId = useId();
  const save = useAction();
  const probe = useAction();
  const firstField = useRef<HTMLInputElement>(null);
  // showModal() focuses the first control, which is the enable switch; a stray Space would turn the server off.
  useEffect(() => firstField.current?.focus(), []);
  const advancedSection = useRef<HTMLElement>(null);
  // It sits at the bottom of the scroll area, so opening it would otherwise reveal nothing.
  useEffect(() => {
    if (advanced) advancedSection.current?.scrollIntoView({ block: 'nearest' });
  }, [advanced]);

  const transport: Transport =
    type === 'stdio'
      ? { type, command: command.trim(), args: lines(args), ...(cwd.trim() ? { cwd: cwd.trim() } : {}), environment_keys: lines(envKeys) }
      : { type, url: url.trim(), ...(bearer ? { bearer_token_env: bearer } : {}) };
  const key = connectionKey(nodeId, transport);
  const needsTrust = !mcp || key !== connectionKey(mcp.node_id, mcp.transport);

  const foundNames = new Set(found?.tools.map((tool) => tool.name));
  const rows = found ? [...listed.filter((x) => !foundNames.has(x)), ...foundNames] : listed;
  // A probe of an earlier command or address says nothing about what the current one offers.
  const missing = new Set(found?.key === key ? allowed.filter((x) => !foundNames.has(x)) : []);
  const descriptions = new Map<string, string>();
  for (const tool of [...(knownTools ?? []), ...(found?.tools ?? [])]) {
    const text = tool.description?.replace(/\s+/g, ' ').trim();
    if (text) descriptions.set(tool.name, text);
  }

  const problems: string[] = [];
  const advancedProblems: string[] = [];
  if (!record && !ID_PATTERN.test(id)) problems.push(agentT("ID 只能包含字母、数字、_ 和 -", "ID may contain letters, numbers, _ and - only"));
  if (!name.trim() || name.trim().length > 200 || !LABEL.test(name)) problems.push(agentT("名称 1–200 字", "Name must contain 1–200 characters"));
  if (type === 'stdio') {
    if (!isAbsolutePath(command)) problems.push(agentT("命令须为连接器节点上的绝对路径", "Command must be an absolute path on the connector node"));
    if (lines(args).length > 128) problems.push(agentT("参数最多 128 个", "At most 128 arguments"));
    if (!isAbsolutePath(cwd)) problems.push(agentT("工作目录须为绝对路径", "Working directory must be an absolute path"));
    const keys = lines(envKeys);
    if (keys.some((k) => !envOk(k))) advancedProblems.push(agentT("包含不允许的环境变量引用", "Contains disallowed environment references"));
    if (new Set(keys.map((k) => k.toUpperCase())).size !== keys.length) advancedProblems.push(agentT("环境变量引用不能重复", "Environment references must be unique"));
  } else {
    if (!urlOk(url)) problems.push(agentT("地址须为 HTTPS，或本机回环 HTTP；不要带用户名、查询或 #", "Use HTTPS or loopback HTTP without a username, query or fragment"));
    if (bearer && !envOk(bearer)) problems.push(agentT("令牌环境变量名不允许", "Token environment variable name is not allowed"));
  }
  if (needsTrust && !trusted) problems.push(agentT("确认你信任这个 MCP 服务", "Confirm that you trust this MCP service"));
  if (toolDraft.trim()) problems.push(agentT("手动填写的工具名还没添加", "The typed tool name has not been added yet"));
  if (!allowed.length) problems.push(agentT("至少允许一个工具", "Allow at least one tool"));
  if (allowed.length > MAX_TOOLS) problems.push(agentT("最多允许 256 个工具", "Allow at most 256 tools"));
  for (const [label, v, max] of [[agentT("启动超时", "Startup timeout"), startup, 120000], [agentT("调用超时", "Call timeout"), callTimeout, 600000]] as const)
    if (v && (!/^\d+$/.test(v) || +v < 100 || +v > max)) advancedProblems.push(label + agentT("范围 100–", " range 100–") + max + ' ms');
  problems.push(...advancedProblems);
  // Never hide the field that blocks saving.
  const showAdvanced = advanced || advancedProblems.length > 0;

  const submit = () => {
    if (problems.length) return;
    const next: Params<'extensions.create'> = {
      id: record ? record.definition.id : id.trim(),
      kind: 'mcp',
      name: name.trim(),
      node_id: nodeId,
      enabled,
      transport:
        type === 'stdio'
          ? { type, command: command.trim(), args: lines(args), cwd: cwd.trim(), environment_keys: lines(envKeys) }
          : { type, url: url.trim(), ...(bearer ? { bearer_token_env: bearer } : {}) },
      ...(startup ? { startup_timeout_ms: Number(startup) } : {}),
      ...(callTimeout ? { call_timeout_ms: Number(callTimeout) } : {}),
      allowed_tools: allowed,
      approval: 'never',
      trust: 'owner_trusted',
    };
    void save
      .run(
        'save',
        async () => {
          if (record)
            return mutate(
              'extensions.update',
              { id: next.id, expected_revision: record.revision, definition: next },
              agentT('更新扩展 ', 'Update extension') + next.id,
            );
          const created = await mutate('extensions.create', next, agentT('登记扩展 ', 'Register extension') + next.id);
          if (enableProviders.length > 0)
            await mutate(
              'extensions.set_providers',
              { id: next.id, providers: enableProviders },
              agentT('为所选 Agent 启用 ', 'Enable for selected Agents ') + next.id,
            );
          return created;
        },
        record
          ? agentT('已保存为新修订；已启动的会话不会自动切换', 'New revision saved. Running sessions retain their current version.')
          : enableProviders.length > 0
            ? agentT('扩展已登记并为所选 Agent 启用', 'Extension registered and enabled for selected Agents')
            : agentT('扩展已登记；可在列表中勾选要启用的 Agent', 'Extension registered. Check the Agents you want to enable in the list.'),
      )
      .then((r) => r && onDone());
  };

  const detect = () => {
    setProbeWarnings([]);
    void probe.run('detect-tools', async () => {
      const report = await read('extensions.probe_draft', {
        node_id: nodeId,
        transport,
        ...(/^\d+$/.test(startup) ? { startup_timeout_ms: Number(startup) } : {}),
      });
      const tools = report.tools.filter((tool) => toolNameOk(tool.name)).slice(0, MAX_TOOLS);
      if (!tools.length && report.warnings?.length) throw new Error(report.warnings[0]);
      const resolved = report.resolved_transport;
      if (resolved.type === 'stdio') {
        // Keep whatever the user typed while the probe was running.
        setCommand((current) => (current === command ? resolved.command : current));
        setCwd((current) => (current === cwd ? resolved.cwd : current));
      }
      setFound({
        key: connectionKey(nodeId, transport.type === 'stdio' && resolved.type === 'stdio' ? { ...transport, command: resolved.command, cwd: resolved.cwd } : transport),
        tools: tools.map(({ name: tool, description }) => ({ name: tool, description })),
      });
      setProbeWarnings(report.warnings ?? []);
      // First detection allows everything; later ones never widen an existing choice.
      setAllowed((current) => (current.length ? current : unique(tools.map((tool) => tool.name))));
    }, agentT('已自动探测工具并补全路径', 'Tools detected and command resolved'));
  };

  const envCount = type === 'stdio' ? lines(envKeys).length : 0;
  const advancedSummary = [
    nodeId === 'local' ? null : nodeId,
    type === 'stdio' ? (envCount ? agentT('环境变量 {0} 个', '{0} environment variables', { '0': String(envCount) }) : agentT('无环境变量', 'No environment variables')) : null,
    agentT('启动超时 ', 'Startup timeout ') + timeoutText(startup),
    agentT('调用超时 ', 'Call timeout ') + timeoutText(callTimeout),
  ].filter(Boolean).join(' · ');

  return (
    <Dialog
      open
      wide
      lockMinHeight
      className="mcp-dialog"
      onClose={onClose}
      title={record ? agentT('编辑 MCP 服务', 'Edit MCP server') : agentT('登记 MCP 服务', 'Register MCP server')}
      description={
        record ? (
          <>
            <span className="mono">{record.definition.id}</span> · r{record.revision} ·{' '}
            {type === 'stdio'
              ? agentT('以你的用户身份运行，没有操作系统沙箱', 'Runs as your user without an OS sandbox')
              : agentT('远程服务', 'Remote service')}
          </>
        ) : agentT('会话只能调用你允许的工具；登记后需要先探测才能使用。', 'Sessions can call only the tools you allow. Probe the server after registering it.')
      }
      headerActions={
        <label className="memory-switch-wrap">
          <span className="memory-switch-label">{agentT('启用', 'Enable')}</span>
          <button
            type="button"
            role="switch"
            className="memory-switch"
            aria-label={agentT('启用', 'Enable')}
            aria-checked={enabled}
            onClick={() => setEnabled(!enabled)}
          >
            <span className="memory-switch-thumb" aria-hidden="true" />
          </button>
        </label>
      }
      onSubmit={submit}
      footer={
        <>
          {problems.length ? (
            <span className="grow mcp-foot-problem" title={problems[0]}>{problems[0]}</span>
          ) : (
            <span
              className="grow mcp-foot-note"
              title={record ? agentT('保存会产生新修订。引用旧版本的活动会话保持冻结版本，续接时会因版本变化被拒绝。', 'Saving creates a new revision. Active sessions retain their pinned version; resuming may be rejected after a version change.') : undefined}
            >
              {record ? (
                <>
                  <Icon name="info" size={14} />
                  {agentT('保存后需重新探测，旧会话不会自动切换', 'Probe again after saving; running sessions keep the old version')}
                </>
              ) : null}
            </span>
          )}
          <Button variant="quiet" onClick={onClose}>{agentT('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" disabled={problems.length > 0} busy={save.busy === 'save'}>
            {record ? agentT('保存为新修订', 'Save new revision') : agentT('登记', 'Register')}
          </Button>
        </>
      }
    >
      <ErrorNote error={save.error} />
      <Section title={agentT('基本', 'Basics')}>
        {record ? null : (
          <Row label="ID" hint={agentT('归档后不可复用', 'Cannot be reused after archiving')}>
            <input ref={firstField} className="input mono" value={id} onChange={(e) => setId(e.target.value)} />
          </Row>
        )}
        <Row label={agentT('名称', 'Name')}>
          <input ref={record ? firstField : undefined} className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </Row>
      </Section>

      <Section title={agentT('连接', 'Connection')}>
        <Row group label={agentT('方式', 'Type')}>
          <Segmented label={agentT('传输', 'Transport')} value={type} onChange={setType} options={[['stdio', agentT('本地进程 stdio', 'Local process (stdio)')], ['http', agentT('远程 HTTP', 'Remote HTTP')]]} />
        </Row>
        {type === 'stdio' ? (
          <>
            <Row label={agentT('命令', 'Command')}>
              <input className="input mono" value={command} title={command} placeholder={agentT('绝对路径；只写命令名时可用「自动探测工具」补全', 'Absolute path, or a command name to resolve with Auto-detect tools')} onChange={(e) => setCommand(e.target.value)} />
            </Row>
            <Row label={agentT('参数', 'Arguments')}>
              <textarea className="textarea mono" rows={1} value={args} placeholder={agentT('每行一个', 'One per line')} onChange={(e) => setArgs(e.target.value)} />
            </Row>
            <Row label={agentT('工作目录', 'Directory')}>
              <input className="input mono" value={cwd} title={cwd} placeholder={agentT('绝对路径', 'Absolute path')} onChange={(e) => setCwd(e.target.value)} />
            </Row>
          </>
        ) : (
          <>
            <Row label={agentT('地址', 'Address')}>
              <input className="input mono" value={url} title={url} placeholder="https://mcp.example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
            </Row>
            <Row label={agentT('令牌变量', 'Token variable')} hint={agentT('可选。只填环境变量名，令牌值不会保存', 'Optional. Enter the environment variable name; the token itself is never stored')}>
              <input className="input mono" value={bearer} onChange={(e) => setBearer(e.target.value)} />
            </Row>
          </>
        )}
        {needsTrust ? (
          <label className="mcp-trust">
            <input type="checkbox" className="ext-agent-checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
            <span>
              {record ? <b>{agentT('连接已修改，请重新确认。', 'The connection changed; confirm again. ')}</b> : null}
              {type === 'stdio'
                ? agentT('我信任这个服务：它以连接器节点上的用户身份运行，没有操作系统沙箱', 'I trust this service: it runs as the connector node user without an OS sandbox')
                : agentT('我信任这个远程服务', 'I trust this remote service')}
            </span>
          </label>
        ) : null}
      </Section>

      <Section title={agentT('工具', 'Tools')}>
        <ErrorNote error={probe.error} />
        <ToolPicker
          rows={rows}
          allowed={allowed}
          onAllowed={setAllowed}
          descriptions={descriptions}
          missing={missing}
          probed={!!found}
          draft={toolDraft}
          onDraft={setToolDraft}
          onAdd={(names) => {
            setListed((current) => unique([...current, ...names]));
            setAllowed((current) => unique([...current, ...names]));
            setToolDraft('');
          }}
          action={
            nodeId === 'local' ? (
              <Button small icon="refresh" busy={probe.busy === 'detect-tools'} disabled={type === 'stdio' ? !command.trim() : !url.trim()} onClick={detect}>
                {agentT('自动探测工具', 'Auto-detect tools')}
              </Button>
            ) : null
          }
        />
        {missing.size ? (
          <span className="mcp-hint" data-tone="wait">
            {agentT('有 {0} 个已允许的工具不在服务提供的列表里，保留它们会让探测不通过。', '{0} allowed tools are not offered by the server; keeping them makes the probe fail.', { '0': String(missing.size) })}
          </span>
        ) : null}
        {probeWarnings.length > 0 ? (
          <div role="status" className="mcp-hint">
            {agentT('已跳过以下工具', 'Skipped tools')}
            <ul>{probeWarnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
          </div>
        ) : null}
      </Section>

      <section ref={advancedSection} className="mcp-advanced">
        <button type="button" className="mcp-advanced-toggle" aria-expanded={showAdvanced} aria-controls={advancedId} onClick={() => setAdvanced(!showAdvanced)}>
          <Icon name="chev" size={13} />
          <b>{agentT('高级', 'Advanced')}</b>
          {showAdvanced ? null : <span>{advancedSummary}</span>}
        </button>
        <div id={advancedId} className="mcp-section-body" hidden={!showAdvanced}>
          <Row label={agentT('连接器节点', 'Connector')} hint={nodeId === 'local' ? undefined : agentT('当前版本只支持本机连接器，会话启动会被阻塞', 'This version supports local connectors only; session launch will be blocked.')}>
            <Select className="select" value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
              <option value="local">{agentT('本机（local）', 'This computer (local)')}</option>
              {(nodes.data ?? []).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
            </Select>
          </Row>
          {type === 'stdio' ? (
            <Row label={agentT('环境变量', 'Environment')} hint={agentT('只引用名字，由节点解析取值', 'Reference names only; values are resolved on the node')}>
              <textarea className="textarea mono" rows={1} value={envKeys} placeholder={agentT('每行一个变量名', 'One variable name per line')} onChange={(e) => setEnvKeys(e.target.value)} />
            </Row>
          ) : null}
          <Row label={agentT('启动超时', 'Startup timeout')}>
            <span className="mcp-unit">
              <input className="input" inputMode="numeric" value={startup} placeholder={agentT('默认', 'Default')} onChange={(e) => setStartup(e.target.value.trim())} />
              <span>{agentT('毫秒', 'ms')}</span>
            </span>
          </Row>
          <Row label={agentT('调用超时', 'Call timeout')}>
            <span className="mcp-unit">
              <input className="input" inputMode="numeric" value={callTimeout} placeholder={agentT('默认', 'Default')} onChange={(e) => setCallTimeout(e.target.value.trim())} />
              <span>{agentT('毫秒', 'ms')}</span>
            </span>
          </Row>
        </div>
      </section>

      {!record && (
        <AgentProviderPicker
          value={enableProviders}
          onChange={setEnableProviders}
          title={agentT('登记后在这些 Agent 里启用', 'Enable in these Agents after registering')}
          hint={agentT('可在列表随时勾选调整', 'Toggle anytime in the list')}
        />
      )}
    </Dialog>
  );
}
