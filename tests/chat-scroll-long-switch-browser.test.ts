import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

// Regression test for Issue #58:
// Switching back to a long cached conversation with mixed short (<240px) and tall (>800px)
// turns under `content-visibility: auto` must stay pinned at the bottom without popping the
// jump-to-bottom button, while genuine user upward scrolling must still detach immediately.
test('switching back to a long cached conversation stays pinned at bottom and real user scroll still detaches', { timeout: 45000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ConversationDetail } from ${JSON.stringify(source + '/sessions/ConversationDetail.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        const time = '2026-12-27T00:00:00.000Z';
        const profile = { id: 'agent', name: 'Test Agent', provider: 'claude', revision: 1, node_id: 'local', archived_at: null, model: 'synthetic' };
        const settings = {
          work_mode: 'default',
          authorization: { modes: ['read'], command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [], approval_tools: [], ttl_seconds: 3600 },
          disabled_extension_ids: [],
          timeout_ms: null,
          auto_renew_grant: true,
          idle_warning_ms: 900000,
        };
        const tallBlock = Array.from({ length: 24 }, (_, k) => 'Line ' + k + ' — long detailed reply paragraph with enough text to wrap and exceed 240px intrinsic estimate.').join('\\n\\n');
        const makeTurn = (convId, idx, tall) => {
          const id = convId + '-turn-' + idx;
          const text = tall ? ('Turn ' + idx + '\\n\\n' + tallBlock) : ('Short ' + idx);
          return {
            id,
            session_id: id,
            conversation_id: convId,
            text: tall ? ('Prompt ' + idx + ' details') : ('Hi ' + idx),
            assistant_text: text,
            attachments: [],
            input_anchors: [],
            status: 'succeeded',
            created_at: time,
            updated_at: time,
            kind: 'message',
            context_reset: false,
            error: null,
            output_truncated: false,
            timing: { accepted_at: time, started_at: time, finished_at: time, response_completed_at: time, cleanup_pending: false, elapsed_ms: 100 },
            session: { id, project_id: 'project', provider: 'claude', status: 'succeeded', native_session_id: 'native', created_at: time, updated_at: time, result: {}, agent_profile: { profile_id: 'agent' }, runtime: {} },
            assistant_output: { version: 1, messages: [{ id: id + '-msg', text, channel: 'answer', status: 'complete', basis: 'protocol' }], final_message_id: id + '-msg', status: 'completed', truncated: false },
          };
        };

        // Mix short turns (<120px, well below 240px intrinsic estimate) right above tall turns (>900px)
        // near the end of a 60-turn history to exercise content-visibility expansion + anchor drift.
        const longTurns = Array.from({ length: 60 }, (_, i) => {
          const isShortAboveTail = i >= 50 && i <= 56;
          const isTall = !isShortAboveTail && (i >= 57 || i % 3 === 0);
          return makeTurn('long', i, isTall);
        });
        const shortTurns = [makeTurn('short', 0, false), makeTurn('short', 1, false)];
        const turnsByChat = { long: longTurns, short: shortTurns };

        const makeChat = (id) => ({
          id,
          project_id: 'project',
          agent_profile_id: 'agent',
          agent_profile: profile,
          expected_profile_revision: 1,
          title: id === 'long' ? 'Long Conversation' : 'Short Conversation',
          title_source: 'manual',
          revision: 1,
          runtime_options: {},
          settings,
          created_at: time,
          updated_at: time,
          turn_count: turnsByChat[id].length,
          last_session_id: turnsByChat[id].at(-1).id,
          active_session_id: null,
          status: 'idle',
          cleanup_pending: false,
          unread: false,
          attention: 'none',
          archived: false,
          deleted: false,
          forked: false,
          native_fork_pending: false,
          branch_id: null,
          branch_count: 0,
        });

        window.failQuestions = false;
        window.fetch = async (url, init = {}) => {
          if (String(url).includes('/session-events?') || String(url).includes('/events')) {
            const body = new ReadableStream({ start() {} });
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
          }
          const request = JSON.parse(init.body || '{}');
          if (request.method === 'questions.list' && window.failQuestions) {
            return new Response(JSON.stringify({ api_version: '1', ok: false, request_id: request.request_id, error: { code: 'INTERNAL', message: 'Synthetic trailing error note' } }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          let data = [];
          if (request.method === 'conversations.get') data = makeChat(request.params?.conversation_id || 'long');
          else if (request.method === 'conversations.messages') {
            const id = request.params?.conversation_id || 'long';
            const limit = request.params?.limit ?? 100;
            data = structuredClone(turnsByChat[id].slice(-limit));
          }
          else if (request.method === 'conversations.changes_summary') data = { files: [], files_count: 0, additions: 0, deletions: 0 };
          else if (request.method === 'agent_profiles.controls') data = { provider: 'claude', permissions: [], functions: { compact: { supported: false }, plan: { supported: false }, goal: { supported: false } } };
          else if (request.method === 'system.capabilities') data = { features: {} };
          else if (request.method === 'agents.models' || request.method === 'agent_profiles.models') data = { models: [], effort_levels: [] };
          else if (request.method === 'conversations.swarm_status') data = { active: false };
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };

        const project = { id: 'project', name: 'work', node_id: 'local', root: 'C:/fixture', open: true };
        window.appState = {
          project,
          projects: [project],
          route: { project: 'project', view: 'sessions', item: 'long' },
          projectTick: 0,
          systemTick: 0,
          go() {},
          openContextMenu() {},
          toast() {},
          confirm: async () => true,
        };

        function Harness() {
          const [activeId, setActiveId] = useState('long');
          window.switchChat = (id) => setActiveId(id);
          return (
            <div style={{ height: '100vh', width: '100vw', display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', overflow: 'hidden' }}>
              <ConversationDetail
                key={project.id + ':' + activeId}
                profiles={[profile]}
                project={project}
                conversationId={activeId}
                managementTick={0}
                onChanged={() => {}}
                listToggle={null}
              />
            </div>
          );
        }

        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    plugins: [
      {
        name: 'scroll-switch-fixture',
        setup(b) {
          b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'shell', namespace: 'fixture-shell' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture-shell' }, () => ({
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
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: {
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.svg': 'empty',
      '.mp4': 'empty',
      '.woff': 'empty',
      '.woff2': 'empty',
    },
  });

  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.contents ?? '';
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(js);
      return;
    }
    if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(css);
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><head><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText('Turn 59', { exact: false }).waitFor();
  await page.waitForTimeout(250);

  // Switch away to short conversation, enable a trailing ErrorNote in [role="log"], then switch back
  // to the cached long conversation repeatedly to test Issue #58 + :has(~ .chat-turn) exemption.
  await page.evaluate(() => {
    (window as any).failQuestions = true;
    (window as any).switchChat('short');
  });
  await page.getByText('Short 1', { exact: true }).waitFor();
  await page.waitForTimeout(100);

  for (let round = 0; round < 3; round++) {
    await page.evaluate(() => (window as any).switchChat('long'));
    await page.getByText('Turn 59', { exact: false }).waitFor();
    await page.waitForTimeout(300);

    const state = await page.evaluate(() => {
      const log = document.querySelector<HTMLElement>('.chat-log');
      const turns = [...document.querySelectorAll<HTMLElement>("[role='log'] > .chat-turn")];
      const firstTurn = turns[0];
      const lastTurn = turns.at(-1);
      const jump = document.querySelector('.chat-jump');
      const errorNote = document.querySelector("[role='log'] > .error-note, [role='log'] > .notice");
      return {
        scrollTop: log?.scrollTop ?? -1,
        scrollHeight: log?.scrollHeight ?? 0,
        clientHeight: log?.clientHeight ?? 0,
        distance: log ? log.scrollHeight - log.scrollTop - log.clientHeight : -1,
        pinnedAttr: log?.dataset.pinned,
        overflowAnchor: log ? getComputedStyle(log).overflowAnchor : null,
        jumpVisible: !!jump,
        turnCount: turns.length,
        hasTrailingSibling: !!errorNote && lastTurn?.nextElementSibling !== null,
        firstTurnCV: firstTurn ? getComputedStyle(firstTurn).contentVisibility : null,
        lastTurnCV: lastTurn ? getComputedStyle(lastTurn).contentVisibility : null,
      };
    });

    assert.equal(state.turnCount, 40, `round ${round}: latest page of 40 turns rendered`);
    assert.equal(state.hasTrailingSibling, true, `round ${round}: trailing ErrorNote sibling present inside [role="log"]`);
    assert.ok(state.scrollHeight > state.clientHeight * 5, `round ${round}: transcript is genuinely tall`);
    assert.ok(state.distance <= 2, `round ${round}: stayed pinned at bottom (distance=${state.distance}, scrollTop=${state.scrollTop}, scrollHeight=${state.scrollHeight})`);
    assert.equal(state.jumpVisible, false, `round ${round}: jump-to-bottom button must not appear`);
    assert.equal(state.pinnedAttr, '1', `round ${round}: data-pinned should remain 1`);
    assert.equal(state.overflowAnchor, 'none', `round ${round}: pinned log disables top-edge scroll anchoring`);
    assert.equal(state.firstTurnCV, 'auto', `round ${round}: historical turns keep content-visibility: auto`);
    assert.equal(state.lastTurnCV, 'visible', `round ${round}: latest turn stays eager even with trailing sibling=${state.hasTrailingSibling}`);

    if (round < 2) {
      await page.evaluate(() => (window as any).switchChat('short'));
      await page.getByText('Short 1', { exact: true }).waitFor();
      await page.waitForTimeout(80);
    }
  }

  // Bidirectional test: genuine user wheel-up must detach immediately, re-enable overflow-anchor: auto,
  // stay detached even when content below grows, and surface the jump-to-bottom button.
  const box = await page.locator('.chat-log').boundingBox();
  assert.ok(box, 'chat-log has layout box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(200);

  const afterWheelUp = await page.evaluate(() => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    return {
      scrollTop: log.scrollTop,
      distance: log.scrollHeight - log.scrollTop - log.clientHeight,
      pinnedAttr: log.dataset.pinned,
      overflowAnchor: getComputedStyle(log).overflowAnchor,
      jumpVisible: !!document.querySelector('.chat-jump'),
    };
  });
  assert.ok(afterWheelUp.distance > 240, `wheel up moved away from bottom (distance=${afterWheelUp.distance})`);
  assert.equal(afterWheelUp.pinnedAttr, '0', 'wheel up detached stayAtBottom');
  assert.equal(afterWheelUp.overflowAnchor, 'auto', 'detached reader regains overflow-anchor: auto');
  assert.equal(afterWheelUp.jumpVisible, true, 'jump-to-bottom button appears once scrolled >240px up');

  // A focus change (e.g. Shift+Tab from outside the log) can scroll without a wheel or
  // key event in the log. Test both a smooth jump and an instant ResizeObserver pin.
  const focusEarlier = (during: 'jump' | 'resize') => page.evaluate(async (during) => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    const target = log.querySelector<HTMLElement>('[data-turn-id="long-turn-59"] .msg-user')!;
    target.tabIndex = -1;
    if (during === 'jump') {
      document.querySelector<HTMLElement>('.chat-jump')!.click();
    } else {
      // Run after the log's own observer has pinned, before its queued scroll event.
      await new Promise<void>((resolve) => {
        const observer = new ResizeObserver(() => { observer.disconnect(); resolve(); });
        observer.observe(log.firstElementChild!);
        log.querySelector<HTMLElement>('[role="log"]')!.style.paddingBottom = '120px';
      });
    }
    const before = log.scrollTop;
    target.focus();
    const focused = log.scrollTop;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { before, focused, settled: log.scrollTop, pinned: log.dataset.pinned };
  }, during);
  const interrupted = await focusEarlier('jump');
  assert.ok(interrupted.focused < interrupted.before, 'focus moved up during a smooth jump');
  assert.equal(interrupted.pinned, '0');
  assert.equal(interrupted.settled, interrupted.focused, 'scrollend does not pull focus back to the bottom');

  // Growing the tail while detached must leave the reader in place.
  const detached = await page.evaluate(async () => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    const height = log.scrollHeight;
    log.querySelector<HTMLElement>('[role="log"]')!.style.paddingBottom = '64px';
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { growth: log.scrollHeight - height, top: log.scrollTop, pinned: log.dataset.pinned };
  });
  assert.ok(detached.growth > 0);
  assert.equal(detached.pinned, '0');
  assert.equal(detached.top, interrupted.focused);

  // Clicking the jump-to-bottom button returns to the bottom and re-pins.
  await page.locator('.chat-jump').click();
  await page.waitForFunction(() => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    return log.scrollHeight - log.scrollTop - log.clientHeight <= 1;
  });
  const afterJump = await page.evaluate(() => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    return {
      distance: log.scrollHeight - log.scrollTop - log.clientHeight,
      pinnedAttr: log.dataset.pinned,
      jumpVisible: !!document.querySelector('.chat-jump'),
    };
  });
  assert.ok(afterJump.distance <= 2, `jump button returned to bottom (distance=${afterJump.distance})`);
  assert.equal(afterJump.pinnedAttr, '1', 'jump button re-pinned stayAtBottom');
  assert.equal(afterJump.jumpVisible, false, 'jump button hides at bottom');

  // Focusing an already visible control must not detach. Maximized-away split panes
  // use visibility:hidden and retain their layout while new output arrives.
  const restored = await page.evaluate(async () => {
    const log = document.querySelector<HTMLElement>('.chat-log')!;
    const note = log.querySelector<HTMLElement>("[role='log'] > .error-note, [role='log'] > .notice")!;
    note.tabIndex = -1;
    note.focus();
    const before = log.scrollTop;
    log.style.visibility = 'hidden';
    log.querySelector<HTMLElement>('[role="log"]')!.style.paddingBottom = '96px';
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    log.style.visibility = '';
    return { before, top: log.scrollTop, distance: log.scrollHeight - log.scrollTop - log.clientHeight, pinned: log.dataset.pinned };
  });
  assert.equal(restored.pinned, '1');
  assert.ok(restored.top > restored.before && restored.distance <= 2, 'hidden pane kept following growth');

  const revealed = await focusEarlier('resize');
  assert.ok(revealed.before > restored.top, 'content growth issued an instant pin');
  assert.ok(revealed.focused < revealed.before);
  assert.equal(revealed.pinned, '0');
  assert.equal(revealed.settled, revealed.focused, 'pending pin does not swallow focus navigation');
  assert.deepEqual(errors, []);
});
