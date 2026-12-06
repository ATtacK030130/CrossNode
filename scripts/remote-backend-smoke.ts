// Credentials arrive only over the parent-owned IPC channel; never argv, environment or disk.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { createFixture } from './fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
if (!process.send) throw new Error('Run this verification through a trusted IPC parent.');
const credentials = await new Promise<{ password: string }>((resolve) =>
  process.once('message', (message) => resolve(message as { password: string })),
);
const known = await fs.readFile(path.join(os.homedir(), '.ssh', 'known_hosts'), 'utf8');
const entry = known
  .split(/\r?\n/)
  .find(
    (line) =>
      line.split(' ')[0]?.split(',').includes('203.0.113.10') && line.includes('ssh-ed25519'),
  );
if (!entry) throw new Error('Previously trusted ed25519 host key is not available.');
const expected =
  'SHA256:' +
  createHash('sha256')
    .update(Buffer.from(entry.split(/\s+/)[2], 'base64'))
    .digest('base64')
    .replace(/=+$/, '');
const base = path.resolve('.crossnode', 'backend-remote-' + Date.now());
const fixture = await createFixture(base);
const host = await Host.open(fixture.config);
await host.listen();
const backend = new Backend(host);
const rpc = async (method: string, params: Record<string, unknown> = {}) =>
  (
    (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
      data: any;
    }
  ).data;
try {
  await rpc('nodes.register', {
    id: 'us-test',
    name: 'Authorized US verification node',
    host: '203.0.113.10',
    port: 22,
    username: 'root',
    execution_user: 'dev',
    host_key_sha256: expected,
    remote_root: '/home/dev/crossnode-backend-20261024',
    remote_node: '/usr/bin/node',
    remote_claude: '/home/dev/.local/bin/claude',
  });
  await rpc('nodes.connect', { node_id: 'us-test', credentials });
  credentials.password = '';
  const check = await backend.nodes.exec(
    'us-test',
    'runuser -u dev -- /home/dev/.local/bin/claude --version',
  );
  let version = '';
  check.on('data', (b: Buffer) => (version += b.toString()));
  check.stderr.resume();
  await new Promise<void>((resolve, reject) => {
    check.once('close', (code: number) =>
      code === 0 ? resolve() : reject(new Error('Existing Claude installation check failed.')),
    );
  });
  process.send!({
    phase: 'authenticated',
    claude_version: version.trim(),
    host_key_verified: true,
  });
  const grant = await rpc('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'remote-api-smoke',
    modes: ['read', 'edit', 'execute'],
    command_profiles: ['test', 'probe'],
    approval_tools: [],
    ttl_seconds: 900,
  });
  const input = {
    id: 'remote-api-smoke',
    project_id: 'p0-workspace',
    node_id: 'us-test',
    grant_id: grant.id,
    provider: 'claude',
    idempotency_key: 'remote-api-smoke',
    timeout_ms: 180000,
    prompt:
      'Use only Crossnode tools. This is an authorized isolated arithmetic test project on the local Windows execution node. Read workspace_info and arithmetic.mjs. Fix sum to return a + b, using the returned hash and an idempotency key. Run profile test, poll its operation until finished, then run profile probe and poll it. Report the actual execution platform and test exit code. Do not use native file or shell tools. Do not change any other file.',
  };
  const started = await rpc('sessions.create', input);
  const duplicate = await rpc('sessions.create', input);
  let terminal: any;
  for (let i = 0; i < 450; i++) {
    terminal = await rpc('sessions.get', { session_id: started.id });
    if (!['accepted', 'preparing', 'running', 'cancelling'].includes(terminal.status)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const operations = host.store.db
    .prepare(
      'SELECT id,status,tool,result_json FROM operations WHERE grant_id=? ORDER BY created_at',
    )
    .all(grant.id)
    .map((row) => ({
      id: String(row.id),
      status: String(row.status),
      tool: String(row.tool),
      result: JSON.parse(String(row.result_json)),
    }));
  const source = await fs.readFile(path.join(fixture.root, 'arithmetic.mjs'), 'utf8');
  const events = await rpc('sessions.events', { session_id: started.id, limit: 200 });
  const usedTools = events
    .flatMap((event: any) => event.payload.native?.message?.content ?? [])
    .filter((item: any) => item.type === 'tool_use')
    .map((item: any) => item.name);
  const tests = operations.filter(
    (op) => op.tool === 'commands_start' && op.result.profile_id === 'test',
  );
  const probe = operations.find(
    (op) => op.tool === 'commands_start' && op.result.profile_id === 'probe',
  );
  const passed =
    terminal.status === 'succeeded' &&
    duplicate.id === started.id &&
    source.includes('return a + b') &&
    tests.length === 1 &&
    tests[0].result.exit_code === 0 &&
    probe?.result.platform === 'win32' &&
    usedTools.length > 0 &&
    usedTools.every((name: string) => name.startsWith('mcp__crossnode__'));
  const report = {
    status: passed ? 'passed' : 'failed',
    at: new Date().toISOString(),
    version: version.trim(),
    host_key_verified: true,
    session: terminal,
    duplicate_session_id: duplicate.id,
    operations,
    tools: usedTools,
    capability_revoked: host.store.revoked(grant.id),
    fixture: base,
    model_called: true,
  };
  await fs.writeFile(path.join(base, 'report.json'), JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  process.send!({
    phase: 'completed',
    status: report.status,
    session_status: terminal.status,
    operations: operations.map((op) => ({ id: op.id, status: op.status, tool: op.tool })),
    tools: usedTools,
    report: path.join(base, 'report.json'),
  });
  if (!passed) process.exitCode = 1;
} finally {
  credentials.password = '';
  await backend.close();
  await host.close();
  process.disconnect();
}
