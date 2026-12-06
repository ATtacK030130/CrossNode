import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

interface RpcCallRecord {
  method: string;
  params: Record<string, unknown>;
}

test(
  'node share export, encrypted paste & file import, pending-trust connect gate, and zero-secret localStorage',
  { timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-extra.css')};
          import ${JSON.stringify(src + '/styles-feedback.css')};
          import ${JSON.stringify(src + '/styles-onboarding.css')};
          import ${JSON.stringify(src + '/styles-connections.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          window.__rpcCalls = [];
          window.__copiedTexts = [];
          try {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: {
                writeText: async (text) => {
                  window.__copiedTexts.push(String(text));
                },
              },
            });
          } catch {}

          const now = new Date().toISOString();
          const nodes = [
            {
              id: 'us-claude',
              name: '美国服务器 · Claude',
              host: '203.0.113.10',
              port: 22,
              username: 'root',
              execution_user: 'dev',
              remote_platform: 'linux',
              connected: true,
              revision: 2,
              authentication: 'ssh_password',
              host_key_sha256: 'SHA256:8f9d1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0',
              remote_root: '/opt/crossnode',
              runtime_readiness: { state: 'ready', directory: '/home/dev/.crossnode', checked_at: now },
            },
            {
              id: 'offline-shared',
              name: '离线导入节点',
              host: '192.0.2.88',
              port: 22,
              username: 'ops',
              execution_user: 'ops',
              remote_platform: 'linux',
              connected: false,
              pending_trust: true,
              revision: 1,
              authentication: 'ssh_password',
              host_key_sha256: 'SHA256:PendingTrustFingerprint123456789012345678901',
              remote_root: '/opt/crossnode',
              runtime_readiness: { state: 'unchecked' },
            },
          ];

          const profiles = [
            {
              id: 'prof-claude-1',
              name: 'Claude 主力',
              provider: 'claude',
              node_id: 'us-claude',
              model: 'claude-sonnet-4-6',
              archived_at: null,
            },
            {
              id: 'prof-codex-2',
              name: 'Codex 审查',
              provider: 'codex',
              node_id: 'us-claude',
              model: 'gpt-5.4',
              archived_at: null,
            },
            {
              id: 'prof-archived',
              name: '已归档 Agent',
              provider: 'claude',
              node_id: 'us-claude',
              model: 'claude-sonnet-4-6',
              archived_at: now,
            },
            {
              id: 'prof-other-node',
              name: '其他节点 Agent',
              provider: 'dsh',
              node_id: 'offline-shared',
              model: 'deepseek-chat',
              archived_at: null,
            },
          ];

          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('events')) {
              return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
                headers: { 'Content-Type': 'text/event-stream' },
              });
            }
            const req = JSON.parse(init.body);
            window.__rpcCalls.push({ method: req.method, params: req.params });

            const jsonError = (status, code, message, outcome = 'rejected') =>
              new Response(
                JSON.stringify({
                  api_version: '1',
                  ok: false,
                  request_id: req.request_id,
                  error: { code, message, outcome },
                }),
                { status, headers: { 'Content-Type': 'application/json' } },
              );

            let data = {};
            switch (req.method) {
              case 'projects.list':
                data = [{ id: 'work', name: 'work', root: 'D:/PythonCode/Agent/work', node_id: 'local', open: true, created_at: now }];
                break;
              case 'system.preferences.get':
                data = { locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work' };
                break;
              case 'conversations.unread_counts':
                data = [];
                break;
              case 'agent_profiles.list':
                data = profiles;
                break;
              case 'character_animations.catalogue':
                data = { packs: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 0 }] };
                break;
              case 'system.info':
              case 'system.capabilities':
                data = {
                  version: '0.1.0',
                  features: {
                    guided_node_onboarding: true,
                    node_auto_environment_setup: true,
                    saved_ssh_credentials: true,
                    node_hardware_telemetry: false,
                    node_share: true,
                  },
                };
                break;
              case 'nodes.list':
                data = nodes.map((n) => ({ ...n }));
                break;
              case 'nodes.credentials.status':
                data = {
                  available: true,
                  saved: req.params.node_id === 'us-claude',
                  fields: req.params.node_id === 'us-claude' ? ['password'] : [],
                  updated_at: req.params.node_id === 'us-claude' ? now : null,
                };
                break;
              case 'nodes.history':
                data = [{ revision: 2, created_at: now, changed_fields: ['name'], identity_changed: false }];
                break;
              case 'nodes.share.export': {
                const encrypted = Boolean(req.params.include_ssh_password);
                data = {
                  share_code: encrypted
                    ? 'crossnode-node:v1:ENC_EXPORT_CODE_001'
                    : 'crossnode-node:v1:PLAIN_EXPORT_CODE_001',
                  json_bundle: {
                    schema: 'crossnode.node_share.v1',
                    encrypted,
                    node: { name: '美国服务器 · Claude' },
                  },
                  filename: encrypted
                    ? 'us-claude-encrypted.crossnode-node.json'
                    : 'us-claude.crossnode-node.json',
                  encrypted,
                  includes_ssh_password: encrypted,
                  ...(encrypted ? { generated_passphrase: 'XK9P-7Q2M-4V8N-6R3W-5T1Y' } : {}),
                  node_summary: {
                    name: '美国服务器 · Claude',
                    host: '203.0.113.10',
                    port: 22,
                    username: 'root',
                    execution_user: 'dev',
                    remote_platform: 'linux',
                    host_key_sha256: 'SHA256:8f9d1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0',
                    auth_hint: 'password',
                  },
                  agents_exported: (req.params.include_agents ? [
                    { name: 'Claude 主力', provider: 'claude', model: 'claude-sonnet-4-6' },
                    { name: 'Codex 审查', provider: 'codex', model: 'gpt-5.4' },
                  ] : []),
                };
                break;
              }
              case 'nodes.share.preview': {
                const raw = String(req.params.raw || '');
                const pass = req.params.passphrase;
                if (raw.includes('ENC_BUNDLE_SECRET_PAYLOAD_XYZ')) {
                  if (!pass) {
                    data = {
                      locked: true,
                      encrypted: true,
                      version: 1,
                      min_app_version: '0.1.0',
                      meta: { includes_ssh_password: true, agent_count: 2 },
                    };
                    break;
                  }
                  if (pass !== 'VALID_SHARE_PASS_2026') {
                    return jsonError(400, 'SHARE_DECRYPT_FAILED', 'Decryption passphrase is incorrect.', 'rejected');
                  }
                  data = {
                    locked: false,
                    encrypted: true,
                    version: 1,
                    min_app_version: '0.1.0',
                    includes_ssh_password: true,
                    exported_at: now,
                    node: {
                      name: '东京 GPU 节点',
                      remote_platform: 'linux',
                      host: '198.51.100.42',
                      port: 22,
                      username: 'ubuntu',
                      execution_user: 'dev',
                      host_key_sha256: 'SHA256:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEFG',
                      remote_root: '/srv/crossnode',
                      remote_node: '/usr/bin/node',
                      remote_claude: '/usr/local/bin/claude',
                      remote_codex: null,
                      remote_dsh: null,
                      auth_hint: 'password',
                      private_key_name: null,
                    },
                    agents: [
                      {
                        index: 0,
                        name: 'Claude 东京',
                        provider: 'claude',
                        model: 'claude-sonnet-4-6',
                        reasoning_effort: 'high',
                        executable: null,
                        has_native_config: false,
                        equivalent_profile_ids_by_node: {},
                      },
                      {
                        index: 1,
                        name: 'Codex 东京',
                        provider: 'codex',
                        model: 'gpt-5.4',
                        reasoning_effort: null,
                        executable: null,
                        has_native_config: false,
                        equivalent_profile_ids_by_node: {},
                      },
                    ],
                    existing_matches: [
                      {
                        node_id: 'us-claude',
                        name: '美国服务器 · Claude',
                        revision: 2,
                        connected: true,
                        exact_runtime_match: false,
                        diff_fields: ['remote_root', 'remote_claude'],
                        identity_changed: false,
                      },
                    ],
                    recommended_target_mode: 'create',
                    recommended_existing_node_id: null,
                    credential_storage_available: true,
                    warnings: [],
                  };
                  break;
                }
                if (raw.includes('eu-file-share-marker')) {
                  data = {
                    locked: false,
                    encrypted: false,
                    version: 1,
                    min_app_version: '0.1.0',
                    includes_ssh_password: false,
                    exported_at: now,
                    node: {
                      name: '法兰克福节点',
                      remote_platform: 'linux',
                      host: '203.0.113.77',
                      port: 2222,
                      username: 'deploy',
                      execution_user: 'deploy',
                      host_key_sha256: 'SHA256:EuHostKeyFingerprint09876543210987654321098',
                      remote_root: '/opt/crossnode',
                      remote_node: '/usr/bin/node',
                      remote_claude: '/usr/local/bin/claude',
                      remote_codex: null,
                      remote_dsh: null,
                      auth_hint: 'private_key',
                      private_key_name: 'id_ed25519_eu',
                    },
                    agents: [],
                    existing_matches: [],
                    recommended_target_mode: 'create',
                    recommended_existing_node_id: null,
                    credential_storage_available: true,
                    warnings: [],
                  };
                  break;
                }
                if (raw.includes('FAIL_UNCERTAIN_TEST')) {
                  data = {
                    locked: false,
                    encrypted: false,
                    version: 1,
                    min_app_version: '0.1.0',
                    includes_ssh_password: false,
                    exported_at: now,
                    node: {
                      name: '失败测试节点',
                      remote_platform: 'linux',
                      host: '198.51.100.99',
                      port: 22,
                      username: 'tester',
                      execution_user: 'tester',
                      host_key_sha256: 'SHA256:FailTestFingerprint123456789012345678901234',
                      remote_root: '/opt/crossnode',
                      remote_node: '/usr/bin/node',
                      remote_claude: null,
                      remote_codex: null,
                      remote_dsh: null,
                      auth_hint: 'password',
                      private_key_name: null,
                    },
                    agents: [],
                    existing_matches: [],
                    recommended_target_mode: 'create',
                    recommended_existing_node_id: null,
                    credential_storage_available: true,
                    warnings: [],
                  };
                  break;
                }
                return jsonError(400, 'INVALID_SHARE_BUNDLE', 'Unrecognized share bundle.');
              }
              case 'nodes.share.import': {
                if (String(req.params.raw || '').includes('FAIL_UNCERTAIN_TEST')) {
                  return jsonError(500, 'BACKEND_INTERRUPTED', 'Simulated uncertain failure.', 'unknown');
                }
                const importedNode = {
                  id: 'tokyo-gpu',
                  name: req.params.name_override || '东京 GPU 节点',
                  host: '198.51.100.42',
                  port: 22,
                  username: 'ubuntu',
                  execution_user: 'dev',
                  remote_platform: 'linux',
                  connected: Boolean(req.params.connect_now),
                  pending_trust: !req.params.connect_now,
                  revision: 1,
                  authentication: 'ssh_password',
                  host_key_sha256: 'SHA256:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEFG',
                  remote_root: '/srv/crossnode',
                  runtime_readiness: { state: 'ready', directory: '/home/dev/.crossnode', checked_at: now },
                };
                nodes.push(importedNode);
                data = {
                  node: importedNode,
                  node_action: 'created',
                  connected: Boolean(req.params.connect_now),
                  host_key_probe: {
                    checked: Boolean(req.params.connect_now),
                    fingerprint: 'SHA256:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEFG',
                    trust: 'new',
                    matches_share: true,
                  },
                  trust_note: req.params.connect_now ? 'share_trusted' : 'unverified_offline',
                  credentials_saved: Boolean(req.params.remember_credentials),
                  credential_save_reason: null,
                  cns_prewarm_started: true,
                  agents: [
                    {
                      index: 0,
                      name: 'Claude 东京',
                      provider: 'claude',
                      status: 'created',
                      profile_id: 'prof-tokyo-1',
                      test_id: 'test-tokyo-1',
                      error: null,
                    },
                    {
                      index: 1,
                      name: 'Codex 东京',
                      provider: 'codex',
                      status: 'reused_equivalent',
                      profile_id: 'prof-tokyo-2',
                      test_id: null,
                      error: null,
                    },
                  ],
                };
                break;
              }
              case 'nodes.connect': {
                const target = nodes.find((n) => n.id === req.params.node_id);
                if (target) {
                  target.connected = true;
                  target.pending_trust = false;
                }
                data = { id: req.params.node_id, connected: true };
                break;
              }
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          location.hash = '#/p/work/nodes';
          createRoot(document.getElementById('root')!).render(<App />);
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
        '.mp4': 'empty',
        '.svg': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
    });
    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const port = (server.address() as { port: number }).port;
    await page.goto(`http://127.0.0.1:${port}/#/p/work/nodes`);

    // Wait for node list to render
    await page.locator('.node-row').first().getByText('美国服务器 · Claude').waitFor();

    // ------------------------------------------------------------------
    // 1. Export flow: unencrypted copy + download, then encrypted mode
    // ------------------------------------------------------------------
    await page.locator('.node-row').nth(0).locator('.node-expand-btn').click();
    await page.locator('.node-row-drawer').waitFor();
    await page.locator('.node-drawer-foot').getByRole('button', { name: '分享配置' }).click();

    const exportDialog = page.locator('dialog[open]');
    await exportDialog.getByText('同时包含该节点下的 2 个云端 Agent 配置').waitFor();
    await exportDialog.getByText('Claude 主力').waitFor();
    await exportDialog.getByText('Codex 审查').waitFor();
    assert.equal(await exportDialog.getByText('已归档 Agent').count(), 0);
    assert.equal(await exportDialog.getByText('其他节点 Agent').count(), 0);

    // Unencrypted export
    await exportDialog.getByRole('button', { name: '生成分享配置' }).click();
    await exportDialog.locator('textarea.share-code-box').waitFor();
    assert.equal(
      await exportDialog.locator('textarea.share-code-box').inputValue(),
      'crossnode-node:v1:PLAIN_EXPORT_CODE_001',
    );
    await exportDialog.getByRole('button', { name: '复制分享码' }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: '导出 .json 文件' }).click(),
    ]);
    assert.equal(download.suggestedFilename(), 'us-claude.crossnode-node.json');

    // Switch back to generate encrypted bundle with manually entered SSH password
    await exportDialog.getByRole('button', { name: '重新生成' }).click();
    await exportDialog.getByLabel('用系统生成的强随机口令加密并携带 SSH 密码').check();
    await exportDialog.getByText('Crossnode 不会读取本机已保存的密码').waitFor();
    const generateBtn = exportDialog.getByRole('button', { name: '生成分享配置' });
    assert.equal(await generateBtn.isDisabled(), true);
    await exportDialog.getByLabel('SSH 密码', { exact: true }).fill('SUPER_SECRET_SSH_PW_999');
    assert.equal(await generateBtn.isDisabled(), false);
    await generateBtn.click();

    await exportDialog.getByText('系统生成的 20 位解密口令').waitFor();
    await exportDialog.getByText('请通过不同渠道发送口令与分享码').waitFor();
    assert.equal(
      await exportDialog.getByLabel('解密口令', { exact: true }).inputValue(),
      'XK9P-7Q2M-4V8N-6R3W-5T1Y',
    );
    await exportDialog.getByRole('button', { name: '复制口令' }).click();
    await exportDialog.getByRole('button', { name: '完成' }).click();

    const copiedTexts = await page.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts,
    );
    assert.ok(copiedTexts.includes('crossnode-node:v1:PLAIN_EXPORT_CODE_001'));
    assert.ok(copiedTexts.includes('XK9P-7Q2M-4V8N-6R3W-5T1Y'));

    // ------------------------------------------------------------------
    // 2. Import flow: Paste encrypted share code -> locked -> wrong pass ->
    //    unlock -> diff conflict defaults to create -> trust gate -> connect
    // ------------------------------------------------------------------
    await page.locator('.page-head').getByRole('button', { name: '导入配置' }).click();
    const importDialog = page.locator('dialog[open]');
    await importDialog.getByLabel('节点分享码或 JSON 内容').fill('crossnode-node:v1:ENC_BUNDLE_SECRET_PAYLOAD_XYZ');
    await importDialog.getByRole('button', { name: '解析预览' }).click();

    // Locked prompt appears
    await importDialog.getByText('加密分享包', { exact: true }).waitFor();
    await importDialog.getByText('包含 SSH 密码', { exact: true }).waitFor();
    await importDialog.getByText('2 个 Agent', { exact: true }).waitFor();

    // Wrong passphrase shows error without wiping raw
    await importDialog.getByLabel('解密口令', { exact: true }).fill('WRONG_PASS');
    await importDialog.getByRole('button', { name: '解锁并预览' }).click();
    await importDialog.getByText('SHARE_DECRYPT_FAILED', { exact: true }).waitFor();
    assert.equal(
      await importDialog.getByLabel('节点分享码或 JSON 内容', { exact: true }).inputValue(),
      'crossnode-node:v1:ENC_BUNDLE_SECRET_PAYLOAD_XYZ',
    );

    // Correct passphrase unlocks preview
    await importDialog.getByLabel('解密口令', { exact: true }).fill('VALID_SHARE_PASS_2026');
    await importDialog.getByRole('button', { name: '解锁并预览' }).click();

    await importDialog.getByText('198.51.100.42:22', { exact: true }).waitFor();
    await importDialog.getByText('主机指纹（来自分享码，尚未在本机确认）', { exact: true }).waitFor();
    await importDialog.getByText('SHA256:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEFG', { exact: true }).waitFor();
    assert.equal(await importDialog.getByText('已验证安全').count(), 0);

    // Diff conflict defaults to "create" (新建为独立节点)
    await importDialog.locator('.share-diff-chip', { hasText: 'remote_root' }).waitFor();
    await importDialog.locator('.share-diff-chip', { hasText: 'remote_claude' }).waitFor();
    const createRadio = importDialog.locator('input[type="radio"][name="share-target-mode"]').nth(0);
    assert.equal(await createRadio.isChecked(), true);

    // Hovering interactive controls must not change any control size, pop a border on quiet buttons,
    // or restyle disabled submit buttons.
    const hoverTargets = await importDialog
      .locator('button, input, label, textarea, select')
      .all();
    for (const loc of hoverTargets) {
      await page.mouse.move(2, 2);
      const before = await importDialog.evaluate((dlg) =>
        [...dlg.querySelectorAll('*')].map((el) => {
          const r = el.getBoundingClientRect();
          return [r.width, r.height];
        }),
      );
      const meta = await loc.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          disabled: el.matches(':disabled'),
          isQuietBtn: el.classList.contains('btn') && el.classList.contains('quiet'),
          bg: cs.backgroundColor,
          bd: cs.borderTopColor,
        };
      });
      await loc.scrollIntoViewIfNeeded();
      await loc.hover({ force: true });
      const after = await importDialog.evaluate((dlg) =>
        [...dlg.querySelectorAll('*')].map((el) => {
          const r = el.getBoundingClientRect();
          return [r.width, r.height];
        }),
      );
      for (let i = 0; i < before.length; i++) {
        assert.ok(
          Math.abs(after[i]![0] - before[i]![0]) <= 0.1 && Math.abs(after[i]![1] - before[i]![1]) <= 0.1,
          'Hovering controls in node share import dialog must not change element dimensions',
        );
      }
      if (meta.isQuietBtn) {
        const hoverBd = await loc.evaluate((el) => getComputedStyle(el).borderTopColor);
        assert.equal(hoverBd, 'rgba(0, 0, 0, 0)', 'Quiet buttons must stay borderless on hover');
      }
      if (meta.disabled) {
        const hoverStyle = await loc.evaluate((el) => {
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, bd: cs.borderTopColor };
        });
        assert.deepEqual(hoverStyle, { bg: meta.bg, bd: meta.bd }, 'Disabled buttons must not change style on hover');
      }
    }
    const controlGeometry = await importDialog.evaluate((dlg) => {
      const body = dlg.querySelector('.dlg-body')!;
      return {
        overflowX: body.scrollWidth - body.clientWidth,
        controls: [...dlg.querySelectorAll('input[type="checkbox"], input[type="radio"]')].map((el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height), appearance: getComputedStyle(el).appearance };
        }),
      };
    });
    assert.equal(controlGeometry.overflowX, 0, 'Import dialog body must not overflow horizontally');
    for (const c of controlGeometry.controls) {
      assert.deepEqual(c, { w: 16, h: 16, appearance: 'none' });
    }

    // Submit is disabled until confirm_share_trust is checked
    const importSubmitBtn = importDialog.getByRole('button', { name: '验证并连接' });
    assert.equal(await importSubmitBtn.isDisabled(), true);
    await importDialog
      .getByLabel('我确认该分享码来源可信，且目标地址 198.51.100.42:22 为预期服务器')
      .check();
    assert.equal(await importSubmitBtn.isDisabled(), false);

    await importSubmitBtn.click();

    // Receipt appears
    await importDialog.getByText('已创建节点', { exact: true }).waitFor();
    await importDialog.getByText('与分享码指纹一致（首次信任）', { exact: true }).waitFor();
    await importDialog.getByText('已启动本机独立 CNS 运行时预热', { exact: true }).waitFor();
    await importDialog.getByText('已启动轻量启动检查', { exact: true }).waitFor();
    await importDialog.getByText('已复用', { exact: true }).waitFor();
    await importDialog.getByRole('button', { name: '完成' }).click();

    // Newly imported node appears in refreshed nodes list
    await page.locator('.node-row').getByText('东京 GPU 节点', { exact: true }).waitFor();

    // ------------------------------------------------------------------
    // 3. Import flow: File Drop (.json)
    // ------------------------------------------------------------------
    await page.locator('.page-head').getByRole('button', { name: '导入配置' }).click();
    await importDialog.getByRole('button', { name: '导入 .json 文件' }).click();
    const fileJson = JSON.stringify({ marker: 'eu-file-share-marker', version: 1 });
    await importDialog.locator('input[type="file"]').setInputFiles({
      name: 'eu-node.crossnode-node.json',
      mimeType: 'application/json',
      buffer: Buffer.from(fileJson, 'utf8'),
    });
    await importDialog.getByText('203.0.113.77:2222', { exact: true }).waitFor();
    await importDialog.getByText('SHA256:EuHostKeyFingerprint09876543210987654321098', { exact: true }).waitFor();
    await importDialog.getByText('分享方私钥文件名参考：id_ed25519_eu').waitFor();
    await importDialog.getByRole('button', { name: '取消' }).click();

    // ------------------------------------------------------------------
    // 4. Uncertain failure on nodes.share.import must NOT persist secrets to localStorage
    // ------------------------------------------------------------------
    await page.locator('.page-head').getByRole('button', { name: '导入配置' }).click();
    await importDialog.getByLabel('节点分享码或 JSON 内容', { exact: true }).fill('crossnode-node:v1:FAIL_UNCERTAIN_TEST');
    await importDialog.getByRole('button', { name: '解析预览' }).click();
    await importDialog.getByText('198.51.100.99:22', { exact: true }).waitFor();
    await importDialog.getByLabel('SSH 密码', { exact: true }).fill('FAILED_IMPORT_SECRET_PW_888');
    await importDialog
      .getByLabel('我确认该分享码来源可信，且目标地址 198.51.100.99:22 为预期服务器')
      .check();
    await importDialog.getByRole('button', { name: '验证并连接' }).click();
    await importDialog.getByText('BACKEND_INTERRUPTED', { exact: true }).waitFor();
    await importDialog.getByRole('button', { name: '取消' }).click();

    // ------------------------------------------------------------------
    // 5. Offline Pending-Trust Connect Gate
    // ------------------------------------------------------------------
    const offlineRow = page.locator('.node-row').filter({ hasText: '离线导入节点' });
    await offlineRow.getByText('待核验指纹', { exact: true }).waitFor();
    await offlineRow.getByRole('button', { name: '连接' }).click();

    const connectDialog = page.locator('dialog[open]');
    await connectDialog.getByText('首次连接需确认服务器身份').waitFor();
    await connectDialog.getByText('192.0.2.88:22 · SHA256:PendingTrustFingerprint123456789012345678901').waitFor();

    await connectDialog.getByLabel('密码', { exact: true }).fill('OFFLINE_CONNECT_PW_777');
    const connectSubmit = connectDialog.getByRole('button', { name: '连接', exact: true });
    assert.equal(await connectSubmit.isDisabled(), true, 'Connect button must stay disabled until pending trust is confirmed');

    await connectDialog.getByLabel('我确认该服务器地址与主机指纹可信').check();
    assert.equal(await connectSubmit.isDisabled(), false);
    await connectSubmit.click();
    await connectDialog.waitFor({ state: 'detached' });

    // Verify exact RPC payloads
    const rpcCalls = await page.evaluate(
      () => (window as unknown as { __rpcCalls: RpcCallRecord[] }).__rpcCalls,
    );

    const exportCalls = rpcCalls.filter((c) => c.method === 'nodes.share.export');
    assert.equal(exportCalls.length, 2);
    assert.deepEqual(exportCalls[0]!.params, {
      node_id: 'us-claude',
      include_agents: true,
      agent_profile_ids: ['prof-claude-1', 'prof-codex-2'],
      include_ssh_password: false,
    });
    assert.deepEqual(exportCalls[1]!.params, {
      node_id: 'us-claude',
      include_agents: true,
      agent_profile_ids: ['prof-claude-1', 'prof-codex-2'],
      include_ssh_password: true,
      password_override: 'SUPER_SECRET_SSH_PW_999',
    });

    const importCalls = rpcCalls.filter((c) => c.method === 'nodes.share.import');
    assert.equal(importCalls.length, 2);
    assert.equal(importCalls[0]!.params.target_mode, 'create');
    assert.equal(importCalls[0]!.params.confirm_share_trust, true);
    assert.equal(importCalls[0]!.params.connect_now, true);
    assert.equal(importCalls[0]!.params.passphrase, 'VALID_SHARE_PASS_2026');

    const connectCall = rpcCalls.find((c) => c.method === 'nodes.connect');
    assert.ok(connectCall, 'nodes.connect should be called');
    assert.equal(connectCall.params.node_id, 'offline-shared');
    assert.equal(connectCall.params.confirm_pending_trust, true);

    // ------------------------------------------------------------------
    // 6. Zero-secret localStorage assertion
    // ------------------------------------------------------------------
    const storageDump = await page.evaluate(() => {
      const entries: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key !== null) entries[key] = localStorage.getItem(key) ?? '';
      }
      return JSON.stringify(entries);
    });

    for (const secret of [
      'SUPER_SECRET_SSH_PW_999',
      'VALID_SHARE_PASS_2026',
      'WRONG_PASS',
      'ENC_BUNDLE_SECRET_PAYLOAD_XYZ',
      'XK9P-7Q2M-4V8N-6R3W-5T1Y',
      'OFFLINE_CONNECT_PW_777',
      'FAILED_IMPORT_SECRET_PW_888',
    ]) {
      assert.equal(
        storageDump.includes(secret),
        false,
        `localStorage must never contain secret "${secret}"`,
      );
    }

    assert.deepEqual(errors, []);
  },
);
