import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  classifyAntigravityRpcError,
  classifyAntigravityText,
  hasProxyEnvironment,
  probeAntigravityService,
  readAntigravityServerLog,
} from '../packages/agent-host/src/antigravity-diagnostics.ts';
import { openAntigravityLogin, validateAntigravityExecutable } from '../packages/agent-host/src/antigravity-login.ts';
import { openAgentLogin } from '../packages/coordinator/src/agent-models.ts';

// Verbatim from an agy 1.5.9 ACP server log with the proxy's TUN mode off.
const offline = 'E1116 14:50:13.558125     127 errorreport.go:307] Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp 172.217.117.4:443: i/o timeout';

test('agy log lines classify network failures before sign-in failures', () => {
  assert.equal(classifyAntigravityText(offline), 'NETWORK_UNREACHABLE');
  assert.equal(classifyAntigravityText('oauth2: cannot fetch token: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'), 'NETWORK_UNREACHABLE');
  assert.equal(classifyAntigravityText('proxyconnect tcp: dial tcp 127.0.0.1:7890: connectex: No connection could be made'), 'NETWORK_UNREACHABLE');
  assert.equal(classifyAntigravityText('oauth2: "invalid_grant" "Token has been expired or revoked."'), 'AUTHENTICATION_REQUIRED');
  assert.equal(classifyAntigravityText('rpc error: code = Unauthenticated desc = not logged in'), 'AUTHENTICATION_REQUIRED');
  // A token refresh that could not connect is still a network problem.
  assert.equal(classifyAntigravityText(offline + '\nUnauthenticated'), 'NETWORK_UNREACHABLE');
  assert.equal(classifyAntigravityText('I1116 server started'), null);
  assert.equal(classifyAntigravityRpcError({ code: -32000, message: 'Authentication required' }), 'AUTHENTICATION_REQUIRED');
  assert.equal(classifyAntigravityRpcError({ code: -32603, message: 'internal', data: offline }), 'NETWORK_UNREACHABLE');
  assert.equal(classifyAntigravityRpcError({ code: -32603, message: 'internal' }), null);
  assert.equal(classifyAntigravityRpcError('nope'), null);
});

test('agy startup pre-auth noise does not misclassify post-auth failures as signed out', () => {
  const preAuthBoot = [
    'E1122 00:01:15.695900  98 errorreport.go:282] error getting token source: You are not logged into Antigravity.',
    'W1122 00:01:15.733338 184 rpcs_plugin_auth.go:110] Not reloading plugin MCP servers: cannot get the signed-in user: error getting token source: You are not logged into Antigravity.',
    'I1122 00:01:15.761369 226 keyring.go:64] keyringAuth: loaded token, expiry=2026-11-22 00:47:14 +0800 CST expired=false',
    'I1122 00:01:15.761369  30 auth.go:157] ChainedAuth: authenticated via keyring (effective: keyring)',
    'I1122 00:01:15.761891  30 server_oauth.go:226] OAuth: authenticated successfully as owner@example.com',
  ].join('\n');

  // Proxy/TLS EOF after keyring sign-in is a network drop, not a logout.
  assert.equal(
    classifyAntigravityText(
      preAuthBoot +
        '\nE1122 00:01:17.650119  30 server.go:762] failed to get model config: failed to get load code assist response: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF',
    ),
    'NETWORK_UNREACHABLE',
  );

  // Non-network errors after sign-in (e.g. context canceled, region error) return null rather than AUTHENTICATION_REQUIRED.
  assert.equal(
    classifyAntigravityText(
      preAuthBoot +
        '\nE1121 23:54:05.258992  55 server.go:762] failed to get model config: failed to get load code assist response: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": context canceled',
    ),
    null,
  );

  // Genuine post-auth revocation/expiry is still detected.
  assert.equal(
    classifyAntigravityText(
      preAuthBoot +
        '\nW1122 00:02:00.000000  30 cache.go:169] refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."',
    ),
    'AUTHENTICATION_REQUIRED',
  );

  // Genuine signed-out boot without OAuth/ChainedAuth success still reports AUTHENTICATION_REQUIRED.
  assert.equal(
    classifyAntigravityText(
      'I1121 22:52:31.495758 176 server.go:4889] Auth succeeded, refreshing features and managers\n' +
        'W1121 22:52:31.518101 204 composite_token_storage.go:586] Failed to load stored token from keyring\n' +
        'I1121 22:52:31.518101  84 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.',
    ),
    'AUTHENTICATION_REQUIRED',
  );
});

test('proxy variables disable the direct reachability probe', () => {
  assert.equal(hasProxyEnvironment({}), false);
  assert.equal(hasProxyEnvironment({ HTTPS_PROXY: 'socks5://127.0.0.1:1080' }), true);
  assert.equal(hasProxyEnvironment({ all_proxy: 'http://127.0.0.1:7890' }), true);
});

test('reachability probe uses a plain TCP connect and never reports an outage on cancel', async t => {
  const server = net.createServer(socket => socket.destroy());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as net.AddressInfo).port;
  assert.equal(await probeAntigravityService(3000, ['127.0.0.1'], undefined, port), true);
  const closed = net.createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const closedPort = (closed.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => closed.close(() => resolve()));
  assert.equal(await probeAntigravityService(3000, ['127.0.0.1'], undefined, closedPort), false);
  assert.equal(await probeAntigravityService(1000, []), false);
  const controller = new AbortController();
  const pending = probeAntigravityService(60000, ['192.0.2.1'], controller.signal);
  controller.abort();
  assert.equal(await pending, true, 'cancellation never reports an outage');
});

test('server log reader prefers this process and ignores older sessions', async (t: TestContext) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-log-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'acp-server-20261116_000000-111.log'), 'other session\n');
  await fs.writeFile(path.join(directory, 'acp-server-20261116_000001-222.log'), offline + '\n');
  await fs.writeFile(path.join(directory, 'unrelated.log'), 'ignored\n');
  assert.match(await readAntigravityServerLog(directory, 222, Date.now()), /dial tcp/);
  assert.equal(await readAntigravityServerLog(directory, 999, Date.now() + 60000), '');
  assert.equal(await readAntigravityServerLog(path.join(directory, 'missing'), 1, 0), '');
});

async function fakeAgy(t: TestContext, name = process.platform === 'win32' ? 'agy.exe' : 'agy') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode agy login '));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, name);
  await fs.writeFile(file, '');
  return file;
}

function recordingSpawner(outcome: 'spawn' | 'error' = 'spawn') {
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const spawner = ((command: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => outcome === 'spawn' ? child.emit('spawn') : child.emit('error', new Error('ENOENT')));
    return child;
  }) as never;
  return { calls, spawner };
}

test('sign-in only launches an absolute, existing agy binary without shell metacharacters', async t => {
  const agy = await fakeAgy(t);
  assert.equal(await validateAntigravityExecutable(agy), path.normalize(agy));
  for (const bad of [undefined, '', 'agy.exe', path.join(path.dirname(agy), 'missing', 'agy.exe'),
    path.join(path.dirname(agy), 'agy&calc.exe'), path.join(path.dirname(agy), 'agy".exe')])
    await assert.rejects(validateAntigravityExecutable(bad), { code: 'EXECUTABLE_UNAVAILABLE' });
  const other = await fakeAgy(t, 'node.exe');
  await assert.rejects(validateAntigravityExecutable(other), { code: 'NATIVE_CONFIG_INVALID' });
});

test('Windows sign-in opens agy in its own console window', async t => {
  const agy = await fakeAgy(t);
  const { calls, spawner } = recordingSpawner();
  let clock = 1_000_000;
  const result = await openAntigravityLogin(agy, { platform: 'win32', spawner, now: () => clock, proxy: false });
  assert.deepEqual(result, { launched: true, command: `& "${path.normalize(agy)}"`, reason: null });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.deepEqual(call.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(call.args[3], /^"start "Antigravity CLI"( \/d ".+")? ".+""$/);
  assert.ok(call.args[3].includes(`"${path.normalize(agy)}"`), 'program path is quoted (it contains spaces)');
  assert.equal(call.options.windowsVerbatimArguments, true);
  assert.equal(call.options.windowsHide, false);
  assert.equal(call.options.detached, true);
  const env = call.options.env as NodeJS.ProcessEnv;
  assert.equal(env.USERPROFILE, process.env.USERPROFILE, 'runs with the owner environment, not the isolated agent home');
  assert.equal(env.APPDATA, process.env.APPDATA);
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  // A double click does not open two windows.
  clock += 1000;
  assert.equal((await openAntigravityLogin(agy, { platform: 'win32', spawner, now: () => clock, proxy: false })).reason, 'RECENTLY_OPENED');
  clock += 10_000;
  assert.equal((await openAntigravityLogin(agy, { platform: 'win32', spawner, now: () => clock, proxy: false })).launched, true);
  assert.equal(calls.length, 2);
});

test('Windows sign-in passes the local system proxy that agy would otherwise ignore', async t => {
  const agy = await fakeAgy(t);
  const { calls, spawner } = recordingSpawner();
  const saved = { https: process.env.HTTPS_PROXY, all: process.env.ALL_PROXY, http: process.env.HTTP_PROXY };
  delete process.env.HTTPS_PROXY; delete process.env.ALL_PROXY; delete process.env.HTTP_PROXY;
  t.after(() => { for (const [key, value] of [['HTTPS_PROXY', saved.https], ['ALL_PROXY', saved.all], ['HTTP_PROXY', saved.http]] as const)
    if (value !== undefined) process.env[key] = value; });
  const result = await openAntigravityLogin(agy, { platform: 'win32', spawner, now: () => 50_000_000, proxy: {
    readSystemProxy: async () => ({ enabled: true, server: '127.0.0.1:16410' }), socks5: async () => true } });
  assert.equal(result.command, `$env:HTTPS_PROXY='socks5://127.0.0.1:16410'; & "${path.normalize(agy)}"`);
  assert.equal((calls[0].options.env as NodeJS.ProcessEnv).HTTPS_PROXY, 'socks5://127.0.0.1:16410');
});

test('macOS opens Terminal; other platforms get the command to run by hand', async t => {
  const agy = await fakeAgy(t, 'agy');
  const mac = recordingSpawner();
  const opened = await openAntigravityLogin(agy, { platform: 'darwin', spawner: mac.spawner, now: () => 5, proxy: false });
  assert.equal(opened.launched, true);
  assert.deepEqual(mac.calls[0].args, ['-a', 'Terminal', path.normalize(agy)]);
  const linux = recordingSpawner();
  const manual = await openAntigravityLogin(agy, { platform: 'linux', spawner: linux.spawner });
  assert.deepEqual([manual.launched, manual.reason], [false, 'PLATFORM_UNSUPPORTED']);
  assert.equal(linux.calls.length, 0);
  const failing = recordingSpawner('error');
  const other = await fakeAgy(t, 'agy');
  assert.equal((await openAntigravityLogin(other, { platform: 'darwin', spawner: failing.spawner, now: () => 9 })).reason, 'LAUNCH_FAILED');
});

test('the sign-in API is limited to local Antigravity profiles', async () => {
  await assert.rejects(openAgentLogin({ profile: { node_id: 'local', provider: 'codex', executable: 'C:\\x\\agy.exe' } }),
    { code: 'INVALID_REQUEST' });
  await assert.rejects(openAgentLogin({ profile: { node_id: 'server-1', provider: 'antigravity', executable: '/usr/bin/agy' } }),
    { code: 'AGENT_PLATFORM_UNSUPPORTED' });
  await assert.rejects(openAgentLogin({ profile: { node_id: 'local', provider: 'antigravity', executable: 'relative/agy' } }));
  await assert.rejects(openAgentLogin({ profile: { node_id: 'local', provider: 'antigravity' } }), { code: 'EXECUTABLE_UNAVAILABLE' });
  await assert.rejects(openAgentLogin({ profile: { node_id: 'local', provider: 'antigravity' }, extra: true }));
});
