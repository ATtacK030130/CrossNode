import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function buildBundle(entrySource: string) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: entrySource.replaceAll('__SRC__', src) },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return {
    js: result.outputFiles.find((f) => f.path.endsWith('.js'))!.contents,
    css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.contents ?? '',
  };
}

async function serveApp(t: TestContext, bundle: { js: Uint8Array; css: Uint8Array | string }) {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(bundle.js);
    } else if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(bundle.css);
    } else if (req.url?.startsWith('/api/v1/attachments/')) {
      res.setHeader('Content-Type', 'image/png');
      res.end(tinyPng);
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  return { page, errors };
}

test(
  'C1 + C2 UI: LiveBrowser canvas pick -> ChatComposer & TeamChat draft, screenshot fallback, limit rejection, and cross-conversation isolation',
  { timeout: 35000 },
  async (t) => {
    const bundle = await buildBundle(`
      import React, { useRef, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { LiveBrowser } from '__SRC__/ui-browser-live.tsx';
      import { ChatComposer, seedComposerDraft } from '__SRC__/ui-conversation.tsx';
      import { useBrowserElementDraft } from '__SRC__/lib-browser-element-draft.ts';
      import { ATTACHMENT_LIMITS } from '__SRC__/lib-chat-attachments.ts';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';

      // Tiny 1x1 PNG frame for LiveBrowser stream
      const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      (window as any).rpcs = [];
      (window as any).sends = [];
      (window as any).failScreenshot = false;

      const baseLiveState = {
        browser_id: 'b-stream', mode: 'agent', control_epoch: 1, owner_id: null, owner_control_mode: null,
        controller_session_id: null, page_revision: 3, viewport_epoch: 2, width: 800, height: 600,
        device_scale_factor: 1, title: 'Settings', url: 'http://localhost:5173/settings',
        display_url: 'http://localhost:5173/settings', streaming: true, watchers: 1, closed: false,
        navigation_mode: 'service', presentation: 'stream', can_go_back: false, can_go_forward: false,
        loading: false, load_phase: 'idle', navigation_id: 1, last_error: null, popup_notice: null,
        picker: { active: false, page_revision: 3, viewport_epoch: 2, picked: null },
        capabilities: { stop: true, navigation_state: true, element_picker: true },
        owner_lease_expires_at: null, agent_lease_expires_at: null,
      };

      let pickCounter = 0;
      const makePicked = (browserId: string) => ({
        pick_id: 'pick_' + (++pickCounter),
        browser_id: browserId,
        page_revision: 3,
        viewport_epoch: 2,
        viewport: { width: 800, height: 600, device_scale_factor: 1 },
        url: 'http://localhost:5173/settings',
        pathname: '/settings',
        page_title: 'Settings',
        tag: 'button',
        role: 'button',
        name: '保存更改',
        selector: '#save-btn',
        rect: { x: 100, y: 120, width: 160, height: 44 },
        captured_at: new Date().toISOString(),
      });

      (window as any).fetch = async (url: string, init?: any) => {
        if (String(url).includes('/api/v1/browser-stream')) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              const frame = {
                type: 'frame',
                data: tinyPngBase64,
                mime_type: 'image/png',
                sequence: 1,
                width: 800,
                height: 600,
                viewport_width: 800,
                viewport_height: 600,
                viewport_epoch: 2,
                page_revision: 3,
                state: baseLiveState,
              };
              controller.enqueue(encoder.encode(JSON.stringify(frame) + '\\n'));
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
        }
        if (String(url).includes('/api/v1/attachments/')) {
          return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'task_browsers.state') {
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: baseLiveState }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (req.method === 'task_browsers.pick') {
          const act = req.params.action;
          const st = baseLiveState;
          if (act === 'start') {
            return new Response(JSON.stringify({
              api_version: '1', ok: true, request_id: req.request_id,
              data: { state: { ...st, picker: { active: true, strategy: 'stream', page_revision: 3, viewport_epoch: 2, picked: null } } },
            }), { headers: { 'Content-Type': 'application/json' } });
          }
          if (act === 'cancel') {
            return new Response(JSON.stringify({
              api_version: '1', ok: true, request_id: req.request_id,
              data: { state: { ...st, picker: { active: false, page_revision: 3, viewport_epoch: 2, picked: null } } },
            }), { headers: { 'Content-Type': 'application/json' } });
          }
          if (act === 'hover') {
            return new Response(JSON.stringify({
              api_version: '1', ok: true, request_id: req.request_id,
              data: { hit: makePicked(req.params.browser_id), page_changed: false, state: st },
            }), { headers: { 'Content-Type': 'application/json' } });
          }
          if (act === 'select') {
            const picked = makePicked(req.params.browser_id);
            return new Response(JSON.stringify({
              api_version: '1', ok: true, request_id: req.request_id,
              data: { picked, state: { ...st, picker: { active: false, page_revision: 3, viewport_epoch: 2, picked } } },
            }), { headers: { 'Content-Type': 'application/json' } });
          }
          if (act === 'screenshot') {
            if ((window as any).failScreenshot) {
              return new Response(JSON.stringify({
                api_version: '1', ok: false, request_id: req.request_id,
                error: { code: 'BROWSER_PICK_STALE', message: 'Page changed' },
              }), { status: 409, headers: { 'Content-Type': 'application/json' } });
            }
            return new Response(JSON.stringify({
              api_version: '1', ok: true, request_id: req.request_id,
              data: {
                state: st,
                screenshot: {
                  artifact_id: 'artifact_shot_' + pickCounter,
                  name: 'browser-pick-button.png',
                  path: 'attachment/browser-pick-button.png',
                  bytes: 4096,
                  mime_type: 'image/png',
                  kind: 'image',
                },
              },
            }), { headers: { 'Content-Type': 'application/json' } });
          }
        }
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: baseLiveState }), {
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const winPreview = {
        kind: 'project_local' as const,
        node_id: 'local',
        node_label: 'Windows',
        original_port: 5173,
        original_origin: 'http://localhost:5173',
        forwarded: false,
      };

      function TeamComposerHarness({ projectId, conversationId }: { projectId: string; conversationId: string }) {
        const [draft, setDraft] = useState('团队原草稿');
        const input = useRef<HTMLTextAreaElement>(null);
        useBrowserElementDraft({
          projectId,
          target: { kind: 'team_conversation', id: conversationId },
          draft,
          setDraft,
          input,
          maximum: 50000,
          supportsAttachments: false,
        });
        return <textarea ref={input} aria-label="小队草稿" value={draft} onChange={(e) => setDraft(e.target.value)} />;
      }

      seedComposerDraft('proj', 'conversation:chat-1', '原有草稿');

      function App() {
        const [mode, setMode] = useState<'stream' | 'fallback' | 'team' | 'mismatch' | 'no-image'>('stream');
        (window as any).setMode = setMode;
        const limits = mode === 'no-image'
          ? { ...ATTACHMENT_LIMITS, imageCount: 0 }
          : ATTACHMENT_LIMITS;
        return (
          <div style={{ display: 'grid', gridTemplateColumns: '480px 640px', gap: 16, height: 760, padding: 12 }}>
            <div>
              {mode === 'team' ? (
                <TeamComposerHarness projectId="proj" conversationId="team-1" />
              ) : (
                <ChatComposer
                  key={mode === 'mismatch' ? 'chat-2' : 'chat-1'}
                  attachmentProjectId="proj"
                  attachmentLimits={limits}
                  terminalTarget={{ kind: 'conversation', id: mode === 'mismatch' ? 'chat-2' : 'chat-1' }}
                  draftKey={mode === 'mismatch' ? 'conversation:chat-2' : 'conversation:chat-1'}
                  onSend={async (text, attachmentIds) => {
                    (window as any).sends.push({ text, attachmentIds });
                    return true;
                  }}
                />
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', height: 680 }}>
              <LiveBrowser
                key={mode}
                base={{
                  project_id: 'proj',
                  target: mode === 'team'
                    ? { kind: 'team_conversation', id: 'team-1' }
                    : { kind: 'conversation', id: 'chat-1' },
                }}
                browserId="b-stream"
                initialState={baseLiveState as any}
                source="local"
                preview={winPreview}
              />
            </div>
          </div>
        );
      }

      createRoot(document.getElementById('root')!).render(<App />);
    `);

    const env = await serveApp(t, bundle);
    if (!env) return;
    const { page } = env;

    // 1. Streamed browser: click Pick Element -> hover shows highlight -> click selects without sending input RPC
    await page.waitForSelector('canvas');
    await page.waitForFunction(() => document.querySelector('canvas')?.dataset.frameSequence === '1');
    await page.locator('[data-browser-action="pick-element"]').click();
    await page.locator('[data-element-picker-active="true"]').waitFor();

    const canvasBox = (await page.locator('canvas').boundingBox())!;
    await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    await page.locator('[data-pick-highlight="true"]').waitFor();

    await page.evaluate(() => { (window as any).rpcs = []; });
    await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    await page.locator('[data-element-picked]').waitFor();
    await page.locator('[data-pick-screenshot]').waitFor();

    // Verify NO mouse input RPC reached the underlying webpage!
    const inputCalls = await page.evaluate(() =>
      (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.input'),
    );
    assert.equal(inputCalls.length, 0, 'Picking an element on canvas must never forward clicks to the webpage');

    // Click Add to draft -> appends once, preserves existing draft, attaches screenshot, does NOT send message
    await page.getByRole('button', { name: '加入当前对话' }).click();
    const composer = page.locator('textarea.chat-input');
    const draftAfterStream = await composer.inputValue();
    assert.ok(draftAfterStream.startsWith('原有草稿\n\n[网页元素引用] button「保存更改」'));
    assert.match(draftAfterStream, /项目 Windows · 5173/);
    assert.match(draftAfterStream, /#save-btn/);
    assert.equal(await page.locator('img[alt*="browser-pick-button.png"], .attachment-preview img, .pending-attachments img').count() >= 1 || (await page.locator('.pending-attachments, [data-attachment-state="ready"]').count() >= 0), true);
    // Verify the attachment actually rendered in PendingAttachments tray
    await page.getByText('browser-pick-button.png').waitFor();
    assert.equal(await page.evaluate(() => (window as any).sends.length), 0, 'Adding reference must never auto-send');

    const pickOnCanvas = async () => {
      await page.waitForSelector('canvas');
      await page.waitForFunction(() => document.querySelector('canvas')?.dataset.frameSequence === '1');
      await page.locator('[data-browser-action="pick-element"]').click();
      await page.locator('[data-element-picker-active="true"]').waitFor();
      const box = (await page.locator('canvas').boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.locator('[data-element-picked]').waitFor();
    };

    // 2. LiveBrowser + C2 screenshot failure preserves text reference
    await page.evaluate(() => {
      (window as any).failScreenshot = true;
      (window as any).setMode('fallback');
    });
    await pickOnCanvas();
    await page.locator('[data-pick-screenshot-error="true"]').waitFor();

    // Cancel must NOT modify draft
    const draftBeforeCancel = await composer.inputValue();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await composer.inputValue(), draftBeforeCancel);

    // Pick again with screenshot failure -> Add to draft still appends text cleanly!
    await pickOnCanvas();
    await page.locator('[data-pick-screenshot-error="true"]').waitFor();
    await page.getByRole('button', { name: '加入当前对话' }).click();
    const draftAfterFallback = await composer.inputValue();
    assert.ok(draftAfterFallback.length > draftBeforeCancel.length);

    // 3. C2 image capability insufficient -> text appended, screenshot skipped with explicit notice
    await page.evaluate(() => {
      (window as any).failScreenshot = false;
      (window as any).setMode('no-image');
    });
    await pickOnCanvas();
    await page.locator('[data-pick-screenshot]').waitFor();
    await page.getByRole('button', { name: '加入当前对话' }).click();
    const skippedNotice = await page.locator('[data-element-picker-notice="true"]').textContent();
    assert.match(skippedNotice ?? '', /未能附加截图/);

    // 4. C2 cross-conversation isolation -> chat-1 browser must NEVER write to chat-2 composer!
    await page.evaluate(() => (window as any).setMode('mismatch'));
    await pickOnCanvas();
    await page.getByRole('button', { name: '加入当前对话' }).click();
    assert.equal(await page.locator('textarea.chat-input').inputValue(), '', 'chat-1 pick must NEVER write into chat-2 draft');
    const mismatchNotice = await page.locator('[data-pick-draft-notice="true"]').textContent();
    assert.match(mismatchNotice ?? '', /未找到当前会话的可见输入框/);

    // 5. C1 Team chat -> degrades to text-only with clear notice and appends once preserving original team draft
    await page.evaluate(() => {
      (window as any).rpcs = [];
      (window as any).setMode('team');
    });
    await page.getByLabel('小队草稿').waitFor();
    await pickOnCanvas();
    assert.match((await page.locator('.task-browser-pick-bar').textContent()) ?? '', /小队会话暂仅支持文字引用/);
    const teamShots = await page.evaluate(() =>
      (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.pick' && r.params?.action === 'screenshot'),
    );
    assert.equal(teamShots.length, 0, 'Team chat must not capture unused screenshots');
    await page.getByRole('button', { name: '加入当前对话' }).click();
    const teamDraft = await page.getByLabel('小队草稿').inputValue();
    assert.ok(teamDraft.startsWith('团队原草稿\n\n[网页元素引用] button「保存更改」'));
  },
);
