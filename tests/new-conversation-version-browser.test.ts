import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { agentControlCapabilities } from '../packages/agent-host/src/native-controls.ts';

const staleProfile = {
  id: 'agent-fixture', name: 'Fixture Harness', provider: 'dsh', node_id: 'local',
  executable: 'C:/fixture/dsh.exe', executable_args: [], environment_keys: [],
  web_search: 'disabled', revision: 4, created_at: '', updated_at: '', archived_at: null,
  model: 'gemini-4-argon', model_provider: 'opencodego', reasoning_effort: 'high',
  native_config: { kind: 'dsh', home: 'C:/fixture/native', profile: 'web', provider: 'opencodego' },
  dsh: { home: 'C:/fixture/controlled', profile: 'crossnode', provider: 'opencodego', patches: [] },
};
const remoteProfile = {
  ...staleProfile,
  id: 'agent-remote',
  name: 'Codex',
  provider: 'codex',
  node_id: 'node-gpu',
};
const catalog = {
  provider: 'dsh', model_called: false, reason: null, current_model: 'gemini-4-argon',
  current_model_provider: 'opencodego', current_reasoning_effort: 'low',
  models: [
    { id: 'gemini-4-argon', name: 'Argon', provider: 'opencodego', is_default: true,
      reasoning_efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    { id: 'beam-free', name: 'Beam Free', provider: 'opencode-go', is_default: false,
      reasoning_efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
  ],
};

let bundle: Promise<Uint8Array> | undefined;
function application() {
  return bundle ??= (async () => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const result = await build({ stdin: {
      contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
        import{NewConversationDialog}from ${JSON.stringify(src + '/ui-conversation.tsx')};
        import{mutate}from ${JSON.stringify(src + '/lib-api.ts')};
        const profiles=new URLSearchParams(location.search).has('remote')?${JSON.stringify([staleProfile, remoteProfile])}:${JSON.stringify([staleProfile])};
        function Fixture(){const[open,setOpen]=useState(true);const[created,setCreated]=useState(null);
          return <>{open&&<NewConversationDialog profiles={profiles} squads={[]} onClose={()=>setOpen(false)}
            onCreate={async choice=>{await mutate('conversations.create',{...choice,project_id:'project-fixture'},'Create fixture conversation');setCreated(choice);setOpen(false)}}
            onCreateTeam={async()=>{throw Error('Team creation is outside this fixture')}}/>}
            <output data-testid='created'>{JSON.stringify(created)}</output></>}
        createRoot(document.getElementById('root')).render(<Fixture/>);`,
      resolveDir: process.cwd(), loader: 'tsx',
    }, bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' } });
    return result.outputFiles[0].contents;
  })();
}

type Scenario = 'fresh' | 'race' | 'always-conflict' | 'unknown' | 'archived' | 'follow-default' | 'remote';
async function fixture(scenario: Scenario) {
  const js = await application();
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/app.js' ? js : '<!doctype html><html data-locale="zh-CN"><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [], calls: Array<{ method: string; params: any }> = [];
  const createdIds = new Set<string>();
  const state = { revision: 5, archived: false, reads: 0 };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON();
    calls.push(request);
    const fail = (outcome: 'rejected' | 'unknown') => route.fulfill({
      status: 409, json: { api_version: '1', request_id: request.request_id, ok: false,
        error: { code: 'VERSION_CONFLICT', message: outcome === 'unknown' ? 'Fixture creation outcome unknown' : 'Fixture profile changed', outcome } },
    });
    let data: unknown;
    switch (request.method) {
      case 'agent_profiles.get':
        state.reads++;
        data = { ...staleProfile, revision: state.revision, archived_at: state.archived ? '2026-11-03' : null };
        break;
      case 'agent_profiles.controls': data = agentControlCapabilities(request.params.agent_profile_id === remoteProfile.id ? 'codex' : 'dsh'); break;
      case 'nodes.list':
        data = [{ id: 'node-gpu', name: 'GPU 服务器', connected: true }];
        break;
      case 'agent_profiles.models':
        data = scenario === 'follow-default' ? {
          ...catalog, current_model: 'iceman-contributor-free', current_model_provider: 'opencode-go',
          current_reasoning_effort: null,
          models: [{ id: 'iceman-contributor-free', name: 'Iceman', provider: 'opencode-go',
            is_default: true, reasoning_efforts: [] }],
        } : catalog;
        break;
      case 'conversations.create': {
        const attempts = calls.filter(call => call.method === 'conversations.create');
        if ((scenario === 'race' && attempts.length === 1) || scenario === 'always-conflict') {
          state.revision++;
          return fail('rejected');
        }
        if (scenario === 'unknown') {
          // A possible server-side creation makes a blind second mutation unsafe,
          // even when its error code is VERSION_CONFLICT.
          createdIds.add(request.params.id);
          return fail('unknown');
        }
        assert.equal(request.params.expected_profile_revision, state.revision);
        assert.equal(state.archived, false);
        createdIds.add(request.params.id);
        data = { ...request.params, revision: 1 };
        break;
      }
      default:
        errors.push('Unexpected fixture RPC: ' + request.method);
        return route.fulfill({ status: 500, json: { api_version: '1', request_id: request.request_id, ok: false,
          error: { code: 'FIXTURE_UNEXPECTED_RPC', message: request.method, outcome: 'rejected' } } });
    }
    await route.fulfill({ json: { api_version: '1', request_id: request.request_id, ok: true, data } });
  });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + (scenario === 'remote' ? '?remote=1' : ''));
  return { page, calls, errors, createdIds, state, close: async () => {
    await browser.close();
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
  } };
}

async function waitReady(f: Awaited<ReturnType<typeof fixture>>) {
  const card = f.page.getByRole('radio', { name: /Fixture Harness.*DeepseekHarness.*本机/ });
  await card.waitFor({ state: 'visible' });
  assert.equal(await card.getAttribute('aria-checked'), 'true');
  // Minimal dialog leaves model, reasoning effort, permissions, and explanatory copy out.
  assert.equal(await f.page.getByRole('combobox', { name: '模型', exact: true }).count(), 0);
  assert.equal(await f.page.getByRole('combobox', { name: '推理强度', exact: true }).count(), 0);
  assert.equal(await f.page.getByRole('menuitemradio').count(), 0);
  assert.equal(await f.page.locator('.dlg-body .hint').count(), 0);
}

function assertDefaultChoices(choice: any) {
  assert.equal(choice.agent_profile_id, staleProfile.id);
  assert.deepEqual(choice.runtime_options, { model: 'gemini-4-argon', model_provider: 'opencodego', reasoning_effort: 'low' });
  assert.deepEqual(choice.settings.native_controls, agentControlCapabilities('dsh').default_controls);
  assert.equal(choice.settings.authorization.permission_mode, 'ask');
  assert.equal(choice.settings.authorization.full_access_confirmed, false);
  assert.deepEqual(choice.settings.authorization.modes, ['read', 'edit', 'execute']);
}

test('new conversation refreshes a stale profile on open and before creation while keeping provider defaults', { timeout: 30000 }, async t => {
  const f = await fixture('fresh'); t.after(f.close);
  await waitReady(f);
  assert.ok(f.state.reads >= 1, 'opening must fetch the selected profile instead of trusting stale list revision 4');
  const readsBeforeSubmit = f.state.reads;
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByRole('dialog').waitFor({ state: 'detached' });
  const creates = f.calls.filter(call => call.method === 'conversations.create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].params.expected_profile_revision, 5);
  assert.ok(f.state.reads > readsBeforeSubmit, 'submission must check the current profile again');
  assertDefaultChoices(creates[0].params);
  assert.equal(f.createdIds.size, 1);
  assert.deepEqual(f.errors, []);
});

test('confirmed creation version conflict refreshes and retries once with the same conversation ID and defaults', { timeout: 30000 }, async t => {
  const f = await fixture('race'); t.after(f.close);
  await waitReady(f);
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByRole('dialog').waitFor({ state: 'detached' });
  const creates = f.calls.filter(call => call.method === 'conversations.create');
  assert.equal(creates.length, 2);
  assert.deepEqual(creates.map(call => call.params.expected_profile_revision), [5, 6]);
  assert.equal(creates[0].params.id, creates[1].params.id);
  assert.deepEqual({ ...creates[0].params, expected_profile_revision: 6 }, creates[1].params);
  for (const call of creates) assertDefaultChoices(call.params);
  assert.equal(f.createdIds.size, 1, 'only the confirmed retry creates a conversation');
  assert.deepEqual(f.errors, []);
});

test('uncertain creation never retries a version conflict and keeps the create action locked', { timeout: 30000 }, async t => {
  const f = await fixture('unknown'); t.after(f.close);
  await waitReady(f);
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByText(/Fixture creation outcome unknown/).waitFor();
  const create = f.page.getByRole('button', { name: '创建会话', exact: true });
  assert.equal(await create.isDisabled(), true);
  await f.page.getByRole('dialog').locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit());
  await f.page.waitForLoadState('networkidle');
  const creates = f.calls.filter(call => call.method === 'conversations.create');
  assert.equal(creates.length, 1);
  assertDefaultChoices(creates[0].params);
  assert.equal(f.createdIds.size, 1, 'the fixture models an unconfirmed server-side effect');
  assert.equal(await create.isDisabled(), true);
  assert.deepEqual(f.errors, []);
});

test('a second confirmed profile conflict stops automatic retries without changing the conversation identity', { timeout: 30000 }, async t => {
  const f = await fixture('always-conflict'); t.after(f.close);
  await waitReady(f);
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByText(/Fixture profile changed/).waitFor();
  await f.page.waitForLoadState('networkidle');
  const creates = f.calls.filter(call => call.method === 'conversations.create');
  assert.equal(creates.length, 2, 'only one automatic retry is allowed');
  assert.deepEqual(creates.map(call => call.params.expected_profile_revision), [5, 6]);
  assert.equal(creates[0].params.id, creates[1].params.id);
  for (const call of creates) assertDefaultChoices(call.params);
  assert.equal(f.createdIds.size, 0);
  assert.equal(await f.page.getByRole('button', { name: '创建会话', exact: true }).isEnabled(), true);
  assert.deepEqual(f.errors, []);
});

test('a profile archived after opening is detected before any conversation creation', { timeout: 30000 }, async t => {
  const f = await fixture('archived'); t.after(f.close);
  await waitReady(f);
  assert.ok(f.state.reads >= 1);
  f.state.archived = true;
  const readsBeforeSubmit = f.state.reads;
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByRole('button', { name: '创建会话', exact: true }).waitFor({ state: 'visible' });
  await f.page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '创建会话');
    return !!button?.disabled && button.getAttribute('aria-busy') !== 'true';
  });
  assert.ok(f.state.reads > readsBeforeSubmit);
  assert.equal(f.calls.filter(call => call.method === 'conversations.create').length, 0);
  assert.equal(f.createdIds.size, 0);
  assert.deepEqual(f.errors, []);
});

test('DSH follow Agent pins the current catalog model, route and null effort instead of old saved inference', { timeout: 30000 }, async t => {
  const f = await fixture('follow-default'); t.after(f.close);
  await waitReady(f);
  const callsBeforeSubmit = f.calls.length;
  await f.page.getByRole('button', { name: '创建会话', exact: true }).click();
  await f.page.getByRole('dialog').waitFor({ state: 'detached' });
  const creates = f.calls.filter(call => call.method === 'conversations.create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].params.expected_profile_revision, 5);
  assert.deepEqual(creates[0].params.runtime_options, {
    model: 'iceman-contributor-free', model_provider: 'opencode-go', reasoning_effort: null,
  });
  const submittedReads = f.calls.slice(callsBeforeSubmit).filter(call => call.method === 'agent_profiles.models');
  assert.equal(submittedReads.length, 1);
  assert.equal(submittedReads[0].params.refresh, true, 'creation must re-read the native default instead of using the picker cache');
  assert.equal(f.createdIds.size, 1);
  assert.deepEqual(f.errors, []);
});

test('new conversation annotates Agent cards with local and remote node names', { timeout: 30000 }, async t => {
  const f = await fixture('remote'); t.after(f.close);
  await f.page.getByRole('radio', { name: /Fixture Harness.*DeepseekHarness.*本机/ }).waitFor({ state: 'visible' });
  const remoteCard = f.page.getByRole('radio', { name: /Codex.*GPU 服务器/ });
  await remoteCard.waitFor({ state: 'visible' });
  await remoteCard.click();
  assert.equal(await remoteCard.getAttribute('aria-checked'), 'true');
  assert.deepEqual(f.errors, []);
});
