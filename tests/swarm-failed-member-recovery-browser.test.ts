import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const at = '2026-12-10T10:00:00.000Z';

const member = (name: string, profile: string, state: string, code: string | null) => ({
  id: 'mem_' + name, swarm_id: 'sw_1', name, role: name === 'coordinator' ? 'coordinator' : 'worker', depth: name === 'coordinator' ? 0 : 1,
  spawned_by: name === 'coordinator' ? null : 'coordinator', agent_profile_id: profile, provider: profile === 'prof_codex' ? 'codex' : 'claude',
  node_id: 'local', model: null, reasoning_effort: null, pending_model_switch: null, permission: 'workspace_full', workspace_mode: 'inherit',
  checkout_id: 'primary', physical_checkout_key: 'primary', ephemeral_dsh_home: null, member_epoch: 1, conversation_id: 'conv_' + name,
  native_session_id: null, active_session_id: null, active_grant_id: null, member_state: state, runtime_state: 'cold',
  delivered_seq: 1, acked_seq: 1, pending_wake_seq: 1, verified_tree_oid: null,
  last_error: code ? { code, message: 'Message for ' + name } : null, created_at: at, updated_at: at,
});
const snapshot = {
  swarm: {
    id: 'sw_1', project_id: 'p1', host_conversation_id: 'c1', title: 'Recovery', goal: 'Recover members', status: 'active',
    epoch: 1, board_head_seq: 1, attention_reason: null,
    overview: { summary: '', goal: 'Recover members', workstreams: [], decisions: [], screenshots: [], updated_at: at }, created_at: at, updated_at: at,
  },
  members: [
    member('coordinator', 'prof_claude', 'waiting', null),
    member('signed-out', 'prof_claude', 'failed', 'CLAUDE_AUTHENTICATION_FAILED'),
    member('config-a', 'prof_codex', 'failed', 'NATIVE_CONFIG_CHANGED'),
    member('config-b', 'prof_codex', 'failed', 'NATIVE_CONFIG_CHANGED'),
    member('crashed', 'prof_codex', 'failed', 'RUNTIME_FAILED'),
  ],
  member_summaries: {}, recent_messages: [],
  landings: [{ id: 'land_1', status: 'held_for_user', member_names: ['crashed'], conflict_files: ['src/shared.ts'], created_at: at, updated_at: at }],
  active_loop_edges: [], oscillations: [],
  budget: { epoch: 1, used: 0, limit: 20, remaining: 20, wake_count: 0, wake_limit: 20, utilization_ratio: 0, warning_80pct: false, exhausted: false },
};
const profiles = [{ id: 'prof_codex', name: 'Codex Main', provider: 'codex', node_id: 'local', revision: 3, archived_at: null }];

async function app() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import '${source}/styles.css';
        import '${source}/styles-theme.css';
        import '${source}/styles-redesign.css';
        import { SwarmPane } from '${source}/ui-swarm-pane.tsx';
        window.rpcs = [];
        window.fetch = async (_url, init) => {
          const request = JSON.parse(init.body);
          window.rpcs.push({ method: request.method, params: request.params });
          const data = request.method === 'swarm.member_retry' ? { target_name: request.params.target_name, queued: true, reason: null }
            : request.method === 'subagents.swarm.get' ? { turns: [], members: [] }
            : request.method.startsWith('swarm.') ? ${JSON.stringify(snapshot)}
            : request.method === 'agent_profiles.list' ? ${JSON.stringify(profiles)}
            : [];
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        createRoot(document.getElementById('root')).render(
          <div style={{ position: 'relative', width: 460, height: 900 }}>
            <SwarmPane host={{ projectId: 'p1', conversationId: 'c1', swarmId: 'sw_1' }} />
          </div>);
      `,
    },
    plugins: [{
      name: 'stub-profile-editor',
      setup(builder) {
        // The editor has its own tests; here only its result matters.
        builder.onLoad({ filter: /form-profile\.tsx$/ }, () => ({
          loader: 'tsx', resolveDir: process.cwd(),
          contents: 'export function ProfileEditor({ profile, onDone }) { return <button id="save-profile" onClick={() => onDone(profile.id)}>{profile.name}</button>; }',
        }));
      },
    }],
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find((file) => file.path.endsWith(extension))!.contents;
}

test('failed members show what to fix, and reloading a configuration retries exactly the members it stopped', { timeout: 90000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await app();
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    response.setHeader('Content-Type', 'text/html').end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const page = await browser.newPage({ viewport: { width: 520, height: 940 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error: Error) => errors.push(error.message));
  await page.goto(url);

  const card = (text: string) => page.locator('.swarm-card', { hasText: text });
  const reload = { name: '重新加载配置' };
  const retry = { name: '重试' };
  await card('@config-a').getByRole('button', reload).waitFor();
  assert.match(await card('@signed-out').innerText(), /修复它的登录或凭据后/);
  assert.equal(await card('@signed-out').getByRole('button', reload).count(), 0);
  assert.match(await card('@config-a').innerText(), /配置有变化，需要你核对并重新加载/);
  assert.doesNotMatch(await card('@crashed 执行失败').innerText(), /登录|配置/);
  for (const name of ['@signed-out', '@config-a', '@config-b', '@crashed 执行失败'])
    assert.equal(await card(name).getByRole('button', retry).isEnabled(), true, name);
  assert.match(await card('落地等你确认').innerText(), /src\/shared\.ts[\s\S]*点「放弃」/);
  if (process.env.SWARM_RECOVERY_SCREENSHOT) await page.screenshot({ path: process.env.SWARM_RECOVERY_SCREENSHOT });

  await page.getByRole('tab', { name: /成员/ }).click();
  const row = page.locator('.swarm-member', { hasText: '@config-a' });
  assert.match(await row.innerText(), /配置有变化/);
  await row.getByRole('button', reload).click();
  await page.locator('#save-profile', { hasText: 'Codex Main' }).click();
  const retried = () => page.evaluate(() => (window as unknown as { rpcs: Array<{ method: string; params: { target_name: string } }> }).rpcs
    .filter((call) => call.method === 'swarm.member_retry').map((call) => call.params.target_name));
  for (let i = 0; i < 40 && (await retried()).length < 2; i++) await page.waitForTimeout(50);
  await page.waitForTimeout(200);
  assert.deepEqual(await retried(), ['config-a', 'config-b']);
  assert.equal(await page.locator('#save-profile').count(), 0);
  assert.deepEqual(errors, []);
});
