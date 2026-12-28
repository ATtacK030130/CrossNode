import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const at = '2026-12-28T10:00:00.000Z';

const member = (name: string, state = 'working') => ({
  id: 'mem_' + name, swarm_id: 'sw_1', name, role: name === 'lead' ? 'coordinator' : 'worker', depth: name === 'lead' ? 0 : 1,
  spawned_by: name === 'lead' ? null : 'lead', agent_profile_id: 'prof_claude', provider: 'claude', node_id: 'local', model: 'claude-opus-4-7',
  reasoning_effort: 'high', pending_model_switch: null, permission: 'full_access', workspace_mode: 'shared', checkout_id: 'primary',
  physical_checkout_key: 'primary', ephemeral_dsh_home: null, member_epoch: 1, conversation_id: 'conv_' + name, native_session_id: null,
  active_session_id: null, active_grant_id: null, member_state: state, runtime_state: 'warm', delivered_seq: 1, acked_seq: 1,
  pending_wake_seq: 0, verified_tree_oid: null, last_error: null, created_at: at, updated_at: at,
});
const batch = (name: string, size: number, state?: string) => Array.from({ length: size }, (_, i) => member(`${name}-${i + 1}`, state));
const edge = (pair_key: string, total_pair_hops: number, paused = false) => ({
  swarm_id: 'sw_1', epoch: 1, pair_key, text_only_streak: 0, total_pair_hops, paused, pause_reason: paused ? 'PAIR_HARD_CAP' : null, updated_at: at,
});
const snapshot = (members: unknown[], active_loop_edges: unknown[]) => ({
  swarm: {
    id: 'sw_1', project_id: 'p1', host_conversation_id: 'c1', title: 'Graph', goal: 'Check the graph', status: 'active', epoch: 1,
    board_head_seq: 0, attention_reason: null, 
    // Waiting members without a task of this round belong to an earlier one.
    overview: { goal: 'Check the graph', workstreams: [{ id: '1', title: 'Build', status: 'in_progress', owner: 'impla-1', summary: '', checkout_id: null }], decisions: [] }, created_at: at, updated_at: at,
  },
  members, active_loop_edges, member_summaries: {}, recent_messages: [], landings: [], authorized_slots: [], watchdog: null,
  budget: { epoch: 1, wake_count: 0, wake_limit: 20, remaining: 20, utilization_ratio: 0, warning_80pct: false, exhausted: false },
});
const scenes = {
  small: snapshot([member('lead'), member('ui'), member('api'), member('tests')], [edge('api|ui', 3), edge('lead|tests', 28, true), edge('lead|ui', 2)]),
  large: snapshot(
    [
      member('lead'), ...batch('plan', 3, 'waiting'),
      ...Array.from({ length: 11 }, (_, i) => batch('impl' + 'abcdefghijk'[i], 8)).flat(),
      ...batch('review', 7), member('review-8', 'failed'), member('docs', 'queued'),
    ],
    [edge('impla-2|review-1', 4), edge('implb-3|review-1', 2), edge('plan-1|review-1', 1), edge('implc-1|review-2', 9, true), edge('implk-8|lead', 28, true), edge('lead|review-1', 6)],
  ),
};

async function app() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import '${source}/styles.css';
        import '${source}/styles-theme.css';
        import '${source}/styles-redesign.css';
        import { SwarmPane } from '${source}/ui-swarm-pane.tsx';
        const snapshot = ${JSON.stringify(scenes)}[location.search.slice(1)];
        window.fetch = async (_url, init) => {
          const { method, request_id } = JSON.parse(init.body);
          const data = method === 'subagents.swarm.get' ? { turns: [], members: [] }
            : method === 'swarm.board_read' ? { messages: [], next_before_seq: null, has_more: false }
            : method.startsWith('swarm.') ? snapshot : [];
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        createRoot(document.getElementById('root')).render(
          <div style={{ position: 'relative', width: 460, height: 860 }}><SwarmPane host={{ projectId: 'p1', conversationId: 'c1', swarmId: 'sw_1' }} /></div>);
      `,
    },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find((file) => file.path.endsWith(extension))!.contents;
}

test('the Swarm graph draws a small team as a tree and a hundred members without sideways scrolling', { timeout: 90000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await app();
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    response.setHeader('Content-Type', 'text/html').end('<!doctype html><html data-theme="dark"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const open = async (scene: keyof typeof scenes) => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/?${scene}`);
    await page.getByRole('tab', { name: '协作图' }).click();
    await page.locator('.swarm-crew [data-member]').first().waitFor();
    return { page, errors, seat: (name: string) => page.locator(`.swarm-crew [data-member="${name}"]`), detail: page.locator('.swarm-graph-detail') };
  };

  await t.test('a small team', async () => {
    const { page, errors, seat, detail } = await open('small');
    assert.equal(await page.locator('.swarm-node').count(), 4);
    assert.equal(await page.locator('.swarm-map-filter').count(), 0, 'four portraits need no filter');
    assert.deepEqual(await page.locator('.swarm-links text').allTextContents(), ['3 次'], 'the coordinator gets no arc');
    assert.equal(await page.locator('.swarm-graph path[data-paused]').count(), 1, 'the pair stopped with the coordinator is marked');
    await seat('tests').click();
    assert.match(await detail.innerText(), /主控 28 次，已暂停/);
    await page.keyboard.press('Escape');
    assert.equal(await detail.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test('a hundred members', async () => {
    const { page, errors, seat, detail } = await open('large');
    const lit = () => page.locator('.swarm-seat:not([data-dim])').evaluateAll((seats) => seats.map((el) => (el as HTMLElement).dataset.member));
    const lines = page.locator('.swarm-links path');
    const overflow = await page.locator('.swarm-body').evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(overflow, 0, 'nothing scrolls sideways');
    assert.equal(await page.locator('.swarm-batches > [role="group"]').count(), 12, 'one row a batch');
    assert.equal(await page.locator('.swarm-seat video').count(), 0, 'the crowd stands still');
    const rows = await page.locator('[data-batch="impla"] .swarm-seat').evaluateAll((seats) => new Set(seats.map((el) => el.getBoundingClientRect().top)).size);
    assert.equal(rows, 1, 'a full batch fits its row');
    assert.equal(await page.locator('.swarm-links path[data-paused]').count(), 2, 'stopped pairs show unasked, the coordinator included');
    assert.equal(await lines.count(), 2, 'other messages wait for a pick');

    // A member: its lines, its peers, and what can be done with it.
    await seat('review-1').click();
    assert.equal(await seat('review-1').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await lit(), ['impla-2', 'implb-3', 'review-1']);
    assert.equal(await seat('impla-2').locator('.swarm-seat-mark').innerText(), '4');
    assert.equal(await lines.count(), 2);
    for (const label of ['对话', '状态', '切换模型', '查看消息']) assert.equal(await detail.getByRole('button', { name: label }).count(), 1, label);

    // A peer from an earlier round opens the fold it sits in.
    assert.equal(await seat('plan-1').count(), 0);
    await detail.getByRole('button', { name: /@plan-1/ }).click();
    await seat('plan-1').waitFor();
    assert.equal(await page.locator('.swarm-past > button').getAttribute('aria-expanded'), 'true');
    await page.locator('.swarm-past > button').click();
    assert.equal(await seat('plan-1').count(), 0);
    assert.equal(await detail.count(), 0);

    // A whole batch, then everybody who needs a look.
    await page.locator('[data-batch="review"] .swarm-batch-label').click();
    assert.equal((await lit()).length, 11, 'eight members and their three peers');
    await page.locator('[data-batch="review"] .swarm-batch-label').click();
    await page.locator('.swarm-map-filter button', { hasText: '需处理' }).click();
    assert.deepEqual(await lit(), ['implc-1', 'implk-8', 'review-2', 'review-8']);

    // The same menu as everywhere else, without picking the member.
    await seat('impla-1').click({ button: 'right' });
    await page.locator('.context-menu').waitFor();
    assert.deepEqual(await page.locator('.context-menu-label').allInnerTexts(), ['对话', '状态', '切换模型', '查看消息']);
    assert.equal(await seat('impla-1').getAttribute('aria-pressed'), 'false');
    await page.getByRole('menuitem', { name: '查看消息' }).click();
    assert.equal(await page.getByRole('tab', { name: /看板/ }).getAttribute('aria-selected'), 'true');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
