import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const registry = new ExtensionRegistry(db);
  for (const id of ['apple-design', 'other']) {
    registry.create({
      id, kind: 'skill', metadata: { name: id, description: id, version: '1' },
      files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# Guide' }],
    });
  }
  const server = registry.create({
    id: 'tools', kind: 'mcp', name: 'Tools', node_id: 'local', trust: 'owner_trusted',
    allowed_tools: ['read', 'write'], transport: { type: 'stdio', command: process.execPath, cwd: process.cwd() },
  });
  const rule = registry.createBinding({
    id: 'project', scope: { type: 'project', target_id: 'work' }, allow: ['apple-design', 'other', 'tools'],
  }).definition;
  const context = { session_id: 'turn', project_id: 'work', provider: 'minimax' };
  const snapshot = registry.resolve(context).snapshot!;
  const stored = [JSON.stringify(snapshot), registry.encodeSnapshot(snapshot)];
  return { registry, context, rule, snapshot, server, stored };
}

test('mixed assignments revoke only the removed skill, even if restored before the next tool call', t => {
  const { registry, rule, snapshot, stored } = setup(t);
  registry.updateBinding(rule.id, 1, { ...rule, allow: ['other', 'tools'] });
  registry.updateBinding(rule.id, 2, rule);
  assert.doesNotThrow(() => registry.validateTurnSnapshot(snapshot));
  for (const raw of stored) {
    const access = registry.readTurnSnapshot(raw);
    assert.deepEqual([...access.revokedSkills], [['apple-design', 'BINDING_REVOKED']]);
    assert.deepEqual(access.snapshot, snapshot);
    assert.throws(() => registry.readSnapshot(raw, true), { code: 'BINDING_REVOKED' });
  }
  registry.updateBinding(rule.id, 3, { ...rule, allow: ['apple-design', 'other'] });
  registry.updateBinding(rule.id, 4, rule);
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'BINDING_REVOKED' });
  for (const raw of stored)
    assert.throws(() => registry.readTurnSnapshot(raw), { code: 'BINDING_REVOKED' });
});

test('a revoked skill cannot mask a later MCP restriction, including after re-enable', t => {
  const { registry, server, snapshot, stored } = setup(t);
  registry.archive('apple-design', 1);
  registry.update('tools', 1, { ...server.definition, allowed_tools: ['read'] });
  registry.update('tools', 2, server.definition);
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'EXTENSION_REVOKED' });
  for (const raw of stored)
    assert.throws(() => registry.readTurnSnapshot(raw), { code: 'EXTENSION_REVOKED' });
});

test('deny applies to selected capabilities only, without changing a frozen list or granting a new tool', t => {
  const { registry, context, rule, snapshot, stored } = setup(t);
  const skillOnly = registry.resolve({ ...context, extension_ids: ['other'] }).snapshot!;
  registry.createBinding({ id: 'deny', scope: rule.scope, deny: ['apple-design'] });
  assert.doesNotThrow(() => registry.validateTurnSnapshot(snapshot));
  for (const raw of stored)
    assert.deepEqual([...registry.readTurnSnapshot(raw).revokedSkills], [['apple-design', 'BINDING_REVOKED']]);
  registry.createBinding({ id: 'deny-tools', scope: rule.scope, deny: ['tools'] });
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'BINDING_REVOKED' });
  assert.doesNotThrow(() => registry.validateTurnSnapshot(skillOnly));
  assert.deepEqual(registry.readTurnSnapshot(registry.encodeSnapshot(skillOnly)).snapshot.extensions.map(e => e.definition.id), ['other']);
});

for (const matches of [true, false]) {
  test('a moved binding applies intermediate denies only in its matching scope: ' + matches, t => {
    const { registry, context } = setup(t);
    const rule = registry.createBinding({
      id: 'extra', scope: { type: 'global' }, allow: ['apple-design'],
    }).definition;
    const snapshot = registry.resolve(context).snapshot!;
    registry.updateBinding(rule.id, 1, {
      ...rule, scope: { type: 'project', target_id: matches ? context.project_id : 'elsewhere' }, deny: ['tools'],
    });
    registry.updateBinding(rule.id, 2, rule);
    const check = () => registry.validateTurnSnapshot(snapshot);
    if (matches) assert.throws(check, { code: 'BINDING_REVOKED' });
    else assert.doesNotThrow(check);
  });
}

test('skill withdrawal never bypasses snapshot integrity checks', t => {
  const { registry, snapshot, stored } = setup(t);
  registry.archive('apple-design', 1);
  const invalid = { code: 'INVALID_EXTENSION_SNAPSHOT' };
  assert.throws(() => registry.validateTurnSnapshot({ ...snapshot, extensions: [] }), invalid);
  for (const raw of stored) {
    const tampered = JSON.parse(raw);
    tampered.context.session_id = 'different';
    assert.throws(() => registry.readTurnSnapshot(JSON.stringify(tampered)), invalid);
  }
});
