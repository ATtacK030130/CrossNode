import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

const fixture = `
  import {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ChatComposer} from './packages/workbench/src/ui-conversation.tsx';
  import {CallTargetChips} from './packages/workbench/src/ui-agent-call.tsx';
  import {CallPanel} from './packages/workbench/src/ui-call-panel.tsx';
  import './packages/workbench/src/styles.css';
  import './packages/workbench/src/styles-chat.css';
  import './packages/workbench/src/styles-redesign.css';
  window.requests = [];
  window.failUploads = 0;
  window.follow = [];
  window.acceptFollow = true;
  let serial = 0;
  const efforts = ['low', 'high'].map((id) => ({id, name: id}));
  const catalog = {provider: 'codex', source: 'agent', reason: null, model_called: false, checked_at: '2026-12-24T00:00:00Z', current_model: 'm1', current_reasoning_effort: 'low',
    models: [{id: 'm1', name: 'M1', is_default: true, reasoning_efforts: efforts, default_reasoning_effort: 'low'}],
    cache: {status: 'hit', age_ms: 0, refreshing: false, identity: 'a'.repeat(64), content_version: 'a'.repeat(64), last_checked_at: '2026-12-24T00:00:00Z', changed_at: '2026-12-24T00:00:00Z'}};
  window.fetch = async (input, init) => {
    if (!init?.body || typeof init.body !== 'string') return new Response(new ReadableStream({start() {}}));
    const request = JSON.parse(init.body);
    const reply = (body) => Response.json({api_version: '1', request_id: request.request_id, ...body});
    window.requests.push(request);
    if (request.method === 'artifacts.import_file') {
      await new Promise((done) => setTimeout(done, 60));
      if (window.failUploads-- > 0) return reply({ok: false, error: {code: 'NETWORK', message: 'offline'}});
      const {name, mime_type} = request.params;
      const id = 'art-' + ++serial;
      return reply({ok: true, data: {id, name, mime_type, path: 'inputs/' + name, bytes: 10, kind: mime_type.startsWith('image/') ? 'image' : 'file'}});
    }
    if (request.method === 'agent_profiles.models') return reply({ok: true, data: catalog});
    if (request.method === 'conversations.interject') return reply({ok: true, data: {...request.params, status: 'queued', attachments: [], delivery: null, sequence: 1, created_at: '2026-12-24T00:00:00Z', updated_at: '2026-12-24T00:00:00Z'}});
    return reply({ok: true, data: []});
  };
  const profile = (id, name, provider) => ({id, name, provider, revision: 1, model: null, node_id: 'local', executable: 'C:/agents/' + provider + '.exe', native_config: {kind: provider}});
  const codex = profile('codex1', 'Codex', 'codex');
  const seatOf = (item, over = {}) => ({key: 'seat-' + item.id, profile: item, model: null, modelProvider: null, effort: null, permissionMode: 'full_access', text: '', reusesContext: false, ...over});
  function Composer() {
    const [seats, setSeats] = useState([seatOf(codex), seatOf(profile('agy1', 'Antigravity', 'antigravity'))]);
    window.seats = seats;
    window.setSeats = (ids) => setSeats(ids.map(([id, name, provider]) => seatOf(profile(id, name, provider))));
    const main = useRef(null);
    return <ChatComposer attachmentProjectId='work' draftKey='main' mainSegmentRef={main} onSend={async () => true}
      targets={seats.length ? <CallTargetChips projectId='work' conversationId='chat' seats={seats} mainSegment={main}
        onUpdateSeat={(key, patch) => setSeats((now) => now.map((seat) => seat.key === key ? {...seat, ...patch} : seat))}
        onRemoveSeat={(key) => setSeats((now) => now.filter((seat) => seat.key !== key))} /> : null} />;
  }
  const call = (id, status) => ({id, batch_id: 'b', project_id: 'work', host_conversation_id: 'chat', seat_id: 's1', sidecar_conversation_id: 'side', sidecar_turn_id: id, agent_profile_id: 'codex1', agent_name: 'Codex', provider: 'codex',
    anchor_turn_id: null, placement: 'after', message_turn_id: null, order_index: 0, included: true, synced_to_turn_id: null, runtime_options: {model: 'm1', reasoning_effort: 'low'}, permission_mode: 'full_access', status, text: 'look', assistant_text: status === 'running' ? '' : 'done',
    attachments: [], session: null, error: null, output_truncated: false, changed_files: [], created_at: '2026-12-24T00:00:00Z', updated_at: '2026-12-24T00:00:00Z', timing: {accepted_at: '2026-12-24T00:00:00Z'}});
  function Panel() {
    const [calls, setCalls] = useState([call('c1', 'succeeded')]);
    window.setCalls = (list) => setCalls(list.map(([id, status]) => call(id, status)));
    const seat = {id: 's1', agent_profile_id: 'codex1', sidecar_conversation_id: 'side', sidecar_revision: 3, interjection_capability: {supported: true}};
    return <aside className='call-panel' data-docked='1' style={{height: 600}}>
      <CallPanel member={{seat, name: 'Codex', provider: 'codex', model: 'm1', activeCall: null, lastStatus: 'succeeded', unread: 0, unreadFailed: false}}
        calls={calls} projectId='work' focus={{nonce: 0}} mainActive={false} readOnly={false} busy={false} draftKey='chat:s1'
        seat={seatOf(codex, {model: 'm1', effort: 'low', reusesContext: true})}
        followError={null} onClearFollowError={() => {}} recordsHref={() => undefined} feedback={() => undefined} renderChanges={() => null}
        onClose={() => {window.panelClosed = true}} onJump={() => {}} onStop={() => {}} onToggleIncluded={() => {}} onContinue={() => {}}
        onFollowUp={async (text, extra) => {window.follow.push({text, ...extra}); return window.acceptFollow}} />
    </aside>;
  }
  createRoot(document.getElementById('root')).render(<div style={{display: 'flex', gap: 24, alignItems: 'flex-end', height: 660}}>
    <div style={{width: 560, flex: 'none'}}><Composer /></div>{location.pathname === '/panel' ? <Panel /> : null}</div>);
`;

async function openFixture(t: TestContext, route: '/' | '/panel') {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: fixture },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const page = await browser.newPage({ viewport: { width: 1040, height: 700 }, deviceScaleFactor: 1.5 });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://localhost/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html data-locale="zh-CN" data-theme="light"><body style="margin:0"><div id="root"></div></body></html>' }));
  await page.goto('http://localhost' + route);
  await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text });
  await page.locator('.pk-token').first().waitFor();
  return { page, errors };
}

/** Pastes or drops made-up files the way the browser would hand them over. */
const give = (page: Page, selector: string, type: 'paste' | 'drop' | 'dragover', names: string[]) =>
  page.locator(selector).first().evaluate((element, { type, names }) => {
    const data = new DataTransfer();
    for (const name of names) data.items.add(new File(['x'], name, { type: name.endsWith('.png') ? 'image/png' : 'text/plain' }));
    const box = element.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + 10 };
    element.dispatchEvent(type === 'paste'
      ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      : new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, ...at }));
  }, { type, names });
const away = async (page: Page) => {
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => !document.querySelector('.pk-orbit'));
};
const pick = async (page: Page, face: string, choice: 'settings' | 'files' | 'add') => {
  await away(page);
  await page.locator(face).first().hover();
  await page.locator('.pk-orbit[data-ready]').waitFor({ state: 'attached' });
  await page.locator(`.pk-choice[data-choice=${choice}]`).click();
};

test('a capsule keeps its settings and files inside the agent\'s face', { timeout: 60000 }, async (t) => {
  const opened = await openFixture(t, '/');
  if (!opened) return;
  const { page, errors } = opened;
  const face = '.call-seg[data-provider=codex] .pk-token';
  const badge = page.locator(face + ' .pk-disc > .pk-count[data-shown]');

  await t.test('pasted files are counted on the face and reach the seat', async () => {
    await give(page, '.call-seg[data-provider=codex] textarea', 'paste', ['a.png', 'b.txt']);
    await page.waitForFunction(() => (window as any).seats[0].attachmentIds?.length === 2 && !(window as any).seats[0].attachmentsPending);
    await page.waitForFunction((face) => document.querySelector(face + ' .pk-count[data-shown]')?.textContent === '2', face);
    assert.equal(await page.locator('.pk-fly').count(), 0, 'nothing is left flying');
    assert.equal(await page.locator('.call-seg .chat-attachments').count(), 0, 'the capsule itself stays one line');
    assert.equal(await page.evaluate(() => (window as any).seats[1].attachmentIds?.length ?? 0), 0);
  });

  await t.test('hovering lifts the face by whole device pixels without resizing it, and lands where it began', async () => {
    await away(page);
    // The files that just landed press the face down for a moment.
    await page.waitForFunction((face) => !document.querySelector<HTMLElement>(face + ' .pk-disc')!.style.translate, face);
    const measure = () => page.locator(face + ' .pk-disc').evaluate((node) => { const box = node.getBoundingClientRect(); return { top: box.top, width: box.width, height: box.height }; });
    const rest = await measure();
    await page.evaluate((face) => {
      const log: number[] = (window as any).tops = [];
      const tick = () => { log.push(document.querySelector(face + ' .pk-disc')!.getBoundingClientRect().top); (window as any).recorder = requestAnimationFrame(tick); };
      tick();
    }, face);
    await page.locator(face).hover();
    await page.locator('.pk-orbit[data-ready]').waitFor({ state: 'attached' });
    await page.waitForTimeout(450);
    const up = await measure();
    assert.equal(up.width, rest.width);
    assert.equal(up.height, rest.height);
    const lift = (rest.top - up.top) * 1.5;
    assert.ok(lift > 3 && Math.abs(lift - Math.round(lift)) < 0.02, 'rises by ' + lift + ' device pixels');
    await away(page);
    await page.waitForTimeout(450);
    assert.ok(Math.abs((await measure()).top - rest.top) < 0.01);
    const tops = await page.evaluate(() => { cancelAnimationFrame((window as any).recorder); return (window as any).tops as number[]; });
    const turns = tops.slice(2).filter((top, i) => (top - tops[i + 1]) * (tops[i + 1] - tops[i]) < -1e-6).length;
    assert.equal(turns, 0, 'up once, down once, never back and forth');
  });

  await t.test('the three choices open the files, the settings and the file chooser', async () => {
    await pick(page, face, 'files');
    const files = page.locator('.pk-files');
    await files.waitFor();
    assert.equal(await files.locator('.pk-grid li').count(), 1);
    assert.match(await files.locator('.pk-list li').innerText(), /b\.txt/);
    await files.getByRole('button', { name: '移除 b.txt' }).click();
    await page.keyboard.press('Escape');
    await files.waitFor({ state: 'detached' });
    await page.waitForFunction(() => (window as any).seats[0].attachmentIds.length === 1);

    await pick(page, face, 'settings');
    await page.locator('.call-seat-menu').getByRole('menuitemradio', { name: /只读/ }).click();
    assert.equal(await page.evaluate(() => (window as any).seats[0].permissionMode), 'read_only');
    assert.equal(await page.locator(face + ' .pk-lock').count(), 1);
    await page.keyboard.press('Escape');

    await away(page);
    await page.locator(face).hover();
    await page.locator('.pk-orbit[data-ready]').waitFor({ state: 'attached' });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.pk-choice[data-choice=add]').click()]);
    await chooser.setFiles([{ name: 'c.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await page.waitForFunction(() => (window as any).seats[0].attachmentIds.length === 2);
  });

  await t.test('keyboard alone reaches the files and gives the focus back', async () => {
    await away(page);
    await page.locator(face).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (document.activeElement as HTMLElement)?.dataset.choice === 'settings');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('pk-files'));
    await page.keyboard.press('Escape');
    await page.waitForFunction((face) => document.activeElement === document.querySelector(face), face);
  });

  await t.test('a failed upload is named, blocks sending and can be retried', async () => {
    await page.evaluate(() => { (window as any).failUploads = 1; });
    await give(page, '.call-seg[data-provider=codex] textarea', 'paste', ['d.txt']);
    await page.locator('.call-seg .pk-note').waitFor();
    assert.equal(await badge.innerText(), '!');
    assert.equal(await page.evaluate(() => (window as any).seats[0].attachmentsPending), true);
    await page.locator('.pk-note').getByRole('button', { name: '查看' }).click();
    await page.locator('.pk-files .pk-retry').click();
    await page.waitForFunction(() => (window as any).seats[0].attachmentIds.length === 3 && !(window as any).seats[0].attachmentsPending);
    assert.equal(await page.locator('.pk-note').count(), 0);
    await page.keyboard.press('Escape');
  });

  await t.test('the main + is always the main line\'s and never moves', async () => {
    await page.locator('.call-seg[data-provider=codex] textarea').focus();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.chat-attach-inside').click()]);
    await chooser.setFiles([{ name: 'main.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await page.locator('.chat-composer .chat-attachment').waitFor();
    assert.equal(await page.evaluate(() => (window as any).seats[0].attachmentIds.length), 3);
    const offset = () => page.evaluate(() => document.querySelector('.chat-attach-inside')!.getBoundingClientRect().top - document.querySelector('.chat-input-row')!.getBoundingClientRect().top);
    const withCapsules = await offset();
    await page.evaluate(() => (window as any).setSeats([]));
    await page.locator('.call-seg').first().waitFor({ state: 'detached' });
    assert.equal(await offset(), withCapsules);
    const inBox = await page.evaluate(() => document.querySelector('.chat-composer-box')!.getBoundingClientRect().bottom - document.querySelector('.chat-attach-inside')!.getBoundingClientRect().bottom);
    assert.ok(Math.abs(inBox - 10) <= 1, 'without capsules it keeps its old place, got ' + inBox);
  });

  await t.test('two agents with the same face keep their names, and a drag says who gets the files', async () => {
    await page.evaluate(() => (window as any).setSeats([['codex1', 'Codex', 'codex'], ['codex2', 'Codex 审阅', 'codex'], ['agy1', 'Antigravity', 'antigravity']]));
    await page.locator('.call-seg').nth(2).waitFor();
    assert.deepEqual(await page.locator('.pk-name').allInnerTexts(), ['Codex', 'Codex 审阅']);
    await give(page, '.call-seg[data-provider=antigravity]', 'dragover', ['a.png']);
    assert.deepEqual(await page.locator('.drop-label:visible').allInnerTexts(), ['给主会话', '给 Codex', '给 Codex 审阅', '给 Antigravity']);
    await give(page, '.call-seg[data-provider=antigravity]', 'drop', ['a.png']);
    await page.waitForFunction(() => (window as any).seats[2].attachmentIds?.length === 1);
    assert.equal(await page.locator('.drop-label:visible').count(), 0);
  });
  assert.deepEqual(errors, []);
});

test('the collaborator panel sends files and changed settings from the same face', { timeout: 60000 }, async (t) => {
  const opened = await openFixture(t, '/panel');
  if (!opened) return;
  const { page, errors } = opened;
  const face = '.call-panel .pk-token';
  const send = page.locator('.call-panel-send');
  const settings = page.locator('.call-panel-settings');
  const count = () => page.locator(face + ' .pk-disc > .pk-count[data-shown]').count();

  // A drop anywhere on the panel counts, and a message may be files alone.
  assert.equal(await send.isDisabled(), true);
  assert.deepEqual(await send.evaluate((node) => { const style = getComputedStyle(node); return [style.width, style.height, style.borderRadius]; }), ['30px', '30px', '50%'], 'round, like the box it sits in');
  await give(page, '.call-panel-body', 'dragover', ['a.png']);
  await page.locator('.call-panel-drop').waitFor();
  await give(page, '.call-panel-body', 'drop', ['a.png']);
  await page.locator('.call-panel-send:enabled').waitFor();
  assert.equal(await page.locator('.call-panel-drop').count(), 0);
  assert.equal(await page.locator('.chat-composer .chat-attachment-error').count(), 0, 'the main composer does not refuse a drop the panel took');

  // Settings change right here, and only for the next follow-up.
  assert.match(await settings.innerText(), /沿用上次设置：m1 · low · 完全权限/);
  await pick(page, face, 'settings');
  const menu = page.locator('.call-seat-menu');
  await menu.getByRole('radio', { name: '高' }).or(menu.getByRole('radio', { name: 'high' })).first().click();
  await menu.getByRole('menuitemradio', { name: /只读/ }).click();
  assert.equal(await menu.getByText('移除协作者').count(), 0);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => (window as any).panelClosed), undefined, 'Escape closes the menu, not the panel');
  assert.match(await settings.innerText(), /下次追问使用：m1 · high · 只读/);

  // A follow-up that did not go out keeps everything.
  await page.evaluate(() => { (window as any).acceptFollow = false; });
  await send.click();
  await page.waitForFunction(() => (window as any).follow.length === 1);
  await page.locator('.call-panel-send:enabled').waitFor();
  assert.equal(await count(), 1);

  // A message into a running call carries files too, and leaves the changed settings waiting.
  await page.evaluate(() => (window as any).setCalls([['c1', 'succeeded'], ['c2', 'running']]));
  await send.click();
  await page.waitForFunction(() => (window as any).requests.some((r: any) => r.method === 'conversations.interject'));
  const interject = await page.evaluate(() => (window as any).requests.find((r: any) => r.method === 'conversations.interject').params);
  assert.deepEqual(interject.attachments, [{ artifact_id: 'art-1' }]);
  assert.equal(interject.text, '');
  await page.waitForFunction((face) => !document.querySelector(face + ' .pk-disc > .pk-count[data-shown]'), face);
  await page.evaluate(() => (window as any).setCalls([['c1', 'succeeded'], ['c2', 'succeeded'], ['c3', 'succeeded']]));
  assert.match(await settings.innerText(), /下次追问使用：m1 · high · 只读/);

  // The follow-up takes text, files and settings; once its call is listed the settings are the last call's again.
  await page.evaluate(() => { (window as any).acceptFollow = true; });
  await give(page, '.call-panel textarea', 'paste', ['b.txt']);
  await page.locator('.call-panel textarea').fill('check this');
  await page.locator('.call-panel-send:enabled').waitFor();
  await page.locator('.call-panel textarea').press('Enter');
  await page.waitForFunction(() => (window as any).follow.length === 2);
  assert.deepEqual(await page.evaluate(() => (window as any).follow[1]), { text: 'check this', attachmentIds: ['art-2'], settings: { effort: 'high', permissionMode: 'read_only' } });
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.call-panel textarea')!.value === '');
  assert.equal(await count(), 0);
  assert.match(await settings.innerText(), /high · 只读/);
  await page.evaluate(() => (window as any).setCalls([['c3', 'succeeded'], ['c4', 'running']]));
  await page.waitForFunction(() => /沿用上次设置/.test(document.querySelector('.call-panel-settings')!.textContent!));

  // In a narrow window the panel starts at the edge; every choice stays inside it and clear of the face.
  await page.evaluate(() => { document.querySelector<HTMLElement>('#root > div > div')!.style.display = 'none'; });
  await away(page);
  await page.locator(face).hover();
  await page.locator('.pk-orbit[data-ready]').waitFor({ state: 'attached' });
  await page.waitForTimeout(500);
  const disc = (await page.locator(face + ' .pk-disc').boundingBox())!;
  assert.ok(disc.x < 30, 'the face is near the edge, at ' + disc.x);
  for (const choice of await page.locator('.pk-choice').all()) {
    const box = (await choice.boundingBox())!;
    assert.ok(box.x >= 4, 'inside the window, at ' + box.x);
    assert.ok(box.y + box.height <= disc.y + 1, 'above the face');
  }
  assert.deepEqual(errors, []);
});
