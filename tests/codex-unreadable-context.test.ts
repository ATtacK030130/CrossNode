import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { codexNativeTurnError } from '../packages/agent-host/src/codex-native-error.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { isQuotaOrRateLimitError } from '../packages/swarm/src/watchdog.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { configurationRejectionTitle, contextContinuationState } from '../packages/workbench/src/lib-context-continuation.ts';
import { inLocale } from '../packages/workbench/src/lib-i18n.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

const CODE = 'NATIVE_CONTEXT_UNREADABLE';
const CIPHER = 'gAAAAABfixture_cipher-text==';
const body = (code: string | null = 'invalid_encrypted_content', message?: string) => JSON.stringify({
  type: 'error',
  error: { type: 'invalid_request_error', code, message: message ??
    `The encrypted content ${CIPHER} could not be verified. Reason: Encrypted content could not be decrypted or parsed.` },
  status: 400,
}, null, 2);
const terminal = (message: string, info: unknown = 'other', status = 'failed', extra: Record<string, unknown> = {}) => ({
  method: 'turn/completed',
  params: { threadId: 'original-context', turn: { id: 'native-turn', status, items: [],
    error: { message, codexErrorInfo: info, additionalDetails: null }, ...extra } },
});
const notice = (message: string, willRetry: boolean) => ({
  method: 'error',
  params: { threadId: 'original-context', turnId: 'native-turn', willRetry, error: { message, codexErrorInfo: 'other', additionalDetails: null } },
});

test('the provider rejecting encrypted history is reported without any ciphertext', () => {
  for (const native of [
    terminal(body()),
    terminal(body(), 'badRequest'),
    terminal(body(), null),
    terminal('Error running remote compact task: ' + body()),
    terminal('Reconnect failed.', { responseTooManyFailedAttempts: { httpStatusCode: 400 } }, 'failed',
      { error: { message: 'Reconnect failed.', codexErrorInfo: 'other', additionalDetails: body() } }),
  ]) {
    const error = codexNativeTurnError(native)!;
    assert.equal(error.code, CODE);
    assert.doesNotMatch(error.message, /gAAA|encrypted content|invalid_/);
    assert.match(error.message, /切回原来的账号/);
    assert.deepEqual(isQuotaOrRateLimitError(error), { matched: false });
  }
});

test('other rejections, prose and successful turns never count as unreadable context', () => {
  for (const message of [
    body('invalid_model', 'Invalid model choice.'),
    body(null),
    body('context_length_exceeded', 'The last message mentions invalid_encrypted_content.'),
    'The tool printed invalid_encrypted_content.',
    'The tool printed ' + body(),
    JSON.stringify({ code: 'invalid_encrypted_content' }),
    '{"error":{"code":"invalid_encrypted_content"',
  ]) {
    const error = codexNativeTurnError(terminal(message))!;
    assert.ok(error);
    assert.notEqual(error.code, CODE, message);
    assert.doesNotMatch(error.message, /gAAA/);
  }
  const items = [{ type: 'agentMessage', text: body() }, { type: 'mcpToolCall', result: body() }];
  assert.equal(codexNativeTurnError(terminal('Plain failure.', 'other', 'failed', { items }))?.code, 'CODEX_TURN_FAILED');
  assert.equal(codexNativeTurnError(terminal(body(), 'other', 'completed')), undefined);
  for (const message of [notice(body(), true), notice(body(), false),
    { method: 'item/agentMessage/delta', params: { delta: body() } },
    { method: 'item/completed', params: { item: items[1] } }])
    assert.equal('error' in normalizeCodexEvent(message), false);
});

test('the step list hides the raw rejection and ignores retry notices', () => {
  const steps = (native: unknown) => buildSteps('codex', [{ seq: 1, kind: 'native.event', payload: { native } }] as any, true);
  const [step] = steps(notice(body(), false));
  assert.equal(step.kind, 'error');
  assert.doesNotMatch(step.detail ?? '', /gAAA|invalid_/);
  assert.match(step.detail ?? '', /encrypted content|加密内容/);
  assert.equal(steps(notice('Provider unavailable.', false))[0].detail, 'Provider unavailable.');
  assert.deepEqual(steps(notice(body(), true)), []);
});

test('the chat keeps the original context as the default and offers a new one', () => {
  assert.deepEqual(contextContinuationState({ status: 'failed', unavailable: false, latestErrorCode: CODE }),
    { needsNewContext: false, retryableConfiguration: false, recoveryFallback: true });
  assert.equal(contextContinuationState({ status: 'failed', unavailable: false, latestErrorCode: 'CODEX_REQUEST_REJECTED' })
    .recoveryFallback, undefined);
  const title = () => configurationRejectionTitle({ code: CODE, message: 'saved text' });
  assert.match(inLocale('zh-CN', title), /加密内容.*切回原来的账号.*新上下文/);
  assert.match(inLocale('en', title), /encrypted content.*Switch back.*new context/);
});

test('after a rejection the next plain message resumes the same native session, once and only when sent', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-unreadable-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    await fs.rm(directory, { recursive: true });
  });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  const call = async (method: string, params: Record<string, unknown>) =>
    (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params }) as any).data;
  const home = path.join(directory, 'home');
  await fs.mkdir(home);
  await call('agent_profiles.create', { id: 'codex-unreadable', name: 'Fixture', provider: 'codex', node_id: 'local',
    executable: process.execPath, web_search: 'disabled', native_config: { kind: 'codex', home } });
  t.mock.method(backend.conversations.ports, 'validate', async () => {});
  t.mock.method(backend.sessions.scheduler, 'acquire', async () => () => {});
  const resumes: unknown[] = [];
  t.mock.method(backend.sessions.conversationRuntimes, 'run', async (options: any) => {
    const rejected = resumes.length === 0;
    resumes.push(options.resume);
    options.onDispatch(false);
    const emit = (value: unknown) => options.collect('stdout', Buffer.from(JSON.stringify(value) + '\n'));
    emit({ method: 'thread/started', params: { thread: { id: 'original-context' } } });
    emit({ method: 'turn/started', params: { threadId: 'original-context', turn: { id: 'native-turn', status: 'inProgress' } } });
    if (rejected) emit(notice(body(), false));
    emit(rejected ? terminal(body()) : { method: 'turn/completed',
      params: { threadId: 'original-context', turn: { id: 'native-turn', status: 'completed', items: [] } } });
    emit({ type: 'crossnode.exit', exit_code: rejected ? 1 : 0, model_started: true });
  });
  const settled = async (id: string) => {
    const end = Date.now() + 5000;
    while (!['succeeded', 'failed'].includes(backend.sessions.get(id).status)) {
      if (Date.now() > end) throw Error('Fixture did not finish');
      await delay(10);
    }
    return backend.sessions.get(id);
  };
  const send = async (id: string) => {
    const chat = await call('conversations.get', { conversation_id: 'unreadable-chat' });
    await call('conversations.send', { conversation_id: 'unreadable-chat', id, expected_revision: chat.revision,
      idempotency_key: id, text: 'Fixture input, never sent to a model.' });
    return settled(id);
  };
  await call('conversations.create', { id: 'unreadable-chat', project_id: host.config.workspace.id,
    agent_profile_id: 'codex-unreadable', expected_profile_revision: 1 });

  const failed = await send('unreadable-turn');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.native_session_id, 'original-context');
  assert.equal((failed.result as any).error.code, CODE);
  const [message] = await call('conversations.messages', { conversation_id: 'unreadable-chat' });
  assert.equal(message.error.code, CODE);
  assert.doesNotMatch(message.error.message, /gAAA/);
  await delay(100);
  assert.equal(resumes.length, 1, 'Nothing is resent automatically');

  const resumed = await send('retry-turn');
  assert.equal(resumed.status, 'succeeded');
  assert.equal(resumed.native_session_id, 'original-context');
  assert.deepEqual(resumes, [resumes[0], 'original-context']);
});
