import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { skillDefinitionSchema, type SkillDefinition } from '../packages/extensions/src/contracts.ts';
import type { SkillDownloadReady, SkillDownloadResult, SkillryConnectionStatus } from '../packages/extensions/src/skill-download.ts';
import { SkillInstalls, type SkillInstallContext, type SkillInstallJob } from '../packages/coordinator/src/skill-installs.ts';

type Client = NonNullable<ConstructorParameters<typeof SkillInstalls>[2]>;
const context: SkillInstallContext = {
  project_id: 'local-project', session_id: 'remote-claude-session', provider: 'claude', agent_profile_id: 'remote-claude',
};
const scope = { type: 'project', target_id: context.project_id } as const;
const source = 'https://example.test/my-skill/SKILL.md';
const pause = (ms = 5) => new Promise<void>(resolve => setTimeout(resolve, ms));

function skill(overrides: Partial<SkillDefinition> = {}): SkillDefinition {
  return skillDefinitionSchema.parse({
    id: 'local-managed-skill', kind: 'skill',
    metadata: { name: 'Managed skill', description: 'Use the local project tools.', version: '1.0.0' },
    files: [{ path: 'SKILL.md', content: '# Managed\nUse Crossnode tools.', encoding: 'utf8' },
      { path: 'scripts/work.mjs', content: 'throw new Error("must not execute on installation");', encoding: 'utf8' }],
    ...overrides,
  });
}
function ready(definition = skill()): SkillDownloadReady {
  return { status: 'ready', definition, source_url: source, warnings: ['Scripts need project-node dependencies.'] };
}
function client(overrides: Partial<Client> = {}): Client {
  return {
    download: async () => ready(),
    connectSkillry: async () => ({ status: 'connected' }),
    pollSkillry: async () => ({ status: 'connected' }),
    ...overrides,
  };
}
function setup(t: TestContext, downloader = client()) {
  const db = new DatabaseSync(':memory:');
  const registry = new ExtensionRegistry(db);
  const installs = new SkillInstalls(db, registry, downloader);
  t.after(async () => { await installs.close(); db.close(); });
  return { db, registry, installs };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function until(read: () => boolean, label: string) {
  const end = Date.now() + 2000;
  while (!read()) {
    if (Date.now() > end) assert.fail('Timed out: ' + label);
    await pause();
  }
}
async function terminal(installs: SkillInstalls, id: string): Promise<SkillInstallJob> {
  await until(() => !['downloading', 'authentication_required'].includes(installs.status(id).state), 'installation terminal state');
  return installs.status(id);
}

test('managed installation registers local resources, assigns the project and preserves the original session snapshot', async t => {
  const f = setup(t);
  const before = f.registry.resolve(context).snapshot!;
  const beforeJson = JSON.stringify(before);
  const receipt = f.installs.install({ source, scope }, context);
  assert.equal(receipt.state, 'downloading');
  const result = await terminal(f.installs, receipt.id);
  assert.equal(result.state, 'installed');
  assert.equal(result.applies_to, 'current_session_and_future_sessions');
  assert.equal(result.file_count, 2);
  assert.deepEqual(result.warnings, ['Scripts need project-node dependencies.']);
  assert.deepEqual(f.registry.get(skill().id).definition, skill());
  assert.deepEqual(f.registry.listBindings().map(r => r.definition.scope), [scope]);
  assert.deepEqual(f.installs.sessionRecords(context.session_id).map(r => r.definition.id), [skill().id]);
  assert.equal(JSON.stringify(before), beforeJson);
  assert.equal(before.extensions.length, 0);
  assert.doesNotThrow(() => f.registry.validateSnapshot(before));
  const next = f.registry.resolve({ ...context, session_id: 'next-session' }).snapshot!;
  assert.deepEqual(next.extensions.map(r => r.definition.id), [skill().id]);
});

test('installation receipts and status are session scoped, while owner library imports do not grant sessions access', async t => {
  const f = setup(t);
  const owned = f.installs.install({ source, scope }, context);
  await terminal(f.installs, owned.id);
  assert.equal(f.installs.status(owned.id, context.session_id).state, 'installed');
  assert.throws(() => f.installs.status(owned.id, 'other-session'), { code: 'NOT_FOUND' });
  assert.throws(() => f.installs.cancel(owned.id, 'other-session'), { code: 'NOT_FOUND' });
  assert.deepEqual(f.installs.sessionRecords('other-session'), []);
  assert.equal(f.registry.resolve({ ...context, project_id: 'other-project' }).snapshot!.extensions.length, 0);
  assert.throws(() => f.installs.install({ source, scope: { type: 'global' } }, context), { code: 'SCOPE_DENIED' });
  assert.throws(() => f.installs.install({ source, scope: { type: 'project', target_id: 'other-project' } }, context), { code: 'SCOPE_DENIED' });
  const library = setup(t, client({ download: async () => ready(skill({ id: 'library-only' })) }));
  const imported = await terminal(library.installs, library.installs.install({ source }).id);
  assert.equal(imported.state, 'installed');
  assert.equal(imported.applies_to, 'library_only');
  assert.equal(library.registry.list().length, 1);
  assert.equal(library.registry.listBindings().length, 0);
  assert.equal(library.installs.sessionRecords(context.session_id).length, 0);
});

test('reinstalling identical content reuses one definition and binding; different content never overwrites it', async t => {
  let definition = skill();
  const f = setup(t, client({ download: async () => ready(definition) }));
  const one = await terminal(f.installs, f.installs.install({ source, scope }, context).id);
  const two = await terminal(f.installs, f.installs.install({ source, scope }, context).id);
  assert.equal(one.state, 'installed');
  assert.equal(two.state, 'installed');
  assert.equal(f.registry.listBindings().length, 1);
  assert.equal(f.registry.history(definition.id).length, 1);
  assert.equal(f.installs.sessionRecords(context.session_id).length, 1);
  const original = f.registry.get(definition.id);
  definition = skill({ files: [{ path: 'SKILL.md', content: '# Different instructions', encoding: 'utf8' }] });
  const changed = await terminal(f.installs, f.installs.install({ source, scope }, context).id);
  assert.equal(changed.state, 'failed');
  assert.equal(changed.error?.code, 'SKILL_ALREADY_EXISTS');
  assert.deepEqual(f.registry.get(definition.id), original);
  assert.equal(f.registry.listBindings().length, 1);
});

test('denied, explicitly disabled and incompatible skills roll registration and assignment back atomically', async t => {
  for (const reason of ['deny', 'disabled', 'provider'] as const) await t.test(reason, async t => {
    const definition = reason === 'provider'
      ? skill({ metadata: { ...skill().metadata, providers: ['codex'] } }) : skill();
    const f = setup(t, client({ download: async () => ready(definition) }));
    if (reason === 'deny') f.registry.createBinding({ id: 'deny-skill', scope: { type: 'global' }, deny: [definition.id] });
    const beforeBindings = f.registry.listBindings();
    const selected = { ...context, ...(reason === 'disabled' ? { disabled_extension_ids: [definition.id] } : {}) };
    const result = await terminal(f.installs, f.installs.install({ source, scope }, selected).id);
    assert.equal(result.state, 'failed');
    assert.equal(result.error?.code, 'EXTENSIONS_NOT_READY');
    assert.deepEqual(f.registry.list(), []);
    assert.deepEqual(f.registry.listBindings(), beforeBindings);
    assert.deepEqual(f.installs.sessionRecords(context.session_id), []);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM extensions_revisions').get()!.n, 0);
  });
});

test('cancelling an in-flight download prevents late registration and cannot cancel another session', async t => {
  const gate = deferred<SkillDownloadResult>();
  let started = false;
  const f = setup(t, client({ download: async () => { started = true; return gate.promise; } }));
  const job = f.installs.install({ source, scope }, context);
  await until(() => started, 'download started');
  assert.throws(() => f.installs.cancel(job.id, 'other-session'), { code: 'NOT_FOUND' });
  assert.equal(f.installs.cancel(job.id, context.session_id).state, 'cancelled');
  gate.resolve(ready());
  await f.installs.close();
  assert.equal(f.installs.status(job.id).state, 'cancelled');
  assert.deepEqual(f.registry.list(), []);
  assert.deepEqual(f.registry.listBindings(), []);
});

test('revoking authorization during download fails before any resource or binding is committed', async t => {
  let authorized = true;
  let started = false;
  const gate = deferred<SkillDownloadResult>();
  const f = setup(t, client({ download: async () => { started = true; return gate.promise; } }));
  const job = f.installs.install({ source, scope }, { ...context, assertAuthorized: () => {
    if (!authorized) throw new CrossnodeError('GRANT_REVOKED', 'The grant was revoked.');
  } });
  await until(() => started, 'download started');
  authorized = false;
  gate.resolve(ready());
  const result = await terminal(f.installs, job.id);
  assert.equal(result.state, 'failed');
  assert.equal(result.error?.code, 'GRANT_REVOKED');
  assert.deepEqual(f.registry.list(), []);
  assert.deepEqual(f.registry.listBindings(), []);
  assert.deepEqual(f.installs.sessionRecords(context.session_id), []);
});

test('Skillry authentication remains transient and a successful local sign-in automatically resumes installation', async t => {
  let authenticated = false;
  let pollCalls = 0;
  let downloadCalls = 0;
  const pending = { status: 'pending', verification_url: 'https://skillry.dev/device?code=PRIVATE-1234',
    user_code: 'PRIVATE-1234', expires_at: new Date(Date.now() + 60_000).toISOString(), poll_after_seconds: 0.03 } as const;
  const f = setup(t, client({
    download: async () => { downloadCalls++; return authenticated ? ready() : { status: 'authentication_required', provider: 'skillry' }; },
    connectSkillry: async () => pending,
    pollSkillry: async () => { if (++pollCalls === 1) return pending; authenticated = true; return { status: 'connected' }; },
  }));
  const job = f.installs.install({ source: 'skillry:local-managed-skill', scope }, context);
  await until(() => f.installs.status(job.id).state === 'authentication_required', 'local browser sign-in');
  assert.equal(f.installs.status(job.id, context.session_id).auth?.verification_url, pending.verification_url);
  const persisted = JSON.stringify(f.db.prepare('SELECT * FROM skill_installs').all());
  assert.ok(!persisted.includes(pending.user_code));
  assert.ok(!persisted.includes(pending.verification_url));
  assert.ok(!persisted.includes('device_code'));
  assert.ok(!persisted.includes('access_token'));
  const done = await terminal(f.installs, job.id);
  assert.equal(done.state, 'installed');
  assert.equal(done.auth, undefined);
  assert.equal(downloadCalls, 2);
  assert.equal(pollCalls, 2);
});

test('expired or denied Skillry login terminates without importing resources', async t => {
  for (const status of ['expired', 'denied'] as const) await t.test(status, async t => {
    const f = setup(t, client({
      download: async () => ({ status: 'authentication_required', provider: 'skillry' }),
      connectSkillry: async () => ({ status: 'pending', verification_url: 'https://skillry.dev/device', user_code: 'CODE',
        expires_at: new Date(Date.now() + 1000).toISOString(), poll_after_seconds: 0.001 }),
      pollSkillry: async (): Promise<SkillryConnectionStatus> => ({ status }),
    }));
    const done = await terminal(f.installs, f.installs.install({ source: 'skillry:local-managed-skill', scope }, context).id);
    assert.equal(done.state, 'failed');
    assert.equal(done.error?.code, 'SKILL_LOGIN_' + status.toUpperCase());
    assert.equal(done.auth, undefined);
    assert.deepEqual(f.registry.list(), []);
  });
});

test('opening Skillry login is explicit, preserves the complete URL and refuses unavailable or expired jobs', async t => {
  const verification_url = 'https://skillry.dev/device?user_code=LOCAL-CODE&source=cli';
  let expires_at = new Date(Date.now() + 60_000).toISOString();
  const f = setup(t, client({
    download: async () => ({ status: 'authentication_required', provider: 'skillry' }),
    connectSkillry: async () => ({ status: 'pending', verification_url, user_code: 'LOCAL-CODE',
      expires_at, poll_after_seconds: 60 }),
  }));
  const opened: string[] = [];
  const open = async (url: string) => { opened.push(url); };
  const job = f.installs.install({ source: 'skillry:local-managed-skill', scope }, context);
  await assert.rejects(f.installs.openLogin(job.id, open), { code: 'SKILL_LOGIN_UNAVAILABLE' });
  await until(() => f.installs.status(job.id).state === 'authentication_required', 'available sign-in');
  assert.deepEqual(opened, [], 'creating the installation does not invoke the browser opener');
  assert.deepEqual(await f.installs.openLogin(job.id, open), { opened: true });
  assert.deepEqual(opened, [verification_url]);
  f.installs.cancel(job.id);
  await assert.rejects(f.installs.openLogin(job.id, open), { code: 'SKILL_LOGIN_UNAVAILABLE' });
  await assert.rejects(f.installs.openLogin('missing-installation', open), { code: 'NOT_FOUND' });

  expires_at = new Date(Date.now() - 1000).toISOString();
  const expired = f.installs.install({ source: 'skillry:local-managed-skill', scope }, context);
  await until(() => f.installs.status(expired.id).state === 'authentication_required', 'expired sign-in fixture');
  await assert.rejects(f.installs.openLogin(expired.id, open), { code: 'SKILL_LOGIN_UNAVAILABLE' });
  assert.deepEqual(opened, [verification_url], 'rejected requests never open a browser');
});

test('restart marks unfinished work interrupted and never silently restarts sign-in or downloads', async t => {
  const db = new DatabaseSync(':memory:');
  const registry = new ExtensionRegistry(db);
  const first = new SkillInstalls(db, registry, client());
  const job = first.install({ source, scope }, context);
  await first.close();
  db.prepare('UPDATE skill_installs SET job_json=? WHERE id=?').run(JSON.stringify({ ...job, state: 'authentication_required' }), job.id);
  let calls = 0;
  const resumed = new SkillInstalls(db, registry, client({ download: async () => { calls++; return ready(); } }));
  t.after(async () => { await resumed.close(); db.close(); });
  assert.equal(resumed.status(job.id).state, 'cancelled');
  assert.equal(resumed.status(job.id).error?.code, 'INSTALL_INTERRUPTED');
  assert.equal(resumed.status(job.id).auth, undefined);
  await pause(20);
  assert.equal(calls, 0);
  assert.deepEqual(registry.list(), []);
});

test('installed session resources stop being readable after denial, archive, disable or definition replacement', async t => {
  for (const change of ['deny', 'archive', 'disable', 'replace'] as const) await t.test(change, async t => {
    const f = setup(t);
    const done = await terminal(f.installs, f.installs.install({ source, scope }, context).id);
    assert.equal(done.state, 'installed');
    assert.equal(f.installs.sessionRecords(context.session_id).length, 1);
    const record = f.registry.get(skill().id);
    if (change === 'deny') f.registry.createBinding({ id: 'later-denial', scope, deny: [record.definition.id] });
    if (change === 'archive') f.registry.archive(record.definition.id, record.revision);
    if (change === 'disable') f.registry.update(record.definition.id, record.revision, { ...record.definition, enabled: false });
    if (change === 'replace') f.registry.update(record.definition.id, record.revision,
      skill({ files: [{ path: 'SKILL.md', content: '# Replaced', encoding: 'utf8' }] }));
    assert.deepEqual(f.installs.sessionRecords(context.session_id), []);
    assert.equal(f.installs.status(done.id).state, 'installed', 'historical completion remains evidence, not new access');
  });
});
