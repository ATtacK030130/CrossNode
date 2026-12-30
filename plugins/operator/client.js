export default function (cn) {
  const { h, React, ui, Icon } = cn;
  const { Fragment, useEffect, useRef, useState, useSyncExternalStore } = React;
  const t = (zh, en) => (cn.locale() === 'en' ? en : zh);
  const reason = (error) => (error instanceof Error ? error.message : String(error));

  const EVENTS = [
    ['turn_finished', '回合结束', 'Turn finished'],
    ['question_asked', '有提问', 'Question asked'],
    ['approval_requested', '有审批', 'Approval needed'],
    ['swarm_attention', 'Swarm 需要处理', 'Swarm needs you'],
    ['swarm_settled', 'Swarm 已完成', 'Swarm settled'],
    ['usage_limit', '额度用完', 'Usage limit hit'],
  ];
  const EVENT_IDS = EVENTS.map(([id]) => id);
  function eventName(kind) {
    const event = EVENTS.find(([id]) => id === kind);
    return event ? t(event[1], event[2]) : kind === 'test' ? t('测试', 'Test') : kind;
  }

  /* ---------- state, shared by the popover and the page ---------- */

  // `target` is where the switch was just moved to, until the host confirms it.
  // `plain` holds new tokens in clear, by id. `draft` is the Webhook form; `dirty` keeps refreshes off it.
  let state = { status: null, error: null, target: null, plain: {}, draft: null, dirty: false };
  let active = true;
  const listeners = new Set();
  const update = (change) => {
    if (!active) return;
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const useOperator = () => useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => state,
  );

  const draftOf = (webhook) => ({
    enabled: Boolean(webhook?.enabled),
    url: webhook?.url ?? '',
    // An empty list is a choice once a Webhook was set up; before that it means all of them.
    events: webhook?.events?.length || webhook?.url || webhook?.enabled ? [...(webhook.events ?? [])] : [...EVENT_IDS],
    secret: '',
    clearSecret: false,
    headerName: webhook?.auth_header_name ?? '',
    headerValue: '',
    clearHeader: false,
  });
  function accept(status, resetDraft = false) {
    if (!status) return;
    update({ status, error: null, ...(resetDraft || !state.dirty ? { draft: draftOf(status.webhook), dirty: false } : {}) });
  }

  let reading = null;
  let again = false;
  function refresh() {
    // A change that arrives during a read is not in its answer yet.
    if (reading) { again = true; return; }
    reading = cn.host('status', {}).then((status) => accept(status), (error) => update({ error: reason(error) })).finally(() => {
      reading = null;
      if (!again) return;
      again = false;
      refresh();
    });
  }
  async function call(method, params = {}, resetDraft = false) {
    const result = await cn.host(method, params);
    accept(result?.status ?? result, resetDraft);
    return result;
  }
  async function setEnabled(enabled) {
    if (state.target !== null) return;
    update({ target: enabled });
    try { await call('set_enabled', { enabled }); }
    catch (error) { cn.toast(reason(error), 'bad'); }
    finally { update({ target: null }); }
  }

  cn.onHost('updated', refresh);
  const locale = new MutationObserver(() => update({}));
  locale.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-locale'] });
  cn.onDispose(() => { active = false; locale.disconnect(); });
  refresh();

  /** Reads again on opening, then twice a minute so connections and times stay true. */
  function useLive() {
    useEffect(() => {
      refresh();
      const timer = setInterval(refresh, 30_000);
      return () => clearInterval(timer);
    }, []);
    return useOperator();
  }
  /** Names the action in progress and reports the one that failed. */
  function useAction() {
    const [busy, setBusy] = useState(null);
    const act = async (name, work) => {
      setBusy(name);
      try { await work(); } catch (error) { cn.toast(reason(error), 'bad'); } finally { setBusy(null); }
    };
    return [busy, act];
  }
  /** The copied item answers in place for a moment, without a toast. */
  function useCopy() {
    const [copied, setCopied] = useState(null);
    const timer = useRef();
    useEffect(() => () => clearTimeout(timer.current), []);
    const copy = async (id, produce) => {
      try {
        await navigator.clipboard.writeText(await produce());
        clearTimeout(timer.current);
        setCopied(id);
        timer.current = setTimeout(() => setCopied(null), 1600);
      } catch (error) { cn.toast(reason(error), 'bad'); }
    };
    return [copied, copy];
  }

  /* ---------- wording ---------- */

  const stamp = (time) => new Date(time).toLocaleString(cn.locale());
  function ago(time) {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 1000));
    if (seconds < 60) return t('刚刚', 'just now');
    if (seconds < 3600) return t(`${Math.floor(seconds / 60)} 分钟前`, `${Math.floor(seconds / 60)}m ago`);
    if (seconds < 86_400) return t(`${Math.floor(seconds / 3600)} 小时前`, `${Math.floor(seconds / 3600)}h ago`);
    return t(`${Math.floor(seconds / 86_400)} 天前`, `${Math.floor(seconds / 86_400)}d ago`);
  }
  function condition({ status, error, target }) {
    if (!status) return error ? ['fault', t('读取失败', 'Unavailable')] : ['loading', t('正在读取', 'Loading')];
    if (status.init_error) return ['fault', t('服务出错', 'Service error')];
    if (!(target ?? status.enabled)) return ['off', t('已暂停', 'Paused')];
    return status.listening ? ['live', t('监听中', 'Listening')] : ['fault', t('端口未监听', 'Not listening')];
  }

  /* ---------- what gets copied ---------- */

  const mcpConfig = (server) => JSON.stringify({ mcpServers: { 'crossnode-operator': server } }, null, 2);
  const stdioConfig = (status) => mcpConfig({
    command: status?.node_command || 'node',
    args: [status?.mcp_stdio_script || '<plugin_dir>/mcp-stdio.mjs', '--endpoint-file', status?.endpoint_file || '<data_dir>/operator-endpoint.json'],
  });
  const httpConfig = (status, token) => mcpConfig({
    type: 'http',
    url: status?.mcp_http_url || 'http://127.0.0.1:<port>/mcp',
    headers: { Authorization: `Bearer ${token ?? `${status?.default_token?.prefix ?? 'cn_op_'}…`}` },
  });
  async function localToken() {
    const { token } = await cn.host('reveal_local_token', {});
    if (!token) throw new Error(t('没有可用的本机令牌，请先在“令牌”里更换一次。', 'There is no local token. Replace it under Tokens first.'));
    return token;
  }

  /** `cn.mjs` with its paths quoted for PowerShell on Windows and for a POSIX shell elsewhere. */
  function commandLine(status) {
    const node = status?.node_command || 'node';
    const script = status?.cli_script || '<plugin_dir>/cn.mjs';
    const windows = [node, script].some((file) => /^[a-z]:[\\/]/i.test(file) || file.includes('\\'));
    const quote = windows ? (value) => `'${value.replace(/'/g, "''")}'`
      : (value) => (/[\s"'\\]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);
    const program = node === 'node' ? node : windows ? `& ${quote(node)}` : quote(node);
    const endpoint = status?.endpoint_file ? ` --endpoint-file ${quote(status.endpoint_file)}` : '';
    const string = (value) => (windows ? `'${value}'` : `"${value}"`);
    return { string, run: (args) => `${program} ${quote(script)} ${args}${endpoint}` };
  }
  function cliExamples(status) {
    const { run, string } = commandLine(status);
    return [
      [t('查看项目、额度和会话', 'Projects, quotas and conversations'), 'overview'],
      [t('查看待回答的提问和待审批的操作', 'Pending questions and approvals'), 'inbox'],
      [t('发一条消息，等它完成', 'Send a message and wait for the turn'),
        `chat send --project ${string('<project_id>')} --text ${string(t('运行检查并汇报结果', 'Run the checks and report'))} --wait`],
      [t('完整的接入说明', 'The full setup guide'), 'grokbot-setup'],
    ].map(([title, args]) => `# ${title}\n${run(args)}`).join('\n\n');
  }
  function botPrompt(status) {
    const skill = status?.skill_path || '<plugin_dir>/SKILL.md';
    const overview = commandLine(status).run('overview --json');
    return t(
      `请先阅读本机 Crossnode 外部接管手册 ${skill}，然后运行 ${overview} 查看当前工作台状态，替我接管后续开发与巡检。`,
      `Read the local Crossnode operator guide at ${skill}, then run ${overview} to inspect the workstation and drive tasks on my behalf.`,
    );
  }
  const connections = () => [
    { id: 'stdio', name: 'stdio MCP', brief: t('推荐，重启后自动重连', 'Recommended'), preview: stdioConfig, produce: stdioConfig,
      note: t('推荐。Crossnode 重启或更换令牌后会自动重连。', 'Recommended. Reconnects by itself after a restart or a new token.') },
    { id: 'http', name: 'HTTP MCP', brief: t('已填好本机令牌', 'Token included'), preview: httpConfig,
      produce: async (status) => httpConfig(status, await localToken()),
      note: t('这里的令牌是缩写，复制时会填入完整的。', 'The token is shortened here. The copy has it in full.') },
    { id: 'cli', name: t('命令行', 'CLI'), brief: t('cn.mjs 示例', 'cn.mjs examples'), preview: cliExamples, produce: cliExamples,
      note: t('能运行命令的 Bot 不用配置 MCP，把引导词发给它就行。', 'A bot that can run commands needs no MCP. Send it the prompt.') },
  ];

  /* ---------- shared pieces ---------- */

  const Switch = ({ on, label, ...rest }) => h('button', { type: 'button', role: 'switch', className: 'memory-switch', 'aria-checked': on, 'aria-label': label, ...rest },
    h('span', { className: 'memory-switch-thumb', 'aria-hidden': true }));

  const CopyRow = ({ name, brief, mono, done, ...rest }) => h('button', { type: 'button', className: 'op-row', 'data-done': done || undefined, ...rest },
    h('span', null, name),
    h('small', { className: mono && !done ? 'mono' : undefined, role: done ? 'status' : undefined }, done ? t('已复制', 'Copied') : brief),
    h(Icon, { name: done ? 'check' : 'copy', size: 15 }));

  /** The two nodes of the Crossnode mark. The baton joins them only while the bridge is open. */
  const Mark = () => h('svg', { className: 'op-mark', viewBox: '3 5.6 26 20.8', 'aria-hidden': true },
    h('circle', { cx: 9, cy: 20, r: 6 }),
    h('circle', { cx: 23, cy: 12, r: 6 }),
    h('g', { transform: 'rotate(-34 16 16)' }, h('rect', { x: 11, y: 14.2, width: 10, height: 3.6, rx: 1.8 })));

  function Bridge({ page }) {
    const current = useOperator();
    const { status, target } = current;
    const [mood, word] = condition(current);
    const enabled = target ?? Boolean(status?.enabled);
    const problem = status?.init_error ?? current.error;
    const line = page ? [] : [word];
    if (mood === 'off') line.push(t('外部请求会被拒绝', 'requests are refused'));
    if (mood === 'live') {
      line.push(`127.0.0.1:${status.port}`);
      if (status.active_streams) line.push(t(`${status.active_streams} 个连接`, `${status.active_streams} connected`));
      if (page && status.stats?.last_request_at) line.push(t(`${ago(status.stats.last_request_at)}有调用`, `last call ${ago(status.stats.last_request_at)}`));
    }
    return h(Fragment, null,
      h('div', { className: 'op-bridge', 'data-mood': mood },
        h(Mark),
        h('div', null, h('b', null, page ? word : t('外部接管', 'Operator bridge')), line.length ? h('span', null, line.join(' · ')) : null),
        h(Switch, { on: enabled, label: t('允许外部接管', 'Allow outside control'), disabled: !status, onClick: () => setEnabled(!enabled) })),
      problem ? h('div', { className: 'op-problem' }, h(ui.Notice, {
        tone: 'bad', title: t('桥接服务出错', 'The bridge has a problem'), detail: problem,
        action: current.error ? h(ui.Button, { small: true, onClick: refresh }, t('重试', 'Retry')) : undefined,
      })) : null);
  }

  /** `local` is the name of this computer's own token, which goes without saying. */
  const Log = ({ entries, page, local }) => h('ul', { className: 'op-log' }, entries.map((entry) => h('li', {
    key: entry.id, title: [stamp(entry.timestamp), entry.channel, entry.token_name, entry.method, entry.summary].filter(Boolean).join('\n'),
  },
    h('span', null, h('span', { className: 'mono' }, entry.method), entry.summary),
    entry.ok ? null : h('em', null, page && entry.error_code ? entry.error_code : t('失败', 'Failed')),
    page && entry.token_name !== local ? h('small', null, entry.token_name) : null,
    h('time', null, ago(entry.timestamp)))));

  /* ---------- popover ---------- */

  function Popover({ close }) {
    const { status } = useLive();
    const [copied, copy] = useCopy();
    const recent = (status?.recent_activity ?? []).slice(0, 3);
    const { enabled, last_delivery: delivery } = status?.webhook ?? {};
    return h('div', { className: 'op-popover' },
      h(Bridge),
      h('section', null,
        h('h3', null, t('复制接入配置', 'Copy a config')),
        connections().map((way) => h(CopyRow, {
          key: way.id, name: way.name, brief: way.brief, done: copied === way.id, disabled: !status, onClick: () => copy(way.id, () => way.produce(status)),
        }))),
      recent.length ? h('section', null, h('h3', null, t('最近操作', 'Latest changes')), h(Log, { entries: recent })) : null,
      h('section', null, h('button', { type: 'button', className: 'op-row op-more', onClick: () => { close(); cn.openPage('console'); } },
        h('span', null, t('Webhook、令牌和记录', 'Webhook, tokens and log')),
        enabled && delivery && !delivery.ok ? h('em', null, t('Webhook 投递失败', 'Webhook failed')) : null,
        h(Icon, { name: 'chev', size: 14 }))));
  }

  /* ---------- page ---------- */

  const Section = ({ title, children }) => h('section', { className: 'op-section' }, h('h2', null, title), h('div', null, children));

  function Fold({ title, value, children }) {
    const [open, setOpen] = useState(false);
    return h('div', { className: 'op-fold' },
      h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) },
        h(Icon, { name: 'chev', size: 13 }), title, value ? h('small', null, value) : null),
      open ? h('div', null, children) : null);
  }

  function Connect() {
    const { status } = useOperator();
    const [picked, setPicked] = useState('stdio');
    const [copied, copy] = useCopy();
    const ways = connections();
    const way = ways.find((entry) => entry.id === picked);
    const places = [
      ['HTTP MCP', status?.mcp_http_url],
      ['RPC', status?.rpc_url],
      [t('事件流', 'Events'), status?.events_url],
      [t('发现文件', 'Discovery file'), status?.endpoint_file],
      [t('工作台发现文件', 'Workstation file'), status?.state_endpoint_file],
      [t('凭据文件', 'Credentials'), status?.credentials_file],
      [t('Bot 手册', 'Bot guide'), status?.skill_path],
    ].filter(([, value]) => value);
    const button = (id, label, produce, primary) => h(ui.Button, {
      small: true, icon: copied === id ? 'check' : 'copy', variant: primary ? undefined : 'quiet', disabled: !status, onClick: () => copy(id, produce),
    }, label);
    return h(Section, { title: t('接入', 'Connect') },
      h(ui.Tabs, { label: t('接入方式', 'Connection'), value: picked, onChange: setPicked, items: ways.map(({ id, name }) => ({ id, label: name })) }),
      h('pre', { className: 'op-code' }, way.preview(status)),
      h('div', { className: 'op-line' },
        h('p', null, way.note),
        picked === 'cli' ? button('prompt', t('复制引导词', 'Copy prompt'), () => botPrompt(status)) : null,
        button(picked, t('复制', 'Copy'), () => way.produce(status), true)),
      places.length ? h(Fold, { title: t('端点和文件位置', 'Endpoints and files') }, places.map(([name, value]) => h(CopyRow, {
        key: name, name, brief: value, mono: true, title: value, done: copied === name, onClick: () => copy(name, () => value),
      }))) : null);
  }

  function Webhook() {
    const { status, draft, dirty } = useOperator();
    const [busy, act] = useAction();
    const saved = status?.webhook ?? {};
    const form = draft ?? draftOf(saved);
    const edit = (change) => update({ draft: { ...form, ...change }, dirty: true });
    const save = () => call('configure_webhook', {
      enabled: form.enabled,
      url: form.url.trim(),
      events: form.events,
      auth_header_name: form.headerName.trim(),
      ...(form.secret.trim() ? { secret: form.secret.trim() } : form.clearSecret ? { clear_secret: true } : {}),
      ...(form.headerValue.trim() ? { auth_header_value: form.headerValue.trim() } : form.clearHeader ? { clear_auth_header_value: true } : {}),
    }, true);
    const toggle = () => {
      const enabled = !form.enabled;
      // Without an address there is nothing to switch on yet: this only opens the form.
      if (!saved.url && !saved.enabled) return edit({ enabled });
      return act('toggle', async () => {
        await call('configure_webhook', { enabled });
        update({ draft: { ...state.draft, enabled } });
      });
    };
    const test = () => act('test', async () => {
      if (dirty) await save();
      const result = await call('test_webhook');
      if (result.ok) cn.toast(t('测试已送达', 'Test delivered'), 'ok');
      else cn.toast(t(`测试没有送达：${result.error ?? `HTTP ${result.status_code}`}`, `Test not delivered: ${result.error ?? `HTTP ${result.status_code}`}`), 'bad');
    });
    const secret = ({ value, clear, stored, placeholder, label }) => h(Fragment, null,
      h('input', {
        className: 'input', type: 'password', autoComplete: 'new-password', 'aria-label': label, value: form[value],
        placeholder: form[clear] ? t('保存后清除', 'Cleared when you save') : stored ? t('已保存，留空则不变', 'Saved. Leave empty to keep it') : placeholder,
        onChange: (event) => edit({ [value]: event.target.value, [clear]: false }),
      }),
      stored ? h(ui.Button, { variant: 'quiet', onClick: () => edit({ [value]: '', [clear]: !form[clear] }) }, form[clear] ? t('撤销', 'Undo') : t('清除', 'Clear')) : null);
    const guards = [saved.has_secret ? t('签名密钥', 'signing secret') : null, saved.has_auth_header_value ? t('认证头', 'auth header') : null].filter(Boolean);
    const delivery = saved.last_delivery;
    return h(Section, { title: 'Webhook' },
      h('div', { className: 'op-line' },
        h('p', null, t('会话结束、有提问或审批时，主动通知你的 Bot。', 'Tells your bot when a turn ends or something needs an answer.')),
        h(Switch, { on: form.enabled, label: 'Webhook', disabled: !status || busy !== null, onClick: toggle })),
      form.enabled ? h('form', { className: 'op-form', onSubmit: (event) => { event.preventDefault(); void act('save', save); } },
        h(ui.Field, { label: t('接收地址', 'Address') }, h('input', {
          className: 'input', type: 'url', required: true, autoComplete: 'off', spellCheck: false, value: form.url,
          placeholder: 'http://127.0.0.1:8788/hooks/crossnode', onChange: (event) => edit({ url: event.target.value }),
        })),
        h(ui.Field, { group: true, label: t('什么时候通知', 'Notify when') }, h('div', { className: 'op-events' }, EVENTS.map(([id]) => h('label', { key: id, className: 'check', title: id },
          h('input', { type: 'checkbox', checked: form.events.includes(id),
            onChange: (event) => edit({ events: EVENT_IDS.filter((other) => (other === id ? event.target.checked : form.events.includes(other))) }) }),
          eventName(id))))),
        h(Fold, { title: t('签名和认证', 'Signature and auth'), value: guards.length ? t(`已设${guards.join('、')}`, `${guards.join(', ')} set`) : t('未设置', 'Not set') },
          h(ui.Field, { group: true, label: t('签名密钥', 'Signing secret'), hint: t('用来生成 X-Crossnode-Signature 请求头', 'Used for the X-Crossnode-Signature header') },
            h('div', { className: 'op-inputs' }, secret({ value: 'secret', clear: 'clearSecret', stored: saved.has_secret, placeholder: t('可选', 'Optional'), label: t('签名密钥', 'Signing secret') }))),
          h(ui.Field, { group: true, label: t('认证请求头', 'Auth header') }, h('div', { className: 'op-inputs' },
            h('input', { className: 'input op-header', autoComplete: 'off', spellCheck: false, 'aria-label': t('请求头名称', 'Header name'), value: form.headerName,
              placeholder: 'Authorization', onChange: (event) => edit({ headerName: event.target.value }) }),
            secret({ value: 'headerValue', clear: 'clearHeader', stored: saved.has_auth_header_value, placeholder: 'Bearer …', label: t('请求头的值', 'Header value') })))),
        h('div', { className: 'op-line' },
          h('p', { title: delivery ? stamp(delivery.sent_at) : undefined }, delivery ? h(Fragment, null,
            [t('最近一次', 'Last'), eventName(delivery.event_kind), ago(delivery.sent_at), ''].join(' · '),
            delivery.ok ? t('已送达', 'delivered') : h('em', null, delivery.error || `HTTP ${delivery.status_code}`)) : null),
          dirty ? h(ui.Button, { small: true, variant: 'quiet', onClick: () => update({ draft: draftOf(saved), dirty: false }) }, t('放弃', 'Discard')) : null,
          h(ui.Button, { small: true, busy: busy === 'test', disabled: !form.url.trim() || busy !== null, onClick: test }, dirty ? t('保存并测试', 'Save and test') : t('测试', 'Test')),
          dirty ? h(ui.Button, { small: true, type: 'submit', variant: 'primary', busy: busy === 'save', disabled: busy !== null }, t('保存', 'Save')) : null)) : null);
  }

  function Tokens() {
    const { status, plain } = useOperator();
    const [name, setName] = useState('');
    const [busy, act] = useAction();
    const [copied, copy] = useCopy();
    const tokens = status?.tokens ?? [];
    const local = tokens.find((token) => token.is_default_local);
    const reveal = (id, token) => update({ plain: { ...state.plain, [id]: token } });
    const hide = (id) => { const { [id]: gone, ...rest } = state.plain; update({ plain: rest }); };
    const replace = () => act('local', async () => {
      const result = await call('rotate_local_token');
      if (result.token) reveal(result.status.default_token.id, result.token);
    });
    const create = (event) => {
      event.preventDefault();
      void act('create', async () => {
        const result = await call('create_token', { name: name.trim() });
        reveal(result.id, result.token);
        setName('');
      });
    };
    return h(Section, { title: t('令牌', 'Tokens') },
      h('ul', { className: 'op-tokens' },
        status && !local ? h('li', null, h('div', { className: 'op-line' }, h('p', null, t('没有可用的本机令牌', 'There is no local token')),
          h(ui.Button, { small: true, variant: 'quiet', busy: busy === 'local', onClick: replace }, t('生成', 'Create')))) : null,
        tokens.map((token) => h('li', { key: token.id },
          h('div', { className: 'op-line' },
            h('p', null, h('b', null, token === local ? t('本机', 'This computer') : token.name), h('span', { className: 'mono' }, `${token.prefix}…`)),
            h('small', { title: t(`创建于 ${stamp(token.created_at)}`, `Created ${stamp(token.created_at)}`) },
              token.last_used_at ? t(`${ago(token.last_used_at)}用过`, `used ${ago(token.last_used_at)}`) : t('没用过', 'never used')),
            token === local
              ? h(ui.Button, { small: true, variant: 'quiet', busy: busy === 'local', disabled: busy !== null, onClick: replace,
                title: t('stdio MCP 和命令行会自动换用新令牌，HTTP MCP 要重新复制配置', 'stdio MCP and the CLI pick up the new token. HTTP MCP needs its config copied again') }, t('更换', 'Replace'))
              : h(ui.Button, { small: true, variant: 'quiet', busy: busy === token.id, disabled: busy !== null, onClick: () => act(token.id, () => call('revoke_token', { id: token.id })) }, t('吊销', 'Revoke'))),
          plain[token.id] ? h('div', { className: 'op-plain', role: 'status' },
            h('code', null, plain[token.id]),
            h('div', { className: 'op-line' },
              h('p', null, token === local ? t('HTTP MCP 的配置要换成这个令牌。', 'HTTP MCP configs need this token.') : t('只显示这一次，请先复制。', 'Shown only once. Copy it now.')),
              h(ui.Button, { small: true, variant: 'quiet', onClick: () => hide(token.id) }, t('隐藏', 'Hide')),
              h(ui.Button, { small: true, icon: copied === token.id ? 'check' : 'copy', onClick: () => copy(token.id, () => plain[token.id]) }, t('复制', 'Copy')))) : null))),
      h('form', { className: 'op-inputs', onSubmit: create },
        h('input', { className: 'input', value: name, disabled: !status, autoComplete: 'off', 'aria-label': t('新令牌的名称', 'Name of the new token'),
          placeholder: t('给另一个 Bot 单独发一个令牌，先起个名字', 'Name a separate token for another bot'), onChange: (event) => setName(event.target.value) }),
        h(ui.Button, { type: 'submit', busy: busy === 'create', disabled: !name.trim() || busy !== null }, t('新建', 'Create'))));
  }

  const SHORT = 8;
  function History() {
    const { status } = useOperator();
    const [all, setAll] = useState(false);
    const [busy, act] = useAction();
    const entries = status?.recent_activity ?? [];
    return h(Section, { title: t('记录', 'Log') },
      h('div', { className: 'op-line' },
        h('p', null, entries.length ? t('外部做过的修改，最多保留 200 条。', 'Changes made from outside, the latest 200.') : t('还没有外部修改。只读查询不会记在这里。', 'No changes from outside yet. Read-only queries are not listed.')),
        entries.length ? h(ui.Button, { small: true, variant: 'quiet', busy: busy === 'clear', onClick: () => act('clear', () => call('clear_activity')) }, t('清空', 'Clear')) : null),
      entries.length ? h(Log, { entries: all ? entries : entries.slice(0, SHORT), page: true, local: status.default_token?.name }) : null,
      entries.length > SHORT ? h(ui.Button, { small: true, variant: 'quiet', className: 'op-all', onClick: () => setAll(!all) },
        all ? t('收起', 'Show fewer') : t(`显示全部 ${entries.length} 条`, `Show all ${entries.length}`)) : null);
  }

  function Page() {
    useLive();
    return h('div', { className: 'page op-page' },
      h('header', { className: 'page-head' }, h('div', { className: 'titles' },
        h('h1', { className: 'h1' }, t('外部接管', 'Operator bridge')),
        h('p', { className: 'lede' }, t('让本机的 Grok Bot 等智能体通过 MCP 或命令行操作 Crossnode。', 'Lets Grok Bot and other agents on this computer drive Crossnode over MCP or the command line.')))),
      h('div', { className: 'op-body' }, h(Bridge, { page: true }), h(Connect), h(Webhook), h(Tokens), h(History)));
  }

  cn.addTitlebarItem({ id: 'main', title: t('外部接管', 'Operator bridge'), icon: 'share', width: 340, render: Popover });
  cn.addPage({ id: 'console', title: t('外部接管', 'Operator bridge'), icon: 'share', render: Page });
}
