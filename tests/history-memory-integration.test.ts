import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { filterAgentToolNames, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import { splitAntigravitySlashPrompt } from '../packages/agent-host/src/antigravity-slash-commands.ts';
import { stripCrossnodePromptContext } from '../packages/agent-host/src/native-title.ts';

async function setupFixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-hist-mem-'));
  const f = await createFixture(path.join(directory, 'host'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}, request_id = randomUUID()) =>
    ((await backend.invoke({ api_version: '1', request_id, method, params })) as { data: any }).data;
  const mcpCall = async (token: string, tool: string, args: Record<string, unknown>) =>
    ((await host.invoke(token, { protocol_version: '0.1', tool, arguments: args })) as { data: any }).data;
  const projectId = f.config.workspace.id;
  await call('agent_profiles.create', {
    id: 'profile_alpha',
    name: 'Alpha Bot',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
  });
  await call('agent_profiles.create', {
    id: 'profile_beta',
    name: 'Beta Bot',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
  });
  return { ...f, directory, host, backend, call, mcpCall, projectId };
}

function seedSessionRow(
  backend: Backend,
  input: {
    sessionId: string;
    projectId: string;
    grantId: string;
    profileId: string | null;
    provider?: string;
    status?: string;
  },
) {
  const now = new Date().toISOString();
  backend.db
    .prepare(
      `INSERT INTO agent_sessions(
         id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
         status, native_session_id, result_json, created_at, updated_at, agent_profile_json
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.sessionId,
      input.projectId,
      'local',
      input.grantId,
      input.provider ?? 'claude',
      `key_${input.sessionId}`,
      'hash_' + input.sessionId,
      JSON.stringify({ agent_profile_id: input.profileId }),
      input.status ?? 'succeeded',
      null,
      null,
      now,
      now,
      input.profileId ? JSON.stringify({ profile_id: input.profileId }) : null,
    );
}

function seedTurnRow(
  backend: Backend,
  input: {
    turnId: string;
    conversationId: string;
    sequence: number;
    prompt: string;
    assistantText: string;
    status?: string;
  },
) {
  const now = new Date().toISOString();
  backend.db
    .prepare(
      `INSERT INTO conversation_turns(
         id, conversation_id, sequence, key, request_hash, text, status, assistant_text, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.turnId,
      input.conversationId,
      input.sequence,
      `turn_key_${input.turnId}`,
      `req_hash_${input.turnId}`,
      input.prompt,
      input.status ?? 'succeeded',
      input.assistantText,
      now,
      now,
    );
}

test('cross-session, cross-Swarm, and cross-project history search & read work across Owner RPC and Agent MCP', async (t) => {
  const f = await setupFixture(t);
  const chatA = await f.call('conversations.create', {
    id: 'chat_alpha',
    project_id: f.projectId,
    agent_profile_id: 'profile_alpha',
    expected_profile_revision: 1,
  });
  const chatB = await f.call('conversations.create', {
    id: 'chat_beta',
    project_id: f.projectId,
    agent_profile_id: 'profile_beta',
    expected_profile_revision: 1,
  });

  seedTurnRow(f.backend, {
    turnId: 'turn_a1',
    conversationId: chatA.id,
    sequence: 1,
    prompt: '请帮我排查支付状态机重试锁导致的死锁问题',
    assistantText: '已定位 payment_state_lock 竞态，建议改为乐观版本号校验。',
  });
  f.backend.historySearch.indexConversationTurn('turn_a1');

  // Seed another project's conversation & turn directly to verify cross-project isolation.
  const now = new Date().toISOString();
  f.backend.db
    .prepare('INSERT INTO projects(id,name,config_json,created_at) VALUES(?,?,?,?)')
    .run('other_project', 'Other Project', JSON.stringify(f.config), now);
  f.backend.db
    .prepare(
      `INSERT INTO conversations(
         id, project_id, agent_profile_id, expected_profile_revision, title, title_source, revision,
         runtime_options_json, settings_json, create_hash, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run('chat_other', 'other_project', 'profile_alpha', 1, 'Other Secret', 'manual', 1, '{}', '{}', 'hash_other', now, now);
  seedTurnRow(f.backend, {
    turnId: 'turn_other',
    conversationId: 'chat_other',
    sequence: 2,
    prompt: '机密项目支付状态机密钥 SECRET_OTHER_TOKEN',
    assistantText: '不可跨项目检索',
  });
  f.backend.historySearch.indexConversationTurn('turn_other');

  // Seed a Swarm with a board post & overview decision on chatA.
  f.backend.swarmStore.createSwarm({
    swarm_id: 'swarm_pay_1',
    project_id: f.projectId,
    host_conversation_id: chatA.id,
    title: 'Payment Swarm',
    goal: 'Fix payment lock race',
    initial_prompt: 'Fix payment lock race',
    permission_ceiling: 'workspace_full',
    coordinator: {
      agent_profile_id: 'profile_alpha',
      provider: 'claude',
      node_id: 'local',
      model: 'claude-sonnet',
      checkout_id: 'primary',
    },
  });
  f.backend.swarmStore.updateOverview('swarm_pay_1', 'coordinator', {
    idempotency_key: 'overview_pay_1',
    decisions: ['所有支付状态转换统一使用 optimistic_version_guard 防止重入'],
  });
  const posted = f.backend.swarmStore.appendBoardMessage('swarm_pay_1', 'coordinator', {
    kind: 'result',
    priority: 'normal',
    body: '完成 payment_state_lock 单元测试验证，32/32 通过。',
    mentions: [],
    idempotency_key: 'swarm_post_1',
    artifact_ids: [],
    evidence_op_ids: [],
  });
  f.backend.historySearch.indexSwarmPost('swarm_pay_1', posted.message.seq);
  f.backend.historySearch.indexSwarmOverview('swarm_pay_1');

  // 1. Owner RPC finds conversation turn, swarm board, and swarm decision — never other_project!
  const ownerRes = await f.call('history.search', {
    project_id: f.projectId,
    query: '支付状态机',
    include_archived: true,
    limit: 20,
  });
  assert.equal(ownerRes.hits.length, 1);
  assert.equal(ownerRes.hits[0].conversation_id, chatA.id);
  assert.equal(ownerRes.hits[0].turn_id, 'turn_a1');

  const ownerLockRes = await f.call('history.search', {
    project_id: f.projectId,
    query: 'payment_state_lock',
    limit: 20,
  });
  const kinds = new Set(ownerLockRes.hits.map((h: any) => h.source_kind));
  assert.ok(kinds.has('conversation_turn'));
  assert.ok(kinds.has('swarm_board'));

  const ownerDecisionRes = await f.call('history.search', {
    project_id: f.projectId,
    query: 'optimistic_version_guard',
    kinds: ['swarm_decision'],
  });
  assert.equal(ownerDecisionRes.hits.length, 1);
  assert.equal(ownerDecisionRes.hits[0].swarm_id, 'swarm_pay_1');

  // 2. Agent MCP running in chatB can recall chatA & Swarm docs in SAME project, blocked from other_project.
  const grantB = f.config.grants[0];
  seedSessionRow(f.backend, {
    sessionId: grantB.session_id,
    projectId: f.projectId,
    grantId: grantB.id,
    profileId: 'profile_beta',
  });
  const mcpSearch = (await f.mcpCall(f.token, 'history_search', {
    query: 'payment_state_lock',
    scope: 'all',
    limit: 10,
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null }> };
  assert.ok(mcpSearch.hits.some((h) => h.conversation_id === chatA.id));

  const mcpRead = (await f.mcpCall(f.token, 'history_read', {
    doc_id: 'turn:turn_a1',
    offset: 0,
    limit: 4096,
  })) as { text: string; notice: string };
  assert.match(mcpRead.text, /payment_state_lock/);
  assert.equal(mcpRead.notice, 'historical_record_verify_against_current_code');

  // Cross-project search & read are permitted for Agent MCP, while explicit project_id or all_projects:false narrows scope.
  const mcpOtherSearch = (await f.mcpCall(f.token, 'history_search', {
    query: 'SECRET_OTHER_TOKEN',
    scope: 'all',
  })) as { hits: Array<{ doc_id: string; project_id: string; project_name: string | null }> };
  assert.equal(mcpOtherSearch.hits.length, 1);
  assert.equal(mcpOtherSearch.hits[0]?.doc_id, 'turn:turn_other');
  assert.equal(mcpOtherSearch.hits[0]?.project_id, 'other_project');
  assert.equal(mcpOtherSearch.hits[0]?.project_name, 'Other Project');

  const mcpCurrentOnlySearch = (await f.mcpCall(f.token, 'history_search', {
    query: 'SECRET_OTHER_TOKEN',
    scope: 'all',
    all_projects: false,
  })) as { hits: unknown[] };
  assert.equal(mcpCurrentOnlySearch.hits.length, 0);

  const mcpOtherTurnRead = (await f.mcpCall(f.token, 'history_read', {
    doc_id: 'turn:turn_other',
  })) as { doc_id: string; project_id: string; project_name: string | null; text: string };
  assert.equal(mcpOtherTurnRead.doc_id, 'turn:turn_other');
  assert.equal(mcpOtherTurnRead.project_id, 'other_project');
  assert.equal(mcpOtherTurnRead.project_name, 'Other Project');
  assert.match(mcpOtherTurnRead.text, /SECRET_OTHER_TOKEN/);

  // Owner RPC without project_id also searches across all projects.
  const ownerGlobalSearch = await f.call('history.search', {
    query: '支付状态机',
    include_archived: true,
    limit: 20,
  });
  assert.equal(ownerGlobalSearch.project_id, null);
  assert.equal(ownerGlobalSearch.hits.length, 2);
  assert.ok(ownerGlobalSearch.hits.some((h: any) => h.project_id === f.projectId));
  assert.ok(ownerGlobalSearch.hits.some((h: any) => h.project_id === 'other_project'));

  // 2b. Direct cross-conversation & cross-project listing & transcript reading by conversation_id / bare doc_id!
  const listedConvs = (await f.mcpCall(f.token, 'history_search', {
    scope: 'conversations',
    limit: 10,
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null; project_id: string }> };
  assert.ok(listedConvs.hits.some((h) => h.doc_id === `conversation:${chatA.id}`));
  assert.ok(listedConvs.hits.some((h) => h.conversation_id === 'chat_other' && h.project_id === 'other_project'));

  const listedCurrentProjectOnly = (await f.mcpCall(f.token, 'history_search', {
    scope: 'conversations',
    all_projects: false,
    limit: 10,
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null }> };
  assert.ok(listedCurrentProjectOnly.hits.some((h) => h.doc_id === `conversation:${chatA.id}`));
  assert.equal(listedCurrentProjectOnly.hits.some((h) => h.conversation_id === 'chat_other'), false);

  const listedExplicitOtherProject = (await f.mcpCall(f.token, 'history_search', {
    project_id: 'other_project',
    scope: 'conversations',
    limit: 10,
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null; project_id: string }> };
  assert.equal(listedExplicitOtherProject.hits.length, 1);
  assert.equal(listedExplicitOtherProject.hits[0]?.conversation_id, 'chat_other');

  const byConvIdQuery = (await f.mcpCall(f.token, 'history_search', {
    query: chatA.id,
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null }> };
  assert.equal(byConvIdQuery.hits[0]?.doc_id, `conversation:${chatA.id}`);

  const byOtherConvIdQuery = (await f.mcpCall(f.token, 'history_search', {
    query: 'chat_other',
  })) as { hits: Array<{ doc_id: string; conversation_id: string | null; project_id: string }> };
  assert.equal(byOtherConvIdQuery.hits[0]?.doc_id, 'conversation:chat_other');
  assert.equal(byOtherConvIdQuery.hits[0]?.project_id, 'other_project');

  const turnsOfChatA = (await f.mcpCall(f.token, 'history_search', {
    conversation_id: chatA.id,
  })) as { hits: Array<{ doc_id: string; turn_id: string | null }> };
  assert.equal(turnsOfChatA.hits.length, 1);
  assert.equal(turnsOfChatA.hits[0]?.turn_id, 'turn_a1');

  const turnsOfChatOther = (await f.mcpCall(f.token, 'history_search', {
    conversation_id: 'chat_other',
  })) as { hits: Array<{ doc_id: string; turn_id: string | null; project_id: string }> };
  assert.equal(turnsOfChatOther.hits.length, 1);
  assert.equal(turnsOfChatOther.hits[0]?.turn_id, 'turn_other');
  assert.equal(turnsOfChatOther.hits[0]?.project_id, 'other_project');

  const directTranscript = (await f.mcpCall(f.token, 'history_read', {
    conversation_id: chatA.id,
  })) as { doc_id: string; text: string; notice: string };
  assert.equal(directTranscript.doc_id, `conversation:${chatA.id}`);
  assert.match(directTranscript.text, /payment_state_lock/);
  assert.equal(directTranscript.notice, 'historical_record_verify_against_current_code');

  const bareDocIdTranscript = (await f.mcpCall(f.token, 'history_read', {
    doc_id: chatA.id,
  })) as { doc_id: string; text: string };
  assert.equal(bareDocIdTranscript.doc_id, `conversation:${chatA.id}`);
  assert.match(bareDocIdTranscript.text, /支付状态机/);

  // Cross-project conversation_id / bare doc_id / conversation:<id> all succeed!
  const otherConvTranscript = (await f.mcpCall(f.token, 'history_read', {
    conversation_id: 'chat_other',
  })) as { doc_id: string; project_id: string; project_name: string | null; text: string };
  assert.equal(otherConvTranscript.doc_id, 'conversation:chat_other');
  assert.equal(otherConvTranscript.project_id, 'other_project');
  assert.equal(otherConvTranscript.project_name, 'Other Project');
  assert.match(otherConvTranscript.text, /SECRET_OTHER_TOKEN/);

  const otherBareTranscript = (await f.mcpCall(f.token, 'history_read', {
    doc_id: 'chat_other',
  })) as { doc_id: string; project_id: string; text: string };
  assert.equal(otherBareTranscript.doc_id, 'conversation:chat_other');
  assert.equal(otherBareTranscript.project_id, 'other_project');
  assert.match(otherBareTranscript.text, /SECRET_OTHER_TOKEN/);

  // Explicit mismatched project_id still enforces scope assertion.
  await assert.rejects(
    () => f.mcpCall(f.token, 'history_read', { project_id: f.projectId, conversation_id: 'chat_other' }),
    (err: any) => err?.code === 'NOT_FOUND',
  );

  // 3. Soft-delete hides from search; restore brings it back; purge removes permanently.
  const deleted = await f.call('conversations.delete', {
    conversation_id: chatA.id,
    expected_revision: chatA.revision,
  });
  f.backend.historySearch.flush();
  const afterDelete = await f.call('history.search', {
    project_id: f.projectId,
    query: '支付状态机',
    include_archived: true,
  });
  assert.equal(afterDelete.hits.length, 0);

  const restored = await f.call('conversations.restore', {
    conversation_id: chatA.id,
    expected_revision: deleted.revision,
  });
  f.backend.historySearch.flush();
  const afterRestore = await f.call('history.search', {
    project_id: f.projectId,
    query: '支付状态机',
    include_archived: true,
  });
  assert.equal(afterRestore.hits.length, 1);

  const deletedAgain = await f.call('conversations.delete', {
    conversation_id: chatA.id,
    expected_revision: restored.revision,
  });
  await f.call('conversations.purge', {
    conversation_id: chatA.id,
    expected_revision: deletedAgain.revision,
  });
  f.backend.historySearch.flush();
  const afterPurge = await f.call('history.search', {
    project_id: f.projectId,
    query: '支付状态机',
    include_archived: true,
  });
  assert.equal(afterPurge.hits.length, 0);
  assert.ok(chatB.id);
});

test('persistent memory auto-write, undo, profile isolation, Swarm worker read-only guard, and decision promotion', async (t) => {
  const f = await setupFixture(t);
  const baseGrant = f.config.grants[0];
  seedSessionRow(f.backend, {
    sessionId: baseGrant.session_id,
    projectId: f.projectId,
    grantId: baseGrant.id,
    profileId: 'profile_alpha',
  });

  // 1. Agent auto-writes project memory & profile memory with NO interactive confirmation.
  const createdProj = (await f.mcpCall(f.token, 'memory_upsert', {
    idempotency_key: 'mem_proj_1',
    scope_kind: 'project',
    slug: 'build-policy',
    title: 'Build Policy',
    summary: 'Always run npm run contracts after editing RPC schemas.',
    content: '# Build Policy\n\nRun `npm run contracts` and `npm run check` before shipping.',
    tags: ['ci', 'contracts'],
    reason: 'Recorded repository convention',
  })) as { entry: any; created: boolean };
  assert.equal(createdProj.created, true);
  assert.equal(createdProj.entry.source_kind, 'agent_auto');
  assert.equal(createdProj.entry.scope_id, f.projectId);
  assert.equal(createdProj.entry.source_session_id, baseGrant.session_id);

  // Verify Markdown mirror on disk under state_dir/memory/projects/<projectId>/MEMORY.md
  const projMemoryMd = await fs.readFile(
    path.join(f.config.state_dir, 'memory', 'projects', f.projectId, 'MEMORY.md'),
    'utf8',
  );
  assert.match(projMemoryMd, /build-policy/);

  // Update same entry -> rev 2, then undo via Agent memory_revert -> rev 3 restoring rev 1 content.
  await f.mcpCall(f.token, 'memory_upsert', {
    idempotency_key: 'mem_proj_2',
    scope_kind: 'project',
    slug: 'build-policy',
    title: 'Build Policy v2',
    summary: 'Temporary bad summary',
    content: 'Bad overwritten content',
    tags: ['ci'],
  });
  const reverted = (await f.mcpCall(f.token, 'memory_revert', {
    idempotency_key: 'mem_proj_revert_1',
    scope_kind: 'project',
    slug: 'build-policy',
    reason: 'Undo bad overwrite',
  })) as { entry: any; reverted_from_rev: number; reverted_to_rev: number };
  assert.equal(reverted.reverted_from_rev, 2);
  assert.equal(reverted.reverted_to_rev, 1);
  assert.equal(reverted.entry.title, 'Build Policy');

  const revisions = await f.call('memory.revisions', { entry_id: createdProj.entry.id, limit: 10 });
  assert.equal(revisions.length, 3);
  assert.equal(revisions[0].action, 'reverted');

  // 2. Profile isolation: owner writes profile_beta memory; profile_alpha session MUST NOT see it!
  await f.call('memory.upsert', {
    scope_kind: 'profile',
    scope_id: 'profile_beta',
    slug: 'beta-secret',
    title: 'Beta Only Rule',
    summary: 'Private to profile_beta',
    content: 'Secret beta instructions',
    idempotency_key: 'owner_beta_1',
  });
  await f.mcpCall(f.token, 'memory_upsert', {
    idempotency_key: 'mem_alpha_1',
    scope_kind: 'profile',
    slug: 'alpha-style',
    title: 'Alpha Style',
    summary: 'Prefer concise diffs',
    content: 'Keep diffs minimal and clean.',
  });
  const alphaList = (await f.mcpCall(f.token, 'memory_list', {})) as {
    entries: Array<{ slug: string }>;
  };
  assert.ok(alphaList.entries.some((e) => e.slug === 'build-policy'));
  assert.ok(alphaList.entries.some((e) => e.slug === 'alpha-style'));
  assert.equal(alphaList.entries.some((e) => e.slug === 'beta-secret'), false);
  await assert.rejects(
    () => f.mcpCall(f.token, 'memory_read', { scope_kind: 'profile', slug: 'beta-secret' }),
    (err: any) => err?.code === 'NOT_FOUND',
  );

  // 3. Swarm Worker grant is strictly read-only for memory writes, while read tools succeed.
  const workerToken = 'worker-secret-token-1-0123456789abcdef';
  const workerGrant = {
    ...baseGrant,
    id: 'grant_worker_1',
    token_hash: tokenHash(workerToken),
    session_id: 'sess_worker_1',
    swarm: {
      swarm_id: 'swarm_1',
      member_id: 'mem_worker_1',
      member_name: 'worker-1',
      role: 'worker' as const,
      depth: 1 as const,
      unattended: true,
    },
  };
  f.host.config.grants.push(workerGrant);
  seedSessionRow(f.backend, {
    sessionId: workerGrant.session_id,
    projectId: f.projectId,
    grantId: workerGrant.id,
    profileId: 'profile_alpha',
  });
  const workerRead = (await f.mcpCall(workerToken, 'memory_read', {
    scope_kind: 'project',
    slug: 'build-policy',
  })) as { slug: string };
  assert.equal(workerRead.slug, 'build-policy');

  await assert.rejects(
    () =>
      f.mcpCall(workerToken, 'memory_upsert', {
        idempotency_key: 'worker_write_blocked',
        scope_kind: 'project',
        slug: 'rogue',
        title: 'Rogue',
        summary: 'Should fail',
        content: 'Blocked',
      }),
    (err: any) => err?.code === 'SCOPE_DENIED',
  );

  // Read-only grant also blocked from memory_upsert / memory_revert.
  const roToken = 'readonly-secret-token-1-0123456789abcdef';
  const roGrant = {
    ...baseGrant,
    id: 'grant_ro_1',
    token_hash: tokenHash(roToken),
    session_id: 'sess_ro_1',
    permission_mode: 'read_only' as const,
    modes: ['read' as const],
  };
  f.host.config.grants.push(roGrant);
  await assert.rejects(
    () =>
      f.mcpCall(roToken, 'memory_upsert', {
        idempotency_key: 'ro_write_blocked',
        scope_kind: 'project',
        slug: 'rogue-ro',
        title: 'Rogue RO',
        summary: 'Should fail',
        content: 'Blocked',
      }),
    (err: any) => err?.code === 'SCOPE_DENIED',
  );

  // 4. Promote Swarm decisions into Project Memory & verify memory.updated event emitted.
  const promoted = await f.call('memory.promote_swarm_decisions', {
    project_id: f.projectId,
    swarm_id: 'swarm_42',
    swarm_title: 'Auth Migration',
    decisions: ['Use OAuth2 PKCE for desktop auth', 'Drop legacy session cookies'],
    idempotency_key: 'promote_42',
  });
  assert.equal(promoted.created, true);
  assert.equal(promoted.entry.source_kind, 'swarm_decision');
  assert.equal(promoted.entry.source_swarm_id, 'swarm_42');
  assert.ok(f.backend.managementEvents().some((e) => e.kind === 'memory.updated'));
  assert.ok(f.host.store.localEvents(0).some((e: any) => e.kind === 'memory.updated'));

  // 5. Cold-start prompt injection formatting + marker stripping compatibility.
  const promptCtx = f.backend.sessions.memoryPromptContext!({
    project_id: f.projectId,
    agent_profile_id: 'profile_alpha',
    read_only: false,
    swarm_role: 'none',
  });
  assert.ok(promptCtx.includes('[Crossnode persistent memory]'));
  assert.ok(promptCtx.includes('build-policy'));
  assert.ok(promptCtx.includes('alpha-style'));
  assert.equal(promptCtx.includes('beta-secret'), false);

  const slashPrompt = '/boost fix payment lock' + promptCtx;
  const split = splitAntigravitySlashPrompt(slashPrompt);
  assert.equal(split.length, 2);
  assert.equal(split[0].text, '/boost fix payment lock');
  assert.ok(split[1].text.startsWith('[Crossnode persistent memory]'));

  const cleanedTitle = stripCrossnodePromptContext('Fix auth flow' + promptCtx);
  assert.equal(cleanedTitle.trim(), 'Fix auth flow');

  // 6. Global memory_enabled switch disables prompt injection, MCP memory tools, and tool_scope without deleting stored entries.
  const initialPrefs = await f.call('system.preferences.get', {});
  assert.equal(initialPrefs.memory_enabled, true);

  const disabledPrefs = await f.call('system.preferences.set', { memory_enabled: false });
  assert.equal(disabledPrefs.memory_enabled, false);
  assert.equal(
    f.backend.sessions.memoryPromptContext!({
      project_id: f.projectId,
      agent_profile_id: 'profile_alpha',
      read_only: false,
      swarm_role: 'none',
    }),
    '',
  );
  const wsInfoDisabled = (await f.mcpCall(f.token, 'workspace_info', {})) as {
    tool_scope?: { memory_enabled?: boolean };
  };
  assert.equal(wsInfoDisabled.tool_scope?.memory_enabled, false);
  for (const [tool, args] of [
    ['memory_list', {}],
    ['memory_read', { scope_kind: 'project', slug: 'build-policy' }],
    [
      'memory_upsert',
      {
        idempotency_key: 'mem_disabled_write',
        scope_kind: 'project',
        slug: 'blocked-when-off',
        title: 'Blocked',
        summary: 'Blocked while disabled',
        content: 'Should not write',
      },
    ],
    [
      'memory_revert',
      {
        idempotency_key: 'mem_disabled_revert',
        scope_kind: 'project',
        slug: 'build-policy',
      },
    ],
  ] as const) {
    await assert.rejects(
      () => f.mcpCall(f.token, tool, args),
      (err: any) => err?.code === 'SCOPE_DENIED',
    );
  }
  // Owner can still inspect existing entries while memory is disabled.
  const ownerEntriesWhileOff = await f.call('memory.list', { project_id: f.projectId });
  assert.ok(ownerEntriesWhileOff.some((entry: any) => entry.slug === 'build-policy'));

  // Re-enabling restores prompt injection and MCP memory tools immediately.
  const reenabledPrefs = await f.call('system.preferences.set', { memory_enabled: true });
  assert.equal(reenabledPrefs.memory_enabled, true);
  assert.ok(
    f.backend.sessions
      .memoryPromptContext!({
        project_id: f.projectId,
        agent_profile_id: 'profile_alpha',
        read_only: false,
        swarm_role: 'none',
      })
      .includes('build-policy'),
  );
  const restoredRead = (await f.mcpCall(f.token, 'memory_read', {
    scope_kind: 'project',
    slug: 'build-policy',
  })) as { slug: string };
  assert.equal(restoredRead.slug, 'build-policy');
});

test('ToolScope gates history & memory read/write tools accurately across chat, read-only, sidecar, coordinator, and worker', () => {
  const base: ToolScope = {
    version: 1,
    permission_mode: 'auto',
    modes: ['read', 'edit', 'execute'],
    command_execution_available: true,
    has_command_profiles: false,
    team_role: 'none',
    is_call_sidecar: false,
    has_calls: false,
    has_mcp_extensions: false,
    has_visual_origins: false,
    has_artifacts: false,
  };

  // Writable single chat: all 6 tools
  const chatTools = filterAgentToolNames(base);
  for (const name of ['history_search', 'history_read', 'memory_list', 'memory_read', 'memory_upsert', 'memory_revert']) {
    assert.ok(chatTools.includes(name as any), `single chat missing ${name}`);
  }

  // Swarm Coordinator: all 6 tools
  const coordTools = filterAgentToolNames({ ...base, swarm_role: 'coordinator', swarm_depth: 0 });
  assert.ok(coordTools.includes('memory_upsert'));
  assert.ok(coordTools.includes('memory_revert'));

  // Swarm Worker: read tools ONLY, NO memory writes
  const workerTools = filterAgentToolNames({ ...base, swarm_role: 'worker', swarm_depth: 1 });
  assert.ok(workerTools.includes('history_search'));
  assert.ok(workerTools.includes('history_read'));
  assert.ok(workerTools.includes('memory_list'));
  assert.ok(workerTools.includes('memory_read'));
  assert.equal(workerTools.includes('memory_upsert'), false);
  assert.equal(workerTools.includes('memory_revert'), false);

  // Read-only & Call sidecar: read tools ONLY, NO memory writes
  const roTools = filterAgentToolNames({ ...base, permission_mode: 'read_only', modes: ['read'] });
  assert.ok(roTools.includes('history_search'));
  assert.ok(roTools.includes('memory_read'));
  assert.equal(roTools.includes('memory_upsert'), false);
  assert.equal(roTools.includes('memory_revert'), false);

  const sidecarTools = filterAgentToolNames({ ...base, is_call_sidecar: true });
  assert.ok(sidecarTools.includes('history_search'));
  assert.equal(sidecarTools.includes('memory_upsert'), false);

  // When memory_enabled is false, all 4 memory_* tools are omitted while history_* tools stay available.
  const memoryOffTools = filterAgentToolNames({ ...base, memory_enabled: false });
  assert.ok(memoryOffTools.includes('history_search'));
  assert.ok(memoryOffTools.includes('history_read'));
  for (const name of ['memory_list', 'memory_read', 'memory_upsert', 'memory_revert']) {
    assert.equal(memoryOffTools.includes(name as any), false, `memory_enabled=false should hide ${name}`);
  }
});
