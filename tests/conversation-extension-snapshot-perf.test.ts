import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { ManagedExtensions, type ExtensionChanges } from '../packages/coordinator/src/extensions.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { sessionExtensionChanges } from '../packages/workbench/src/lib-extension-changes.ts';

function largeSkill(id: string, bodySize = 20_000) {
  return {
    id,
    kind: 'skill' as const,
    metadata: {
      name: `Skill ${id}`,
      description: `Detailed instructions and reference bundle for ${id}`,
      version: '1.0.0',
    },
    files: [
      { path: 'SKILL.md', encoding: 'utf8' as const, content: `# ${id}\n` + 'Instruction line.\n'.repeat(Math.ceil(bodySize / 18)) },
      { path: 'references/guide.md', encoding: 'utf8' as const, content: `## Guide ${id}\n` + 'Reference detail.\n'.repeat(Math.ceil(bodySize / 18)) },
      { path: 'references/checklist.md', encoding: 'utf8' as const, content: `## Checklist ${id}\n` + '- Check item\n'.repeat(Math.ceil(bodySize / 26)) },
    ],
  };
}

function setupConversationFixture(t: TestContext, skillCount = 25) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS management_events(kind TEXT, payload_json TEXT, created_at TEXT);');
  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry);
  const sessions = new Sessions(db, new Nodes(db));
  sessions.extensions = managed;
  const profiles = new AgentProfiles(db);
  profiles.create({
    id: 'profile',
    name: 'Fixture',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
  });
  const chat = new Conversations(db, sessions, profiles, {
    assertProject() {},
    host() {
      throw Object.assign(new Error('Closed'), { code: 'PROJECT_CLOSED' });
    },
    async validate() {},
    async issueGrant() {
      throw new Error('No execution expected');
    },
    async abandonGrant() {},
    launch() {
      throw new Error('No execution expected');
    },
  } as any);
  chat.create({
    id: 'chat',
    project_id: 'p',
    agent_profile_id: 'profile',
    expected_profile_revision: 1,
  });
  t.after(async () => {
    await managed.close();
    await sessions.close();
    db.close();
  });

  const skillIds = Array.from({ length: skillCount }, (_, i) => `skill-${String(i).padStart(2, '0')}`);
  for (const id of skillIds) registry.create(largeSkill(id));
  registry.createBinding({
    id: 'global-skills',
    scope: { type: 'global' },
    allow: skillIds,
  });

  const seedTurn = (opts: {
    id: string;
    status?: string;
    error?: { code: string; message: string } | null;
    result?: Record<string, unknown>;
    changes?: ExtensionChanges | null;
    extensionIds?: string[];
    withSnapshot?: boolean;
    createdAt?: string;
    updatedAt?: string;
  }) => {
    const status = opts.status ?? 'succeeded';
    const createdAt = opts.createdAt ?? '2026-12-01T00:00:00.000Z';
    const updatedAt = opts.updatedAt ?? '2026-12-01T00:00:05.000Z';
    db.prepare(
      `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,error_json,context_reset,created_at,updated_at)
       VALUES(?,'chat',?,'fixture',?,?,?,?,0,?,?)`,
    ).run(
      opts.id,
      opts.id,
      `question-${opts.id}`,
      `answer-${opts.id}`,
      status,
      opts.error ? JSON.stringify(opts.error) : null,
      createdAt,
      updatedAt,
    );
    db.prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,extension_changes_json,created_at,updated_at)
       VALUES(?,'p','local','g','claude',?,'fixture','{}',?,?,?,?,?,?)`,
    ).run(
      opts.id,
      opts.id,
      status,
      `native-${opts.id}`,
      JSON.stringify(opts.result ?? { model_started: true }),
      opts.changes ? JSON.stringify(opts.changes) : null,
      createdAt,
      updatedAt,
    );
    if (opts.withSnapshot !== false) {
      const snapshot = managed.prepare({
        project_id: 'p',
        session_id: opts.id,
        provider: 'claude',
        ...(opts.extensionIds ? { extension_ids: opts.extensionIds } : {}),
      });
      managed.storeSession(opts.id, snapshot, managed.freezeCatalog(snapshot));
      return snapshot;
    }
    return null;
  };

  return { db, registry, managed, sessions, chat, skillIds, seedTurn };
}

test('conversations.messages skips full extension snapshot hydration on settled turns while preserving changes and EXTENSION_REVOKED notices', (t) => {
  const f = setupConversationFixture(t, 25);
  const recordedChanges: ExtensionChanges = {
    added: [{ id: 'skill-01', kind: 'skill', name: 'Skill skill-01' }],
    removed: [{ id: 'skill-old', kind: 'skill', name: 'Old Skill' }],
    updated: [{ id: 'skill-02', kind: 'skill', name: 'Skill skill-02' }],
    skipped: [{ id: 'mcp-unready', kind: 'mcp', name: 'Unready MCP' }],
  };

  for (let i = 0; i < 36; i++) {
    f.seedTurn({
      id: `turn-${String(i).padStart(2, '0')}`,
      changes: { added: [], removed: [], updated: [], skipped: [] },
    });
  }
  // 1 turn with real extension changes
  f.seedTurn({
    id: 'turn-changed',
    changes: recordedChanges,
  });
  // 1 legacy turn with extension_changes_json = NULL
  f.seedTurn({
    id: 'turn-legacy-null-changes',
    changes: null,
  });
  // 1 cancelled turn with explicit EXTENSION_REVOKED error and 1 pinned extension
  f.seedTurn({
    id: 'turn-revoked-direct',
    status: 'cancelled',
    error: { code: 'EXTENSION_REVOKED', message: 'Extension revoked during turn.' },
    extensionIds: ['skill-00'],
  });
  // 1 historical cancelled turn whose EXTENSION_REVOKED reason is recovered via management_events
  f.seedTurn({
    id: 'turn-revoked-historical',
    status: 'cancelled',
    error: null,
    result: { stop_reason: 'cancelled' },
    extensionIds: ['skill-03'],
    createdAt: '2026-12-01T01:00:00.000Z',
    updatedAt: '2026-12-01T01:00:10.000Z',
  });
  f.db
    .prepare(
      "INSERT INTO management_events(kind,payload_json,created_at) VALUES('session.extensions_revoked',?,?)",
    )
    .run(
      JSON.stringify({
        session_id: 'turn-revoked-historical',
        error: { code: 'EXTENSION_REVOKED', message: 'legacy audit' },
      }),
      '2026-12-01T01:00:05.000Z',
    );

  const readSnapshotSpy = t.mock.method(f.registry, 'readSnapshot');
  const catalogSpy = t.mock.method(f.managed, 'sessionCatalog');

  const started = performance.now();
  const page = f.chat.messages({ conversation_id: 'chat', limit: 40 });
  const elapsedMs = performance.now() - started;

  t.diagnostic(
    `40-turn messages page with 25 large skills: readSnapshot=${readSnapshotSpy.mock.callCount()}, sessionCatalog=${catalogSpy.mock.callCount()}, elapsed=${elapsedMs.toFixed(2)}ms`,
  );

  assert.equal(page.length, 40);
  // Only the 2 EXTENSION_REVOKED cancelled turns hydrate full snapshots; the 38 ordinary settled turns skip readSnapshot.
  assert.equal(readSnapshotSpy.mock.callCount(), 2);
  assert.equal(catalogSpy.mock.callCount(), 2);

  const byId = new Map(page.map((turn) => [turn.id, turn]));

  // Ordinary settled turn uses lightweight summary
  const settledTurn = byId.get('turn-00')!;
  assert.ok(settledTurn.session?.extensions);
  assert.equal(settledTurn.session.extensions.skill_loading, 'crossnode_versioned_resources');
  assert.deepEqual(settledTurn.session.extensions.extensions, []);
  assert.equal(settledTurn.session.extensions.changes, null);
  assert.equal(sessionExtensionChanges(settledTurn.session), null);

  // Turn with recorded changes retains exact changes and workbench projection
  const changedTurn = byId.get('turn-changed')!;
  assert.deepEqual(changedTurn.session?.extensions?.changes, recordedChanges);
  assert.deepEqual(sessionExtensionChanges(changedTurn.session), {
    added: ['Skill skill-01'],
    removed: ['Old Skill'],
    updated: ['Skill skill-02'],
    skipped: ['Unready MCP'],
  });

  // Legacy turn with NULL extension_changes_json returns valid structure and null changes
  const legacyTurn = byId.get('turn-legacy-null-changes')!;
  assert.ok(legacyTurn.session?.extensions);
  assert.equal(legacyTurn.session.extensions.changes, null);
  assert.equal(sessionExtensionChanges(legacyTurn.session), null);

  // Both direct and historical EXTENSION_REVOKED turns keep full pinned extension metadata
  const directRevoked = byId.get('turn-revoked-direct')!;
  assert.equal(directRevoked.status, 'cancelled');
  assert.equal(directRevoked.error?.code, 'EXTENSION_REVOKED');
  assert.deepEqual(
    directRevoked.session?.extensions?.extensions.map((ext) => ext.id),
    ['skill-00'],
  );

  const historicalRevoked = byId.get('turn-revoked-historical')!;
  assert.equal(historicalRevoked.status, 'cancelled');
  assert.equal(historicalRevoked.error?.code, 'EXTENSION_REVOKED');
  assert.deepEqual(
    historicalRevoked.session?.extensions?.extensions.map((ext) => ext.id),
    ['skill-03'],
  );

  // Active (running) turns still receive full snapshots during timeline pagination
  f.seedTurn({ id: 'turn-running', status: 'running' });
  readSnapshotSpy.mock.resetCalls();
  const latestWithRunning = f.chat.messages({ conversation_id: 'chat', limit: 1 });
  assert.equal(latestWithRunning[0]!.id, 'turn-running');
  assert.equal(readSnapshotSpy.mock.callCount(), 1);
  assert.equal(latestWithRunning[0]!.session?.extensions?.extensions.length, 25);

  // Explicit turn_id query and direct sessions.get(id) still return full snapshots
  readSnapshotSpy.mock.resetCalls();
  const singleTurn = f.chat.messages({ conversation_id: 'chat', turn_id: 'turn-00' });
  assert.equal(singleTurn.length, 1);
  assert.equal(readSnapshotSpy.mock.callCount(), 1);
  assert.equal(singleTurn[0]!.session?.extensions?.extensions.length, 25);
  assert.ok(singleTurn[0]!.session?.extensions?.snapshot_hash.startsWith('sha256:'));

  readSnapshotSpy.mock.resetCalls();
  const fullSession = f.sessions.get('turn-00');
  assert.equal(readSnapshotSpy.mock.callCount(), 1);
  assert.equal(fullSession.extensions?.extensions.length, 25);

  readSnapshotSpy.mock.resetCalls();
  const lightSession = f.sessions.get('turn-changed', { extensionView: 'changes' });
  assert.equal(readSnapshotSpy.mock.callCount(), 0);
  assert.deepEqual(lightSession.extensions?.changes, recordedChanges);
});

test('ExtensionRegistry.readSnapshot caches immutable revisions and session-independent bundles while preserving forUse revocation checks', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const registry = new ExtensionRegistry(db);

  const skillCount = 25;
  const skillIds = Array.from({ length: skillCount }, (_, i) => `skill-${String(i).padStart(2, '0')}`);
  for (const id of skillIds) registry.create(largeSkill(id, 25_000));
  registry.createBinding({
    id: 'global-skills',
    scope: { type: 'global' },
    allow: skillIds,
  });

  const expectedSnapshots = Array.from({ length: 40 }, (_, i) => {
    const resolved = registry.resolve({
      project_id: 'project-perf',
      session_id: `session-${String(i).padStart(2, '0')}`,
      provider: 'claude',
    });
    assert.ok(resolved.snapshot);
    return resolved.snapshot;
  });
  const encoded = expectedSnapshots.map((snapshot) => registry.encodeSnapshot(snapshot));

  // Measure cold uncached baseline (each snapshot on a fresh registry instance = 0% cache hit)
  const coldStart = performance.now();
  for (let i = 0; i < encoded.length; i++) {
    const fresh = new ExtensionRegistry(db);
    const snap = fresh.readSnapshot(encoded[i]!, false);
    assert.equal(snap.extensions.length, skillCount);
  }
  const coldMs = performance.now() - coldStart;

  // Now measure warm cached reads across 40 DIFFERENT session_ids on a single ExtensionRegistry
  const readRowSpy = t.mock.method(registry as any, 'readRow');
  const warmStart = performance.now();
  const warmSnapshots = encoded.map((raw) => registry.readSnapshot(raw, false));
  const warmMs = performance.now() - warmStart;

  // Repeat reads of the same 40 raw snapshots hit the verified snapshot cache directly
  const repeatStart = performance.now();
  const repeatSnapshots = encoded.map((raw) => registry.readSnapshot(raw, false));
  const repeatMs = performance.now() - repeatStart;

  t.diagnostic(
    `40 cross-session readSnapshot (25 large skills): uncached=${coldMs.toFixed(1)}ms, bundle-cached=${warmMs.toFixed(1)}ms, snapshot-cached=${repeatMs.toFixed(1)}ms, readRowCalls=${readRowSpy.mock.callCount()}`,
  );

  // readRow runs only once per extension + binding on the very first cold snapshot (25 skills + 1 binding = 26)
  assert.equal(readRowSpy.mock.callCount(), skillCount + 1);
  assert.ok(warmMs < coldMs, `expected warm cached reads (${warmMs.toFixed(1)}ms) to beat cold reads (${coldMs.toFixed(1)}ms)`);

  for (let i = 0; i < warmSnapshots.length; i++) {
    const snap = warmSnapshots[i]!;
    assert.deepEqual(snap, expectedSnapshots[i]);
    assert.equal(Object.isFrozen(snap), true);
    assert.equal(Object.isFrozen(snap.context), true);
    assert.equal(Object.isFrozen(snap.extensions), true);
    assert.equal(Object.isFrozen(snap.bindings), true);
    // Shared frozen trees are reused across different session_ids
    assert.equal(snap.extensions, warmSnapshots[0]!.extensions);
    assert.equal(snap.bindings, warmSnapshots[0]!.bindings);
    // Repeat reads return the exact cached snapshot wrapper
    assert.equal(repeatSnapshots[i], snap);
  }

  // Tampered snapshot_hash is still rejected even when the underlying bundle is cached
  const tampered = JSON.parse(encoded[0]!);
  tampered.context.session_id = 'forged-session';
  assert.throws(() => registry.readSnapshot(JSON.stringify(tampered), false), {
    code: 'INVALID_EXTENSION_SNAPSHOT',
  });

  // Security redline: forUse=true ALWAYS checks current DB state even after warm cache hits
  assert.equal(registry.readSnapshot(encoded[0]!, true).extensions.length, skillCount);

  // 1) Adding a deny binding revokes active use even after warm cache hits, while historical forUse=false still reads
  const denyBinding = registry.createBinding({
    id: 'deny-skill-01',
    scope: { type: 'global' },
    deny: ['skill-01'],
  });
  assert.throws(() => registry.readSnapshot(encoded[1]!, true), { code: 'BINDING_REVOKED' });
  assert.equal(registry.readSnapshot(encoded[1]!, false).extensions.length, skillCount);
  registry.archiveBinding(denyBinding.definition.id, denyBinding.revision);
  assert.equal(registry.readSnapshot(encoded[1]!, true).extensions.length, skillCount);

  // 2) Disabling a skill revokes active use, while historical forUse=false still reads
  const currentSkill = registry.get('skill-00');
  registry.update('skill-00', currentSkill.revision, { ...currentSkill.definition, enabled: false });
  assert.throws(() => registry.readSnapshot(encoded[0]!, true), { code: 'EXTENSION_REVOKED' });
  assert.equal(registry.readSnapshot(encoded[0]!, false).extensions.length, skillCount);

  // 3) Deleting an immutable revision row from SQLite invalidates even forUse=false cached reads
  db.exec("DELETE FROM extensions_revisions WHERE id='skill-00' AND revision=1");
  assert.throws(() => registry.readSnapshot(encoded[0]!, false), {
    code: 'INVALID_EXTENSION_SNAPSHOT',
  });
});
