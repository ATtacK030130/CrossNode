import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Sessions, localDshRecoveryDirectories } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db), sessions = new Sessions(db, nodes);
  t.after(async () => { await sessions.close(); nodes.close(); db.close(); });
  let order = 0;
  const absolute = (...parts: string[]) => path.resolve(process.platform === 'win32' ? 'C:/synthetic-crossnode' : '/synthetic-crossnode', ...parts);
  const home = absolute('agents', 'dsh-one');
  const seed = (id: string, directory: unknown, options: {
    provider?: string; node?: string; home?: unknown; snapshot?: string; status?: string; project?: string;
  } = {}) => {
    const created = new Date(Date.UTC(2026, 10, 6, 0, 0, order++)).toISOString();
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      created_at,updated_at,runtime_directory,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, options.project ?? 'synthetic-project', options.node ?? 'local', 'grant-' + id, options.provider ?? 'dsh',
      id, 'synthetic-hash', '{}', options.status ?? 'failed', created, created, directory as string | null,
      options.snapshot === undefined ? JSON.stringify({ provider: 'dsh', node_id: 'local',
        runtime: { dsh: { home: options.home === undefined ? home : options.home } } }) : options.snapshot,
    );
  };
  const candidates = (value = home) => sessions.conversationRuntimes.localDshRecoveryDirectories!(value);
  return { db, sessions, absolute, home, seed, candidates };
}

test('a new local DSH context can nominate older persisted owner directories across failed attempts', async t => {
  const f = fixture(t), old = f.absolute('runs', 'old-owner'), recent = f.absolute('runs', 'new-attempt');
  f.seed('old-owner', old, { status: 'unknown', project: 'older-project' });
  f.seed('new-context-failed', recent);
  f.seed('another-new-context-failed', f.absolute('runs', 'newer-attempt'));
  assert.deepEqual(f.candidates(), [f.absolute('runs', 'newer-attempt'), recent, old]);
  assert.deepEqual(localDshRecoveryDirectories(f.db, f.home), f.candidates());
  assert.equal(f.sessions.live.size, 0, 'finding persisted candidates cannot start a worker');
});

test('DSH recovery candidates exclude foreign homes, remote nodes, other providers and malformed bindings', async t => {
  const f = fixture(t), valid = f.absolute('runs', 'valid');
  f.seed('valid', valid);
  f.seed('other-home', f.absolute('runs', 'other-home'), { home: f.absolute('agents', 'dsh-two') });
  f.seed('other-node', f.absolute('runs', 'other-node'), { node: 'remote' });
  f.seed('other-provider', f.absolute('runs', 'other-provider'), { provider: 'claude' });
  f.seed('broken-json', f.absolute('runs', 'broken-json'), { snapshot: '{broken' });
  f.seed('null-snapshot', f.absolute('runs', 'null-snapshot'), { snapshot: 'null' });
  f.seed('missing-home', f.absolute('runs', 'missing-home'), { home: null });
  f.seed('relative-home', f.absolute('runs', 'relative-home'), { home: 'agents/dsh-one' });
  f.seed('unbound-node', f.absolute('runs', 'unbound-node'), { snapshot: JSON.stringify({
    provider: 'dsh', node_id: 'remote', runtime: { dsh: { home: f.home } },
  }) });
  f.seed('unbound-provider', f.absolute('runs', 'unbound-provider'), { snapshot: JSON.stringify({
    provider: 'claude', node_id: 'local', runtime: { dsh: { home: f.home } },
  }) });
  f.seed('relative-directory', 'runs/relative');
  f.seed('missing-directory', null);
  assert.deepEqual(f.candidates(), [valid]);
  assert.deepEqual(f.candidates('relative-home'), []);
});

test('local path normalization deduplicates directories and respects platform home identity', async t => {
  const f = fixture(t), directory = f.absolute('runs', 'owner');
  const alias = process.platform === 'win32' ? directory.toUpperCase().replaceAll('\\', '/') : directory + path.sep;
  const homeAlias = process.platform === 'win32' ? f.home.toUpperCase().replaceAll('\\', '/') + '/' : f.home + path.sep;
  f.seed('first', directory);
  f.seed('alias', alias, { home: homeAlias });
  assert.deepEqual(f.candidates(), [alias]);
  assert.deepEqual(f.candidates(homeAlias), [alias]);
  if (process.platform !== 'win32') {
    f.seed('case-distinct-home', f.absolute('runs', 'case-distinct'), { home: f.home.toUpperCase() });
    assert.deepEqual(f.candidates(), [alias], 'POSIX homes remain case-sensitive');
  }
});
