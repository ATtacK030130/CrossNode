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
import { chatSendPrefix } from '../packages/workbench/chat-storage-contract.ts';
import { createFixture } from '../scripts/fixture.ts';

const firstText = '原消息已到达 Host';
const nextText = '继续编辑的草稿';

test('conversation checks a delayed send by turn ID and retries an absent send only on explicit request', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-send-recovery-'));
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
  const launches = path.join(directory, 'launches.txt');
  await fs.writeFile(cli, `
    import {appendFileSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    const emit = value => console.log(JSON.stringify(value));
    const nativeId = 'synthetic-recovery-thread';
    createInterface({input:process.stdin}).on('line', line => {
      const input = JSON.parse(line);
      if (input.type === 'control_request') {
        emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});
      } else if (input.type === 'user') {
        appendFileSync(${JSON.stringify(launches)}, input.uuid + '\\n');
        emit({type:'system',subtype:'init',session_id:nativeId});
        emit({...input,session_id:nativeId});
        emit({type:'assistant',message:{content:[{type:'text',text:'Synthetic answer'}]},session_id:nativeId});
        emit({type:'result',subtype:'success',session_id:nativeId,uuid:'result-'+input.uuid,is_error:false,result:'Synthetic answer'});
      }
    });
  `);
  const host = await Host.open(fixture.config);
  // This test intercepts HTTP /api/v1/rpc via Playwright page.route to delay/drop sends.
  const server = new WorkbenchServer(host, { assetsRoot, connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false, allowWsTransport: false });
  cleanup = async () => { await server.close(); await host.close(); };
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  cleanup = async () => { await browser.close(); await server.close(); await host.close(); };
  await host.listen();
  const launch = await server.listen();
  const invoke = (method: string, params: object) => server.backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });
  await invoke('agent_profiles.create', { id: 'profile', name: 'Synthetic Agent', provider: 'claude', node_id: 'local',
    executable: process.execPath, executable_args: [cli], model: 'synthetic', web_search: 'disabled' });
  await invoke('conversations.create', { id: 'chat', project_id: project.id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  await invoke('conversations.create', { id: 'another-chat', project_id: project.id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => timeout(ms === 20_000 ? 2500 : ms);
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  type Request = { request_id: string; method: string; params: { id: string; turn_id?: string; text: string } };
  const sends: Request[] = [];
  const checks: string[] = [];
  let hideFirstFromTimeline = true;
  let releaseFirst!: () => void;
  const lateResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
  cleanup = async () => { releaseFirst(); await browser.close(); await server.close(); await host.close(); };
  let firstAccepted = false;
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON() as Request;
    if (request.method === 'conversations.messages') {
      if (request.params.turn_id) checks.push(request.params.turn_id);
      else if (hideFirstFromTimeline) return route.fulfill({ json: { api_version: '1', request_id: request.request_id, ok: true, data: [] } });
    }
    if (request.method !== 'conversations.send') return route.continue();
    sends.push(request);
    if (sends.length === 1) {
      const response = await route.fetch();
      firstAccepted = (await response.json()).ok === true;
      await lateResponse;
      await route.fulfill({ response }).catch(() => { /* Browser already stopped waiting. */ });
      return;
    }
    if (sends.length === 2) return; // Loss before this request reaches the Host.
    return route.continue();
  });
  await page.goto(launch.launch_url);
  const input = page.getByRole('textbox', { name: '消息' });
  const readInputText = () =>
    input.evaluate((el) =>
      el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.textContent ?? ''),
    );
  await input.fill(firstText);
  await input.press('Enter');
  await page.getByText('发送确认超时', { exact: true }).waitFor();
  assert.equal(firstAccepted, true);
  assert.equal(sends.length, 1);
  const [first] = sends;
  assert.ok(server.backend.db.prepare('SELECT 1 FROM workbench_chat_storage WHERE key=?').get(chatSendPrefix + first.request_id));
  const unrelated = await invoke('conversations.messages', { conversation_id: 'another-chat', turn_id: first.params.id }) as { data: unknown[] };
  assert.deepEqual(unrelated.data, []);
  await input.fill(nextText);
  await input.press('Enter');
  const check = page.getByRole('button', { name: '核对这条消息' });
  const firstLookup = page.waitForResponse(response => response.url().endsWith('/api/v1/rpc') &&
    response.request().postDataJSON().params.turn_id === first.params.id);
  await check.click();
  assert.equal((await (await firstLookup).json()).data[0].id, first.params.id);
  await check.waitFor({ state: 'hidden' });
  assert.deepEqual(checks, [first.params.id]);
  assert.equal(sends.length, 1, 'A lookup does not send the message again');
  assert.equal(await readInputText(), nextText);
  releaseFirst();
  hideFirstFromTimeline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('Synthetic answer', { exact: true }).waitFor();
  assert.equal((await fs.readFile(launches, 'utf8')).trim().split('\n').length, 1);

  await input.press('Enter');
  await page.getByText('发送确认超时', { exact: true }).waitFor();
  await check.click();
  const retry = page.getByRole('button', { name: '按原编号重试发送' });
  await retry.waitFor();
  assert.equal(sends.length, 2, 'Missing history cannot automatically retry a send');
  assert.equal(await readInputText(), nextText);
  await retry.click();
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLElement>('.chat-input');
    if (!el) return false;
    return el instanceof HTMLTextAreaElement ? el.value === '' : (el.textContent ?? '') === '';
  });
  assert.deepEqual(sends[2], sends[1]);
  assert.equal(server.backend.db.prepare('SELECT COUNT(*) AS count FROM conversation_turns WHERE conversation_id=?').get('chat')?.count, 2);
  assert.deepEqual(errors, []);
});
