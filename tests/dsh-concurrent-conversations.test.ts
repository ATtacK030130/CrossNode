import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { previewAgentProfile, type AgentRuntimeSnapshot } from '../packages/coordinator/src/agent-runtime.ts';
import { conversationDshHomePath } from '../packages/coordinator/src/sessions.ts';
import { buildResumeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';

const ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);

async function until<T>(
  read: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  label: string,
  timeoutMs = 20000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

function fakeDshServerScript(logPath: string, releaseDir: string): string {
  return `
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const logPath = ${JSON.stringify(logPath)};
const releaseDir = ${JSON.stringify(releaseDir)};
const dshHome = process.env.DSH_HOME || '';
const write = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
const note = (value) => fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, dshHome, ...value }) + '\\n');
let seq = 0;
let count = 0;
let sessionId = null;
let turnCompleted = false;
let pendingWaitId = null;

const emit = (type, data) =>
  write({ method: 'session.event', params: { sessionId, event: { type, data, seq: ++seq } } });

note({ type: 'spawn' });

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  const text = Array.isArray(request.params?.contentBlocks)
    ? request.params.contentBlocks.map((b) => b.text || '').join('\\n')
    : '';
  note({ type: request.method, sessionId: request.params?.sessionId ?? null, text });

  if (request.method === 'initialize') {
    write({
      method: 'crossnode.safety',
      params: { version: 1, executor_guard: true, ready: true, tools: ['mcp__crossnode__workspace_info'] },
    });
    write({ id: request.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: 'fixture' } } });
  } else if (request.method === 'session/resume') {
    sessionId = request.params.sessionId;
    write({ id: request.id, result: {} });
  } else if (request.method === 'session/prompt') {
    count++;
    sessionId = request.params.sessionId;
    turnCompleted = false;
    pendingWaitId = null;
    const messageId = 'msg-' + count;
    const gateMatch = text.match(/HOLD:([A-Za-z0-9_-]+)/);
    write({ id: request.id, result: { messageId } });
    emit('agent/inbox/spliced', { inserted: [{ id: messageId }] });
    const complete = () => {
      emit('assistant/message', {
        message: { content: [{ type: 'text', text: 'DSH_OK:' + process.pid + ':' + path.basename(dshHome) + ':' + count }] },
      });
      emit('turn/end', { reason: { kind: 'completed' } });
      turnCompleted = true;
      if (pendingWaitId !== null) {
        const waitId = pendingWaitId;
        pendingWaitId = null;
        write({ id: waitId, result: {} });
      }
    };
    if (gateMatch) {
      const gateFile = path.join(releaseDir, gateMatch[1]);
      note({ type: 'holding', gate: gateMatch[1] });
      const timer = setInterval(() => {
        if (fs.existsSync(gateFile)) {
          clearInterval(timer);
          complete();
        }
      }, 20);
    } else {
      complete();
    }
  } else if (request.method === 'session/wait') {
    if (turnCompleted) write({ id: request.id, result: {} });
    else pendingWaitId = request.id;
  } else if (request.method === 'shutdown') {
    write({ id: request.id, result: {} });
    process.exit(0);
  }
});
`;
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-concurrent-'));
  const fixture = await createFixture(path.join(directory, 'project'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const serviceDir = path.join(directory, 'service');
  const releaseDir = path.join(directory, 'release');
  const dshLog = path.join(directory, 'dsh-wire.jsonl');
  const profileHome = path.join(directory, 'profile-dsh-home');
  const fakeScript = path.join(directory, 'fake-dsh.mjs');
  await fs.mkdir(releaseDir, { recursive: true });
  await fs.mkdir(profileHome, { recursive: true });
  await fs.writeFile(fakeScript, fakeDshServerScript(dshLog, releaseDir));

  let backend = new Backend(host, { connectionServiceDirectory: serviceDir, allowQuotaReads: false });
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-dsh-concurrent-'));
    await fs.rm(actual, { recursive: true, force: true });
  });

  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const res = (await backend.invoke({
      api_version: '1',
      request_id: randomUUID(),
      method,
      params,
    })) as { ok: boolean; data?: any; error?: { code: string; message: string } };
    if (!res.ok) {
      const err = new Error(res.error?.message || 'RPC failed') as Error & { code?: string };
      err.code = res.error?.code;
      throw err;
    }
    return res.data;
  };

  await call('agent_profiles.create', {
    id: 'agent-dsh',
    name: 'DeepSeek Magpie',
    provider: 'dsh',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [fakeScript],
    model: 'deepseek-reasoner',
    dsh: { home: profileHome, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
  });

  const readLog = async (): Promise<Array<Record<string, any>>> => {
    const raw = await fs.readFile(dshLog, 'utf8').catch(() => '');
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };

  const reopen = async () => {
    await backend.close();
    backend = new Backend(host, { connectionServiceDirectory: serviceDir, allowQuotaReads: false });
  };

  return {
    directory,
    fixture,
    host,
    get backend() {
      return backend;
    },
    profileHome,
    releaseDir,
    call,
    readLog,
    reopen,
  };
}

test('conversationDshHomePath builds isolated dsh-home paths for local, POSIX remote, and Windows remote', () => {
  assert.equal(
    conversationDshHomePath(path.join('/state', 'agent-runs', 's1'), 'local'),
    path.join('/state', 'agent-runs', 's1', 'dsh-home'),
  );
  assert.equal(
    conversationDshHomePath('/srv/crossnode/runtime-dev/session-s1-abc', 'remote-linux', 'linux'),
    '/srv/crossnode/runtime-dev/session-s1-abc/dsh-home',
  );
  assert.equal(
    conversationDshHomePath('C:/crossnode/session-s1-abc', 'remote-win', 'windows'),
    'C:/crossnode/session-s1-abc/dsh-home',
  );
  assert.equal(
    conversationDshHomePath('C:\\crossnode\\session-s1-abc', 'remote-win', 'windows'),
    'C:\\crossnode\\session-s1-abc\\dsh-home',
  );
});

test(
  'concurrent DSH conversations on the same profile run in parallel with isolated dsh-home and keep warm residents',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);

    const chatA = await f.call('conversations.create', {
      id: 'chat-dsh-a',
      project_id: f.fixture.config.workspace.id,
      agent_profile_id: 'agent-dsh',
      expected_profile_revision: 1,
    });
    const chatB = await f.call('conversations.create', {
      id: 'chat-dsh-b',
      project_id: f.fixture.config.workspace.id,
      agent_profile_id: 'agent-dsh',
      expected_profile_revision: 1,
    });

    // Launch both conversations simultaneously on the SAME DSH profile.
    await f.call('conversations.send', {
      conversation_id: chatA.id,
      id: 'turn-a1',
      expected_revision: chatA.revision,
      idempotency_key: 'idem-a1',
      text: 'HOLD:gate-a first conversation',
    });
    await f.call('conversations.send', {
      conversation_id: chatB.id,
      id: 'turn-b1',
      expected_revision: chatB.revision,
      idempotency_key: 'idem-b1',
      text: 'HOLD:gate-b second conversation',
    });

    // Both conversations MUST reach the running DSH process simultaneously (no AGENT_RUNTIME_BUSY).
    const heldLog = await until(
      () => f.readLog(),
      (entries) =>
        entries.some((e) => e.type === 'holding' && e.gate === 'gate-a') &&
        entries.some((e) => e.type === 'holding' && e.gate === 'gate-b'),
      'both DSH conversations running concurrently',
    );
    const holdA = heldLog.find((e) => e.type === 'holding' && e.gate === 'gate-a')!;
    const holdB = heldLog.find((e) => e.type === 'holding' && e.gate === 'gate-b')!;
    assert.notEqual(holdA.pid, holdB.pid, 'each conversation runs in its own DSH process');
    assert.notEqual(
      path.resolve(holdA.dshHome).toLowerCase(),
      path.resolve(holdB.dshHome).toLowerCase(),
      'each conversation uses a distinct isolated DSH_HOME',
    );
    assert.notEqual(
      path.resolve(holdA.dshHome).toLowerCase(),
      path.resolve(f.profileHome).toLowerCase(),
      'new conversation does not occupy the profile shared dsh.home',
    );
    const schedule = await f.call('scheduler.status');
    assert.equal(schedule.queued.length, 0, 'neither DSH conversation is queued behind AGENT_RUNTIME_BUSY');
    assert.equal(schedule.active.length, 2, 'both DSH conversations are simultaneously admitted');

    // Release both gates and confirm both turns finish cleanly.
    await fs.writeFile(path.join(f.releaseDir, 'gate-a'), 'go');
    await fs.writeFile(path.join(f.releaseDir, 'gate-b'), 'go');
    await until(
      () => f.call('conversations.get', { conversation_id: chatA.id }),
      (c) => c.turn_count === 1 && !ACTIVE.has(c.status) && !c.active_session_id,
      'chat A turn 1 finished',
    );
    await until(
      () => f.call('conversations.get', { conversation_id: chatB.id }),
      (c) => c.turn_count === 1 && !ACTIVE.has(c.status) && !c.active_session_id,
      'chat B turn 1 finished',
    );

    // Send turn 2 on chat A: must reuse chat A's warm resident worker AND its isolated dsh-home
    // without evicting chat B.
    const chatARefreshed = await f.call('conversations.get', { conversation_id: chatA.id });
    await f.call('conversations.send', {
      conversation_id: chatA.id,
      id: 'turn-a2',
      expected_revision: chatARefreshed.revision,
      idempotency_key: 'idem-a2',
      text: 'follow-up on A',
    });
    await until(
      () => f.call('conversations.get', { conversation_id: chatA.id }),
      (c) => c.turn_count === 2 && !ACTIVE.has(c.status) && !c.active_session_id,
      'chat A turn 2 finished',
    );
    const afterA2 = await f.readLog();
    const promptA2 = afterA2.find((e) => e.type === 'session/prompt' && e.text.includes('follow-up on A'));
    assert.ok(promptA2, 'turn A2 prompt recorded');
    assert.equal(promptA2.pid, holdA.pid, 'turn A2 reused chat A warm resident DSH process');
    assert.equal(
      path.resolve(promptA2.dshHome).toLowerCase(),
      path.resolve(holdA.dshHome).toLowerCase(),
      'turn A2 kept the same conversation dsh-home',
    );

    // Send turn 2 on chat B: chat B's warm resident worker must STILL be alive (not evicted by A2)!
    const chatBRefreshed = await f.call('conversations.get', { conversation_id: chatB.id });
    await f.call('conversations.send', {
      conversation_id: chatB.id,
      id: 'turn-b2',
      expected_revision: chatBRefreshed.revision,
      idempotency_key: 'idem-b2',
      text: 'follow-up on B',
    });
    await until(
      () => f.call('conversations.get', { conversation_id: chatB.id }),
      (c) => c.turn_count === 2 && !ACTIVE.has(c.status) && !c.active_session_id,
      'chat B turn 2 finished',
    );
    const afterB2 = await f.readLog();
    const promptB2 = afterB2.find((e) => e.type === 'session/prompt' && e.text.includes('follow-up on B'));
    assert.ok(promptB2, 'turn B2 prompt recorded');
    assert.equal(promptB2.pid, holdB.pid, 'turn B2 reused chat B warm resident DSH process');

    // Cold resume after Backend restart: turn 3 on chat A still binds to chat A's isolated dsh-home!
    await f.reopen();
    const chatAAfterReopen = await f.call('conversations.get', { conversation_id: chatA.id });
    await f.call('conversations.send', {
      conversation_id: chatA.id,
      id: 'turn-a3',
      expected_revision: chatAAfterReopen.revision,
      idempotency_key: 'idem-a3',
      text: 'cold-resume on A',
    });
    await until(
      () => f.call('conversations.get', { conversation_id: chatA.id }),
      (c) => c.turn_count === 3 && !ACTIVE.has(c.status) && !c.active_session_id,
      'chat A turn 3 cold-resumed',
    );
    const afterA3 = await f.readLog();
    const promptA3 = afterA3.find((e) => e.type === 'session/prompt' && e.text.includes('cold-resume on A'));
    assert.ok(promptA3, 'turn A3 prompt recorded');
    assert.equal(
      path.resolve(promptA3.dshHome).toLowerCase(),
      path.resolve(holdA.dshHome).toLowerCase(),
      'cold resume preserves the conversation isolated dsh-home',
    );
  },
);

test(
  'legacy DSH conversations created on shared profile dsh.home still resume cleanly and enforce profile home checks',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);

    const legacyChat = await f.call('conversations.create', {
      id: 'chat-dsh-legacy',
      project_id: f.fixture.config.workspace.id,
      agent_profile_id: 'agent-dsh',
      expected_profile_revision: 1,
    });

    // Seed a historical Turn 1 recorded BEFORE per-conversation dsh-home isolation,
    // whose agent_profile_json points at the shared profile dsh.home.
    const profile = f.backend.agentProfiles.get('agent-dsh');
    const legacySnapshot: AgentRuntimeSnapshot = previewAgentProfile(profile, f.backend.nodes);
    legacySnapshot.resume_compatibility = buildResumeCompatibility(legacySnapshot);
    const legacyRuntimeDir = path.join(f.host.config.state_dir, 'agent-runs', 'legacy-turn-1');
    await fs.mkdir(legacyRuntimeDir, { recursive: true });
    const now = new Date().toISOString();
    f.backend.db
      .prepare(
        `INSERT INTO agent_sessions(
          id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
          status, native_session_id, result_json, created_at, updated_at, runtime_directory, agent_profile_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        'legacy-turn-1',
        f.fixture.config.workspace.id,
        'local',
        'legacy-grant-1',
        'dsh',
        'legacy-key-1',
        'legacy-req-hash',
        JSON.stringify({ id: 'legacy-turn-1', agent_profile_id: 'agent-dsh' }),
        'succeeded',
        'native-legacy-session-1',
        JSON.stringify({ ok: true }),
        now,
        now,
        legacyRuntimeDir,
        JSON.stringify(legacySnapshot),
      );
    f.backend.db
      .prepare(
        `INSERT INTO conversation_turns(
          id, conversation_id, key, request_hash, text, status, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(
        'legacy-turn-1',
        legacyChat.id,
        'legacy-key-1',
        'legacy-req-hash',
        'legacy first turn',
        'succeeded',
        now,
        now,
      );
    f.backend.conversations.branchStore.append(legacyChat.id, 'legacy-turn-1');

    // Resuming the legacy conversation must keep using the shared profile dsh.home where its history lives.
    const refreshed = await f.call('conversations.get', { conversation_id: legacyChat.id });
    await f.call('conversations.send', {
      conversation_id: legacyChat.id,
      id: 'legacy-turn-2',
      expected_revision: refreshed.revision,
      idempotency_key: 'legacy-idem-2',
      text: 'resume legacy turn',
    });
    await until(
      () => f.call('conversations.get', { conversation_id: legacyChat.id }),
      (c) => !ACTIVE.has(c.status) && !c.active_session_id && c.turn_count === 2,
      'legacy turn 2 finished',
    );
    const logEntries = await f.readLog();
    const legacyPrompt = logEntries.find(
      (e) => e.type === 'session/prompt' && e.text.includes('resume legacy turn'),
    );
    assert.ok(legacyPrompt, 'legacy resume prompt recorded');
    assert.equal(
      path.resolve(legacyPrompt.dshHome).toLowerCase(),
      path.resolve(f.profileHome).toLowerCase(),
      'legacy conversation resumes using its original shared profile dsh.home',
    );
  },
);
