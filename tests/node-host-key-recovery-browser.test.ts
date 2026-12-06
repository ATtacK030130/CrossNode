import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const OLD_FP = 'SHA256:' + 'A'.repeat(43);
const NEW_FP = 'SHA256:' + 'B'.repeat(43);

async function setupBrowser(options: { revoked?: boolean } = {}) {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ConnectDialog } from './packages/workbench/src/view-nodes.tsx';
        import { NodeFields, nodeDraftFrom } from './packages/workbench/src/form-node.tsx';
        import { Toasts } from './packages/workbench/src/ui-kit.tsx';
        import './packages/workbench/src/styles.css';
        import './packages/workbench/src/styles-theme.css';
        import './packages/workbench/src/styles-onboarding.css';
        import './packages/workbench/src/styles-feedback.css';

        const initialNode = {
          id: 'us8',
          name: '美8区',
          host: '198.51.100.20',
          port: 22,
          username: 'root',
          execution_user: 'dev',
          host_key_sha256: ${JSON.stringify(OLD_FP)},
          remote_root: '/opt/crossnode',
          remote_node: '/usr/bin/node',
          remote_claude: '',
          private_key_file: null,
          revision: 1,
          authentication: 'ephemeral_password',
          connected: false,
          manually_stopped: false,
          pending_trust: false,
          runtime_readiness: { state: 'unchecked' },
        };

        function Harness() {
          const [mode, setMode] = useState('connect');
          const [node, setNode] = useState(initialNode);
          const [doneCount, setDoneCount] = useState(0);
          const [draft, setDraft] = useState(() => nodeDraftFrom(initialNode));
          return (
            <div style={{ padding: 20 }}>
              <button type="button" id="switch-edit" onClick={() => setMode('edit')}>编辑模式</button>
              <div id="done-count">{doneCount}</div>
              <div id="current-fp">{node.host_key_sha256}</div>
              {mode === 'connect' ? (
                <ConnectDialog
                  node={node}
                  onClose={() => {}}
                  onNodeUpdated={(updated) => setNode(updated)}
                  onDone={() => {
                    setDoneCount((c) => c + 1);
                    setMode('idle');
                  }}
                />
              ) : mode === 'edit' ? (
                <NodeFields draft={draft} onChange={setDraft} idLocked />
              ) : null}
              <Toasts />
            </div>
          );
        }

        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    bundle: true,
    format: 'esm',
    write: false,
    outfile: 'app.js',
    jsx: 'automatic',
    loader: {
      '.css': 'css',
      '.woff': 'empty',
      '.woff2': 'empty',
      '.jpg': 'empty',
      '.png': 'empty',
      '.mp4': 'empty',
      '.webp': 'empty',
      '.svg': 'empty',
      '.json': 'json',
    },
  });

  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';

  let nodeState = {
    id: 'us8',
    name: '美8区',
    host: '198.51.100.20',
    port: 22,
    username: 'root',
    execution_user: 'dev',
    host_key_sha256: OLD_FP,
    remote_root: '/opt/crossnode',
    remote_node: '/usr/bin/node',
    remote_claude: '',
    private_key_file: null,
    revision: 1,
    authentication: 'ephemeral_password',
    connected: false,
    manually_stopped: false,
    pending_trust: false,
    runtime_readiness: { state: 'unchecked' },
  };
  let savedCredentials = true;
  const rpcLog: Array<{ method: string; params: Record<string, unknown> }> = [];

  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>');
      return;
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(js);
      return;
    }
    if (req.url === '/app.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(css);
      return;
    }
    if (req.url === '/api/v1/capabilities') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          data: {
            features: {
              saved_ssh_credentials: true,
              guided_node_onboarding: true,
            },
          },
        }),
      );
      return;
    }
    if (req.url === '/api/v1/rpc' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const payload = JSON.parse(body) as {
          request_id: string;
          method: string;
          params: Record<string, unknown>;
        };
        rpcLog.push({ method: payload.method, params: payload.params });
        const ok = (data: unknown) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ api_version: '1', request_id: payload.request_id, ok: true, data }));
        };
        const reject = (code: string, message: string, outcome: 'rejected' | 'unknown' = 'rejected') => {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              api_version: '1',
              request_id: payload.request_id,
              ok: false,
              error: { code, message, outcome },
            }),
          );
        };

        if (payload.method === 'system.capabilities') {
          ok({
            features: {
              saved_ssh_credentials: true,
              guided_node_onboarding: true,
            },
          });
          return;
        }
        if (payload.method === 'nodes.credentials.status') {
          ok({
            available: true,
            saved: savedCredentials,
            protection: 'windows-dpapi-current-user',
            updated_at: '2026-11-29T00:00:00.000Z',
            fields: savedCredentials ? ['password'] : undefined,
          });
          return;
        }
        if (payload.method === 'nodes.onboarding.host_key') {
          ok({
            id: 'probe-1',
            host: payload.params.host,
            port: payload.params.port,
            fingerprint: NEW_FP,
            algorithm: 'ssh-ed25519',
            trust: 'changed',
            known_fingerprints: [OLD_FP],
            existing_node_ids: ['us8'],
            expires_at: '2099-01-01T00:00:00.000Z',
            authentication_attempted: false,
            revoked: Boolean(options.revoked),
          });
          return;
        }
        if (payload.method === 'nodes.update') {
          if (!payload.params.confirm_identity_change) {
            reject('NODE_IDENTITY_CONFIRMATION_REQUIRED', 'Confirm server identity change.');
            return;
          }
          nodeState = {
            ...nodeState,
            host_key_sha256: String(payload.params.host_key_sha256),
            revision: nodeState.revision + 1,
          };
          savedCredentials = false;
          ok(nodeState);
          return;
        }
        if (payload.method === 'nodes.connect') {
          if (nodeState.host_key_sha256 !== NEW_FP) {
            reject(
              'SSH_HOST_KEY_MISMATCH',
              'Server host key does not match the pinned fingerprint. Connection rejected; do not disable verification.',
              'rejected',
            );
            return;
          }
          nodeState = { ...nodeState, connected: true };
          savedCredentials = Boolean(payload.params.remember_credentials);
          ok({
            ...nodeState,
            ...(payload.params.remember_credentials ? { credential_save: { saved: true } } : {}),
          });
          return;
        }
        reject('UNKNOWN_METHOD', `Unexpected method ${payload.method}`);
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const closeServer = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  try {
    browser = await chromium.launch({
      ...(process.platform === 'win32'
        ? { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' }
        : {}),
      headless: true,
    });
  } catch (error) {
    await closeServer();
    throw error;
  }
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(`http://127.0.0.1:${address.port}/`);

  return {
    page,
    rpcLog,
    errors,
    async close() {
      await context.close();
      await browser.close();
      await closeServer();
    },
  };
}

test(
  'ConnectDialog shows old vs new fingerprint on SSH_HOST_KEY_MISMATCH without false unconfirmed warning, preserves typed password, and updates fingerprint + connects after confirmation',
  { timeout: 30000 },
  async (t) => {
    const f = await setupBrowser();
    t.after(f.close);

    // Switch to entering new password and submit.
    await f.page.getByRole('button', { name: /改为输入新密码/ }).click();
    const passwordInput = f.page.locator('input[type="password"]');
    await passwordInput.fill('new-vps-password-123');
    await f.page.getByRole('button', { name: '连接', exact: true }).click();

    // Wait for host key comparison to appear inside the dialog.
    const dialog = f.page.getByRole('dialog');
    await dialog.getByText(NEW_FP, { exact: true }).waitFor();
    await dialog.getByText(OLD_FP, { exact: true }).waitFor();
    await dialog.getByText(/ssh-ed25519/).waitFor();

    // Must NOT show false unconfirmed banner or misleading unconfirmed toast.
    assert.equal(await f.page.getByText('结果未确认').count(), 0);
    assert.equal(await f.page.getByText(/原请求编号已保留/).count(), 0);
    assert.equal(await f.page.locator('.toast').count(), 0);

    // Typed password must still be preserved so user does not need to retype it.
    assert.equal(await passwordInput.inputValue(), 'new-vps-password-123');

    // Update & connect button stays disabled until explicit confirmation is checked.
    const updateBtn = f.page.getByRole('button', { name: '更新指纹并连接', exact: true });
    assert.equal(await updateBtn.isDisabled(), true);

    await f.page.locator('.ob-ack input[type="checkbox"]').check();
    assert.equal(await updateBtn.isDisabled(), false);

    await updateBtn.click();
    await f.page.waitForFunction(() => document.querySelector('#done-count')?.textContent === '1');

    // Verify RPC sequence: connect (rejected) -> host_key probe -> update (confirmed) -> connect (with new password & remember).
    const methods = f.rpcLog
      .map((item) => item.method)
      .filter((m) => m !== 'nodes.credentials.status' && m !== 'system.capabilities');
    assert.deepEqual(methods, [
      'nodes.connect',
      'nodes.onboarding.host_key',
      'nodes.update',
      'nodes.connect',
    ]);
    const updateCall = f.rpcLog.find((item) => item.method === 'nodes.update')!;
    assert.equal(updateCall.params.confirm_identity_change, true);
    assert.equal(updateCall.params.host_key_sha256, NEW_FP);
    const secondConnect = f.rpcLog.filter((item) => item.method === 'nodes.connect')[1];
    assert.deepEqual(secondConnect.params.credentials, { password: 'new-vps-password-123' });
    assert.equal(secondConnect.params.remember_credentials, true);
    assert.equal(secondConnect.params.use_saved_credentials, false);
    assert.deepEqual(f.errors, []);

    // Also test NodeFields "读取指纹" button in edit mode.
    await f.page.locator('#switch-edit').click();
    await f.page.getByRole('button', { name: '读取指纹', exact: true }).click();
    await f.page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll('input')).some((el) => el.value === expected),
      NEW_FP,
    );
    assert.deepEqual(f.errors, []);
  },
);

test(
  'ConnectDialog blocks update and connection when server host key is marked @revoked',
  { timeout: 30000 },
  async (t) => {
    const f = await setupBrowser({ revoked: true });
    t.after(f.close);

    await f.page.getByRole('button', { name: /改为输入新密码/ }).click();
    await f.page.locator('input[type="password"]').fill('new-vps-password-123');
    await f.page.getByRole('button', { name: '连接', exact: true }).click();

    await f.page.getByText('服务器当前密钥已被标记为撤销', { exact: true }).waitFor();
    assert.equal(await f.page.locator('.ob-ack input[type="checkbox"]').count(), 0);
    assert.equal(await f.page.getByRole('button', { name: '连接', exact: true }).isDisabled(), true);
    assert.deepEqual(f.errors, []);
  },
);
