// Synthetic guarded DSH peer only. Never contacts a model or provider.
import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const profile = process.argv[process.argv.indexOf('--profile') + 1];
const directory = path.join(process.env.DSH_HOME, 'profiles', profile);
const guardModule = await import(pathToFileURL(path.join(directory, 'guard.mjs')).href);
let guard;
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
guardModule.apply({
  get(name) {
    if (name === 'tools')
      return {
        guard(fn) {
          guard = fn;
        },
        schemas() {
          return [{ name: 'mcp__crossnode__workspace_info' }];
        },
      };
    if (name === 'loader') return { await: async () => {} };
  },
  on() {},
  provide() {},
});
assert.equal(typeof guard({ name: 'bash' }), 'string');
assert.equal(guard({ name: 'mcp__crossnode__workspace_info' }), undefined);
await fs.access(path.join(directory, 'cordis.patch.yml'));
let sessionId;
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize')
    send({
      id: m.id,
      result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } },
    });
  else if (m.method === 'session/prompt') {
    sessionId = m.params.sessionId;
    const text = m.params.contentBlocks[0].text;
    const nonce = text.match(/CROSSNODE_CONNECTION_TEST_NONCE=([a-f0-9]{32,128})$/m)?.[1];
    send({ id: m.id, result: { messageId: 'fixture-prompt' } });
    send({
      method: 'session.event',
      params: {
        sessionId,
        event: { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'fixture-prompt' }] } },
      },
    });
    send({
      method: 'session.event',
      params: {
        sessionId,
        event: {
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: nonce }] } },
        },
      },
    });
    send({
      method: 'session.event',
      params: { sessionId, event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    });
  } else if (m.method === 'session/wait') send({ id: m.id, result: {} });
  else if (m.method === 'shutdown') {
    send({ id: m.id, result: {} });
    process.exit(0);
  }
});
