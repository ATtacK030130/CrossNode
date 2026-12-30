import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fail, publicError } from '../contracts/src/index.ts';
import { requestErrorOutcome } from '../contracts/src/request-outcome.ts';
import type { Backend } from '../coordinator/src/backend.ts';
import { type Procedure, procedures } from '../coordinator/src/contracts.ts';
import {
  idleSeconds,
  MobileAccess,
  type MobileDevice,
  type MobileConfig,
} from '../coordinator/src/mobile-access.ts';
import { MobileRelay, relayUrl } from '../coordinator/src/mobile-relay.ts';
import type { ProtectedArchive } from '../platform/src/protected-pack.ts';
import type { BetaActivationGate } from './beta-activation-gate.ts';

const cookie = 'crossnode_mobile_session';
const reads = new Set<string>([
  'operator.status',
  'projects.list',
  'projects.open',
  'workspaces.policy.get',
  'conversations.list',
  'conversations.get',
  'conversations.messages',
  'conversations.changes_summary',
  'conversations.changes_detail',
  'sessions.events',
  'pending.summary',
  'questions.list',
]);
const assets = new Map([
  ['', ['mobile.html', 'text/html']],
  ['mobile.html', ['mobile.html', 'text/html']],
  ['mobile.js', ['mobile.js', 'text/javascript']],
  ['mobile.css', ['mobile.css', 'text/css']],
  ['manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
]);
function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
function validOrigin(req: IncomingMessage) {
  try {
    return req.headers.origin === undefined || new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}
type Options = {
  stateDir: string;
  assetsRoot: string;
  protectedArchive?: Pick<ProtectedArchive, 'readEntry' | 'readText'>;
  activationGate?: Pick<BetaActivationGate, 'isUnlocked'>;
};
type ConfigInput = ReturnType<(typeof procedures)['mobile.configure']['parse']>;

export class MobileGateway {
  private backend: Backend;
  private options: Options;
  private store?: MobileAccess;
  private server?: Server;
  private port = 0;
  private relay?: MobileRelay;
  private streams = new Map<() => void, string>();
  private closed = false;
  private startupError = '';

  constructor(backend: Backend, options: Options) {
    this.backend = backend;
    this.options = options;
  }

  private get access() {
    return (this.store ??= new MobileAccess(this.options.stateDir));
  }

  async restore() {
    if (!existsSync(path.join(this.options.stateDir, 'mobile', 'mobile-access.sqlite'))) return;
    try {
      if (this.access.config.enabled) await this.enable();
    } catch (error) {
      this.startupError = '手机访问未启动，请检查配置后重试。' + (error as Error).message;
    }
  }

  status() {
    const config = this.access.config;
    const running = !!this.port;
    return {
      config,
      ...(this.relay?.status ?? {
        state: this.startupError ? 'error' : running ? 'running' : 'disabled',
        url: running ? `http://127.0.0.1:${this.port}/${config.prefix}/` : '',
        message: this.startupError || (running ? '本机入口已开启' : '手机访问已关闭'),
        check: '',
      }),
    };
  }

  private validate(config: MobileConfig) {
    if (config.mode === 'local_only') return;
    if (!config.node_id) fail('INVALID_REQUEST', '手机访问未启用，请选择 SSH 节点或切换到仅本机。');
    const node = this.backend.nodes.config(config.node_id);
    relayUrl(config, node.host);
    if (config.mode === 'relay_https' && (!config.tls_cert_path || !config.tls_key_path))
      fail('INVALID_REQUEST', '配置未生效，请填写服务器上的证书和私钥路径。');
  }

  async configure(input: ConfigInput) {
    const prev = this.access.config;
    const next = { ...prev, ...input };
    if (JSON.stringify(prev) === JSON.stringify(next)) return this.status();
    if (prev.enabled) this.validate(next);
    if (this.server) await this.stop();
    this.access.save(next);
    return next.enabled ? this.enable() : this.status();
  }

  async enable() {
    if (this.closed) fail('BUSY', '电脑端正在退出，请重启后启用。');
    if (this.server && this.status().state !== 'error') return this.status();
    if (this.server) await this.stop();
    const config = { ...this.access.config, enabled: true };
    this.validate(config);
    const server = (this.server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      void this.handle(req, res).catch((error) => {
        const safe = publicError(error);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const status = safe.code === 'AUTH_REQUIRED' ? 401 : safe.code === 'SCOPE_DENIED' ? 403 : 400;
        json(res, status, { ...safe, outcome: requestErrorOutcome(error) });
      });
    }));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string' || this.closed)
        fail('BUSY', '本机手机入口未能启动，请重新启用。');
      this.port = address.port;
      this.backend.taskBrowsers.protectedLoopbackPorts.add(this.port);
      this.access.save(config);
      this.startupError = '';
      if (config.mode !== 'local_only') {
        this.relay = new MobileRelay();
        this.relay.start(this.backend.nodes, config, this.port);
      }
      return this.status();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async disable() {
    this.access.save({ ...this.access.config, enabled: false });
    await this.stop();
    this.startupError = '';
    return this.status();
  }

  pair(input: Parameters<MobileAccess['pair']>[1]) {
    const { url } = this.status();
    if (!url) fail('BUSY', '配对码未生成，请先启用手机访问并等待连接成功。');
    return this.access.pair(url, input);
  }
  devices() {
    return this.access.list();
  }
  revoke(id: string) {
    this.access.revoke(id);
    for (const [close, device] of this.streams) if (device === id) close();
    return { id, revoked: true };
  }

  private async stop() {
    this.store?.clearPairs();
    for (const close of this.streams.keys()) close();
    const server = this.server,
      relay = this.relay;
    this.server = undefined;
    this.relay = undefined;
    if (this.port) this.backend.taskBrowsers.protectedLoopbackPorts.delete(this.port);
    this.port = 0;
    const stopped = server && new Promise<void>((resolve) => server.close(() => resolve()));
    server?.closeAllConnections();
    await Promise.all([stopped, relay?.close()]);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.stop();
    this.store?.close();
  }

  private session(res: ServerResponse, token: string, secure: boolean) {
    res.setHeader(
      'Set-Cookie',
      `${cookie}=${token}; Path=/${this.access.config.prefix}/; HttpOnly; SameSite=Strict; Max-Age=${idleSeconds}` +
        (secure ? '; Secure' : ''),
    );
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (this.options.activationGate && !this.options.activationGate.isUnlocked())
      return json(res, 403, { message: '请先在电脑端激活 Crossnode' });
    const url = new URL(req.url!, 'http://localhost');
    const prefix = '/' + this.access.config.prefix + '/';
    if (url.pathname === prefix.slice(0, -1)) {
      res.writeHead(302, { Location: prefix + url.search });
      return res.end();
    }
    const route = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : null;
    const asset = route !== null && assets.get(route);
    if (req.method === 'GET' && asset) {
      const [file, type] = asset,
        archive = this.options.protectedArchive;
      const key = 'workbench/mobile/' + file;
      const bytes = archive
        ? file.endsWith('.html')
          ? await archive.readText(key)
          : await archive.readEntry(key)
        : await readFile(path.join(this.options.assetsRoot, 'mobile', file));
      res.writeHead(200, { 'Content-Type': type === 'image/png' ? type : type + '; charset=utf-8', 'Referrer-Policy': 'no-referrer' });
      return res.end(bytes);
    }
    if (route === 'healthz' && req.method === 'GET') return res.end('ok');
    if (!route?.startsWith('api/'))
      return json(res, 404, { message: '请在电脑端 Crossnode › 手机访问 扫码打开' });
    const method = route.slice(4);
    const secure = req.headers['x-forwarded-proto'] === 'https';
    const token = req.headers.cookie
      ?.split(/;\s*/)
      .find((v) => v.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
    const redeem = method === 'pair/redeem';
    if (!redeem && !token)
      return json(res, 401, { message: '尚未配对，请在电脑端生成配对码。', outcome: 'rejected' });
    let p: Record<string, unknown> = {};
    if (req.method === 'POST') {
      if (
        !validOrigin(req) ||
        req.headers['x-crossnode-mobile'] !== '1' ||
        req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
      )
        return json(res, 403, { message: '请求未执行，请从手机访问页面重新提交。', outcome: 'rejected' });
      // Text-only POSTs fit well within 2 MiB even with JSON escaping. Bound
      // accumulated bytes independently of Content-Length for chunked requests.
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) {
          req.resume();
          return json(res, 413, { message: '请求未执行，内容超过 2 MiB，请分开发送。', outcome: 'rejected' });
        }
        chunks.push(chunk);
      }
      try {
        p = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return json(res, 400, { message: '请求格式有误，请刷新后重试。', outcome: 'rejected' });
      }
      if (!p || Array.isArray(p) || typeof p !== 'object')
        return json(res, 400, { message: '请提交 JSON 对象。', outcome: 'rejected' });
      if (redeem) {
        const pair = this.access.redeem(
          String(p.token ?? p.code ?? '').trim(),
          req.headers['user-agent'] ?? '',
        );
        this.session(res, pair.session, secure);
        return json(res, 200, pair.device);
      }
    }
    const device = token && this.access.authenticate(token);
    if (!device)
      return json(res, 401, {
        message: '设备尚未配对或授权已失效，请在电脑端重新配对。',
        outcome: 'rejected',
      });
    this.session(res, token!, secure);
    if (method === 'session' && req.method === 'GET') return json(res, 200, device);
    if (method === 'events' && req.method === 'GET')
      return this.events(res, device, url.searchParams.get('project_id'));
    if (req.method !== 'POST') return json(res, 404, { message: '请从手机页面打开此功能。' });
    if (!reads.has(method) && device.scope !== 'operate')
      return json(res, 403, {
        message: '此设备为仅查看，请在电脑端操作或重新配对为可操作。',
        outcome: 'rejected',
      });
    return json(res, 200, await this.invoke(method, p));
  }

  private events(res: ServerResponse, device: MobileDevice, project: string | null) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const close = () => {
      clearInterval(timer);
      this.streams.delete(close);
      if (!res.destroyed && !res.writableEnded) res.end();
    };
    let last = '',
      heartbeat = 0;
    const tick = () => {
      if (
        Date.now() - device.last_seen_at >= idleSeconds * 1000 ||
        this.options.activationGate?.isUnlocked() === false
      )
        return close();
      try {
        const system = this.backend.eventState({ source: 'system' }).last_sequence;
        const seq =
          project && this.backend.hosts.has(project)
            ? this.backend.eventState({ source: 'project', project_id: project }).last_sequence
            : '';
        const current = system + '/' + seq;
        if (last && last !== current) res.write('event: changed\ndata: {}\n\n');
        else if (++heartbeat % 20 === 0) res.write(': ping\n\n');
        last = current;
      } catch {
        close();
      }
    };
    const timer = setInterval(tick, 700).unref();
    this.streams.set(close, device.id);
    res.once('close', close);
    tick();
  }

  private async invoke(method: string, p: Record<string, unknown>) {
    const { conversation_id, id, idempotency_key, expected_revision, text, project_id, question_id } = p;
    const call = async (name: Procedure, params: Record<string, unknown>, key?: unknown) => {
      const result = await this.backend.invoke({
        api_version: '1',
        request_id: key ?? randomUUID(),
        method: name,
        params,
      });
      return (result as { data: unknown }).data;
    };
    if (method === 'operator.status') {
      return { enabled: this.backend.operator.status().enabled };
    }
    if (reads.has(method)) return call(method as Procedure, p);
    switch (method) {
      case 'operator.set_enabled': {
        if (typeof p.enabled !== 'boolean')
          fail('INVALID_REQUEST', '请指定 enabled 布尔值。');
        const status = p.enabled
          ? this.backend.operator.enable()
          : this.backend.operator.disable();
        return { enabled: status.enabled };
      }
      case 'conversations.send':
        return call(
          method,
          { conversation_id, id, idempotency_key, expected_revision, text },
          idempotency_key,
        );
      case 'conversations.interject': {
        const current = this.backend.conversations.get(String(conversation_id));
        // An accepted interjection can advance the conversation revision before a phone retries.
        const prior = this.backend.db
          .prepare(
            'SELECT id FROM conversation_interjections WHERE conversation_id=? AND id=? AND key=? AND text=?',
          )
          .get(current.id, String(id), String(idempotency_key), String(text).trim());
        if (prior) return this.backend.conversations.interjections.get({ conversation_id, id });
        return call(
          method,
          {
            conversation_id,
            id,
            idempotency_key,
            text,
            mode: p.mode ?? 'auto',
            expected_revision: current.revision,
          },
          idempotency_key,
        );
      }
      case 'conversations.cancel':
      case 'conversations.mark_read':
        return call(method, { conversation_id });
      case 'questions.answer':
        return call(method, { project_id, question_id, answers: p.answer }, idempotency_key);
      case 'conversations.create': {
        const previous = this.backend.db
          .prepare(
            `SELECT c.agent_profile_id FROM conversations c
          JOIN agent_profiles a ON a.id=c.agent_profile_id
          WHERE c.project_id=? AND c.deleted_at IS NULL AND c.sidecar_of IS NULL
            AND a.archived_at IS NULL AND a.deleted_at IS NULL
          ORDER BY COALESCE((SELECT MAX(created_at) FROM conversation_turns WHERE conversation_id=c.id),c.created_at) DESC LIMIT 1`,
          )
          .get(String(project_id));
        const profile = previous && this.backend.agentProfiles.get(String(previous.agent_profile_id));
        if (!profile) fail('NOT_FOUND', '尚未新建会话，请先在电脑端为这个项目选择 Agent 并新建一次会话。');
        const title = typeof p.title === 'string' ? p.title.trim() : '';
        if (title)
          procedures['conversations.update'].parse({
            conversation_id: 'mobile',
            expected_revision: 1,
            title,
          });
        let defaultLocation: 'primary' | 'new_worktree' = 'primary';
        try {
          if (
            this.backend.workspaces.policyGet(String(project_id)).default_work_location ===
            'new_worktree'
          ) {
            defaultLocation = 'new_worktree';
          }
        } catch {
          defaultLocation = 'primary';
        }
        const requestedKind =
          p.work_location && typeof p.work_location === 'object' && 'kind' in p.work_location
            ? (p.work_location as { kind?: unknown }).kind
            : undefined;
        const workLocationKind: 'primary' | 'new_worktree' =
          defaultLocation === 'new_worktree' && requestedKind !== 'primary'
            ? 'new_worktree'
            : 'primary';
        const created = (await call(method, {
          id: 'chat-' + randomUUID().replaceAll('-', '').slice(0, 16),
          project_id,
          agent_profile_id: profile.id,
          expected_profile_revision: profile.revision,
          work_location: { kind: workLocationKind },
        })) as { id: string; revision: number };
        return title
          ? call('conversations.update', {
              conversation_id: created.id,
              expected_revision: created.revision,
              title,
            })
          : created;
      }
      default:
        fail('SCOPE_DENIED', '本次未执行，此功能需要在电脑端处理。');
    }
  }
}
