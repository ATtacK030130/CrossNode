import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../../scripts/fixture.ts';
import { tokenHash } from '../../packages/p0-host/src/hash.ts';
import { RuntimeBridgeGate } from '../../packages/agent-host/src/runtime-bridge-gate.ts';
import { BridgeClient } from '../../packages/mcp-bridge/src/client.ts';
import { CrossnodeClient } from '../../packages/client/src/index.ts';
import type { UserInputRecord } from '../../packages/contracts/src/user-input.ts';

export const recoveryElicitation = {
  mode: 'form' as const, server_name: 'Isolated MCP', message: 'Choose synthetic settings.',
  requested_schema: { type: 'object' as const, properties: {
    label: { type: 'string' as const, title: '项目名称', default: 'synthetic' },
    count: { type: 'integer' as const, title: '副本数量', default: 0, minimum: 0 },
    enabled: { type: 'boolean' as const, title: '启用', default: false },
  }, required: ['label', 'count', 'enabled'] },
};

/** Owns only its temp project. Child death is an actual Host process crash. */
export async function createElicitationRecoveryFixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-elicit-recovery-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const freshToken = randomBytes(32).toString('base64url');
  fixture.config.grants[0].modes = ['read']; fixture.config.grants[0].permission_mode = 'read_only';
  fixture.config.grants.push({ ...fixture.config.grants[0], id: 'fresh-grant', session_id: 'fresh-session', token_hash: tokenHash(freshToken) });
  await fs.writeFile(fixture.hostFile, JSON.stringify(fixture.config));
  let child: ChildProcess, hostUrl = '', ownerUrl = '', childExit: Promise<void>;
  const messages: any[] = [];
  async function start() {
    child = spawn(process.execPath, [path.resolve('tests/helpers/elicitation-recovery-host.ts'), fixture.hostFile], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let errors = ''; child.stderr!.on('data', data => { errors = (errors + data).slice(-3000); });
    childExit = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.on('message', message => messages.push(message));
    const ready: any = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Host startup timed out: ' + errors)), 15000);
      child.once('error', reject); child.once('exit', () => { clearTimeout(timer); reject(new Error('Host exited before startup: ' + errors)); });
      const receive = (message: any) => { if (message.event === 'ready') { clearTimeout(timer); child.off('message', receive); resolve(message); } };
      child.on('message', receive);
    });
    hostUrl = ready.hostUrl; ownerUrl = ready.ownerUrl;
  }
  const command = async (command: string): Promise<any> => {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.off('message', receive); reject(new Error('Fixture IPC timed out: ' + command)); }, 5000);
      const receive = (message: any) => { if (message.id === id) { clearTimeout(timer); child.off('message', receive); message.error ? reject(new Error(message.error.code)) : resolve(message.result); } };
      child.on('message', receive); child.send({ id, command });
    });
  };
  await start();
  let paused = false, dropResult = false, droppedResults = 0;
  const bridgeCalls: Array<{ tool: string; operation_id?: string }> = [];
  const proxy = createServer(async (request, response) => {
    const buffers: Buffer[] = []; for await (const part of request) buffers.push(Buffer.from(part));
    const bytes = Buffer.concat(buffers); let tool = '';
    try { const body = JSON.parse(bytes.toString()); tool = body.tool; bridgeCalls.push({ tool, operation_id: body.arguments?.operation_id }); } catch {}
    if (paused || !hostUrl) { request.socket.destroy(); return; }
    const forward = httpRequest(new URL(request.url!, hostUrl), { method: request.method, headers: request.headers }, upstream => {
      const chunks: Buffer[] = [];
      upstream.on('data', data => chunks.push(data));
      upstream.on('end', () => {
        const body = Buffer.concat(chunks);
        let terminal = false;
        try { terminal = JSON.parse(body.toString()).result?.data?.status === 'succeeded'; } catch {}
        if (dropResult && terminal && tool === 'operations_get') { dropResult = false; droppedResults++; request.socket.destroy(); return; }
        response.writeHead(upstream.statusCode ?? 502, upstream.headers); response.end(body);
      });
    });
    forward.on('error', () => request.socket.destroy()); forward.end(bytes);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const proxyUrl = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  await fs.writeFile(fixture.bridgeFile, JSON.stringify({ endpoint: proxyUrl, token_file: fixture.tokenFile }));
  const mcpConfig = path.join(directory, 'mcp.json');
  await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath, args: ['unused-test-mcp'], env: { CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile } } } }));
  const gate = await RuntimeBridgeGate.open(directory, mcpConfig);
  const abort = new AbortController();
  const bridge = await gate.activate(mcpConfig, abort.signal);
  const client = () => new CrossnodeClient(ownerUrl);
  const scope = { project_id: fixture.config.workspace.id, conversation_id: 'recovery-chat' };
  const input = (key: string) => ({ idempotency_key: key, provider: 'claude', native_tool: 'mcp_elicitation', execution_node: 'synthetic-node', questions: [], elicitation: recoveryElicitation });
  const question = async () => {
    for (let i = 0; i < 100; i++) { const list = await client().call('questions.list', scope); if (list.length) return list[0]; await delay(30); }
    throw new Error('No question arrived.');
  };
  return {
    directory, fixture, gate, bridge, abort, mcpConfig, scope, input, messages, bridgeCalls,
    get ownerUrl() { return ownerUrl; }, get hostUrl() { return hostUrl; }, get droppedResults() { return droppedResults; },
    client, question, inspect: () => command('inspect'), dropNextOwnerReply: () => command('dropOwnerReply'),
    dropNextToolReply: () => { dropResult = true; }, pause: () => { paused = true; }, resume: () => { paused = false; },
    ask: (key = 'recovery-question') => bridge.call('agent_user_input', input(key), { signal: abort.signal }),
    freshBridge: () => new BridgeClient({ endpoint: proxyUrl, token_file: path.join(directory, 'fresh.token') }),
    async prepareFreshBridge() { await fs.writeFile(path.join(directory, 'fresh.token'), freshToken); return new BridgeClient({ endpoint: proxyUrl, token_file: path.join(directory, 'fresh.token') }); },
    async crash() { hostUrl = ''; child.kill('SIGKILL'); await childExit; },
    async restart() { await start(); },
    async close() {
      abort.abort(); await gate.close();
      proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve()));
      if (child.exitCode === null && child.signalCode === null) await command('close');
      await childExit;
      const actual = await fs.realpath(directory);
      assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir())); assert.ok(path.basename(actual).startsWith('crossnode-elicit-recovery-'));
      await fs.rm(actual, { recursive: true });
    },
  };
}
