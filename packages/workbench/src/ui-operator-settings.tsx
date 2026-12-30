import { useEffect, useState } from 'react';
import { mutate, read, type Data, type Params } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t, useLocale } from './lib-i18n.ts';
import { toast } from './lib-store.ts';
import { Button, ErrorNote, Field, Loading, Notice, useAction } from './ui-kit.tsx';

type WebhookEventType = NonNullable<Params<'operator.configure'>['webhook_events']>[number];

const WEBHOOK_EVENT_OPTIONS: ReadonlyArray<{
  id: WebhookEventType;
  zh: string;
  en: string;
}> = [
  { id: 'question', zh: '待答提问', en: 'Pending question' },
  { id: 'approval', zh: '外部写审批', en: 'Pending approval' },
  { id: 'turn_finished', zh: '回合完成', en: 'Turn finished' },
  { id: 'turn_failed', zh: '回合失败或中断', en: 'Turn failed or interrupted' },
  { id: 'swarm_attention', zh: 'Swarm 需关注', en: 'Swarm attention' },
  { id: 'usage_limit', zh: '额度限制暂停', en: 'Usage limit pause' },
];

export function OperatorSettings() {
  useLocale();
  const status = useResource('operator-status', (signal) => read('operator.status', {}, signal));
  const tokens = useResource('operator-tokens', (signal) =>
    read('operator.tokens.list', {}, signal),
  );
  const activity = useResource('operator-activity', (signal) =>
    read('operator.activity.list', { limit: 30 }, signal),
  );
  const action = useAction();

  const [tokenName, setTokenName] = useState('');
  const [issuedToken, setIssuedToken] = useState<Data<'operator.tokens.create'> | null>(null);
  const [webhookEdits, setWebhookEdits] = useState<{
    webhook_enabled?: boolean;
    webhook_url?: string;
    webhook_header?: string;
    webhook_events?: WebhookEventType[];
  }>({});
  const [secretInput, setSecretInput] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [testDelivery, setTestDelivery] = useState<Data<'operator.webhook.test'> | null>(null);
  const [savedStatus, setSavedStatus] = useState<Data<'operator.status'> | null>(null);

  useEffect(() => {
    if (status.data) setSavedStatus(null);
  }, [status.data]);

  const info = savedStatus ?? status.data;
  const reloadAll = () => {
    status.reload();
    tokens.reload();
    activity.reload();
  };

  useVisiblePoll(reloadAll, info?.enabled ? 4000 : 10000);

  if (!info) {
    return status.error ? (
      <>
        <ErrorNote error={status.error} />
        <Button onClick={status.reload}>{t('重试', 'Retry')}</Button>
      </>
    ) : (
      <Loading />
    );
  }

  const copyText = async (value: string, labelZh: string, labelEn: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(t(labelZh, labelEn), 'ok');
    } catch {
      toast(
        t('未能访问剪贴板，请手动复制', 'Clipboard unavailable. Copy manually.'),
        'bad',
      );
    }
  };

  const rpcUrl =
    info.rpc_url ||
    (typeof window !== 'undefined' ? `${window.location.origin}/api/v1/rpc` : '');
  const mcpHttpUrl =
    info.mcp_http_url ||
    (typeof window !== 'undefined' ? `${window.location.origin}/api/v1/operator/mcp` : '');

  const buildGrokBotMcpJson = () => {
    const scriptArgs = info.mcp_stdio_script.endsWith('.ts')
      ? ['--experimental-strip-types', info.mcp_stdio_script]
      : [info.mcp_stdio_script];
    const args = info.state_endpoint_file
      ? [...scriptArgs, '--endpoint-file', info.state_endpoint_file]
      : scriptArgs;
    return JSON.stringify(
      {
        mcpServers: {
          'crossnode-operator': {
            command: info.node_command || 'node',
            args,
          },
        },
      },
      null,
      2,
    );
  };

  const buildCliExample = () => {
    const cliScript =
      !info.mcp_stdio_script.endsWith('.ts') && info.bundled_cli_script
        ? info.bundled_cli_script
        : info.cli_script || info.bundled_cli_script;
    const nodeCmd =
      !info.node_command || info.node_command === 'node'
        ? 'node'
        : `"${info.node_command}"`;
    const stripTypesFlag = cliScript.endsWith('.ts') ? ' --experimental-strip-types' : '';
    const endpointFlag = info.state_endpoint_file
      ? ` --endpoint-file "${info.state_endpoint_file}"`
      : '';
    return `${nodeCmd}${stripTypesFlag} "${cliScript}" overview${endpointFlag}`;
  };

  const toggleEnabled = () =>
    action.run('toggle', async () => {
      if (info.enabled) {
        await mutate('operator.disable', {}, t('暂停外部接管', 'Pause operator access'));
      } else {
        await mutate('operator.enable', {}, t('启用外部接管', 'Enable operator access'));
      }
      reloadAll();
    });

  const handleCreateToken = () => {
    const trimmed = tokenName.trim() || 'Grok Bot';
    action.run('create-token', async () => {
      const created = await mutate(
        'operator.tokens.create',
        { name: trimmed },
        t('创建访问令牌', 'Create access token'),
      );
      setIssuedToken(created);
      setTokenName('');
      reloadAll();
    });
  };

  const handleRotateLocal = () =>
    action.run('rotate-local', async () => {
      const rotated = await mutate(
        'operator.tokens.rotate_local',
        {},
        t('轮换默认令牌', 'Rotate default token'),
      );
      setIssuedToken(rotated);
      reloadAll();
    });

  const webhookEnabled = webhookEdits.webhook_enabled ?? info.config.webhook_enabled;
  const webhookUrl = webhookEdits.webhook_url ?? info.config.webhook_url;
  const webhookHeader = webhookEdits.webhook_header ?? info.config.webhook_header;
  const webhookEvents = webhookEdits.webhook_events ?? info.config.webhook_events;

  const hasWebhookDraft =
    Object.keys(webhookEdits).length > 0 || secretInput.length > 0 || clearSecret;

  const buildWebhookConfigurePayload = (): Params<'operator.configure'> => ({
    webhook_enabled: webhookEnabled,
    webhook_url: webhookUrl.trim(),
    webhook_header: webhookHeader.trim() || 'Authorization',
    webhook_events: webhookEvents,
    ...(clearSecret
      ? { clear_webhook_secret: true }
      : secretInput.length > 0
        ? { webhook_secret: secretInput }
        : {}),
  });

  const clearUnchangedWebhookDraft = (
    snapEdits: typeof webhookEdits,
    snapSecret: string,
    snapClear: boolean,
  ) => {
    setWebhookEdits((current) => {
      const next = { ...current };
      if (next.webhook_enabled === snapEdits.webhook_enabled) delete next.webhook_enabled;
      if (next.webhook_url === snapEdits.webhook_url) delete next.webhook_url;
      if (next.webhook_header === snapEdits.webhook_header) delete next.webhook_header;
      if (next.webhook_events === snapEdits.webhook_events) delete next.webhook_events;
      return next;
    });
    setSecretInput((current) => (current === snapSecret ? '' : current));
    setClearSecret((current) => (current === snapClear ? false : current));
  };

  const saveWebhook = () =>
    action.run('save-webhook', async () => {
      const snapEdits = { ...webhookEdits };
      const snapSecret = secretInput;
      const snapClear = clearSecret;
      const updated = await mutate(
        'operator.configure',
        buildWebhookConfigurePayload(),
        t('保存反向唤醒配置', 'Save webhook settings'),
      );
      setSavedStatus(updated);
      clearUnchangedWebhookDraft(snapEdits, snapSecret, snapClear);
      toast(t('Webhook 配置已保存', 'Webhook settings saved'), 'ok');
      status.reload();
    });

  const sendTestWebhook = () =>
    action.run('test-webhook', async () => {
      if (hasWebhookDraft) {
        const snapEdits = { ...webhookEdits };
        const snapSecret = secretInput;
        const snapClear = clearSecret;
        const updated = await mutate(
          'operator.configure',
          buildWebhookConfigurePayload(),
          t('保存反向唤醒配置', 'Save webhook settings'),
        );
        setSavedStatus(updated);
        clearUnchangedWebhookDraft(snapEdits, snapSecret, snapClear);
      }
      const delivery = await mutate(
        'operator.webhook.test',
        {},
        t('测试 Webhook 推送', 'Test webhook delivery'),
      );
      setTestDelivery(delivery);
      status.reload();
      toast(
        delivery.ok
          ? t('测试推送成功', 'Test webhook delivered')
          : t('测试推送未通过，请核对地址与返回码', 'Test webhook failed'),
        delivery.ok ? 'ok' : 'bad',
      );
    });

  const toggleWebhookEvent = (eventId: WebhookEventType) => {
    const exists = webhookEvents.includes(eventId);
    const next = exists
      ? webhookEvents.filter((item) => item !== eventId)
      : [...webhookEvents, eventId];
    setWebhookEdits((prev) => ({ ...prev, webhook_events: next }));
  };

  const latestDelivery =
    testDelivery && info.last_delivery
      ? info.last_delivery.sent_at >= testDelivery.sent_at
        ? info.last_delivery
        : testDelivery
      : (testDelivery ?? info.last_delivery);

  return (
    <div className="mobile-settings">
      {/* 1. Primary status card */}
      <section className="settings-card">
        <div className="mobile-settings-title">
          <div>
            <h2 className="h2">{t('外部接管', 'Operator bridge')}</h2>
            <p>
              {t(
                '允许本机外部助理（如本机 Grok Bot）通过 MCP 或 CLI 全权代操作当前电脑上的 Crossnode。',
                'Allow trusted local tools (such as Grok Bot) to control Crossnode on this machine via MCP or CLI.',
              )}
            </p>
          </div>
          <div className="mobile-buttons">
            <Button small icon="refresh" onClick={reloadAll}>
              {t('刷新', 'Refresh')}
            </Button>
            <Button
              variant={info.enabled ? undefined : 'primary'}
              busy={action.busy === 'toggle'}
              onClick={toggleEnabled}
            >
              {info.enabled ? t('暂停接管', 'Pause access') : t('启用接管', 'Enable access')}
            </Button>
          </div>
        </div>

        <div
          className="mobile-status"
          role="status"
          data-state={info.enabled ? 'running' : 'disabled'}
        >
          <b>
            {info.enabled
              ? t('启用中 · 本机 127.0.0.1 控制桥接已就绪', 'Active · Local 127.0.0.1 bridge ready')
              : t(
                  '已暂停 · 外部 Operator 令牌请求已拦截',
                  'Paused · Operator token requests are blocked',
                )}
          </b>
          <p>
            {t('本机 RPC 地址：', 'Local RPC URL: ')}
            <code>{rpcUrl || '—'}</code>
          </p>
          <p>
            {t('HTTP MCP 地址：', 'HTTP MCP URL: ')}
            <code>{mcpHttpUrl || '—'}</code>
          </p>
          <p>
            {t('自动发现文件：', 'Discovery file: ')}
            <code>{info.endpoint_file}</code>
          </p>
          <p>
            {t('本机凭据文件：', 'Credentials file: ')}
            <code>{info.credentials_file}</code>
          </p>
        </div>

        {info.init_error && (
          <Notice
            tone="bad"
            title={t(
              '本地凭据或发现文件初始化未完成',
              'Local credentials or discovery file initialization incomplete',
            )}
            detail={<span className="mono">{info.init_error}</span>}
            action={
              <Button
                small
                busy={action.busy === 'retry-init'}
                onClick={() =>
                  action.run('retry-init', async () => {
                    await mutate(
                      'operator.enable',
                      {},
                      t('重试初始化外部接管', 'Retry operator bridge initialization'),
                    );
                    reloadAll();
                  })
                }
              >
                {t('重试初始化', 'Retry')}
              </Button>
            }
          >
            {t(
              'Crossnode 已正常启动，但本地状态目录写入受阻。请检查目录权限或安全软件锁文件后点击重试，也可点击下方「轮换默认令牌」重新写入凭据。',
              'Crossnode started normally, but writing to the local state directory failed. Check folder permissions or file locks, then click Retry or rotate the default token below.',
            )}
          </Notice>
        )}

        <div className="mobile-buttons">
          <Button
            icon="copy"
            onClick={() =>
              void copyText(
                buildGrokBotMcpJson(),
                '已复制 Grok Bot MCP 配置（JSON）',
                'Grok Bot MCP JSON copied',
              )
            }
          >
            {t('复制 Grok Bot MCP 配置（JSON）', 'Copy Grok Bot MCP config (JSON)')}
          </Button>
          <Button
            icon="copy"
            onClick={() =>
              void copyText(
                buildCliExample(),
                '已复制 CLI 命令示例',
                'CLI command example copied',
              )
            }
          >
            {t('复制 CLI 命令示例', 'Copy CLI example')}
          </Button>
        </div>

        <ErrorNote error={status.error || action.error} />
      </section>

      {/* 2. Access tokens card */}
      <section className="settings-card">
        <div className="mobile-settings-title">
          <div>
            <h2 className="h2">{t('访问令牌', 'Access tokens')}</h2>
            <p>
              {t(
                '默认桥接令牌保存在受保护的 credentials.operator.json，本机 MCP / CLI 会自动发现并读取。',
                'The default bridge token is saved in credentials.operator.json for zero-config local discovery.',
              )}
            </p>
          </div>
          <Button
            busy={action.busy === 'rotate-local'}
            onClick={handleRotateLocal}
          >
            {t('轮换默认令牌', 'Rotate default token')}
          </Button>
        </div>

        <div className="mobile-fields">
          <Field label={t('新建独立令牌名称', 'New token name')}>
            <input
              className="input"
              placeholder="Grok Bot"
              maxLength={80}
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
            />
          </Field>
        </div>
        <div className="mobile-buttons">
          <Button
            variant="primary"
            busy={action.busy === 'create-token'}
            onClick={handleCreateToken}
          >
            {t('创建独立令牌', 'Create token')}
          </Button>
        </div>

        {issuedToken && (
          <div className="mobile-status" role="status" data-state="running">
            <b>
              {issuedToken.name} ·{' '}
              {t('请立即复制保存（明文仅展示一次）', 'Copy now — shown only once')}
            </b>
            <code>{issuedToken.token}</code>
            <div className="mobile-buttons">
              <Button
                small
                variant="primary"
                icon="copy"
                onClick={() =>
                  void copyText(issuedToken.token, '令牌已复制', 'Token copied')
                }
              >
                {t('复制令牌', 'Copy token')}
              </Button>
              <Button small variant="quiet" onClick={() => setIssuedToken(null)}>
                {t('关闭提示', 'Dismiss')}
              </Button>
            </div>
          </div>
        )}

        <ErrorNote error={tokens.error} />
        {tokens.data?.length === 0 && (
          <p>{t('当前无活跃访问令牌。', 'No active access tokens.')}</p>
        )}
        {tokens.data?.map((item) => (
          <div key={item.id} className="mobile-settings-title">
            <div>
              <b>
                {item.name}
                {item.is_local_default
                  ? ` · ${t('本机默认自动发现', 'Local default')}`
                  : ''}
              </b>
              <p>
                <code>{item.token_prefix}…</code> · {t('调用次数', 'Calls')} {item.request_count}
                {' · '}
                {t('最近调用', 'Last seen')}{' '}
                {item.last_seen_at
                  ? new Date(item.last_seen_at).toLocaleString()
                  : t('尚未使用', 'Never')}
                {item.last_method ? ` · ${item.last_method}` : ''}
              </p>
            </div>
            <Button
              busy={action.busy === `revoke-${item.id}`}
              onClick={() =>
                action.run(`revoke-${item.id}`, async () => {
                  await mutate(
                    'operator.tokens.revoke',
                    { id: item.id },
                    t('吊销令牌', 'Revoke token'),
                  );
                  if (issuedToken?.id === item.id) setIssuedToken(null);
                  reloadAll();
                })
              }
            >
              {t('吊销', 'Revoke')}
            </Button>
          </div>
        ))}
      </section>

      {/* 3. Automation Webhook card */}
      <section className="settings-card">
        <div className="mobile-settings-title">
          <div>
            <h2 className="h2">
              {t('反向唤醒（Automation Webhook）', 'Automation webhook')}
            </h2>
            <p>
              {t(
                '当会话提问、等待外部写审批、回合结束或 Swarm 需关注时，主动 POST 唤醒本机 Grok Bot 或外部网关。',
                'Push HTTP POST notifications when questions, approvals, finished turns, or Swarm events need attention.',
              )}
            </p>
          </div>
          <div className="memory-switch-wrap">
            <span className="memory-switch-label">
              {webhookEnabled ? t('已开启', 'On') : t('已关闭', 'Off')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={webhookEnabled}
              aria-label={t('启用反向唤醒 Webhook', 'Enable automation webhook')}
              className="memory-switch"
              onClick={() =>
                setWebhookEdits((prev) => ({
                  ...prev,
                  webhook_enabled: !webhookEnabled,
                }))
              }
            >
              <span className="memory-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mobile-fields">
          <Field label={t('Webhook URL', 'Webhook URL')}>
            <input
              className="input"
              placeholder="http://127.0.0.1:18789/hooks/crossnode"
              value={webhookUrl}
              onChange={(e) =>
                setWebhookEdits((prev) => ({ ...prev, webhook_url: e.target.value }))
              }
            />
          </Field>
          <Field
            label={t('鉴权 Header 名', 'Auth header name')}
            hint={t(
              '默认 Authorization（无空格密钥自动附加 Bearer），Grok Bot 也可填 X-Webhook-Key 等自定义头。',
              'Defaults to Authorization (adds Bearer automatically), or set a custom header such as X-Webhook-Key.',
            )}
          >
            <input
              className="input"
              placeholder="Authorization"
              value={webhookHeader}
              onChange={(e) =>
                setWebhookEdits((prev) => ({ ...prev, webhook_header: e.target.value }))
              }
            />
          </Field>
          <Field
            label={t('Webhook 密钥（同时生成 X-Crossnode-Signature）', 'Webhook secret')}
            hint={
              info.config.has_webhook_secret && !clearSecret ? (
                <span>
                  {t(
                    `当前已保存密钥（${info.config.webhook_secret_preview}），留空保持不变。`,
                    `Secret saved (${info.config.webhook_secret_preview}). Leave blank to keep.`,
                  )}{' '}
                  <button
                    type="button"
                    className="btn quiet sm"
                    onClick={() => {
                      setSecretInput('');
                      setClearSecret(true);
                    }}
                  >
                    {t('清空已存密钥', 'Clear saved secret')}
                  </button>
                </span>
              ) : clearSecret ? (
                <span>
                  {t('保存后将清空已存密钥。', 'Saved secret will be cleared on save.')}{' '}
                  <button
                    type="button"
                    className="btn quiet sm"
                    onClick={() => setClearSecret(false)}
                  >
                    {t('撤销清空', 'Undo')}
                  </button>
                </span>
              ) : undefined
            }
          >
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder={
                info.config.has_webhook_secret && !clearSecret
                  ? t('已保存密钥，留空保持不变', 'Saved secret — leave blank to keep')
                  : t('可选：填写共享密钥', 'Optional shared secret')
              }
              value={secretInput}
              onChange={(e) => {
                setSecretInput(e.target.value);
                if (clearSecret && e.target.value.length > 0) setClearSecret(false);
              }}
            />
          </Field>
        </div>

        <Field label={t('触发事件', 'Trigger events')} group>
          <div className="mobile-buttons">
            {WEBHOOK_EVENT_OPTIONS.map((opt) => {
              const checked = webhookEvents.includes(opt.id);
              return (
                <label
                  key={opt.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '13px',
                    cursor: 'pointer',
                    padding: '4px 8px',
                    borderRadius: '6px',
                    border: '1px solid var(--line)',
                    background: checked ? 'var(--paper-2)' : 'transparent',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleWebhookEvent(opt.id)}
                  />
                  <span>{t(opt.zh, opt.en)}</span>
                </label>
              );
            })}
          </div>
        </Field>

        <div className="mobile-buttons">
          <Button
            variant="primary"
            busy={action.busy === 'save-webhook'}
            onClick={saveWebhook}
          >
            {t('保存配置', 'Save settings')}
          </Button>
          <Button
            busy={action.busy === 'test-webhook'}
            disabled={!webhookUrl.trim()}
            onClick={sendTestWebhook}
          >
            {t('发送测试推送', 'Send test webhook')}
          </Button>
        </div>

        {latestDelivery && (
          <div
            className="mobile-status"
            role="status"
            data-state={latestDelivery.ok ? 'running' : 'error'}
          >
            <b>
              {latestDelivery.ok
                ? t('最近推送成功', 'Last delivery succeeded')
                : t('最近推送失败', 'Last delivery failed')}
              {latestDelivery.status_code !== null
                ? ` · HTTP ${latestDelivery.status_code}`
                : ''}
              {` · ${latestDelivery.latency_ms} ms`}
            </b>
            <p>
              {new Date(latestDelivery.sent_at).toLocaleString()}
              {latestDelivery.error ? ` · ${latestDelivery.error}` : ''}
            </p>
          </div>
        )}
      </section>

      {/* 4. Recent operator activity card */}
      <section className="settings-card">
        <div className="mobile-settings-title">
          <div>
            <h2 className="h2">{t('近期代操作记录', 'Recent operator activity')}</h2>
            <p>
              {t(
                '记录经由 Operator 令牌执行的写与控制动作（只读查询不计入流水，自动保留最近 200 条）。',
                'Write and control actions performed via Operator tokens (read-only queries are omitted; latest 200 kept).',
              )}
            </p>
          </div>
          <Button small icon="refresh" onClick={() => activity.reload()}>
            {t('刷新', 'Refresh')}
          </Button>
        </div>
        <ErrorNote error={activity.error} />
        {activity.data?.length === 0 && (
          <p>{t('暂无代操作记录。', 'No operator write actions recorded yet.')}</p>
        )}
        {activity.data?.map((entry) => (
          <div key={entry.seq} className="mobile-settings-title">
            <div>
              <b>
                {entry.token_name} · <code>{entry.method}</code>
              </b>
              {entry.summary && <p>{entry.summary}</p>}
            </div>
            <p>{new Date(entry.created_at).toLocaleString()}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
