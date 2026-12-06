import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const mode = process.env.CROSSNODE_DSH_FIXTURE ?? 'success';
const profile = process.argv[process.argv.indexOf('--profile') + 1];
const directory = path.join(process.env.DSH_HOME, 'profiles', profile);
const patch = JSON.parse(await fs.readFile(path.join(directory, 'cordis.patch.yml'), 'utf8'));
assert.equal(patch.length, 1);
assert.ok(patch[0].insert.some((row) => row.id === 'crossnode-mcp'));
assert.ok(!patch[0].insert.some((row) => /shell|terminal|tool-fs|subagent|tool-cordis/.test(row.name)));
assert.ok(patch[0].insert.find((row) => row.id === 'sdk-jsonrpc-server').inject.includes('crossnodeGuard'));
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const schemas = [{ name: 'mcp__crossnode__workspace_info' }];
if (mode === 'unsafe-tools') schemas.push({ name: 'bash' });
let guard;
const guardModule = await import(pathToFileURL(path.join(directory, 'guard.mjs')).href);
guardModule.apply({
  get(name) {
    if (name === 'tools') return { guard(callback) { guard = callback; }, schemas: () => schemas };
    if (name === 'loader') return { await: async () => {} };
  },
  on() {},
  provide() {},
});
assert.equal(guard({ name: 'mcp__crossnode__workspace_info' }), undefined);
assert.equal(typeof guard({ name: 'bash' }), 'string');
assert.equal(typeof guard({ name: 'mcp__other__execute' }), 'string');
let sessionId;
let resumed = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    assert.equal(message.params.provider, 'deepseek-official');
    assert.equal(message.params.model, 'fixture-model');
    assert.equal(message.params.reasoningEffort, 'high');
    send({ id: message.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } } });
  } else if (message.method === 'session/resume') {
    resumed = true;
    sessionId = message.params.sessionId;
    send({ id: message.id, result: {} });
  } else if (message.method === 'session/prompt') {
    if (mode === 'resume') assert.equal(resumed, true);
    sessionId = message.params.sessionId;
    if (mode === 'image') {
      assert.ok(message.params.contentBlocks.length >= 2);
      assert.equal(message.params.contentBlocks[0].type, 'text');
      const images = message.params.contentBlocks.slice(1);
      for (const image of images) {
        assert.equal(image.type, 'image');
        assert.equal(image.mimeType, 'image/png');
        assert.equal(Buffer.from(image.data, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      }
      send({ method: 'session.event', params: { sessionId, event: { type: 'user/message', data: { content: images } } } });
    }
    if (mode === 'hang') return;
    send({ method: 'session.status', params: { sessionId, status: 'idle' } });
    send({ id: message.id, result: { messageId: 'input-1' } });
    if (mode !== 'no-receipt') send({ method: 'session.event', params: { sessionId, event: { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'input-1' }] } } } });
    send({ method: 'session.event', params: { sessionId, event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Fixture result' }] } } } } });
    send({ method: 'session.event', params: { sessionId, event: { type: 'turn/end', data: { reason:
      mode === 'rate-limit' ? {kind:'error',error:{code:'RATE_LIMIT',message:'429 SECRET_PROVIDER_BODY https://provider.invalid/?key=SECRET'}}
        : { kind: mode === 'failed' ? 'error' : 'completed' } } } } });
  } else if (message.method === 'session/wait') {
    send({ method: 'session.status', params: { sessionId, status: 'idle' } });
    send({ id: message.id, result: {} });
  } else if (message.method === 'shutdown') {
    send({ id: message.id, result: {} });
    process.exit(0);
  }
});
