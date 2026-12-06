/** Real official CLI, isolated home and loopback-only fake MCP/OAuth. No model
 * prompt, user credential, real authorization provider or OS keyring is used.
 * Usage: node tests/fixtures/codex-native-mcp-oauth-probe.ts <codex.exe> [label]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';
import { CodexMcpOAuth } from '../../packages/agent-host/src/codex-mcp-oauth.ts';
import type { NativeMcpOAuthResult } from '../../packages/contracts/src/native-mcp-oauth.ts';

const exe = process.argv[2];
if (!exe) throw new Error('Pass an isolated-test Codex executable.');
const output = await fs.mkdtemp(path.resolve('.scratch/codex-mcp-oauth-phase3/native-'));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, description: string, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error('Fixture timeout: ' + description);
    await delay(20);
  }
}

type Scenario = 'success' | 'denied' | 'timeout' | 'wait-abandoned';
async function run(scenario: Scenario) {
  const cwd = path.join(output, scenario), home = path.join(cwd, 'home');
  await fs.mkdir(home, { recursive: true });
  let base = '', authorizeCount = 0, tokenCount = 0, registrationCount = 0;
  const fake = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, 'http://localhost');
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      let raw = '';
      for await (const part of req) raw += part;
      if (url.pathname === '/.well-known/oauth-protected-resource') {
        json(200, { resource: base + '/mcp', authorization_servers: [base], scopes_supported: ['mcp:test'], bearer_methods_supported: ['header'] });
      } else if (['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'].includes(url.pathname)) {
        json(200, { issuer: base, authorization_endpoint: base + '/authorize', token_endpoint: base + '/token', registration_endpoint: base + '/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'], scopes_supported: ['mcp:test'] });
      } else if (url.pathname === '/register') {
        registrationCount++;
        const params = JSON.parse(raw);
        json(201, { client_id: 'fixture-client', client_id_issued_at: 1, redirect_uris: params.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
      } else if (url.pathname === '/authorize') {
        authorizeCount++;
        const redirect = new URL(url.searchParams.get('redirect_uri')!);
        redirect.searchParams.set('state', url.searchParams.get('state')!);
        if (scenario === 'denied') {
          redirect.searchParams.set('error', 'access_denied');
          redirect.searchParams.set('error_description', 'Fixture user declined authorization.');
        } else {
          redirect.searchParams.set('code', 'isolated-fixture-code');
        }
        res.writeHead(302, { location: redirect.href });
        res.end();
      } else if (url.pathname === '/token') {
        tokenCount++;
        const params = new URLSearchParams(raw);
        assert.equal(params.get('code'), 'isolated-fixture-code');
        json(200, { access_token: 'isolated-fixture-token', token_type: 'Bearer', refresh_token: 'isolated-fixture-refresh', expires_in: 3600, scope: 'mcp:test' });
      } else if (url.pathname === '/mcp') {
        if (req.headers.authorization !== 'Bearer isolated-fixture-token') {
          res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
          res.end();
        } else if (req.method === 'POST') {
          const message = JSON.parse(raw);
          if (message.method === 'initialize') {
            json(200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
          } else if (message.method === 'tools/list') {
            json(200, { jsonrpc: '2.0', id: message.id, result: { tools: [] } });
          } else { res.writeHead(202); res.end(); }
        } else { res.writeHead(405); res.end(); }
      } else { json(404, {}); }
    } catch {
      res.writeHead(500); res.end('Fixture handler failed.');
    }
  });
  await new Promise<void>(resolve => fake.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + (fake.address() as AddressInfo).port;
  const child = spawn(exe, ['app-server', '--listen', 'stdio://',
    '-c', 'model_provider="fixture"',
    '-c', 'model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:9/v1",wire_api="responses",requires_openai_auth=false}',
    '-c', 'mcp_oauth_credentials_store="file"',
    '-c', `mcp_servers.fixture.url="${base}/mcp"`,
  ], { cwd, env: { ...agentEnvironment([]), CODEX_HOME: home }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
  let sequence = 0, buffer = '', stderrBytes = 0;
  const methods: string[] = [], updates: NativeMcpOAuthResult[] = [], callbackOrder: string[] = [];
  const completions: Array<{ name: unknown; same_thread: boolean; has_login_id: boolean; success: unknown }> = [];
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: NodeJS.Timeout }>();
  let helper: CodexMcpOAuth | undefined, sessionId = '', publishedReply: unknown, releaseReply: (() => void) | undefined;
  child.stderr.on('data', bytes => { stderrBytes += bytes.length; });
  child.stdout.on('data', bytes => {
    buffer += bytes;
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) break;
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let message: Record<string, any>;
      try { message = JSON.parse(line); } catch { continue; }
      if (typeof message.id === 'number' && pending.has(message.id)) {
        const request = pending.get(message.id)!;
        clearTimeout(request.timer); pending.delete(message.id);
        if (message.error) request.reject(message.error); else request.resolve(message.result);
      } else {
        if (message.method === 'mcpServer/oauthLogin/completed') {
          const p = message.params;
          completions.push({ name: p.name, same_thread: p.threadId === sessionId, has_login_id: typeof p.loginId === 'string', success: p.success });
        }
        helper?.observe(message);
      }
    }
  });
  const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
  const rpc = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => {
    methods.push(method);
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('Fixture RPC deadline: ' + method)); }, 12000);
    pending.set(id, { resolve, reject, timer }); send({ id, method, params });
  });
  try {
    await rpc('initialize', { clientInfo: { name: 'crossnode_oauth_fixture', version: '1' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    const started = await rpc('thread/start', { model: 'fixture-model', approvalPolicy: 'on-request', sandbox: 'read-only' });
    sessionId = started.thread.id;
    helper = new CodexMcpOAuth({
      session: () => sessionId, blocked: () => undefined,
      onUpdate: (_id, result) => {
        updates.push(result);
        if (result.status === 'succeeded' || result.status === 'failed') callbackOrder.push('completion_notification');
      },
      rpc: async (method, params) => {
        const result = await rpc(method, params);
        if (scenario === 'wait-abandoned') {
          publishedReply = result;
          await new Promise<void>(resolve => { releaseReply = resolve; });
        }
        return result;
      },
    });
    const abort = new AbortController();
    const before = performance.now();
    const first = helper.start('fixture-request', 'fixture', { clientRegistration: 'dcr', timeoutSecs: scenario === 'timeout' ? 1 : 10, signal: abort.signal });
    let abandonedWait = false;
    if (scenario === 'wait-abandoned') {
      await until(() => !!publishedReply, 'native login publication');
      abort.abort();
      assert.equal((await first).reason, 'NATIVE_MCP_OAUTH_WAIT_ABANDONED');
      abandonedWait = true;
      releaseReply!();
      await until(() => helper!.get('fixture-request')?.status === 'pending', 'late native response');
    } else assert.equal((await first).status, 'pending');
    const receipt = helper.get('fixture-request')!;
    assert.equal(receipt.status, 'pending');
    assert.equal(receipt.native_session_id, sessionId);
    assert.ok(receipt.authorization_url);
    const auth = new URL(receipt.authorization_url), redirect = new URL(auth.searchParams.get('redirect_uri')!);
    assert.equal(redirect.hostname, '127.0.0.1');
    const callbackPort = Number(redirect.port);
    assert.ok(callbackPort > 0);
    if (scenario !== 'timeout') {
      // Only this fixture's returned auth URL is opened; no real account or
      // third-party provider is accessed. Native PKCE/state/callback stay intact.
      assert.equal(auth.origin, base);
      const response = await fetch(auth, { redirect: 'follow' });
      callbackOrder.push('callback_response_headers');
      await response.arrayBuffer();
      callbackOrder.push('callback_response_body');
    }
    await until(() => ['succeeded', 'failed'].includes(helper!.get('fixture-request')?.status ?? ''), 'native completion');
    const final = helper.get('fixture-request')!;
    assert.equal(final.status, scenario === 'denied' || scenario === 'timeout' ? 'failed' : 'succeeded');
    assert.equal(final.native_session_id, sessionId);
    assert.equal(final.authorization_url, undefined);
    assert.equal(methods.filter(m => m === 'mcpServer/oauth/login').length, 1);
    assert.equal(methods.filter(m => /turn\/(start|steer|interrupt)|account\/login/.test(m)).length, 0);
    assert.equal(completions.length, 1);
    const files = await fs.readdir(home);
    assert.equal(files.includes('.credentials.json'), final.status === 'succeeded');
    return {
      scenario, status: final.status, reason: final.reason, duration_ms: Math.round(performance.now() - before),
      callback: { host: redirect.hostname, port: callbackPort, path_kind: redirect.pathname.startsWith('/callback/') ? '/callback/<native nonce>' : 'unexpected', listener_owner: 'isolated CLI execution process' },
      native_login_id_returned: !!receipt.login_id, completion: completions[0],
      abandoned_wait: abandonedWait, native_cancel_rpc_called: false,
      authorize_count: authorizeCount, token_exchange_count: tokenCount, registration_count: registrationCount,
      model_calls: 0, native_login_calls: 1, preserved_native_thread: true,
      credential_store: 'isolated home file', credential_file_created: files.includes('.credentials.json'),
      update_statuses: updates.map(update => update.status), callback_order: callbackOrder, stderr_bytes: stderrBytes,
    };
  } finally {
    helper?.close();
    child.stdin.end(); child.kill(); await exited;
    for (const request of pending.values()) clearTimeout(request.timer);
    fake.closeAllConnections();
    await new Promise<void>(resolve => fake.close(() => resolve()));
  }
}

const results = [];
for (const scenario of (process.argv[4] ? [process.argv[4]] : ['success', 'denied', 'timeout', 'wait-abandoned']) as Scenario[]) {
  results.push(await run(scenario));
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ cli: process.argv[3] ?? 'unspecified', results }, null, 2));
  console.log(JSON.stringify({ scenario, status: results.at(-1)!.status, output }));
}
