import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { WebSocket as NodeWebSocket } from 'ws';
import type { RpcData } from '../packages/client/src/types.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import {
  OPERATOR_WEBHOOK_EVENTS,
  OperatorAccess,
  classifyOperatorWebhookEvent,
} from '../packages/coordinator/src/operator-access.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { applicationDataDirectory } from '../packages/platform/src/paths.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';

async function tempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'crossnode-operator-access-'));
  return {
    dir,
    cleanup: async () => {
      assert.equal(await realpath(dir), path.resolve(dir));
      assert.equal(path.dirname(dir), await realpath(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith('crossnode-operator-access-'));
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    },
  };
}

async function setupServer(t: TestContext) {
  const folder = await tempDir();
  const { dir } = folder;
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(dir, 'service'),
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    await folder.cleanup();
  });

  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const ownerCookie = login.headers.get('set-cookie')!.split(';')[0];

  async function desktop<M extends Procedure>(
    method: M,
    params: Record<string, unknown> = {},
  ): Promise<RpcData<M>> {
    const res = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-control': '1',
        origin: launch.endpoint,
        cookie: ownerCookie,
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: randomUUID(),
        method,
        params,
      }),
    });
    const payload = (await res.json()) as {
      ok: boolean;
      data: RpcData<M>;
      error?: unknown;
    };
    assert.equal(res.status, 200, JSON.stringify(payload));
    assert.equal(payload.ok, true, JSON.stringify(payload));
    return payload.data;
  }

  async function operatorRpcRaw(
    token: string,
    method: string,
    params: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
  ) {
    return fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8',
        ...extraHeaders,
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: randomUUID(),
        method,
        params,
      }),
    });
  }

  async function operatorRpc<M extends Procedure>(
    token: string,
    method: M,
    params: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
  ): Promise<RpcData<M>> {
    const res = await operatorRpcRaw(token, method, params, extraHeaders);
    const payload = (await res.json()) as {
      ok: boolean;
      data: RpcData<M>;
      error?: unknown;
    };
    assert.equal(res.status, 200, JSON.stringify(payload));
    assert.equal(payload.ok, true, JSON.stringify(payload));
    return payload.data;
  }

  return {
    dir,
    fixture,
    host,
    server,
    backend: server.backend,
    launch,
    ownerCookie,
    desktop,
    operatorRpcRaw,
    operatorRpc,
  };
}

test('default initialization, credentials.operator.json sensitivity guard, discovery file isolation, and audit ring', async (t) => {
  const folder = await tempDir();
  const { dir } = folder;
  const stateDir = path.join(dir, 'state');
  const openInstances: OperatorAccess[] = [];
  const track = (inst: OperatorAccess) => {
    openInstances.push(inst);
    return inst;
  };
  t.after(async () => {
    for (const inst of openInstances.reverse()) {
      await inst.close();
    }
    await folder.cleanup();
  });
  const access = track(new OperatorAccess(stateDir));

  const status = access.status();
  assert.equal(status.enabled, true);
  assert.equal(status.init_error, null);
  assert.equal(status.config.enabled, true);
  assert.equal(status.config.webhook_enabled, false);
  assert.deepEqual(status.config.webhook_events, [...OPERATOR_WEBHOOK_EVENTS]);
  assert.equal(status.global_endpoint_file, null);
  assert.ok(
    status.bundled_cli_script.endsWith(
      path.join('dist', 'remote', 'crossnode-operator-cli.mjs'),
    ),
  );
  assert.equal(typeof status.node_command, 'string');
  assert.ok(status.node_command.length > 0);

  // Event classification covers cancelled turns and Swarm round-settled / waiting_for_user signals.
  assert.equal(
    classifyOperatorWebhookEvent({
      kind: 'conversation.turn_finished',
      payload: { status: 'cancelled' },
    }),
    'turn_failed',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'swarm.round_settled', payload: {} }),
    'swarm_attention',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'swarm.waiting_for_user', payload: {} }),
    'swarm_attention',
  );
  assert.equal(
    classifyOperatorWebhookEvent({
      kind: 'swarm.member.state_changed',
      payload: { member_state: 'waiting_for_user', previous_member_state: 'working' },
    }),
    'swarm_attention',
  );
  assert.equal(
    classifyOperatorWebhookEvent({
      kind: 'swarm.member.state_changed',
      payload: {
        member_state: 'waiting_for_user',
        previous_member_state: 'waiting_for_user',
        runtime_state: 'cold',
      },
    }),
    null,
  );

  // Credentials file exists and never leaks raw token into SQLite.
  const credPath = path.join(stateDir, 'operator', 'credentials.operator.json');
  assert.equal(status.credentials_file, credPath);
  const credJson = JSON.parse(await readFile(credPath, 'utf8')) as {
    version: number;
    token_id: string;
    name: string;
    token: string;
    created_at: number;
  };
  assert.equal(credJson.version, 1);
  assert.equal(credJson.name, 'Local Operator Bridge');
  assert.ok(credJson.token.startsWith('cn_op_'));
  assert.equal(credJson.token_id, status.local_token?.id);

  const rawSqlite = new DatabaseSync(path.join(stateDir, 'operator', 'operator-access.sqlite'));
  try {
    const row = rawSqlite
      .prepare('SELECT token_hash, token_prefix FROM tokens WHERE id=?')
      .get(credJson.token_id) as { token_hash: string; token_prefix: string };
    assert.notEqual(row.token_hash, credJson.token);
    assert.equal(row.token_hash.length, 64);
    assert.equal(row.token_prefix, credJson.token.slice(0, 12));
  } finally {
    rawSqlite.close();
  }

  // Re-opening preserves existing valid local token; missing credentials file self-heals by rotating.
  await access.close();
  const reopened = track(new OperatorAccess(stateDir));
  const sameCred = JSON.parse(await readFile(credPath, 'utf8')) as { token: string; token_id: string };
  assert.equal(sameCred.token, credJson.token);
  await reopened.close();

  await rm(credPath, { force: true });
  const repaired = track(new OperatorAccess(stateDir));
  const rotatedCred = JSON.parse(await readFile(credPath, 'utf8')) as { token: string; token_id: string };
  assert.notEqual(rotatedCred.token, credJson.token);
  assert.ok(rotatedCred.token.startsWith('cn_op_'));

  // p0-host Files must refuse reading credentials.operator.json as a sensitive credential file.
  const wsDir = path.join(dir, 'workspace-cred-test');
  await mkdir(path.join(wsDir, 'operator'), { recursive: true });
  await writeFile(
    path.join(wsDir, 'operator', 'credentials.operator.json'),
    JSON.stringify(rotatedCred),
    'utf8',
  );
  const files = await Files.open(wsDir);
  await assert.rejects(
    async () => files.read('operator/credentials.operator.json'),
    (err: unknown) => (err as { code?: string })?.code === 'SCOPE_DENIED',
  );

  // Temp stateDir outside applicationDataDirectory() never touches global discovery file.
  const realGlobalFile = path.join(applicationDataDirectory(), 'operator-endpoint.json');
  const hadRealGlobalBefore = existsSync(realGlobalFile);
  const realGlobalBeforeBytes = hadRealGlobalBefore ? await readFile(realGlobalFile, 'utf8') : null;
  repaired.publishEndpoint('http://127.0.0.1:43210');
  assert.equal(existsSync(path.join(stateDir, 'operator-endpoint.json')), true);
  if (!hadRealGlobalBefore) {
    assert.equal(existsSync(realGlobalFile), false);
  } else {
    assert.equal(await readFile(realGlobalFile, 'utf8'), realGlobalBeforeBytes);
  }
  repaired.unpublishEndpoint('http://127.0.0.1:99999');
  assert.equal(existsSync(path.join(stateDir, 'operator-endpoint.json')), true);
  repaired.unpublishEndpoint('http://127.0.0.1:43210');
  assert.equal(existsSync(path.join(stateDir, 'operator-endpoint.json')), false);

  // When stateDir is inside appDataDir, global operator-endpoint.json is synced and safely unpublished.
  const fakeAppData = path.join(dir, 'fake-appdata');
  const appStateDir = path.join(fakeAppData, 'workbenches', 'wb1', 'state');
  const appAccess = track(new OperatorAccess(appStateDir, { appDataDir: fakeAppData }));
  appAccess.publishEndpoint('http://127.0.0.1:54321');
  const fakeGlobalEndpoint = path.join(fakeAppData, 'operator-endpoint.json');
  assert.equal(existsSync(fakeGlobalEndpoint), true);
  const published = JSON.parse(await readFile(fakeGlobalEndpoint, 'utf8')) as {
    endpoint: string;
    mcp_http_url: string;
  };
  assert.equal(published.endpoint, 'http://127.0.0.1:54321');
  assert.equal(published.mcp_http_url, 'http://127.0.0.1:54321/api/v1/operator/mcp');
  appAccess.unpublishEndpoint('http://127.0.0.1:54321');
  assert.equal(existsSync(fakeGlobalEndpoint), false);

  // Audit log caps strictly at 200 entries.
  for (let i = 1; i <= 215; i++) {
    repaired.recordActivity({ id: rotatedCred.token_id, name: 'Local Operator Bridge' }, `test.op_${i}`, `item=${i}`);
  }
  const allActivity = repaired.listActivity(200);
  assert.equal(allActivity.length, 200);
  assert.equal(allActivity[0]?.method, 'test.op_215');
  assert.equal(allActivity.at(-1)?.method, 'test.op_16');

  // Startup resilience: locked/unwritable credentials path records init_error without crashing startup,
  // and clears init_error once the filesystem lock is resolved and enable() is called.
  const lockedStateDir = path.join(dir, 'locked-state');
  const blockingDirAsCredFile = path.join(lockedStateDir, 'operator', 'credentials.operator.json');
  await mkdir(blockingDirAsCredFile, { recursive: true });
  const degraded = track(new OperatorAccess(lockedStateDir));
  assert.equal(typeof degraded.status().init_error, 'string');
  assert.ok((degraded.status().init_error ?? '').length > 0);
  await rm(blockingDirAsCredFile, { recursive: true, force: true });
  const recovered = degraded.enable();
  assert.equal(recovered.init_error, null);
  assert.equal(existsSync(blockingDirAsCredFile), true);
});

test('Bearer auth grants full headless RPC, HTTP MCP hook, SSE, and WebSocket while blocking cross-site Origin CSRF', async (t) => {
  const env = await setupServer(t);
  const credFile = path.join(env.fixture.config.state_dir, 'operator', 'credentials.operator.json');
  const endpointFile = path.join(env.fixture.config.state_dir, 'operator-endpoint.json');
  assert.equal(existsSync(credFile), true);
  assert.equal(existsSync(endpointFile), true);

  const cred = JSON.parse(await readFile(credFile, 'utf8')) as { token: string; token_id: string };
  const endpointInfo = JSON.parse(await readFile(endpointFile, 'utf8')) as {
    endpoint: string;
    mcp_http_url: string;
    credentials_file: string;
  };
  assert.equal(endpointInfo.endpoint, env.launch.endpoint);
  assert.equal(endpointInfo.mcp_http_url, `${env.launch.endpoint}/api/v1/operator/mcp`);
  assert.equal(endpointInfo.credentials_file, path.resolve(credFile));

  // 1. Headless Bearer RPC (no Cookie, no Origin, no X-Crossnode-Control) succeeds for reads & writes.
  const projects = await env.operatorRpc(cred.token, 'projects.list', {});
  assert.ok(Array.isArray(projects));
  assert.ok(projects.length >= 1);

  // Read RPCs do not pollute audit log.
  assert.equal((await env.operatorRpc(cred.token, 'operator.activity.list', {})).length, 0);

  // Write/control RPC succeeds with full owner parity and records activity.
  const memUpsert = await env.operatorRpc(cred.token, 'memory.upsert', {
    scope_kind: 'global',
    slug: 'operator-bridge-test',
    title: 'Operator Bridge Note',
    summary: 'Operator bridge test summary',
    content: 'Created via headless Operator Bearer token.',
  });
  assert.equal(memUpsert.entry.slug, 'operator-bridge-test');

  const activityAfterWrite = await env.operatorRpc(cred.token, 'operator.activity.list', {});
  assert.equal(activityAfterWrite.length, 1);
  assert.equal(activityAfterWrite[0]?.method, 'memory.upsert');
  assert.equal(activityAfterWrite[0]?.token_name, 'Local Operator Bridge');

  // Matching Origin and same-port localhost loopback Origin are allowed for Bearer requests;
  // cross-site and cross-port loopback Origins are rejected with 403.
  const sameOriginOk = await env.operatorRpcRaw(
    cred.token,
    'projects.list',
    {},
    { origin: env.launch.endpoint },
  );
  assert.equal(sameOriginOk.status, 200);

  const launchPort = new URL(env.launch.endpoint).port;
  const localhostOrigin = `http://localhost:${launchPort}`;
  const samePortLocalhostOriginOk = await env.operatorRpcRaw(
    cred.token,
    'projects.list',
    {},
    { origin: localhostOrigin },
  );
  assert.equal(samePortLocalhostOriginOk.status, 200);

  const localhostHostAndOriginRes = await fetch(`${localhostOrigin}/api/v1/rpc`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${cred.token}`,
      origin: localhostOrigin,
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      api_version: '1',
      request_id: randomUUID(),
      method: 'projects.list',
      params: {},
    }),
  });
  assert.equal(localhostHostAndOriginRes.status, 200);

  const crossPortLocalhostRes = await env.operatorRpcRaw(
    cred.token,
    'projects.list',
    {},
    { origin: 'http://localhost:9999' },
  );
  assert.equal(crossPortLocalhostRes.status, 403);

  const evilOriginRes = await env.operatorRpcRaw(
    cred.token,
    'projects.list',
    {},
    { origin: 'https://evil.example' },
  );
  assert.equal(evilOriginRes.status, 403);

  // Forged token -> 401; missing auth -> 401.
  const forgedRes = await env.operatorRpcRaw('cn_op_forged_invalid_token', 'projects.list', {});
  assert.equal(forgedRes.status, 401);

  const noAuthRes = await fetch(env.launch.endpoint + '/api/v1/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_version: '1',
      request_id: randomUUID(),
      method: 'projects.list',
      params: {},
    }),
  });
  assert.equal(noAuthRes.status, 401);

  // 2. /api/v1/operator/mcp hook delegates authenticated Bearer requests cleanly.
  env.server.operatorMcpHandler = async (_req, res, ctx) => {
    const data = await ctx.invoke('system.preferences.set', { notify_approvals: true });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        principal: ctx.principal,
        has_procedures: Boolean(
          (ctx.schema() as { procedures?: Record<string, unknown> })?.procedures,
        ),
        data,
      }),
    );
  };
  const mcpRes = await fetch(`${env.launch.endpoint}/api/v1/operator/mcp`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${cred.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(mcpRes.status, 200);
  const mcpPayload = (await mcpRes.json()) as {
    principal: { id: string; name: string };
    has_procedures: boolean;
  };
  assert.equal(mcpPayload.principal.id, cred.token_id);
  assert.equal(mcpPayload.has_procedures, true);
  assert.equal(
    (await env.operatorRpc(cred.token, 'operator.activity.list', {}))[0]?.method,
    'system.preferences.set',
  );

  // Multi-step /api/v1/operator/mcp ctx.invoke re-authenticates each step and returns standard ok:false envelopes.
  env.server.operatorMcpHandler = async (_req, res, ctx) => {
    const first = await ctx.invoke('projects.list', {}, 'mcp_step_1');
    await env.desktop('operator.disable', {});
    const secondAfterDisable = await ctx.invoke('projects.list', {}, 'mcp_step_2');
    await env.desktop('operator.enable', {});
    const thirdNotFound = await ctx.invoke(
      'conversations.get',
      { conversation_id: 'nonexistent_conv_xyz' },
      'mcp_step_3',
    );
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ firstOk: Array.isArray(first), secondAfterDisable, thirdNotFound }));
  };
  const multiStepRes = await fetch(`${env.launch.endpoint}/api/v1/operator/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${cred.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call' }),
  });
  assert.equal(multiStepRes.status, 200);
  const multiStepBody = (await multiStepRes.json()) as {
    firstOk: boolean;
    secondAfterDisable: {
      api_version: string;
      request_id: string;
      ok: boolean;
      error: { code: string; outcome: string };
    };
    thirdNotFound: {
      api_version: string;
      request_id: string;
      ok: boolean;
      error: { code: string; outcome: string };
    };
  };
  assert.equal(multiStepBody.firstOk, true);
  assert.equal(multiStepBody.secondAfterDisable.api_version, '1');
  assert.equal(multiStepBody.secondAfterDisable.request_id, 'mcp_step_2');
  assert.equal(multiStepBody.secondAfterDisable.ok, false);
  assert.equal(multiStepBody.secondAfterDisable.error.code, 'SCOPE_DENIED');
  assert.equal(multiStepBody.secondAfterDisable.error.outcome, 'rejected');
  assert.equal(multiStepBody.thirdNotFound.ok, false);
  assert.equal(multiStepBody.thirdNotFound.error.code, 'NOT_FOUND');

  // 3. Headless Bearer SSE subscription (/api/v1/events).
  const sseAbort = new AbortController();
  t.after(() => sseAbort.abort());
  const projectId = env.fixture.config.workspace.id;
  const sseRes = await fetch(
    `${env.launch.endpoint}/api/v1/events?project_id=${encodeURIComponent(projectId)}&after=0`,
    {
      headers: { authorization: `Bearer ${cred.token}` },
      signal: sseAbort.signal,
    },
  );
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.headers.get('content-type')?.startsWith('text/event-stream'));
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  const firstChunk = await reader.read();
  assert.ok(decoder.decode(firstChunk.value).includes(': connected'));
  env.host.store.event('local-owner', null, 'operator.sse_ping', { ok: true });
  let accumulated = '';
  for (let i = 0; i < 10 && !accumulated.includes('operator.sse_ping'); i++) {
    const next = await reader.read();
    if (next.done) break;
    accumulated += decoder.decode(next.value, { stream: true });
  }
  assert.ok(accumulated.includes('operator.sse_ping'));
  sseAbort.abort();
  await reader.cancel().catch(() => {});

  // 4. Headless Bearer WebSocket (/api/v1/ws) succeeds without Origin, and rejects evil Origin with 403.
  const wsUrl = env.launch.endpoint.replace(/^http:/, 'ws:') + '/api/v1/ws';
  await new Promise<void>((resolve, reject) => {
    const badWs = new NodeWebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${cred.token}`,
        Origin: 'https://evil.example',
      },
    });
    badWs.once('unexpected-response', (_req, res) => {
      try {
        assert.equal(res.statusCode, 403);
        badWs.terminate();
        resolve();
      } catch (err) {
        reject(err);
      }
    });
    badWs.once('open', () => {
      badWs.close();
      reject(new Error('Expected cross-site WebSocket upgrade to be rejected with 403'));
    });
    badWs.once('error', () => {});
  });

  const wsReply = await new Promise<{ ok: boolean; data: unknown }>((resolve, reject) => {
    const ws = new NodeWebSocket(`ws://localhost:${launchPort}/api/v1/ws`, {
      headers: {
        Authorization: `Bearer ${cred.token}`,
        Origin: localhostOrigin,
      },
    });
    ws.once('error', reject);
    ws.once('open', () => {
      ws.send(
        JSON.stringify({
          type: 'rpc',
          id: 'ws_req_1',
          method: 'projects.list',
          params: {},
        }),
      );
    });
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as {
        type: string;
        id?: string;
        payload?: { ok: boolean; data: unknown };
      };
      if (frame.type === 'rpc_res' && frame.id === 'ws_req_1' && frame.payload) {
        ws.close();
        resolve(frame.payload);
      }
    });
  });
  assert.equal(wsReply.ok, true);
  assert.ok(Array.isArray(wsReply.data));
});

test('instant pause/resume via desktop and MobileGateway, plus token create, rotate, and revoke', async (t) => {
  const env = await setupServer(t);
  const credFile = path.join(env.fixture.config.state_dir, 'operator', 'credentials.operator.json');
  const readLocalToken = async () =>
    (JSON.parse(await readFile(credFile, 'utf8')) as { token: string; token_id: string }).token;

  const initialLocalToken = await readLocalToken();
  await env.operatorRpc(initialLocalToken, 'projects.list', {});

  // Desktop disable pauses Bearer access immediately with clear recovery guidance.
  const disabledStatus = await env.desktop('operator.disable', {});
  assert.equal(disabledStatus.enabled, false);

  const pausedRes = await env.operatorRpcRaw(initialLocalToken, 'projects.list', {});
  assert.equal(pausedRes.status, 403);
  const pausedJson = (await pausedRes.json()) as { error: { code: string; message: string } };
  assert.equal(pausedJson.error.code, 'SCOPE_DENIED');
  assert.match(pausedJson.error.message, /外部接管已暂停/);

  // Desktop owner cookie remains completely unaffected while operator access is paused.
  assert.ok(Array.isArray(await env.desktop('projects.list', {})));

  // Re-enable restores Bearer access immediately.
  const enabledStatus = await env.desktop('operator.enable', {});
  assert.equal(enabledStatus.enabled, true);
  assert.ok(Array.isArray(await env.operatorRpc(initialLocalToken, 'projects.list', {})));

  // MobileGateway can query status (both scopes) and pause/resume operator access (operate scope only).
  await env.desktop('mobile.configure', { mode: 'local_only' });
  const { url: mobileUrl } = await env.desktop('mobile.enable', {});
  const mobilePost = (method: string, params: Record<string, unknown>, cookie = '') =>
    fetch(`${mobileUrl}api/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-mobile': '1',
        origin: new URL(mobileUrl).origin,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(params),
    });

  const pairMobile = async (scope: 'operate' | 'read_only') => {
    const pair = await env.desktop('mobile.pair.create', { name: `Phone-${scope}`, scope });
    const redeemRes = await mobilePost('pair/redeem', { code: pair.code });
    assert.equal(redeemRes.status, 200);
    return redeemRes.headers.get('set-cookie')!.split(';')[0];
  };

  const viewOnlyCookie = await pairMobile('read_only');
  const operateCookie = await pairMobile('operate');

  const mobileStatusRes = await mobilePost('operator.status', {}, viewOnlyCookie);
  assert.equal(mobileStatusRes.status, 200);
  assert.deepEqual(await mobileStatusRes.json(), { enabled: true });

  // read_only mobile device cannot toggle operator access.
  assert.equal(
    (await mobilePost('operator.set_enabled', { enabled: false }, viewOnlyCookie)).status,
    403,
  );

  // operate mobile device pauses and resumes operator access with compact { enabled } response.
  const mobilePauseRes = await mobilePost('operator.set_enabled', { enabled: false }, operateCookie);
  assert.equal(mobilePauseRes.status, 200);
  assert.deepEqual(await mobilePauseRes.json(), { enabled: false });
  assert.equal((await env.operatorRpcRaw(initialLocalToken, 'projects.list', {})).status, 403);

  const mobileResumeRes = await mobilePost('operator.set_enabled', { enabled: true }, operateCookie);
  assert.equal(mobileResumeRes.status, 200);
  assert.deepEqual(await mobileResumeRes.json(), { enabled: true });
  assert.equal((await env.operatorRpcRaw(initialLocalToken, 'projects.list', {})).status, 200);

  // Standalone token creation, independent usage tracking, and immediate active stream disconnection on revoke/disable.
  const withTimeout = async <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), ms);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const wsUrl = env.launch.endpoint.replace(/^http:/, 'ws:') + '/api/v1/ws';
  const openOperatorWs = async (bearerToken: string) => {
    const ws = new NodeWebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const closed = new Promise<void>((resolve) => {
      if (ws.readyState === NodeWebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.once('close', () => resolve());
    });
    return { ws, closed };
  };
  const openOperatorMuxSse = async (bearerToken: string) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const res = await fetch(`${env.launch.endpoint}/api/v1/events/mux`, {
      headers: { authorization: `Bearer ${bearerToken}` },
      signal: abort.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    const waitClosed = (async () => {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return;
      }
    })();
    return { abort, waitClosed };
  };

  // Also open a desktop Owner Cookie WebSocket to confirm revoking/pausing Operator access never drops Owner sessions.
  const ownerWs = new NodeWebSocket(wsUrl, {
    headers: {
      Cookie: env.ownerCookie,
      Origin: env.launch.endpoint,
    },
  });
  t.after(() => ownerWs.close());
  await new Promise<void>((resolve, reject) => {
    ownerWs.once('open', () => resolve());
    ownerWs.once('error', reject);
  });

  const grokToken = await env.desktop('operator.tokens.create', { name: 'Grok Bot' });
  assert.ok(grokToken.token.startsWith('cn_op_'));
  assert.equal(grokToken.is_local_default, false);

  await env.operatorRpc(grokToken.token, 'projects.list', {});
  const listed = await env.desktop('operator.tokens.list', {});
  assert.equal(listed.length, 2);
  assert.ok(listed.every((item) => !('token' in item) && !('token_hash' in item)));
  const grokSummary = listed.find((item) => item.id === grokToken.id);
  assert.ok(grokSummary);
  assert.ok(grokSummary.request_count >= 1);

  const grokLiveWs = await openOperatorWs(grokToken.token);
  const grokLiveMux = await openOperatorMuxSse(grokToken.token);
  const localLiveWsKeep = await openOperatorWs(initialLocalToken);
  t.after(() => localLiveWsKeep.ws.close());

  const revoked = await env.desktop('operator.tokens.revoke', { id: grokToken.id });
  assert.equal(revoked.revoked, true);
  await withTimeout(
    Promise.all([grokLiveWs.closed, grokLiveMux.waitClosed]),
    1500,
    'Revoked token live streams did not disconnect immediately',
  );
  // Unrelated Operator token and Owner Cookie WebSocket stay open after single-token revoke.
  assert.equal(localLiveWsKeep.ws.readyState, NodeWebSocket.OPEN);
  assert.equal(ownerWs.readyState, NodeWebSocket.OPEN);
  localLiveWsKeep.ws.close();
  assert.equal((await env.operatorRpcRaw(grokToken.token, 'projects.list', {})).status, 401);
  assert.equal((await env.operatorRpcRaw(initialLocalToken, 'projects.list', {})).status, 200);

  // Rotating local token updates credentials.operator.json and invalidates previous local token + its streams.
  const preRotateWs = await openOperatorWs(initialLocalToken);
  const rotated = await env.desktop('operator.tokens.rotate_local', {});
  await withTimeout(
    preRotateWs.closed,
    1500,
    'Rotated default token WS did not disconnect immediately',
  );
  assert.notEqual(rotated.token, initialLocalToken);
  assert.equal(await readLocalToken(), rotated.token);
  assert.equal((await env.operatorRpcRaw(initialLocalToken, 'projects.list', {})).status, 401);
  assert.equal((await env.operatorRpcRaw(rotated.token, 'projects.list', {})).status, 200);

  // operator.disable immediately disconnects all active Operator WebSockets and mux SSE streams, sparing Owner Cookie WS.
  const pauseTargetWs = await openOperatorWs(rotated.token);
  const pauseTargetMux = await openOperatorMuxSse(rotated.token);
  await env.desktop('operator.disable', {});
  await withTimeout(
    Promise.all([pauseTargetWs.closed, pauseTargetMux.waitClosed]),
    1500,
    'Paused operator live streams did not disconnect immediately',
  );
  assert.equal(ownerWs.readyState, NodeWebSocket.OPEN);
  const ownerWsPing = await new Promise<boolean>((resolve, reject) => {
    const onMsg = (raw: unknown) => {
      const frame = JSON.parse(String(raw)) as {
        type?: string;
        id?: string;
        payload?: { ok?: boolean };
      };
      if (frame.type === 'rpc_res' && frame.id === 'owner_still_alive') {
        ownerWs.off('message', onMsg);
        resolve(Boolean(frame.payload?.ok));
      }
    };
    ownerWs.on('message', onMsg);
    ownerWs.once('error', reject);
    ownerWs.send(
      JSON.stringify({
        type: 'rpc',
        id: 'owner_still_alive',
        method: 'projects.list',
        params: {},
      }),
    );
  });
  assert.equal(ownerWsPing, true);
  await env.desktop('operator.enable', {});
});

test('Automation Webhook local HTTP delivery, HMAC signature, secret preservation, event mapping, and deduplication', async (t) => {
  const env = await setupServer(t);

  type ReceivedWebhook = {
    headers: Record<string, string | string[] | undefined>;
    rawBody: string;
    body: {
      event_type: string;
      kind: string;
      project_id: string | null;
      operation_id?: string;
      payload: unknown;
      created_at: string;
      crossnode_endpoint: string | null;
    };
  };
  const received: ReceivedWebhook[] = [];
  let waiters: Array<() => void> = [];

  const hookServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    received.push({
      headers: req.headers,
      rawBody,
      body: JSON.parse(rawBody),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    const pending = waiters;
    waiters = [];
    for (const wake of pending) wake();
  });

  await new Promise<void>((resolve) => hookServer.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        hookServer.closeAllConnections();
        hookServer.close(() => resolve());
      }),
  );
  const hookPort = (hookServer.address() as { port: number }).port;
  const hookUrl = `http://127.0.0.1:${hookPort}/hooks/crossnode`;

  const waitForCount = async (targetCount: number, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (received.length < targetCount && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    assert.ok(
      received.length >= targetCount,
      `Expected at least ${targetCount} webhook deliveries, got ${received.length}`,
    );
  };

  // 0. Events emitted while webhook is disabled are NOT replayed when webhook is subsequently enabled.
  env.host.store.event('grant_test', 'op_history_before_enable', 'question.requested', {});

  // 1. Configure webhook with secret; status() masks secret and never leaks plaintext.
  const secret = 'grok_hook_secret_987654';
  const configured = await env.desktop('operator.configure', {
    webhook_enabled: true,
    webhook_url: hookUrl,
    webhook_header: 'Authorization',
    webhook_secret: secret,
  });
  assert.equal(configured.config.webhook_enabled, true);
  assert.equal(configured.config.has_webhook_secret, true);
  assert.ok(configured.config.webhook_secret_preview.includes('••••'));
  assert.equal(JSON.stringify(configured).includes(secret), false);

  // 2. Test webhook sends Bearer Authorization header + valid HMAC signature.
  const testResult = await env.desktop('operator.webhook.test', {});
  assert.equal(testResult.ok, true);
  assert.equal(testResult.status_code, 200);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.body.event_type, 'test');
  assert.equal(received[0]?.body.crossnode_endpoint, env.launch.endpoint);
  assert.equal(received[0]?.headers.authorization, `Bearer ${secret}`);
  const expectedSig0 =
    'sha256=' + createHmac('sha256', secret).update(received[0]!.rawBody, 'utf8').digest('hex');
  assert.equal(received[0]?.headers['x-crossnode-signature'], expectedSig0);

  // 3. Updating other fields without webhook_secret preserves the stored secret!
  const updatedHeader = await env.desktop('operator.configure', {
    webhook_header: 'X-Webhook-Key',
  });
  assert.equal(updatedHeader.config.has_webhook_secret, true);
  assert.equal(updatedHeader.config.webhook_header, 'X-Webhook-Key');

  const secondTest = await env.desktop('operator.webhook.test', {});
  assert.equal(secondTest.ok, true);
  assert.equal(received.length, 2);
  assert.equal(received[1]?.headers['x-webhook-key'], secret);
  const expectedSig1 =
    'sha256=' + createHmac('sha256', secret).update(received[1]!.rawBody, 'utf8').digest('hex');
  assert.equal(received[1]?.headers['x-crossnode-signature'], expectedSig1);

  // 4. Live backend events trigger mapped webhook notifications and deduplicate dual system+project emissions.
  const projectId = env.fixture.config.workspace.id;
  env.host.store.event('grant_test', 'op_question_1', 'question.requested', {});
  env.host.store.event('grant_test', 'op_approval_1', 'approval.requested', {
    tool: 'changes_apply',
  });
  env.backend.db
    .prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
    .run(
      'conversation.turn_finished',
      JSON.stringify({
        project_id: projectId,
        conversation_id: 'conv_1',
        session_id: 'sess_ok',
        status: 'succeeded',
      }),
      new Date().toISOString(),
    );
  env.backend.db
    .prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
    .run(
      'conversation.turn_finished',
      JSON.stringify({
        project_id: projectId,
        conversation_id: 'conv_1',
        session_id: 'sess_fail',
        status: 'failed',
      }),
      new Date().toISOString(),
    );
  // Emit identical swarm.paused to BOTH management_events (system) and host.store (project).
  const swarmPayload = { swarm_id: 'swarm_dedupe_1', project_id: projectId };
  env.backend.db
    .prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
    .run('swarm.paused', JSON.stringify(swarmPayload), new Date().toISOString());
  env.host.store.event('local-owner', null, 'swarm.paused', swarmPayload);

  // Expect 5 new deliveries (2 + 5 = 7 total): question, approval, turn_finished, turn_failed, and ONE swarm_attention.
  await waitForCount(7);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(received.length, 7);

  const eventTypes = received.slice(2).map((item) => item.body.event_type);
  assert.deepEqual(
    eventTypes.sort(),
    ['approval', 'question', 'swarm_attention', 'turn_failed', 'turn_finished'],
  );
  const questionHook = received.find((item) => item.body.event_type === 'question');
  assert.equal(questionHook?.body.operation_id, 'op_question_1');
  assert.equal(questionHook?.body.project_id, projectId);

  // 5. Explicit clear_webhook_secret removes the saved secret.
  const cleared = await env.desktop('operator.configure', { clear_webhook_secret: true });
  assert.equal(cleared.config.has_webhook_secret, false);
  assert.equal(cleared.config.webhook_secret_preview, '');
  assert.equal(
    received.some((item) => item.body.operation_id === 'op_history_before_enable'),
    false,
  );

  // 6. OperatorAccess.close() aborts in-flight slow webhooks immediately instead of blocking for 10s.
  const hangServer = createServer((_req, _res) => {
    // Intentionally never respond so fetch stays in-flight until aborted.
  });
  await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        hangServer.closeAllConnections();
        hangServer.close(() => resolve());
      }),
  );
  const hangPort = (hangServer.address() as { port: number }).port;
  const fastCloseFolder = await tempDir();
  t.after(() => fastCloseFolder.cleanup());
  const fastCloseAccess = new OperatorAccess(path.join(fastCloseFolder.dir, 'state'));
  fastCloseAccess.configure({
    webhook_enabled: true,
    webhook_url: `http://127.0.0.1:${hangPort}/hang`,
  });
  fastCloseAccess.notifyEvent({
    source: 'project',
    project_id: 'proj_1',
    operation_id: 'op_hang_1',
    kind: 'question.requested',
    payload: {},
    created_at: new Date().toISOString(),
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const closeStarted = Date.now();
  await fastCloseAccess.close();
  assert.ok(Date.now() - closeStarted < 1500, 'close() must abort in-flight webhook promptly');
});
