import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from './fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
const executable = process.argv[2];
if (!executable || !path.isAbsolute(executable))
  throw new Error('Pass the installed absolute Codex executable path.');
const base = path.resolve('.crossnode', 'codex-live-' + Date.now());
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
  const grant = await rpc('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'codex-readonly-smoke',
    modes: ['read'],
    approval_tools: [],
    ttl_seconds: 300,
  });
  await rpc('sessions.create', {
    id: 'codex-readonly-smoke',
    project_id: 'p0-workspace',
    node_id: 'local',
    grant_id: grant.id,
    provider: 'codex',
    local_executable: executable,
    idempotency_key: 'codex-readonly-smoke',
    timeout_ms: 120000,
    prompt:
      'This is a read-only adapter verification. Call crossnode_workspace_info exactly once. Report only the execution_node_id and platform returned by that tool, then finish. Do not call other tools, read project files or run commands.',
  });
  let session: any;
  for (let i = 0; i < 280; i++) {
    session = await rpc('sessions.get', { session_id: 'codex-readonly-smoke' });
    if (!['accepted', 'preparing', 'running', 'cancelling'].includes(session.status)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const events = await rpc('sessions.events', { session_id: session.id, limit: 200 });
  const calls = events.filter((e: any) => e.payload.native?.method === 'item/tool/call');
  const results = events.filter((e: any) => e.payload.native?.method === 'crossnode/toolResult');
  const configured = events.find(
    (e: any) => e.payload.native?.method === 'crossnode/sessionConfigured',
  )?.payload.native.params;
  const pass =
    session.status === 'succeeded' &&
    calls.length === 1 &&
    calls[0].payload.native.params.tool === 'crossnode_workspace_info' &&
    results[0]?.payload.native.params.result.data.platform === 'win32';
  const report = {
    status: pass ? 'passed' : 'failed',
    at: new Date().toISOString(),
    session,
    configured,
    tool_calls: calls.map((e: any) => e.payload.native.params.tool),
    tool_results: results.map((e: any) => e.payload.native.params.result),
    capability_revoked: host.store.revoked(grant.id),
    model_called: true,
    scope:
      'single read-only real model turn; no native tool escape or broader write validation claim',
  };
  await fs.writeFile(path.join(base, 'report.json'), JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      status: report.status,
      session_status: session.status,
      configured,
      tool_calls: report.tool_calls,
      report: path.join(base, 'report.json'),
    }),
  );
  if (!pass) process.exitCode = 1;
} finally {
  await backend.close();
  await host.close();
}
