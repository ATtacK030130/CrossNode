import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright-core';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { BrowserAxTracker } from '../packages/coordinator/src/browser-ax.ts';
import { BrowserObserver } from '../packages/coordinator/src/browser-observer.ts';
import { testBrowser } from './helpers/browser.ts';

async function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (parsed.pathname === '/api/fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal failure' }));
      return;
    }

    if (parsed.pathname === '/page-two') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>Second Page</title></head>
  <body>
    <h1>Page Two</h1>
    <button id="back-btn">Go Back</button>
  </body>
</html>`);
      return;
    }

    if (parsed.pathname === '/ax') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>AX Fixture</title></head>
  <body>
    <main id="app">
      <h1>Control Deck</h1>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="System Logo" width="10" height="10" />
      <section id="form-region">
        <label for="email-input">Email</label>
        <input id="email-input" type="text" value="alice@example.com" />
        <label><input id="agree-cb" type="checkbox" checked /> Agree Terms</label>
        <label for="plan-select">Plan</label>
        <select id="plan-select">
          <option value="free">Free</option>
          <option value="pro" selected>Pro</option>
        </select>
        <div id="custom-btn" role="button" tabindex="0">Launch Rocket</div>
        <button id="disabled-btn" disabled>Locked Action</button>
        <button id="removable-btn">Temporary Button</button>
        <div style="display: none"><button id="hidden-btn">Hidden Secret</button></div>
      </section>
      <div id="shadow-host"></div>
      <p id="status-line">Status: idle</p>
      <div id="click-log"></div>
    </main>
    <script>
      const log = document.getElementById('click-log');
      document.getElementById('custom-btn').addEventListener('click', () => {
        log.dataset.customClicked = 'yes';
        document.getElementById('status-line').textContent = 'Status: launched';
      });
      const host = document.getElementById('shadow-host');
      const shadow = host.attachShadow({ mode: 'open' });
      const sBtn = document.createElement('button');
      sBtn.id = 'shadow-action';
      sBtn.textContent = 'Shadow Trigger';
      sBtn.addEventListener('click', () => {
        log.dataset.shadowClicked = 'yes';
      });
      shadow.appendChild(sBtn);
    </script>
  </body>
</html>`);
      return;
    }

    if (parsed.pathname === '/observer') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>Observer Fixture</title></head>
  <body>
    <h1>Observer Page</h1>
    <button id="confirm-btn">Open Confirm</button>
    <button id="prompt-btn">Open Prompt</button>
    <button id="alert-btn">Open Alert</button>
    <div id="dialog-result"></div>
    <script>
      const out = document.getElementById('dialog-result');
      document.getElementById('confirm-btn').addEventListener('click', () => {
        setTimeout(() => {
          out.dataset.confirm = String(window.confirm('Proceed with deploy?'));
        }, 0);
      });
      document.getElementById('prompt-btn').addEventListener('click', () => {
        setTimeout(() => {
          out.dataset.prompt = String(window.prompt('Enter token name', 'default-name'));
        }, 0);
      });
      document.getElementById('alert-btn').addEventListener('click', () => {
        setTimeout(() => {
          window.alert('Blocking alert!');
          out.dataset.alert = 'closed';
        }, 0);
      });
    </script>
  </body>
</html>`);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function waitFor<T>(
  fn: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  if (lastError) throw lastError;
  throw new Error('Timed out waiting for condition.');
}

test('BrowserAxTracker unit: CDP AXTree pruning, refs, diff, stale/not-found handling', async (t) => {
  let statusText = 'Status: idle';
  let extraButtonPresent = false;
  let removableConnected = true;
  let currentUrl = 'http://127.0.0.1:4123/ax';

  const mockCdp = {
    once() {},
    async detach() {},
    async send(method: string, params?: Record<string, unknown>) {
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'frame-main', url: currentUrl } } };
      }
      if (method === 'Accessibility.getFullAXTree') {
        const nodes: Array<Record<string, unknown>> = [
          {
            nodeId: '1',
            role: { value: 'RootWebArea' },
            name: { value: 'Unit Fixture' },
            childIds: ['2', '3', '10'],
          },
          {
            nodeId: '2',
            role: { value: 'heading' },
            name: { value: 'Control Deck' },
            properties: [{ name: 'level', value: { value: 1 } }],
            childIds: ['2a'],
          },
          {
            nodeId: '2a',
            role: { value: 'StaticText' },
            name: { value: 'Control Deck' },
          },
          {
            nodeId: '3',
            ignored: true,
            ignoredReasons: [{ name: 'uninteresting' }],
            role: { value: 'generic' },
            childIds: ['4', '5', '6', '7', '8', '9'],
          },
          {
            nodeId: '4',
            role: { value: 'button' },
            name: { value: 'Launch Rocket' },
            backendDOMNodeId: 101,
            properties: [{ name: 'focusable', value: { value: true } }],
          },
          {
            nodeId: '5',
            role: { value: 'checkbox' },
            name: { value: 'Agree Terms' },
            backendDOMNodeId: 102,
            properties: [{ name: 'checked', value: { value: 'true' } }],
          },
          {
            nodeId: '6',
            role: { value: 'button' },
            name: { value: 'Locked Action' },
            backendDOMNodeId: 103,
            properties: [{ name: 'disabled', value: { value: true } }],
          },
          {
            nodeId: '7',
            ignored: true,
            ignoredReasons: [{ name: 'notVisible' }],
            role: { value: 'button' },
            name: { value: 'Hidden Secret' },
            backendDOMNodeId: 104,
          },
          {
            nodeId: '8',
            role: { value: 'combobox' },
            name: { value: 'Plan' },
            value: { value: 'Pro' },
            backendDOMNodeId: 105,
          },
          {
            nodeId: '9',
            role: { value: 'StaticText' },
            name: { value: statusText },
          },
          {
            nodeId: '10',
            role: { value: 'generic' },
            childIds: extraButtonPresent ? ['11'] : [],
          },
        ];
        if (extraButtonPresent) {
          nodes.push({
            nodeId: '11',
            role: { value: 'button' },
            name: { value: 'Download Report' },
            backendDOMNodeId: 106,
          });
        }
        return { nodes };
      }
      if (method === 'DOM.describeNode') {
        const id = params?.backendNodeId as number;
        const map: Record<number, { localName: string; attributes: string[] }> = {
          101: { localName: 'div', attributes: ['id', 'custom-btn', 'role', 'button'] },
          102: { localName: 'input', attributes: ['id', 'agree-cb', 'type', 'checkbox'] },
          103: { localName: 'button', attributes: ['id', 'disabled-btn'] },
          105: { localName: 'select', attributes: ['id', 'plan-select'] },
          106: { localName: 'button', attributes: ['id', 'dl-btn'] },
        };
        return { node: map[id] ?? { localName: 'div', attributes: [] } };
      }
      if (method === 'DOM.getBoxModel') {
        return { model: { border: [10, 20, 110, 20, 110, 50, 10, 50] } };
      }
      if (method === 'DOM.resolveNode') {
        const id = params?.backendNodeId as number;
        if (id === 103 && !removableConnected) {
          throw new Error('No node with given id found');
        }
        return { object: { objectId: `obj-${id}` } };
      }
      if (method === 'Runtime.callFunctionOn') {
        const objectId = params?.objectId as string;
        const args = (params?.arguments as Array<{ value: string }>) ?? [];
        if (objectId === 'obj-103' && !removableConnected) {
          return { result: { value: false } };
        }
        if (args[0]?.value) {
          bridgedGlobals.set(args[0].value, { objectId });
        }
        return { result: { value: true } };
      }
      if (method === 'Runtime.releaseObject' || method === 'DOM.scrollIntoViewIfNeeded') {
        return {};
      }
      throw new Error(`Unexpected CDP method: ${method}`);
    },
  };

  const bridgedGlobals = new Map<string, { objectId: string }>();
  const mockFrame = {
    async evaluateHandle(_fn: unknown, key: string) {
      const hit = bridgedGlobals.get(key);
      bridgedGlobals.delete(key);
      return {
        asElement: () => (hit ? { __mockId: hit.objectId, async dispose() {} } : null),
        async dispose() {},
      };
    },
  };
  const mockPage = {
    url: () => currentUrl,
    title: async () => 'Unit Fixture',
    locator: () => ({
      count: async () => 1,
      innerText: async () => `Control Deck\n${statusText}`,
    }),
    mainFrame: () => mockFrame,
    frames: () => [mockFrame],
    evaluate: async () => undefined,
    context: () => ({
      newCDPSession: async () => mockCdp,
    }),
  } as unknown as Page;

  const tracker = new BrowserAxTracker();
  t.after(() => tracker.dispose());

  const first = await tracker.capture(mockPage, 1, { diff: true });
  assert.equal(first.diff_applied, false);
  assert.ok(first.tree.includes('heading "Control Deck" [level=1]'));
  assert.ok(!first.tree.includes('Hidden Secret'));
  assert.equal(first.refs.length, 4);
  assert.equal(first.refs[0]!.ref, 'e1');
  assert.equal(first.refs[0]!.tag, 'div');
  assert.equal(first.refs[1]!.checked, true);
  assert.equal(first.refs[2]!.disabled, true);
  assert.equal(first.refs[3]!.value, 'Pro');
  assert.deepEqual(first.refs[0]!.bbox, { x: 10, y: 20, width: 100, height: 30 });

  // Resolve ref e1 -> element + center.
  const resolved = await tracker.resolveRef(mockPage, 'e1', 1);
  assert.ok(resolved.element);
  assert.deepEqual(resolved.center, { x: 60, y: 35 });

  // Diff with no changes.
  const unchanged = await tracker.capture(mockPage, 1, { diff: true });
  assert.equal(unchanged.diff_applied, true);
  assert.equal(unchanged.tree, '(no changes)');

  // Mutate and capture diff.
  statusText = 'Status: completed';
  extraButtonPresent = true;
  const diffSnap = await tracker.capture(mockPage, 1, { diff: true });
  assert.equal(diffSnap.diff_applied, true);
  assert.equal(diffSnap.diff_base_snapshot_id, unchanged.snapshot_id);
  assert.ok(diffSnap.tree.includes('[-] - text "Status: idle"'));
  assert.ok(diffSnap.tree.includes('[+] - text "Status: completed"'));
  assert.ok(diffSnap.tree.includes('[+] - button "Download Report" [ref=e5]'));

  // Removed element -> STALE_REF.
  removableConnected = false;
  await assert.rejects(
    () => tracker.resolveRef(mockPage, 'e3', 1),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'STALE_REF',
  );

  // Unknown ref -> REF_NOT_FOUND.
  await assert.rejects(
    () => tracker.resolveRef(mockPage, 'e999', 1),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'REF_NOT_FOUND',
  );

  // Navigation / docEpoch bump -> STALE_REF.
  currentUrl = 'http://127.0.0.1:4123/next';
  tracker.clearForNavigation();
  await assert.rejects(
    () => tracker.resolveRef(mockPage, 'e1', 2),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'STALE_REF',
  );
});

test('BrowserObserver unit: ring buffers, URL redaction, cursor draining, and non-blocking dialog', async () => {
  const emitter = new EventEmitter();
  const mockPage = emitter as unknown as Page;
  const observer = new BrowserObserver(mockPage);

  emitter.emit('console', {
    type: () => 'log',
    text: () => 'ignored',
    location: () => ({ url: 'http://127.0.0.1/app.js', lineNumber: 1 }),
  });
  emitter.emit('console', {
    type: () => 'error',
    text: () => `ERR_${'a'.repeat(600)}`,
    location: () => ({ url: 'http://user:pass@127.0.0.1:3000/app.js?secret=1', lineNumber: 42 }),
  });
  emitter.emit('pageerror', new Error('Uncaught boom'));
  emitter.emit('response', {
    status: () => 500,
    statusText: () => 'Internal Server Error',
    url: () => 'https://alice:pw@api.example.com/v1/fail?api_key=secret123#frag',
    request: () => ({ method: () => 'POST', resourceType: () => 'fetch' }),
  });

  const snap1 = observer.snapshot();
  assert.equal(snap1.console_errors.length, 1);
  assert.ok(snap1.console_errors[0]!.text.length <= 500);
  assert.equal(snap1.console_errors[0]!.url, 'http://127.0.0.1:3000/app.js');
  assert.equal(snap1.page_errors.length, 1);
  assert.equal(snap1.failed_requests.length, 1);
  assert.equal(snap1.failed_requests[0]!.url, 'https://api.example.com/v1/fail');
  assert.equal(snap1.dropped, false);

  // Cursor drain returns empty until a new event arrives.
  const snap2 = observer.snapshot(snap1.next_diag_seq);
  assert.equal(snap2.console_errors.length, 0);
  assert.equal(snap2.page_errors.length, 0);
  assert.equal(snap2.failed_requests.length, 0);

  // Ring buffer overflow (>50 console errors).
  const cursorBeforeOverflow = snap1.next_diag_seq;
  for (let i = 0; i < 60; i++) {
    emitter.emit('console', {
      type: () => 'warning',
      text: () => `warn-${i}`,
      location: () => ({}),
    });
  }
  const overflowSnap = observer.snapshot(cursorBeforeOverflow, 100);
  assert.equal(overflowSnap.dropped, true);
  assert.equal(overflowSnap.console_errors.length, 50);

  // Dialog accept with promptText and dispose auto-dismiss.
  let acceptedWith: string | undefined;
  let dismissedCount = 0;
  emitter.emit('dialog', {
    type: () => 'prompt',
    message: () => 'Enter name',
    defaultValue: () => 'anon',
    accept: async (val?: string) => {
      acceptedWith = val;
    },
    dismiss: async () => {
      dismissedCount++;
    },
  });
  assert.equal(observer.snapshot().pending_dialog?.type, 'prompt');
  await observer.resolveDialog(true, 'hello');
  assert.equal(acceptedWith, 'hello');
  assert.equal(observer.snapshot().pending_dialog, null);

  await assert.rejects(
    () => observer.resolveDialog(false),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
  );

  // Unanswered dialog auto-dismissed on dispose().
  emitter.emit('dialog', {
    type: () => 'confirm',
    message: () => 'Pending confirm',
    defaultValue: () => '',
    accept: async () => {},
    dismiss: async () => {
      dismissedCount++;
    },
  });
  assert.equal(observer.snapshot().pending_dialog?.type, 'confirm');
  await observer.dispose();
  assert.equal(dismissedCount, 1);
  assert.equal(observer.snapshot().pending_dialog, null);
});

test('BrowserAxTracker extracts AXTree with custom roles, states, shadow DOM, and selector scoping', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const server = await startFixtureServer();
  t.after(() => server.close());

  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const tracker = new BrowserAxTracker();
  t.after(() => tracker.dispose());

  await page.goto(`${server.origin}/ax`, { waitUntil: 'load' });
  const snap = await tracker.capture(page, 1, { detail: 'compact' });

  assert.equal(snap.doc_epoch, 1);
  assert.equal(snap.title, 'AX Fixture');
  assert.equal(snap.diff_applied, false);
  assert.ok(snap.tree.includes('heading "Control Deck" [level=1]'), `Unexpected tree:\n${snap.tree}`);
  assert.ok(snap.tree.includes('img "System Logo"'), `Expected named img in tree:\n${snap.tree}`);
  assert.ok(!snap.tree.includes('Hidden Secret'), 'Hidden element should be filtered by default');

  const emailRef = snap.refs.find((r) => r.role === 'textbox' && r.name === 'Email');
  assert.ok(emailRef, `Missing textbox ref in ${JSON.stringify(snap.refs)}`);
  assert.equal(emailRef.value, 'alice@example.com');
  assert.equal(emailRef.tag, 'input');

  const checkboxRef = snap.refs.find((r) => r.role === 'checkbox' && r.name === 'Agree Terms');
  assert.ok(checkboxRef, 'Missing checkbox ref');
  assert.equal(checkboxRef.checked, true);

  const selectRef = snap.refs.find((r) => r.role === 'combobox' && r.name === 'Plan');
  assert.ok(selectRef, 'Missing combobox ref');
  assert.equal(selectRef.value, 'Pro');

  const customBtnRef = snap.refs.find((r) => r.role === 'button' && r.name === 'Launch Rocket');
  assert.ok(customBtnRef, 'Missing div[role="button"] ref');
  assert.equal(customBtnRef.tag, 'div');
  assert.match(customBtnRef.ref, /^e\d+$/);

  const disabledBtnRef = snap.refs.find((r) => r.role === 'button' && r.name === 'Locked Action');
  assert.ok(disabledBtnRef, 'Missing disabled button ref');
  assert.equal(disabledBtnRef.disabled, true);
  assert.ok(snap.tree.includes('disabled'), 'Tree should render disabled marker');

  const shadowBtnRef = snap.refs.find((r) => r.role === 'button' && r.name === 'Shadow Trigger');
  assert.ok(shadowBtnRef, `Missing open Shadow DOM button ref in ${JSON.stringify(snap.refs)}`);

  // Verify backward-compatible elements array carries ref + role + states.
  const disabledEl = snap.elements.find((e) => e.ref === disabledBtnRef.ref);
  assert.ok(disabledEl);
  assert.equal(disabledEl.role, 'button');
  assert.equal(disabledEl.disabled, true);
  assert.equal(disabledEl.id, 'disabled-btn');

  // Verify selector scoping restricts extraction and rejects non-unique selectors.
  const scoped = await tracker.capture(page, 1, { selector: '#form-region' });
  assert.ok(scoped.refs.some((r) => r.name === 'Launch Rocket'));
  assert.ok(!scoped.refs.some((r) => r.name === 'Shadow Trigger'));

  await assert.rejects(
    () => tracker.capture(page, 1, { selector: '#does-not-exist' }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );
});

test('BrowserAxTracker resolves short refs to real clickable elements and detects STALE_REF', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const server = await startFixtureServer();
  t.after(() => server.close());

  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const tracker = new BrowserAxTracker();
  t.after(() => tracker.dispose());

  await page.goto(`${server.origin}/ax`, { waitUntil: 'load' });
  const snap = await tracker.capture(page, 1);

  const customBtnRef = snap.refs.find((r) => r.name === 'Launch Rocket');
  const shadowBtnRef = snap.refs.find((r) => r.name === 'Shadow Trigger');
  const removableBtnRef = snap.refs.find((r) => r.name === 'Temporary Button');
  assert.ok(customBtnRef && shadowBtnRef && removableBtnRef);

  // Click div[role="button"] via resolved ElementHandle.
  const resolvedCustom = await tracker.resolveRef(page, customBtnRef.ref, 1);
  assert.ok(resolvedCustom.element, 'Expected ElementHandle for custom button');
  assert.ok(resolvedCustom.center, 'Expected center coordinates for custom button');
  await resolvedCustom.element.click();
  await resolvedCustom.element.dispose();
  assert.equal(
    await page.locator('#click-log').getAttribute('data-custom-clicked'),
    'yes',
  );

  // Click open Shadow DOM button via resolved ElementHandle.
  const resolvedShadow = await tracker.resolveRef(page, shadowBtnRef.ref, 1);
  assert.ok(resolvedShadow.element, 'Expected ElementHandle for Shadow DOM button');
  await resolvedShadow.element.click();
  await resolvedShadow.element.dispose();
  assert.equal(
    await page.locator('#click-log').getAttribute('data-shadow-clicked'),
    'yes',
  );

  // Unknown ref -> REF_NOT_FOUND.
  await assert.rejects(
    () => tracker.resolveRef(page, 'e999', 1),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'REF_NOT_FOUND',
  );

  // Remove element from DOM -> STALE_REF on same docEpoch.
  await page.evaluate(() => {
    document.getElementById('removable-btn')?.remove();
  });
  await assert.rejects(
    () => tracker.resolveRef(page, removableBtnRef.ref, 1),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'STALE_REF',
  );

  // Navigation / docEpoch change -> STALE_REF.
  await page.goto(`${server.origin}/page-two`, { waitUntil: 'load' });
  tracker.clearForNavigation();
  await assert.rejects(
    () => tracker.resolveRef(page, customBtnRef.ref, 2),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'STALE_REF',
  );
});

test('BrowserAxTracker incremental diff mode reports only changed lines after DOM mutation', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const server = await startFixtureServer();
  t.after(() => server.close());

  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const tracker = new BrowserAxTracker();
  t.after(() => tracker.dispose());

  await page.goto(`${server.origin}/ax`, { waitUntil: 'load' });

  const first = await tracker.capture(page, 1, { diff: true });
  assert.equal(first.diff_applied, false);
  assert.equal(first.diff_base_snapshot_id, undefined);

  // Identical capture returns (no changes).
  const unchanged = await tracker.capture(page, 1, { diff: true });
  assert.equal(unchanged.diff_applied, true);
  assert.equal(unchanged.diff_base_snapshot_id, first.snapshot_id);
  assert.equal(unchanged.tree, '(no changes)');

  // Mutate DOM: update status text and add a new button.
  await page.evaluate(() => {
    const status = document.getElementById('status-line');
    if (status) status.textContent = 'Status: completed';
    const btn = document.createElement('button');
    btn.textContent = 'Download Report';
    document.getElementById('app')?.appendChild(btn);
  });

  const mutated = await tracker.capture(page, 1, { diff: true });
  assert.equal(mutated.diff_applied, true);
  assert.equal(mutated.diff_base_snapshot_id, unchanged.snapshot_id);
  assert.ok(mutated.tree.includes('[-]'), `Expected removed line marker in diff:\n${mutated.tree}`);
  assert.ok(mutated.tree.includes('[+]'), `Expected added line marker in diff:\n${mutated.tree}`);
  assert.ok(mutated.tree.includes('Status: idle'), `Expected old text in diff:\n${mutated.tree}`);
  assert.ok(mutated.tree.includes('Status: completed'), `Expected new text in diff:\n${mutated.tree}`);
  assert.ok(mutated.tree.includes('Download Report'), `Expected added button in diff:\n${mutated.tree}`);
  assert.ok(
    mutated.tree.includes('unchanged'),
    `Expected collapsed unchanged context in diff:\n${mutated.tree}`,
  );
});

test('BrowserObserver captures diagnostics with cursor draining, URL redaction, and non-blocking dialogs', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const server = await startFixtureServer();
  t.after(() => server.close());

  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const observer = new BrowserObserver(page);
  t.after(() => observer.dispose());

  await page.goto(`${server.origin}/observer`, { waitUntil: 'load' });

  // Trigger console.log (ignored), console.error (long text truncated), uncaught pageerror, and HTTP 500 with secret query.
  const longMessage = `ERR_${'x'.repeat(600)}`;
  await page.evaluate(async (msg) => {
    console.log('ignored info message');
    console.error(msg);
    setTimeout(() => {
      throw new Error('Uncaught boom error');
    }, 0);
    await fetch('/api/fail?api_key=super_secret_token');
  }, longMessage);

  const summary = await waitFor(() => {
    const snap = observer.snapshot();
    if (
      snap.console_errors.length >= 1 &&
      snap.page_errors.length >= 1 &&
      snap.failed_requests.length >= 1
    ) {
      return snap;
    }
    return null;
  });

  const explicitErr = summary.console_errors.find((entry) => entry.text.startsWith('ERR_'));
  assert.ok(explicitErr, 'Expected explicit console.error entry starting with ERR_');
  assert.equal(explicitErr!.level, 'error');
  assert.ok(explicitErr!.text.length <= 500, 'Console error should be truncated to <= 500 chars');
  assert.ok(
    !summary.console_errors.some((entry) => entry.text.includes('ignored info message')),
    'console.log must not be captured in console_errors',
  );

  assert.equal(summary.page_errors.length, 1);
  assert.ok(summary.page_errors[0]!.message.includes('Uncaught boom error'));

  const apiFail = summary.failed_requests.find((entry) => entry.url === `${server.origin}/api/fail`);
  assert.ok(apiFail, 'Expected HTTP 500 failed request for /api/fail');
  assert.equal(apiFail!.status, 500);
  assert.ok(
    !summary.failed_requests.some((entry) => entry.url.includes('super_secret_token')),
    'Query secrets must be stripped from failed request URL',
  );
  assert.equal(summary.dropped, false);

  // Incremental cursor draining.
  const cursor = observer.snapshot().next_diag_seq;
  const drained = observer.snapshot(cursor);
  assert.equal(drained.console_errors.length, 0);
  assert.equal(drained.page_errors.length, 0);
  assert.equal(drained.failed_requests.length, 0);
  assert.equal(drained.next_diag_seq, cursor);

  await page.evaluate(() => console.warn('Heads up warning'));
  const incremental = await waitFor(() => {
    const snap = observer.snapshot(cursor);
    return snap.console_errors.some((entry) => entry.text === 'Heads up warning') ? snap : null;
  });
  const warnEntry = incremental.console_errors.find((entry) => entry.text === 'Heads up warning');
  assert.ok(warnEntry, 'Expected incremental Heads up warning');
  assert.equal(warnEntry!.level, 'warning');
  assert.ok(
    !incremental.console_errors.some((entry) => entry.text.startsWith('ERR_')),
    'Older console errors before cursor must not be replayed',
  );
  assert.ok(incremental.next_diag_seq > cursor);

  // Resolving when no dialog is pending throws NOT_FOUND.
  await assert.rejects(
    () => observer.resolveDialog(true),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
  );

  const clickTriggeringDialog = async (selector: string) => {
    const dialogOpened = new Promise<void>((resolve) => {
      const off = observer.onDialogOpened(() => {
        off();
        resolve();
      });
    });
    const clickPromise = page.locator(selector).click();
    clickPromise.catch(() => {});
    await Promise.race([clickPromise, dialogOpened]);
  };

  // Non-blocking window.confirm() interception + accept.
  await clickTriggeringDialog('#confirm-btn');
  const pendingConfirm = await waitFor(() => observer.snapshot().pending_dialog);
  assert.equal(pendingConfirm.type, 'confirm');
  assert.equal(pendingConfirm.message, 'Proceed with deploy?');
  const resolvedConfirm = await observer.resolveDialog(true);
  assert.equal(resolvedConfirm.id, pendingConfirm.id);
  assert.equal(observer.snapshot().pending_dialog, null);
  await waitFor(async () => (await page.locator('#dialog-result').getAttribute('data-confirm')) === 'true');

  // Non-blocking window.prompt() interception + accept with text 'hello'.
  await clickTriggeringDialog('#prompt-btn');
  const pendingPrompt = await waitFor(() => observer.snapshot().pending_dialog);
  assert.equal(pendingPrompt.type, 'prompt');
  assert.equal(pendingPrompt.message, 'Enter token name');
  assert.equal(pendingPrompt.default_value, 'default-name');
  await observer.resolveDialog(true, 'hello');
  await waitFor(async () => (await page.locator('#dialog-result').getAttribute('data-prompt')) === 'hello');

  // Ring buffer overflow sets dropped: true for stale cursors.
  const beforeOverflowCursor = observer.snapshot().next_diag_seq;
  await page.evaluate(() => {
    for (let i = 0; i < 60; i++) {
      console.error(`burst-${i}`);
    }
  });
  await waitFor(() => observer.snapshot().next_diag_seq >= beforeOverflowCursor + 60);
  const overflowSnap = observer.snapshot(beforeOverflowCursor, 100);
  assert.equal(overflowSnap.dropped, true);
  assert.equal(overflowSnap.console_errors.length, 50);

  // Safe dispose() auto-dismisses an unanswered dialog so page.close() never deadlocks.
  await clickTriggeringDialog('#alert-btn');
  const pendingAlert = await waitFor(() => observer.snapshot().pending_dialog);
  assert.equal(pendingAlert.type, 'alert');
  await observer.dispose();
  assert.equal(observer.snapshot().pending_dialog, null);
  await page.close();
});
