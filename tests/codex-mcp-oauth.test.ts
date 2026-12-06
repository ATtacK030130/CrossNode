import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodexMcpOAuth } from '../packages/agent-host/src/codex-mcp-oauth.ts';
import type { NativeMcpOAuthResult } from '../packages/contracts/src/native-mcp-oauth.ts';

const authorizationUrl = 'https://auth.example.test/authorize?state=private&redirect_uri=http%3A%2F%2F127.0.0.1%3A4000%2Fcallback';
const completed = (params: Record<string, unknown> = {}) => ({
  method: 'mcpServer/oauthLogin/completed',
  params: { name: 'docs', threadId: 'thread', loginId: 'native-login', success: true, ...params },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function setup(rpc: (method: string, params: unknown) => Promise<unknown>, blocked?: string) {
  const updates: Array<{ id: string; result: NativeMcpOAuthResult }> = [];
  const helper = new CodexMcpOAuth({
    rpc, session: () => 'thread', blocked: () => blocked,
    onUpdate: (id, result) => updates.push({ id, result }),
  });
  return { helper, updates };
}

test('native MCP login preserves parameters and URL but only completion proves success', async () => {
  const calls: unknown[] = [];
  const { helper, updates } = setup(async (method, params) => {
    calls.push({ method, params });
    return { authorizationUrl, loginId: 'native-login' };
  });
  const result = await helper.start('request', 'docs', { scopes: ['docs:read'], clientRegistration: 'dcr', timeoutSecs: 30 });
  assert.deepEqual(calls, [{ method: 'mcpServer/oauth/login', params: { name: 'docs', threadId: 'thread', scopes: ['docs:read'], clientRegistration: 'dcr', timeoutSecs: 30 } }]);
  assert.equal(result.status, 'pending');
  assert.equal(result.authorization_url, authorizationUrl);
  assert.equal(helper.pending, true);
  assert.equal(helper.observe(completed()), true);
  assert.deepEqual(helper.get('request'), { status: 'succeeded', native_session_id: 'thread', server_name: 'docs', login_id: 'native-login' });
  assert.equal(helper.pending, false);
  assert.deepEqual(updates.map(u => [u.id, u.result.status]), [['request', 'pending'], ['request', 'succeeded']]);
  assert.equal(JSON.stringify(updates.at(-1)).includes('private'), false);
});

test('login receipt and completion may arrive in either order', async () => {
  const wait = deferred<unknown>();
  const { helper, updates } = setup(() => wait.promise);
  const request = helper.start('request', 'docs');
  helper.observe(completed());
  wait.resolve({ authorizationUrl, loginId: 'native-login' });
  assert.equal((await request).status, 'succeeded');
  assert.deepEqual(updates.map(u => u.result.status), ['pending', 'succeeded']);
});

test('foreign server, thread and login IDs cannot complete the original attempt', async () => {
  const { helper } = setup(async () => ({ authorizationUrl, loginId: 'native-login' }));
  await helper.start('request', 'docs');
  for (const params of [{ name: 'other' }, { threadId: 'other' }, { loginId: 'other' }, { loginId: null }]) {
    helper.observe(completed(params));
    assert.equal(helper.get('request')!.status, 'pending');
  }
  helper.observe(completed());
  assert.equal(helper.get('request')!.status, 'succeeded');
});

test('app-scoped completion is accepted only with the exact returned native login ID', async () => {
  const wait = deferred<unknown>();
  const { helper } = setup(() => wait.promise);
  const request = helper.start('request', 'docs');
  helper.observe(completed({ threadId: null }));
  wait.resolve({ authorizationUrl, loginId: 'native-login' });
  assert.equal((await request).status, 'succeeded');
  const legacy = setup(async () => ({ authorizationUrl, loginId: null })).helper;
  await legacy.start('legacy', 'docs');
  legacy.observe(completed({ threadId: null, loginId: null }));
  assert.equal(legacy.get('legacy')!.status, 'pending');
  legacy.observe(completed({ loginId: null }));
  assert.equal(legacy.get('legacy')!.status, 'succeeded');
});

test('legacy notification without login ID cannot guess between unresolved attempts', async () => {
  const { helper } = setup(async () => ({ authorizationUrl }));
  await helper.start('first', 'docs');
  await helper.start('second', 'docs');
  helper.observe(completed({ loginId: undefined }));
  for (const id of ['first', 'second']) {
    assert.equal(helper.get(id)!.status, 'unknown');
    assert.equal(helper.get(id)!.reason, 'NATIVE_MCP_OAUTH_CORRELATION_UNCONFIRMED');
  }
});

test('duplicate request IDs coalesce the native start and return independent snapshots', async () => {
  const wait = deferred<unknown>(); let calls = 0;
  const { helper } = setup(() => { calls++; return wait.promise; });
  const first = helper.start('request', 'docs'), second = helper.start('request', 'docs');
  wait.resolve({ authorizationUrl, loginId: 'native-login' });
  assert.deepEqual(await first, await second);
  assert.equal(calls, 1);
  const snapshot = helper.get('request')!; snapshot.status = 'failed';
  assert.equal(helper.get('request')!.status, 'pending');
  assert.equal((await helper.start('request', 'other')).reason, 'IDEMPOTENCY_CONFLICT');
  assert.equal(calls, 1);
  helper.observe(completed());
  assert.equal((await helper.start('request', 'docs')).status, 'succeeded');
});

test('already-aborted or blocked requests do not publish a native login', async () => {
  let calls = 0;
  const { helper } = setup(async () => { calls++; return {}; });
  assert.equal((await helper.start('request', 'docs', { signal: AbortSignal.abort() })).status, 'rejected');
  const blocked = setup(async () => { calls++; return {}; }, 'NATIVE_MCP_RUNTIME_BUSY').helper;
  assert.equal((await blocked.start('request', 'docs')).reason, 'NATIVE_MCP_RUNTIME_BUSY');
  assert.equal(calls, 0);
});

test('abandoning a published wait neither cancels nor replays native login; later progress persists', async () => {
  const wait = deferred<unknown>(), abort = new AbortController(); const methods: string[] = [];
  const { helper, updates } = setup(async method => { methods.push(method); return wait.promise; });
  const request = helper.start('request', 'docs', { signal: abort.signal });
  abort.abort();
  assert.equal((await request).reason, 'NATIVE_MCP_OAUTH_WAIT_ABANDONED');
  const again = helper.start('request', 'docs');
  wait.resolve({ authorizationUrl, loginId: 'native-login' });
  assert.equal((await again).status, 'pending');
  helper.observe(completed());
  assert.equal(helper.get('request')!.status, 'succeeded');
  assert.deepEqual(methods, ['mcpServer/oauth/login']);
  assert.deepEqual(updates.map(u => u.result.status), ['unknown', 'pending', 'succeeded']);
});

test('closing an owner records an unknown outcome and cannot claim native cancellation', async () => {
  const { helper } = setup(async () => ({ authorizationUrl, loginId: 'native-login' }));
  await helper.start('request', 'docs');
  helper.close();
  assert.deepEqual(helper.get('request'), { status: 'unknown', native_session_id: 'thread', server_name: 'docs', login_id: 'native-login', reason: 'NATIVE_MCP_OAUTH_RUNTIME_CLOSED' });
  helper.observe(completed());
  assert.equal(helper.get('request')!.status, 'unknown');
  assert.equal((await helper.start('next', 'docs')).status, 'rejected');
});

test('native failures and timeouts are separate from unknown transport and raw error data is not exposed', async () => {
  for (const [error, expected] of [
    ['user denied access at https://auth.invalid/?code=private', 'NATIVE_MCP_OAUTH_FAILED'],
    ['OAuth timed out: https://auth.invalid/?token=private', 'NATIVE_MCP_OAUTH_TIMEOUT'],
  ]) {
    const { helper } = setup(async () => ({ authorizationUrl, loginId: 'native-login' }));
    await helper.start('request', 'docs');
    helper.observe(completed({ success: false, error }));
    assert.equal(helper.get('request')!.status, 'failed');
    assert.equal(helper.get('request')!.reason, expected);
    assert.equal(JSON.stringify(helper.get('request')).includes('private'), false);
  }
  for (const [error, status, reason] of [
    [{ code: -32601, message: 'private' }, 'rejected', 'NATIVE_MCP_OAUTH_UNSUPPORTED'],
    [{ rpcCode: -32602, message: 'private' }, 'rejected', 'NATIVE_MCP_OAUTH_REJECTED'],
    [new Error('private'), 'unknown', 'NATIVE_MCP_OAUTH_UNCONFIRMED'],
  ] as const) {
    const { helper } = setup(async () => { throw error; });
    assert.deepEqual(await helper.start('request', 'docs'), { native_session_id: 'thread', server_name: 'docs', status, reason });
  }
});

test('malformed native receipts do not open untrusted URL schemes or invent a successful login', async () => {
  for (const receipt of [{ authorizationUrl: 'javascript:alert(1)' }, { authorizationUrl: 'https://user:pass@auth.invalid' }, { authorizationUrl, loginId: 123 }, {}]) {
    const { helper } = setup(async () => receipt);
    const result = await helper.start('request', 'docs');
    assert.equal(result.status, 'unknown');
    assert.equal(result.reason, 'NATIVE_MCP_OAUTH_RECEIPT_INVALID');
    assert.equal(result.authorization_url, undefined);
  }
});

test('unmatched OAuth completions are consumed without leaking raw notifications', () => {
  const { helper, updates } = setup(async () => ({}));
  assert.equal(helper.observe(completed({ name: 'foreign', error: 'secret' })), true);
  assert.equal(helper.observe({ method: 'mcpServer/oauthLogin/completed', params: { error: 'secret' } }), true);
  assert.equal(helper.observe({ method: 'turn/completed' }), false);
  assert.deepEqual(updates, []);
});
