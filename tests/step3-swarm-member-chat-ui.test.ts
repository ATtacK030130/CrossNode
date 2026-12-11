import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import type { SwarmMember, SwarmSnapshot } from '../packages/workbench/src/lib-swarm.ts';
import type {
  BuildMemberMessagePayloadInput,
  MemberChatComposerGate,
  SwarmMemberChatDrawerProps,
} from '../packages/workbench/src/ui-swarm-member-chat.tsx';

interface LoadedDrawerModule {
  memberChatProviderLabel: (provider: string) => string;
  memberChatComposerGate: (swarmStatus: string, memberState: string) => MemberChatComposerGate;
  buildMemberMessagePayload: (input: BuildMemberMessagePayloadInput) => Record<string, unknown>;
  extractMemberSessionReply: (input: {
    assistantOutput?: { messages: Array<{ text: string; channel?: string; status?: string }> } | null;
    assistantText?: string | null;
    events?: ReadonlyArray<{ kind: string; payload?: unknown }> | null;
    sessionResult?: unknown;
  }) => string;
  renderDrawer: (props: SwarmMemberChatDrawerProps) => string;
}

let cachedModule: Promise<LoadedDrawerModule> | null = null;

function loadDrawerModule(): Promise<LoadedDrawerModule> {
  if (!cachedModule) {
    cachedModule = (async () => {
      const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
      const result = await build({
        stdin: {
          resolveDir: process.cwd(),
          loader: 'tsx',
          contents: `
            import React from 'react';
            import { renderToStaticMarkup } from 'react-dom/server';
            import {
              SwarmMemberChatDrawer,
              memberChatProviderLabel,
              memberChatComposerGate,
              buildMemberMessagePayload,
              extractMemberSessionReply,
            } from ${JSON.stringify(src + '/ui-swarm-member-chat.tsx')};
            module.exports = {
              memberChatProviderLabel,
              memberChatComposerGate,
              buildMemberMessagePayload,
              extractMemberSessionReply,
              renderDrawer: (props) => renderToStaticMarkup(<SwarmMemberChatDrawer {...props} />),
            };
          `,
        },
        bundle: true,
        write: false,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        jsx: 'automatic',
        logLevel: 'silent',
        loader: {
          '.css': 'empty',
          '.svg': 'empty',
          '.png': 'empty',
          '.jpg': 'empty',
          '.webp': 'empty',
          '.mp4': 'empty',
        },
      });
      const mod = { exports: {} } as { exports: unknown };
      new Function('require', 'module', 'exports', result.outputFiles[0].text)(
        createRequire(import.meta.url),
        mod,
        mod.exports,
      );
      return mod.exports as LoadedDrawerModule;
    })();
  }
  return cachedModule;
}

function makeMember(overrides: Partial<SwarmMember> = {}): SwarmMember {
  return {
    id: 'mem_1',
    swarm_id: 'sw_1',
    name: 'worker-grok',
    role: 'worker',
    depth: 1,
    added_by: 'coordinator',
    agent_profile_id: 'prof_grok',
    provider: 'grok',
    node_id: 'local',
    model: 'grok-4',
    reasoning_effort: 'high',
    pending_model_switch: null,
    permission: 'full_access',
    workspace_mode: 'worktree',
    checkout_id: 'chk_wt_1',
    physical_checkout_key: 'wt-1',
    ephemeral_dsh_home: null,
    member_epoch: 1,
    conversation_id: 'conv_mem_1',
    native_session_id: 'nat_1',
    active_session_id: 'sess_active_1',
    active_grant_id: 'grant_1',
    member_state: 'working',
    runtime_state: 'active',
    delivered_seq: 3,
    acked_seq: 2,
    pending_wake_seq: 3,
    verified_tree_oid: null,
    last_error: null,
    created_at: '2026-12-10T10:00:00.000Z',
    updated_at: '2026-12-10T10:05:00.000Z',
    ...overrides,
  } as SwarmMember;
}

function makeSnapshot(
  swarmStatus: SwarmSnapshot['swarm']['status'],
  member: SwarmMember,
): SwarmSnapshot {
  return {
    swarm: {
      id: 'sw_1',
      project_id: 'proj_1',
      host_conversation_id: 'conv_host_1',
      title: 'Test Swarm',
      goal: 'Implement member direct chat drawer',
      status: swarmStatus,
      epoch: 1,
      board_head_seq: 5,
      attention_reason: null,
      overview: {
        summary: 'Working',
        workstreams: [],
        screenshots: [],
        updated_at: '2026-12-10T10:05:00.000Z',
      },
      created_at: '2026-12-10T10:00:00.000Z',
      updated_at: '2026-12-10T10:05:00.000Z',
    },
    members: [member],
    member_summaries: {},
    recent_messages: [
      {
        swarm_id: 'sw_1',
        seq: 4,
        id: 'msg_4',
        idempotency_key: 'idem_4',
        request_hash: 'hash_4',
        epoch: 1,
        sender_name: null,
        sender_provider: null,
        sender_depth: null,
        kind: 'directive',
        priority: 'urgent',
        mentions: [member.name],
        reply_to_seq: null,
        body: 'Please verify attachment handling.',
        artifact_ids: ['artifact_test_1'],
        attested_evidence: null,
        delivery_receipts: null,
        created_at: '2026-12-10T10:04:00.000Z',
      },
    ],
    landings: [],
    active_loop_edges: [],
    oscillations: [],
    budget: {
      epoch: 1,
      used: 2,
      limit: 20,
      remaining: 18,
      exhausted: false,
    },
  } as unknown as SwarmSnapshot;
}

test('memberChatProviderLabel covers all 7 providers and preserves unknown fallback', async () => {
  const { memberChatProviderLabel } = await loadDrawerModule();
  assert.equal(memberChatProviderLabel('claude'), 'Claude Code');
  assert.equal(memberChatProviderLabel('codex'), 'Codex');
  assert.equal(memberChatProviderLabel('antigravity'), 'Antigravity');
  assert.equal(memberChatProviderLabel('dsh'), 'DeepseekHarness');
  assert.equal(memberChatProviderLabel('minimax'), 'MiniMax');
  assert.equal(memberChatProviderLabel('grok'), 'Grok');
  assert.equal(memberChatProviderLabel('zcode'), 'ZCode');
  assert.equal(memberChatProviderLabel('  GROK '), 'Grok');
  assert.equal(memberChatProviderLabel('custom-provider'), 'custom-provider');
});

test('memberChatComposerGate enforces Swarm status and member state constraints', async () => {
  const { memberChatComposerGate } = await loadDrawerModule();

  // Non-active swarm statuses must block sending even when member is active/waiting
  for (const status of ['paused', 'needs_attention', 'completed', 'cancelled', 'shutdown']) {
    const gate = memberChatComposerGate(status, 'working');
    assert.equal(gate.canSend, false, `Expected canSend=false for swarmStatus=${status}`);
    assert.ok(gate.reasonZh && gate.reasonZh.length > 0, `Missing reasonZh for ${status}`);
    assert.ok(gate.reasonEn && gate.reasonEn.length > 0, `Missing reasonEn for ${status}`);
  }

  // Active swarm: killed / killing / unknown must block
  const killedGate = memberChatComposerGate('active', 'killed');
  assert.equal(killedGate.canSend, false);
  assert.equal(killedGate.reasonZh, '该成员已移除');

  const killingGate = memberChatComposerGate('active', 'killing');
  assert.equal(killingGate.canSend, false);
  assert.equal(killingGate.reasonZh, '该成员已移除');

  const unknownGate = memberChatComposerGate('active', 'unknown');
  assert.equal(unknownGate.canSend, false);
  assert.equal(unknownGate.reasonZh, '该成员状态待核对，请先核对/重试');

  // Active swarm: allowed member states
  for (const state of ['working', 'waiting', 'waiting_for_user', 'spawning', 'queued', 'failed', 'stopped']) {
    const gate = memberChatComposerGate('active', state);
    assert.deepEqual(gate, { canSend: true, reasonZh: null, reasonEn: null }, `Expected canSend=true for ${state}`);
  }
});

test('buildMemberMessagePayload builds exact swarm.member_message payloads', async () => {
  const { buildMemberMessagePayload } = await loadDrawerModule();

  // Text-only
  const textOnly = buildMemberMessagePayload({
    swarmId: 'sw_1',
    memberName: 'worker-claude',
    text: '  Focus on unit tests  ',
    idempotencyKey: 'swmsg_text_1',
  });
  assert.deepEqual(textOnly, {
    swarm_id: 'sw_1',
    member_name: 'worker-claude',
    text: 'Focus on unit tests',
    attachments: [],
    priority: 'urgent',
    interrupt_if_unsteerable: false,
    idempotency_key: 'swmsg_text_1',
  });

  // Attachment-only
  const attachmentOnly = buildMemberMessagePayload({
    swarmId: 'sw_1',
    memberName: 'worker-codex',
    text: '   ',
    artifactIds: ['artifact_a', 'artifact_b', 'artifact_a', ''],
    priority: 'normal',
    idempotencyKey: 'swmsg_att_1',
  });
  assert.deepEqual(attachmentOnly, {
    swarm_id: 'sw_1',
    member_name: 'worker-codex',
    text: '',
    attachments: [{ artifact_id: 'artifact_a' }, { artifact_id: 'artifact_b' }],
    priority: 'normal',
    interrupt_if_unsteerable: false,
    idempotency_key: 'swmsg_att_1',
  });

  // Text + attachments + interrupt_if_unsteerable + auto-generated idempotency_key
  const combined = buildMemberMessagePayload({
    swarmId: 'sw_2',
    memberName: 'worker-minimax',
    text: 'Inspect this screenshot',
    artifactIds: ['artifact_img_9'],
    priority: 'urgent',
    interruptIfUnsteerable: true,
  });
  assert.equal(combined.swarm_id, 'sw_2');
  assert.equal(combined.member_name, 'worker-minimax');
  assert.equal(combined.text, 'Inspect this screenshot');
  assert.deepEqual(combined.attachments, [{ artifact_id: 'artifact_img_9' }]);
  assert.equal(combined.priority, 'urgent');
  assert.equal(combined.interrupt_if_unsteerable, true);
  assert.match(String(combined.idempotency_key), /^swmsg-[a-zA-Z0-9_-]+$/);
});

test('SwarmMemberChatDrawer SSR renders cleanly in active and paused states', async () => {
  const { renderDrawer } = await loadDrawerModule();
  const member = makeMember({ name: 'worker-zcode', provider: 'zcode', model: 'glm-5', reasoning_effort: 'medium' });

  const activeHtml = renderDrawer({
    projectId: 'proj_1',
    conversationId: 'conv_host_1',
    swarm: makeSnapshot('active', member),
    member,
    onClose: () => {},
    onOpenTelemetry: () => {},
    onFilterBoard: () => {},
  });
  assert.match(activeHtml, /@worker-zcode/);
  assert.match(activeHtml, /ZCode/);
  assert.match(activeHtml, /glm-5 · medium/);
  assert.match(activeHtml, /Please verify attachment handling\./);
  assert.match(activeHtml, /type="file"/);
  assert.doesNotMatch(activeHtml, /class="swarm-mc-gate"/);

  const pausedHtml = renderDrawer({
    projectId: 'proj_1',
    conversationId: 'conv_host_1',
    swarm: makeSnapshot('paused', member),
    member,
    onClose: () => {},
  });
  assert.match(pausedHtml, /class="swarm-mc-gate"/);
  assert.match(pausedHtml, /data-disabled="1"/);
  assert.match(pausedHtml, /Swarm 已暂停|Swarm is paused/);
});

test('static invariants: reuses ui-steps, invokes member_sessions & member_message, no scale(0.85)', () => {
  const tsx = fs.readFileSync(path.resolve('packages/workbench/src/ui-swarm-member-chat.tsx'), 'utf8');
  const css = fs.readFileSync(path.resolve('packages/workbench/src/styles-swarm-member-chat.css'), 'utf8');

  assert.match(tsx, /from '\.\/ui-steps\.tsx'/);
  assert.match(tsx, /useStepEvents/);
  assert.match(tsx, /StepGroup/);
  assert.match(tsx, /'swarm\.member_sessions'/);
  assert.match(tsx, /'swarm\.member_message'/);
  assert.match(tsx, /from '\.\/ui-chat-attachments\.tsx'/);
  assert.doesNotMatch(tsx, /scale\(\s*0\.85\s*\)/);
  assert.doesNotMatch(css, /scale\(\s*0\.85\s*\)/);
  assert.match(css, /position:\s*absolute;/);
  assert.match(css, /inset:\s*0;/);
});

test('extractMemberSessionReply prefers projected assistant_output and handles ACP message.delta fallback', async () => {
  const { extractMemberSessionReply } = await loadDrawerModule();

  // Antigravity / ACP projected assistant_output across tool call boundaries
  assert.equal(
    extractMemberSessionReply({
      assistantOutput: {
        messages: [
          { text: 'Checking files first.', channel: 'progress', status: 'complete' },
          { text: 'All tests passed.', channel: 'answer', status: 'complete' },
        ],
      },
      events: [
        { kind: 'tool.requested', payload: { tool: 'Read files' } },
      ],
    }),
    'Checking files first.\n\nAll tests passed.',
  );

  // assistantText fallback when assistantOutput is absent
  assert.equal(
    extractMemberSessionReply({
      assistantText: '  Summary from server projection  ',
      events: [],
    }),
    'Summary from server projection',
  );

  // ACP agent_message_chunk fallback when events include message.delta
  assert.equal(
    extractMemberSessionReply({
      events: [
        {
          kind: 'message.delta',
          payload: {
            text: 'Part 1 ',
            native: {
              method: 'session/update',
              params: {
                sessionId: 'agy_1',
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'Part 1 ' },
                },
              },
            },
          },
        },
        {
          kind: 'message.delta',
          payload: {
            text: 'before tool.',
            native: {
              method: 'session/update',
              params: {
                sessionId: 'agy_1',
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'before tool.' },
                },
              },
            },
          },
        },
        {
          kind: 'tool.requested',
          payload: {
            native: {
              method: 'session/update',
              params: {
                sessionId: 'agy_1',
                update: { sessionUpdate: 'tool_call', toolCallId: 'tc_1' },
              },
            },
          },
        },
        {
          kind: 'message.delta',
          payload: {
            text: 'After tool.',
            native: {
              method: 'session/update',
              params: {
                sessionId: 'agy_1',
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'After tool.' },
                },
              },
            },
          },
        },
      ],
    }),
    'Part 1 before tool.\n\nAfter tool.',
  );

  // Session result fallback when neither projection nor events contain text
  assert.equal(
    extractMemberSessionReply({
      events: [],
      sessionResult: { final_text: 'Fallback result text' },
    }),
    'Fallback result text',
  );
});
