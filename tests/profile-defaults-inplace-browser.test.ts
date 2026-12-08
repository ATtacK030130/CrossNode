import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import { agentControlCapabilities } from '../packages/agent-host/src/native-controls.ts';

test('AgentsView default controls update in place without remounting or refreshing sibling controls', { timeout: 30000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { AgentsView } from ${JSON.stringify(src + '/view-agents.tsx')};
        import ${JSON.stringify(src + '/styles.css')};
        import ${JSON.stringify(src + '/styles-theme.css')};
        import ${JSON.stringify(src + '/styles-extra.css')};
        import ${JSON.stringify(src + '/styles-agents.css')};
        createRoot(document.getElementById('root')!).render(<AgentsView />);
      `,
    },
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
      '.json': 'json',
      '.lottie': 'empty',
    },
  });

  const now = '2026-12-08T04:00:00Z';
  let profile: Record<string, unknown> = {
    id: 'minimax-local',
    name: 'MiniMax',
    provider: 'minimax',
    node_id: 'local',
    executable: 'mcode',
    executable_args: [],
    web_search: 'off',
    model: 'MiniMax-M2.7',
    reasoning_effort: 'high',
    subagent_policy: 'balanced',
    environment_keys: [],
    native_config: { kind: 'minimax' },
    revision: 1,
    created_at: now,
    updated_at: now,
    archived_at: null,
  };
  let storedPermission: string | null = 'default';
  const rpcCounts = new Map<string, number>();
  let holdMethod: string | null = null;
  const held: Array<() => void> = [];

  const server = createServer(async (req, res) => {
    if (req.url === '/app.js' || req.url === '/app.css') {
      const ext = req.url.endsWith('.js') ? '.js' : '.css';
      res.setHeader('Content-Type', ext === '.js' ? 'text/javascript' : 'text/css');
      res.end(bundle.outputFiles.find((file) => file.path.endsWith(ext))!.contents);
      return;
    }
    if (req.url === '/api/v1/rpc') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const rpc = JSON.parse(body) as { request_id: string; method: string; params: Record<string, any> };
      rpcCounts.set(rpc.method, (rpcCounts.get(rpc.method) ?? 0) + 1);
      const reply = () => {
        let data: unknown = {};
        switch (rpc.method) {
          case 'agent_profiles.list':
            data = [profile];
            break;
          case 'appearances.list':
          case 'nodes.list':
            data = [];
            break;
          case 'agent_profiles.controls':
            data = agentControlCapabilities('minimax', undefined, undefined, storedPermission);
            break;
          case 'agent_profiles.models':
            data = {
              provider: 'minimax',
              models: [
                {
                  id: 'MiniMax-M2.7',
                  name: 'M4',
                  is_default: true,
                  default_reasoning_effort: 'high',
                  reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map((id) => ({
                    id,
                    name: id[0]!.toUpperCase() + id.slice(1),
                  })),
                },
              ],
              current_model: 'MiniMax-M2.7',
              current_reasoning_effort: 'high',
              source: 'agent',
              reason: null,
              model_called: false,
              checked_at: now,
            };
            break;
          case 'agent_profiles.preview':
            data = {
              profile_id: profile.id,
              profile_revision: profile.revision,
              provider: profile.provider,
              node_id: profile.node_id,
              executable: profile.executable,
              executable_args: profile.executable_args,
              model: profile.model,
              runtime_hash: `sha256:rev${profile.revision}000000000000000000000000000000`,
            };
            break;
          case 'agent_profiles.update':
            profile = {
              ...rpc.params.profile,
              revision: Number(profile.revision) + 1,
              created_at: now,
              updated_at: now,
              archived_at: null,
            };
            data = profile;
            break;
          case 'agent_profiles.permission_default.set':
            storedPermission = rpc.params.permission_id;
            data = { agent_profile_id: profile.id, permission_id: storedPermission };
            break;
          default:
            data = {};
            break;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', request_id: rpc.request_id, ok: true, data }));
      };
      if (holdMethod === rpc.method) {
        held.push(reply);
      } else {
        reply();
      }
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    held.splice(0).forEach((fn) => fn());
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));

  const port = (server.address() as { port: number }).port;
  await page.goto(`http://127.0.0.1:${port}/`);

  const triggers = page.locator('.agents-spec-trigger');
  await triggers.nth(2).filter({ hasText: '默认' }).waitFor();
  const snapshotDetails = page.locator('details.agents-disclosure', { hasText: '运行快照预览' });
  await snapshotDetails.locator('summary').click();
  assert.equal(await snapshotDetails.evaluate((el) => (el as HTMLDetailsElement).open), true);

  // Stamp live DOM nodes before saving so any unmount/remount is detected immediately.
  await page.evaluate(() => {
    (window as any).__detailCard = document.querySelector('.agents-detail-card');
    (window as any).__defaultsSection = document.querySelector('.agents-defaults');
    (window as any).__triggers = Array.from(document.querySelectorAll('.agents-spec-trigger'));
  });

  const initialListCalls = rpcCounts.get('agent_profiles.list') ?? 0;
  const initialControlCalls = rpcCounts.get('agent_profiles.controls') ?? 0;

  // 1. Hold agent_profiles.update while changing reasoning effort.
  holdMethod = 'agent_profiles.update';
  await triggers.nth(1).click();
  await page.getByRole('menuitemradio', { name: 'Xhigh' }).click();

  // Optimistic display + per-control busy only on effort trigger.
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[1]?.getAttribute('aria-busy') === 'true');
  const inFlightState = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.agents-spec-trigger')).map((el) => ({
      text: el.textContent?.trim(),
      busy: el.getAttribute('aria-busy'),
    })),
  );
  assert.equal(inFlightState[0]?.busy, null);
  assert.equal(inFlightState[1]?.busy, 'true');
  assert.equal(inFlightState[1]?.text, 'Xhigh');
  assert.equal(inFlightState[2]?.busy, null);
  assert.equal(inFlightState[2]?.text, '默认');
  assert.equal(inFlightState[3]?.busy, null);

  // Resolve update and confirm zero remounts, zero list/controls refetches, and details stays open.
  holdMethod = null;
  held.splice(0).forEach((fn) => fn());
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[1]?.getAttribute('aria-busy') === null);
  await page.locator('.agents-hero-sub', { hasText: 'r2' }).waitFor();

  const sameNodesAfterEffort = await page.evaluate(() => {
    const triggersNow = Array.from(document.querySelectorAll('.agents-spec-trigger'));
    return (
      document.querySelector('.agents-detail-card') === (window as any).__detailCard &&
      document.querySelector('.agents-defaults') === (window as any).__defaultsSection &&
      triggersNow.length === 4 &&
      triggersNow.every((el, idx) => el === (window as any).__triggers[idx])
    );
  });
  assert.equal(sameNodesAfterEffort, true, 'Effort update must not remount detail card or sibling triggers');
  assert.equal(await snapshotDetails.evaluate((el) => (el as HTMLDetailsElement).open), true, 'Open disclosure must stay open');
  assert.equal(rpcCounts.get('agent_profiles.list') ?? 0, initialListCalls, 'Effort update must not refetch agent_profiles.list');
  assert.equal(rpcCounts.get('agent_profiles.controls') ?? 0, initialControlCalls, 'Effort update must not refetch agent_profiles.controls');

  // 2. Switch subagent policy and verify only the 4th trigger goes busy and nodes stay mounted.
  holdMethod = 'agent_profiles.update';
  await triggers.nth(3).click();
  await page.getByRole('menuitemradio', { name: /优先并行/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[3]?.getAttribute('aria-busy') === 'true');
  const subagentInFlight = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.agents-spec-trigger')).map((el) => el.getAttribute('aria-busy')),
  );
  assert.deepEqual(subagentInFlight, [null, null, null, 'true']);
  holdMethod = null;
  held.splice(0).forEach((fn) => fn());
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[3]?.getAttribute('aria-busy') === null);
  await page.locator('.agents-hero-sub', { hasText: 'r3' }).waitFor();
  assert.equal(rpcCounts.get('agent_profiles.list') ?? 0, initialListCalls);
  assert.equal(rpcCounts.get('agent_profiles.controls') ?? 0, initialControlCalls);

  // 3. Switch permission and confirm optimistic update without flashing "读取中…" during controls reload.
  holdMethod = 'agent_profiles.controls';
  await triggers.nth(2).click();
  await page.getByRole('menuitemradio', { name: /^自动/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[2]?.textContent?.includes('自动'));
  assert.equal(await triggers.nth(2).textContent(), '自动');
  holdMethod = null;
  held.splice(0).forEach((fn) => fn());
  await page.waitForFunction(() => document.querySelectorAll('.agents-spec-trigger')[2]?.getAttribute('aria-busy') === null);
  assert.equal(await triggers.nth(2).textContent(), '自动');
  assert.equal(rpcCounts.get('agent_profiles.controls') ?? 0, initialControlCalls + 1);
});
