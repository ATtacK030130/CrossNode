import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

// The real App with two Claude conversations; only the RPC layer is a fixture.
const entry = String.raw`
  import './packages/workbench/src/styles.css';import './packages/workbench/src/styles-theme.css';import './packages/workbench/src/styles-extra.css';
  import './packages/workbench/src/styles-feedback.css';import './packages/workbench/src/styles-chat.css';import './packages/workbench/src/styles-word-wrap.css';
  import { createRoot } from 'react-dom/client';
  import { App } from './packages/workbench/src/view-shell.tsx';
  import './packages/workbench/src/styles-redesign.css';import './packages/workbench/src/styles-split-workspace.css';
  import { setWebSocketTransportCheck } from './packages/workbench/src/lib-event-transport.ts';
  import { agentControlCapabilities } from './packages/agent-host/src/native-controls.ts';
  setWebSocketTransportCheck(() => true);
  const now = new Date().toISOString(), ago = ms => new Date(Date.now() - ms).toISOString();
  const projects = [{ id: 'work', name: 'work', root: '/fixture/work', node_id: 'local', open: true, created_at: now }];
  const profile = { id: 'agent', revision: 1, name: 'Claude', provider: 'claude', node_id: 'local', model: 'opus', executable: '/x', executable_args: [], environment_keys: [], web_search: 'disabled', native_config: { kind: 'claude', config_dir: '/x' } };
  const chats = ['chat-a', 'chat-b'].map(id => ({ id, project_id: 'work', checkout_id: 'primary', title: id, agent_profile_id: 'agent', agent_profile: profile, status: 'idle', revision: 1, created_at: now, updated_at: now,
    turn_count: 1, last_session_id: 's-' + id, runtime_options: { model: 'opus', reasoning_effort: 'high' },
    settings: { authorization: { permission_mode: 'full_access' }, native_controls: { provider: 'claude', permission_mode: 'bypassPermissions', output_style: 'Learning' } } }));
  const dash = id => ({ schema_version: 1, project_id: 'work', conversation_id: id, team_conversation_id: null, session_id: 's-' + id, agent_profile_id: 'agent', provider: 'claude', model: 'opus',
    context_continuity: 'c-' + id, revision: 1, members: [],
    context: { quality: 'reported', used_tokens: 500000, window_tokens: 1000000, used_percent: id === 'chat-a' ? 52.9 : 18.4, observed_at: ago(60000), stale: false },
    speed: { quality: 'estimated', tokens_per_second: 163.8, output_tokens: 3700, duration_ms: 21900, phase: 'complete', basis: 'generation', samples: [{ tokens_per_second: 163.8, output_tokens: 150 }], observed_at: ago(200000), stale: false },
    quota: { status: 'available', provider_label: 'Claude', source_label: 'Claude Code', source_identity: 's', account_identity: 'a', shared: false, observed_at: ago(1000), stale: false, windows: [
      { id: 'five_hour', unit: 'percent', used_percent: 31, window_minutes: 300, resets_at: ago(-4 * 3600000) }, { id: 'seven_day', unit: 'percent', used_percent: 31, window_minutes: 10080, resets_at: ago(-6 * 86400000) }] } });
  const efforts = ['low', 'medium', 'high', 'max'].map(id => ({ id, name: id }));
  const catalog = { provider: 'claude', source: 'agent', reason: null, model_called: false, checked_at: now, current_model: 'opus', current_reasoning_effort: 'high',
    models: ['opus', 'sonnet'].map((id, i) => ({ id, name: i ? 'Sonnet 5.6' : 'Opus 5.6', is_default: !i, reasoning_efforts: efforts, default_reasoning_effort: 'high' })),
    cache: { status: 'hit', age_ms: 0, refreshing: false, identity: 'a'.repeat(64), content_version: 'a'.repeat(64), last_checked_at: now, changed_at: now } };
  const answers = {
    'projects.list': () => projects, 'system.preferences.get': () => ({ locale: 'zh-CN', notify_mode: 'background' }),
    'system.capabilities': () => ({ features: { agent_dashboard: true, dashboard_quota_refresh: true } }),
    'pending.summary': () => ({ projects: [{ project_id: 'work', open: true, approvals: 0, questions: 0, reconciliation: 0, error: null }] }),
    'conversations.get': p => chats.find(c => c.id === p.conversation_id), 'conversations.list': () => chats,
    'conversations.update': p => { const c = chats.find(c => c.id === p.conversation_id); c.revision++; window.saves = (window.saves ?? 0) + 1;
      if (p.runtime_options) c.runtime_options = { ...c.runtime_options, ...p.runtime_options }; if (p.settings) c.settings = { ...c.settings, ...p.settings }; return c; },
    'conversations.calls.list': () => ({ seats: [], calls: [] }), 'conversations.changes_summary': () => ({ files: [], files_count: 0, additions: 0, deletions: 0 }),
    'conversations.side_questions.list': () => ({ items: [] }), 'task_browsers.list': () => ({ tabs: [], services: [] }), 'background_tasks.list': () => ({ tasks: [] }),
    'character_animations.catalogue': () => ({ packs: [], pack_versions: [], media: [], bindings: [] }),
    'agent_profiles.controls': () => agentControlCapabilities('claude'), 'agent_profiles.models': () => catalog, 'agent_profiles.get': () => profile, 'agent_profiles.list': () => [profile],
    'dashboard.get': p => dash(p.conversation_id), 'dashboard.quota.refresh': p => dash(p.conversation_id),
  };
  const listLike = /\.(list|list_pinned|ancestors|messages|interjections|unread_counts)$/;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (url.pathname.endsWith('/events') || url.pathname.endsWith('/system-events'))
      return new Response(new ReadableStream({ start(c) { init?.signal?.addEventListener('abort', () => c.close(), { once: true }); } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (!init?.body) return Response.json({});
    const req = JSON.parse(init.body);
    await new Promise(r => setTimeout(r, req.method === 'conversations.update' ? 180 : req.method === 'dashboard.get' ? window.dashboardDelay ?? 90 : 20));
    const data = structuredClone(answers[req.method]?.(req.params) ?? (listLike.test(req.method) ? [] : {}));
    return Response.json({ api_version: '1', ok: true, request_id: req.request_id, data });
  };
  // Every distinct state of the toolbar that reached the screen, in order.
  window.record = async ms => {
    const frames = [], from = performance.now();
    while (performance.now() - from < ms) {
      await new Promise(requestAnimationFrame);
      const bar = document.querySelector('.chat-composer-toolbar');
      if (!bar) continue;
      const at = s => { const b = bar.querySelector(s)?.getBoundingClientRect(); return b ? Math.round(b.left) + '+' + Math.round(b.width) : null; };
      const usage = bar.querySelector('.dashboard-usage');
      const frame = { fit: [bar.dataset.fit, 'terse' in bar.dataset, 'slim' in bar.dataset].join(), permission: at('.native-permission-trigger'), model: at('.model-effort-pair .menu-trigger'), chip: at('.ce-chip'),
        usage: at('.dashboard-usage'), hidden: !!usage && getComputedStyle(usage).opacity === '0', name: bar.querySelector('.model-trigger-name')?.textContent, percent: bar.querySelector('.dashboard-context-percent')?.textContent ?? null,
        stale: !!bar.querySelector('[data-stale]'), dots: !!bar.querySelector('.dots'),
        entrance: bar.getAnimations({ subtree: true }).some(a => a.playState === 'running' && ['ce-glyph', 'ce-rise', 'ce-pop'].includes(a.animationName)) };
      if (JSON.stringify(frame) !== JSON.stringify(frames.at(-1))) frames.push(frame);
    }
    return frames;
  };
  createRoot(document.getElementById('root')).render(<App />);
`;

type Frame = {
  fit: string; permission: string; model: string; chip: string; usage: string; hidden: boolean;
  name: string; percent: string | null; stale: boolean; dots: boolean; entrance: boolean;
};

async function record(page: Page, ms: number, act: () => Promise<unknown>): Promise<Frame[]> {
  const frames = page.evaluate((ms) => (window as any).record(ms), ms);
  await act();
  return frames;
}
const distinct = (frames: Frame[], key: keyof Frame) => [...new Set(frames.map((frame) => frame[key]))];

test('switching conversations or settings never makes the composer toolbar flash or jump', { timeout: 120000 }, async (t) => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: entry },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl', '.mp4': 'empty', '.woff': 'dataurl', '.woff2': 'dataurl' },
  });
  const file = (ext: string) => bundle.outputFiles.find((f) => f.path.endsWith(ext))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(file('.js')); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(file('.css')); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html lang="zh-CN" data-locale="zh-CN"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

  // 1700: everything fits. 1180: the sidebar leaves a narrow composer that is already compacted.
  for (const width of [1700, 1180]) {
    await t.test(`${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(8000);
      const go = (id: string) => page.evaluate((id) => { location.hash = '#/p/work/sessions/' + id; }, id);
      await page.goto(origin + '/#/p/work/sessions/chat-a');
      await page.locator('.ce-chip').waitFor();
      await page.locator('.dashboard-context-percent').waitFor();
      await page.waitForTimeout(1000);

      const first = await record(page, 1200, () => go('chat-b'));
      assert.equal(first.at(-1)!.percent, '18.4%');
      for (const key of ['fit', 'permission', 'model', 'chip'] as const)
        assert.equal(distinct(first, key).length, 1, `first visit moves ${key}: ${JSON.stringify(first)}`);
      assert.ok(first.every((frame) => frame.percent || frame.hidden), 'the empty icons do not flash before the first reading');

      for (const [id, percent] of [['chat-a', '52.9%'], ['chat-b', '18.4%']] as const) {
        const again = await record(page, 1200, () => go(id));
        assert.equal(again.at(-1)!.percent, percent);
        assert.equal(again.length, 2, 'one conversation is replaced by the other in a single step: ' + JSON.stringify(again));
        assert.equal(again.some((frame) => frame.stale || frame.entrance), false);
      }

      // Kept readings only turn grey when their refresh really stays away, and never move.
      await page.evaluate(() => { (window as any).dashboardDelay = 2200; });
      const slow = await record(page, 3200, () => go('chat-a'));
      await page.evaluate(() => { (window as any).dashboardDelay = undefined; });
      assert.deepEqual(slow.map((frame) => [frame.percent, frame.stale]),
        [['18.4%', false], ['52.9%', false], ['52.9%', true], ['52.9%', false]]);
      assert.equal(distinct(slow, 'usage').length, 1);
      await go('chat-b');
      await page.waitForTimeout(600);

      const trigger = page.locator('.model-effort-pair .menu-trigger:not(.mode-button)');
      await trigger.click();
      await page.getByRole('menuitem', { name: /输出风格/ }).hover();
      const style = page.getByRole('menuitemradio', { name: /^Explanatory/ });
      await style.waitFor();
      const styled = await record(page, 900, () => style.click());
      assert.equal(await page.evaluate(() => (window as any).saves), 1);
      assert.equal(styled.length, 1, 'a saved style moves nothing: ' + JSON.stringify(styled));

      await trigger.click();
      const model = page.getByRole('menuitemradio', { name: /^Sonnet/ });
      const changed = await record(page, 900, () => model.click());
      assert.deepEqual(distinct(changed, 'name'), ['Opus 5.6', 'Sonnet 5.6']);
      assert.equal(changed.length, 2, 'only the name changes: ' + JSON.stringify(changed));
      assert.equal(changed.some((frame) => frame.dots), false);

      // The entrance is for a new level, and it still plays then.
      await page.locator('.ce-chip').click();
      await page.locator('.ce-track').waitFor();
      const picked = await record(page, 1200, () => page.keyboard.press('ArrowRight'));
      assert.ok(picked.some((frame) => frame.entrance), 'a picked level is written afresh');
      assert.equal(distinct(picked, 'chip').length, 1);
      await page.close();
    });
  }
});
