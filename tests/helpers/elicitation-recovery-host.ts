// Test-only subprocess: real Host/Backend persistence and RPC, no Agent/model launch.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Host } from '../../packages/p0-host/src/host.ts';
import { Backend, requestErrorOutcome } from '../../packages/coordinator/src/backend.ts';
import { publicError } from '../../packages/contracts/src/index.ts';

const config = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const host = await Host.open(config);
const hostUrl = await host.listen();
const backend = new Backend(host, { connectionServiceDirectory: path.join(config.state_dir, 'no-service') });
backend.teamService.scheduler.ports.availableSlots = () => 0;
backend.teamService.scheduler.tick = async () => {};
backend.conversations.ports.launch = () => { throw new Error('Recovery fixture cannot launch an Agent.'); };
const rpc = async (method: string, params: Record<string, unknown>) => backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });
const grant = host.config.grants[0];
const project = host.config.workspace.id;
if (!backend.db.prepare('SELECT 1 FROM agent_sessions WHERE id=?').get(grant.session_id)) {
  await rpc('agent_profiles.create', { id: 'recovery-profile', name: 'Synthetic recovery', node_id: 'local', provider: 'claude', executable: process.execPath, web_search: 'disabled' });
  await rpc('conversations.create', { id: 'recovery-chat', project_id: project, agent_profile_id: 'recovery-profile', expected_profile_revision: 1 });
  const now = new Date().toISOString();
  backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(grant.session_id, project, 'local', grant.id, 'claude', 'recovery-turn', 'synthetic', '{}', 'running', 'recovery-native-context', now, now);
  backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(grant.session_id, 'recovery-chat', 'recovery-turn', 'synthetic', 'Synthetic request', 'running', grant.id, now, now);
  host.startSessionLease(grant.id, grant.session_id);
}
let dropOwnerReply = false;
const ownerRequests: Array<{ request_id: string; method: string }> = [];
const owner = createServer(async (request, response) => {
  try {
    if (request.url !== '/api/v1/rpc' || request.method !== 'POST') { response.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString());
    ownerRequests.push({ request_id: input.request_id, method: input.method });
    try {
      const result = await backend.invoke(input);
      if (dropOwnerReply && input.method === 'questions.respond') {
        dropOwnerReply = false;
        process.send?.({ event: 'owner_reply_dropped', request_id: input.request_id });
        request.socket.destroy();
        return;
      }
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ api_version: '1', request_id: input.request_id, ok: false, error: { ...publicError(error), outcome: requestErrorOutcome(error) ?? 'unknown' } }));
    }
  } catch { response.destroy(); }
});
await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
let closing = false;
process.on('message', async (message: any) => {
  try {
    if (message.command === 'dropOwnerReply') dropOwnerReply = true;
    if (message.command === 'inspect') {
      process.send?.({ id: message.id, result: {
        questions: host.store.userInputs(true),
        events: host.store.localEvents(0, 1000),
        requests: backend.db.prepare('SELECT request_id,status FROM management_requests').all(),
        session: backend.db.prepare('SELECT id,status,native_session_id,result_json FROM agent_sessions WHERE id=?').get(grant.session_id),
        turn: backend.db.prepare('SELECT id,status,grant_id FROM conversation_turns WHERE id=?').get(grant.session_id),
        grant_revoked: host.store.revoked(grant.id), grant_reason: host.store.revocationReason(grant.id),
        approvals: host.store.pendingApprovals().length, owner_requests: ownerRequests,
        operation_count: host.store.operationCount(),
      } }); return;
    }
    if (message.command === 'close' && !closing) {
      closing = true;
      owner.closeAllConnections(); await new Promise<void>(resolve => owner.close(() => resolve()));
      await backend.close(); await host.close();
      process.send?.({ id: message.id, result: true }); process.disconnect(); return;
    }
    process.send?.({ id: message.id, result: true });
  } catch (error) { process.send?.({ id: message.id, error: publicError(error) }); }
});
process.send?.({ event: 'ready', hostUrl, ownerUrl: 'http://127.0.0.1:' + (owner.address() as { port: number }).port + '/api/v1' });
