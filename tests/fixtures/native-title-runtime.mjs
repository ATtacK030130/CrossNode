// Synthetic transports only: no provider executable, credentials, or model calls.
import { createInterface } from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const provider = process.argv[2];
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');

// The production Codex adapter checks the installed app-server schema before
// resuming a thread. Keep this fixture self-contained and deterministic by
// answering that probe instead of waiting for the JSON-RPC stdin loop.
if (process.argv.includes('generate-json-schema')) {
  const out = process.argv[process.argv.indexOf('--out') + 1];
  const fs = await import('node:fs/promises');
  await fs.mkdir(path.join(out, 'v2'), { recursive: true });
  await fs.writeFile(
    path.join(out, 'v2', 'ThreadResumeParams.json'),
    JSON.stringify({ properties: { dynamicTools: { type: 'array' } } }),
  );
  await fs.writeFile(
    path.join(out, 'v2', 'ThreadForkParams.json'),
    JSON.stringify({ properties: { dynamicTools: { type: 'array' } } }),
  );
  process.exit(0);
}

let sessionId;
let metadataReads = 0;
if (provider === 'dsh') {
  const profile = process.argv[process.argv.indexOf('--profile') + 1];
  const guard = await import(
    pathToFileURL(path.join(process.env.DSH_HOME, 'profiles', profile, 'guard.mjs')).href
  );
  guard.apply({
    get(name) {
      if (name === 'tools')
        return { guard() {}, schemas: () => [{ name: 'mcp__crossnode__workspace_info' }] };
      if (name === 'loader') return { await: async () => {} };
    },
    on() {},
    provide() {},
  });
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize')
    send({ id: message.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: 'fixture' } } });
  if (message.method === 'config/read') send({ id: message.id, result: { config: {} } });
  if (message.method === 'thread/start' || message.method === 'thread/resume') {
    sessionId = message.params.threadId ?? 'native-codex';
    send({ id: message.id, result: { thread: { id: sessionId, name: '  Existing\nthread title  ' } } });
  }
  if (message.method === 'thread/read' && process.argv[3] === 'title-read') {
    if (message.params.threadId !== sessionId || message.params.includeTurns !== false)
      throw Error('Unexpected thread/read scope');
    metadataReads++;
    const thread = { id: sessionId, name: null, preview: 'Compiled user message' };
    if (metadataReads === 2) Object.assign(thread, { id: 'unrelated', name: 'Another title' });
    if (metadataReads === 3) {
      thread.name = 'Named after the reply';
      send({ method: 'thread/name/updated', params: { threadId: 'unrelated', threadName: 'Ignore' } });
      send({ method: 'thread/name/updated', params: { threadId: sessionId, threadName: thread.name } });
    }
    send({ id: message.id, result: { thread } });
  }
  if (message.method === 'turn/start') {
    send({ id: message.id, result: { turn: { id: 'turn-fixture' } } });
    send({ method: 'item/agentMessage/delta', params: { delta: 'Body stays a body' } });
    send({ method: 'thread/name/updated', params: { threadId: sessionId, threadName: '\u001b[31m Native\tCodex\u001b[0m ' } });
    send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: 'turn-fixture', status: 'completed' } } });
  }
  if (message.method === 'session/prompt') {
    sessionId = message.params.sessionId;
    send({ id: message.id, result: { messageId: 'input-1' } });
    send({ method: 'session.event', params: { sessionId, event: { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'input-1' }] } } } });
    send({ method: 'session.event', params: { sessionId: 'another-session', event: { type: 'session/title', data: { title: 'Unrelated title', source: { kind: 'provider' } } } } });
    for (const kind of ['fallback', 'provider', 'user'])
      send({ method: 'session.event', params: { sessionId, event: { type: 'session/title', data: { title: ` Native\nDSH ${kind}\u0000 `, messageSeqs: [], source: { kind } } } } });
    send({ method: 'session.event', params: { sessionId, event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Body stays a body' }] } } } } });
    send({ method: 'session.event', params: { sessionId, event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } } });
  }
  if (message.method === 'session/wait') send({ id: message.id, result: {} });
  if (message.method === 'shutdown') {
    send({ id: message.id, result: {} });
    process.exit(0);
  }
});
