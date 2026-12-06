import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createCodexRuntime, normalizeCodexEvent, runCodex } from '../packages/agent-host/src/codex.ts';
import { normalizeDshEvent, runDsh } from '../packages/agent-host/src/dsh.ts';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import {
  MAX_NATIVE_TITLE_LENGTH,
  hasCrossnodePromptContext,
  normalizeNativeTitle,
  stripCrossnodePromptContext,
} from '../packages/agent-host/src/native-title.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { runtimeBootIdentity } from '../packages/agent-host/src/runtime-lease.ts';

test('native titles normalize terminal controls and Unicode within a fixed display limit', () => {
  assert.equal(
    normalizeNativeTitle(
      ' \u001b]0;hidden\u0007\u001b[31m研究\u001b[0m\n\t标题\u0000\u0085\u202e ',
    ),
    '研究 标题',
  );
  assert.equal(normalizeNativeTitle('safe\u001b]52;c;unterminated'), 'safe');
  assert.equal(normalizeNativeTitle('\u009b31mTitle\u009b0m'), 'Title');
  assert.equal(normalizeNativeTitle('\ud800Title\udfff'), 'Title');
  const long = normalizeNativeTitle('🧪'.repeat(MAX_NATIVE_TITLE_LENGTH + 1));
  assert.equal(Array.from(long!).length, MAX_NATIVE_TITLE_LENGTH);
  assert.equal(long, '🧪'.repeat(MAX_NATIVE_TITLE_LENGTH));
  for (const invalid of [null, undefined, 1, {}, [], '', ' \n\u0000\u202e '])
    assert.equal(normalizeNativeTitle(invalid), null);
});

test('native titles detect and strip leaked Crossnode prompt context blocks without harming normal titles', () => {
  const leakedAuth =
    '继续完成，我已经调大权限了\n\n[Crossnode current-turn authorization]\n{"permission_mode":"full_access"}';
  assert.equal(hasCrossnodePromptContext(leakedAuth), true);
  assert.equal(normalizeNativeTitle(leakedAuth), '继续完成，我已经调大权限了');

  const truncatedAuth = '继续完成，我已经调大权限了 [Crossnode current-turn auth…';
  assert.equal(hasCrossnodePromptContext(truncatedAuth), true);
  assert.equal(normalizeNativeTitle(truncatedAuth), '继续完成，我已经调大权限了');

  const shortTruncatedAuth = '继续完成 [Crossnode c';
  assert.equal(hasCrossnodePromptContext(shortTruncatedAuth), true);
  assert.equal(normalizeNativeTitle(shortTruncatedAuth), '继续完成');

  const leakedAttachments =
    '查看附件\n\n<crossnode_message_attachments>\nThe following files were explicitly attached';
  assert.equal(hasCrossnodePromptContext(leakedAttachments), true);
  assert.equal(normalizeNativeTitle(leakedAttachments), '查看附件');

  const leakedExtensions = '安装扩展 [Workstation-assigned extensions] []';
  assert.equal(hasCrossnodePromptContext(leakedExtensions), true);
  assert.equal(normalizeNativeTitle(leakedExtensions), '安装扩展');

  assert.equal(normalizeNativeTitle('[Crossnode current-turn authorization]\n{}'), null);
  assert.equal(stripCrossnodePromptContext('Crossnode 错误原因分析'), 'Crossnode 错误原因分析');
  assert.equal(hasCrossnodePromptContext('Crossnode 错误原因分析'), false);
  assert.equal(hasCrossnodePromptContext('Cross Node Startup Performance'), false);
  assert.equal(normalizeNativeTitle('Crossnode 错误原因分析'), 'Crossnode 错误原因分析');
});

test('Codex accepts only its confirmed thread/name/updated threadName field', () => {
  // codex-cli 0.164.0-alpha.11.1 generated ServerNotification.json and
  // v2/ThreadNameUpdatedNotification.json confirm this method and payload.
  assert.deepEqual(
    normalizeCodexEvent({
      method: 'thread/name/updated',
      params: { threadId: 'thread-1', threadName: ' Native\nthread ' },
    }),
    { kind: 'title', title: 'Native thread', native_session_id: 'thread-1' },
  );
  for (const params of [
    {},
    { threadName: null },
    { threadName: 123 },
    { threadName: 'No thread identity' },
    { threadId: 'thread-1', threadName: 'Task [Crossnode current-turn authorization]' },
    { threadName: '\u0000 \n' },
    { name: 'Wrong field', title: 'Wrong field', preview: 'User body' },
  ])
    assert.deepEqual(normalizeCodexEvent({ method: 'thread/name/updated', params }), {
      kind: 'native.event',
      native_type: 'thread/name/updated',
    });
  assert.equal(
    normalizeCodexEvent({ method: 'item/agentMessage/delta', params: { delta: 'A title?' } }).kind,
    'message.delta',
  );
});

test('DSH session/title preserves exact title ownership without guessing model generation', () => {
  // dsh-session-title/src/types.ts defines source.kind as these three values.
  for (const kind of ['fallback', 'provider', 'user']) {
    assert.deepEqual(
      normalizeDshEvent({
        method: 'session.event',
        params: {
          sessionId: 'dsh-1',
          event: {
            type: 'session/title',
            data: { title: ' Native\nDSH ', messageSeqs: [], source: { kind } },
          },
        },
      }),
      {
        kind: 'title',
        title: 'Native DSH',
        native_session_id: 'dsh-1',
        native_title_source: kind,
      },
    );
  }
  assert.deepEqual(
    normalizeDshEvent({
      method: 'session.event',
      params: {
        event: { type: 'session/title', data: { title: 'Explicit', source: { kind: 'llm' } } },
      },
    }),
    { kind: 'title', title: 'Explicit', native_session_id: null },
  );
  for (const data of [null, {}, { title: null }, { title: 1 }, { title: '\u0000' }])
    assert.equal(
      normalizeDshEvent({
        method: 'session.event',
        params: { event: { type: 'session/title', data } },
      }).kind,
      'native.event',
    );
  assert.equal(
    normalizeDshEvent({
      method: 'session.event',
      params: { event: { type: 'session/title-llm-request', data: { title: 'Not accepted' } } },
    }).kind,
    'native.event',
  );
});

test('existing adapter lifecycle and message events retain their normalized shapes', () => {
  assert.deepEqual(
    normalizeCodexEvent({ method: 'thread/started', params: { thread: { id: 'c' } } }),
    {
      kind: 'session.started',
      native_session_id: 'c',
    },
  );
  assert.deepEqual(
    normalizeCodexEvent({ method: 'item/agentMessage/delta', params: { delta: 'body' } }),
    {
      kind: 'message.delta',
      text: 'body',
    },
  );
  assert.deepEqual(normalizeCodexEvent({ method: 'item/tool/call', params: { tool: 'read' } }), {
    kind: 'tool.requested',
    tool: 'read',
  });
  assert.deepEqual(
    normalizeDshEvent({ method: 'crossnode/sessionStarted', params: { session_id: 'd' } }),
    {
      kind: 'session.started',
      native_session_id: 'd',
    },
  );
  assert.deepEqual(
    normalizeDshEvent({
      method: 'session.event',
      params: {
        event: {
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: 'body' }] } },
        },
      },
    }),
    { kind: 'message.delta', text: 'body' },
  );
  for (const [status, expected] of [
    ['completed', 'completed'],
    ['interrupted', 'cancelled'],
    ['failed', 'failed'],
  ])
    assert.deepEqual(
      normalizeCodexEvent({
        method: 'turn/completed',
        params: { threadId: 'c', turn: { status } },
      }),
      { kind: 'turn.finished', status: expected, native_session_id: 'c' },
    );
  assert.deepEqual(
    normalizeDshEvent({
      method: 'crossnode/turnFinished',
      params: { session_id: 'd', status: 'completed' },
    }),
    {
      kind: 'turn.finished',
      status: 'completed',
      native_session_id: 'd',
    },
  );
  assert.deepEqual(normalizeClaudeEvent({ type: 'system', subtype: 'init', session_id: 'a' }), {
    kind: 'session.started',
    native_session_id: 'a',
  });
  assert.deepEqual(normalizeClaudeEvent({ type: 'result', subtype: 'success', session_id: 'a' }), {
    kind: 'turn.finished',
    status: 'completed',
    native_session_id: 'a',
  });
  for (const value of [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Title: pretend title' }] } },
    { type: 'system', subtype: 'session_title', title: 'Unsupported event' },
    { type: 'session_title', title: 'Unsupported event' },
  ])
    assert.equal(normalizeClaudeEvent(value).kind, 'native.event');
  assert.deepEqual(normalizeClaudeEvent({ type: 'stream_event' }), { kind: 'stream.event' });
  assert.deepEqual(normalizeClaudeEvent(null), { kind: 'unrecognized' });
});

async function runtimeFixture(t: { after: (callback: () => Promise<void>) => void }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-title-'));
  t.after(async () => {
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-native-title-'));
    await fs.rm(directory, { recursive: true });
  });
  return directory;
}

test(
  'Codex runner forwards native title updates and persisted start/resume names',
  { timeout: 10000 },
  async (t) => {
    const directory = await runtimeFixture(t);
    for (const resume of [undefined, 'resumed-codex']) {
      const events: Record<string, any>[] = [];
      const result = await runCodex({
        executable: process.execPath,
        executableArgs: [path.resolve('tests/fixtures/native-title-runtime.mjs'), 'codex'],
        cwd: directory,
        prompt: 'Synthetic protocol fixture',
        resume,
        bridge: {} as BridgeClient,
        signal: AbortSignal.timeout(4000),
        emit: (event) => events.push(event),
        stderr: () => {},
      });
      assert.equal(result.status, 'completed');
      const titles = events.map(normalizeCodexEvent).filter((event) => event.kind === 'title');
      assert.deepEqual(titles, [
        {
          kind: 'title',
          title: 'Existing thread title',
          native_session_id: resume ?? 'native-codex',
        },
        { kind: 'title', title: 'Native Codex', native_session_id: resume ?? 'native-codex' },
      ]);
      assert.equal(
        events.map(normalizeCodexEvent).filter((event) => event.kind === 'message.delta').length,
        1,
      );
    }
  },
);

test('Codex reads only its thread name and delivers a late rename while idle', { timeout: 12000 }, async t => {
  const cwd = await runtimeFixture(t);
  const late: string[] = [];
  let delivered!: () => void;
  const renamed = new Promise<void>(resolve => { delivered = resolve; });
  const runtime = await createCodexRuntime({
    cwd, executable: process.execPath,
    executableArgs: [path.resolve('tests/fixtures/native-title-runtime.mjs'), 'codex', 'title-read'],
    onIdleTitle(title, id) { late.push(id + ':' + title); delivered(); return true; },
  });
  try {
    const input = { prompt: 'Fixture', signal: AbortSignal.timeout(6000), emit: () => {} };
    await runtime.prompt(input);
    assert.equal(await runtime.readMetadata({ title: false }), undefined);
    const expected = { source: 'codex_thread_read', native_session_id: runtime.sessionId };
    assert.deepEqual(await runtime.readMetadata({ title: true }), expected, 'preview alone is not a title');
    assert.equal(await runtime.readMetadata({ title: true }), undefined, 'wrong thread identity');
    assert.deepEqual(await runtime.readMetadata({ title: true }), {
      ...expected, title: { value: 'Named after the reply', source: 'provider' },
    });
    await renamed;
    assert.deepEqual(late, ['native-codex:Named after the reply']);
    const replay: string[] = [];
    await runtime.prompt({ ...input, emit: message => {
      const event = normalizeCodexEvent(message);
      if ('title' in event && typeof event.title === 'string') replay.push(event.title);
    } });
    assert.deepEqual(replay, ['Native Codex']);
  } finally { await runtime.close(); }
});

test(
  'DSH runner forwards native title sources and excludes another session',
  { timeout: 10000 },
  async (t) => {
    // The coordinator normally resolves boot evidence before launching a worker.
    // Warm the same real probe here: a cold Windows CIM lookup has its own 5s
    // bound and must not consume this fixture's 5s title-protocol deadline.
    await runtimeBootIdentity();
    const directory = await runtimeFixture(t);
    const mcpConfig = path.join(directory, 'mcp.json');
    await fs.writeFile(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['fixture-bridge.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: path.join(directory, 'bridge.json') },
          },
        },
      }),
    );
    const events: Record<string, any>[] = [];
    const result = await runDsh({
      executable: process.execPath,
      executableArgs: [path.resolve('tests/fixtures/native-title-runtime.mjs'), 'dsh'],
      cwd: directory,
      prompt: 'Synthetic protocol fixture',
      model: 'fixture-model',
      mcpConfig,
      dsh: {
        home: path.join(directory, 'dsh'),
        profile: 'crossnode',
        provider: 'deepseek-official',
        patches: [],
      },
      signal: AbortSignal.timeout(5000),
      emit: (event) => events.push(event),
      stderr: () => {},
    });
    assert.equal(result.status, 'completed');
    assert.deepEqual(
      events.map(normalizeDshEvent).filter((event) => event.kind === 'title'),
      ['fallback', 'provider', 'user'].map((kind) => ({
        kind: 'title',
        title: `Native DSH ${kind}`,
        native_session_id: result.sessionId,
        native_title_source: kind,
      })),
    );
    assert.equal(
      events.map(normalizeDshEvent).filter((event) => event.kind === 'message.delta').length,
      1,
    );
  },
);
