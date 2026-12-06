import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { RuntimeBridgeGate } from '../packages/agent-host/src/runtime-bridge-gate.ts';
import { DurableToolReceipts } from '../packages/p0-host/src/durable-tool-receipts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import { CrossnodeError, PROTOCOL_VERSION } from '../packages/contracts/src/index.ts';

const executeFile = promisify(execFile);
const disposers = new WeakMap<TestContext, Array<() => unknown>>();
const dispose = (t: TestContext, fn: () => unknown) => disposers.get(t)!.push(fn);
async function directory(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-durable-tool-'));
  disposers.set(t, []);
  t.after(async () => {
    for (const close of disposers.get(t)!.reverse()) await close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-durable-tool-'));
    await fs.rm(real, {recursive: true});
  });
  return dir;
}
async function listen(t: TestContext, server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  dispose(t, async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return 'http://127.0.0.1:' + (server.address() as {port:number}).port;
}

test('lost HTTP acknowledgement retries the same original grant and durable request without invoking the tool twice', async t => {
  const dir = await directory(t);
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  dispose(t, () => host.close());
  const endpoint = await host.listen();
  let executions = 0;
  const invoke = host.invoke.bind(host);
  host.invoke = async (...args) => { executions++; return invoke(...args); };
  const identities: unknown[] = [], tokens: unknown[] = [];
  let requests = 0;
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests++;
    identities.push(req.headers['x-crossnode-request-id']);
    tokens.push(req.headers.authorization);
    const upstream = await fetch(endpoint + '/v1/invoke', {method:'POST', headers:{
      'Content-Type':'application/json', Authorization: String(req.headers.authorization),
      'X-Crossnode-Request-Id': String(req.headers['x-crossnode-request-id']),
    }, body: Buffer.concat(chunks)});
    const body = await upstream.text();
    if (requests === 1) { req.socket.destroy(); return; }
    res.writeHead(upstream.status, {'Content-Type':'application/json'}).end(body);
  });
  const proxyEndpoint = await listen(t, proxy);
  const client = new BridgeClient({endpoint:proxyEndpoint,token_file:fixture.tokenFile},{durable:true});
  const result = await client.call('workspace_info', {}) as {workspace_id:string};
  assert.equal(result.workspace_id, fixture.config.workspace.id);
  assert.equal(executions, 1);
  assert.equal(requests, 2);
  assert.equal(new Set(identities).size, 1);
  assert.match(String(identities[0]), /^[a-f0-9-]{36}$/);
  assert.deepEqual(tokens, ['Bearer ' + fixture.token, 'Bearer ' + fixture.token]);
});

test('concurrent retries share one pending invocation; changed payload or scope cannot reuse its identity', async t => {
  const dir = await directory(t);
  const db = new DatabaseSync(path.join(dir, 'receipts.sqlite'));
  dispose(t, () => db.close());
  const receipts = new DurableToolReceipts(db);
  const id = randomUUID();
  let release!: () => void, executions = 0;
  const work = async () => { executions++; await new Promise<void>(r => {release = r;}); return {confirmed:true}; };
  const first = receipts.invoke('original-grant', 'original-scope', id, {tool:'fixture'}, work);
  const second = receipts.invoke('original-grant', 'original-scope', id, {tool:'fixture'}, work);
  await new Promise<void>(r => setImmediate(r));
  assert.equal(executions, 1);
  await assert.rejects(receipts.invoke('original-grant', 'changed-scope', id, {tool:'fixture'}, work), {code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(receipts.invoke('original-grant', 'original-scope', id, {tool:'different'}, work), {code:'IDEMPOTENCY_CONFLICT'});
  release();
  assert.deepEqual(await first, await second);
  await receipts.invoke('original-grant', 'original-scope', id, {tool:'fixture'}, work);
  assert.equal(executions, 1);
});

test('a Host process crash after an unkeyed effect leaves a durable unknown claim and never replays that effect', async t => {
  const dir = await directory(t);
  const filename = path.join(dir, 'receipts.sqlite'), effect = path.join(dir, 'effect.txt'), id = randomUUID();
  const moduleUrl = pathToFileURL(path.resolve('packages/p0-host/src/durable-tool-receipts.ts')).href;
  const source = `import {DatabaseSync} from 'node:sqlite';import {writeFileSync} from 'node:fs';import {DurableToolReceipts} from ${JSON.stringify(moduleUrl)};
    const db=new DatabaseSync(${JSON.stringify(filename)});db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;');
    await new DurableToolReceipts(db).invoke('g','scope',${JSON.stringify(id)},{tool:'unkeyed'},async()=>{writeFileSync(${JSON.stringify(effect)},'once');process.exit(51);});`;
  await assert.rejects(executeFile(process.execPath, ['--input-type=module','-e',source], {windowsHide:true}), {code:51});
  assert.equal(await fs.readFile(effect, 'utf8'), 'once');
  const db = new DatabaseSync(filename);
  dispose(t, () => db.close());
  let replayed = false;
  await assert.rejects(new DurableToolReceipts(db).invoke('g','scope',id,{tool:'unkeyed'},async () => {replayed = true;}), {code:'TOOL_RESULT_UNCONFIRMED'});
  assert.equal(replayed, false);
});

test('a definitive tool error is persisted and returned on retry without executing its intent again', async t => {
  const dir = await directory(t);
  const db = new DatabaseSync(path.join(dir, 'receipts.sqlite'));
  dispose(t, () => db.close());
  const id = randomUUID();
  let executions = 0;
  const work = async () => { executions++; throw new CrossnodeError('SCOPE_DENIED', 'Original policy rejected this intent.'); };
  const first = await new DurableToolReceipts(db).invoke('g', 'scope', id, {tool:'denied'}, work);
  assert.equal(first.status, 403);
  assert.deepEqual(first.body, {ok:false,error:{code:'SCOPE_DENIED',message:'Original policy rejected this intent.'}});
  // A new receipt reader has no in-memory pending map. The durable error is
  // still authoritative, just as it is after a lost HTTP acknowledgement.
  const restored = await new DurableToolReceipts(db).invoke('g', 'scope', id, {tool:'denied'}, work);
  assert.deepEqual(restored, first);
  assert.equal(executions, 1);
});

test('a revoked original grant cannot read a cached transport result or acquire fresh execution authority', async t => {
  const dir = await directory(t), fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  dispose(t, () => host.close());
  const endpoint = await host.listen(), id = randomUUID();
  let executions = 0;
  const invoke = host.invoke.bind(host);
  host.invoke = async (...args) => { executions++; return invoke(...args); };
  const invokeRequest = () => fetch(endpoint + '/v1/invoke', {method:'POST',headers:{
    'Content-Type':'application/json', Authorization:'Bearer ' + fixture.token, 'X-Crossnode-Request-Id':id,
  },body:JSON.stringify({protocol_version:PROTOCOL_VERSION,tool:'workspace_info',arguments:{}})});
  const first = await invokeRequest();
  assert.equal(first.status, 200);
  await first.json();
  host.store.revoke(fixture.config.grants[0].id, 'session_lost');
  const denied = await invokeRequest();
  assert.equal(denied.status, 403);
  assert.equal((await denied.json() as {error:{code:string}}).error.code, 'GRANT_REVOKED');
  assert.equal(executions, 1);
});

test('deactivating a durable question gate completes when cancellation delivery remains offline', {timeout:8500}, async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token'), endpointFile = path.join(dir, 'endpoint.json');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  let asked!: () => void;
  const accepted = new Promise<void>(resolve => {asked = resolve;});
  const cancelIds = new Set<string>();
  const endpoint = await listen(t, createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (request.tool === 'agent_user_input') {
      res.end(JSON.stringify({ok:true,result:{data:{id:'op_question',status:'running'}}}));
    } else if (request.tool === 'operations_get') {
      assert.equal(request.arguments.operation_id, 'op_question');
      res.end(JSON.stringify({ok:true,result:{data:{id:'op_question',status:'running'}}}));
      asked();
    } else {
      assert.equal(request.tool, 'agent_user_input_cancel');
      assert.equal(request.arguments.operation_id, 'op_question');
      cancelIds.add(String(req.headers['x-crossnode-request-id']));
      req.socket.destroy();
    }
  }));
  await fs.writeFile(endpointFile, JSON.stringify({endpoint}));
  const bridgeFile = path.join(dir, 'bridge.json'), mcpFile = path.join(dir, 'mcp.json');
  await fs.writeFile(bridgeFile, JSON.stringify({endpoint_file:endpointFile,token_file:tokenFile}));
  await fs.writeFile(mcpFile, JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['fixture.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridgeFile}}}}));
  const gate = await RuntimeBridgeGate.open(dir, mcpFile);
  dispose(t, () => gate.close());
  const bridge = await gate.activate(mcpFile, new AbortController().signal);
  const pending = bridge.call('agent_user_input', {idempotency_key:'question',provider:'claude',native_tool:'AskUserQuestion',
    execution_node:'local',questions:[{id:'q',question:'How?',allow_custom:true}]});
  const rejected = assert.rejects(pending, {code:'CANCELLED'});
  await accepted;
  const started = performance.now();
  await gate.deactivate();
  await rejected;
  assert.ok(performance.now() - started < 6500);
  assert.equal(cancelIds.size, 1, 'all cancellation delivery attempts retain one request identity');
});

test('durable bridge follows the replacement endpoint without changing its original capability, and cancellation ends waiting', async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token'), endpointFile = path.join(dir, 'endpoint.json');
  const token = 'x'.repeat(48);
  await fs.writeFile(tokenFile, token);
  let firstSeen!: () => void;
  const firstRequest = new Promise<void>(r => {firstSeen = r;});
  let firstId: unknown;
  let heldSocket: import('node:net').Socket | undefined, holdFirst = true;
  const first = await listen(t, createServer((req) => {
    firstId = req.headers['x-crossnode-request-id'];
    if (holdFirst) heldSocket = req.socket;
    else req.socket.destroy();
    firstSeen();
  }));
  let secondId: unknown, observedToken: unknown;
  const second = await listen(t, createServer((req, res) => {
    secondId = req.headers['x-crossnode-request-id'];observedToken = req.headers.authorization;
    res.end(JSON.stringify({ok:true,result:{data:{status:'succeeded'}}}));
  }));
  await fs.writeFile(endpointFile, JSON.stringify({endpoint:first}));
  const bridge = new BridgeClient({endpoint_file:endpointFile,token_file:tokenFile},{durable:true});
  const lifetime = new AbortController();
  const pending = bridge.call('workspace_info', {}, {signal:lifetime.signal});
  void pending.catch(() => {});
  try {
    await firstRequest;
    await fs.writeFile(tokenFile, 'changed'.repeat(20));
    const temporary = endpointFile + '.tmp';
    await fs.writeFile(temporary, JSON.stringify({endpoint:second}));
    // Publish while the original HTTP call still owns the old route. Releasing
    // that response only afterward makes the retry deterministic on Windows,
    // where replacing a file concurrently with a new read can raise EPERM.
    await fs.rename(temporary, endpointFile);
    holdFirst = false; heldSocket?.destroy();
    await pending;
    assert.equal(firstId, secondId);
    assert.equal(observedToken, 'Bearer ' + token);
    await fs.writeFile(endpointFile, JSON.stringify({endpoint:first}));
    const abort = new AbortController();
    const waiting = bridge.call('workspace_info', {}, {signal:abort.signal});
    const timer = setTimeout(() => abort.abort(), 30);
    try { await assert.rejects(waiting, {code:'CANCELLED'}); }
    finally { clearTimeout(timer); abort.abort(); await Promise.allSettled([waiting]); }
  } finally {
    lifetime.abort(); heldSocket?.destroy(); await Promise.allSettled([pending]);
  }
});

test('default bridge does not retry an uncertain request; definitive durable authorization errors return immediately', async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  let attempts = 0, denied = false;
  const endpoint = await listen(t, createServer((req, res) => {
    attempts++;
    if (!denied) req.socket.destroy();
    else res.writeHead(403).end(JSON.stringify({ok:false,error:{code:'GRANT_REVOKED',message:'Original grant revoked'}}));
  }));
  await assert.rejects(new BridgeClient({endpoint,token_file:tokenFile}).call('workspace_info', {}), {code:'TRANSPORT_UNKNOWN'});
  assert.equal(attempts, 1);
  denied = true;
  await assert.rejects(new BridgeClient({endpoint,token_file:tokenFile},{durable:true}).call('workspace_info', {}), {code:'GRANT_REVOKED'});
  assert.equal(attempts, 2);
});

test('malformed HTTP rejection is not treated as an outage and is not retried', async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  let attempts = 0;
  const endpoint = await listen(t, createServer((_req, res) => {attempts++;res.writeHead(403).end('<html>private login body</html>');}));
  await assert.rejects(new BridgeClient({endpoint,token_file:tokenFile},{durable:true}).call('workspace_info', {}), error => {
    assert.equal((error as {code:string}).code, 'INVALID_RESPONSE');
    assert.doesNotMatch(String(error), /private login body/);
    return true;
  });
  assert.equal(attempts, 1);
});

test('resident gate retains its original turn token while following a re-forwarded durable endpoint', async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token'), endpointFile = path.join(dir, 'endpoint.json');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  let endpoint = await listen(t, createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + 'x'.repeat(48));
    assert.match(String(req.headers['x-crossnode-request-id']), /^[a-f0-9-]{36}$/);
    res.end(JSON.stringify({ok:true,result:{data:{first:true}}}));
  }));
  await fs.writeFile(endpointFile, JSON.stringify({endpoint}));
  const bridgeFile = path.join(dir, 'bridge.json'), mcpFile = path.join(dir, 'mcp.json');
  await fs.writeFile(bridgeFile, JSON.stringify({endpoint_file:endpointFile,token_file:tokenFile}));
  await fs.writeFile(mcpFile, JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['fixture.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridgeFile}}}}));
  const gate = await RuntimeBridgeGate.open(dir, mcpFile);
  dispose(t, () => gate.close());
  const bridge = await gate.activate(mcpFile, new AbortController().signal);
  assert.deepEqual((await bridge.call('workspace_info', {}) as any).data, {first:true});
  endpoint = await listen(t, createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + 'x'.repeat(48));
    res.end(JSON.stringify({ok:true,result:{data:{second:true}}}));
  }));
  await fs.writeFile(tokenFile, 'changed'.repeat(20));
  await fs.writeFile(endpointFile, JSON.stringify({endpoint}));
  assert.deepEqual((await bridge.call('workspace_info', {}) as any).data, {second:true});
});

test('real MCP SDK progress renews its idle deadline while one original local tool waits beyond fifteen seconds', {timeout:26000}, async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token'), bridgeFile = path.join(dir, 'bridge.json');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  let calls = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  dispose(t, () => {for(const timer of timers)clearTimeout(timer);});
  const endpoint = await listen(t, createServer(async (req, res) => {
    for await (const _chunk of req) { /* Read once before replying. */ }
    calls++;
    const timer = setTimeout(() => {timers.delete(timer);res.end(JSON.stringify({ok:true,result:{data:{finished:true}}}));},16050);
    timers.add(timer);
  }));
  await fs.writeFile(bridgeFile, JSON.stringify({endpoint,token_file:tokenFile}));
  const client = new Client({name:'durable-wait-fixture',version:'1'});
  const transport = new StdioClientTransport({command:process.execPath,args:[path.resolve('packages/mcp-bridge/src/main.ts')],
    env:{...(commandEnvironment() as Record<string,string>),CROSSNODE_BRIDGE_CONFIG:bridgeFile,CROSSNODE_GATE_WAIT:'1'},stderr:'pipe'});
  transport.stderr?.on('data', () => {});
  dispose(t, async () => {await client.close();await transport.close();});
  await client.connect(transport);
  const progress: number[] = [];
  const result = await client.callTool({name:'workspace_info',arguments:{}}, undefined, {
    timeout:11000,resetTimeoutOnProgress:true,onprogress:value=>progress.push(value.progress),
  });
  assert.equal(result.isError, false);
  assert.equal(calls, 1);
  assert.ok(progress.some(value => value >= 10));
});

test('durable bridge stops retrying immediately when endpoint_file is revoked by host restart', async t => {
  const dir = await directory(t), tokenFile = path.join(dir, 'token'), endpointFile = path.join(dir, 'endpoint.json');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  const dead = createServer((_req, res) => res.end());
  const deadEndpoint = await listen(t, dead);
  await new Promise<void>(resolve => dead.close(() => resolve()));
  await fs.writeFile(endpointFile, JSON.stringify({ endpoint: deadEndpoint }));

  const progress: string[] = [];
  const bridge = new BridgeClient(
    { endpoint_file: endpointFile, token_file: tokenFile },
    {
      durable: true,
      onProgress: (p) => {
        progress.push(p.state);
        if (p.state === 'waiting_connection') {
          void fs.writeFile(endpointFile, JSON.stringify({ revoked: true, reason: 'host_restarted' }));
        }
      },
    },
  );
  await assert.rejects(bridge.call('workspace_info', {}), { code: 'GRANT_REVOKED' });
  assert.ok(progress.includes('waiting_connection'));

  // Subsequent calls against an already-revoked endpoint fail immediately without retrying.
  await assert.rejects(
    new BridgeClient({ endpoint_file: endpointFile, token_file: tokenFile }, { durable: true }).call('workspace_info', {}),
    { code: 'GRANT_REVOKED' },
  );
});
