import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { agentConnectionIdentity } from '../packages/coordinator/src/agent-identity.ts';

const windowsOnly = { skip: process.platform !== 'win32' };
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-identity-update-'));
  const previousData = process.env.LOCALAPPDATA;
  const previousPath = process.env.PATH;
  process.env.LOCALAPPDATA = directory;
  process.env.PATH = '';
  const db = new DatabaseSync(':memory:');
  t.after(async () => {
    if (previousData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousData;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    db.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-agent-identity-update-'));
    await fs.rm(real, { recursive: true });
  });
  const bin = path.join(directory, 'OpenAI', 'Codex', 'bin');
  const old = path.join(bin, 'aaaaaaaa', 'codex.exe');
  const current = path.join(bin, 'bbbbbbbb', 'codex.exe');
  const write = async (filename: string) => {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    // Data-only installation fixture. No CLI or model is executed by identity matching.
    const bytes = Buffer.alloc(2048);
    bytes.write('MZ-identity-fixture');
    await fs.writeFile(filename, bytes);
  };
  await write(current);
  const original = agentProfileSchema.parse({
    id: 'registered-codex', name: 'Registered Codex', provider: 'codex', node_id: 'local',
    executable: old, native_config: { kind: 'codex', home: path.join(directory, 'account-one') },
  });
  const candidate = { ...original, id: 'new-codex', name: 'Rediscovered Codex', executable: current };
  return { db, directory, bin, old, current, write, original, candidate, profiles: new AgentProfiles(db) };
}

test('rediscovering a managed Codex upgrade returns the existing profile without rewriting its history', windowsOnly, async t => {
  const f = await setup(t);
  const registered = f.profiles.create(f.original);
  const beforeHistory = f.profiles.history(registered.id);
  // This is the same draft shape used by agent_profiles.load when it looks up existing_profile.
  const loadedDraft = { ...f.candidate, id: 'agent-load', name: 'Agent load' };
  assert.equal(f.profiles.findEquivalent(loadedDraft)?.id, registered.id);
  assert.equal(f.profiles.create(f.candidate).id, registered.id);
  assert.equal(f.profiles.list().length, 1);
  assert.deepEqual(f.profiles.get(registered.id), registered);
  assert.deepEqual(f.profiles.history(registered.id), beforeHistory);
  assert.equal(f.profiles.get(registered.id).executable, f.old);
});

test('managed upgrade deduplication still distinguishes native account, profile and environment references', windowsOnly, async t => {
  const f = await setup(t);
  f.profiles.create(f.original);
  const variants = [
    { ...f.candidate, native_config: { kind: 'codex', home: path.join(f.directory, 'account-two') } },
    { ...f.candidate, native_config: { kind: 'codex', home: path.join(f.directory, 'account-one'), profile: 'alternate' } },
    { ...f.candidate, environment_keys: ['ALTERNATE_CODEX_API_KEY'] },
  ];
  for (const [index, value] of variants.entries()) {
    const separate = agentProfileSchema.parse({ ...value, id: 'separate-' + index });
    assert.equal(f.profiles.findEquivalent(separate), null);
    assert.equal(f.profiles.create(separate).id, separate.id);
  }
  assert.equal(f.profiles.list().length, 4);
  assert.equal(f.profiles.findEquivalent({ ...f.candidate, model: 'other-model', reasoning_effort: 'high' })?.id, f.original.id);
});

test('an existing older executable stays a separate installation even when PATH selects the new version', windowsOnly, async t => {
  const f = await setup(t);
  await f.write(f.old);
  process.env.PATH = path.dirname(f.current);
  f.profiles.create(f.original);
  assert.equal(f.profiles.findEquivalent(f.candidate), null);
  assert.notEqual(agentConnectionIdentity(f.original), agentConnectionIdentity(f.candidate));
});

test('an ambiguous missing version does not merge unless PATH resolves the exact managed candidate', windowsOnly, async t => {
  const f = await setup(t);
  const other = path.join(f.bin, 'cccccccc', 'codex.exe');
  await f.write(other);
  f.profiles.create(f.original);
  assert.equal(f.profiles.findEquivalent(f.candidate), null);
  process.env.PATH = path.dirname(other);
  assert.equal(f.profiles.findEquivalent(f.candidate), null);
  assert.equal(f.profiles.findEquivalent({ ...f.candidate, executable: other })?.id, f.original.id);
});

test('custom, other-user, remote, wrapper and other-provider paths are not normalized into a managed installation', windowsOnly, async t => {
  const f = await setup(t);
  const cases = [
    { ...f.original, executable: path.join(f.directory, 'custom', 'codex.exe') },
    { ...f.original, executable: path.join(f.directory, 'another-user', 'OpenAI', 'Codex', 'bin', 'aaaaaaaa', 'codex.exe') },
    { ...f.original, node_id: 'remote' },
    { ...f.original, executable_args: [path.join(f.directory, 'wrapper.js')] },
    { ...f.original, provider: 'claude', native_config: { kind: 'claude', config_dir: path.join(f.directory, 'claude-home') } },
  ];
  for (const value of cases) {
    const old = agentProfileSchema.parse(value);
    const current = { ...old, executable: f.current };
    assert.notEqual(agentConnectionIdentity(old), agentConnectionIdentity(current));
  }
});

test('an archived older-version profile is not silently reused after rediscovery', windowsOnly, async t => {
  const f = await setup(t);
  f.profiles.create(f.original);
  f.profiles.archive(f.original.id, 1);
  assert.equal(f.profiles.findEquivalent(f.candidate), null);
  assert.equal(f.profiles.create(f.candidate).id, f.candidate.id);
  assert.equal(f.profiles.list(true).length, 2);
  assert.equal(f.profiles.get(f.original.id).executable, f.old);
});

test('managed Claude versions and stable launcher share connection identity across platforms without merging separate accounts or installations', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  const remoteOld = agentProfileSchema.parse({
    id: 'claude-remote-old',
    name: 'Remote Claude',
    provider: 'claude',
    node_id: 'us-server',
    executable: '/home/dev/.local/share/claude/versions/2.1.308',
    native_config: { kind: 'claude', config_dir: '/home/dev/.claude' },
  });
  const remoteStable = { ...remoteOld, id: 'claude-remote-stable', executable: '/home/dev/.local/bin/claude' };
  const remoteNew = { ...remoteOld, id: 'claude-remote-new', executable: '/home/dev/.local/share/claude/versions/2.1.311' };

  const registered = profiles.create(remoteOld);
  assert.equal(agentConnectionIdentity(remoteOld), agentConnectionIdentity(remoteStable));
  assert.equal(agentConnectionIdentity(remoteOld), agentConnectionIdentity(remoteNew));
  assert.equal(profiles.findEquivalent(remoteStable)?.id, registered.id);
  assert.equal(profiles.create(remoteStable).id, registered.id);
  assert.equal(profiles.list().length, 1);

  // Editing an existing profile from a version-pinned path to its stable launcher succeeds cleanly.
  const upgraded = profiles.update(registered.id, registered.revision, {
    ...remoteOld,
    executable: remoteStable.executable,
  });
  assert.equal(upgraded.executable, remoteStable.executable);
  assert.equal(profiles.findEquivalent(remoteOld)?.id, registered.id);

  // Windows remote/local managed Claude paths match case-insensitively.
  const winOld = agentProfileSchema.parse({
    id: 'claude-win-old',
    name: 'Win Claude',
    provider: 'claude',
    node_id: 'win-server',
    executable: 'C:\\Users\\Dev\\.local\\share\\claude\\versions\\2.1.308.exe',
    native_config: { kind: 'claude', config_dir: 'C:\\Users\\Dev\\.claude' },
  });
  const winStable = agentProfileSchema.parse({
    ...winOld,
    id: 'claude-win-stable',
    executable: 'c:/users/dev/.local/bin/CLAUDE.EXE',
  });
  assert.equal(agentConnectionIdentity(winOld), agentConnectionIdentity(winStable));

  // Separate users, accounts, environment keys, custom binaries and wrappers never merge.
  const distinct = [
    { ...remoteOld, id: 'other-user', executable: '/home/other/.local/bin/claude' },
    { ...remoteOld, id: 'custom-bin', executable: '/usr/local/bin/claude' },
    { ...remoteOld, id: 'custom-wrapper', executable_args: ['/home/dev/wrapper.mjs'] },
    { ...remoteOld, id: 'other-config', native_config: { kind: 'claude' as const, config_dir: '/home/dev/.claude-work' } },
    { ...remoteOld, id: 'other-env', environment_keys: ['ANTHROPIC_API_KEY'] },
  ];
  for (const variant of distinct) {
    const parsed = agentProfileSchema.parse(variant);
    assert.notEqual(agentConnectionIdentity(remoteOld), agentConnectionIdentity(parsed));
    assert.equal(profiles.findEquivalent(parsed), null);
  }
});
