import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { catalogProfileSchema, emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-catalog-owner-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'grant.token'), 'isolated-turn-authority');
  const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const pool = new ConversationRuntimes({ config: () => node } as any), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const profile = catalogProfileSchema.parse({ provider: 'claude', node_id: 'remote',
    executable: '/fixture/claude', native_config: { kind: 'claude', config_dir: '/home/dev/.claude' } });
  const catalog = emptyModelCatalog('claude');
  catalog.models.push({ id: 'opus', name: 'Opus', reasoning_efforts: [], default_reasoning_effort: null, is_default: true });
  const requests: any[] = [], turns: any[] = [], entries: any[] = [];
  let reply: ((request: any, entry: any) => void) | undefined;
  const emit = (entry: any, value: unknown) => internal.receiver(entry)('stdout', Buffer.from(JSON.stringify(value) + '\n'));
  internal.start = async (entry: any) => {
    entries.push(entry);
    emit(entry, { type: 'crossnode.runtime.ready', protocol_version: 3, control_lease: entry.lease, model_catalog: true });
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => {},
      write: async (_name: string, bytes: string, _atomic: boolean, publish: () => void) => {
        publish(); const request = JSON.parse(bytes); requests.push(request);
        if (reply) reply(request, entry);
        else emit(entry, { type: 'crossnode.runtime.model_catalog', lease: entry.lease,
          session_id: request.session_id, id: request.id, catalog });
      },
      prepareTurn: async (_files: unknown, command: any, prepared: () => void, publish: () => void) => {
        prepared(); publish(); const parsed = JSON.parse(command.bytes); turns.push(parsed);
        emit(entry, { type: 'crossnode.runtime.accepted', id: parsed.id });
        emit(entry, { type: 'crossnode.runtime.done', id: parsed.id, status: 'completed', reusable: true, model_started: true });
      },
    };
  };
  const send = (conversationId = 'chat', id = 'turn') => pool.run({ conversationId,
    args: { id, node_id: 'remote', provider: 'claude', grant_id: 'grant' },
    host: { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() },
    profile: { provider: 'claude', runtime_hash: 'profile', executable: profile.executable,
      executable_args: [], runtime: { web_search: 'disabled', environment_keys: [], native_config: profile.native_config } },
    directory: '/owned/' + conversationId, prompt: 'isolated test', images: [],
    signal: new AbortController().signal, confirmedStop: () => false, onDispatch: () => {}, collect: () => {},
  } as any);
  await send();
  t.after(async () => {
    await pool.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-catalog-owner-'));
    await fs.rm(resolved, { recursive: true });
  });
  return { pool, internal, profile, node, catalog, entries, requests, turns, send, emit,
    reply(value: typeof reply) { reply = value; },
    read: (input = profile, signal = new AbortController().signal) => pool.readModelCatalog(input, signal) };
}

test('resident catalogue reads reuse the exact worker without dispatching another prompt or grant', async t => {
  const f = await fixture(t), entry = f.entries[0];
  const authority = [entry.lease, entry.lastSessionId, entry.binding, entry.active];
  assert.deepEqual(await f.read(), f.catalog);
  assert.equal(f.requests.length, 1); assert.equal(f.turns.length, 1); assert.equal(f.entries.length, 1);
  assert.equal(f.requests[0].action, 'model_catalog'); assert.equal(f.requests[0].text, '');
  assert.equal(f.requests[0].session_id, 'turn');
  assert.deepEqual([entry.lease, entry.lastSessionId, entry.binding, entry.active], authority);
  assert.equal(entry.catalogRequests.size, 0);
  assert.deepEqual(await f.read({ ...f.profile, name: 'Renamed', model: 'sonnet', reasoning_effort: 'high' }), f.catalog);
});

test('same-profile independent directories can use a worker that verifies global configuration scope', async t => {
  const f = await fixture(t); await f.send('other-chat', 'other-turn');
  assert.deepEqual(await f.read(), f.catalog);
  assert.equal(f.requests.length, 1); assert.equal(f.turns.length, 2);
});

test('node execution identity and configuration references cannot borrow another resident catalogue', async t => {
  const f = await fixture(t);
  for (const profile of [
    { ...f.profile, node_id: 'another-node' },
    { ...f.profile, executable: '/other/claude' },
    { ...f.profile, native_config: { kind: 'claude' as const, config_dir: '/other/.claude' } },
    { ...f.profile, environment_keys: ['ANTHROPIC_API_KEY'] },
  ]) assert.equal(await f.read(profile), null);
  f.node.execution_user = 'different-user'; assert.equal(await f.read(), null);
  assert.equal(f.requests.length, 0);
});

test('old or unavailable workers fall back immediately without a control request', async t => {
  const f = await fixture(t), entry = f.entries[0];
  for (const [field, value] of [['catalogSupported', false], ['controlVersion', 2], ['alive', false],
    ['preparing', true], ['transportLost', true]] as const) {
    const old = entry[field]; entry[field] = value;
    assert.equal(await f.read(), null); entry[field] = old;
  }
  assert.equal(f.requests.length, 0);
});

test('metadata receipts require exact request, lease and session; stale frames do not settle a read', async t => {
  const f = await fixture(t); let ignored = 0;
  f.reply((request, entry) => {
    const frame = { type: 'crossnode.runtime.model_catalog', lease: entry.lease,
      session_id: request.session_id, id: request.id, catalog: f.catalog };
    for (const changed of [{ lease: '0'.repeat(48) }, { session_id: 'old-turn' }, { id: 'old-request' }]) {
      f.emit(entry, { ...frame, ...changed });
      assert.equal(entry.catalogRequests.size, 1); ignored++;
    }
    f.emit(entry, frame);
  });
  assert.deepEqual(await f.read(), f.catalog); assert.equal(ignored, 3);
});

test('a failed metadata read does not fail, stop or replay the conversation', async t => {
  const f = await fixture(t), entry = f.entries[0];
  for (const catalog of [null, { ...f.catalog, provider: 'codex' }, { ...f.catalog, private_account: 'must-not-pass' }]) {
    f.reply((request, owner) => f.emit(owner, { type: 'crossnode.runtime.model_catalog', lease: owner.lease,
      session_id: request.session_id, id: request.id, catalog }));
    assert.equal(await f.read(), null); assert.equal(entry.alive, true);
  }
  const abort = new AbortController(); f.reply(() => abort.abort());
  assert.equal(await f.read(f.profile, abort.signal), null);
  assert.equal(f.turns.length, 1); assert.equal(entry.catalogRequests.size, 0);
});

test('closing the owning worker settles pending metadata without affecting another conversation', async t => {
  const f = await fixture(t); await f.send('other-chat', 'other-turn');
  f.reply((_request, entry) => { void f.internal.drop(entry); });
  assert.equal(await f.read(), null);
  assert.equal(f.entries.filter(entry => entry.alive).length, 1);
});

test('a metadata response from a previous turn cannot represent a newly started turn', async t => {
  const f = await fixture(t);
  f.reply((request, entry) => {
    entry.lastSessionId = 'new-turn';
    f.emit(entry, { type: 'crossnode.runtime.model_catalog', lease: entry.lease,
      session_id: request.session_id, id: request.id, catalog: f.catalog });
  });
  assert.equal(await f.read(), null);
  assert.equal(f.entries[0].alive, true);
});
