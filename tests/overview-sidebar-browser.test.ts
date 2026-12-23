import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Overview right sidebar unifies Environment, Claude-aligned Changes, Connectors, and Native Subagents (zero twin rail), and commits safely via GitCommitDialog',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useEffect } from 'react';
          import { createRoot } from 'react-dom/client';
          import { TaskBrowserWorkspace, TaskBrowserHeaderTools, useTaskBrowserTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
          import { NativeSubagentLayout } from ${JSON.stringify(src + '/ui-native-subagents.tsx')};
          import { ChangesSummary } from ${JSON.stringify(src + '/ui-changes-summary.tsx')};
          import { SessionDashboard } from ${JSON.stringify(src + '/ui-dashboard.tsx')};
          import { Toasts } from ${JSON.stringify(src + '/ui-kit.tsx')};
          import { toast, toasts } from ${JSON.stringify(src + '/lib-store.ts')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const mockProject = {
            id: 'proj-work',
            name: 'work',
            root: 'D:\\\\PythonCode\\\\Agent\\\\work',
            node_id: 'local-project-work',
            open: true,
            created_at: new Date().toISOString(),
            git_summary: {
              checkout_id: 'primary',
              state: 'ready',
              is_git_repo: true,
              head_ref: 'master',
              head_oid: 'a1b2c3d4e5f6',
              detached: false,
              unborn: false,
              upstream: 'origin/master',
              ahead: 2,
              behind: 0,
              counts: { staged: 1, unstaged: 3, untracked: 2, conflicted: 0 },
              dirty: true,
              stale: false,
              observed_at: new Date().toISOString(),
            },
            active_worktree_count: 1,
          };

          function ChatStage() {
            const tools = useTaskBrowserTools();
            const registerOverviewHost = tools?.registerOverviewHost;
            useEffect(() => {
              if (!registerOverviewHost) return;
              registerOverviewHost({
                project: mockProject as any,
                conversationId: 'conv-overview-1',
                provider: 'claude',
                model: 'claude-opus-4-6',
                agentProfileId: 'prof-claude',
                active: false,
                readOnly: false,
                refreshKey: '1',
              });
              return () => registerOverviewHost(null);
            }, [registerOverviewHost]);

            return (
              <NativeSubagentLayout projectId="proj-work" conversationId="conv-overview-1">
                <section className="panel chat-pane" style={{ display: 'flex', flexDirection: 'column', height: '100%', border: 0, borderRadius: 0 }}>
                  <header className="solo-chat-header" style={{ padding: '10px 16px', borderBottom: '1px solid var(--line)' }}>
                    <div className="panel-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <strong style={{ fontSize: 14, color: 'var(--ink)' }}>优化右侧概览侧栏与子任务收拢</strong>
                      </div>
                      <div className="chat-header-tools">
                        <ChangesSummary conversationId="conv-overview-1" projectId="proj-work" />
                        <TaskBrowserHeaderTools />
                      </div>
                    </div>
                  </header>
                  <div style={{ flex: 1, padding: '20px 24px', overflow: 'auto', color: 'var(--ink-2)', fontSize: 13.5, lineHeight: 1.6 }}>
                    <p style={{ margin: '0 0 12px', color: 'var(--ink)' }}>已将原生子任务无缝整合进右侧概览面板，消除对话区旁的双右栏挤压，并在同一视觉层级下保留实时状态、树状展开与详情抽屉。</p>
                    <p style={{ margin: 0 }}>工作区变更支持精确勾选待提交文件并内联预览 Diff，未跟踪文件默认不勾选以防误提交。</p>
                  </div>
                  <footer style={{ padding: '10px 16px', borderTop: '1px solid var(--line)', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
                    <SessionDashboard projectId="proj-work" conversationId="conv-overview-1" provider="claude" active={false} />
                  </footer>
                </section>
              </NativeSubagentLayout>
            );
          }

          (window as unknown as { __showToast?: (text: string) => void; __clearToasts?: () => void }).__showToast = (text: string) => toast(text, 'ok');
          (window as unknown as { __showToast?: (text: string) => void; __clearToasts?: () => void }).__clearToasts = () => toasts.set([]);

          createRoot(document.getElementById('root')!).render(
            <>
              <div style={{ height: '100dvh', background: 'var(--bg)' }}>
                <TaskBrowserWorkspace projectId="proj-work" target={{ kind: 'conversation', id: 'conv-overview-1' }}>
                  <ChatStage />
                </TaskBrowserWorkspace>
              </div>
              <Toasts />
            </>
          );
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
    const now = new Date().toISOString();
    const secAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    const mockSubagents = [
      {
        id: 'sub-live-claude',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Claude Code',
        provider: 'claude',
        native_id: 'nat-1',
        parent_native_id: null,
        root_native_id: 'nat-1',
        title: '查找前端入口与侧栏布局',
        task: '检查 TaskBrowserWorkspace 与 NativeSubagentLayout 的联动关系。',
        model: 'claude-opus-4-6',
        status: 'running',
        activity: '正在读取 packages/workbench/src/ui-task-browser.tsx',
        output: '已定位右侧 Dock 的统一宿主容器，正在核对宽度约束。',
        started_at: secAgo(14),
        updated_at: now,
        ended_at: null,
        can_stop: true,
        execution_node: 'local-project-work',
        observation_state: 'live',
      },
      {
        id: 'sub-live-ag',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Antigravity',
        provider: 'antigravity',
        native_id: 'nat-2',
        parent_native_id: null,
        root_native_id: 'nat-2',
        title: '验证 Git 状态并发统计耗时',
        task: '在大型仓库下基准测试 git.status 并行读取性能。',
        model: 'gemini-4-neon',
        status: 'running',
        activity: '正在对比未跟踪文件分批扫描时间',
        output: '并发度 16 下总耗时显著下降。',
        started_at: secAgo(42),
        updated_at: now,
        ended_at: null,
        can_stop: true,
        execution_node: 'local-project-work',
        observation_state: 'live',
      },
      {
        id: 'sub-done-1',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Claude Code',
        provider: 'claude',
        native_id: 'nat-3',
        parent_native_id: null,
        root_native_id: 'nat-3',
        title: 'Backend Git & Contracts Researcher',
        task: '梳理 git.status 与 git.commit 协议定义。',
        model: 'claude-sonnet-4-6',
        status: 'completed',
        activity: '',
        output: '已完成全部后端协议与契约梳理。',
        started_at: secAgo(240),
        updated_at: secAgo(180),
        ended_at: secAgo(180),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      },
      {
        id: 'sub-done-1-child',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Claude Code',
        provider: 'claude',
        native_id: 'nat-3-a',
        parent_native_id: 'nat-3',
        root_native_id: 'nat-3',
        title: '核对 worktree 提交冲突边界',
        task: '验证 merge/rebase 状态下 commit_blocked_reason 返回值。',
        model: 'claude-sonnet-4-6',
        status: 'completed',
        activity: '',
        output: '所有阻塞场景均已覆盖。',
        started_at: secAgo(220),
        updated_at: secAgo(195),
        ended_at: secAgo(195),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      },
      {
        id: 'sub-done-2',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Antigravity',
        provider: 'antigravity',
        native_id: 'nat-4',
        parent_native_id: null,
        root_native_id: 'nat-4',
        title: 'Connectors & MCP Architecture Researcher',
        task: '核对原生 MCP 与 Crossnode 扩展体系映射关系。',
        model: 'gemini-4-flash',
        status: 'completed',
        activity: '',
        output: '已确认 [M] MCP 与 [S] Skill 的来源与去重逻辑。',
        started_at: secAgo(360),
        updated_at: secAgo(310),
        ended_at: secAgo(310),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      },
      {
        id: 'sub-done-3',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Antigravity',
        provider: 'antigravity',
        native_id: 'nat-5',
        parent_native_id: null,
        root_native_id: 'nat-5',
        title: 'UI Design System & Dock Researcher',
        task: '检查 DESIGN.md 配色与平铺排版规范。',
        model: 'gemini-4-flash',
        status: 'completed',
        activity: '',
        output: '确认采用纸面平铺 + 1px 细分隔线。',
        started_at: secAgo(420),
        updated_at: secAgo(390),
        ended_at: secAgo(390),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      },
      {
        id: 'sub-done-4',
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Antigravity',
        provider: 'antigravity',
        native_id: 'nat-6',
        parent_native_id: null,
        root_native_id: 'nat-6',
        title: 'Native Subagents UI Researcher',
        task: '调研原生子任务栏的 DOM 结构与详情抽屉。',
        model: 'gemini-4-flash',
        status: 'completed',
        activity: '',
        output: '已确认详情抽屉完全由行点击触发，可平滑迁移进 Overview。',
        started_at: secAgo(500),
        updated_at: secAgo(460),
        ended_at: secAgo(460),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `sub-done-extra-${index + 1}`,
        project_id: 'proj-work',
        session_id: 'sess-1',
        conversation_id: 'conv-overview-1',
        team_id: null,
        member_id: null,
        owner_name: 'Antigravity',
        provider: 'antigravity',
        native_id: `nat-extra-${index + 1}`,
        parent_native_id: null,
        root_native_id: `nat-extra-${index + 1}`,
        title: `Archive Explorer #${index + 1}`,
        task: `历史子任务验证样本 #${index + 1}`,
        model: 'gemini-4-flash',
        status: 'completed',
        activity: '',
        output: '已完成验证。',
        started_at: secAgo(560 + index * 30),
        updated_at: secAgo(540 + index * 30),
        ended_at: secAgo(540 + index * 30),
        can_stop: false,
        execution_node: 'local-project-work',
        observation_state: 'ended',
      })),
    ];

    let committed = false;
    const commitCalls: Array<{ message: string; paths: string[]; idempotency_key: string }> = [];

    const makeGitStatus = () => {
      if (committed) {
        return {
          entries: [
            { status: '??', path: 'scratch/draft-notes.md', original_path: null, additions: 12, deletions: 0, binary: false, staged: false, unstaged: false, untracked: true, conflicted: false },
            { status: '??', path: 'dist/temp-bundle.js', original_path: null, additions: 6, deletions: 0, binary: false, staged: false, unstaged: false, untracked: true, conflicted: false },
          ],
          truncated: false,
          omitted_paths: 1,
          repository_root_outside_workspace: false,
          checkout_id: 'primary',
          stats: {
            tracked_additions: 0,
            tracked_deletions: 0,
            untracked_additions: 18,
            tracked_files: 0,
            staged_files: 0,
            unstaged_files: 0,
            untracked_files: 2,
            conflicted_files: 0,
            binary_files: 0,
            truncated: false,
            unborn: false,
          },
          repo_state: {
            branch: 'master',
            oid: '9f8e7d6c5b4a',
            detached: false,
            unborn: false,
            upstream: 'origin/master',
            ahead: 3,
            behind: 0,
            in_progress_operation: null,
            conflicted: false,
            can_commit: true,
            commit_blocked_reason: null,
          },
        };
      }
      return {
        entries: [
          { status: 'M ', path: 'packages/workbench/src/ui-overview-pane.tsx', original_path: null, additions: 214, deletions: 12, binary: false, staged: true, unstaged: false, untracked: false, conflicted: false },
          { status: ' M', path: 'packages/workbench/src/styles-overview.css', original_path: null, additions: 96, deletions: 8, binary: false, staged: false, unstaged: true, untracked: false, conflicted: false },
          { status: ' M', path: 'packages/p0-host/src/git.ts', original_path: null, additions: 32, deletions: 8, binary: false, staged: false, unstaged: true, untracked: false, conflicted: false },
          { status: ' M', path: 'packages/workbench/src/assets/preview-icon.png', original_path: null, additions: null, deletions: null, binary: true, staged: false, unstaged: true, untracked: false, conflicted: false },
          { status: '??', path: 'scratch/draft-notes.md', original_path: null, additions: 12, deletions: 0, binary: false, staged: false, unstaged: false, untracked: true, conflicted: false },
          { status: '??', path: 'dist/temp-bundle.js', original_path: null, additions: 6, deletions: 0, binary: false, staged: false, unstaged: false, untracked: true, conflicted: false },
        ],
        truncated: false,
        omitted_paths: 1,
        repository_root_outside_workspace: false,
        checkout_id: 'primary',
        stats: {
          tracked_additions: 342,
          tracked_deletions: 28,
          untracked_additions: 18,
          tracked_files: 4,
          staged_files: 1,
          unstaged_files: 3,
          untracked_files: 2,
          conflicted_files: 0,
          binary_files: 1,
          truncated: false,
          unborn: false,
        },
        repo_state: {
          branch: 'master',
          oid: 'a1b2c3d4e5f6',
          detached: false,
          unborn: false,
          upstream: 'origin/master',
          ahead: 2,
          behind: 0,
          in_progress_operation: null,
          conflicted: false,
          can_commit: true,
          commit_blocked_reason: null,
        },
      };
    };

    const server = createServer(async (req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      if (req.url === '/api/v1/rpc') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const rpc = JSON.parse(body || '{}');
        let data: unknown = {};
        switch (rpc.method) {
          case 'system.capabilities':
          case 'capabilities.get':
            data = { features: { agent_dashboard: true, dashboard_quota_refresh: false } };
            break;
          case 'task_browsers.list':
            data = { enabled: true, web_enabled: false, auto_open: false, service_ids: [], tabs: [], services: [] };
            break;
          case 'files.external_capabilities':
            data = { platform: 'win32', editor: { id: 'vscode', label: 'VS Code' }, default_app: true, reveal: true };
            break;
          case 'projects.inspect':
            data = {
              node: { id: 'local-project-work', platform: 'win32', arch: 'x64', hostname: 'work', containment: 'windows-job-object' },
              workspace: { id: 'proj-work', name: 'work', root: 'D:\\PythonCode\\Agent\\work' },
            };
            break;
          case 'git.summary':
            data = {
              state: 'ready',
              is_git_repo: true,
              repository_root_outside_workspace: false,
              subproject_prefix: '',
              repo_root: 'D:\\PythonCode\\Agent\\work',
              git_dir: 'D:\\PythonCode\\Agent\\work\\.git',
              git_common_dir: 'D:\\PythonCode\\Agent\\work\\.git',
              in_progress_operation: null,
              branch: {
                head: 'master',
                oid: committed ? '9f8e7d6c5b4a' : 'a1b2c3d4e5f6',
                detached: false,
                unborn: false,
                upstream: 'origin/master',
                ahead: committed ? 3 : 2,
                behind: 0,
              },
              counts: committed
                ? { staged: 0, unstaged: 0, untracked: 2, conflicted: 0 }
                : { staged: 1, unstaged: 3, untracked: 2, conflicted: 0 },
              dirty: true,
              truncated: false,
              omitted_paths: 1,
              has_custom_filters: false,
              unavailable_reason: null,
              observed_at: now,
              checkout_id: 'primary',
              stale: false,
              cached: false,
              execution_node: 'local-project-work',
              read_only: true,
            };
            break;
          case 'git.status':
            data = makeGitStatus();
            break;
          case 'git.diff':
            data = {
              text: [
                `diff --git a/${rpc.params.path} b/${rpc.params.path}`,
                `--- a/${rpc.params.path}`,
                `+++ b/${rpc.params.path}`,
                '@@ -18,5 +18,7 @@ export function OverviewPane() {',
                '   const [contextOpen, setContextOpen] = useState(false);',
                '-  const label = "Legacy";',
                '+  const label = tr("概览", "Overview");',
                '+  const capsuleTone = contextLevel(percent);',
                '   return <section className="overview-pane" />;',
              ].join('\n'),
              truncated: false,
              omitted_paths: 0,
              checkout_id: 'primary',
              execution_node: 'local-project-work',
              read_only: true,
            };
            break;
          case 'git.commit':
            commitCalls.push({
              message: rpc.params.message,
              paths: rpc.params.paths,
              idempotency_key: rpc.params.idempotency_key,
            });
            committed = true;
            data = {
              committed: true,
              checkout_id: 'primary',
              branch_ref: 'refs/heads/master',
              commit_oid: '9f8e7d6c5b4a3210',
              summary: '9f8e7d6 ' + String(rpc.params.message).split('\n')[0],
              files_committed: rpc.params.paths.length,
            };
            break;
          case 'conversations.changes_summary':
            data = {
              additions: 124,
              deletions: 18,
              files: [
                { id: 'f-1', path: 'packages/workbench/src/ui-overview-pane.tsx', node_id: 'local', additions: 88, deletions: 10, restored: false },
                { id: 'f-2', path: 'packages/workbench/src/styles-overview.css', node_id: 'local', additions: 36, deletions: 8, restored: false },
              ],
            };
            break;
          case 'dashboard.get':
            data = {
              schema_version: 1,
              project_id: 'proj-work',
              conversation_id: 'conv-overview-1',
              team_conversation_id: null,
              session_id: 'sess-1',
              agent_profile_id: 'prof-claude',
              provider: 'claude',
              model: 'claude-opus-4-6',
              revision: 1,
              members: [],
              context: {
                used_tokens: 170000,
                window_tokens: 200000,
                used_percent: 85,
                quality: 'reported',
                observed_at: now,
                stale: false,
              },
              speed: { quality: 'unavailable', phase: 'idle', observed_at: now, stale: false, samples: [] },
              quota: { status: 'unavailable', observed_at: now, stale: false, shared: false, windows: [] },
            };
            break;
          case 'conversations.mcp.status':
            data = {
              status: 'available',
              observed_at: now,
              native_session_id: 'native-1',
              reconnect_allowed: false,
              servers: [
                { name: 'Magpie artifacts', status: 'connected', source: 'plugin' },
                { name: 'Magpie image', status: 'connected', source: 'plugin' },
                { name: 'GitHub MCP', status: 'needs-auth', source: 'project' },
              ],
              conversation_id: 'conv-overview-1',
              conversation_revision: 1,
              session_id: 'sess-1',
            };
            break;
          case 'extensions.preview':
            data = {
              blocking_issues: [],
              effective_hash: 'sha256:abc123',
              snapshot: {
                extensions: [
                  {
                    revision: 2,
                    definition: {
                      id: 'skill-code-review',
                      kind: 'skill',
                      enabled: true,
                      metadata: { name: '代码审查指南', description: '', version: '1.0', providers: ['claude'], required_mcp_ids: [] },
                      files: [],
                    },
                  },
                ],
              },
            };
            break;
          case 'subagents.list':
            data = mockSubagents;
            break;
          case 'subagents.get': {
            const match = mockSubagents.find((item) => item.id === rpc.params.subagent_id) ?? mockSubagents[0];
            data = { ...match, events: [], next_before: null, attempts: [] };
            break;
          }
          default:
            data = {};
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', ok: true, request_id: rpc.request_id, data }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const shotsDir = process.env.CAPTURE_OVERVIEW_SHOTS_DIR
      ? path.resolve(process.env.CAPTURE_OVERVIEW_SHOTS_DIR)
      : null;
    if (shotsDir) await fs.mkdir(shotsDir, { recursive: true });

    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await page.goto(baseUrl);

    // 1. Overview opens by default on 1360px desktop with sleek ~316px width,
    //    unified dock bar directly above the right sidebar, and ZERO redundant overview header or chat-header tool clutter.
    const panel = page.locator('.task-browser-panel');
    await panel.waitFor();
    assert.equal(await panel.getAttribute('data-active-tool'), 'overview');
    const panelBox = await panel.boundingBox();
    assert.ok(panelBox && Math.abs(panelBox.width - 316) <= 1, `Expected fixed 316px overview rail width, got ${panelBox?.width}`);
    assert.equal(await page.locator('.task-browser-resizer').count(), 0, 'Fixed-width Overview rail must not render a drag resizer over the chat scrollbar');
    assert.equal(await page.locator('.solo-chat-header .chat-header-tool').count(), 0, 'When right dock is open, tool icons move into the dock top bar instead of crowding the chat header');
    assert.equal(await page.locator('.task-browser-dock-bar .chat-header-tool').first().getAttribute('data-tool'), 'overview', 'Overview icon should lead the unified dock strip');
    assert.equal(await page.locator('.overview-pane-head').count(), 0, 'Redundant Overview title bar should be omitted beneath the unified dock strip');
    assert.equal(await page.locator('.chat-header-tool[data-tool="overview"]').count(), 1, 'Exactly one Overview tool button should exist in the DOM');

    // Wait for Environment, Changes, Context, Connectors, and unified Subtasks to hydrate
    await page.locator('.overview-pane').getByText('master').waitFor();
    await page.locator('.overview-changes-stat-btn').getByText('+360').waitFor();
    await page.locator('.overview-pane').getByText('Magpie artifacts').waitFor();
    await page.locator('.overview-pane').getByText('代码审查指南').waitFor();
    await page.locator('.overview-section-subagents').getByText('查找前端入口与侧栏布局').waitFor();
    // Context moved here from the status bar, whose ring now shows prompt-cache hit rate
    assert.equal(await page.locator('.overview-section-context').count(), 1, 'Overview hosts the context section');
    // Collapsed by default to a single row, like Claude Code; a click opens the details and is remembered.
    const contextToggle = page.locator('.overview-context-toggle');
    assert.equal(await contextToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.overview-context-body').count(), 0);
    await contextToggle.click();
    assert.equal(await contextToggle.getAttribute('aria-expanded'), 'true');
    await page.locator('.overview-context-body').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('crossnode.overview.context.expanded.v1')), '1');
    await contextToggle.click();
    assert.equal(await contextToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.session-dashboard .dashboard-context-ring').count(), 1, 'Status bar ring shows context usage');

    // Verify twin competing floating rail is completely gone when hosted inside Overview
    assert.equal(await page.locator('.native-subagent-rail').count(), 0, 'Standalone floating .native-subagent-rail must NOT render inside TaskBrowserWorkspace');
    const subagentLayout = page.locator('.native-subagent-layout');
    assert.equal(await subagentLayout.getAttribute('data-hosted'), 'overview');
    const reserveVar = await subagentLayout.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--native-subagent-reserve'));
    assert.equal(reserveVar, '', 'Hosted subagent layout must not reserve extra chat width');

    // Verify Subtasks section shows live running badge, Claude spinner, identical widths across
    // active rows and finished toggle bar, and zero width jump when expanding many ended tasks.
    await page.locator('.overview-subagent-live-pill').getByText('2 运行中').waitFor();
    assert.equal(await page.locator('.overview-section-subagents .native-subagent-spinner').count(), 1, 'Claude running task must keep its 2x3 dot spinner');
    await page.locator('.overview-subagent-finished').getByText('11 已结束').waitFor();
    assert.equal(await page.locator('.overview-subagent-filter-panel').count(), 0, 'Filter drawer should remain tucked away at rest');
    const subTitleBox = await page.locator('.overview-section-subagents .overview-section-title').boundingBox();
    const activeRowBefore = await page.locator('.overview-subagent-row[data-active="true"]').first().boundingBox();
    const activeMarkBox = await page.locator('.overview-subagent-row[data-active="true"] .native-subagent-mark').first().boundingBox();
    const finishedBtnBefore = await page.locator('.overview-subagent-finished').boundingBox();
    const finishedIconBox = await page.locator('.overview-subagent-finished-icon').boundingBox();
    const commitBtnBox = await page.locator('.overview-commit-btn').boundingBox();
    assert.ok(subTitleBox && activeRowBefore && activeMarkBox && finishedBtnBefore && finishedIconBox && commitBtnBox);
    assert.ok(
      Math.abs(activeRowBefore.x - finishedBtnBefore.x) <= 0.5 &&
        Math.abs(activeRowBefore.width - finishedBtnBefore.width) <= 0.5,
      `Active subtask row must match finished bar width & left edge (active=${JSON.stringify(activeRowBefore)}, finished=${JSON.stringify(finishedBtnBefore)})`,
    );
    assert.ok(
      Math.abs(activeRowBefore.x - subTitleBox.x) <= 1,
      `Subtask card left edge should align with section title (row=${activeRowBefore.x}, title=${subTitleBox.x})`,
    );
    assert.ok(
      Math.abs(commitBtnBox.x + commitBtnBox.width - (finishedBtnBefore.x + finishedBtnBefore.width)) <= 1,
      `Finished drawer right edge should align with Commit button`,
    );
    assert.ok(
      Math.abs((activeMarkBox.x + activeMarkBox.width / 2) - (finishedIconBox.x + finishedIconBox.width / 2)) <= 1,
      `Running mark and finished check icon should align on the same vertical center`,
    );

    // Verify no horizontal overflow in overview rail
    const overflow = await page.locator('.overview-pane-body').evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 1, `Overview pane should not horizontally overflow (got ${overflow}px)`);

    // Capture Light & Dark mode overview screenshots (with live subtasks + collapsed finished drawer)
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, '01-overview-unified-light.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shotsDir, '02-overview-unified-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.waitForTimeout(100);
    }

    // Expand the 11 finished tasks (triggering vertical scroll in .overview-pane-body) and verify:
    // 1) ZERO width or horizontal position jump on active rows or finished bar (mid-animation & settled)
    // 2) ZERO horizontal clipping by SmoothHeight during animation
    // 3) Ended rows share the exact same width & edges as active rows and finished bar
    // 4) No nested vertical scrollbar inside .overview-subagents-list
    await page.locator('.overview-subagent-finished').click();
    await page.waitForTimeout(70);
    const activeRowMid = await page.locator('.overview-subagent-row[data-active="true"]').first().boundingBox();
    const smoothBoxMid = await page.locator('.overview-section-subagents > .smooth-height').boundingBox();
    assert.ok(activeRowMid && smoothBoxMid);
    assert.ok(
      Math.abs(activeRowMid.x - activeRowBefore.x) <= 0.5 && Math.abs(activeRowMid.width - activeRowBefore.width) <= 0.5,
      `Active row must not jump width during SmoothHeight expand animation (before=${JSON.stringify(activeRowBefore)}, mid=${JSON.stringify(activeRowMid)})`,
    );
    assert.ok(
      activeRowMid.x >= smoothBoxMid.x - 0.5 &&
        activeRowMid.x + activeRowMid.width <= smoothBoxMid.x + smoothBoxMid.width + 0.5,
      `Active row must never be clipped horizontally by SmoothHeight (row=${JSON.stringify(activeRowMid)}, smooth=${JSON.stringify(smoothBoxMid)})`,
    );
    await page.waitForTimeout(260);
    const activeRowExpanded = await page.locator('.overview-subagent-row[data-active="true"]').first().boundingBox();
    const finishedBtnExpanded = await page.locator('.overview-subagent-finished').boundingBox();
    const endedRowBox = await page.locator('.overview-subagent-ended-rows .overview-subagent-row').first().boundingBox();
    const scrollMetrics = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>('.overview-pane-body')!;
      const list = document.querySelector<HTMLElement>('.overview-subagents-list')!;
      return {
        bodyScrollable: body.scrollHeight > body.clientHeight,
        bodyHorizontalOverflow: body.scrollWidth - body.clientWidth,
        listOverflowY: getComputedStyle(list).overflowY,
      };
    });
    assert.ok(activeRowExpanded && finishedBtnExpanded && endedRowBox);
    assert.equal(scrollMetrics.bodyScrollable, true, 'Expanding 11 ended tasks should genuinely exercise vertical scrolling in .overview-pane-body');
    assert.ok(scrollMetrics.bodyHorizontalOverflow <= 1, `Overview pane must not overflow horizontally when expanded (got ${scrollMetrics.bodyHorizontalOverflow}px)`);
    assert.equal(scrollMetrics.listOverflowY, 'visible', 'Subagents list must not create a nested vertical scroll container');
    assert.ok(
      Math.abs(activeRowExpanded.x - activeRowBefore.x) <= 0.5 &&
        Math.abs(activeRowExpanded.width - activeRowBefore.width) <= 0.5,
      `Active row width must remain identical after expanding 11 ended tasks (before=${JSON.stringify(activeRowBefore)}, expanded=${JSON.stringify(activeRowExpanded)})`,
    );
    assert.ok(
      Math.abs(finishedBtnExpanded.x - finishedBtnBefore.x) <= 0.5 &&
        Math.abs(finishedBtnExpanded.width - finishedBtnBefore.width) <= 0.5,
      `Finished bar width must remain identical after expanding 11 ended tasks`,
    );
    assert.ok(
      Math.abs(endedRowBox.x - activeRowExpanded.x) <= 0.5 &&
        Math.abs(endedRowBox.width - activeRowExpanded.width) <= 0.5,
      `Ended rows must match active row width & left edge (active=${JSON.stringify(activeRowExpanded)}, ended=${JSON.stringify(endedRowBox)})`,
    );
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, '05-overview-subtasks-expanded-light.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(shotsDir, '05b-overview-subtasks-expanded-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.waitForTimeout(80);
    }
    // Collapse finished tasks back and confirm zero width jump on collapse too
    await page.locator('.overview-subagent-finished').click();
    await page.waitForTimeout(280);
    const activeRowCollapsed = await page.locator('.overview-subagent-row[data-active="true"]').first().boundingBox();
    assert.ok(
      activeRowCollapsed &&
        Math.abs(activeRowCollapsed.x - activeRowBefore.x) <= 0.5 &&
        Math.abs(activeRowCollapsed.width - activeRowBefore.width) <= 0.5,
      `Active row width must remain identical after collapsing finished tasks`,
    );

    // Toggle collapsible filter drawer & expand finished tasks, verify search + tree + detail drawer
    await page.locator('.overview-section-subagents .overview-icon-btn').click();
    await page.locator('.overview-subagent-filter-panel').waitFor();
    await page.locator('.overview-subagent-tab').getByText('已结束').click();
    await page.locator('.overview-subagent-ended-rows').getByText('Backend Git & Contracts Researcher').waitFor();
    if (shotsDir) {
      await page.waitForTimeout(180);
      await page.screenshot({ path: path.join(shotsDir, '03-overview-subtasks-filtered-light.png') });
    }
    // Search narrows down to exact match
    await page.locator('.overview-subagent-search input').fill('Connectors');
    await page.locator('.overview-subagent-ended-rows').getByText('Connectors & MCP Architecture Researcher').waitFor();
    assert.equal(await page.locator('.overview-subagent-ended-rows .overview-subagent-row').count(), 1);
    // Reset filter and click specific Claude running task to open its transcript in the dock
    await page.locator('.overview-section-subagents .overview-icon-btn').click();
    const targetRow = page.locator('.overview-section-subagents .overview-subagent-row').filter({ hasText: '查找前端入口与侧栏布局' });
    await targetRow.locator('.overview-subagent-open').click();
    const detail = page.locator('.task-browser-panel .subagent-chat');
    await detail.getByText('已定位右侧 Dock 的统一宿主容器，正在核对宽度约束。').waitFor();
    if (shotsDir) {
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(shotsDir, '04-overview-subtask-detail-drawer.png') });
    }
    for (const area of ['.timeline-message .md', '.subagent-chat-task .md']) {
      await detail.locator(area).first().click({ button: 'right' });
      await page.locator('.context-menu').waitFor();
      assert.deepEqual(await page.locator('.context-menu-label').allInnerTexts(), ['复制'], area);
      await page.keyboard.press('Escape');
      await page.locator('.context-menu').waitFor({ state: 'detached' });
      assert.equal(await detail.count(), 1, 'Escape on the menu keeps the transcript open');
    }
    // Return to the Overview: the hover-only stop button must NOT stay stuck visible.
    await page.locator('.chat-header-tool[data-tool="overview"]').click();
    await detail.waitFor({ state: 'detached' });
    await page.mouse.move(10, 10);
    await page.waitForTimeout(200);
    const afterEscapeState = await targetRow.evaluate((row) => {
      const stop = row.querySelector<HTMLElement>('.overview-subagent-stop')!;
      const time = row.querySelector<HTMLElement>('.overview-subagent-time')!;
      return {
        stopOpacity: parseFloat(getComputedStyle(stop).opacity),
        stopPointerEvents: getComputedStyle(stop).pointerEvents,
        timeOpacity: parseFloat(getComputedStyle(time).opacity),
      };
    });
    assert.equal(afterEscapeState.stopOpacity, 0, 'Stop button must stay hidden after leaving the transcript');
    assert.equal(afterEscapeState.stopPointerEvents, 'none');
    assert.equal(afterEscapeState.timeOpacity, 1, 'Elapsed time must remain visible after leaving the transcript');

    // Re-open and go back to the list in the same panel: stop button must still stay hidden once pointer leaves
    await targetRow.locator('.overview-subagent-open').click();
    await detail.waitFor();
    await detail.getByRole('button', { name: '返回子任务列表' }).click();
    await detail.waitFor({ state: 'detached' });
    assert.equal(await panel.getAttribute('data-active-tool'), 'subagents');
    await page.mouse.move(10, 10);
    await page.waitForTimeout(200);
    const afterMouseCloseState = await targetRow.evaluate((row) => {
      const stop = row.querySelector<HTMLElement>('.overview-subagent-stop')!;
      const time = row.querySelector<HTMLElement>('.overview-subagent-time')!;
      return {
        stopOpacity: parseFloat(getComputedStyle(stop).opacity),
        timeOpacity: parseFloat(getComputedStyle(time).opacity),
      };
    });
    assert.equal(afterMouseCloseState.stopOpacity, 0, 'Stop button must stay hidden after going back to the list');
    assert.equal(afterMouseCloseState.timeOpacity, 1);

    // Hovering the row reveals stop button, and moving pointer away hides it again
    await targetRow.hover();
    await page.waitForTimeout(200);
    const hoveredState = await targetRow.evaluate((row) => ({
      stopOpacity: parseFloat(getComputedStyle(row.querySelector('.overview-subagent-stop')!).opacity),
      timeOpacity: parseFloat(getComputedStyle(row.querySelector('.overview-subagent-time')!).opacity),
    }));
    assert.equal(hoveredState.stopOpacity, 1, 'Hovering stoppable running row must reveal stop button');
    assert.equal(hoveredState.timeOpacity, 0, 'Hovering stoppable running row must hide elapsed time');
    await page.mouse.move(10, 10);
    await page.waitForTimeout(200);
    const unhoveredState = await targetRow.evaluate((row) => ({
      stopOpacity: parseFloat(getComputedStyle(row.querySelector('.overview-subagent-stop')!).opacity),
      timeOpacity: parseFloat(getComputedStyle(row.querySelector('.overview-subagent-time')!).opacity),
    }));
    assert.equal(unhoveredState.stopOpacity, 0, 'Moving pointer away must hide stop button again');
    assert.equal(unhoveredState.timeOpacity, 1);

    // Keyboard Tab onto the stop button itself still reveals it via :focus-visible
    await targetRow.locator('.overview-subagent-open').focus();
    await page.keyboard.press('Tab');
    await page.waitForTimeout(200);
    const keyboardFocusState = await targetRow.evaluate((row) => {
      const stop = row.querySelector<HTMLElement>('.overview-subagent-stop')!;
      return {
        isStopFocused: document.activeElement === stop,
        stopOpacity: parseFloat(getComputedStyle(stop).opacity),
        timeOpacity: parseFloat(getComputedStyle(row.querySelector('.overview-subagent-time')!).opacity),
      };
    });
    assert.equal(keyboardFocusState.isStopFocused, true);
    assert.equal(keyboardFocusState.stopOpacity, 1, 'Keyboard focus on stop button itself must still reveal it');
    assert.equal(keyboardFocusState.timeOpacity, 0);

    await page.locator('.chat-header-tool[data-tool="overview"]').click();
    await page.locator('.overview-pane').waitFor();
    // Collapse Overview -> tool strip docks back into chat header with live active count badge (2) + indicator dot
    await page.locator('.chat-header-tool[data-tool="overview"]').click();
    await page.locator('.solo-chat-header .chat-header-tool[data-tool="overview"] .chat-header-tool-count').getByText('2').waitFor();
    assert.equal(await page.locator('.solo-chat-header .chat-header-tool[data-tool="overview"] .task-browser-unread').count(), 1);
    assert.equal(await page.locator('.chat-header-tool[data-tool="overview"]').count(), 1);
    // Re-open Overview -> tool strip docks back into right panel top bar and hides count badge while open
    await page.locator('.chat-header-tool[data-tool="overview"]').click();
    await page.locator('.overview-pane').waitFor();
    assert.equal(await page.locator('.solo-chat-header .chat-header-tool').count(), 0);
    assert.equal(await page.locator('.task-browser-dock-bar .chat-header-tool[data-tool="overview"] .chat-header-tool-count').count(), 0);

    // 2. Open Commit changes dialog, verify tracked-checked & untracked-unchecked defaults
    await page.locator('.overview-commit-btn').click();
    const dlg = page.locator('dialog.git-commit-dlg[open]');
    await dlg.waitFor();

    // Tracked files (4) checked by default, untracked (2) unchecked by default
    const checkedCount = await dlg.locator('input[type="checkbox"]:checked').count();
    assert.equal(checkedCount, 4, 'Only the 4 tracked files should be checked by default');

    // Expand inline diff for first tracked file
    await dlg.locator('.git-commit-file-btn').first().click();
    await dlg.locator('.git-commit-diff-pre').waitFor();

    // Suggest commit message
    await dlg.locator('.git-commit-suggest-btn').click();
    const msgVal = await dlg.locator('textarea.git-commit-textarea').inputValue();
    assert.ok(msgVal.trim().length > 0, 'Suggest button should populate a commit message');

    // Submit commit and verify only the 4 selected tracked paths are sent
    await dlg.locator('footer button.btn.primary').click();
    await dlg.waitFor({ state: 'detached' });
    assert.equal(commitCalls.length, 1);
    assert.equal(commitCalls[0].paths.length, 4);
    assert.ok(!commitCalls[0].paths.includes('scratch/draft-notes.md'), 'Unchecked untracked file must not be committed');

    // After commit, Overview refreshes cleanly to show the remaining +18 -0 untracked lines
    await page.locator('.overview-changes-stat-btn').getByText('+18').waitFor();

    // 4. Bottom-right toast bubble must paint above the open right sidebar dock (never clipped/occluded)
    const assertToastAboveDock = async (targetPage: typeof page, modeLabel: string) => {
      await targetPage.evaluate(() => {
        (window as unknown as { __showToast?: (text: string) => void }).__showToast?.('已移入回收站');
      });
      const toastEl = targetPage.locator('.toasts .toast').last();
      await toastEl.waitFor();
      const layering = await targetPage.evaluate(() => {
        const toastsEl = document.querySelector<HTMLElement>('.toasts')!;
        const toastNode = document.querySelector<HTMLElement>('.toasts .toast')!;
        const dockEl = document.querySelector<HTMLElement>('.task-browser-dock')!;
        const rect = toastNode.getBoundingClientRect();
        const cy = rect.top + rect.height / 2;
        const points = [rect.left + 12, rect.left + rect.width / 2, rect.right - 12];
        const hitsToast = points.every((x) => {
          const hit = document.elementFromPoint(x, cy);
          return !!hit && toastNode.contains(hit);
        });
        return {
          toastsZ: Number(getComputedStyle(toastsEl).zIndex),
          dockZ: Number(getComputedStyle(dockEl).zIndex),
          toastsPointerEvents: getComputedStyle(toastsEl).pointerEvents,
          toastPointerEvents: getComputedStyle(toastNode).pointerEvents,
          hitsToast,
        };
      });
      assert.ok(layering.toastsZ > layering.dockZ, `${modeLabel}: .toasts z-index (${layering.toastsZ}) must exceed .task-browser-dock (${layering.dockZ})`);
      assert.equal(layering.toastsPointerEvents, 'none', `${modeLabel}: .toasts wrapper should not capture pointer events`);
      assert.equal(layering.toastPointerEvents, 'auto', `${modeLabel}: .toast bubble should remain interactive/selectable`);
      assert.equal(layering.hitsToast, true, `${modeLabel}: toast bubble must be unoccluded across its full width above the right sidebar`);
      await targetPage.evaluate(() => {
        (window as unknown as { __clearToasts?: () => void }).__clearToasts?.();
      });
    };
    await assertToastAboveDock(page, 'desktop embedded dock');

    // 5. Narrow viewport (<960px) starts collapsed by default & opens cleanly as overlay
    const narrowPage = await browser.newPage({ viewport: { width: 820, height: 900 } });
    narrowPage.setDefaultTimeout(8000);
    await narrowPage.goto(baseUrl);
    await narrowPage.locator('.chat-header-tool[data-tool="overview"]').waitFor();
    assert.equal(await narrowPage.locator('.task-browser-panel').count(), 0, 'Overview should start collapsed on narrow viewports');
    await narrowPage.locator('.chat-header-tool[data-tool="overview"]').click();
    await narrowPage.locator('.task-browser-panel .overview-pane').waitFor();
    if (shotsDir) {
      await narrowPage.screenshot({ path: path.join(shotsDir, '06-overview-narrow-overlay.png') });
    }
    await assertToastAboveDock(narrowPage, 'narrow overlay dock');
    await narrowPage.close();

    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  },
);
