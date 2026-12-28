import { useMemo, useState } from 'react';
import { mutate, read, type Data, type Params } from './lib-api.ts';
import { href, useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t } from './lib-i18n.ts';
import { mobileQr } from './lib-mobile-qr.ts';
import { examplePaths } from './lib-platform-paths.ts';
import { toast } from './lib-store.ts';
import { Button, Field, ErrorNote, Loading, useAction } from './ui-kit.tsx';
import { useApp } from './view-shell.tsx';
import { Select } from './ui-select.tsx';

export function MobileSettings() {
  const status = useResource('mobile-status', (signal) => read('mobile.status', {}, signal));
  const nodes = useResource('mobile-nodes', (signal) => read('nodes.list', {}, signal));
  const devices = useResource('mobile-devices', (signal) => read('mobile.devices.list', {}, signal));
  const action = useAction();
  const { route } = useApp();
  const [edits, setEdits] = useState<Params<'mobile.configure'>>({});
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'operate' | 'read_only'>('operate');
  const [pair, setPair] = useState<Data<'mobile.pair.create'>>();
  const qr = useMemo(() => pair && mobileQr(pair.url), [pair]);
  const info = status.data;
  const reload = () => {
    status.reload();
    devices.reload();
  };
  useVisiblePoll(reload, info?.config.enabled ? 2500 : 10000);
  if (!info)
    return status.error ? (
      <>
        <ErrorNote error={status.error} />
        <Button onClick={status.reload}>{t('重试', 'Retry')}</Button>
      </>
    ) : (
      <Loading />
    );
  const { enabled, ...saved } = info.config;
  const config = { ...saved, ...edits };
  const relayPlatform =
    nodes.data?.find((node) => node.id === config.node_id)?.remote_platform ?? 'linux';
  const relayPaths = examplePaths(relayPlatform);
  const patch = (change: Params<'mobile.configure'>) => setEdits((old) => ({ ...old, ...change }));
  const apply = () =>
    action.run('apply', async () => {
      await mutate('mobile.configure', config, t('配置手机访问', 'Configure mobile access'));
      await mutate('mobile.enable', {}, t('启用手机访问', 'Enable mobile access'));
      setEdits({});
      setPair(undefined);
      reload();
    });
  const clear = () =>
    action.run('stop', async () => {
      await mutate('mobile.disable', {}, t('停止手机访问', 'Stop mobile access'));
      setPair(undefined);
      reload();
    });
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(t('链接已复制', 'Link copied'), 'ok');
    } catch {
      toast(t('未能访问剪贴板，请手动复制链接', 'Clipboard unavailable. Copy the link manually.'), 'bad');
    }
  };
  const shortOnly = info.config.mode === 'local_only';
  const paired = devices.data?.find((device) => device.id === pair?.device_id);
  return (
    <div className="mobile-settings">
      <section className="settings-card">
        <div className="mobile-settings-title">
          <div>
            <h2 className="h2">{t('手机访问', 'Mobile access')}</h2>
            <p>
              {t(
                '需保持电脑端 Crossnode 运行（可最小化）',
                'Keep Crossnode running on this computer. You can minimize it.',
              )}
            </p>
          </div>
          <div className="mobile-buttons">
            {enabled && (
              <Button busy={action.busy === 'stop'} onClick={clear}>
                {t('停止', 'Stop')}
              </Button>
            )}
            <Button variant="primary" busy={action.busy === 'apply'} onClick={apply}>
              {enabled ? t('应用并连接', 'Apply and connect') : t('启用手机访问', 'Enable mobile access')}
            </Button>
          </div>
        </div>
        <div className="mobile-fields">
          <Field label={t('访问方式', 'Access mode')}>
            <Select
              className="select"
              value={config.mode}
              onChange={(e) => patch({ mode: e.target.value as typeof config.mode })}
            >
              <option value="relay_http">{t('云服务器 · HTTP', 'Server · HTTP')}</option>
              <option value="relay_https">{t('自备证书 · HTTPS', 'Your certificate · HTTPS')}</option>
              <option value="relay_reverse_proxy">{t('外部反向代理', 'External reverse proxy')}</option>
              <option value="local_only">{t('仅本机', 'Local only')}</option>
            </Select>
          </Field>
          {config.mode !== 'local_only' && (
            <>
              <Field
                label={t('SSH 节点', 'SSH node')}
                hint={
                  <a href={href({ ...route, view: 'nodes', item: 'add-ssh' })}>
                    {t('添加 SSH 节点，无需安装 CNS', 'Add SSH node without CNS')}
                  </a>
                }
              >
                <Select
                  className="select"
                  value={config.node_id}
                  onChange={(e) => patch({ node_id: e.target.value })}
                >
                  <option value="">{t('选择服务器', 'Select server')}</option>
                  {nodes.data?.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name} · {node.host}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('公开访问地址', 'Public address')}>
                <input
                  className="input"
                  value={config.public_host}
                  placeholder={
                    config.mode === 'relay_reverse_proxy'
                      ? 'https://example.org'
                      : nodes.data?.find((n) => n.id === config.node_id)?.host ||
                        t('默认使用 SSH 主机', 'SSH host by default')
                  }
                  onChange={(e) => patch({ public_host: e.target.value })}
                />
              </Field>
              <Field label={t('服务器监听端口', 'Server port')}>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={65535}
                  value={config.listen_port || ''}
                  onChange={(e) => patch({ listen_port: Number(e.target.value) })}
                />
              </Field>
              {config.mode === 'relay_https' && (
                <>
                  <Field label={t('服务器证书路径', 'Certificate path on server')}>
                    <input
                      className="input"
                      placeholder={relayPaths.tlsCertFile}
                      value={config.tls_cert_path}
                      onChange={(e) => patch({ tls_cert_path: e.target.value })}
                    />
                  </Field>
                  <Field label={t('服务器私钥路径', 'Key path on server')}>
                    <input
                      className="input"
                      placeholder={relayPaths.tlsKeyFile}
                      value={config.tls_key_path}
                      onChange={(e) => patch({ tls_key_path: e.target.value })}
                    />
                  </Field>
                </>
              )}
            </>
          )}
        </div>
        {config.mode === 'relay_http' && (
          <p className="mobile-note">
            {t(
              '明文传输，公共 Wi-Fi 下会话可能被截获。建议配置证书或使用外部反代。',
              'HTTP traffic may be intercepted on public Wi-Fi. Consider a certificate or an external proxy.',
            )}
          </p>
        )}
        {config.mode === 'relay_reverse_proxy' && (
          <p>
            {t(
              '请将反代指向服务器本机并保留 Host 和 X-Forwarded-Proto。',
              'Proxy to this loopback address, preserving Host and X-Forwarded-Proto.',
            )}{' '}
            127.0.0.1:{config.listen_port}
          </p>
        )}
        {config.mode === 'local_only' && (
          <p>
            {t(
              '本机地址只能在电脑上打开。手机访问可用 Tailscale Serve 转发该地址，保留路径，再输入短码。',
              'This URL opens on the computer. Use Tailscale Serve with the same path and enter the short code on your phone.',
            )}
          </p>
        )}
        <div className="mobile-status" role="status" data-state={info.state}>
          <b>{info.message}</b>
          {info.check && <span>{info.check}</span>}
          {info.url && (
            <div className="mobile-buttons">
              <code>{info.url}</code>
              <Button small icon="copy" onClick={() => copy(info.url)}>
                {t('复制地址', 'Copy address')}
              </Button>
            </div>
          )}
        </div>
        <ErrorNote error={status.error || action.error} />
        {config.mode !== 'local_only' && nodes.error && (
          <>
            <ErrorNote error={nodes.error} />
            <Button onClick={nodes.reload}>{t('刷新节点', 'Reload nodes')}</Button>
          </>
        )}
      </section>
      {info.url && (
        <section className="settings-card">
          <h2 className="h2">{t('配对新设备', 'Pair a device')}</h2>
          <p>
            {t(
              '可操作设备能以会话现有权限驱动 Agent。',
              'Devices with control access use each conversation’s existing permissions.',
            )}
          </p>
          <div className="mobile-fields">
            <Field label={t('设备名', 'Device name')}>
              <input
                className="input"
                placeholder={t('自动识别', 'Automatic')}
                value={name}
                onChange={(e) => {
                  setPair(undefined);
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field label={t('权限', 'Access')}>
              <Select
                className="select"
                value={scope}
                onChange={(e) => {
                  setPair(undefined);
                  setScope(e.target.value as typeof scope);
                }}
              >
                <option value="operate">{t('可操作', 'Control')}</option>
                <option value="read_only">{t('仅查看', 'View only')}</option>
              </Select>
            </Field>
          </div>
          <Button
            variant="primary"
            busy={action.busy === 'pair'}
            onClick={() =>
              action.run('pair', async () =>
                setPair(
                  await mutate('mobile.pair.create', { name, scope }, t('生成配对码', 'Generate code')),
                ),
              )
            }
          >
            {t('生成配对码', 'Generate code')}
          </Button>
          {paired && (
            <p role="status">
              {paired.name} · {t('配对成功', 'Paired')}
            </p>
          )}
          {pair && !paired && Date.now() >= pair.expires_at && (
            <p>{t('配对码已过期，请重新生成。', 'This code expired. Generate a new one.')}</p>
          )}
          {pair && !paired && Date.now() < pair.expires_at && (
            <div className="mobile-pair">
              {qr && (
                <svg
                  role="img"
                  aria-label={t('配对二维码', 'Pairing QR code')}
                  viewBox={`0 0 ${qr.size} ${qr.size}`}
                  shapeRendering="crispEdges"
                >
                  <rect width="100%" height="100%" fill="white" />
                  <path fill="black" d={qr.path} />
                </svg>
              )}
              <div>
                <p>
                  {shortOnly
                    ? t('通过本机反代访问时请输入短码', 'Enter the code through your local proxy')
                    : t('扫码或在手机访问页输入短码', 'Scan or enter this code on the mobile page')}
                </p>
                <strong>
                  {pair.code.slice(0, 4)} {pair.code.slice(4)}
                </strong>
                <p>
                  {t('单次有效，到期时间', 'Single use, expires at')}{' '}
                  {new Date(pair.expires_at).toLocaleTimeString()}
                </p>
                <code>{pair.url}</code>
                <Button icon="copy" onClick={() => copy(pair.url)}>
                  {t('复制配对链接', 'Copy pairing link')}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}
      <section className="settings-card">
        <div className="mobile-settings-title">
          <h2 className="h2">{t('已配对设备', 'Paired devices')}</h2>
          <Button small icon="refresh" onClick={reload}>
            {t('刷新', 'Refresh')}
          </Button>
        </div>
        <ErrorNote error={devices.error} />
        {devices.data?.length === 0 && (
          <p>
            {t(
              '暂无配对设备。启用手机访问后可生成配对码。',
              'Enable mobile access and generate a code to pair your first device.',
            )}
          </p>
        )}
        {devices.data?.map((device) => (
          <div key={device.id} className="mobile-settings-title">
            <div>
              <b>
                {device.name} ·{' '}
                {device.scope === 'operate' ? t('可操作', 'Control') : t('仅查看', 'View only')}
              </b>
              <p>
                {t('最近访问', 'Last seen')} {new Date(device.last_seen_at).toLocaleString()}
              </p>
            </div>
            <Button
              busy={action.busy === device.id}
              onClick={() =>
                action.run(device.id, async () => {
                  await mutate('mobile.devices.revoke', { id: device.id }, t('撤销设备', 'Revoke device'));
                  devices.reload();
                })
              }
            >
              {t('撤销', 'Revoke')}
            </Button>
          </div>
        ))}
      </section>
    </div>
  );
}
