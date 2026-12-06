import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import type { ToolName } from '../packages/contracts/src/index.ts';
import { testBrowser } from './helpers/browser.ts';

async function setup(
  t: TestContext,
  mode?: 'read_only' | 'ask' | 'auto' | 'full_access',
) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ext-write-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  if (mode) {
    fixture.config.grants[0].permission_mode = mode;
    if (mode === 'read_only') {
      fixture.config.grants[0].modes = ['read'];
    }
  }
  const host = await Host.open(fixture.config);
  const control = new LocalControl(host);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-ext-write-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(fixture.token, {
        protocol_version: '0.1',
        tool,
        arguments: args,
      })) as { data: any }
    ).data;
  return { ...fixture, directory, host, control, call };
}

test('full_access supports external changes_preview, changes_apply (create/edit/delete), inspect, and changes_restore directly', async (t) => {
  const f = await setup(t, 'full_access');
  const extDir = path.join(f.directory, 'clash-verge');
  const nestedNewFile = path.join(extDir, 'profiles', 'custom.yaml');

  // 1. Preview & create new external file (with missing nested parents)
  const previewCreate = await f.call('changes_preview', {
    files: [
      {
        path: nestedNewFile,
        expected_hash: null,
        content: 'rules:\r\n  - DOMAIN,example.com,DIRECT\r\n',
      },
    ],
  });
  assert.equal(previewCreate.files.length, 1);
  assert.equal(previewCreate.files[0].external, true);
  assert.match(previewCreate.files[0].diff, /DOMAIN,example\.com,DIRECT/);

  const applyCreate = await f.call('changes_apply', {
    idempotency_key: 'ext-create-1',
    files: [
      {
        path: nestedNewFile,
        expected_hash: null,
        content: 'rules:\r\n  - DOMAIN,example.com,DIRECT\r\n',
      },
    ],
  });
  assert.equal(applyCreate.status, 'succeeded');
  assert.equal(applyCreate.result.files[0].external, true);
  assert.equal(
    await fs.readFile(nestedNewFile, 'utf8'),
    'rules:\r\n  - DOMAIN,example.com,DIRECT\r\n',
  );

  // 2. Read & literal replacement preserving CRLF endings
  const readAfterCreate = (await f.call('files_read', { paths: [nestedNewFile] })).files[0];
  assert.equal(readAfterCreate.external, true);
  assert.equal(readAfterCreate.line_endings, 'crlf');

  const applyEdit = await f.call('changes_apply', {
    idempotency_key: 'ext-edit-1',
    files: [
      {
        path: nestedNewFile,
        expected_hash: readAfterCreate.hash,
        replacements: [
          {
            old_text: 'rules:\n  - DOMAIN,example.com,DIRECT',
            new_text: 'rules:\n  - DOMAIN-SUFFIX,civitai.com,PROXY\n  - DOMAIN,example.com,DIRECT',
          },
        ],
      },
    ],
  });
  assert.equal(applyEdit.status, 'succeeded');
  const editedContent = await fs.readFile(nestedNewFile, 'utf8');
  assert.equal(
    editedContent,
    'rules:\r\n  - DOMAIN-SUFFIX,civitai.com,PROXY\r\n  - DOMAIN,example.com,DIRECT\r\n',
  );

  // 3. Owner inspect works on external file changes
  const inspected = await f.control.inspect(applyEdit.id);
  assert.equal(inspected.files.length, 1);
  assert.equal(inspected.files[0].matches, 'after');

  // 4. Restore edit directly under full_access
  const restoredEdit = await f.call('changes_restore', {
    idempotency_key: 'ext-restore-edit-1',
    operation_id: applyEdit.id,
  });
  assert.equal(restoredEdit.status, 'succeeded');
  assert.equal(
    await fs.readFile(nestedNewFile, 'utf8'),
    'rules:\r\n  - DOMAIN,example.com,DIRECT\r\n',
  );

  // 5. Delete external file and restore deletion
  const hashBeforeDelete = hash(await fs.readFile(nestedNewFile));
  const deleted = await f.call('changes_apply', {
    idempotency_key: 'ext-delete-1',
    files: [{ path: nestedNewFile, expected_hash: hashBeforeDelete, delete: true }],
  });
  assert.equal(deleted.status, 'succeeded');
  await assert.rejects(fs.stat(nestedNewFile), { code: 'ENOENT' });

  const restoredDelete = await f.call('changes_restore', {
    idempotency_key: 'ext-restore-delete-1',
    operation_id: deleted.id,
  });
  assert.equal(restoredDelete.status, 'succeeded');
  assert.equal(
    await fs.readFile(nestedNewFile, 'utf8'),
    'rules:\r\n  - DOMAIN,example.com,DIRECT\r\n',
  );
});

test('full_access external writes keep sensitive path, state_dir, symlink, and UNC guardrails', async (t) => {
  const f = await setup(t, 'full_access');
  const extDir = path.join(f.directory, 'ext-guards');
  await fs.mkdir(extDir, { recursive: true });

  // state_dir and sensitive segments blocked for preview and apply
  for (const blockedPath of [
    path.join(f.state, 'hijack.txt'),
    path.join(extDir, '.env'),
    path.join(extDir, '.ssh', 'id_rsa'),
    path.join(extDir, 'server.pem'),
    path.join(extDir, 'Login Data'),
  ]) {
    await assert.rejects(
      f.call('changes_preview', {
        files: [{ path: blockedPath, expected_hash: null, content: 'nope' }],
      }),
      { code: 'SCOPE_DENIED' },
    );
    const blockedApply = await f.call('changes_apply', {
      idempotency_key: 'blocked-' + randomUUID(),
      files: [{ path: blockedPath, expected_hash: null, content: 'nope' }],
    });
    assert.equal(blockedApply.status, 'failed');
    assert.equal(blockedApply.result.error.code, 'SCOPE_DENIED');
  }

  // Symlinked parent into state_dir blocked
  const linkToState = path.join(extDir, 'sneaky-link');
  await fs.symlink(
    f.state,
    linkToState,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const blockedSymlink = await f.call('changes_apply', {
    idempotency_key: 'blocked-symlink-parent',
    files: [{ path: path.join(linkToState, 'evil.txt'), expected_hash: null, content: 'nope' }],
  });
  assert.equal(blockedSymlink.status, 'failed');
  assert.equal(blockedSymlink.result.error.code, 'SCOPE_DENIED');

  // Hardlinked external file rejected as PATH_UNSUPPORTED
  const realFile = path.join(extDir, 'real.txt');
  const hardFile = path.join(extDir, 'hard.txt');
  await fs.writeFile(realFile, 'hello\n');
  await fs.link(realFile, hardFile);
  const blockedHardlink = await f.call('changes_apply', {
    idempotency_key: 'blocked-hardlink',
    files: [
      {
        path: hardFile,
        expected_hash: hash(Buffer.from('hello\n')),
        content: 'mutated\n',
      },
    ],
  });
  assert.equal(blockedHardlink.status, 'failed');
  assert.equal(blockedHardlink.result.error.code, 'PATH_UNSUPPORTED');

  if (process.platform === 'win32') {
    await assert.rejects(
      f.call('changes_preview', {
        files: [{ path: '\\\\localhost\\c$\\temp\\unc.txt', expected_hash: null, content: 'x' }],
      }),
      { code: 'PATH_UNSUPPORTED' },
    );
  }
});

test('auto and ask modes allow external read/preview, require owner approval for external writes/restores, and auto-apply workspace paths', async (t) => {
  for (const mode of ['auto', 'ask'] as const) {
    const f = await setup(t, mode);
    const extDir = path.join(f.directory, `ext-${mode}`);
    await fs.mkdir(extDir, { recursive: true });
    const extFile = path.join(extDir, 'clash-verge.yaml');
    await fs.writeFile(extFile, 'mode: rule\n');

    // 1. Absolute path INSIDE workspace executes immediately without approval
    const inWorkspaceAbs = path.join(f.root, `inside-${mode}.txt`);
    const insideApply = await f.call('changes_apply', {
      idempotency_key: `inside-abs-${mode}`,
      files: [{ path: inWorkspaceAbs, expected_hash: null, content: 'inside ok\n' }],
    });
    assert.equal(insideApply.status, 'succeeded');
    assert.equal(await fs.readFile(inWorkspaceAbs, 'utf8'), 'inside ok\n');

    // 2. External non-sensitive read & preview succeed so agent gets hash and diff
    const extRead = (await f.call('files_read', { paths: [extFile] })).files[0];
    assert.equal(extRead.external, true);
    assert.equal(extRead.content, 'mode: rule\n');

    const extPreview = await f.call('changes_preview', {
      files: [
        {
          path: extFile,
          expected_hash: extRead.hash,
          replacements: [{ old_text: 'mode: rule', new_text: 'mode: global' }],
        },
      ],
    });
    assert.equal(extPreview.files[0].external, true);

    // 3. External changes_apply pauses in awaiting_approval without modifying disk
    const pending = await f.call('changes_apply', {
      idempotency_key: `ext-approve-${mode}`,
      files: [
        {
          path: extFile,
          expected_hash: extRead.hash,
          replacements: [{ old_text: 'mode: rule', new_text: 'mode: global' }],
        },
      ],
    });
    assert.equal(pending.status, 'awaiting_approval');
    assert.equal(pending.result.approval_reason, 'external_write');
    assert.deepEqual(pending.result.external_paths, [await fs.realpath(extFile)]);
    assert.equal(await fs.readFile(extFile, 'utf8'), 'mode: rule\n');

    // Pending approval metadata includes real preview diff
    const approvals = f.control.approvals();
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].operation_id, pending.id);
    assert.equal(approvals[0].approval_reason, 'external_write');
    assert.equal(approvals[0].preview_files.length, 1);
    assert.equal(approvals[0].preview_files[0].external, true);
    assert.match(approvals[0].preview_files[0].diff, /\+mode: global/);

    // 4. Retrying with identical idempotency_key must NOT auto-approve!
    const retry = await f.call('changes_apply', {
      idempotency_key: `ext-approve-${mode}`,
      files: [
        {
          path: extFile,
          expected_hash: extRead.hash,
          replacements: [{ old_text: 'mode: rule', new_text: 'mode: global' }],
        },
      ],
    });
    assert.equal(retry.id, pending.id);
    assert.equal(retry.status, 'awaiting_approval');
    assert.equal(await fs.readFile(extFile, 'utf8'), 'mode: rule\n');

    // 5. Owner approves -> file atomically updates
    const decided = (await f.host.decideApproval(
      pending.id,
      true,
      'Approved Clash config change',
    )) as { data: any };
    assert.equal(decided.data.status, 'succeeded');
    assert.equal(await fs.readFile(extFile, 'utf8'), 'mode: global\n');
    assert.equal(f.control.approvals().length, 0);

    // 6. External changes_restore under ask/auto also requires owner approval
    const restorePending = await f.call('changes_restore', {
      idempotency_key: `ext-restore-${mode}`,
      operation_id: pending.id,
    });
    assert.equal(restorePending.status, 'awaiting_approval');
    assert.equal(restorePending.result.approval_reason, 'external_write');
    assert.equal(await fs.readFile(extFile, 'utf8'), 'mode: global\n');

    // Owner denies restore -> file remains unchanged
    const restoreDenied = (await f.host.decideApproval(
      restorePending.id,
      false,
      'Keep global mode',
    )) as { data: any };
    assert.equal(restoreDenied.data.status, 'denied');
    assert.equal(await fs.readFile(extFile, 'utf8'), 'mode: global\n');
  }
});

test('BridgeClient waits on external_write approval via HTTP without legacy auto-continue and settles when owner decides', async (t) => {
  const f = await setup(t, 'auto');
  const endpoint = await f.host.listen();
  const extDir = path.join(f.directory, 'bridge-ext');
  await fs.mkdir(extDir, { recursive: true });
  const extFile = path.join(extDir, 'config.yaml');
  await fs.writeFile(extFile, 'proxy: off\n');

  const bridge = new BridgeClient({ endpoint, token_file: f.tokenFile });
  const readRes = (await bridge.call('files_read', { paths: [extFile] })) as {
    data: { files: Array<{ hash: string }> };
  };

  const applyPromise = bridge.call('changes_apply', {
    idempotency_key: 'bridge-ext-wait-1',
    files: [
      {
        path: extFile,
        expected_hash: readRes.data.files[0].hash,
        replacements: [{ old_text: 'proxy: off', new_text: 'proxy: on' }],
      },
    ],
  }) as Promise<{ data: any }>;

  // Wait until pending approval appears in host store
  const deadline = Date.now() + 5000;
  let pendingId: string | null = null;
  while (Date.now() < deadline) {
    const list = f.control.approvals();
    if (list.length > 0) {
      pendingId = list[0].operation_id;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(pendingId, 'expected pending external_write approval');
  assert.equal(await fs.readFile(extFile, 'utf8'), 'proxy: off\n');

  await f.host.decideApproval(pendingId, true, 'Allow proxy toggle');
  const settled = await applyPromise;
  assert.equal(settled.data.status, 'succeeded');
  assert.equal(await fs.readFile(extFile, 'utf8'), 'proxy: on\n');
});

test('read_only and legacy grants reject external reads and writes with SCOPE_DENIED', async (t) => {
  for (const mode of ['read_only', undefined] as const) {
    const f = await setup(t, mode);
    const extDir = path.join(f.directory, `denied-${mode ?? 'legacy'}`);
    await fs.mkdir(extDir, { recursive: true });
    const extFile = path.join(extDir, 'note.txt');
    await fs.writeFile(extFile, 'hello\n');

    await assert.rejects(f.call('files_read', { paths: [extFile] }), { code: 'SCOPE_DENIED' });
    await assert.rejects(
      f.call('changes_preview', {
        files: [{ path: extFile, expected_hash: hash(Buffer.from('hello\n')), content: 'x' }],
      }),
      { code: 'SCOPE_DENIED' },
    );
    if (mode === 'read_only') {
      await assert.rejects(
        f.call('changes_apply', {
          idempotency_key: 'denied-apply-' + randomUUID(),
          files: [{ path: extFile, expected_hash: hash(Buffer.from('hello\n')), content: 'x' }],
        }),
        { code: 'SCOPE_DENIED' },
      );
    } else {
      const legacyApply = await f.call('changes_apply', {
        idempotency_key: 'denied-apply-' + randomUUID(),
        files: [{ path: extFile, expected_hash: hash(Buffer.from('hello\n')), content: 'x' }],
      });
      assert.equal(legacyApply.status, 'failed');
      assert.equal(legacyApply.result.error.code, 'SCOPE_DENIED');
    }
  }
});

test('Coordinator approvals.list and approvals.decide expose external_write metadata and execute on approval', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-coord-ext-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = 'auto';
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  t.after(async () => {
    await backend.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-coord-ext-'));
    await fs.rm(real, { recursive: true, force: true });
  });

  const extFile = path.join(directory, 'external.yaml');
  await fs.writeFile(extFile, 'enabled: false\n');
  const pending = (
    (await host.invoke(fixture.token, {
      protocol_version: '0.1',
      tool: 'changes_apply',
      arguments: {
        idempotency_key: 'coord-ext-1',
        files: [
          {
            path: extFile,
            expected_hash: hash(Buffer.from('enabled: false\n')),
            replacements: [{ old_text: 'enabled: false', new_text: 'enabled: true' }],
          },
        ],
      },
    })) as { data: any }
  ).data;
  assert.equal(pending.status, 'awaiting_approval');

  const callRpc = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any)
      .data;

  const list = await callRpc('approvals.list', { project_id: fixture.config.workspace.id });
  assert.equal(list.length, 1);
  assert.equal(list[0].approval_reason, 'external_write');
  assert.equal(list[0].preview_files[0].external, true);
  assert.match(list[0].preview_files[0].diff, /\+enabled: true/);

  const decided = await callRpc('approvals.decide', {
    project_id: fixture.config.workspace.id,
    operation_id: pending.id,
    approved: true,
    note: 'Approved via Coordinator RPC',
  });
  assert.equal(decided.data.status, 'succeeded');
  assert.equal(await fs.readFile(extFile, 'utf8'), 'enabled: true\n');
});

test(
  'Workbench ExternalWriteApprovalEntries renders external diff card and sends approvals.decide',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { ExternalWriteApprovalEntries } from ${JSON.stringify(source + '/ui-external-approvals.tsx')};
          import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
          setLocale('zh-CN');
          window.decided = [];
          window.fetch = async (_url, init) => {
            const req = JSON.parse(init.body);
            window.decided.push(req);
            return new Response(JSON.stringify({ api_version: '1', request_id: req.request_id, ok: true, data: { data: { status: 'succeeded' } } }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };
          const records = [{
            operation_id: 'op_ext_1',
            tool: 'changes_apply',
            approval_state: 'pending',
            operation_status: 'awaiting_approval',
            created_at: new Date().toISOString(),
            session_id: 'sess-1',
            conversation_id: 'conv-1',
            approval_reason: 'external_write',
            external_paths: ['C:\\\\Users\\\\demo\\\\AppData\\\\Roaming\\\\clash-verge\\\\profiles.yaml'],
            preview_files: [{
              path: 'C:\\\\Users\\\\demo\\\\AppData\\\\Roaming\\\\clash-verge\\\\profiles.yaml',
              external: true,
              created: false,
              deleted: false,
              diff: '@@ -1 +1 @@\\n-mode: rule\\n+mode: global\\n',
              diff_truncated: false,
            }],
          }];
          createRoot(document.getElementById('root')).render(
            <ExternalWriteApprovalEntries projectId="proj-1" records={records} onChanged={() => { window.changedCount = (window.changedCount || 0) + 1; }} />
          );
        `,
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: {
        '.css': 'empty',
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
    });
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
      res.end(
        req.url === '/app.js'
          ? bundle.outputFiles[0].contents
          : '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.getByText('工作区外文件修改需要确认').waitFor();
    await page.getByText('profiles.yaml').waitFor();
    await page.getByText('+mode: global').waitFor();
    await page.getByRole('button', { name: '允许本次修改' }).click();
    await page.waitForFunction(() => (window as any).decided.length === 1);
    const call = await page.evaluate(() => (window as any).decided[0]);
    assert.equal(call.method, 'approvals.decide');
    assert.equal(call.params.operation_id, 'op_ext_1');
    assert.equal(call.params.approved, true);
    assert.ok(typeof call.params.note === 'string' && call.params.note.trim().length > 0);
    assert.deepEqual(errors, []);
  },
);
