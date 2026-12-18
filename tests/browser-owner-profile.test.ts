import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { toolSchemas, type Grant } from '../packages/contracts/src/index.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import { Browsers, type BrowserCreateOptions } from '../packages/coordinator/src/browsers.ts';
import { NativeDesktopTransport } from '../packages/coordinator/src/native-desktop-transport.ts';
import { NativeBrowserRuntime } from '../packages/coordinator/src/native-browser-runtime.ts';
import { Services } from '../packages/coordinator/src/services.ts';
import { taskBrowserProcedures } from '../packages/coordinator/src/task-browser-contracts.ts';
import { TaskBrowsers } from '../packages/coordinator/src/task-browsers.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

const url = 'https://example.com/account';
const scope = { project_id: 'one', target: { kind: 'conversation', id: 'chat' } };

// Exercise the Owner dispatcher and the Agent resource handlers without Edge or a network.
function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT, deleted_at TEXT);
    INSERT INTO conversations VALUES ('chat','one',NULL),('other','one',NULL),('foreign','two',NULL);
    CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT);
    INSERT INTO conversation_turns VALUES ('turn','chat');`);
  const browsers = new Browsers(new Artifacts(db), db);
  const services = new Services(db);
  const taskBrowsers = new TaskBrowsers(db, browsers, services);
  const runtime = { ownerProfiles: true, waitReady: async () => {}, clearProfile: t.mock.fn(async (_slot: string) => {}) };
  browsers.setNativeRuntime(runtime as unknown as NativeBrowserRuntime);
  const launches = new Map<string, BrowserCreateOptions>();
  t.mock.method(
    browsers,
    'create',
    async (
      host: Host,
      p: BrowserCreateOptions,
      _signal: unknown,
      beforeNavigate: () => Promise<void>,
    ) => {
      await beforeNavigate();
      launches.set(p.id, p);
      const project = host.config.workspace.id;
      db.prepare(
        `INSERT INTO browser_instances(id,project_id,origin,status,created_at,navigation_mode,owner_persistent)
      VALUES(?,?,?,'running',?,?,?)`,
      ).run(
        p.id,
        project,
        new URL(p.url).origin,
        new Date().toISOString(),
        p.navigation_mode!,
        Number(!!p.owner_profile),
      );
      browsers.live.set(p.id, {
        id: p.id,
        project_id: project,
        page: { url: () => p.url, once() {} },
        interaction: {
          state: () => ({
            url: p.url,
            presentation: p.native_target ? 'native' : 'stream',
            page_revision: 1,
          }),
          close() {},
          setPopupNotice() {},
        },
      } as unknown as NonNullable<ReturnType<typeof browsers.live.get>>);
    },
  );
  const snapshot = t.mock.method(browsers, 'snapshot', async (_host: Host, id: string) => ({
    text: id,
  }));
  const action = t.mock.method(browsers, 'action', async (_host: Host, id: string) => ({
    clicked: id,
  }));
  t.after(async () => {
    await browsers.closeAll();
    db.close();
  });

  const makeHost = (id: string) =>
    ({ config: { workspace: { id } }, store: { event() {} } }) as unknown as Host;
  const host = makeHost('one');
  const backend = {
    db,
    browsers,
    taskBrowsers,
    terminalPreviews: { async closeBrowser() {} },
    requireOpen: (id: string) => (id === 'one' ? host : makeHost(id)),
  } as unknown as Backend;
  Backend.prototype.bindResources.call(backend, host);
  const grant = {
    id: 'agent',
    session_id: 'turn',
    workspace_id: 'one',
    permission_mode: 'full_access',
    modes: ['read', 'execute'],
  } as Grant;
  const agent = (
    tool: 'browser_tabs' | 'browser_snapshot' | 'browser_action' | 'browser_open',
    args = {},
  ): Promise<any> => host.scopedResourceTool!(grant, tool, toolSchemas[tool].parse(args));
  const owner = (
    method: keyof typeof taskBrowserProcedures,
    params: Record<string, unknown> = scope,
  ): Promise<any> =>
    dispatchManagementProcedure(backend, method, taskBrowserProcedures[method].parse(params));
  const open = (id: string, target = scope, options: Record<string, unknown> = {}) =>
    owner('task_browsers.open', {
      ...target,
      id,
      native_view: true,
      owner_profile: 'project',
      url,
      ...options,
    });
  return {
    agent,
    owner,
    open,
    runtime,
    browsers,
    taskBrowsers,
    launches,
    snapshot,
    action,
    resources: () => host.scopedBrowserInfo!(grant),
  };
}

test('Owner project tabs and their links stay private; temporary tabs at the same URL remain collaborative', async (t) => {
  const f = setup(t);
  assert.equal((await f.owner('task_browsers.list')).capabilities.persistent_public_web, true);
  const tab = await f.open('private');
  assert.equal(tab.owner_profile, 'project');
  assert.equal(tab.owner_only, true);
  await assert.rejects(f.open('private', scope, { owner_profile: 'temporary' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.equal(tab.active, true);
  const slot = f.launches.get('private')!.owner_profile!;
  assert.match(slot, /^[0-9a-f]{32}$/);
  const child = await f.taskBrowsers.handleNewWindow('private', {
    url,
    userGesture: true,
    method: 'GET',
    background: false,
    hasOpener: false,
    hasWindowFeatures: false,
  });
  assert.equal(child?.kind, 'opened');
  assert.equal(f.launches.get(child!.browser_id!)!.owner_profile, slot);
  assert.deepEqual((await f.agent('browser_tabs')).tabs, []);
  assert.deepEqual(f.resources(), []);
  const click = (browser_id: string) =>
    f.agent('browser_action', {
      browser_id,
      action: 'click',
      selector: 'button',
      expected_revision: 1,
      idempotency_key: `click-${browser_id}`,
    });
  await assert.rejects(f.agent('browser_snapshot', { browser_id: 'private' }), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(click('private'), { code: 'SCOPE_DENIED' });
  assert.equal(f.snapshot.mock.callCount(), 0);
  assert.equal(f.action.mock.callCount(), 0);
  const fresh = await f.agent('browser_open', { url, reuse_tab: true, idempotency_key: 'fresh' });
  assert.notEqual(fresh.browser_id, 'private');
  assert.notEqual(fresh.browser_id, child!.browser_id);
  assert.equal(f.launches.get(fresh.browser_id)!.owner_profile, undefined);
  const project = await f.agent('browser_open', {
    url,
    reuse_tab: true,
    profile_mode: 'project',
    idempotency_key: 'project',
  });
  const launch = f.launches.get(project.browser_id)!;
  assert.equal(launch.profile_mode, 'project');
  assert.equal(launch.owner_profile, undefined);

  await f.open('shared', scope, { owner_profile: 'temporary' });
  assert.equal(f.launches.get('shared')!.owner_profile, undefined);
  const ids = (await f.agent('browser_tabs')).tabs.map(
    (item: { browser_id: string }) => item.browser_id,
  );
  assert.deepEqual(new Set(ids), new Set([fresh.browser_id, project.browser_id, 'shared']));
  assert.deepEqual(await f.agent('browser_snapshot', { browser_id: 'shared' }), { text: 'shared' });
  assert.deepEqual(await click('shared'), { clicked: 'shared' });
});

test('Without desktop persistence, a private request remains Owner-only while legacy and temporary opens can be shared', async (t) => {
  const f = setup(t);
  f.runtime.ownerProfiles = false;
  assert.equal((await f.owner('task_browsers.list')).capabilities.persistent_public_web, false);
  const fallback = await f.open('fallback');
  assert.equal(fallback.owner_profile, 'temporary');
  assert.equal(fallback.owner_only, true);
  assert.equal(f.launches.get('fallback')!.owner_profile, undefined);
  await assert.rejects(f.agent('browser_snapshot', { browser_id: 'fallback' }), {
    code: 'SCOPE_DENIED',
  });
  await f.open('legacy', scope, { owner_profile: undefined });
  assert.equal(f.launches.get('legacy')!.owner_profile, undefined);
  const { recent_previews } = await f.owner('task_browsers.list');
  assert.equal(
    recent_previews.length,
    2,
    'private and shared entries for the same URL must not be merged',
  );
  const recent = recent_previews.find(
    (item: { browser_id: string }) => item.browser_id === 'fallback',
  );
  assert.equal(recent.owner_only, true);
  assert.equal(recent.owner_profile, 'temporary');
  const reused = await f.agent('browser_open', { url, reuse_tab: true, idempotency_key: 'legacy' });
  assert.equal(reused.browser_id, 'legacy');
  await assert.rejects(f.owner('task_browsers.clear_profile'), {
    code: 'NATIVE_BROWSER_UNAVAILABLE',
  });
  assert.equal(f.runtime.clearProfile.mock.callCount(), 0);
});

test('Clearing an Owner profile rotates only its project slot across conversations', async (t) => {
  const f = setup(t);
  const foreign = { project_id: 'two', target: { kind: 'conversation', id: 'foreign' } };
  await f.open('first');
  await f.open('second', { ...scope, target: { ...scope.target, id: 'other' } });
  await f.open('foreign', foreign);
  await f.open('temporary', scope, { owner_profile: 'temporary' });
  const streamed = await f.open('streamed', scope, { native_view: false });
  assert.equal(streamed.owner_only, true);
  assert.equal(streamed.owner_profile, 'temporary');
  assert.equal(f.launches.get('streamed')!.owner_profile, undefined);
  await f.open('local', scope, { url: 'http://127.0.0.1:8080/' });
  t.mock.method(f.taskBrowsers.services, 'get', () => ({
    id: 'dev',
    url: 'http://127.0.0.1:9000/',
    operation: { status: 'running' },
  }));
  const dev = await f.open('service', scope, { service_id: 'dev', url: undefined });
  assert.equal(dev.source, 'service');
  const slot = (id: string) => f.launches.get(id)!.owner_profile;
  assert.equal(slot('service'), undefined);
  assert.equal(slot('local'), undefined);
  assert.ok(slot('first') && slot('foreign'));
  assert.equal(slot('first'), slot('second'));
  assert.notEqual(slot('first'), slot('foreign'));
  await assert.rejects(
    f.owner('task_browsers.clear_profile', { ...scope, target: foreign.target }),
    { code: 'NOT_FOUND' },
  );
  assert.equal(f.runtime.clearProfile.mock.callCount(), 0);
  assert.deepEqual(await f.owner('task_browsers.clear_profile'), {
    cleared: true,
    cleanup_pending: false,
  });
  assert.deepEqual(
    f.runtime.clearProfile.mock.calls.map((call) => call.arguments),
    [[slot('first')]],
  );
  assert.deepEqual(
    new Set(f.browsers.live.keys()),
    new Set(['foreign', 'temporary', 'streamed', 'local', 'service']),
  );
  await f.open('new');
  assert.ok(slot('new'));
  assert.notEqual(slot('new'), slot('first'));
  await f.open('foreign-again', foreign);
  assert.equal(slot('foreign-again'), slot('foreign'));
});

test('An early Owner list and first open wait for the same desktop capability announcement', async (t) => {
  const f = setup(t);
  const bridge = new NativeDesktopTransport({ send() {} });
  f.browsers.setNativeRuntime(new NativeBrowserRuntime(bridge));
  const list = f.owner('task_browsers.list');
  const opening = f.open('early');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.launches.size, 0);
  bridge.receive({native_browser: 1, type: 'event', event: 'ready', params: {protocol: 1, owner_profiles: true}});
  assert.equal((await list).capabilities.persistent_public_web, true);
  assert.equal((await opening).owner_profile, 'project');
  assert.ok(f.launches.get('early')!.owner_profile);
  bridge.dispose();
});

test('A failed tab close leaves the old profile and its network alone until cleanup can resume', async (t) => {
  const f = setup(t);
  await f.open('busy');
  const slot = f.launches.get('busy')!.owner_profile!;
  const close = t.mock.method(f.browsers, 'close');
  close.mock.mockImplementationOnce(async () => { throw new Error('page still in use'); });
  await assert.rejects(f.owner('task_browsers.clear_profile'), /page still in use/);
  assert.equal(f.runtime.clearProfile.mock.callCount(), 0);
  assert.ok(f.browsers.live.has('busy'));
  await f.open('after-busy');
  assert.notEqual(f.launches.get('after-busy')!.owner_profile, slot);
  await f.owner('task_browsers.close', { ...scope, browser_id: 'busy' });
  assert.equal(await f.taskBrowsers.cleanupRetiredProfiles(), false);
  assert.deepEqual(f.runtime.clearProfile.mock.calls[0].arguments, [slot]);
  assert.ok(f.browsers.live.has('after-busy'));
});

test('A locked WebView2 folder is retired immediately and only that folder is retried', async (t) => {
  const f = setup(t);
  await f.open('old');
  f.runtime.clearProfile.mock.mockImplementationOnce(async () => {
    throw new Error('folder in use');
  });
  assert.deepEqual(await f.owner('task_browsers.clear_profile'), {
    cleared: true,
    cleanup_pending: true,
  });
  await f.open('next');
  const old = f.launches.get('old')!.owner_profile;
  assert.notEqual(f.launches.get('next')!.owner_profile, old);
  assert.equal(await f.taskBrowsers.cleanupRetiredProfiles(), false);
  assert.deepEqual(
    f.runtime.clearProfile.mock.calls.map((call) => call.arguments),
    [[old], [old]],
  );
  assert.equal(f.browsers.live.has('next'), true);
});
