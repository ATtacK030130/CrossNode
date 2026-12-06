import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { AgentDiscoveryService } from '../packages/coordinator/src/agent-discovery-service.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import type { AgentDiscoveryReport, DiscoveryEnvironment } from '../packages/coordinator/src/agent-discovery.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function report(node = 'local', version = '1.0.0'): AgentDiscoveryReport {
  const root = node === 'local' ? path.join(os.tmpdir(), 'fixture-agent') : '/home/dev/agent';
  return {
    node_id: node, execution_user: node === 'local' ? null : 'dev', platform: process.platform,
    checked_at: new Date().toISOString(),
    candidates: [{ candidate_id: 'candidate-1', installation_id: 'install-1', installation_root: root,
      provider: 'claude', name: 'Claude Code', node_id: node, executable: root + '/claude', executable_args: [],
      detected_paths: [root + '/claude'], sources: ['known_location'], confidence: 'package_metadata',
      supported: true, adoptable: true, reason: 'KNOWN_NODE_PACKAGE', requires_configuration: [],
      version, version_source: 'package_metadata', version_checked: false,
      metadata: { package_name: '@anthropic-ai/claude-code', package_json: root + '/package.json' },
      preparation_required: false, authentication_checked: false, model_verified: false,
      profile_draft: { provider: 'claude', node_id: node, name: 'Claude Code', executable: root + '/claude',
        executable_args: [], environment_keys: [], web_search: 'disabled' } }],
    providers: [{ provider: 'claude', found: true, candidate_ids: ['candidate-1'], manual_input_required: false,
      manual_reason: null, configuration_required: false }],
    scan: { phase: 'complete', complete: true, directories_checked: 1, directories_queued: 1,
      directory_limit: null, candidate_limit: null, truncated: false, ignored_relative_directories: 0,
      unreadable_directories: 0, unreadable_files: 0, metadata_errors: 0 },
    execution_performed: false, model_called: false, authentication_checked: false,
    automatic_registration: false, configuration_imported: false,
  };
}
function fixture() {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register({ id: 'remote', name: 'Remote', host: 'example.invalid', username: 'root', execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/home/dev/crossnode', remote_claude: '/home/dev/.local/bin/claude' });
  return { db, nodes };
}

test('background scans return immediately, share work, and cancel only the requesting observer', async () => {
  const { db, nodes } = fixture();
  const pending = deferred<AgentDiscoveryReport>();
  let calls = 0;
  let signal: AbortSignal | undefined;
  const service = new AgentDiscoveryService(db, nodes, { local: async (_input, context) => {
    calls++; signal = context?.signal; return pending.promise;
  } });
  const a = service.start({ providers: ['claude'] });
  const b = service.start({ providers: ['claude'] });
  assert.equal(a.state, 'running');
  assert.notEqual(a.scan_id, b.scan_id);
  await tick();
  assert.equal(calls, 1);
  service.cancel(a.scan_id);
  assert.equal(signal?.aborted, false);
  pending.resolve(report());
  await tick();
  assert.equal(service.get(a.scan_id).state, 'cancelled');
  assert.equal(service.get(b.scan_id).state, 'completed');
  await service.close(); db.close();
});

test('cancelling all observers releases the worker and late results do not overwrite a new scan', async () => {
  const { db, nodes } = fixture();
  const old = deferred<AgentDiscoveryReport>();
  let signal: AbortSignal | undefined;
  let calls = 0;
  const service = new AgentDiscoveryService(db, nodes, { local: async (_input, context) => {
    if (++calls === 1) { signal = context?.signal; return old.promise; }
    return report('local', '2.0.0');
  } });
  const a = service.start(); await tick();
  service.cancel(a.scan_id);
  assert.equal(signal?.aborted, true);
  const b = service.start(); await tick();
  old.resolve(report('local', '1.0.0')); await tick();
  assert.equal(calls, 2);
  assert.equal(service.get(b.scan_id).report?.candidates[0].version, '2.0.0');
  assert.equal(service.get(a.scan_id).state, 'cancelled');
  await service.close(); db.close();
});

test('custom locations survive service restart without a directory-count limit and project hints are supplied', async () => {
  const { db, nodes } = fixture();
  const roots = Array.from({ length: 24 }, (_, i) => path.join(os.tmpdir(), 'custom-agent-' + i));
  const project = path.join(os.tmpdir(), 'projects', 'work');
  const known = { node_id: 'local', provider: 'claude' as const, executable: path.join(os.tmpdir(), 'my-cli'), executable_args: [] };
  let context: DiscoveryEnvironment | undefined;
  const first = new AgentDiscoveryService(db, nodes, { projectDirectories: () => [project], profiles: () => [known],
    local: async (_input, value) => { context = value; return report(); } });
  await first.discover({ additional_directories: roots });
  assert.deepEqual(context?.project_directories, [project]);
  assert.equal(context?.known_locations?.[0].executable, known.executable);
  await first.close();
  let remembered: string[] = [];
  const second = new AgentDiscoveryService(db, nodes, { local: async input => {
    remembered = input?.additional_directories ?? []; return report();
  } });
  await second.discover({});
  for (const root of roots) assert.ok(remembered.includes(root));
  assert.ok(remembered.includes(report().candidates[0].installation_root));
  await second.close(); db.close();
});

test('cached results show immediately but are revalidated; stable installations retain version-change evidence', async () => {
  const { db, nodes } = fixture();
  const first = new AgentDiscoveryService(db, nodes, { local: async () => report() });
  await first.discover({}); await first.close();
  const pending = deferred<AgentDiscoveryReport>();
  const next = new AgentDiscoveryService(db, nodes, { local: async () => pending.promise });
  const job = next.start();
  assert.equal(job.cached, true);
  assert.equal(job.report?.candidates[0].version, '1.0.0');
  pending.resolve(report('local', '2.0.0')); await tick();
  const result = next.get(job.scan_id);
  assert.equal(result.state, 'completed');
  assert.equal(result.cached, false);
  assert.equal(result.report?.candidates[0].previous_version, '1.0.0');
  assert.equal(result.report?.candidates[0].update_detected, true);
  await next.close(); db.close();
});

test('remote discovery receives server paths, never local project roots, and keeps failures distinct from empty results', async () => {
  const { db, nodes } = fixture();
  let context: { project_directories?: string[]; known_locations?: DiscoveryEnvironment['known_locations'] } | undefined;
  let reject = false;
  const service = new AgentDiscoveryService(db, nodes, { projectDirectories: () => ['D:/private/project'], remote: async (input, _nodes, value) => {
    assert.equal(input.node_id, 'remote'); context = value;
    if (reject) throw new CrossnodeError('DISCONNECTED', 'Reconnect the server.');
    return report('remote');
  } });
  await service.discover({ node_id: 'remote' });
  assert.deepEqual(context?.project_directories, ['/home/dev/crossnode']);
  assert.ok(context?.known_locations?.some(location => location.executable === '/home/dev/.local/bin/claude'));
  reject = true;
  const job = service.start({ node_id: 'remote', refresh: true }); await tick();
  const result = service.get(job.scan_id);
  assert.equal(result.state, 'failed');
  assert.equal(result.error?.code, 'DISCONNECTED');
  assert.equal(result.cached, true);
  await service.close(); db.close();
});

test('changing remote execution user isolates remembered paths and rejects a result from the old identity', async () => {
  const { db, nodes } = fixture();
  const pending = deferred<AgentDiscoveryReport>();
  let roots: string[] = [];
  let calls = 0;
  const service = new AgentDiscoveryService(db, nodes, { remote: async input => {
    roots = input.additional_directories ?? [];
    return ++calls === 1 ? pending.promise : report('remote');
  } });
  const job = service.start({ node_id: 'remote', additional_directories: ['/home/dev/private-install'] }); await tick();
  const previous = nodes.config('remote');
  db.prepare('UPDATE nodes SET config_json=? WHERE id=?').run(JSON.stringify({ ...previous, execution_user: 'other' }), 'remote');
  pending.resolve(report('remote')); await tick();
  assert.equal(service.get(job.scan_id).error?.code, 'NODE_CHANGED');
  await service.discover({ node_id: 'remote' });
  assert.deepEqual(roots, []);
  await service.close(); db.close();
});

test('progress appears before completion; shutdown cancels promptly and fences delayed filesystem work from closed DB', async () => {
  const { db, nodes } = fixture();
  const pending = deferred<AgentDiscoveryReport>();
  let signal: AbortSignal | undefined;
  const service = new AgentDiscoveryService(db, nodes, { local: async (_input, context) => {
    signal = context?.signal;
    const progress = report(); progress.scan.phase = 'searching'; progress.scan.complete = false;
    context?.onProgress?.(progress);
    return pending.promise;
  } });
  const job = service.start(); await tick();
  assert.equal(service.get(job.scan_id).report?.scan.phase, 'searching');
  assert.equal(service.get(job.scan_id).state, 'running');
  await service.close();
  assert.equal(signal?.aborted, true);
  assert.equal(service.get(job.scan_id).state, 'cancelled');
  db.close();
  pending.resolve(report()); await tick();
  assert.throws(() => service.start(), { code: 'BUSY' });
});

test('failed OS hint collection preserves partial coverage and does not cache a definitive missing installation', async () => {
  const { db, nodes } = fixture();
  const service = new AgentDiscoveryService(db, nodes, {
    footprints: async () => ({ directories: [], complete: false }),
    local: async () => {
      const empty = report(); empty.candidates = [];
      empty.providers = [{ provider: 'claude', found: false, candidate_ids: [], manual_input_required: true,
        manual_reason: 'NOT_FOUND_IN_SEARCH_LOCATIONS', configuration_required: false }];
      return empty;
    },
  });
  const result = await service.discover({});
  assert.equal(result.scan.complete, false);
  assert.equal(result.providers[0].manual_reason, 'SCAN_INCOMPLETE');
  assert.equal(db.prepare('SELECT count(*) n FROM agent_discovery_cache').get()!.n, 0);
  await service.close(); db.close();
});

test('additional OS hints augment rather than replace the fast pass and never launch programs', async () => {
  const { db, nodes } = fixture();
  let calls = 0;
  const service = new AgentDiscoveryService(db, nodes, {
    footprints: async () => ({ directories: [path.join(os.tmpdir(), 'shortcut-install')], complete: true }),
    local: async (input, context) => {
      const result = report();
      if (++calls === 2) {
        assert.equal(context?.include_default_directories, false);
        assert.ok(input?.additional_directories?.includes(path.join(os.tmpdir(), 'shortcut-install')));
        result.candidates[0].installation_id = 'install-2';
        result.candidates[0].candidate_id = 'candidate-2';
      }
      return result;
    },
  });
  const result = await service.discover({});
  assert.equal(calls, 2);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.scan.directories_checked, 2);
  assert.equal(result.model_called, false);
  await service.close(); db.close();
});

test('completed results from a prior server identity cannot be adopted after editing the node', async () => {
  const { db, nodes } = fixture();
  const service = new AgentDiscoveryService(db, nodes, { remote: async () => report('remote') });
  const job = service.start({ node_id: 'remote' }); await tick();
  assert.equal(service.get(job.scan_id).state, 'completed');
  const previous = nodes.config('remote');
  db.prepare('UPDATE nodes SET config_json=? WHERE id=?').run(JSON.stringify({ ...previous, host: 'different.invalid' }), 'remote');
  const invalid = service.get(job.scan_id);
  assert.equal(invalid.state, 'failed');
  assert.equal(invalid.report, null);
  assert.equal(invalid.error?.code, 'NODE_CHANGED');
  await service.close(); db.close();
});

test('refresh:false reuses a fresh complete cache immediately, while refresh:true rescans and prunes stale rows', async () => {
  const { db, nodes } = fixture();
  let calls = 0;
  let currentVersion = '1.0.0';
  const service = new AgentDiscoveryService(db, nodes, {
    remote: async () => { calls++; return report('remote', currentVersion); },
  });
  await service.discover({ node_id: 'remote' });
  assert.equal(calls, 1);
  // Opening the Add Agent dialog right after node onboarding uses refresh:false and gets instant cached results.
  const instant = service.start({ node_id: 'remote', refresh: false });
  assert.equal(instant.state, 'completed');
  assert.equal(instant.cached, true);
  assert.equal(instant.report?.candidates[0].version, '1.0.0');
  assert.equal(calls, 1);
  // Explicit refresh:true triggers a fresh scan and updates persisted installations.
  currentVersion = '2.0.0';
  const rescanned = await service.discover({ node_id: 'remote', refresh: true });
  assert.equal(calls, 2);
  assert.equal(rescanned.candidates[0].version, '2.0.0');
  await service.close(); db.close();
});
