// Keyless protocol fixture: invokes the generated guard's actual live listener.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const profile = process.argv[process.argv.indexOf('--profile') + 1];
const listeners = new Map();
const guard = await import(
  pathToFileURL(path.join(process.env.DSH_HOME, 'profiles', profile, 'guard.mjs')).href
);
let executorGuard;
guard.apply({
  get(name) {
    if (name === 'tools')
      return {
        guard(callback) {
          executorGuard = callback;
        },
        schemas: () => [{ name: 'mcp__crossnode__workspace_info' }],
      };
    if (name === 'loader') return { await: async () => {} };
  },
  on(name, callback) {
    listeners.set(name, callback);
  },
  provide() {},
});
assert.equal(typeof executorGuard({ name: 'bash' }), 'string');
assert.equal(executorGuard({ name: 'mcp__crossnode__workspace_info' }), undefined);
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const live = (sessionId, frame) =>
  listeners.get('agent/assistant-stream')({ agent: { session: { id: sessionId } }, frame });
let sessionId;
let waitId;
let done = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const rpc = JSON.parse(line);
  if (rpc.method === 'initialize') {
    send({
      id: rpc.id,
      result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: 'fixture' } },
    });
  } else if (rpc.method === 'session/prompt') {
    sessionId = rpc.params.sessionId;
    send({ id: rpc.id, result: { messageId: 'input' } });
    send({
      method: 'session.event',
      params: {
        sessionId,
        event: { type: 'agent/inbox/spliced', data: { inserted: [{ id: 'input' }] } },
      },
    });
    live('other-session', {
      type: 'start',
      attemptId: 'other-session:1',
      revision: 1,
      turn: 0,
      step: 0,
    });
    live('other-session', {
      type: 'chunk',
      attemptId: 'other-session:1',
      revision: 2,
      index: 0,
      chunk: { type: 'text-delta', index: 0, text: 'FOREIGN_SESSION' },
    });
    const attemptId = sessionId + ':1';
    live(sessionId, { type: 'start', attemptId, revision: 1, turn: 0, step: 0 });
    live(sessionId, {
      type: 'chunk',
      attemptId,
      revision: 2,
      index: 0,
      chunk: { type: 'reasoning-delta', index: 0, text: 'PRIVATE_REASONING' },
    });
    live(sessionId, {
      type: 'chunk',
      attemptId,
      revision: 3,
      index: 1,
      chunk: {
        type: 'tool-call-delta',
        index: 1,
        name: 'unsafe',
        argumentsDelta: 'PRIVATE_ARGUMENTS',
      },
    });
    live(sessionId, {
      type: 'chunk',
      attemptId,
      revision: 4,
      index: 2,
      chunk: { type: 'text-delta', index: 2, text: 'Early ' },
    });
    setTimeout(() => {
      live(sessionId, {
        type: 'chunk',
        attemptId,
        revision: 5,
        index: 3,
        chunk: { type: 'text-delta', index: 2, text: '正文' },
      });
      send({
        method: 'session.event',
        params: {
          sessionId,
          event: {
            type: 'assistant/message',
            seq: 3,
            data: {
              turn: 0,
              step: 0,
              message: { role: 'assistant', content: [{ type: 'text', text: 'Early 正文' }] },
            },
          },
        },
      });
      live(sessionId, {
        type: 'end',
        attemptId,
        revision: 6,
        index: 4,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 3 },
      });
      send({
        method: 'session.event',
        params: { sessionId, event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
      });
      done = true;
      if (waitId) send({ id: waitId, result: {} });
    }, 250);
  } else if (rpc.method === 'session/wait') {
    waitId = rpc.id;
    if (done) send({ id: rpc.id, result: {} });
  } else if (rpc.method === 'shutdown') {
    send({ id: rpc.id, result: {} });
    process.exit(0);
  }
});
