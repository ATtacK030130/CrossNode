import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { skillDefinitionSchema } from '../packages/extensions/src/contracts.ts';
import type { SkillDownloadReady, SkillDownloadResult } from '../packages/extensions/src/skill-download.ts';
import type { SkillInstallJob } from '../packages/coordinator/src/skill-installs.ts';
import type { RevocationReason } from '../packages/p0-host/src/store.ts';

const source = 'https://example.test/install-api/SKILL.md';
const pause = (ms = 5) => new Promise<void>(resolve => setTimeout(resolve, ms));
function ready(id = 'api-managed-skill'): SkillDownloadReady {
  return { status: 'ready', source_url: source, warnings: [], definition: skillDefinitionSchema.parse({
    id, kind: 'skill', metadata: { name: 'API managed skill', description: 'Synthetic instructions.', version: '1.0.0' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# API skill\nUse the authorized local project.' }],
  }) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function until(read: () => boolean, label: string) {
  const end = Date.now() + 3000;
  while (!read()) {
    if (Date.now() > end) assert.fail('Timed out: ' + label);
    await pause();
  }
}
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-skill-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host);
  const download = t.mock.method(backend.skillInstalls.client, 'download', async (): Promise<SkillDownloadResult> => ready());
  t.after(async () => {
    await backend.close(); await host.close();
    const absolute = await fs.realpath(directory);
    assert.equal(path.dirname(absolute), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(absolute).startsWith('crossnode-skill-api-'));
    await fs.rm(absolute, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown> = {}, requestId = randomUUID()) =>
    (await backend.invoke({ api_version: '1', request_id: requestId, method, params }) as { data: any }).data;
  const project_id = fixture.config.workspace.id;
  async function session(id: string, chatId?: string, disabled_extension_ids: string[] = []) {
    const grant = await call('grants.issue', { project_id, session_id: id, modes: ['read', 'execute'],
      permission_mode: 'full_access', full_access_confirmed: true });
    const bridge = JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8'));
    const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
    const snapshot = backend.extensionRegistry.resolve({ project_id, session_id: id, provider: 'claude', disabled_extension_ids }).snapshot!;
    const catalog = backend.extensions.freezeCatalog(snapshot);
    const now = new Date().toISOString();
    backend.db.prepare(`INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at,extension_snapshot_json,extension_catalog_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, project_id, 'synthetic-remote-linux', grant.id, 'claude', id,
        'synthetic-request', '{}', 'running', now, now, JSON.stringify(snapshot), JSON.stringify(catalog));
    if (chatId) backend.db.prepare(`INSERT INTO conversation_turns
      (id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id, chatId, id, 'synthetic-request', 'Install this skill.', 'running', grant.id, now, now);
    return {
      id, grant, snapshot,
      invoke: async (tool: string, args: Record<string, unknown> = {}) =>
        (await host.invoke(token, { protocol_version: '0.1', tool, arguments: args }) as { data: any }).data,
      finish(status: string, reason?: RevocationReason) {
        backend.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run(status, id);
        backend.db.prepare('UPDATE conversation_turns SET status=? WHERE id=?').run(status, id);
        if (reason) host.store.revoke(grant.id, reason);
      },
    };
  }
  async function terminal(id: string): Promise<SkillInstallJob> {
    await until(() => ['installed', 'failed', 'cancelled'].includes(backend.skillInstalls.status(id).state), 'terminal installation');
    return call('skills.install_status', { install_id: id });
  }
  return { backend, host, call, download, project_id, session, terminal };
}

test('owner installation RPC is idempotent, lists status, registers assignments and cancels pending work', async t => {
  const f = await setup(t);
  const requestId = randomUUID();
  const params = { source, scope: { type: 'project', target_id: f.project_id } };
  const first = await f.call('skills.install', params, requestId);
  assert.deepEqual(await f.call('skills.install', params, requestId), first);
  await assert.rejects(f.call('skills.install', { ...params, source: 'https://example.test/other/SKILL.md' }, requestId), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal((await f.terminal(first.id)).state, 'installed');
  assert.equal(f.download.mock.callCount(), 1);
  assert.equal((await f.call('extensions.list')).length, 1);
  assert.deepEqual((await f.call('extension_bindings.list'))[0].definition.scope, params.scope);
  assert.equal((await f.call('skills.installs'))[0].id, first.id);

  const gate = deferred<SkillDownloadResult>();
  let started = false;
  f.download.mock.mockImplementation(async () => { started = true; return gate.promise; });
  const pending = await f.call('skills.install', { source: 'https://example.test/second/SKILL.md' });
  await until(() => started, 'pending owner download');
  const cancelId = randomUUID();
  const cancelled = await f.call('skills.install_cancel', { install_id: pending.id }, cancelId);
  assert.equal(cancelled.state, 'cancelled');
  assert.deepEqual(await f.call('skills.install_cancel', { install_id: pending.id }, cancelId), cancelled);
  gate.resolve(ready('must-not-be-installed'));
  await f.backend.skillInstalls.close();
  assert.equal((await f.call('extensions.list')).length, 1);
});

test('remote Agent host tools install on the coordinator and immediately read assigned skill resources', async t => {
  const f = await setup(t);
  const agent = await f.session('remote-agent-session');
  const before = JSON.stringify(agent.snapshot);
  const args = { source, idempotency_key: 'install-from-agent' };
  const operation = await agent.invoke('skills_install', args);
  assert.equal(operation.status, 'succeeded');
  assert.equal(operation.result.state, 'downloading');
  const replay = await agent.invoke('skills_install', args);
  assert.equal(replay.id, operation.id);
  assert.equal(replay.result.id, operation.result.id);
  const installed = await f.terminal(operation.result.id);
  assert.equal(installed.state, 'installed');
  assert.equal((await agent.invoke('skills_install_status', { install_id: installed.id })).state, 'installed');
  const catalog = await agent.invoke('extensions_list');
  assert.equal(catalog.extensions[0].id, 'api-managed-skill');
  const content = await agent.invoke('skills_read', { extension_id: 'api-managed-skill' });
  assert.equal(content.content, ready().definition.files[0].content);
  assert.equal(f.download.mock.callCount(), 1);
  assert.equal(JSON.stringify(f.backend.extensions.sessionSnapshot(agent.id)), before);
  const next = f.backend.extensionRegistry.resolve({ project_id: f.project_id, provider: 'claude', session_id: 'next-turn' }).snapshot!;
  assert.equal(f.backend.extensions.runtimeHash(agent.snapshot, f.backend.extensions.freezeCatalog(agent.snapshot)),
    f.backend.extensions.runtimeHash(next, f.backend.extensions.freezeCatalog(next)));
  agent.finish('succeeded', 'session_finished');
});

test('later turns in the same chat can inspect and cancel its installation while other chats cannot', async t => {
  const f = await setup(t);
  const gate = deferred<SkillDownloadResult>();
  f.download.mock.mockImplementation(async () => gate.promise);
  const original = await f.session('source-turn', 'chat-one');
  const install = (await original.invoke('skills_install', { source, idempotency_key: 'source-install' })).result;
  const next = await f.session('next-turn', 'chat-one');
  const other = await f.session('other-turn', 'chat-two');
  original.finish('succeeded', 'session_finished');
  assert.equal((await next.invoke('skills_install_status', { install_id: install.id })).id, install.id);
  await assert.rejects(other.invoke('skills_install_status', { install_id: install.id }), { code: 'NOT_FOUND' });
  const deniedCancel = await other.invoke('skills_install_cancel', { install_id: install.id, idempotency_key: 'foreign-cancel' });
  assert.equal(deniedCancel.status, 'failed');
  assert.equal(deniedCancel.result.error.code, 'NOT_FOUND');
  const cancelled = await next.invoke('skills_install_cancel', { install_id: install.id, idempotency_key: 'same-chat-cancel' });
  assert.equal(cancelled.status, 'succeeded');
  assert.equal(cancelled.result.state, 'cancelled');
  gate.resolve(ready());
  await f.backend.skillInstalls.close();
  assert.equal(f.backend.extensionRegistry.list().length, 0);
});

test('a completed reply can leave local Skillry login pending and finish after session_finished revocation', async t => {
  const f = await setup(t);
  let authenticated = false;
  f.download.mock.mockImplementation(async () => authenticated ? ready() : { status: 'authentication_required' as const, provider: 'skillry' as const });
  t.mock.method(f.backend.skillInstalls.client, 'connectSkillry', async () => ({ status: 'pending' as const,
    verification_url: 'https://skillry.dev/device', user_code: 'LOCAL-CODE',
    expires_at: new Date(Date.now() + 60_000).toISOString(), poll_after_seconds: 0.03 }));
  t.mock.method(f.backend.skillInstalls.client, 'pollSkillry', async () => { authenticated = true; return { status: 'connected' as const }; });
  const agent = await f.session('login-turn', 'login-chat');
  const install = (await agent.invoke('skills_install', { source: 'skillry:api-managed-skill', idempotency_key: 'login-install' })).result;
  await until(() => f.backend.skillInstalls.status(install.id).state === 'authentication_required', 'sign-in needed');
  agent.finish('succeeded', 'session_finished');
  assert.equal(f.host.store.revocationReason(agent.grant.id), 'session_finished');
  assert.equal((await f.terminal(install.id)).state, 'installed');
  assert.equal(f.backend.extensionRegistry.list().length, 1);
  const next = await f.session('login-followup', 'login-chat');
  assert.equal((await next.invoke('skills_install_status', { install_id: install.id })).state, 'installed');
  assert.equal((await next.invoke('skills_read', { extension_id: 'api-managed-skill' })).content, ready().definition.files[0].content);
});

test('a follow-up turn waiting on the same installation reads its receipt without mutating its empty snapshot', async t => {
  const f = await setup(t);
  const gate = deferred<SkillDownloadResult>();
  f.download.mock.mockImplementation(async () => gate.promise);
  const original = await f.session('original-install', 'install-chat');
  const install = (await original.invoke('skills_install', { source, idempotency_key: 'install-across-turns' })).result;
  original.finish('succeeded', 'session_finished');
  const followup = await f.session('waiting-followup', 'install-chat');
  const unrelated = await f.session('unrelated', 'another-chat');
  const disabled = await f.session('explicitly-disabled', 'install-chat', ['api-managed-skill']);
  const snapshotBefore = JSON.stringify(followup.snapshot);
  assert.equal(followup.snapshot.extensions.length, 0);
  gate.resolve(ready());
  assert.equal((await f.terminal(install.id)).state, 'installed');
  assert.equal((await followup.invoke('skills_read', { extension_id: 'api-managed-skill' })).content, ready().definition.files[0].content);
  assert.equal(JSON.stringify(f.backend.extensions.sessionSnapshot(followup.id)), snapshotBefore);
  await assert.rejects(unrelated.invoke('skills_read', { extension_id: 'api-managed-skill' }), { code: 'SCOPE_DENIED' });
  await assert.rejects(disabled.invoke('skills_read', { extension_id: 'api-managed-skill' }), { code: 'SCOPE_DENIED' });
});

test('owner revocation and cancelled sessions prevent deferred downloads from committing', async t => {
  for (const reason of ['owner_revoked', 'cancelled'] as const) await t.test(reason, async t => {
    const f = await setup(t);
    let started = false;
    const gate = deferred<SkillDownloadResult>();
    f.download.mock.mockImplementation(async () => { started = true; return gate.promise; });
    const agent = await f.session('revoked-turn');
    const install = (await agent.invoke('skills_install', { source, idempotency_key: 'revoked-install' })).result;
    await until(() => started, 'download waiting');
    if (reason === 'owner_revoked') agent.finish('succeeded', 'owner_revoked');
    else agent.finish('cancelled');
    gate.resolve(ready());
    const result = await f.terminal(install.id);
    assert.equal(result.state, 'failed');
    assert.equal(result.error?.code, reason === 'owner_revoked' ? 'GRANT_REVOKED' : 'SCOPE_DENIED');
    assert.equal(f.backend.extensionRegistry.list().length, 0);
    assert.equal(f.backend.extensionRegistry.listBindings().length, 0);
  });
});
