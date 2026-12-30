import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  executeOperatorTool,
  handleOperatorMcpHttpRequest,
  listOperatorTools,
  OperatorDiscoveryError,
  OperatorHttpClient,
  resolveOperatorConnection,
  runOperatorCli,
} from '../packages/operator-bridge/src/index.ts';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface MockCrossnodeServer {
  endpoint: string;
  token: string;
  calls: Array<{ method: string; params: Record<string, unknown>; requestId: string }>;
  state: {
    conversations: Map<string, Record<string, unknown>>;
    turns: Map<string, Array<Record<string, unknown>>>;
    questions: Array<Record<string, unknown>>;
    approvals: Array<Record<string, unknown>>;
    operations: Array<Record<string, unknown>>;
    swarms: Map<string, Record<string, unknown>>;
    onSendHook?: (convId: string, turnId: string, params: Record<string, unknown>) => void;
    onSwarmSendHook?: (swarmId: string) => void;
  };
  emitProjectEvent: (projectId: string, kind: string, payload: unknown) => void;
  emitSystemEvent: (kind: string, payload: unknown) => void;
  close: () => Promise<void>;
}

async function startMockCrossnodeServer(token = 'cn_op_test_secret_123456'): Promise<MockCrossnodeServer> {
  const calls: Array<{ method: string; params: Record<string, unknown>; requestId: string }> = [];
  let projectSeq = 10;
  let systemSeq = 5;

  const projectSubscribers = new Set<(ev: { sequence: number; kind: string; payload: unknown; created_at: string }) => void>();
  const systemSubscribers = new Set<(ev: { sequence: number; kind: string; payload: unknown; created_at: string }) => void>();
  const activeSockets = new Set<import('node:net').Socket>();

  const state: MockCrossnodeServer['state'] = {
    conversations: new Map(),
    turns: new Map(),
    questions: [
      {
        id: 'q_pending_1',
        project_id: 'proj_1',
        conversation_id: 'conv_existing',
        provider: 'claude',
        native_tool: 'AskUserQuestion',
        execution_node: 'local',
        status: 'pending',
        questions: [
          {
            id: 'sub_q1',
            question: 'Which cache backend should we use?',
            options: [{ label: 'SQLite' }, { label: 'In-Memory' }],
            multi_select: false,
            allow_custom: true,
          },
        ],
        answers: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    approvals: [
      {
        operation_id: 'op_approval_1',
        project_id: 'proj_1',
        tool: 'commands_exec',
        grant_id: 'grant_1',
        approval_state: 'pending',
        operation_status: 'accepted',
        execution_state: 'not_started',
        request_hash: 'sha256:' + 'a'.repeat(64),
        revalidation_required: true,
        created_at: new Date().toISOString(),
      },
    ],
    operations: [
      {
        id: 'op_unknown_1',
        tool: 'changes_apply',
        status: 'unknown',
        reconciliation: null,
      },
    ],
    swarms: new Map([
      [
        'swarm_1',
        {
          swarm: {
            id: 'swarm_1',
            project_id: 'proj_1',
            host_conversation_id: 'conv_existing',
            title: 'Parallel Feature Swarm',
            status: 'paused',
            epoch: 1,
            updated_at: new Date().toISOString(),
          },
          members: [
            {
              name: 'coordinator',
              role: 'coordinator',
              depth: 0,
              member_state: 'waiting',
              checkout_id: 'primary',
            },
            {
              name: 'worker-a',
              role: 'worker',
              depth: 1,
              member_state: 'unknown',
              checkout_id: 'wt_a',
              last_error: { code: 'TRANSPORT_UNKNOWN', message: 'Interrupted' },
            },
          ],
          landings: [
            {
              id: 'land_1',
              status: 'held_for_user',
              member_names: ['worker-a'],
            },
          ],
          budget: {
            epoch: 1,
            wake_count: 36,
            wake_limit: 36,
            remaining: 0,
            exhausted: true,
          },
          recent_messages: [
            { seq: 1, sender_name: 'coordinator', kind: 'brief', body: 'Initial brief' },
          ],
        },
      ],
    ]),
  };

  state.conversations.set('conv_existing', {
    id: 'conv_existing',
    project_id: 'proj_1',
    agent_profile_id: 'prof_claude',
    revision: 3,
    title: 'Existing Thread',
    checkout_id: 'primary',
    status: 'running',
    attention: 'input',
    active_session_id: 'sess_existing',
    turn_count: 1,
    usage_limit_continue_state: null,
    updated_at: new Date().toISOString(),
  });

  const schemaDoc = {
    api_version: '1',
    procedures: {
      'projects.list': { type: 'object', properties: {} },
      'projects.open': { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] },
      'nodes.list': { type: 'object', properties: {} },
      'plugins.list': { type: 'object', properties: {} },
      'operator.status': { type: 'object', properties: {} },
    },
  };

  async function dispatchRpc(method: string, params: Record<string, unknown>, requestId: string): Promise<unknown> {
    calls.push({ method, params, requestId });

    switch (method) {
      case 'events.state': {
        const src = params.source;
        return {
          epoch: 'ep_test_1',
          last_sequence: src === 'system' ? systemSeq : projectSeq,
        };
      }
      case 'projects.list':
        return [
          {
            id: 'proj_1',
            name: 'CrossNode',
            root: 'D:/PythonCode/Agent/work',
            node_id: 'local',
            open: true,
            created_at: new Date().toISOString(),
          },
          {
            id: 'proj_closed',
            name: 'ArchivedApp',
            root: 'D:/PythonCode/ArchivedApp',
            node_id: 'local',
            open: false,
            created_at: new Date().toISOString(),
          },
        ];
      case 'projects.open':
        return { project_id: params.project_id, open: true };
      case 'projects.register':
        return { id: params.id, name: params.name, root: params.root, open: true };
      case 'projects.ensure_scratch':
        return { id: 'proj_1', root: 'D:/Scratch', open: true };
      case 'projects.inspect':
        return { workspace_id: params.project_id, healthy: true };
      case 'projects.update_settings':
        return { id: params.project_id, sandbox_mode: params.sandbox_mode ?? null };
      case 'workspaces.list':
        return [{ id: 'wt_1', branch: 'feat/operator', status: 'ready' }];
      case 'workspaces.create':
        return { id: params.id, branch: params.branch ?? 'wt-branch', ref: params.ref, status: 'ready' };
      case 'workspaces.changes':
        return {
          workspace_id: params.workspace_id,
          inspection_hash: 'sha256:' + 'b'.repeat(64),
          files: [
            { path: 'src/feature.ts', unchanged: false, diff: '+export const ok = true;' },
            { path: 'README.md', unchanged: true, diff: '' },
          ],
        };
      case 'workspaces.integrate':
        return {
          integrated: true,
          workspace_id: params.workspace_id,
          paths: params.paths,
          inspection_hash: params.inspection_hash,
        };
      case 'workspaces.merge':
        return {
          merged: true,
          workspace_id: params.workspace_id,
          mode: params.mode,
        };
      case 'workspaces.remove':
        return { removed: true, workspace_id: params.workspace_id };
      case 'agent_profiles.list':
        return [
          {
            id: 'prof_claude',
            name: 'Claude Code',
            node_id: 'local',
            provider: 'claude',
            revision: 7,
          },
          {
            id: 'prof_codex',
            name: 'Codex App',
            node_id: 'local',
            provider: 'codex',
            revision: 4,
          },
        ];
      case 'agent_profiles.get': {
        const id = String(params.id);
        return {
          id,
          name: id === 'prof_codex' ? 'Codex App' : 'Claude Code',
          node_id: 'local',
          provider: id === 'prof_codex' ? 'codex' : 'claude',
          revision: id === 'prof_codex' ? 4 : 7,
          archived: false,
          created_at: new Date().toISOString(),
        };
      }
      case 'agent_profiles.models':
        return {
          provider: (params.profile as { provider?: string })?.provider ?? 'claude',
          models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet', is_default: true, reasoning_efforts: [] }],
        };
      case 'agent_profiles.controls':
        return { supports_interject: true, supports_compact: true };
      case 'agent_profiles.account':
        return { logged_in: true, plan: 'Max' };
      case 'agent_profiles.permission_default.set':
        return {
          agent_profile_id: params.agent_profile_id,
          permission_id: params.permission_id,
        };
      case 'agent_profiles.discover':
        return { candidates: [{ provider: 'grok', executable: 'grok' }] };
      case 'dashboard.get':
        return {
          quota: {
            five_hour_remaining_pct: 84,
            weekly_remaining_pct: 72,
          },
        };
      case 'dashboard.profile_quota':
        return {
          agent_profile_id: params.agent_profile_id,
          five_hour_remaining_pct: 88,
          weekly_remaining_pct: 79,
        };
      case 'pending.summary':
        return {
          projects: [
            { project_id: 'proj_1', open: true, approvals: 1, questions: 1, reconciliation: 1, error: null },
          ],
        };
      case 'questions.list':
        return state.questions.filter(
          (q) =>
            (params.include_resolved === true || q.status === 'pending') &&
            (!params.conversation_id || q.conversation_id === params.conversation_id),
        );
      case 'questions.answer': {
        const found = state.questions.find((q) => q.id === params.question_id);
        if (!found) throw Object.assign(new Error('Question not found'), { code: 'NOT_FOUND' });
        found.status = 'answered';
        found.answers = params.answers;
        return found;
      }
      case 'questions.cancel': {
        const found = state.questions.find((q) => q.id === params.question_id);
        if (!found) throw Object.assign(new Error('Question not found'), { code: 'NOT_FOUND' });
        found.status = 'cancelled';
        return found;
      }
      case 'approvals.list':
        return state.approvals.filter(
          (a) =>
            a.approval_state === 'pending' &&
            (!params.conversation_id || !a.conversation_id || a.conversation_id === params.conversation_id),
        );
      case 'approvals.get': {
        const found = state.approvals.find((a) => a.operation_id === params.operation_id);
        if (!found) throw Object.assign(new Error('Approval not found'), { code: 'NOT_FOUND' });
        return found;
      }
      case 'approvals.revalidate': {
        const found = state.approvals.find((a) => a.operation_id === params.operation_id);
        if (!found) throw Object.assign(new Error('Approval not found'), { code: 'NOT_FOUND' });
        found.revalidation_required = false;
        return found;
      }
      case 'approvals.decide': {
        const found = state.approvals.find((a) => a.operation_id === params.operation_id);
        if (!found) throw Object.assign(new Error('Approval not found'), { code: 'NOT_FOUND' });
        if (params.approved && found.revalidation_required) {
          throw Object.assign(new Error('Revalidation required'), { code: 'REVALIDATION_REQUIRED' });
        }
        found.approval_state = params.approved ? 'approved' : 'denied';
        return {
          execution_node_id: 'local',
          workspace_id: params.project_id,
          data: { id: found.operation_id, status: params.approved ? 'succeeded' : 'rejected' },
        };
      }
      case 'operations.list':
        return state.operations;
      case 'operations.inspect':
        return {
          operation_id: params.operation_id,
          tool: 'changes_apply',
          status: 'unknown',
          inspection_hash: 'sha256:' + 'c'.repeat(64),
          files: [{ path: 'a.ts', matches: 'after', diff: '+const a = 1;' }],
        };
      case 'operations.reconcile': {
        const op = state.operations.find((o) => o.id === params.operation_id);
        const rec = {
          decision: params.decision,
          inspection_hash: params.inspection_hash,
          reconciled_at: new Date().toISOString(),
        };
        if (op) op.reconciliation = rec;
        return rec;
      }
      case 'conversations.list':
        return [...state.conversations.values()].filter(
          (c) => !params.project_id || c.project_id === params.project_id,
        );
      case 'conversations.get': {
        const c = state.conversations.get(String(params.conversation_id));
        if (!c) throw Object.assign(new Error('Conversation not found'), { code: 'NOT_FOUND' });
        return c;
      }
      case 'conversations.create': {
        const id = String(params.id);
        const workLoc = params.work_location as { kind?: string } | undefined;
        const conv = {
          id,
          project_id: params.project_id,
          agent_profile_id: params.agent_profile_id,
          expected_profile_revision: params.expected_profile_revision,
          checkout_id: workLoc?.kind === 'new_worktree' ? `wt_for_${id}` : 'primary',
          revision: 1,
          title: 'New Operator Conversation',
          status: 'idle',
          attention: 'none',
          active_session_id: null,
          turn_count: 0,
          settings: params.settings,
          usage_limit_continue_state: null,
          updated_at: new Date().toISOString(),
        };
        state.conversations.set(id, conv);
        state.turns.set(id, []);
        return conv;
      }
      case 'conversations.send': {
        const convId = String(params.conversation_id);
        const conv = state.conversations.get(convId);
        if (!conv) throw Object.assign(new Error('Conversation not found'), { code: 'NOT_FOUND' });
        if (params.expected_revision !== conv.revision) {
          throw Object.assign(new Error('Revision mismatch'), { code: 'VERSION_CONFLICT' });
        }
        conv.revision = Number(conv.revision) + 1;
        conv.turn_count = Number(conv.turn_count ?? 0) + 1;
        const sessId = `sess_${String(params.id)}`;
        conv.active_session_id = sessId;
        conv.status = 'running';

        const turnId = String(params.id);
        const turn: Record<string, unknown> = {
          id: turnId,
          conversation_id: convId,
          session_id: sessId,
          text: params.text,
          assistant_text: '',
          status: 'running',
          error: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        const arr = state.turns.get(convId) ?? [];
        arr.push(turn);
        state.turns.set(convId, arr);

        state.onSendHook?.(convId, turnId, params);
        return { conversation: conv, turn };
      }
      case 'conversations.messages':
        return state.turns.get(String(params.conversation_id)) ?? [];
      case 'conversations.changes_summary':
        return { changed_files: 1, additions: 12, deletions: 2 };
      case 'conversations.changes_detail':
        return { file_id: params.file_id, diff: '+export const verified = true;' };
      case 'conversations.cancel':
        return { cancelled: true, conversation_id: params.conversation_id };
      case 'swarm.list':
        return [...state.swarms.values()].map((s) => s.swarm);
      case 'swarm.snapshot': {
        const snap = state.swarms.get(String(params.swarm_id));
        if (!snap) throw Object.assign(new Error('Swarm not found'), { code: 'NOT_FOUND' });
        return snap;
      }
      case 'swarm.start': {
        const swarmId = 'swarm_started_1';
        const snap = {
          swarm: {
            id: swarmId,
            project_id: params.project_id,
            host_conversation_id: params.host_conversation_id,
            title: params.title ?? 'Operator Swarm',
            status: 'active',
            epoch: 1,
            updated_at: new Date().toISOString(),
          },
          members: [
            { name: 'coordinator', role: 'coordinator', depth: 0, member_state: 'working', checkout_id: 'primary' },
          ],
          landings: [],
          budget: { epoch: 1, wake_count: 1, wake_limit: 36, remaining: 35, exhausted: false },
          recent_messages: [],
        };
        state.swarms.set(swarmId, snap);
        state.onSwarmSendHook?.(swarmId);
        return { swarm_id: swarmId, swarm: snap.swarm };
      }
      case 'swarm.send':
        state.onSwarmSendHook?.(String(params.swarm_id));
        return { delivered: true, swarm_id: params.swarm_id };
      case 'swarm.board_read':
        return { messages: [{ seq: 1, sender_name: 'coordinator', kind: 'result', body: 'All green' }] };
      case 'swarm.refill_budget': {
        const snap = state.swarms.get(String(params.swarm_id));
        if (snap) {
          snap.budget = { epoch: 2, wake_count: 0, wake_limit: 36, remaining: 36, exhausted: false };
        }
        return { refilled: true, budget: snap?.budget };
      }
      case 'swarm.resume': {
        const snap = state.swarms.get(String(params.swarm_id));
        if (snap && snap.swarm) {
          (snap.swarm as Record<string, unknown>).status = 'active';
        }
        return { resumed: true };
      }
      case 'swarm.landing_confirm': {
        const snap = state.swarms.get(String(params.swarm_id));
        if (snap && Array.isArray(snap.landings)) {
          for (const l of snap.landings) {
            if ((l as { id?: string }).id === params.landing_id) {
              (l as { status?: string }).status = 'landed';
            }
          }
        }
        return { landed: true, landing_id: params.landing_id };
      }
      case 'swarm.landing_abort':
        return { aborted: true, landing_id: params.landing_id };
      case 'swarm.reconcile_unknown': {
        const snap = state.swarms.get(String(params.swarm_id));
        if (snap && Array.isArray(snap.members)) {
          for (const m of snap.members) {
            if ((m as { name?: string }).name === params.member_name) {
              (m as { member_state?: string }).member_state = String(params.resolution);
            }
          }
        }
        return { reconciled: true, member_name: params.member_name, resolution: params.resolution };
      }
      case 'git.status':
        return { clean: false, modified: ['packages/operator-bridge/src/tools.ts'] };
      case 'git.diff':
        return { diff: 'diff --git a/file.ts b/file.ts\n+export const x = 1;' };
      case 'tools.invoke': {
        const req = params.request as { tool: string; arguments: Record<string, unknown> };
        if (req.tool === 'images_read') {
          return {
            execution_node_id: 'local',
            workspace_id: params.project_id,
            data: {
              frames: [
                {
                  mime_type: 'image/png',
                  image_base64: TINY_PNG_BASE64,
                  width: 1,
                  height: 1,
                },
              ],
            },
          };
        }
        return {
          execution_node_id: 'local',
          workspace_id: params.project_id,
          data: { tool: req.tool, exit_code: 0, stdout: 'all checks passed' },
        };
      }
      case 'browsers.screenshot': {
        if (params.browser_id === 'br_inline') {
          return {
            id: 'artifact_inline_1',
            mime_type: 'image/png',
            image_base64: TINY_PNG_BASE64,
            viewport: { width: 1280, height: 800 },
            url: 'http://127.0.0.1:3000/',
          };
        }
        // Standard Crossnode browsers.screenshot returns an Artifact metadata record without inline base64!
        const rawBytes = Buffer.from(TINY_PNG_BASE64, 'base64');
        return {
          id: 'artifact_screen_1',
          project_id: params.project_id,
          name: 'browser/br_1.png',
          kind: 'image',
          mime_type: 'image/png',
          bytes: rawBytes.length,
          viewport: { width: 1280, height: 800 },
          url: 'http://127.0.0.1:3000/app',
        };
      }
      case 'artifacts.read': {
        return {
          id: params.artifact_id,
          mime_type: 'image/png',
          encoding: 'base64',
          offset: 0,
          content: TINY_PNG_BASE64,
          next_offset: null,
        };
      }
      case 'terminals.ensure':
        return { id: params.id ?? 'term_1', status: 'running' };
      case 'terminals.preview':
        return { id: params.id, terminal_id: params.terminal_id, url: params.url };
      case 'history.search':
        return { query: params.query, total_returned: 1, next_offset: null, hits: [{ doc_id: 'doc_1', title: 'Operator design' }] };
      case 'memory.list':
        return [{ id: 'mem_1', scope_kind: 'project', slug: 'operator-bridge', title: 'Operator Bridge' }];
      case 'plugins.list':
        return [{ id: 'quota-plugin', name: 'Quota Dashboard', enabled: true }];
      default:
        throw Object.assign(new Error(`Unsupported mock RPC method: ${method}`), { code: 'METHOD_NOT_FOUND' });
    }
  }

  let endpoint = '';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          api_version: '1',
          request_id: null,
          ok: false,
          error: { code: 'AUTH_REQUIRED', message: 'Invalid or missing Operator Bearer token.', outcome: 'rejected' },
        }),
      );
      return;
    }

    if (url.pathname === '/api/v1/operator/mcp') {
      await handleOperatorMcpHttpRequest(req, res, {
        endpoint,
        principal: { id: 'op_1', name: 'Grok Bot' },
        invoke: (m, p, reqId) => dispatchRpc(m, p, reqId ?? 'mcp_req'),
        schema: () => schemaDoc,
      });
      return;
    }

    if (url.pathname === '/api/v1/schema' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(schemaDoc));
      return;
    }

    if (
      (url.pathname === '/api/v1/events' || url.pathname === '/api/v1/system-events') &&
      req.method === 'GET'
    ) {
      const isSystem = url.pathname === '/api/v1/system-events';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'X-Crossnode-Event-Epoch': 'ep_test_1',
        'X-Crossnode-Event-Last': String(isSystem ? systemSeq : projectSeq),
      });
      res.write(': connected\n\n');
      const listener = (ev: { sequence: number; kind: string; payload: unknown; created_at: string }) => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        }
      };
      const set = isSystem ? systemSubscribers : projectSubscribers;
      set.add(listener);
      req.on('close', () => {
        set.delete(listener);
      });
      return;
    }

    if (url.pathname === '/api/v1/rpc' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        api_version: string;
        request_id: string;
        method: string;
        params: Record<string, unknown>;
      };
      try {
        const data = await dispatchRpc(body.method, body.params ?? {}, body.request_id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            api_version: '1',
            request_id: body.request_id,
            ok: true,
            data,
          }),
        );
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            api_version: '1',
            request_id: body.request_id,
            ok: false,
            error: {
              code: (error as { code?: string })?.code ?? 'RPC_ERROR',
              message: error instanceof Error ? error.message : String(error),
              outcome: 'rejected',
            },
          }),
        );
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  endpoint = `http://127.0.0.1:${port}`;

  return {
    endpoint,
    token,
    calls,
    state,
    emitProjectEvent(_projectId, kind, payload) {
      projectSeq += 1;
      const frame = {
        sequence: projectSeq,
        kind,
        payload,
        created_at: new Date().toISOString(),
      };
      for (const sub of projectSubscribers) sub(frame);
    },
    emitSystemEvent(kind, payload) {
      systemSeq += 1;
      const frame = {
        sequence: systemSeq,
        kind,
        payload,
        created_at: new Date().toISOString(),
      };
      for (const sub of systemSubscribers) sub(frame);
    },
    async close() {
      for (const s of activeSockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('discovery resolves explicit args, env vars, stateDir, and appData files with clear errors when missing', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-op-discovery-'));
  try {
    // 1. Missing discovery files produce actionable error
    await assert.rejects(
      () =>
        resolveOperatorConnection({
          stateDir: path.join(tmpRoot, 'missing-state'),
          env: {},
        }),
      (err: unknown) => {
        assert.ok(err instanceof OperatorDiscoveryError);
        assert.equal(err.code, 'OPERATOR_ENDPOINT_NOT_FOUND');
        assert.match(err.message, /Settings -> Operator bridge/);
        return true;
      },
    );

    // 2. AppData auto-discovery via operator-endpoint.json -> credentials_file
    const fakeLocalAppData = path.join(tmpRoot, 'LocalAppData');
    const appDataState = path.join(fakeLocalAppData, 'CrossnodeWorkstation');
    const credsDir = path.join(appDataState, 'operator');
    await fs.mkdir(credsDir, { recursive: true });
    const credsFile = path.join(credsDir, 'credentials.operator.json');
    await fs.writeFile(credsFile, JSON.stringify({ token: 'cn_op_from_appdata' }));
    await fs.writeFile(
      path.join(appDataState, 'operator-endpoint.json'),
      JSON.stringify({
        endpoint: 'http://127.0.0.1:43111',
        state_dir: appDataState,
        credentials_file: credsFile,
        mcp_http_url: 'http://127.0.0.1:43111/api/v1/operator/mcp',
        pid: 12345,
      }),
    );

    const fromAppData = await resolveOperatorConnection({
      platform: 'win32',
      env: { LOCALAPPDATA: fakeLocalAppData },
    });
    assert.equal(fromAppData.endpoint, 'http://127.0.0.1:43111');
    assert.equal(fromAppData.token, 'cn_op_from_appdata');
    assert.equal(fromAppData.endpointSource, 'app_data');
    assert.equal(fromAppData.tokenSource, 'credentials_file');
    assert.equal(fromAppData.mcpHttpUrl, 'http://127.0.0.1:43111/api/v1/operator/mcp');
    assert.equal(fromAppData.pid, 12345);

    // 3. Env vars override appData files
    const fromEnv = await resolveOperatorConnection({
      platform: 'win32',
      env: {
        LOCALAPPDATA: fakeLocalAppData,
        CROSSNODE_OPERATOR_ENDPOINT: 'http://127.0.0.1:50001/api/v1/rpc',
        CROSSNODE_OPERATOR_TOKEN: 'cn_op_from_env',
      },
    });
    assert.equal(fromEnv.endpoint, 'http://127.0.0.1:50001');
    assert.equal(fromEnv.token, 'cn_op_from_env');
    assert.equal(fromEnv.endpointSource, 'env');
    assert.equal(fromEnv.tokenSource, 'env');

    // 4. Explicit options override env vars
    const fromArgs = await resolveOperatorConnection({
      endpoint: 'http://127.0.0.1:60001/',
      token: 'cn_op_from_arg',
      env: {
        CROSSNODE_OPERATOR_ENDPOINT: 'http://127.0.0.1:50001',
        CROSSNODE_OPERATOR_TOKEN: 'cn_op_from_env',
      },
    });
    assert.equal(fromArgs.endpoint, 'http://127.0.0.1:60001');
    assert.equal(fromArgs.token, 'cn_op_from_arg');
    assert.equal(fromArgs.endpointSource, 'arg');
    assert.equal(fromArgs.tokenSource, 'arg');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('high-level operator tools, SSE wait_mode wakeup, vision screenshots, and 100% escape hatch work end-to-end', async () => {
  const mock = await startMockCrossnodeServer();
  try {
    const client = new OperatorHttpClient({
      endpoint: mock.endpoint,
      token: mock.token,
    });

    // 1. cn_overview
    const overviewRes = await executeOperatorTool('cn_overview', {}, client);
    assert.ok(!overviewRes.isError);
    const overview = JSON.parse((overviewRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(overview.projects.length, 2);
    assert.equal(overview.agent_profiles.length, 2);
    assert.equal(overview.quota.quota.five_hour_remaining_pct, 84);
    assert.equal(overview.open_projects_activity.length, 1);
    assert.equal(overview.open_projects_activity[0].active_conversations.length, 1);

    // 2. cn_inbox
    const inboxRes = await executeOperatorTool('cn_inbox', {}, client);
    assert.ok(!inboxRes.isError);
    const inbox = JSON.parse((inboxRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(inbox.questions.length, 1);
    assert.equal(inbox.approvals.length, 1);
    assert.equal(inbox.unknown_operations.length, 1);
    assert.equal(inbox.attention_swarms.length, 1);
    assert.equal(inbox.total_attention_items, 4);

    // 3. cn_decide across question, approval (auto-revalidate!), operation_reconcile, swarm_landing, swarm_budget, swarm_unknown_member
    const decideQ = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'question',
        project_id: 'proj_1',
        question_id: 'q_pending_1',
        answer: 'SQLite',
      },
      client,
    );
    assert.ok(!decideQ.isError);
    assert.deepEqual(mock.state.questions[0]?.answers, [
      { id: 'sub_q1', selected: ['SQLite'] },
    ]);

    const decideA = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'approval',
        project_id: 'proj_1',
        operation_id: 'op_approval_1',
        decision: 'allow',
      },
      client,
    );
    assert.ok(!decideA.isError);
    const decideAData = JSON.parse((decideA.content[0] as { type: 'text'; text: string }).text);
    assert.equal(decideAData.revalidated, true);
    assert.equal(decideAData.approved, true);

    const decideOpPreview = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'operation_reconcile',
        project_id: 'proj_1',
        operation_id: 'op_unknown_1',
        preview_only: true,
      },
      client,
    );
    assert.ok(!decideOpPreview.isError);
    assert.equal(mock.state.operations[0]?.reconciliation, null);

    const decideOp = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'operation_reconcile',
        project_id: 'proj_1',
        operation_id: 'op_unknown_1',
      },
      client,
    );
    assert.ok(!decideOp.isError);
    assert.ok(mock.state.operations[0]?.reconciliation !== null);

    const decideLanding = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'swarm_landing',
        project_id: 'proj_1',
        swarm_id: 'swarm_1',
        decision: 'confirm',
      },
      client,
    );
    assert.ok(!decideLanding.isError);

    const decideBudget = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'swarm_budget',
        swarm_id: 'swarm_1',
        extra_wakes: 24,
      },
      client,
    );
    assert.ok(!decideBudget.isError);

    const decideUnknownMember = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'swarm_unknown_member',
        swarm_id: 'swarm_1',
        member_name: 'worker-a',
        resolution: 'stopped',
      },
      client,
    );
    assert.ok(!decideUnknownMember.isError);

    // 4. cn_projects & cn_profiles
    const wtIntegrate = await executeOperatorTool(
      'cn_projects',
      {
        action: 'worktree_integrate',
        project_id: 'proj_1',
        workspace_id: 'wt_1',
      },
      client,
    );
    assert.ok(!wtIntegrate.isError);
    const wtIntData = JSON.parse((wtIntegrate.content[0] as { type: 'text'; text: string }).text);
    assert.deepEqual(wtIntData.paths, ['src/feature.ts']);

    const profModels = await executeOperatorTool(
      'cn_profiles',
      {
        action: 'models',
        agent_profile_id: 'prof_claude',
      },
      client,
    );
    assert.ok(!profModels.isError);
    const modelCall = mock.calls.find((c) => c.method === 'agent_profiles.models');
    assert.ok(modelCall);
    assert.equal((modelCall.params.profile as Record<string, unknown>).revision, undefined);

    // 5. cn_chat_drive: auto-revision + SSE millisecond wakeup on awaiting_question
    mock.state.onSendHook = (convId) => {
      setTimeout(() => {
        mock.state.questions.push({
          id: 'q_live_2',
          project_id: 'proj_1',
          conversation_id: convId,
          provider: 'claude',
          native_tool: 'AskUserQuestion',
          execution_node: 'local',
          status: 'pending',
          questions: [{ id: 'q', question: 'Confirm port?' }],
          answers: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        mock.emitProjectEvent('proj_1', 'question.created', {
          project_id: 'proj_1',
          conversation_id: convId,
          question_id: 'q_live_2',
        });
      }, 35);
    };

    const t0 = Date.now();
    const chatQRes = await executeOperatorTool(
      'cn_chat_drive',
      {
        action: 'create_and_send',
        project_id: 'proj_1',
        provider: 'codex',
        text: 'Implement feature in worktree',
        use_new_worktree: true,
        wait_mode: 'until_attention_or_done',
        wait_timeout_ms: 15_000,
      },
      client,
    );
    const elapsedQ = Date.now() - t0;
    assert.ok(!chatQRes.isError);
    assert.ok(elapsedQ < 3000, `Expected fast SSE wakeup on question, got ${elapsedQ}ms`);
    const chatQData = JSON.parse((chatQRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(chatQData.wait_outcome, 'awaiting_question');
    assert.equal(chatQData.conversation.agent_profile_id, 'prof_codex');
    assert.match(String(chatQData.conversation.checkout_id), /^wt_for_/);
    assert.equal(chatQData.pending_questions.length, 1);

    const createdConvId = String(chatQData.conversation.id);
    // Answer the live question, then send next message and test turn_finished SSE wakeup!
    await executeOperatorTool(
      'cn_decide',
      {
        kind: 'question',
        project_id: 'proj_1',
        question_id: 'q_live_2',
        answer: 'Use port 43110',
      },
      client,
    );

    mock.state.onSendHook = (convId, turnId) => {
      setTimeout(() => {
        const conv = mock.state.conversations.get(convId)!;
        conv.active_session_id = null;
        conv.status = 'idle';
        const turns = mock.state.turns.get(convId) ?? [];
        const turn = turns.find((item) => item.id === turnId);
        if (turn) {
          turn.status = 'succeeded';
          turn.assistant_text = 'Implemented and verified.';
        }
        mock.emitProjectEvent('proj_1', 'conversation.turn_finished', {
          project_id: 'proj_1',
          conversation_id: convId,
          session_id: `sess_${turnId}`,
          status: 'succeeded',
        });
      }, 35);
    };

    const t1 = Date.now();
    const chatDoneRes = await executeOperatorTool(
      'cn_chat_drive',
      {
        action: 'send',
        conversation_id: createdConvId,
        text: 'Proceed and finish the implementation.',
        wait_mode: 'until_attention_or_done',
        wait_timeout_ms: 15_000,
      },
      client,
    );
    const elapsedDone = Date.now() - t1;
    assert.ok(!chatDoneRes.isError);
    assert.ok(elapsedDone < 3000, `Expected fast SSE wakeup on turn_finished, got ${elapsedDone}ms`);
    const chatDoneData = JSON.parse((chatDoneRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(chatDoneData.wait_outcome, 'turn_finished');
    assert.equal(chatDoneData.latest_turn.assistant_text, 'Implemented and verified.');
    assert.equal(chatDoneData.changes_summary.changed_files, 1);

    // 6. cn_swarm_drive with wait_mode: 'until_attention_or_settled'
    mock.state.onSwarmSendHook = (swarmId) => {
      setTimeout(() => {
        const snap = mock.state.swarms.get(swarmId);
        if (snap && Array.isArray(snap.members)) {
          for (const m of snap.members) {
            (m as { member_state: string }).member_state = 'waiting';
          }
        }
        mock.emitProjectEvent('proj_1', 'swarm.updated', { swarm_id: swarmId });
      }, 35);
    };

    const swarmRes = await executeOperatorTool(
      'cn_swarm_drive',
      {
        action: 'start',
        project_id: 'proj_1',
        prompt: 'Parallelize implementation and review',
        wait_mode: 'until_attention_or_settled',
        wait_timeout_ms: 10_000,
      },
      client,
    );
    assert.ok(!swarmRes.isError);
    const swarmData = JSON.parse((swarmRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(swarmData.wait_outcome, 'settled');

    // 7. cn_verify: browser_screenshot (both Artifact streaming via artifacts.read AND inline base64 -> MCP image block!)
    const screenArtifactRes = await executeOperatorTool(
      'cn_verify',
      {
        action: 'browser_screenshot',
        project_id: 'proj_1',
        browser_id: 'br_1',
      },
      client,
    );
    assert.ok(!screenArtifactRes.isError);
    assert.equal(screenArtifactRes.content.length, 2);
    assert.equal(screenArtifactRes.content[1]?.type, 'image');
    assert.equal(
      (screenArtifactRes.content[1] as { type: 'image'; data: string; mimeType: string }).mimeType,
      'image/png',
    );
    assert.equal(
      (screenArtifactRes.content[1] as { type: 'image'; data: string; mimeType: string }).data,
      TINY_PNG_BASE64,
    );

    const nodeImgRes = await executeOperatorTool(
      'cn_verify',
      {
        action: 'node_tool',
        project_id: 'proj_1',
        tool: 'images_read',
        arguments: { paths: ['preview.png'] },
      },
      client,
    );
    assert.ok(!nodeImgRes.isError);
    assert.equal(nodeImgRes.content.length, 2);
    assert.equal(nodeImgRes.content[1]?.type, 'image');

    // 8. cn_memory_history, cn_rpc_schema, cn_rpc_call (100% escape hatch)
    const memRes = await executeOperatorTool(
      'cn_memory_history',
      { action: 'history_search', query: 'Operator' },
      client,
    );
    assert.ok(!memRes.isError);

    const schemaGroupsRes = await executeOperatorTool('cn_rpc_schema', {}, client);
    assert.ok(!schemaGroupsRes.isError);
    const schemaGroups = JSON.parse(
      (schemaGroupsRes.content[0] as { type: 'text'; text: string }).text,
    );
    assert.equal(schemaGroups.total_procedures, 5);

    const schemaExactRes = await executeOperatorTool(
      'cn_rpc_schema',
      { method: 'projects.open' },
      client,
    );
    assert.ok(!schemaExactRes.isError);
    const schemaExact = JSON.parse(
      (schemaExactRes.content[0] as { type: 'text'; text: string }).text,
    );
    assert.deepEqual(schemaExact.schema.required, ['project_id']);

    const rpcEscapeRes = await executeOperatorTool(
      'cn_rpc_call',
      { method: 'plugins.list', params: {} },
      client,
    );
    assert.ok(!rpcEscapeRes.isError);
    const rpcEscape = JSON.parse(
      (rpcEscapeRes.content[0] as { type: 'text'; text: string }).text,
    );
    assert.equal(rpcEscape.ok, true);
    assert.equal(rpcEscape.data[0].id, 'quota-plugin');
  } finally {
    await mock.close();
  }
});

test('mcp-http handles Streamable HTTP JSON-RPC 2.0 handshake, notifications, tools/list, tools/call, and zero SDK imports', async () => {
  // Verify zero @modelcontextprotocol/sdk or node:sqlite imports in host-imported operator-bridge files
  const nonStdioFiles = [
    'discovery.ts',
    'client.ts',
    'tools.ts',
    'mcp-http.ts',
    'cli.ts',
    'index.ts',
  ];
  for (const filename of nonStdioFiles) {
    const src = await fs.readFile(
      path.join(REPO_ROOT, 'packages/operator-bridge/src', filename),
      'utf8',
    );
    assert.ok(
      !src.includes('@modelcontextprotocol/sdk'),
      `${filename} must not import @modelcontextprotocol/sdk`,
    );
    assert.ok(!src.includes('node:sqlite'), `${filename} must not import node:sqlite`);
  }

  const mock = await startMockCrossnodeServer();
  try {
    const mcpUrl = `${mock.endpoint}/api/v1/operator/mcp`;
    const headers = {
      Authorization: `Bearer ${mock.token}`,
      'Content-Type': 'application/json',
    };

    // GET returns 405 Method Not Allowed; DELETE returns 204
    const getRes = await fetch(mcpUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${mock.token}` },
    });
    assert.equal(getRes.status, 405);

    const delRes = await fetch(mcpUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${mock.token}` },
    });
    assert.equal(delRes.status, 204);

    // 1. initialize
    const initRes = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'grok-bot', version: '1.0.0' },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string } };
    };
    assert.equal(initJson.result.protocolVersion, '2025-03-26');
    assert.equal(initJson.result.serverInfo.name, 'crossnode-operator');
    assert.ok(initJson.result.capabilities.tools);

    // 2. notifications/initialized (no id -> 202 Accepted)
    const notifRes = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    });
    assert.equal(notifRes.status, 202);

    // 3. tools/list
    const listRes = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }),
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    assert.equal(listJson.result.tools.length, listOperatorTools().length);
    assert.equal(listJson.result.tools.length, 11);

    // 4. tools/call
    const callRes = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'cn_verify',
          arguments: {
            action: 'browser_screenshot',
            project_id: 'proj_1',
            browser_id: 'br_inline',
          },
        },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = (await callRes.json()) as {
      result: { content: Array<{ type: string; data?: string }> };
    };
    assert.equal(callJson.result.content.length, 2);
    assert.equal(callJson.result.content[1]?.type, 'image');
    assert.equal(callJson.result.content[1]?.data, TINY_PNG_BASE64);
  } finally {
    await mock.close();
  }
});

test('scripts/cn.ts CLI subcommands and remote bundle crossnode-operator-mcp.mjs (lazy stdio handshake + ASCII/no-sqlite check) pass', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-op-cli-bundle-'));
  const mock = await startMockCrossnodeServer();
  try {
    // 1. In-process & subprocess CLI verification
    const capturedOut: string[] = [];
    const capturedErr: string[] = [];
    const codeOverview = await runOperatorCli(
      ['overview', '--json', '--endpoint', mock.endpoint, '--token', mock.token],
      {
        stdout: (s) => capturedOut.push(s),
        stderr: (s) => capturedErr.push(s),
      },
    );
    assert.equal(codeOverview, 0);
    assert.equal(capturedErr.length, 0);
    const cliOverview = JSON.parse(capturedOut.join('\n'));
    assert.equal(cliOverview.projects[0].id, 'proj_1');

    capturedOut.length = 0;
    const codeRpc = await runOperatorCli(
      ['rpc', 'plugins.list', '{}', '--json', '--endpoint', mock.endpoint, '--token', mock.token],
      {
        stdout: (s) => capturedOut.push(s),
        stderr: (s) => capturedErr.push(s),
      },
    );
    assert.equal(codeRpc, 0);
    assert.equal(JSON.parse(capturedOut.join('\n')).data[0].id, 'quota-plugin');

    capturedOut.length = 0;
    const codeSetup = await runOperatorCli(
      ['grokbot-setup', '--json', '--endpoint', mock.endpoint, '--token', mock.token],
      {
        stdout: (s) => capturedOut.push(s),
        stderr: (s) => capturedErr.push(s),
      },
    );
    assert.equal(codeSetup, 0);
    const setupReport = JSON.parse(capturedOut.join('\n'));
    assert.equal(setupReport.status, 'connected_ready');
    assert.ok(String(setupReport.skill_path).endsWith('skills/crossnode-operator/SKILL.md'));

    // Spawn real `node scripts/cn.ts` subprocess
    const cliSubprocess = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        const child = spawn(
          process.execPath,
          [
            path.join(REPO_ROOT, 'scripts/cn.ts'),
            'tool',
            'cn_inbox',
            '{"project_id":"proj_1"}',
            '--json',
            '--endpoint',
            mock.endpoint,
            '--token',
            mock.token,
          ],
          { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += String(d)));
        child.stderr.on('data', (d) => (err += String(d)));
        child.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
      },
    );
    assert.equal(cliSubprocess.code, 0, cliSubprocess.stderr);
    assert.equal(JSON.parse(cliSubprocess.stdout).total_attention_items, 4);

    // 2. Run `node scripts/build-remote.ts` into an isolated temp directory (NEVER primary dist!)
    const buildOutputDir = path.join(tmpDir, 'build-out');
    const buildRun = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        const child = spawn(
          process.execPath,
          [path.join(REPO_ROOT, 'scripts/build-remote.ts')],
          {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              CROSSNODE_BUILD_OUTPUT: buildOutputDir,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += String(d)));
        child.stderr.on('data', (d) => (err += String(d)));
        child.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
      },
    );
    assert.equal(buildRun.code, 0, buildRun.stderr);

    const remoteDir = path.join(buildOutputDir, 'remote');
    const manifest = JSON.parse(
      await fs.readFile(path.join(remoteDir, 'manifest.json'), 'utf8'),
    ) as {
      artifacts: Array<{ filename: string; sha256: string; bytes: number }>;
    };
    const operatorArtifact = manifest.artifacts.find(
      (a) => a.filename === 'crossnode-operator-mcp.mjs',
    );
    assert.ok(operatorArtifact, 'manifest.json must include crossnode-operator-mcp.mjs');

    const bundlePath = path.join(remoteDir, 'crossnode-operator-mcp.mjs');
    const bundleBytes = await fs.readFile(bundlePath);
    assert.ok(bundleBytes.every((b) => b <= 127), 'Bundle must be 100% ASCII');
    assert.equal(
      createHash('sha256').update(bundleBytes).digest('hex'),
      operatorArtifact.sha256,
    );
    const bundleText = bundleBytes.toString('utf8');
    assert.ok(
      !/\bimport\s*(?:[{*\w][^;\n]*?\bfrom\s*)?['"]node:sqlite['"]/.test(bundleText),
      'Bundle must not statically import node:sqlite',
    );

    // 3. Stdio MCP lazy connection test against built crossnode-operator-mcp.mjs:
    // Start MCP server when Crossnode stateDir has NO discovery files yet!
    const lazyStateDir = path.join(tmpDir, 'lazy-state');
    await fs.mkdir(lazyStateDir, { recursive: true });

    const mcpClient = new Client({ name: 'grok-bot-stdio-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundlePath, '--state-dir', lazyStateDir],
      env: {
        ...(process.env as Record<string, string>),
      },
      stderr: 'pipe',
    });
    transport.stderr?.on('data', () => {});

    try {
      await mcpClient.connect(transport);

      // Even before Crossnode starts (no operator-endpoint.json), tools/list returns all 11 tools!
      const listed = await mcpClient.listTools();
      assert.equal(listed.tools.length, 11);
      assert.ok(listed.tools.some((t) => t.name === 'cn_overview'));
      assert.ok(listed.tools.some((t) => t.name === 'cn_chat_drive'));
      assert.ok(listed.tools.some((t) => t.name === 'cn_rpc_call'));

      // Calling a tool while Crossnode is still closed returns a clean actionable isError result without crashing
      const beforeOpenCall = await mcpClient.callTool({ name: 'cn_overview', arguments: {} });
      assert.equal(beforeOpenCall.isError, true);

      // Now simulate Crossnode starting and publishing operator-endpoint.json + credentials.operator.json!
      const opDir = path.join(lazyStateDir, 'operator');
      await fs.mkdir(opDir, { recursive: true });
      const credsPath = path.join(opDir, 'credentials.operator.json');
      await fs.writeFile(credsPath, JSON.stringify({ token: mock.token }));
      await fs.writeFile(
        path.join(lazyStateDir, 'operator-endpoint.json'),
        JSON.stringify({
          endpoint: mock.endpoint,
          state_dir: lazyStateDir,
          credentials_file: credsPath,
          mcp_http_url: `${mock.endpoint}/api/v1/operator/mcp`,
        }),
      );

      // Without restarting the MCP stdio process, the very next callTool auto-discovers and succeeds!
      const afterOpenCall = await mcpClient.callTool({ name: 'cn_overview', arguments: {} });
      assert.ok(!afterOpenCall.isError);
      const afterOpenContent = afterOpenCall.content as Array<{ type: string; text?: string }>;
      const parsedOverview = JSON.parse(afterOpenContent[0]?.text ?? '{}');
      assert.equal(parsedOverview.projects[0].id, 'proj_1');
    } finally {
      await mcpClient.close();
    }
  } finally {
    await mock.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
