import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR ?? '.scratch/claude-select-browser');

test(
  'Unified Claude Code Select opens themed popover, supports keyboard/dialog/optgroup/narrow viewports, and preserves selectOption',
  { timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
          import { Dialog, Field, Button, Select } from ${JSON.stringify(src + '/ui-kit.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-extra.css')};
          import ${JSON.stringify(src + '/styles-feedback.css')};
          import ${JSON.stringify(src + '/styles-onboarding.css')};
          import ${JSON.stringify(src + '/styles-connections.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const now = new Date().toISOString();

          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('events')) {
              return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
                headers: { 'Content-Type': 'text/event-stream' },
              });
            }
            const req = JSON.parse(init.body);
            let data = {};
            switch (req.method) {
              case 'projects.list':
                data = [{ id: 'work', name: 'work', root: 'D:/PythonCode/Agent/work', node_id: 'local', open: true, created_at: now }];
                break;
              case 'system.preferences.get':
                data = { locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work' };
                break;
              case 'system.preferences.set':
                data = { locale: req.params.locale ?? 'zh-CN', notify_mode: req.params.notify_mode ?? 'background', last_project_id: 'work' };
                break;
              case 'conversations.unread_counts':
                data = [];
                break;
              case 'agent_profiles.list':
                data = [
                  { id: 'codex-1', name: 'Codex', provider: 'codex', node_id: 'local', archived_at: null },
                  { id: 'dsh-1', name: 'DeepSeek Harness', provider: 'dsh', node_id: 'local', archived_at: null },
                  { id: 'claude-1', name: 'Claude Code', provider: 'claude', node_id: 'local', archived_at: null },
                  { id: 'us8-claude', name: '美8-Claude Code', provider: 'claude', node_id: 'us8', archived_at: null },
                ];
                break;
              case 'character_animations.catalogue':
                data = { packs: [], pack_versions: [], media: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 3 }] };
                break;
              case 'system.capabilities':
              case 'system.info':
                data = {
                  version: '0.1.0',
                  features: {
                    guided_node_onboarding: true,
                    character_animations: true,
                    saved_ssh_credentials: true,
                  },
                };
                break;
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          function DialogHarness() {
            const [open, setOpen] = useState(true);
            const [submitted, setSubmitted] = useState(0);
            const [choice, setChoice] = useState('sonnet');
            return (
              <>
                <Dialog
                  open={open}
                  title="模型配置"
                  onClose={() => setOpen(false)}
                  onSubmit={() => setSubmitted((n) => n + 1)}
                  footer={
                    <>
                      <output data-testid="dlg-choice">{choice}</output>
                      <output data-testid="dlg-submitted">{submitted}</output>
                      <Button variant="quiet" onClick={() => setOpen(false)}>取消</Button>
                      <Button type="submit" variant="primary">保存</Button>
                    </>
                  }
                >
                  <Field label="推理模型">
                    <Select className="select" value={choice} onChange={(e) => setChoice(e.target.value)}>
                      <optgroup label="Claude 4">
                        <option value="opus">Claude Opus 4.7 · 最强推理</option>
                        <option value="sonnet">Claude Sonnet 4.6 · 均衡高速</option>
                      </optgroup>
                      <optgroup label="OpenAI">
                        <option value="codex">GPT-5.4 Codex · 代码专家</option>
                        <option value="disabled-model" disabled>旧版预览 · 已停用</option>
                      </optgroup>
                    </Select>
                  </Field>
                </Dialog>
                <output data-testid="dlg-open">{String(open)}</output>
              </>
            );
          }

          if (location.search.includes('dialog')) {
            createRoot(document.getElementById('root')!).render(<DialogHarness />);
          } else {
            location.hash = '#/p/work/system/animations';
            createRoot(document.getElementById('root')!).render(<App />);
          }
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
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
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

    await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole('heading', { name: '动画包编辑', exact: true }).waitFor();

    // 1. Switch Apply-to to "单个成员" via custom click + popover option click!
    const scopeCombo = page.getByRole('combobox', { name: '应用范围', exact: true });
    await scopeCombo.click();
    const pop = page.locator('.cselect-pop');
    await pop.waitFor({ state: 'visible' });
    await pop.getByRole('option', { name: '单个成员', exact: true }).click();
    await pop.waitFor({ state: 'detached' });
    assert.equal(await scopeCombo.inputValue(), 'profile');

    // 2. Open the exact "成员" dropdown from the user's screenshot!
    const memberCombo = page.getByRole('combobox', { name: '成员', exact: true });
    await memberCombo.click();
    await pop.waitFor({ state: 'visible' });
    const options = pop.getByRole('option');
    assert.equal(await options.count(), 4);

    // Move hover/highlight to second option so both checkmark and hover pill are visible in screenshot
    await options.nth(1).hover();
    const popStyles = await pop.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { borderRadius: cs.borderRadius, zIndex: cs.zIndex };
    });
    assert.equal(popStyles.borderRadius, '10px');

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'select-member-open-light.png') });

    // Dark mode screenshot of the open popover
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'select-member-open-dark.png') });

    // Select 4th option ("美8-Claude Code · Claude Code") via click
    await options.nth(3).click();
    await pop.waitFor({ state: 'detached' });
    assert.equal(await memberCombo.inputValue(), 'us8-claude');

    // Narrow 390px viewport check with popover open
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await memberCombo.click();
    await pop.waitFor({ state: 'visible' });
    const narrowBox = await pop.boundingBox();
    assert.ok(
      narrowBox && narrowBox.x >= 0 && narrowBox.x + narrowBox.width <= 391 && narrowBox.y >= 0 && narrowBox.y + narrowBox.height <= 845,
      'Custom select popover stays strictly inside 390px mobile viewport',
    );
    await memberCombo.press('Escape');
    await pop.waitFor({ state: 'detached' });

    // 3. Verify Dialog top-layer, optgroup headers, disabled options, Enter (no submit), and Escape (no dialog close)
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`http://127.0.0.1:${port}/?dialog=1`);
    const dlgCombo = page.getByRole('combobox', { name: '推理模型', exact: true });
    await dlgCombo.click();
    await pop.waitFor({ state: 'visible' });
    assert.equal(await pop.locator('.cselect-group-label').count(), 2);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'select-dialog-open-light.png') });

    // ArrowDown skips disabled option and selects GPT-5.4 Codex via Enter without submitting dialog form
    await dlgCombo.press('ArrowDown');
    await dlgCombo.press('ArrowDown'); // should not land on disabled-model
    await dlgCombo.press('Enter');
    await pop.waitFor({ state: 'detached' });
    assert.equal(await page.getByTestId('dlg-choice').innerText(), 'codex');
    assert.equal(await page.getByTestId('dlg-submitted').innerText(), '0');
    assert.equal(await page.getByTestId('dlg-open').innerText(), 'true');

    // Reopen and press Escape -> closes popover, keeps dialog open!
    await dlgCombo.press(' ');
    await pop.waitFor({ state: 'visible' });
    await dlgCombo.press('Escape');
    await pop.waitFor({ state: 'detached' });
    assert.equal(await page.getByTestId('dlg-open').innerText(), 'true');

    assert.deepEqual(errors, []);
  },
);
