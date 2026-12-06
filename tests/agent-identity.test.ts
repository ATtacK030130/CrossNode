import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { agentConnectionIdentity } from '../packages/coordinator/src/agent-identity.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

const home =
  (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) ?? os.homedir();
const original = {
  id: 'codex-local',
  name: 'Original Codex',
  provider: 'codex' as const,
  node_id: 'local',
  executable: process.execPath,
  reasoning_effort: 'high',
  web_search: 'live' as const,
};
const pin = 'sha256:' + 'a'.repeat(64);

test('The same local CLI and implicit/explicit default account reuse the original profile without resetting settings', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db),
    first = profiles.create(original);
  const duplicate = profiles.create({
    ...original,
    id: 'new-random-id',
    name: 'New label',
    reasoning_effort: undefined,
    model: 'different-task-model',
    web_search: 'disabled',
    native_config: {
      kind: 'codex',
      home: process.env.CODEX_HOME ?? path.join(home, '.codex'),
      config_sha256: pin,
    },
  });
  assert.deepEqual(duplicate, first);
  assert.equal(profiles.list().length, 1);
  assert.equal(profiles.history(first.id).length, 1);
  assert.throws(() => profiles.get('new-random-id'), { code: 'NOT_FOUND' });
  assert.equal(profiles.get(first.id).web_search, 'live');
  assert.equal(profiles.get(first.id).reasoning_effort, 'high');
});

test('Different nodes, products, account directories, named profiles and environment references remain separate', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  profiles.create(original);
  const cases = [
    { ...original, id: 'other-node', node_id: 'remote', executable: '/opt/codex' },
    { ...original, id: 'other-product', provider: 'claude', reasoning_effort: undefined },
    {
      ...original,
      id: 'other-account',
      native_config: { kind: 'codex', home: path.join(home, '.codex-alternative') },
    },
    {
      ...original,
      id: 'named-profile',
      native_config: { kind: 'codex', home: path.join(home, '.codex'), profile: 'work' },
    },
    { ...original, id: 'api-reference', environment_keys: ['CUSTOM_API_KEY'] },
    { ...original, id: 'other-wrapper', executable_args: [path.join(home, 'other-agent.mjs')] },
  ];
  for (const item of cases) assert.equal(profiles.create(item).id, item.id);
  assert.equal(profiles.list().length, cases.length + 1);
});

test('Connection identity normalizes Windows spelling, separators, trailing directory slashes and environment ordering', () => {
  const first = agentProfileSchema.parse({
    ...original,
    executable: 'C:\\Tools\\Agent\\codex.exe',
    native_config: { kind: 'codex', home: 'C:\\Accounts\\work' },
    environment_keys: ['KEY_B', 'KEY_A'],
  });
  const second = agentProfileSchema.parse({
    ...first,
    id: 'spelling',
    executable: 'c:/TOOLS/Agent/codex.exe',
    native_config: { kind: 'codex', home: 'c:/accounts/work/', config_sha256: pin },
    environment_keys: ['KEY_A', 'KEY_B'],
  });
  assert.equal(agentConnectionIdentity(first), agentConnectionIdentity(second));
  assert.notEqual(
    agentConnectionIdentity(first),
    agentConnectionIdentity({
      ...second,
      native_config: { kind: 'codex', home: 'c:/accounts/other' },
    }),
  );
});

test('Remote Windows identity normalizes drive paths without merging different accounts', () => {
  const first = agentProfileSchema.parse({ ...original, id: 'remote-windows', node_id: 'windows-host',
    executable: 'C:\\Tools\\Agent\\codex.exe', executable_args: ['C:\\Tools\\Agent\\wrapper.js'],
    native_config: { kind: 'codex', home: 'C:\\Users\\Dev User\\.codex' }, environment_keys: ['api_key'] });
  const equivalent = agentProfileSchema.parse({ ...first, id: 'same-agent', executable: 'c:/tools/agent/CODEX.exe',
    native_config: { kind: 'codex', home: 'c:/users/dev user/.codex/' }, environment_keys: ['API_KEY'] });
  assert.equal(agentConnectionIdentity(first), agentConnectionIdentity(equivalent));
  assert.notEqual(agentConnectionIdentity(first), agentConnectionIdentity({ ...equivalent,
    native_config: { kind: 'codex', home: 'c:/users/other/.codex' } }));
});

test('An edit cannot turn an independent profile into an existing connection or modify either revision on rejection', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db),
    first = profiles.create(original);
  const other = profiles.create({
    ...original,
    id: 'other',
    executable: path.join(home, 'other-codex.exe'),
  });
  assert.throws(() => profiles.update(other.id, other.revision, { ...original, id: other.id }), {
    code: 'AGENT_ALREADY_REGISTERED',
  });
  assert.deepEqual(profiles.get(first.id), first);
  assert.deepEqual(profiles.get(other.id), other);
  assert.equal(profiles.history(other.id).length, 1);
});

test('Archived connections retain evidence and do not prevent explicit registration of a new active profile', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db),
    first = profiles.create(original);
  profiles.archive(first.id, first.revision);
  const replacement = profiles.create({ ...original, id: 'replacement' });
  assert.equal(replacement.id, 'replacement');
  assert.equal(profiles.list().length, 1);
  assert.equal(profiles.list(true).length, 2);
  assert.equal(profiles.history(first.id).length, 2);
});

test('Remote inherited executable references match explicit paths on that node without filesystem access', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db, { executable: () => '/opt/codex' });
  const first = profiles.create({
    ...original,
    id: 'remote-original',
    node_id: 'server',
    executable: undefined,
  });
  const second = profiles.create({
    ...original,
    id: 'remote-again',
    node_id: 'server',
    executable: '/opt/codex',
  });
  assert.equal(second.id, first.id);
  assert.equal(profiles.list().length, 1);
});

test('DSH isolation directories and inference defaults do not create duplicate native connections', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  const dsh = {
    id: 'dsh-one',
    name: 'DSH',
    provider: 'dsh',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [path.join(home, 'dsh-cli.mjs')],
    environment_keys: ['DSH_KEY'],
    native_config: { kind: 'dsh', home: path.join(home, '.dsh'), provider: 'native-route' },
    dsh: {
      home: path.join(home, '.crossnode', 'runtime-one'),
      profile: 'crossnode',
      provider: 'native-route',
      patches: [],
    },
  };
  const first = profiles.create(dsh);
  const second = profiles.create({
    ...dsh,
    id: 'dsh-two',
    model: 'another-model',
    reasoning_effort: 'max',
    native_config: { ...dsh.native_config, profile: 'web', provider_sha256: pin },
    dsh: { ...dsh.dsh, home: path.join(home, '.crossnode', 'runtime-two') },
  });
  assert.equal(second.id, first.id);
  assert.equal(profiles.list().length, 1);
});
