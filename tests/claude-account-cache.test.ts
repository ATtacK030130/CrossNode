import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeAccountSnapshots } from '../packages/workbench/src/lib-claude-account-cache.ts';
import type { ClaudeAccount } from '../packages/agent-host/src/claude-account.ts';

type Account = ClaudeAccount & {scope_key?: string};
const account = (email = 'one@example.invalid', scope = 'shared', checked = '2026-11-11T10:00:00Z'): Account => ({
  status: 'available', email, subscription: 'pro', auth_method: 'claude.ai', observed_at: checked,
  checked_at: checked, stale: false, source: 'claude_auth_status', scope_key: scope,
});
function deferred<T>() { let resolve!: (value: T) => void;let reject!: (error: unknown) => void;const promise = new Promise<T>((yes,no) => {resolve=yes;reject=no;});return {promise,resolve,reject}; }

test('remounting an account profile retains its snapshot without another request or loading state', async () => {
  const calls: boolean[] = [];
  const cache = new ClaudeAccountSnapshots(async (_id, refresh) => {calls.push(refresh);return account();});
  const unsubscribe = cache.subscribe('profile', () => {});
  await cache.read('profile');
  const snapshot = cache.snapshot('profile');unsubscribe();
  const leave = cache.subscribe('profile', () => {});
  assert.equal(cache.snapshot('profile'), snapshot);assert.equal(snapshot.loading, false);
  await Promise.resolve();assert.deepEqual(calls, [false]);leave();
});

test('profile aliases share changed account data and concurrent manual refreshes', async () => {
  const forced = deferred<Account>();let refreshes = 0;
  const cache = new ClaudeAccountSnapshots(async (_id, refresh) => refresh ? (refreshes++,forced.promise) : account());
  await cache.read('a');await cache.read('b');
  const first = cache.read('a', true), second = cache.read('b', true);
  await Promise.resolve();assert.equal(refreshes, 1);
  forced.resolve(account('new@example.invalid', 'shared', '2026-11-11T11:00:00Z'));
  await Promise.all([first,second]);
  assert.equal(cache.snapshot('a').data, cache.snapshot('b').data);
  assert.equal(cache.snapshot('b').data?.email, 'new@example.invalid');
});

test('background events read one local snapshot for matching aliases without clearing displayed data', async () => {
  const next = deferred<Account>();const calls: boolean[] = [];let after = false;
  const cache = new ClaudeAccountSnapshots(async (_id, refresh) => {calls.push(refresh);return after ? next.promise : account();});
  await cache.read('a');await cache.read('b');after = true;
  const previous = cache.snapshot('a').data;
  cache.updated('shared', ['a','b']);
  assert.equal(cache.snapshot('a').data, previous);assert.equal(cache.snapshot('b').data, previous);
  next.resolve(account('updated@example.invalid', 'shared', '2026-11-11T11:00:00Z'));
  await cache.read('a');
  assert.deepEqual(calls, [false,false,false]);
  assert.equal(cache.snapshot('b').data?.email, 'updated@example.invalid');
});

test('profile source changes clear its old data and fence a late previous-source response', async () => {
  const old = deferred<Account>();let count = 0;
  const cache = new ClaudeAccountSnapshots(async () => ++count === 1 ? account() : count === 2 ? old.promise : account('new-source@example.invalid', 'other'));
  await cache.read('a');const stale = cache.read('a', true);await Promise.resolve();
  cache.updated('other', ['a']);assert.equal(cache.snapshot('a').data, undefined);
  await cache.read('a');old.resolve(account('late@example.invalid'));
  await stale;
  assert.equal(cache.snapshot('a').data?.email, 'new-source@example.invalid');
});

for (const httpStatus of [401,403]) test('access rejection '+httpStatus+' clears account PII for its scope aliases', async () => {
  let denied = false;
  const cache = new ClaudeAccountSnapshots(async () => {if (denied) throw {httpStatus};return account();});
  await cache.read('a');await cache.read('b');denied = true;
  await cache.read('a', true);
  assert.equal(cache.snapshot('a').data, undefined);assert.equal(cache.snapshot('b').data, undefined);
  assert.equal(cache.snapshot('b').loading, false);
});

test('temporary read failure retains its last display and does not retry on remount', async () => {
  let failed = false,calls = 0;
  const cache = new ClaudeAccountSnapshots(async () => {calls++;if (failed) throw Error('offline');return account();});
  await cache.read('a');failed = true;await cache.read('a', true);
  const leave = cache.subscribe('a', () => {});
  await Promise.resolve();
  assert.equal(cache.snapshot('a').data?.email, 'one@example.invalid');assert.equal(calls, 2);leave();
});

test('a newer credential snapshot wins over a late alias read, even if its request started earlier', async () => {
  const manual = deferred<Account>(), oldAlias = deferred<Account>();
  const cache = new ClaudeAccountSnapshots(async (id, force) => force ? manual.promise : id === 'b' ? oldAlias.promise : account());
  await cache.read('a');const newer = cache.read('a', true), older = cache.read('b');
  manual.resolve(account('fresh@example.invalid','shared','2026-11-11T11:00:00Z'));await newer;
  oldAlias.resolve(account());await older;
  assert.equal(cache.snapshot('a').data?.email, 'fresh@example.invalid');assert.equal(cache.snapshot('b').data?.email, 'fresh@example.invalid');
});

test('manual refresh queued behind a cache-only read still reaches the explicit refresh API', async () => {
  const cached = deferred<Account>();const calls: boolean[] = [];
  const cache = new ClaudeAccountSnapshots(async (_id, force) => {calls.push(force);return force ? account('forced@example.invalid') : cached.promise;});
  const first = cache.read('a'), refresh = cache.read('a', true);
  cached.resolve(account());await Promise.all([first,refresh]);
  assert.deepEqual(calls,[false,true]);assert.equal(cache.snapshot('a').data?.email,'forced@example.invalid');
});

test('management reset refreshes only mounted account scopes with local snapshot reads', async () => {
  const calls: boolean[] = [];
  const cache = new ClaudeAccountSnapshots(async (_id, force) => {calls.push(force);return account();});
  await cache.read('a');await cache.read('b');
  const one = cache.subscribe('a',()=>{}), two = cache.subscribe('b',()=>{});
  cache.reset();await cache.read('a');
  assert.deepEqual(calls,[false,false,false]);one();two();
});
