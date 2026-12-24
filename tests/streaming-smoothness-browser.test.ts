import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import {
  parseMarkdown,
  parseMarkdownIncremental,
  type IncrementalMarkdownState,
} from '../packages/workbench/src/lib-markdown.ts';
import {
  flushStreamText,
  nextStreamTextSlice,
} from '../packages/workbench/src/lib-stream-text.ts';
import {
  appendLiveStreamDelta,
  clearLiveStreamOverlay,
  extractLiveTextDelta,
  pauseLiveStreamOverlay,
  reconcileLiveStreamSnapshot,
} from '../packages/workbench/src/lib-live-stream.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';

test('parseMarkdownIncremental matches parseMarkdown across progressive streaming prefixes and preserves settled block identities', () => {
  const fullDocument = [
    '# Streaming Optimization Report',
    '',
    'First paragraph with **bold**, *italic*, `packages/workbench/src/ui-markdown.tsx`, and inline math $x_1 + y_2 = z$.',
    '',
    '## Bullet & Loose List',
    '',
    '- Item one with **strong** text',
    '- Item two with nested content',
    '',
    '  Continuation paragraph in loose list',
    '',
    '> Quoted insight across lines',
    '> second quoted line',
    '',
    '| Metric | Before | After |',
    '| :--- | ---: | ---: |',
    '| Cadence | 8 Hz | 60 Hz |',
    '| Main thread | High | Low |',
    '',
    '```ts',
    'export function greet(name: string) {',
    '  return `Hello, ${name}!`;',
    '}',
    '```',
    '',
    '$$',
    '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
    '$$',
    '',
    '---',
    '',
    'Final concluding paragraph with emoji 🚀 and 中文字符流式输出测试。',
  ].join('\n');

  let state: IncrementalMarkdownState | null = null;
  let preservedCount = 0;
  for (let end = 1; end <= fullDocument.length; end += 7) {
    const prefix = fullDocument.slice(0, end);
    const prevBlocks = state?.blocks ?? [];
    state = parseMarkdownIncremental(state, prefix);
    const expected = parseMarkdown(prefix);
    assert.deepEqual(state.blocks, expected, `AST mismatch at prefix length ${end}`);
    if (prevBlocks.length >= 3 && state.blocks.length >= 3 && prevBlocks[0] === state.blocks[0]) {
      preservedCount++;
    }
  }
  state = parseMarkdownIncremental(state, fullDocument);
  assert.deepEqual(state.blocks, parseMarkdown(fullDocument));
  assert.ok(preservedCount > 20, `Expected settled top-level blocks to retain object identity (got ${preservedCount})`);
});

test('nextStreamTextSlice paces adaptively without splitting UTF-16 surrogate pairs and flushStreamText handles edge cases', () => {
  assert.equal(flushStreamText('hello', 'hello world', false, false, false), true);
  assert.equal(flushStreamText('hello', 'hello world', true, true, false), true);
  assert.equal(flushStreamText('hello', 'hello world', true, false, true), true);
  assert.equal(flushStreamText('', 'hello', true, false, false), true);
  assert.equal(flushStreamText('hello', 'corrected', true, false, false), true);
  assert.equal(flushStreamText('hello', 'hello world', true, false, false), false);

  // Surrogate pair boundary safety: 🚀 is 2 UTF-16 code units (\uD83D\uDE80)
  const target = 'ab🚀cd𠀀efghij';
  let cursor = 1;
  const steps: number[] = [];
  while (cursor < target.length) {
    const next = nextStreamTextSlice(cursor, target, 16.67);
    assert.ok(next > cursor && next <= target.length);
    if (next < target.length) {
      const code = target.charCodeAt(next - 1);
      assert.ok(!(code >= 0xd800 && code <= 0xdbff), `Split surrogate pair at index ${next}`);
    }
    steps.push(next - cursor);
    cursor = next;
  }
  assert.ok(steps.length >= 2, 'smooth reveal progresses across multiple frames');

  // High-throughput catch-up stays responsive for fast 200+ tok/s bursts
  const fastTarget = 'x'.repeat(1000);
  const fastStep = nextStreamTextSlice(100, fastTarget, 16.67) - 100;
  assert.ok(fastStep >= 150, `Expected fast catch-up step for 900-char backlog, got ${fastStep}`);
});

test('progress-only events never invalidate a live reply, even when they arrive late', () => {
  for (const [kind, method] of [['session.preparation',''],['runtime.reused',''],
    ['native.event','crossnode/runtimeProgress'],['native.event','crossnode/runtimeDecision']]) {
    assert.deepEqual(extractLiveTextDelta('s',{session_id:'s',kind,sequence:1,created_at:new Date().toISOString(),
      payload:{native:{method,params:{phase:'waiting_model'},startup_timing:{ms:{bridge:24}}}}}),{kind:'ignore'});
  }
});

test('a subagent reporting its own progress leaves the main reply alone, while the main turn still updates it', () => {
  const kindOf = (native: object) => extractLiveTextDelta('s', { session_id: 's', kind: 'native.event', sequence: 1,
    created_at: new Date().toISOString(), payload: { native } }).kind;
  const command = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: {} }] } };
  assert.equal(kindOf({ method: 'crossnode/subagent', params: { native_id: 'child', status: 'running' } }), 'ignore');
  assert.equal(kindOf({ method: 'crossnode/subagentEvent', params: { native_id: 'child', event: command } }), 'ignore');
  assert.equal(kindOf(command), 'structural');
  assert.equal(kindOf({ method: 'item/completed', params: {} }), 'structural');
  assert.equal(kindOf({ method: 'crossnode/nativeControlState', params: {} }), 'structural');
});

test('projected startup progress does not pause the live overlay or swallow interactive events',()=>{
  const activity=(phase:string)=>extractLiveTextDelta('s',{session_id:'s',kind:'session.activity',
    sequence:1,created_at:new Date().toISOString(),payload:{phase,source:'lifecycle'}});
  for (const phase of ['preparing_bridge','starting_cli','restoring_session','submitting_message','waiting_model'])
    assert.equal(activity(phase).kind,'ignore');
  for (const phase of ['waiting_input','waiting_approval','cancelling']) assert.equal(activity(phase).kind,'structural');
});

test('lib-live-stream extracts multi-provider deltas and reconciles overlapping snapshots without duplication', () => {
  const sid = 'test-live-overlay-session';
  clearLiveStreamOverlay(sid);

  // Antigravity
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 1,
      session_id: sid,
      kind: 'message.delta',
      payload: {
        text: '你好',
        native: {
          method: 'session/update',
          params: {
            sessionId: 'ag-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } },
          },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'delta', text: '你好' },
  );
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 2,
      session_id: sid,
      kind: 'message.delta',
      payload: {
        text: 'replayed',
        native: {
          method: 'session/update',
          crossnode: { replay: true },
          params: {
            sessionId: 'ag-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } },
          },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'ignore' },
  );
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 3,
      session_id: sid,
      kind: 'message.delta',
      payload: {
        native: {
          method: 'session/update',
          params: { sessionId: 'ag-1', update: { sessionUpdate: 'tool_call', toolCallId: 't1' } },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'structural' },
  );

  // Claude
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 4,
      session_id: sid,
      kind: 'stream.event',
      payload: {
        native: {
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'm1', role: 'assistant' } },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'structural' },
  );
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 5,
      session_id: sid,
      kind: 'stream.event',
      payload: {
        native: {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'delta', text: 'Hi' },
  );

  // Codex & DSH
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 6,
      session_id: sid,
      kind: 'message.delta',
      payload: {
        text: 'codex',
        native: { method: 'item/agentMessage/delta', params: { itemId: 'item-1', delta: 'codex' } },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'delta', text: 'codex', messageId: 'codex:item-1' },
  );
  assert.deepEqual(
    extractLiveTextDelta(sid, {
      sequence: 7,
      session_id: sid,
      kind: 'message.delta',
      payload: {
        text: 'dsh',
        native: {
          method: 'crossnode/assistantStream',
          params: { frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'dsh' } } },
        },
      },
      created_at: '2026-11-28T00:00:00Z',
    }),
    { kind: 'delta', text: 'dsh' },
  );

  // Overlapping snapshot reconciliation with repeated identical tokens (" " + " ")
  reconcileLiveStreamSnapshot(sid, 'msg-1', 'Hel');
  assert.equal(appendLiveStreamDelta(sid, 'lo'), true);
  assert.equal(appendLiveStreamDelta(sid, ' '), true);
  assert.equal(appendLiveStreamDelta(sid, ' '), true);
  assert.equal(appendLiveStreamDelta(sid, 'world'), true);
  // Server snapshot catches up through first space only ("Hello "):
  reconcileLiveStreamSnapshot(sid, 'msg-1', 'Hello ');
  // Pause stops further optimistic appends until snapshot resumes
  pauseLiveStreamOverlay(sid);
  assert.equal(appendLiveStreamDelta(sid, '!'), false);
  // Authoritative snapshot with full text reconciles & unpauses
  reconcileLiveStreamSnapshot(sid, 'msg-1', 'Hello  world');
  assert.equal(appendLiveStreamDelta(sid, '!'), true);
  clearLiveStreamOverlay(sid);
});

test('Coordinator Conversations.observe batches live streaming SQLite writes while keeping getTurn immediately coherent', async (t) => {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  const profiles = new AgentProfiles(db);
  profiles.create({
    id: 'prof-1',
    name: 'Antigravity',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
  });
  const conversations = new Conversations(db, sessions, profiles, {
    assertProject() {},
    host() {
      throw new Error('unused');
    },
    async validate() {},
    async issueGrant() {
      throw new Error('unused');
    },
    async abandonGrant() {},
    launch() {
      throw new Error('unused');
    },
  } as any);
  t.after(async () => {
    (sessions as unknown as { live: Map<string, unknown> }).live.delete('turn-1');
    conversations.stopPending();
    await sessions.close();
    db.close();
  });

  const now = '2026-11-28T00:00:00.000Z';
  conversations.create({
    id: 'conv-1',
    project_id: 'proj-1',
    agent_profile_id: 'prof-1',
    expected_profile_revision: 1,
  });
  db.prepare(
    `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
     VALUES('turn-1','proj-1','local','grant-1','antigravity','turn-1','h','{}','running','ag-sess','{}',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,attachments_json,assistant_text,projection_json,status,context_reset,created_at,updated_at,kind)
     VALUES('turn-1','conv-1','turn-1','h','hello','[]','',NULL,'running',0,?,?,'message')`,
  ).run(now, now);

  // Mark session live and register antigravity session start
  (sessions as unknown as { live: Map<string, unknown> }).live.set('turn-1', {
    grant_id: 'grant-1',
    host: { grantLifetime: () => ({ expires_at: null }) },
  });
  conversations.observe('turn-1', 'native.event', {
    native: {
      method: 'crossnode/antigravity',
      params: { sessionId: 'ag-sess', event: 'session_started' },
    },
  });

  const changesStmt = db.prepare('SELECT total_changes() AS n');
  const beforeChanges = Number(changesStmt.get()!.n);

  const tokenCount = 400;
  for (let i = 0; i < tokenCount; i++) {
    const chunk = `tok${i} `;
    conversations.observe('turn-1', 'message.delta', {
      text: chunk,
      native: {
        method: 'session/update',
        params: {
          sessionId: 'ag-sess',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } },
        },
      },
    });
  }

  const duringChanges = Number(changesStmt.get()!.n) - beforeChanges;
  assert.ok(
    duringChanges < 25,
    `Expected batched SQLite writes during 400 live tokens, got ${duringChanges}`,
  );

  // Immediate reader coherence: getTurn flushes live projection synchronously
  const turn = conversations.getTurn('turn-1');
  const expectedText = Array.from({ length: tokenCount }, (_, i) => `tok${i} `).join('');
  assert.equal(turn.assistant_text, expectedText);
});

test('ConversationDetail streams Antigravity SSE deltas directly on a single shared SSE stream without 80ms RPC storms', { timeout: 45000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ConversationDetail } from ${JSON.stringify(source + '/view-sessions.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};

        window.reads = [];
        window.streams = [];
        window.timelineCalls = 0;
        let sequence = 0;
        const time = '2026-11-28T06:00:00.000Z';
        const profile = { id: 'agent', name: 'Antigravity', provider: 'antigravity', revision: 1, node_id: 'local', archived_at: null, model: 'gemini-4-neon' };
        const settings = { work_mode: 'default', authorization: { modes: ['read'], command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [], approval_tools: [], ttl_seconds: 3600 }, disabled_extension_ids: [], timeout_ms: null, auto_renew_grant: true, idle_warning_ms: 900000 };
        const makeTurn = (id, text, status) => {
          const running = status === 'running';
          return {
            id, session_id: id, conversation_id: 'chat', text: 'Prompt ' + id, assistant_text: text,
            attachments: [], input_anchors: [], status, created_at: time, updated_at: time, kind: 'message',
            context_reset: false, error: null, output_truncated: false,
            timing: { accepted_at: time, started_at: time, finished_at: running ? null : time, response_completed_at: running ? null : time, cleanup_pending: false, elapsed_ms: 1000 },
            session: { id, project_id: 'project', provider: 'antigravity', status, native_session_id: 'ag-native', created_at: time, updated_at: time, result: {}, agent_profile: { profile_id: 'agent' }, runtime: {} },
            changes_summary: { additions: 0, deletions: 0, files: [], members: [] },
            assistant_output: {
              version: 1,
              messages: [{ id: 'antigravity:1', text, channel: 'answer', status: running ? 'streaming' : 'complete', basis: 'protocol' }],
              final_message_id: running ? null : 'antigravity:1',
              status: running ? 'streaming' : 'completed',
              truncated: false,
            },
          };
        };
        window.makeTurn = makeTurn;
        window.turnHistory = [
          ...Array.from({ length: 20 }, (_, i) => makeTurn('turn-' + i, 'Historical answer ' + i + '\\n\\nParagraph body.', 'succeeded')),
          makeTurn('S', '开始流式输出：', 'running'),
        ];
        window.active = 'S';
        const chat = () => ({
          id: 'chat', project_id: 'project', agent_profile_id: 'agent', agent_profile: profile, expected_profile_revision: 1,
          title: 'Smooth Streaming', title_source: 'manual', revision: 1, runtime_options: {}, settings,
          created_at: time, updated_at: time, turn_count: window.turnHistory.length, last_session_id: 'S',
          active_session_id: window.active, status: window.active ? 'running' : 'idle', cleanup_pending: false,
          unread: false, attention: 'none', archived: false, deleted: false, forked: false, native_fork_pending: false,
          branch_id: null, branch_count: 0,
        });
        window.fetch = async (url, init = {}) => {
          if (String(url).includes('/session-events?')) {
            let controller;
            const body = new ReadableStream({ start(c) { controller = c; } });
            const sessionId = new URL(String(url), location.origin).searchParams.get('session_id');
            window.streams.push({
              sessionId,
              emit: (kind, payload = {}) => {
                controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ sequence: ++sequence, session_id: sessionId, kind, payload, created_at: time }) + '\\n\\n'));
              },
            });
            init.signal?.addEventListener('abort', () => { try { controller.close(); } catch {} });
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
          }
          const request = JSON.parse(init.body);
          let data = [];
          if (request.method === 'conversations.get') data = chat();
          else if (request.method === 'conversations.messages') {
            const limit = request.params?.limit ?? 100;
            window.reads.push(limit);
            data = structuredClone(window.turnHistory.slice(-limit));
          } else if (request.method === 'conversations.changes_summary') data = { files: [], files_count: 0, additions: 0, deletions: 0 };
          else if (request.method === 'agent_profiles.controls') data = { provider: 'antigravity', permissions: [], functions: { compact: { supported: false }, plan: { supported: false }, goal: { supported: false } } };
          else if (request.method === 'system.capabilities') data = { features: {} };
          else if (request.method === 'agents.models' || request.method === 'agent_profiles.models') data = { models: [] };
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        const project = { id: 'project', name: 'Fixture', root: 'D:/synthetic', open: true };
        window.appState = { projectTick: 0, systemTick: 0, go: () => {}, project, projects: [], route: { project: 'project', view: 'sessions', item: 'chat' } };
        document.documentElement.style.height = '100%';
        document.body.style.height = '100%';
        document.getElementById('root').style.height = '820px';
        createRoot(document.getElementById('root')).render(
          <ConversationDetail project={project} conversationId="chat" managementTick={0} onChanged={() => {}} listToggle={null} />
        );
      `,
    },
    plugins: [
      {
        name: 'fixture-stubs',
        setup(b) {
          b.onLoad({ filter: /(?:view-sessions|ConversationDetail)\.tsx$/ }, async (args) => ({
            contents: (await fs.readFile(args.path, 'utf8')).replaceAll(
              'replyTimelineParts({',
              '(window.timelineCalls++, replyTimelineParts)({',
            ),
            loader: 'tsx',
            resolveDir: path.dirname(args.path),
          }));
          b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;',
            loader: 'js',
          }));
          b.onResolve({ filter: /ui-dashboard\.tsx$/ }, () => ({ path: 'dashboard', namespace: 'fixture-chrome' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture-chrome' }, () => ({
            contents: 'export const SessionDashboard=()=>null;',
            loader: 'js',
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'css', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
    outdir: 'memory',
  });

  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.contents ?? '';
  const server = createServer((request, response) => {
    if (request.url === '/app.js') {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(js);
    } else if (request.url === '/app.css') {
      response.setHeader('Content-Type', 'text/css');
      response.end(css);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end(
        '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>',
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText('开始流式输出：', { exact: false }).waitFor();
  await page.waitForFunction(() => (window as any).streams.some((s: any) => s.sessionId === 'S'));
  await page.waitForTimeout(300);

  // Verify ONLY ONE /session-events SSE connection exists for the live session (shared bus eliminates duplicate turn-steps stream)
  const streamCount = await page.evaluate(
    () => (window as any).streams.filter((s: any) => s.sessionId === 'S').length,
  );
  assert.equal(streamCount, 1, `Expected a single shared /session-events SSE stream, got ${streamCount}`);

  const before = await page.evaluate(() => ({
    reads: (window as any).reads.length,
    timeline: (window as any).timelineCalls,
  }));

  const chunks = [
    '这是一个真实 Antigravity 流式回复测试，',
    '用于验证直推 SSE 增量叠加层与 60fps 平滑推进。\n\n',
    '### 性能指标\n\n',
    '- 消除 80ms 整轮 RPC 轮询风暴\n',
    '- 增量 Markdown 稳定块引用复用\n',
    '- 开放代码块按换行缓存高亮\n\n',
    '```ts\n',
    'export function stream(delta: string) {\n',
    '  const next = delta.trim();\n',
    '  return next.length > 0;\n',
    '}\n',
    '```\n\n',
    '流式输出完成验证标记-END-OK。',
  ];

  let accumulated = '开始流式输出：';
  for (const chunk of chunks) {
    accumulated += chunk;
    await page.evaluate(
      ({ text, full }) => {
        const w = window as any;
        w.turnHistory[w.turnHistory.length - 1] = w.makeTurn('S', full, 'running');
        w.streams
          .filter((s: any) => s.sessionId === 'S')
          .forEach((s: any) =>
            s.emit('message.delta', {
              text,
              native: {
                method: 'session/update',
                params: {
                  sessionId: 'ag-native',
                  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
                },
              },
            }),
          );
      },
      { text: chunk, full: accumulated },
    );
    await page.waitForTimeout(25);
  }

  await page.getByText('流式输出完成验证标记-END-OK。', { exact: false }).waitFor();
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

  const during = await page.evaluate(() => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    const distance = log.scrollHeight - log.scrollTop - log.clientHeight;
    return {
      newReads: (window as any).reads.slice(0),
      timeline: (window as any).timelineCalls,
      scrollDistance: distance,
      streamCount: (window as any).streams.filter((s: any) => s.sessionId === 'S').length,
    };
  });

  const deltaReads = during.newReads.slice(before.reads);
  const deltaTimeline = during.timeline - before.timeline;
  t.diagnostic(JSON.stringify({ streamCount: during.streamCount, deltaReads, deltaTimeline, scrollDistance: during.scrollDistance }));

  assert.equal(during.streamCount, 1, 'still only one shared SSE stream during streaming');
  assert.ok(deltaReads.length <= 2, `Direct SSE delta fast-path avoids 80ms RPC storm (got ${deltaReads.length} reads for ${chunks.length} chunks)`);
  assert.ok(deltaTimeline <= 2, `ConversationDetail timeline avoided per-token recomputation (got ${deltaTimeline})`);
  assert.ok(during.scrollDistance <= 2, `Auto-scroll remained pinned to bottom (distance=${during.scrollDistance}px)`);

  // Settle turn cleanly with zero duplicate text
  await page.evaluate((full) => {
    const w = window as any;
    w.turnHistory[w.turnHistory.length - 1] = w.makeTurn('S', full, 'succeeded');
    w.active = null;
    w.streams.filter((s: any) => s.sessionId === 'S').forEach((s: any) => s.emit('session.succeeded', {}));
  }, accumulated);

  await page.waitForTimeout(150);
  const finalBody = await page.locator('.chat-turn').last().innerText();
  const occurrences = finalBody.split('流式输出完成验证标记-END-OK。').length - 1;
  assert.equal(occurrences, 1, 'Final settled reply contains no duplicated text');
  assert.deepEqual(errors, []);
});
