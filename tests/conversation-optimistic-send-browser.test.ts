import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';

const firstText = '先显示的消息';
const rejectedText = '被拒绝的消息';
const secondText = '加了技能之后的消息';

test('a sent message shows at once, needs no extension preview round trip, and returns to the box if rejected', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-optimistic-send-'));
  let cleanup = async () => {};
  t.after(async () => { await cleanup(); await fs.rm(directory, { recursive: true, force: true }); });
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const assetsRoot = path.join(directory, 'assets');
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const project = { ...fixture.config.workspace, name: 'Fixture Project', open: true };
  await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {ConversationDetail} from ${JSON.stringify(source + '/view-sessions.tsx')};
      const project = ${JSON.stringify(project)};
      window.appState = {go:()=>{}, project, projectTick:0, systemTick:0, projects:[project],
        route:{project:project.id,view:'sessions',item:'chat'}};
      createRoot(document.getElementById('root')).render(<ConversationDetail project={project}
        conversationId="chat" managementTick={0} onChanged={()=>{}} listToggle={null}/>);
    ` },
    plugins: [{ name: 'conversation-fixture', setup(builder) {
      builder.onLoad({ filter: /view-sessions\.tsx$/ }, async args => ({
        contents: (await fs.readFile(args.path, 'utf8')).replace('function ConversationDetail(', 'export function ConversationDetail('),
        loader: 'tsx', resolveDir: path.dirname(args.path),
      }));
      builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;' }));
    } }],
    bundle: true, outdir: assetsRoot, entryNames: 'app', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  await fs.writeFile(path.join(assetsRoot, 'index.html'), '<html><head></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  const cli = path.join(directory, 'agent.mjs');
  await fs.writeFile(cli, `
    import {createInterface} from 'node:readline';
    const emit = value => console.log(JSON.stringify(value));
    const nativeId = 'synthetic-optimistic-thread';
    createInterface({input:process.stdin}).on('line', line => {
      const input = JSON.parse(line);
      if (input.type === 'control_request') {
        emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});
      } else if (input.type === 'user') {
        emit({type:'system',subtype:'init',session_id:nativeId});
        emit({...input,session_id:nativeId});
        emit({type:'assistant',message:{content:[{type:'text',text:'Synthetic answer'}]},session_id:nativeId});
        emit({type:'result',subtype:'success',session_id:nativeId,uuid:'result-'+input.uuid,is_error:false,result:'Synthetic answer'});
      }
    });
  `);
  const host = await Host.open(fixture.config);
  // This test intercepts HTTP /api/v1/rpc via Playwright page.route to hold/reject sends.
  const server = new WorkbenchServer(host, { assetsRoot, connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false, allowWsTransport: false });
  cleanup = async () => { await server.close(); await host.close(); };
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  let releaseSend!: () => void;
  const sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
  cleanup = async () => { releaseSend(); await browser.close(); await server.close(); await host.close(); };
  await host.listen();
  const launch = await server.listen();
  const invoke = (method: string, params: object) => server.backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });
  await invoke('agent_profiles.create', { id: 'profile', name: 'Synthetic Agent', provider: 'claude', node_id: 'local',
    executable: process.execPath, executable_args: [cli], model: 'synthetic', web_search: 'disabled' });
  await invoke('conversations.create', { id: 'chat', project_id: project.id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  type Request = { request_id: string; method: string; params: { id: string; session_id: string } };
  const previews: Request[] = [];
  const sends: Request[] = [];
  let rejectSends = false;
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON() as Request;
    if (request.method === 'extensions.preview') previews.push(request);
    if (request.method !== 'conversations.send') return route.continue();
    sends.push(request);
    if (rejectSends) return route.fulfill({ status: 409, json: { api_version: '1', request_id: request.request_id, ok: false,
      error: { code: 'BUSY', message: 'This conversation already has a turn in progress.', outcome: 'rejected' } } });
    // Hold the confirmation so the optimistic state can be observed.
    await sendGate;
    return route.continue();
  });
  await page.goto(launch.launch_url);
  const input = page.getByRole('textbox', { name: '消息' });
  const readInputText = () =>
    input.evaluate((el) =>
      el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.textContent ?? ''),
    );
  const pending = page.locator('[data-pending-send="1"]');

  await input.fill(firstText);

  // Sending empties the box and shows the message before the Host confirms it.
  await input.press('Enter');
  await pending.waitFor();
  const bubble = await pending.locator('.msg-user-bubble').innerText();
  assert.match(bubble, new RegExp(firstText));
  assert.doesNotMatch(bubble, /发送中|Sending/);
  const pendingStatus = await pending.locator('.turn-work[data-live]').innerText();
  assert.match(pendingStatus, /Connecting/);
  assert.equal(await readInputText(), '');
  for (let i = 0; i < 50 && !sends.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sends.length, 1);
  assert.equal(previews.length, 0, 'the Host resolves the turn\'s extensions; the client sends no preview first');

  // Once confirmed, the real turn takes the optimistic bubble's place: one message, no duplicate.
  await pending.evaluate(turn => {
    const w = window as any;
    w.sentBubble = turn.querySelector('.msg-user-bubble');
    w.entrances = [];
    turn.addEventListener('animationstart', event => { if ((event.target as Element).matches('.msg-user, .turn-timeline, .live-icon')) w.entrances.push((event as AnimationEvent).animationName); });
  });
  releaseSend();
  await page.getByText('Synthetic answer', { exact: true }).waitFor();
  await pending.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.chat-turn').filter({ hasText: firstText }).count(), 1);
  assert.equal(await page.locator('.chat-turn .msg-user-bubble').first().evaluate(node => node === (window as any).sentBubble), true,
    'the confirmed turn keeps the bubble on screen instead of drawing a new one');
  assert.deepEqual(await page.evaluate(() => (window as any).entrances), [], 'nothing enters a second time');
  assert.equal(await page.locator('[data-extension-changes="1"]').count(), 0);

  // A skill assigned mid-conversation applies from the next turn, in the same context, and the
  // conversation marks where it took effect.
  await invoke('extensions.create', { id: 'sound', kind: 'skill',
    metadata: { name: 'sound', description: 'Fixture skill', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# sound' }] });
  await invoke('extension_bindings.create', { id: 'shared', scope: { type: 'global' }, allow: ['sound'] });
  await input.fill(secondText);
  await input.press('Enter');
  await page.getByText('Synthetic answer', { exact: true }).nth(1).waitFor();
  const notice = page.locator('.chat-turn').filter({ hasText: secondText }).locator('[data-extension-changes="1"]');
  assert.match(await notice.innerText(), /扩展已更新：新增 sound/);
  assert.equal(await page.locator('.chat-turn').filter({ hasText: secondText }).locator('.msg-tag', { hasText: '新上下文' }).count(), 0,
    'the change did not need a new context');

  // A rejected send drops the bubble and puts the message back in the box.
  rejectSends = true;
  await input.fill(rejectedText);
  await input.press('Enter');
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLElement>('.chat-input');
    return !!el && (el instanceof HTMLTextAreaElement ? el.value : el.textContent ?? '') !== '';
  });
  assert.equal(await readInputText(), rejectedText);
  await pending.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.chat-turn').filter({ hasText: rejectedText }).count(), 0);
  assert.deepEqual(errors, []);
});

test('skipped unready MCP shows on turn 1, EXTENSIONS_NOT_READY localizes cleanly, and /plan clears optimistically', { timeout: 45000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ext-ui-'));
  let cleanup = async () => {};
  t.after(async () => { await cleanup(); await fs.rm(directory, { recursive: true, force: true }); });
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const assetsRoot = path.join(directory, 'assets');
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const project = { ...fixture.config.workspace, name: 'Fixture Project', open: true };
  await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {ConversationDetail} from ${JSON.stringify(source + '/view-sessions.tsx')};
      const project = ${JSON.stringify(project)};
      window.appState = {go:()=>{}, project, projectTick:0, systemTick:0, projects:[project],
        route:{project:project.id,view:'sessions',item:'chat'}};
      createRoot(document.getElementById('root')).render(<ConversationDetail project={project}
        conversationId="chat" managementTick={0} onChanged={()=>{}} listToggle={null}/>);
    ` },
    plugins: [{ name: 'conversation-fixture', setup(builder) {
      builder.onLoad({ filter: /view-sessions\.tsx$/ }, async args => ({
        contents: (await fs.readFile(args.path, 'utf8')).replace('function ConversationDetail(', 'export function ConversationDetail('),
        loader: 'tsx', resolveDir: path.dirname(args.path),
      }));
      builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;' }));
    } }],
    bundle: true, outdir: assetsRoot, entryNames: 'app', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  await fs.writeFile(path.join(assetsRoot, 'index.html'), '<html><head></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  const cli = path.join(directory, 'agent.mjs');
  await fs.writeFile(cli, `
    import {createInterface} from 'node:readline';
    const emit = value => console.log(JSON.stringify(value));
    const nativeId = 'synthetic-ext-ui-thread';
    createInterface({input:process.stdin}).on('line', line => {
      const input = JSON.parse(line);
      if (input.type === 'control_request') {
        emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});
      } else if (input.type === 'user') {
        emit({type:'system',subtype:'init',session_id:nativeId});
        emit({...input,session_id:nativeId});
        emit({type:'assistant',message:{content:[{type:'text',text:'Answer ok'}]},session_id:nativeId});
        emit({type:'result',subtype:'success',session_id:nativeId,uuid:'result-'+input.uuid,is_error:false,result:'Answer ok'});
      }
    });
  `);
  const host = await Host.open(fixture.config);
  // This test intercepts HTTP /api/v1/rpc via Playwright page.route to hold/reject sends.
  const server = new WorkbenchServer(host, { assetsRoot, connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false, allowWsTransport: false });
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  let releaseSend = () => {};
  let holdAndReject = false;
  let sendGate = Promise.resolve();
  cleanup = async () => { releaseSend(); await browser.close(); await server.close(); await host.close(); };
  await host.listen();
  const launch = await server.listen();
  const invoke = (method: string, params: object) => server.backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });
  await invoke('agent_profiles.create', { id: 'profile', name: 'Synthetic Agent', provider: 'claude', node_id: 'local',
    executable: process.execPath, executable_args: [cli], model: 'synthetic', web_search: 'disabled' });
  await invoke('conversations.create', { id: 'chat', project_id: project.id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  await invoke('extensions.create', {
    id: 'unprobed-tool', kind: 'mcp', name: '未测工具', node_id: 'local', trust: 'owner_trusted',
    allowed_tools: ['echo'], transport: { type: 'stdio', command: process.execPath, args: ['unused.mjs'], cwd: process.cwd() },
  });
  await invoke('extension_bindings.create', { id: 'b-unprobed', scope: { type: 'project', target_id: project.id }, allow: ['unprobed-tool'] });

  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON() as { request_id: string; method: string };
    if (request.method === 'conversations.send' && holdAndReject) {
      await sendGate;
      return route.fulfill({
        status: 409,
        json: {
          api_version: '1', request_id: request.request_id, ok: false,
          error: { code: 'EXTENSIONS_NOT_READY', message: 'EXTENSION_SNAPSHOT_LIMIT', outcome: 'rejected' },
        },
      });
    }
    return route.continue();
  });

  await page.goto(launch.launch_url);
  const input = page.getByRole('textbox', { name: '消息' });
  const readInputText = () =>
    input.evaluate((el) =>
      el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.textContent ?? ''),
    );

  // Turn 1 with unprobed MCP sends cleanly and displays the skipped notice.
  await input.fill('第一轮消息');
  await input.press('Enter');
  await page.getByText('Answer ok', { exact: true }).waitFor();
  const skipNotice = page.locator('.chat-turn').filter({ hasText: '第一轮消息' }).locator('[data-extension-changes="1"]');
  assert.match(await skipNotice.innerText(), /部分扩展未就绪，本轮已跳过：未测工具/);

  // /plan <task> clears composer optimistically while gated, and restores on rejection.
  holdAndReject = true;
  sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
  await input.fill('/plan 检查扩展同步');
  await input.press('Enter');
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLElement>('.chat-input');
    return !!el && (el instanceof HTMLTextAreaElement ? el.value : el.textContent ?? '') === '';
  });
  assert.equal(await readInputText(), '', '/plan cleared composer optimistically before server response');
  releaseSend();
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLElement>('.chat-input');
    return !!el && ((el instanceof HTMLTextAreaElement ? el.value : el.textContent ?? '').includes('检查扩展同步'));
  });
  assert.match(await readInputText(), /\/plan\s+检查扩展同步/);
  assert.deepEqual(errors, []);
});
