import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from '../../contracts/src/index.ts';
import { shellQuote, type Nodes, type NodeConfig } from './nodes.ts';
import { knownHostRevoked } from './ssh-host-identity.ts';
import { asUser, onboardingCommand } from './onboarding-remote.ts';
import { installNodeOnServer, resolveNodeReleaseOnServer } from './remote-node-installer.ts';
import type { MobileConfig } from './mobile-access.ts';
import { mobileRelayScript } from './mobile-relay-script.ts';

export function relayUrl(config: MobileConfig, serverHost: string) {
  const reverse = config.mode === 'relay_reverse_proxy';
  const scheme = config.mode === 'relay_http' ? 'http' : 'https';
  const host = config.public_host || serverHost;
  const address =
    host.includes(':') && !host.includes('/') && host.split(':').length > 2 && !host.startsWith('[')
      ? '[' + host + ']'
      : host;
  try {
    const url = new URL(/^https?:\/\//i.test(address) ? address : scheme + '://' + address);
    if (!reverse) {
      url.protocol = scheme + ':';
      url.port = String(config.listen_port);
    }
    return url.origin + '/' + config.prefix + '/';
  } catch {
    fail('INVALID_REQUEST', '手机访问尚未启用，请核对公开域名或 IP 地址后重试。');
  }
}

async function ensureRelay(nodes: Nodes, node: NodeConfig, config: MobileConfig, signal: AbortSignal) {
  const { id, username, execution_user: executionUser } = node;
  const run = (script: string) =>
    onboardingCommand(nodes, id, asUser(username, executionUser, script), signal);
  const info = await run(`set -eu
umask 077
mkdir -p "$HOME/.crossnode/mobile-relay/node/bin"
cd "$HOME/.crossnode/mobile-relay"
pwd
uname -m
for bin in ${shellQuote(node.remote_node)} "$(command -v node || true)" "$PWD/node/bin/node"; do
  if [ -x "$bin" ] && "$bin" -e 'process.exit(Number(process.versions.node.split(".")[0])>=18?0:1)' 2>/dev/null; then
    echo "$bin"; break
  fi
done`);
  const [root, arch, found] = info.trim().split(/\r?\n/);
  const bin = found || root + '/node/bin/node';
  if (!found) {
    const architecture = arch === 'x86_64' ? 'x64' : arch === 'aarch64' || arch === 'arm64' ? 'arm64' : null;
    if (!architecture)
      fail('INVALID_CONFIG', '未找到兼容的 Node.js，请在服务器安装 Node.js 18 或更高版本后重试。');
    const options = { nodes, id, username, executionUser, signal };
    try {
      const release = await resolveNodeReleaseOnServer({ ...options, architecture });
      if (!(await installNodeOnServer({ ...options, root, release }))) throw Error('下载或校验失败');
    } catch (error) {
      signal.throwIfAborted();
      fail(
        'NODE_DOWNLOAD_FAILED',
        '服务器没有可用的 Node.js，中转安装失败。请检查 curl 或 wget、tar、gzip、sha256sum 和 nodejs.org 连接，或手动安装 Node.js 18 以上版本。' +
          (error as Error).message,
      );
    }
  }
  const { mode, listen_port, prefix, tls_cert_path, tls_key_path } = config;
  const json = JSON.stringify({ mode, listen_port, prefix, tls_cert_path, tls_key_path });
  const hash = createHash('sha256').update(mobileRelayScript).update(json).digest('hex');
  // Check process ownership as well as PID: it may have been recycled after a reboot.
  const started = await run(`set -eu
umask 077
cd ${shellQuote(root)}
pid=$(cat relay.pid 2>/dev/null || true)
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && grep -qF "$PWD/relay.cjs" "/proc/$pid/cmdline" 2>/dev/null; then
  if [ "$(cat relay.hash 2>/dev/null || true)" = ${hash} ]; then echo ready; exit 0; fi
  kill "$pid"
fi
rm -f relay.pid relay.hash upstream
printf '%s' ${shellQuote(mobileRelayScript)} > relay.cjs
printf '%s' ${shellQuote(json)} > config.json
setsid nohup ${shellQuote(bin)} "$PWD/relay.cjs" ${hash} </dev/null >relay.log 2>&1 &
while [ ! -f relay.hash ] && kill -0 "$!" 2>/dev/null; do sleep .1; done
if [ -f relay.hash ]; then echo ready
elif grep -q EADDRINUSE relay.log; then echo occupied
else head -c 400 relay.log; fi`);
  if (started.trim() === 'occupied')
    fail('INVALID_CONFIG', `中转未启动，TCP ${listen_port} 已被占用，请换一个端口后重试。`);
  if (started.trim() !== 'ready')
    fail(
      'INVALID_CONFIG',
      '中转未启动，请检查证书路径、端口权限和 ~/.crossnode/mobile-relay/relay.log。' + started.trim(),
    );
  return { run, root: shellQuote(root), bin: shellQuote(bin) };
}

const stopReasons: Record<string, string> = {
  SSH_AUTH_FAILED: 'SSH 认证被拒，请到节点页更新凭据',
  AUTH_REQUIRED: '请先到节点页连接并保存 SSH 认证',
  SSH_HOST_KEY_MISMATCH: '服务器指纹已变化，请到节点页核实身份',
  SSH_HOST_KEY_REVOKED: '服务器指纹已被 @revoked 撤销，请核实服务器身份',
  HOST_TRUST_CONFIRMATION_REQUIRED: '请先到节点页核实服务器指纹',
  NODE_STOPPED: '节点已手动断开，请到节点页重新连接',
  NOT_FOUND: '找不到该节点，请重新选择 SSH 节点',
  GRANT_REVOKED: '节点授权已撤销，请到节点页检查连接',
};

export class MobileRelay {
  private abort = new AbortController();
  private task?: Promise<void>;
  status = { state: 'connecting', url: '', message: '正在连接服务器', check: '' };

  start(nodes: Nodes, config: MobileConfig, gatewayPort: number) {
    this.task = this.connect(nodes, config, gatewayPort);
  }

  async close() {
    this.abort.abort();
    await this.task;
  }

  private async connect(nodes: Nodes, config: MobileConfig, gatewayPort: number) {
    const { signal } = this.abort;
    let attempt = 0;
    while (!signal.aborted) {
      let tunnel: Awaited<ReturnType<Nodes['forward']>> | undefined;
      try {
        const id = config.node_id;
        const node = nodes.config(id);
        const url = relayUrl(config, node.host);
        if (node.remote_platform === 'windows')
          fail('INVALID_CONFIG', '中转使用 Linux 命令，请选择 Linux SSH 节点。');
        const known = await readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8').catch(() => '');
        if (knownHostRevoked(known, node.host, node.port, node.host_key_sha256))
          fail('SSH_HOST_KEY_REVOKED', '@revoked');
        await nodes.ensureConnected(id, signal);
        this.status.message = '正在部署手机中转服务';
        const remote = await ensureRelay(nodes, node, config, signal);
        this.status.message = '正在建立转发隧道';
        let disconnect!: () => void;
        const lost = new Promise<void>((resolve) => {
          disconnect = resolve;
        });
        tunnel = await nodes
          .forward(id, gatewayPort, 0, { signal, on_disconnect: disconnect })
          .catch((error) => {
            if (error.message === 'Unable to bind to 127.0.0.1:0')
              fail('INVALID_CONFIG', '服务器拒绝建立隧道，请检查 AllowTcpForwarding 或换一台服务器。');
            throw error;
          });
        await remote.run(
          `set -e; cd ${remote.root}; echo ${tunnel.remotePort} > upstream.$$; mv -f upstream.$$ upstream`,
        );
        attempt = 0;
        const status = (this.status = {
          state: 'running',
          url,
          message: '中转与隧道已连接',
          check: '正在检查外网连接',
        });
        void this.check(status, config, remote);
        const done = disconnect;
        signal.addEventListener('abort', done, { once: true });
        if (!signal.aborted) await lost;
        signal.removeEventListener('abort', done);
        if (signal.aborted) return;
        throw Error('SSH 隧道断开');
      } catch (error) {
        if (signal.aborted) return;
        const { code = '', message } = error as NodeJS.ErrnoException;
        const reason = stopReasons[code] || message;
        if (
          stopReasons[code] ||
          ['INVALID_CONFIG', 'INVALID_REQUEST', 'NODE_DOWNLOAD_FAILED'].includes(code)
        ) {
          this.status = {
            state: 'error',
            url: '',
            message: '手机访问未连通，' + reason + '。处理后重新启用。',
            check: '',
          };
          return;
        }
        const seconds = [1, 2, 5, 10, 30][Math.min(attempt++, 4)];
        this.status = {
          state: 'reconnecting',
          url: '',
          message: `${reason}，${seconds} 秒后重连，可停止并检查节点。`,
          check: '',
        };
        await delay(seconds * 1000, undefined, { signal }).catch(() => {});
      } finally {
        await tunnel?.close();
      }
    }
  }

  private async check(
    status: MobileRelay['status'],
    config: MobileConfig,
    remote: Awaited<ReturnType<typeof ensureRelay>>,
  ) {
    try {
      const res = await fetch(status.url + 'healthz', {
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(5000)]),
      });
      if (res.ok && (await res.text()) === 'ok') {
        status.check = '外网自检通过';
        return;
      }
    } catch {
      /* Distinguish an external routing issue from a disconnected relay. */
    }
    const script = `require('node:${config.mode === 'relay_https' ? 'https' : 'http'}').get({hostname:'127.0.0.1',port:${config.listen_port},path:'/${config.prefix}/healthz',rejectUnauthorized:false},res=>process.exit(res.statusCode===200?0:1))`;
    const local = await remote.run(`${remote.bin} -e ${shellQuote(script)}`).then(
      () => true,
      () => false,
    );
    status.check = !local
      ? '中转已启动，暂未验证连通性，请检查服务器日志和隧道。'
      : config.mode === 'relay_reverse_proxy'
        ? '中转已启动，请检查外部反代地址及转发端口。'
        : `中转已启动，外网自检未通过，请检查云安全组和防火墙是否放行 TCP ${config.listen_port}。`;
  }
}
