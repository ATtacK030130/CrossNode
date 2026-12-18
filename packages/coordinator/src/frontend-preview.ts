import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Host, readConfig } from '../../p0-host/src/host.ts';
import { inside } from '../../p0-host/src/files.ts';
import { fail } from '../../contracts/src/index.ts';
import type { Grant } from '../../contracts/src/index.ts';
import { WorkbenchServer } from '../../workbench/server.ts';
import { Browsers } from './browsers.ts';
import type { BrowserSnapshotOptions } from './browsers.ts';
import { createFixture } from '../../../scripts/fixture.ts';

const safeReads = new Set([
  'dashboard.get',
  'dashboard.events',
  'dashboard.capabilities',
  'system.capabilities',
  'projections.thread_shells',
  'projections.unread_summary',
  'system.diagnostics',
  'system.events',
  'pending.summary',
  'events.state',
  'projects.list',
  'projects.get',
  'projects.inspect',
  'projects.rules',
  'tasks.list',
  'tasks.get',
  'agent_profiles.list',
  'agent_profiles.get',
  'agent_profiles.history',
  'agent_profiles.preview',
  'appearances.list',
  'appearances.get',
  'appearances.history',
  'nodes.list',
  'nodes.history',
  'sessions.list',
  'sessions.get',
  'sessions.events',
  'conversations.list',
  'conversations.list_pinned',
  'conversations.get',
  'conversations.messages',
  'extensions.list',
  'extensions.get',
  'extensions.history',
  'extensions.preview',
  'extension_bindings.list',
  'extension_bindings.get',
  'extension_bindings.history',
  'approvals.list',
  'approvals.get',
  'operations.list',
  'operations.page',
  'operations.get',
  'operations.lookup',
  'operations.inspect',
  'events.list',
  'commands.list',
  'grants.list',
  'artifacts.list',
  'artifacts.read',
  'project_images.preview',
  'characters.list',
  'characters.get',
  'character_animations.catalogue',
  'character_media.import_status',
  'character_packs.get',
  'character_packs.history',
  'character_bindings.resolve',
  'verifications.list',
  'verifications.get',
  'browsers.list',
  'browsers.events',
  'services.list',
  'workspaces.list',
  'workspaces.policy.get',
  'workspaces.leases.list',
  'backups.list',
  'git.status',
  'git.diff',
  'git.summary',
  'git.worktrees',
  'git.branches',
  'git.log',
  'files.preview',
  'files.list',
  'files.locate',
  'files.locate_batch',
  'files.external_capabilities',
]);
const fixtureWrites = new Set([
  'conversations.create',
  'conversations.update',
  'conversations.cancel',
  'tasks.create',
  'appearances.set',
  'characters.import',
  'characters.archive',
  'character_media.import',
  'character_media.import_cancel',
  'character_media.archive',
  'character_packs.save',
  'character_packs.archive',
  'character_bindings.set',
  'approvals.decide',
  'operations.reconcile',
  'grants.revoke',
]);
/** Separate acceptance data, never a cookie from the user's production workbench. */
export function previewRpcGuard(
  projectId: string,
  method: string,
  params: Record<string, unknown>,
) {
  if (params.project_id !== undefined && params.project_id !== projectId)
    fail('SCOPE_DENIED', 'The browser is limited to its isolated acceptance project.');
  if (method === 'tools.invoke') {
    const request = params.request as { tool?: string; arguments?: Record<string, unknown> };
    if (
      !request ||
      ![
        'files_list',
        'files_read',
        'files_stat',
        'files_search',
        'rules_read',
        'changes_preview',
        'changes_get',
        'commands_start',
        'commands_status',
        'commands_output',
        'commands_cancel',
        'operations_get',
        'operations_lookup',
        'git_status',
        'git_diff',
      ].includes(request.tool ?? '')
    )
      fail(
        'SCOPE_DENIED',
        'This browser cannot write executable files or expand tool permissions.',
      );
    return;
  }
  if (!safeReads.has(method) && !fixtureWrites.has(method))
    fail(
      'SCOPE_DENIED',
      'This browser cannot launch real Agents, register projects/commands, connect servers, or change permissions.',
    );
}
export class FrontendPreview {
  readonly host: Host;
  onLifecycleStage?: (stage: string, phase: 'begin' | 'end') => void;
  previewHost?: Host;
  server?: WorkbenchServer;
  browsers?: Browsers;
  private browserDb?: DatabaseSync;
  private stopping = false;
  private readonly abort = new AbortController();
  private closing?: Promise<void>;
  private repair?: Promise<void>;
  private endpoint = '';
  private descriptors: Array<{ browser_id: string; width: number; height: number }> = [];
  constructor(host: Host) {
    this.host = host;
  }
  async open(signal?: AbortSignal) {
    const abort = () => this.abort.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const current = () => this.abort.signal.throwIfAborted();
    try {
    current();
    const config = this.host.config.frontend_preview;
    if (!config) fail('INVALID_CONFIG', 'No frontend browser authorization configured.');
    if (config.desktop_id === config.narrow_id)
      fail('INVALID_CONFIG', 'Preview viewports require distinct IDs.');
    const approved = this.host.config.grants.some((grant) =>
      [config.desktop_id, config.narrow_id].every((id) => grant.browser_ids?.includes(id)),
    );
    if (!approved) fail('SCOPE_DENIED', 'Preview browsers must be explicitly granted.');
    const assets = await fs.realpath(path.join(this.host.files.root, 'dist/workbench'));
    current();
    if (!inside(this.host.files.root, assets))
      fail('SCOPE_DENIED', 'Preview assets must stay in the approved frontend workspace.');
    for (const name of ['index.html', 'app.js']) await fs.access(path.join(assets, name));
    const base = path.join(this.host.config.state_dir, 'frontend-acceptance');
    const hostFile = path.join(base, 'host.json');
    let fixtureConfig;
    if (
      await fs.access(hostFile).then(
        () => true,
        () => false,
      )
    )
      fixtureConfig = await readConfig(hostFile);
    else {
      fixtureConfig = (await createFixture(base)).config;
      fixtureConfig.workspace.id = 'frontend-browser-fixture';
      fixtureConfig.node_id = 'windows-browser-fixture';
      for (const grant of fixtureConfig.grants) grant.workspace_id = fixtureConfig.workspace.id;
      await fs.writeFile(hostFile, JSON.stringify(fixtureConfig, null, 2), { mode: 0o600 });
    }
    if (
      fixtureConfig.workspace.id !== 'frontend-browser-fixture' ||
      path.resolve(fixtureConfig.workspace.root) !== path.resolve(base, 'project') ||
      path.resolve(fixtureConfig.state_dir) !== path.resolve(base, 'state')
    )
      fail('INVALID_CONFIG', 'Preview state is bound to another workspace.');
    current();
    try {
      this.previewHost = await Host.open(fixtureConfig);
      current();
      await this.previewHost.listen();
      current();
      this.server = new WorkbenchServer(this.previewHost, {
        assetsRoot: assets,
        connectionServiceDirectory: path.join(base, 'unavailable-service'),
        rpcGuard: (method, params) => previewRpcGuard(fixtureConfig.workspace.id, method, params),
      });
      const launch = await this.server.listen();
      current();
      this.endpoint = launch.endpoint;
      this.descriptors = [
        { browser_id: config.desktop_id, width: 1280, height: 800 },
        { browser_id: config.narrow_id, width: 390, height: 844 },
      ];
      this.host.shutdownHooks.add(() => this.close());
      await this.seed();
      current();
      await this.ensureReady();
      current();
      this.host.scopedBrowserInfo = (grant) => this.info(grant);
      this.host.scopedResourceTool = (grant, tool, args) => this.invoke(grant, tool, args);
      await fs.writeFile(
        path.join(this.host.config.state_dir, 'frontend-browser-ready.json'),
        JSON.stringify({
          endpoint: this.endpoint,
          browsers: this.descriptors,
          scope: 'isolated_acceptance_fixture',
          model_called: false,
        }),
        { mode: 0o600 },
      );
    } catch (error) {
      await this.close();
      throw error;
    }
    return this;
    } finally { signal?.removeEventListener('abort', abort); }
  }
  private async seed() {
    const backend = this.server!.backend,
      projectId = this.previewHost!.config.workspace.id;
    backend.db
      .prepare('UPDATE projects SET name=? WHERE id=?')
      .run('新版前端验收 · 隔离样例', projectId);
    const call = async (method: string, params: Record<string, unknown>) =>
      (
        (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
          data: any;
        }
      ).data;
    for (const [id, name, provider] of [
      ['preview-claude', 'Claude（验收占位）', 'claude'],
      ['preview-codex', 'Codex（验收占位）', 'codex'],
      ['preview-reviewer', '核验助手（验收占位）', 'claude'],
    ]) {
      if (!backend.db.prepare('SELECT 1 FROM agent_profiles WHERE id=?').get(id)) {
        const entry = path.join(this.previewHost!.files.root, id + '.mjs');
        await fs.writeFile(entry, "console.log('Crossnode isolated preview placeholder');\n", { flag: 'wx' }).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
        await call('agent_profiles.create', {
          id,
          name,
          provider,
          node_id: 'local',
          executable: process.execPath,
          // Separate synthetic identities despite runtime de-duplication. These
          // placeholders cannot launch through the restricted preview API.
          executable_args: [entry],
        });
      }
    }
    if (backend.db.prepare('SELECT 1 FROM tasks WHERE id=?').get('preview-task')) return;
    await call('tasks.create', {
      id: 'preview-task',
      project_id: projectId,
      title: '前端浏览器验收（未启动模型）',
      description: '此环境只测试界面和隔离样例数据，不包含你的真实项目、账号或生产审批。',
    });
  }
  healthy() {
    return (
      !this.stopping &&
      this.descriptors.length === 2 &&
      this.descriptors.every(({ browser_id }) => this.browsers?.live.has(browser_id))
    );
  }
  info(grant: Grant) {
    return this.descriptors
      .filter((row) => grant.browser_ids?.includes(row.browser_id))
      .map((row) => ({
        ...row,
        url: this.endpoint,
        ready: this.healthy(),
        isolated_profile: true,
        acceptance_fixture: true,
        production_owner_access: false,
        preview_project_id: this.previewHost?.config.workspace.id,
        execution_node_id: this.host.config.node_id,
      }));
  }
  ensureReady(signal?: AbortSignal): Promise<void> {
    this.abort.signal.throwIfAborted();
    signal?.throwIfAborted();
    if (this.healthy()) return Promise.resolve();
    const abort = () => this.abort.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    let action = this.repair;
    if (!action) {
      action = this.startBrowsers(this.abort.signal);
      this.repair = action;
      void action
        .finally(() => {
          if (this.repair === action) this.repair = undefined;
        })
        .catch(() => {});
    }
    return signal ? action.finally(() => signal.removeEventListener('abort', abort)) : action;
  }
  private async startBrowsers(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.stopping || !this.server || !this.previewHost)
      fail('STATE_UNKNOWN', 'Preview is stopped.');
    await this.browsers?.closeAll();
    signal.throwIfAborted();
    this.browserDb?.close();
    this.browserDb = new DatabaseSync(':memory:');
    this.browsers = new Browsers(this.server.backend.artifacts, this.browserDb);
    for (const row of this.descriptors) {
      signal.throwIfAborted();
      const url =
        this.server.issueLaunchLink() +
        '#/p/' +
        this.previewHost.config.workspace.id +
        '/sessions';
      this.onLifecycleStage?.('browser.create', 'begin');
      try { await this.browsers.create(this.previewHost, {
        id: row.browser_id,
        url,
        channel: this.host.config.frontend_preview!.channel,
        width: row.width,
        height: row.height,
      }, signal); }
      finally { this.onLifecycleStage?.('browser.create', 'end'); }
    }
  }
  private async invoke(grant: Grant, tool: string, args: Record<string, unknown>) {
    if (
      ![
        'browser_snapshot',
        'browser_navigate',
        'browser_action',
        'browser_batch',
        'browser_eval',
        'browser_emulate',
        'browser_screenshot',
      ].includes(tool)
    )
      fail('SCOPE_DENIED', 'Only preview browser tools are attached here.');
    const id = String(args.browser_id);
    if (!grant.browser_ids?.includes(id) || !this.descriptors.some((row) => row.browser_id === id))
      fail('SCOPE_DENIED', 'This browser is outside the connection grant.');
    await this.ensureReady();
    const host = this.previewHost!,
      browsers = this.browsers!;
    this.host.store.event(grant.id, null, 'frontend.browser_used', { browser_id: id, tool });
    const options =
      tool === 'browser_snapshot'
        ? (Object.fromEntries(
            Object.entries(args).filter(([key]) => key !== 'browser_id'),
          ) as BrowserSnapshotOptions)
        : ((args.snapshot ?? {}) as BrowserSnapshotOptions);
    if (tool === 'browser_snapshot')
      return {
        ...(await browsers.snapshot(host, id, options)),
        acceptance_fixture: true,
      };
    if (tool === 'browser_navigate') return browsers.navigate(host, id, String(args.url), options);
    if (tool === 'browser_action')
      return browsers.action(
        host,
        id,
        args as unknown as Parameters<Browsers['action']>[2],
        options,
      );
    if (tool === 'browser_batch')
      return browsers.batch(
        host,
        id,
        {
          steps: args.steps as Parameters<Browsers['batch']>[2]['steps'],
          stop_on_error: args.stop_on_error !== false,
        },
        options,
      );
    if (tool === 'browser_eval')
      return browsers.evaluate(host, id, {
        expression: String(args.expression),
        ...(args.await_promise !== undefined ? { await_promise: Boolean(args.await_promise) } : {}),
        ...(args.timeout_ms !== undefined ? { timeout_ms: Number(args.timeout_ms) } : {}),
      });
    if (tool === 'browser_emulate') {
      const { browser_id: _b, idempotency_key: _k, ...emulateArgs } = args;
      return browsers.emulate(host, id, emulateArgs as Parameters<Browsers['emulate']>[2]);
    }
    const { browser_id: _s, ...shotOpts } = args;
    const artifact = await browsers.screenshot(
      host,
      id,
      undefined,
      shotOpts as Parameters<Browsers['screenshot']>[3],
    );
    if (artifact.bytes > 1024 * 1024) fail('OUTPUT_LIMIT', 'Screenshot exceeds 1 MiB.');
    const frame = await this.server!.backend.artifacts.read(host, artifact.id, 0, 1024 * 1024);
    return {
      ...artifact,
      browser_id: id,
      acceptance_fixture: true,
      frames: [
        {
          offset_ms: 0,
          actual_offset_ms: 0,
          mime_type: artifact.mime_type,
          image_base64: frame.content,
          bytes: artifact.bytes,
          sha256: artifact.hash,
        },
      ],
    };
  }
  close(): Promise<void> {
    return (this.closing ??= this.closeOwned());
  }
  private async closeOwned() {
    this.stopping = true;
    this.abort.abort();
    // Interrupt pending browser creation/navigation before joining its repair.
    const browsersClosed = this.browsers?.closeAll();
    await this.repair?.catch(() => {});
    await browsersClosed;
    this.browserDb?.close();
    this.browserDb = undefined;
    await this.server?.close();
    await this.previewHost?.close();
    await fs
      .unlink(path.join(this.host.config.state_dir, 'frontend-browser-ready.json'))
      .catch(() => {});
  }
}
