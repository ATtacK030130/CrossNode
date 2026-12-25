import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const PROVIDERS = ['claude', 'codex', 'antigravity', 'zcode', 'dsh', 'minimax', 'grok', 'pi', 'unheard-of'];

/** The real shell and sidebar; the chat pane is a stand-in around the real live row. */
test('The conversation list shows each running agent in its own glyph, in the shape of what it does', { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const first = ['styles.css', 'styles-theme.css'];
  const styles = [...first, ...readdirSync(src).filter((name) => /^styles.*\.css$/.test(name) && !first.includes(name)).sort()];
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
      ${styles.map((name) => `import ${JSON.stringify(src + '/' + name)};`).join('\n')}
      const time = (min) => new Date(Date.now() - min * 60000).toISOString();
      const profile = (provider) => ({ id: provider, name: provider, provider, node_id: 'local', archived_at: null });
      const projects = [['a', 'Alpha'], ['b', 'Beta']].map(([id, name], index) => ({ id, name, root: 'D:/' + name, node_id: 'local', open: true, created_at: time(9000 - index) }));
      const conv = (project_id, provider, id, extra = {}) => ({ id: 'chat-' + id, project_id, title: 'Chat of ' + provider, title_source: 'manual', revision: 1,
        agent_profile_id: provider, agent_profile: profile(provider), created_at: time(9), updated_at: time(4), last_activity_at: time(4),
        turn_count: 3, active_session_id: 'turn-' + id, last_session_id: 'turn-' + id, response_completed_at: null, cleanup_pending: false,
        unread: false, attention: 'none', archived: false, deleted: false, pinned_at: null, status: 'running', settings: {}, runtime_options: {}, checkout_id: 'primary', ...extra });
      const providers = ${JSON.stringify(PROVIDERS)};
      const db = [conv('a', 'claude', 'open'), conv('a', 'claude', 'done', { response_completed_at: time(1), cleanup_pending: true }),
        conv('a', 'claude', 'idle', { active_session_id: null, response_completed_at: time(1), status: 'idle' }),
        ...providers.map((provider) => conv(provider === 'claude' || provider === 'codex' ? 'a' : 'b', provider, provider))];
      window.host = { known: true, phase: 'running_command', asked: [] };
      const handlers = {
        'projects.list': () => projects,
        'system.preferences.get': () => ({ locale: 'zh-CN', notify_mode: 'background', last_project_id: 'a', theme: 'light' }),
        'conversations.list': (p) => db.filter((item) => item.project_id === p.project_id),
        'conversations.list_pinned': () => [],
        'conversations.get': (p) => db.find((item) => item.id === p.conversation_id),
        'conversations.unread_counts': () => [],
        'conversations.activity': (p) => { window.host.asked.push(p.session_ids); return p.session_ids.map((session_id) => ({ session_id, phase: window.host.phase, tool: null })); },
        'trash.count': () => ({ archived: 0, deleted: 0 }),
        'agent_profiles.list': () => providers.map(profile),
        'agent_models.catalogue': () => ({ items: [] }),
        'character_animations.catalogue': () => ({ packs: [], pack_versions: [], media: [], bindings: [] }),
        'pending.summary': () => ({ projects: [] }),
        'background_tasks.list': () => ({ tasks: [] }),
        'system.info': () => ({ version: '0', features: {} }),
        'system.capabilities': () => ({ version: '0', features: {} }),
      };
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('events')) return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } });
        const req = JSON.parse(init?.body ? String(init.body) : '{}');
        if (req.method === 'conversations.activity' && !window.host.known) {
          window.host.asked.push(req.params.session_ids);
          return new Response(JSON.stringify({ api_version: '1', ok: false, request_id: req.request_id, error: { code: 'INVALID_REQUEST', message: 'Unknown method', outcome: 'rejected' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        const handler = handlers[req.method];
        const data = handler ? handler(req.params ?? {}) : /\\.(list|messages|interjections|events)$/.test(req.method ?? '') ? [] : { files: [], items: [] };
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
      };
      window.host.known = !location.search.includes('old');
      localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ a: true, b: true }));
      if (!location.hash) location.hash = '#/p/a/sessions/chat-open';
      createRoot(document.getElementById('root')).render(<App />);
    ` },
    plugins: [{ name: 'stand-in', setup(builder) {
      builder.onLoad({ filter: /ConversationDetail\.tsx$/ }, () => ({ loader: 'tsx', resolveDir: src + '/sessions', contents: `
        import { useEffect, useState } from 'react';
        import { TurnWork } from '../ui-turn-work.tsx';
        export function ConversationDetail({ conversationId }) {
          const [phase, setPhase] = useState('editing');
          useEffect(() => { window.transcript = setPhase; }, []);
          return <section className="panel chat-pane"><div className="turn-timeline" style={{ padding: 40 }}>{conversationId === 'chat-open' ? <TurnWork blockId="w" provider="claude" projectId="a" steps={[]}
            live={phase ? { provider: 'claude', seed: 'turn-open', activity: { phase } } : null} open={false} onToggle={() => {}} /> : null}</div></section>;
        }` }));
    } }],
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.webm': 'empty', '.svg': 'empty', '.gif': 'empty', '.woff': 'empty', '.woff2': 'empty' },
    bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'error',
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(async () => {
    await browser.close();
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const slot = (id: string, state = '') => page.locator(`[data-row-id="chat-${id}"] .cs-slot${state}`);
  const mark = (id: string) => slot(id).locator('.claude-mark').getAttribute('data-state');
  const tell = (phase: string | null) => page.evaluate((value) => (window as any).transcript(value), phase);
  const asked = () => page.evaluate(() => (window as any).host.asked as string[][]);

  await page.goto(base);
  // Every agent, in both kinds of folder, shows its own glyph; and it fits the slot.
  for (const id of PROVIDERS) {
    await slot(id, '[data-state="working"][data-work="run"]').waitFor();
    assert.equal(await slot(id).getAttribute('aria-label'), '正在执行操作');
    const { icon, box, provider, drawn } = await slot(id).evaluate((node) => {
      const live = node.querySelector('.live-icon')!, rect = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height }; };
      return { icon: rect(live), box: rect(node), provider: live.getAttribute('data-provider'), drawn: live.childElementCount };
    });
    assert.equal(provider, id);
    assert.equal(drawn, 1);
    assert.ok(icon.width > 0 && icon.width <= box.width && icon.height <= box.height, `${id}: ${icon.width}x${icon.height} in ${box.width}x${box.height}`);
    assert.ok(Math.abs(icon.x - box.x) <= 0.5 && Math.abs(icon.y - box.y) <= 0.5, `${id} is centred`);
  }
  assert.equal(await mark('claude'), 'run');
  assert.equal(await slot('idle').count(), 0);
  assert.equal(await slot('done').getAttribute('data-state'), 'finishing');
  assert.equal(await slot('done').getAttribute('aria-label'), '正在收尾');

  // The open transcript speaks for itself, at once, and the Host is not asked about it.
  await slot('open', '[data-work="edit"]').waitFor();
  assert.equal(await mark('open'), await page.locator('.turn-work .claude-mark').getAttribute('data-state'));
  await tell('reading');
  await slot('open', '[data-work="read"]').waitFor({ timeout: 1000 });
  const questions = await asked();
  assert.ok(questions.every((ids) => !ids.includes('turn-done') && !ids.includes('turn-idle')));
  assert.ok(!questions.at(-1)!.includes('turn-open'));
  assert.deepEqual([...questions.at(-1)!].sort(), PROVIDERS.map((id) => 'turn-' + id).sort(), 'one question for all the rows');

  // Once its live row is gone the Host's word counts; until then the last state stands.
  await tell(null);
  await page.waitForTimeout(50);
  assert.equal(await slot('open').getAttribute('data-work'), 'read');
  await slot('open', '[data-work="run"]').waitFor();
  await page.evaluate(() => { (window as any).host.phase = 'thinking'; });
  await slot('codex', '[data-work="think"]').waitFor();
  assert.equal(await slot('codex').getAttribute('aria-label'), '正在工作');

  // A Host that does not know the question: the glyph still shows that the agent works, and it is left alone.
  await page.goto(base + '/?old');
  await slot('grok', '[data-state="working"]').waitFor();
  await page.waitForTimeout(2500);
  assert.equal(await slot('grok').getAttribute('data-work'), null);
  assert.equal(await slot('grok').locator('.pv-grok-orbit').getAttribute('data-shape'), 'think');
  await slot('open', '[data-work="edit"]').waitFor();
  assert.equal((await asked()).length, 1);
  assert.deepEqual(errors, []);
});
