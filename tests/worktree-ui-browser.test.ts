import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const SRC = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const now = '2026-12-23T00:00:00.000Z';
const project = { id: 'proj-wt', name: 'DemoRepo', root: 'D:/tmp/DemoRepo', node_id: 'local', open: true, created_at: now };
const policy = { primary_write_policy: 'parallel', default_work_location: 'new_worktree', bootstrap_command: null };

type Call = { method: string; params: any };
type Answer = (call: Call) => unknown;
const rejected = (code: string, message: string) => ({ rejected: { code, message, outcome: 'rejected' } });

/** Renders `entry` against RPC answers given by method name; lists default to empty. */
async function open(t: TestContext, entry: string, answers: Record<string, unknown | Answer>) {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { setLocale } from ${JSON.stringify(SRC + '/lib-i18n.ts')};
        setLocale('zh-CN');
        ${entry}
        createRoot(document.getElementById('root')).render(<Fixture />);`,
    },
    loader: Object.fromEntries(
      ['css', 'png', 'jpg', 'webp', 'mp4', 'webm', 'svg', 'gif', 'woff', 'woff2'].map((ext) => [`.${ext}`, 'empty' as const]),
    ),
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'error',
  });
  const calls: Call[] = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') {
      response.setHeader('Content-Type', 'text/javascript');
      return response.end(bundle.outputFiles[0]!.contents);
    }
    if (request.method !== 'POST') {
      if (request.url?.includes('events')) {
        response.setHeader('Content-Type', 'text/event-stream');
        return response.write('event: open\ndata: {"epoch":"1","last_sequence":0}\n\n');
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      return response.end('<!doctype html><html lang="zh-CN"><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { method, params, request_id } = JSON.parse(body);
    calls.push({ method, params });
    const answer = answers[method];
    const data: any =
      typeof answer === 'function'
        ? answer({ method, params })
        : (answer ?? (/\.(list|messages|interjections|events|unread_counts|list_pinned)$/.test(method) ? [] : { files: [], items: [] }));
    response.statusCode = data?.rejected ? 409 : 200;
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({ api_version: '1', request_id, ok: !data?.rejected, ...(data?.rejected ? { error: data.rejected } : { data }) }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN' });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return { page, calls, errors };
}

test('a dirty worktree can be deleted after a second confirmation, and primary edits do not disable merging', { timeout: 60_000 }, async (t) => {
  const worktree = {
    id: 'wt-dirty',
    project_id: project.id,
    root: 'D:/tmp/wt-dirty',
    code_root: 'D:/tmp/wt-dirty',
    base_commit: '1234567890abcdef',
    branch_ref: 'refs/heads/crossnode/wt-dirty',
    status: 'ready',
    created_at: now,
    bootstrap_status: null,
    bootstrap_error: null,
  };
  const { page, calls, errors } = await open(
    t,
    `import { WorktreeDialog } from ${JSON.stringify(SRC + '/sessions/WorktreeDialog.tsx')};
     import { LabView } from ${JSON.stringify(SRC + '/view-lab.tsx')};
     import { Toasts } from ${JSON.stringify(SRC + '/ui-kit.tsx')};
     localStorage.setItem('crossnode.lab.tab', JSON.stringify('workspaces'));
     const worktree = ${JSON.stringify(worktree)};
     function Fixture() {
       const [open, setOpen] = useState(true);
       return <>
         <LabView project={${JSON.stringify(project)}} />
         {open ? <WorktreeDialog projectId="proj-wt" workspaceId="wt-dirty" workspace={worktree} onClose={() => setOpen(false)} /> : null}
         <Toasts />
       </>;
     }`,
    {
      'workspaces.list': [worktree],
      'workspaces.policy.get': policy,
      'workspaces.changes': {
        workspace_id: worktree.id,
        base_commit: worktree.base_commit,
        branch_ref: worktree.branch_ref,
        code_root: worktree.code_root,
        status: 'ready',
        files: [{ path: 'src/dirty.ts', kind: 'modified' }],
        truncated: false,
        uncommitted_count: 1,
        ahead_commits: 1,
        primary_branch: 'main',
        primary_dirty: true,
      },
      'files.external_capabilities': { reveal: false, editor: null },
      'workspaces.remove': ({ params }: Call) =>
        params.force
          ? { removed: true, workspace_id: worktree.id, branch_ref: worktree.branch_ref, branch_deleted: false }
          : rejected('VERSION_CONFLICT', 'Worktree has uncommitted changes. Confirm force removal to discard them.'),
    },
  );
  const confirms: string[] = [];
  let discard = true;
  page.on('dialog', async (dialog) => {
    confirms.push(dialog.message());
    if (/强制删除/.test(dialog.message()) && !discard) await dialog.dismiss();
    else await dialog.accept();
  });
  const forces = () => calls.filter((call) => call.method === 'workspaces.remove').map((call) => call.params.force);

  await page.getByText('Git 提交与合并').first().click();
  assert.equal(await page.getByRole('button', { name: '合并回主分支' }).isEnabled(), true);

  await page.getByRole('button', { name: '删除工作树' }).click();
  await page.getByText('分支「crossnode/wt-dirty」还有未合入的提交，已保留').waitFor();
  assert.deepEqual(forces(), [false, true]);
  assert.match(confirms[1]!, /未提交的改动/);

  // The list offers the same choice; declining it keeps the worktree and is not an error.
  discard = false;
  const second = page.waitForEvent('dialog', (dialog) => /强制删除/.test(dialog.message()));
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await second;
  await page.getByRole('button', { name: '删除', exact: true }).and(page.locator(':enabled')).waitFor();
  assert.deepEqual(forces(), [false, true, false]);
  assert.equal(confirms.length, 4);
  assert.equal(await page.locator('.notice[data-tone="bad"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('choosing the current directory for a new conversation is kept when new worktrees are the default', { timeout: 60_000 }, async (t) => {
  const profile = { id: 'prof-claude', name: 'Claude', provider: 'claude', node_id: 'local', revision: 1, archived_at: null };
  const opened = { workspace: project, grants: [], node: { hostname: 'QA', platform: 'win32', arch: 'x64' } };
  const conversations: any[] = [];
  const { page, calls, errors } = await open(
    t,
    `import { App } from ${JSON.stringify(SRC + '/view-shell.tsx')};
     localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ 'proj-wt': true }));
     location.hash = '#/p/proj-wt/sessions';
     const Fixture = App;`,
    {
      'projects.list': [project],
      'projects.open': opened,
      'projects.inspect': opened,
      'system.preferences.get': { locale: 'zh-CN', notify_mode: 'background', last_project_id: project.id, theme: 'light' },
      'system.info': { version: '0', features: {} },
      'system.capabilities': { version: '0', features: {} },
      'agent_profiles.list': [profile],
      'agent_profiles.get': profile,
      'agent_profiles.controls': {
        provider: 'claude',
        default_controls: {},
        permissions: [],
        functions: { compact: { supported: false }, plan: { supported: false }, goal: { supported: false } },
      },
      'agent_profiles.models': { models: [] },
      'agents.models': { models: [] },
      'character_animations.catalogue': { packs: [], pack_versions: [], media: [], bindings: [] },
      'workspaces.policy.get': policy,
      'git.summary': {
        state: 'ready',
        is_git_repo: true,
        branch: { head: 'main', oid: '1234567', detached: false, unborn: false },
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
        dirty: false,
      },
      'conversations.list': () => conversations,
      'conversations.get': () => conversations[0],
      'conversations.calls.list': { calls: [] },
      'conversations.changes_summary': { files: [], files_count: 0, additions: 0, deletions: 0 },
      'trash.count': { archived: 0, deleted: 0 },
      'pending.summary': { projects: [] },
      'background_tasks.list': { tasks: [] },
      'conversations.create': ({ params }: Call) => {
        conversations.unshift({
          id: params.id,
          project_id: params.project_id,
          title: '',
          title_source: 'auto',
          revision: 1,
          agent_profile_id: profile.id,
          agent_profile: profile,
          created_at: now,
          updated_at: now,
          last_activity_at: now,
          turn_count: 0,
          active_session_id: null,
          last_session_id: null,
          response_completed_at: null,
          cleanup_pending: false,
          unread: false,
          attention: 'none',
          archived: false,
          deleted: false,
          pinned_at: null,
          status: 'idle',
          settings: params.settings,
          runtime_options: params.runtime_options ?? {},
          checkout_id: 'primary',
        });
        return conversations[0];
      },
    },
  );

  await page.getByRole('button', { name: '新建会话' }).first().click();
  await page.locator('input[type=checkbox]:checked').waitFor();
  const choice = page.getByRole('checkbox', { name: '独立工作树' });
  assert.equal(await choice.isChecked(), true, 'the project default');
  await choice.uncheck();
  await page.getByRole('button', { name: '创建会话' }).click();

  const toggle = page.locator('.worktree-toggle');
  await toggle.waitFor();
  await page.waitForTimeout(500); // Long enough for the project default to load and wrongly apply.
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal(calls.find((call) => call.method === 'conversations.create')!.params.work_location, undefined);

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'it can still be turned on here');
  assert.deepEqual(errors, []);
});
