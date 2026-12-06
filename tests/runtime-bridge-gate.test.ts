import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { RuntimeBridgeGate } from '../packages/agent-host/src/runtime-bridge-gate.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { PROTOCOL_VERSION } from '../packages/contracts/src/index.ts';
import { runtimeConfigurationStamp } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { runtimeSettingsSchema } from '../packages/agent-host/src/runtime-settings.ts';

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-runtime-gate-'));
  const calls: Array<{ token: string | undefined; tool: string }> = [];
  let abandonedCalls = 0;
  let blocked = false;
  let entered: (() => void) | undefined;
  const server = createServer(async (request, response) => {
    response.once('close', () => { if (!response.writableFinished) abandonedCalls++; });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    calls.push({ token: request.headers.authorization, tool: body.tool });
    entered?.();
    if (blocked) return;
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({ ok: true, result: { data: { token: request.headers.authorization } } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const mcp = async (name: string) => {
    const tokenFile = path.join(directory, name + '.token');
    const bridgeFile = path.join(directory, name + '.bridge.json');
    const mcpFile = path.join(directory, name + '.mcp.json');
    await fs.writeFile(tokenFile, name.repeat(40));
    await fs.writeFile(bridgeFile, JSON.stringify({ endpoint, token_file: tokenFile }));
    await fs.writeFile(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['synthetic-mcp.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: bridgeFile },
          },
        },
      }),
    );
    return { tokenFile, mcpFile };
  };
  const first = await mcp('a');
  const second = await mcp('b');
  const gate = await RuntimeBridgeGate.open(directory, first.mcpFile);
  const transport = new BridgeClient(JSON.parse(await fs.readFile(gate.bridgeConfig, 'utf8')));
  t.after(async () => {
    await gate.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const absolute = path.resolve(directory);
    assert.equal(path.dirname(absolute), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(absolute).startsWith('crossnode-runtime-gate-'));
    await fs.rm(absolute, { recursive: true });
  });
  return {
    directory,
    gate,
    transport,
    first,
    second,
    calls,
    abandoned: () => abandonedCalls,
    unblock: () => { blocked = false; },
    block() {
      blocked = true;
      return new Promise<void>((resolve) => {
        entered = resolve;
      });
    },
  };
}

test('resident MCP gate has no idle authority, freezes each turn token, and refuses the old bridge', async (t) => {
  const f = await fixture(t);
  const first = await f.gate.activate(f.first.mcpFile, new AbortController().signal);
  await fs.writeFile(f.first.tokenFile, 'changed'.repeat(40));
  await f.transport.call('workspace_info', {});
  assert.equal(f.calls.at(-1)?.token, 'Bearer ' + 'a'.repeat(40));
  await assert.rejects(f.gate.activate(f.second.mcpFile, new AbortController().signal), {
    code: 'BUSY',
  });
  await f.gate.deactivate();
  await assert.rejects(first.call('workspace_info', {}), { code: 'GRANT_REVOKED' });
  const second = await f.gate.activate(f.second.mcpFile, new AbortController().signal);
  await second.call('workspace_info', {});
  await f.transport.call('workspace_info', {});
  assert.deepEqual(
    f.calls.map((call) => call.token),
    ['Bearer ' + 'a'.repeat(40), 'Bearer ' + 'b'.repeat(40), 'Bearer ' + 'b'.repeat(40)],
  );
  await f.gate.deactivate();
  await assert.rejects(f.transport.call('workspace_info', {}), { code: 'GRANT_REVOKED' });
  assert.equal(f.gate.poisoned, true);
  assert.equal(
    (await fs.readdir(f.directory)).filter((name) => name.includes('.epoch-')).length,
    0,
  );
});

test('durable image delivery reports scoped aggregate progress and keeps the original capability', async t => {
  const f = await fixture(t);
  const mcp = JSON.parse(await fs.readFile(f.first.mcpFile, 'utf8'));
  const filename = mcp.mcpServers.crossnode.env.CROSSNODE_BRIDGE_CONFIG;
  const config = JSON.parse(await fs.readFile(filename, 'utf8'));
  const endpointFile = path.join(f.directory, 'durable-endpoint.json');
  await fs.writeFile(endpointFile, JSON.stringify({endpoint:config.endpoint}));
  await fs.writeFile(filename, JSON.stringify({endpoint_file:endpointFile,token_file:config.token_file}));
  const progress: unknown[] = [];
  await f.gate.activate(f.first.mcpFile, new AbortController().signal, {onImageTransfer: value => progress.push(value)});
  await f.transport.call('images_read', {paths:['fixture.png']});
  assert.equal((progress[0] as any).phase, 'transferring_images');
  assert.deepEqual(progress.at(-1), {phase:'waiting_model'});
  assert.deepEqual(f.calls.map(value => value.token), ['Bearer ' + 'a'.repeat(40)]);
  assert.doesNotMatch(JSON.stringify(progress), /request_id|token|fixture\.png/);
  await f.gate.deactivate();
  const before = progress.length;
  await assert.rejects(f.transport.call('images_read', {paths:['fixture.png']}), {code:'GRANT_REVOKED'});
  assert.equal(progress.length, before);
});

test('deactivate cancels and drains an old in-flight tool without replaying it under the next turn', async (t) => {
  const f = await fixture(t);
  assert.equal(f.gate.idleForRetirement, true);
  await f.gate.activate(f.first.mcpFile, new AbortController().signal);
  assert.equal(f.gate.idleForRetirement, false);
  const entered = f.block();
  const request = f.transport.call('workspace_info', {});
  const rejected = assert.rejects(request);
  await entered;
  const draining = f.gate.deactivate();
  assert.equal(f.gate.idleForRetirement, false, 'revocation does not imply calls have drained');
  await draining;
  await rejected;
  assert.equal(f.gate.idleForRetirement, true);
  await f.gate.activate(f.second.mcpFile, new AbortController().signal);
  assert.deepEqual(
    f.calls.map((call) => call.token),
    ['Bearer ' + 'a'.repeat(40)],
  );
});

test('cancelling one native HTTP image call stops its download without ending the owning turn', async t => {
  const f = await fixture(t);
  await f.gate.activate(f.first.mcpFile, new AbortController().signal);
  const entered = f.block(), cancel = new AbortController();
  const request = f.transport.call('images_read', {paths:['fixture.png']}, {signal:cancel.signal});
  const rejected = assert.rejects(request, {code:'CANCELLED'});
  await entered; cancel.abort(); await rejected;
  for (let n = 0; n < 100 && !f.abandoned(); n++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.abandoned(), 1, 'the gate must abort this request immediately, without waiting for turn cancellation');
  f.unblock();
  await f.transport.call('workspace_info', {});
  assert.deepEqual(f.calls.map(value => value.tool), ['images_read','workspace_info']);
  assert.ok(f.calls.every(value => value.token === 'Bearer ' + 'a'.repeat(40)));
  assert.equal(f.gate.poisoned, false);
});

test('planning blocks mutating tools through both transports and default restores per-turn authority', async t => {
  const f=await fixture(t);
  const bridge=await f.gate.activate(f.first.mcpFile,new AbortController().signal,{mode:'plan'});
  await bridge.call('workspace_info',{});
  for(const name of ['changes_apply','commands_exec','mcp_call','browser_release','team_assign'] as const)
    await assert.rejects(bridge.call(name,{}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.transport.call('browser_release',{browser_id:'fixture'}),{code:'SCOPE_DENIED'});
  assert.equal(f.calls.length,1);
  await f.gate.deactivate();
  const next=await f.gate.activate(f.second.mcpFile,new AbortController().signal,{mode:'default'});
  await next.call('commands_exec',{});
  assert.equal(f.calls.at(-1)?.tool,'commands_exec');
});

test('compaction cannot use any project tool even with an otherwise valid grant', async t => {
  const f=await fixture(t);
  const bridge=await f.gate.activate(f.first.mcpFile,new AbortController().signal,{disableTools:true});
  await assert.rejects(bridge.call('workspace_info',{}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.transport.call('workspace_info',{}),{code:'SCOPE_DENIED'});
  assert.equal(f.calls.length,0);
});

test('the turn AbortSignal fences direct Codex bridge calls as well as MCP HTTP calls', async (t) => {
  const f = await fixture(t);
  const abort = new AbortController();
  const bridge = await f.gate.activate(f.first.mcpFile, abort.signal);
  const entered = f.block();
  const request = bridge.call('workspace_info', {});
  const rejected = assert.rejects(request, { code: 'CANCELLED' });
  await entered;
  abort.abort();
  await rejected;
  await assert.rejects(bridge.call('workspace_info', {}), { code: 'GRANT_REVOKED' });
  await f.gate.deactivate();
  assert.equal(f.calls.length, 1);
});

test('gate validates its own transport capability and rejects unsupported tools', async (t) => {
  const f = await fixture(t);
  const request = (token: string, tool: string) =>
    fetch(f.gate.endpoint + '/v1/invoke', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol_version: PROTOCOL_VERSION, tool, arguments: {} }),
    });
  assert.equal((await request('invalid', 'workspace_info')).status, 401);
  await f.gate.activate(f.first.mcpFile, new AbortController().signal);
  const token = await fs.readFile(f.gate.tokenFile, 'utf8');
  assert.equal((await request(token, 'not_a_tool')).status, 403);
  assert.equal(f.calls.length, 0);
  await f.gate.close();
  assert.equal(
    (await fs.readdir(f.directory)).filter((name) => name.startsWith('.runtime-gate-')).length,
    0,
  );
});

test('runtime config stamp detects external configuration and credential rotation but ignores session history', async (t) => {
  const f = await fixture(t);
  const home = path.join(f.directory, 'native-codex');
  await fs.mkdir(home);
  const input = {
    provider: 'codex' as const,
    executable: process.execPath,
    runtime: runtimeSettingsSchema.parse({ native_config: { kind: 'codex', home } }),
  };
  const empty = await runtimeConfigurationStamp(input);
  await fs.writeFile(path.join(home, 'config.toml'), 'model="first"');
  const configured = await runtimeConfigurationStamp(input);
  assert.notEqual(configured, empty);
  await fs.mkdir(path.join(home, 'sessions'));
  await fs.writeFile(path.join(home, 'sessions', 'history.jsonl'), 'irrelevant history');
  assert.equal(await runtimeConfigurationStamp(input), configured);
  await fs.writeFile(path.join(home, 'auth.json'), 'synthetic-private-secret');
  const rotated = await runtimeConfigurationStamp(input);
  assert.notEqual(rotated, configured);
  assert.ok(!rotated.includes('synthetic-private-secret'));
  await fs.unlink(path.join(home, 'auth.json'));
  assert.equal(await runtimeConfigurationStamp(input), configured);
});

test('DSH native profile metadata is watched without watching the controlled runtime lease or sessions', async (t) => {
  const f = await fixture(t);
  const nativeHome = path.join(f.directory, 'native-dsh');
  const ownedHome = path.join(f.directory, 'controlled-dsh');
  const profile = path.join(nativeHome, 'profiles', 'web');
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(ownedHome);
  const input = {
    provider: 'dsh' as const,
    executable: process.execPath,
    runtime: runtimeSettingsSchema.parse({
      native_config: { kind: 'dsh', home: nativeHome, provider: 'synthetic' },
      dsh: { home: ownedHome, profile: 'crossnode', provider: 'synthetic' },
    }),
  };
  const initial = await runtimeConfigurationStamp(input);
  await fs.writeFile(path.join(ownedHome, '.crossnode-running'), 'owned-lease');
  await fs.mkdir(path.join(ownedHome, 'sessions'));
  assert.equal(await runtimeConfigurationStamp(input), initial);
  await fs.writeFile(path.join(profile, 'cordis.patch.yml'), '[]');
  const patched = await runtimeConfigurationStamp(input);
  assert.notEqual(patched, initial);
  await fs.writeFile(path.join(nativeHome, '.credentials.yaml'), 'synthetic');
  assert.notEqual(await runtimeConfigurationStamp(input), patched);
});
