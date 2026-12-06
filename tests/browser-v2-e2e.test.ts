import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Host } from '../packages/p0-host/src/host.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';

function createV2AppHtml(): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Crossnode Browser v2 E2E</title>
  <style>
    body { font-family: sans-serif; margin: 24px; background: white; color: #111; }
    @media (prefers-color-scheme: dark) {
      body { background: #111; color: #eee; }
    }
    #tooltip { display: none; padding: 6px; border: 1px solid #333; }
    #hover-box:hover + #tooltip { display: block; }
    .tall-spacer { height: 1400px; }
  </style>
</head>
<body>
  <h1>Browser v2 E2E App</h1>
  <form id="demo-form" onsubmit="event.preventDefault(); document.getElementById('status').textContent = 'Submitted: ' + document.getElementById('name-input').value + ':' + document.getElementById('agree-box').checked;">
    <label for="name-input">Full Name</label>
    <input id="name-input" aria-label="Full Name" type="text" />
    <label><input id="agree-box" type="checkbox" aria-label="Accept Terms" /> Accept Terms</label>
    <div id="custom-submit" role="button" tabindex="0" onclick="document.getElementById('demo-form').requestSubmit()">Submit Form</div>
  </form>
  <p id="status">Idle</p>
  <button id="spa-push" onclick="history.replaceState({}, '', '/spa-updated?tab=2'); document.getElementById('spa-note').textContent = 'SPA Replaced';">SPA Replace</button>
  <span id="spa-note">Initial</span>
  <button id="prompt-trigger" onclick="setTimeout(() => { const v = prompt('Enter code', 'init'); document.getElementById('dialog-out').textContent = String(v); }, 10);">Open Prompt</button>
  <span id="dialog-out">None</span>
  <button id="err-trigger" onclick="console.error('E2E_CONSOLE_ERR'); fetch('/api/boom');">Trigger Error</button>
  <div id="hover-box" role="button" tabindex="0">Hover Target</div>
  <div id="tooltip">Tooltip Visible</div>
  <div id="shadow-host"></div>
  <div class="tall-spacer"></div>
  <div id="bottom-marker">Bottom Reached</div>
  <script>
    const host = document.getElementById('shadow-host');
    const root = host.attachShadow({ mode: 'open' });
    const btn = document.createElement('button');
    btn.textContent = 'Shadow Action';
    btn.onclick = () => { document.getElementById('status').textContent = 'Shadow Clicked'; };
    root.appendChild(btn);
  </script>
</body>
</html>`;
}

test(
  'Browser v2 E2E: AXTree refs, diff, batch, eval, emulate, diagnostics, dialogs, SPA stability, and smart screenshots',
  { skip: process.platform !== 'win32', timeout: 60_000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-v2-e2e-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db, path.join(directory, 'state'));

    const server = createServer((req, res) => {
      if (req.url?.startsWith('/api/boom')) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(createV2AppHtml());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    t.after(async () => {
      await browsers.closeAll();
      await host.close();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      db.close();
      await fs.rm(directory, { recursive: true, force: true });
    });

    await browsers.create(host, {
      id: 'v2-main',
      url: origin + '/',
      channel: 'msedge',
      width: 1280,
      height: 800,
    });

    // 1. AXTree snapshot with short refs (including custom div[role="button"] and open Shadow DOM).
    const snap1 = await browsers.snapshot(host, 'v2-main', { detail: 'compact', max_elements: 60 });
    assert.ok(snap1.tree.includes('Browser v2 E2E App'));
    assert.ok(snap1.snapshot_id >= 1);
    assert.ok((snap1.doc_epoch ?? 0) >= 1);
    const nameInput = snap1.elements.find((e) => e.name === 'Full Name');
    const agreeBox = snap1.elements.find((e) => e.name === 'Accept Terms');
    const submitBtn = snap1.elements.find((e) => e.name === 'Submit Form');
    const spaBtn = snap1.elements.find((e) => e.name === 'SPA Replace');
    const promptBtn = snap1.elements.find((e) => e.name === 'Open Prompt');
    const errBtn = snap1.elements.find((e) => e.name === 'Trigger Error');
    assert.ok(nameInput?.ref, 'Expected short ref for Full Name textbox');
    assert.ok(agreeBox?.ref, 'Expected short ref for Accept Terms checkbox');
    assert.ok(submitBtn?.ref, 'Expected short ref for custom div[role="button"] Submit Form');
    assert.ok(spaBtn?.ref && promptBtn?.ref && errBtn?.ref);

    // 2. SPA history.replaceState must NOT bump doc_epoch or break subsequent ref actions.
    const docEpochBeforeSpa = snap1.doc_epoch;
    await browsers.action(host, 'v2-main', { action: 'click', ref: spaBtn.ref });
    const afterSpa = await browsers.snapshot(host, 'v2-main', { detail: 'compact', diff: true });
    assert.equal(afterSpa.doc_epoch, docEpochBeforeSpa, 'SPA replaceState must not invalidate doc_epoch');
    assert.equal(afterSpa.diff_applied, true, 'Same-document snapshot with diff:true should compute diff');

    // 3. Atomic browser_batch: fill + check + click custom role=button + wait_for text in ONE call!
    const batchRes = await browsers.batch(
      host,
      'v2-main',
      {
        steps: [
          { action: 'fill', ref: nameInput.ref, value: 'Alice' },
          { action: 'check', ref: agreeBox.ref },
          { action: 'click', ref: submitBtn.ref },
          { action: 'wait_for', wait_text: 'Submitted: Alice:true', timeout_ms: 5000 },
        ],
      },
      { detail: 'compact' },
    );
    assert.equal(batchRes.batch.executed_steps, 4);
    assert.equal(batchRes.batch.succeeded_steps, 4);
    assert.equal(batchRes.batch.failed_steps, 0);
    assert.equal(batchRes.batch.halted, false);
    assert.match('text' in batchRes ? batchRes.text : '', /Submitted: Alice:true/);

    // 4. Diagnostics (console error + HTTP 500) & non-blocking prompt dialog resolution + deadlock guard.
    await browsers.action(host, 'v2-main', { action: 'click', ref: errBtn.ref });
    await browsers.action(host, 'v2-main', { action: 'click', ref: promptBtn.ref });
    // While a JS modal dialog is open, non-dialog actions must fail immediately with BROWSER_DIALOG_PENDING (no deadlock!).
    await assert.rejects(
      () => browsers.action(host, 'v2-main', { action: 'wait_for', timeout_ms: 200 }),
      (err: unknown) => err instanceof CrossnodeError && err.code === 'BROWSER_DIALOG_PENDING',
    );
    const diagSnap = await browsers.snapshot(host, 'v2-main', { detail: 'compact' });
    assert.ok(
      diagSnap.diagnostics.console_errors.some((e) => e.text.includes('E2E_CONSOLE_ERR')),
      'Console error must surface in snapshot diagnostics',
    );
    assert.ok(
      diagSnap.diagnostics.failed_requests.some((r) => r.status === 500 && r.url.endsWith('/api/boom')),
      'HTTP 500 failed request must surface in snapshot diagnostics',
    );
    assert.equal(diagSnap.pending_dialog?.type, 'prompt');
    await browsers.action(host, 'v2-main', { action: 'dialog', accept: true, value: 'v2-code-42' });
    await browsers.action(host, 'v2-main', { action: 'wait_for', wait_text: 'v2-code-42', timeout_ms: 3000 });

    // 5. browser_eval returning structured JSON + infinite-loop termination leaving page alive.
    const evalRes = await browsers.evaluate(host, 'v2-main', {
      expression: '({ status: document.getElementById("status").textContent, dialog: document.getElementById("dialog-out").textContent })',
    });
    assert.deepEqual(evalRes.value, { status: 'Submitted: Alice:true', dialog: 'v2-code-42' });
    assert.equal(evalRes.truncated, false);
    await assert.rejects(
      () => browsers.evaluate(host, 'v2-main', { expression: '(() => { while (true) {} })()', timeout_ms: 300 }),
      (err: unknown) => err instanceof CrossnodeError && err.code === 'TIMEOUT',
    );
    // Page must still be responsive immediately after Runtime.terminateExecution.
    const evalAfterKill = await browsers.evaluate(host, 'v2-main', { expression: '1 + 41' });
    assert.equal(evalAfterKill.value, 42);

    // 5b. Upload hardening: .env files and missing files rejected before dispatch.
    await fs.writeFile(path.join(host.config.workspace.root, '.env'), 'SECRET=123\n', 'utf8');
    await assert.rejects(
      () => browsers.action(host, 'v2-main', { action: 'upload', selector: '#name', paths: ['.env'] }),
      (err: unknown) => err instanceof CrossnodeError && err.code === 'SCOPE_DENIED',
    );
    await assert.rejects(
      () => browsers.action(host, 'v2-main', { action: 'upload', selector: '#name', paths: ['missing-file.txt'] }),
      (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () => browsers.create(host, { id: 'bad-named-profile', url: `${origin}/`, channel: 'msedge', width: 800, height: 600, profile_mode: 'named' }),
      (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
    );

    // 6. browser_emulate (mobile preset + dark color scheme).
    const emuRes = await browsers.emulate(host, 'v2-main', { preset: 'mobile', color_scheme: 'dark' });
    assert.deepEqual(emuRes.viewport, { width: 390, height: 844 });
    assert.equal(emuRes.device_scale_factor, 2);
    const isDark = await browsers.evaluate(host, 'v2-main', {
      expression: 'window.matchMedia("(prefers-color-scheme: dark)").matches',
    });
    assert.equal(isDark.value, true);

    // 7. Smart screenshot: element ref crop + full_page auto-compressed <= 1 MiB.
    const freshSnap = await browsers.snapshot(host, 'v2-main', { detail: 'compact', max_elements: 60 });
    const freshSubmit = freshSnap.elements.find((e) => e.name === 'Submit Form')!;
    const elShot = await browsers.screenshot(host, 'v2-main', undefined, { ref: freshSubmit.ref });
    assert.ok(elShot.bytes > 0 && elShot.bytes <= 1024 * 1024);
    const fullShot = await browsers.screenshot(host, 'v2-main', undefined, { full_page: true, format: 'auto' });
    assert.ok(fullShot.bytes > 0 && fullShot.bytes <= 1024 * 1024);
  },
);

test(
  'Browser v2 E2E: Shared Browser Daemon serves 3 concurrent tabs on 1 daemon and persists project profiles across restarts',
  { skip: process.platform !== 'win32', timeout: 60_000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-v2-daemon-'));
    const stateDir = path.join(directory, 'state');
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const dbFile = path.join(directory, 'coordinator.sqlite');
    let db = new DatabaseSync(dbFile);
    let browsers = new Browsers(new Artifacts(db), db, stateDir);

    const server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Daemon Test</title><p id="out">ok</p>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    t.after(async () => {
      await browsers.closeAll().catch(() => {});
      await host.close().catch(() => {});
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      try { db.close(); } catch {}
      await fs.rm(directory, { recursive: true, force: true });
    });

    // Open 3 concurrent ephemeral tabs -> MUST share 1 Chromium daemon!
    await Promise.all([
      browsers.create(host, { id: 'eph-1', url: origin + '/1', channel: 'msedge', width: 800, height: 600, initial_snapshot: false }),
      browsers.create(host, { id: 'eph-2', url: origin + '/2', channel: 'msedge', width: 800, height: 600, initial_snapshot: false }),
      browsers.create(host, { id: 'eph-3', url: origin + '/3', channel: 'msedge', width: 800, height: 600, initial_snapshot: false }),
    ]);
    const listed = browsers.list(host);
    const daemonIds = new Set(listed.map((b) => b.daemon_id));
    assert.equal(daemonIds.size, 1, 'All 3 ephemeral tabs must share ONE Chromium daemon');
    assert.equal(browsers.daemonStats().daemon.ephemeralContexts, 3);

    // Open persistent project profile tab, write cookie + localStorage.
    await browsers.create(host, {
      id: 'proj-1',
      url: origin + '/login',
      channel: 'msedge',
      width: 800,
      height: 600,
      profile_mode: 'project',
      initial_snapshot: false,
    });
    await browsers.evaluate(host, 'proj-1', {
      expression: '(document.cookie = "session=persisted_v2; path=/; max-age=3600", localStorage.setItem("theme", "neon"), true)',
    });
    const projInfo = browsers.list(host).find((b) => b.id === 'proj-1')!;
    assert.equal(projInfo.isolated_profile, false);
    assert.ok(projInfo.profile_id);

    // Tear down entire Browsers instance & reopen fresh instance pointing at same DB + stateDir.
    await browsers.closeAll();
    db.close();
    db = new DatabaseSync(dbFile);
    browsers = new Browsers(new Artifacts(db), db, stateDir);

    await browsers.create(host, {
      id: 'proj-2',
      url: origin + '/dashboard',
      channel: 'msedge',
      width: 800,
      height: 600,
      profile_mode: 'project',
      initial_snapshot: false,
    });
    const restored = await browsers.evaluate(host, 'proj-2', {
      expression: '({ cookie: document.cookie, theme: localStorage.getItem("theme") })',
    });
    assert.deepEqual(restored.value, { cookie: 'session=persisted_v2', theme: 'neon' });
  },
);
