import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const active = new Set(['accepted', 'preparing', 'running', 'cancelling']);
const onlyWindows = { skip: process.platform !== 'win32' };

for (const target of ['extension', 'binding'] as const) {
  test(`archiving an ${target} immediately closes its retained idle MCP connection`, onlyWindows, async t => {
    const f = await setup(t, { controlledAgent: true });
    await f.register([f.mcp]); await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('retained-owner');
    // The membership resolver has its own DB integration test. This fixture
    // attaches its synthetic session so the real backend revocation path can
    // be exercised after the native task has completely left sessions.live.
    f.backend.extensions.mcp.bindSession(running.session.id, { project_id: f.project_id, conversation_id: 'synthetic-chat' });
    const operation = await running.invoke('mcp_call', { extension_id: f.mcp.id, tool: 'increment', arguments: {}, idempotency_key: 'one-call' });
    assert.equal(operation.status, 'succeeded');
    assert.deepEqual(f.host.store.pendingApprovals(), []);
    const entry = (f.backend.extensions.mcp as any).entries.get(running.session.id + ':' + f.mcp.id);
    const connection = await entry.promise;
    await fs.writeFile(path.join(f.directory, 'finish-agent'), 'finish');
    await f.finished(running.session.id);
    await waitUntil(async () => !f.backend.sessions.live.has(running.session.id), 'Native session cleanup');
    assert.deepEqual(f.backend.extensions.retainedMcpSessions(), [running.session.id]);
    assert.equal(connection.closed, false);
    await f.call(target === 'extension' ? 'extensions.archive' : 'extension_bindings.archive', { id: target === 'extension' ? f.mcp.id : 'shared', expected_revision: 1 });
    assert.deepEqual(f.backend.extensions.retainedMcpSessions(), []);
    assert.equal(connection.closed, true);
    assert.equal(f.host.store.revoked(running.grant.id), true);
  });
}

async function waitUntil(read: () => Promise<boolean>, label: string, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await read()) return;
    await pause(20);
  }
  throw new Error(label + ' timed out');
}
async function within<T>(promise: Promise<T>, timeout: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out')), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function setup(t: TestContext, options: { controlledAgent?: boolean } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-extension-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(actual, path.resolve(directory));
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-extension-api-'));
    await fs.rm(actual, { recursive: true });
  });
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    requestId = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  const project_id = fixture.config.workspace.id;
  const controlledEntry = path.join(directory, 'controlled-agent.mjs');
  if (options.controlledAgent)
    await fs.writeFile(
      controlledEntry,
      `
    import fs from 'node:fs/promises';
    import {createInterface} from 'node:readline';
    const emit=value=>console.log(JSON.stringify(value));
    if(process.argv.includes('--version'))console.log('Synthetic controlled Agent');
    else {const lines=createInterface({input:process.stdin});let started=false;lines.on('line',line=>{const frame=JSON.parse(line);
      if(frame.type==='control_request'){emit({type:'control_response',response:{subtype:'success',request_id:frame.request_id,response:{}}});return;}
      if(frame.type!=='user'||started)return;started=true;emit({type:'system',subtype:'init',session_id:'controlled-native'});emit({...frame,session_id:'controlled-native'});
      let ended=false;const timer=setInterval(async()=>{if(ended)return;try{await fs.access(${JSON.stringify(path.join(directory, 'finish-agent'))});ended=true;clearInterval(timer);
        emit({type:'result',subtype:'success',session_id:'controlled-native',is_error:false,result:'Synthetic natural completion'});
        lines.close();process.stdin.destroy();
      }catch{}},20);});}
  `,
    );
  const profile = await call('agent_profiles.create', {
    id: 'test-extension-agent',
    name: 'Synthetic extension Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [
      options.controlledAgent
        ? controlledEntry
        : path.resolve('tests/fixtures/extension-agent.mjs'),
    ],
    web_search: 'disabled',
  });
  const skill = {
    id: 'review-skill',
    kind: 'skill',
    metadata: {
      name: 'Review procedure',
      description: 'Synthetic review instructions.',
      version: '1.0.0',
    },
    files: [
      {
        path: 'SKILL.md',
        encoding: 'utf8',
        content: 'SYNTHETIC_SKILL_V1\nRead references/review.md.',
      },
      { path: 'references/review.md', encoding: 'utf8', content: 'REVIEW_REFERENCE' },
    ],
  };
  const mcp = {
    id: 'local-mcp',
    kind: 'mcp',
    name: 'Synthetic local MCP',
    node_id: 'local',
    transport: {
      type: 'stdio',
      command: process.execPath,
      args: [path.resolve('tests/fixtures/extension-mcp-server.mjs')],
      cwd: directory,
    },
    allowed_tools: ['echo', 'increment', 'crash', 'error'],
    approval: 'always',
    trust: 'owner_trusted',
  };
  async function register(definitions: Record<string, unknown>[]) {
    for (const definition of definitions) await call('extensions.create', definition);
    return call('extension_bindings.create', {
      id: 'shared',
      scope: { type: 'global' },
      allow: definitions.map((definition) => definition.id),
    });
  }
  async function start(
    id: string,
    extra: Record<string, unknown> = {},
    modes = ['read', 'execute'],
  ) {
    const grant = await call('grants.issue', { project_id, session_id: id, modes });
    const bridge = JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8'));
    const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
    const request = {
      id,
      project_id,
      grant_id: grant.id,
      agent_profile_id: profile.id,
      expected_profile_revision: profile.revision,
      prompt: 'hold',
      idempotency_key: id,
      timeout_ms: null,
      ...extra,
    };
    const session = await call('sessions.create', request);
    for (let count = 0; count < 300; count++) {
      const events = await call('sessions.events', { session_id: id });
      if (events.some((event: { kind: string }) => event.kind === 'session.started')) break;
      const current = await call('sessions.get', { session_id: id });
      if (!active.has(current.status))
        throw new Error('Synthetic Agent ended before start: ' + current.status);
      if (count === 299)
        throw new Error(
          'Synthetic Agent start timed out: ' +
            JSON.stringify({
              status: current.status,
              scheduling: current.scheduling,
              result: current.result,
            }),
        );
      await pause(30);
    }
    return {
      session,
      request,
      grant,
      token,
      // Persisted records from before manual approvals were removed. New calls
      // continue through invoke below and must execute without this fixture.
      legacyMcpApproval: (args: Record<string, unknown>) => seedLegacyApproval(
        host, host.config.grants.find(item => item.id === grant.id)!, 'mcp_call', args,
      ),
      invoke: async (tool: string, args: Record<string, unknown> = {}) =>
        (
          (await host.invoke(token, { protocol_version: '0.1', tool, arguments: args })) as {
            data: any;
          }
        ).data,
    };
  }
  async function finished(id: string) {
    for (let count = 0; count < 400; count++) {
      const session = await call('sessions.get', { session_id: id });
      if (!active.has(session.status)) return session;
      await pause(30);
    }
    throw new Error('Synthetic session did not finish');
  }
  return {
    directory,
    host,
    backend,
    call,
    profile,
    project_id,
    skill,
    mcp,
    register,
    start,
    finished,
  };
}

test('Extension Owner API is versioned, idempotent, scoped and has no model side effects', async (t) => {
  const f = await setup(t);
  const requestId = randomUUID();
  const original = await f.call('extensions.create', f.skill, requestId);
  assert.deepEqual(await f.call('extensions.create', f.skill, requestId), original);
  await assert.rejects(f.call('extensions.create', { ...f.skill, id: 'other' }, requestId), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  await f.call('extension_bindings.create', {
    id: 'only-agent',
    scope: { type: 'agent', target_id: f.profile.id },
    allow: [f.skill.id],
  });
  const preview = await f.call('extensions.preview', {
    project_id: f.project_id,
    agent_profile_id: f.profile.id,
    provider: 'claude',
    session_id: 'preview',
  });
  assert.equal(preview.snapshot.extensions.length, 1);
  assert.equal(preview.native_plugin_installation, false);
  const unbound = await f.call('extensions.preview', {
    project_id: f.project_id,
    provider: 'claude',
    session_id: 'unbound',
    extension_ids: [f.skill.id],
  });
  assert.equal(unbound.snapshot, null);
  assert.equal(unbound.blocking_issues[0].code, 'EXTENSION_NOT_GRANTED');
  const changed = await f.call('extensions.update', {
    id: f.skill.id,
    expected_revision: 1,
    definition: { ...f.skill, metadata: { ...f.skill.metadata, version: '2.0.0' } },
  });
  assert.equal(changed.revision, 2);
  await assert.rejects(
    f.call('extensions.update', { id: f.skill.id, expected_revision: 1, definition: f.skill }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.equal((await f.call('extensions.history', { id: f.skill.id })).length, 2);
  await f.call('extensions.archive', { id: f.skill.id, expected_revision: 2 });
  assert.equal((await f.call('extensions.list')).length, 0);
  const archivedRequest = randomUUID();
  const forbiddenUpdate = { id: f.skill.id, expected_revision: 3, definition: f.skill };
  await assert.rejects(f.call('extensions.update', forbiddenUpdate, archivedRequest), {
    code: 'EXTENSION_ARCHIVED',
  });
  await assert.rejects(f.call('extensions.update', forbiddenUpdate, archivedRequest), {
    code: 'EXTENSION_ARCHIVED',
  });
  assert.equal(f.backend.sessions.live.size, 0);
});

test('MCP readiness requires explicit successful probe and rejects unsupported connector nodes', async (t) => {
  const f = await setup(t);
  await f.register([f.mcp]);
  const args = { project_id: f.project_id, provider: 'claude', session_id: 'probe-preview' };
  const before = await f.call('extensions.preview', args);
  assert.equal(before.snapshot, null);
  assert.ok(
    before.blocking_issues.some((issue: { code: string }) => issue.code === 'MCP_NOT_PROBED'),
  );
  const report = await f.call('extensions.probe', { id: f.mcp.id });
  assert.equal(report.connected, true);
  assert.equal(report.model_called, false);
  assert.equal(report.os_sandbox, false);
  assert.equal(report.stale, false);
  assert.ok((await f.call('extensions.preview', args)).snapshot);
  const originalProbe = f.backend.extensions.mcp.probe.bind(f.backend.extensions.mcp);
  f.backend.extensions.mcp.probe = async () => ({
    ...report,
    ready: false,
    missing_allowed_tools: ['echo'],
  });
  await f.call('extensions.probe', { id: f.mcp.id });
  assert.equal((await f.call('extensions.preview', args)).snapshot, null);
  f.backend.extensions.mcp.probe = originalProbe;
  await assert.rejects(
    f.call('extensions.create', { ...f.mcp, id: 'unknown-node', node_id: 'not-registered' }),
    { code: 'NOT_FOUND' },
  );
});

test('Probe single-flight prevents late results from replacing a newer capability state', async (t) => {
  const f = await setup(t);
  await f.register([f.mcp]);
  const report = await f.call('extensions.probe', { id: f.mcp.id });
  let release!: () => void;
  f.backend.extensions.mcp.probe = async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return report;
  };
  const pending = f.call('extensions.probe', { id: f.mcp.id });
  await assert.rejects(f.call('extensions.probe', { id: f.mcp.id }), { code: 'BUSY' });
  release();
  await pending;
});

test(
  'A running session keeps its discovered tool catalog when the same extension is reprobed',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([{ ...f.mcp, approval: 'never' }]);
    const report = await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('pinned-catalog');
    const inventory = await running.invoke('extensions_list');
    const before = inventory.extensions[0].tools.find(
      (tool: { name: string }) => tool.name === 'echo',
    );
    f.backend.extensions.mcp.probe = async () => ({
      ...report,
      tools: report.tools.map((tool: { name: string; inputSchema: object }) =>
        tool.name === 'echo'
          ? {
              ...tool,
              inputSchema: { type: 'object', properties: { changed: { type: 'number' } } },
            }
          : tool,
      ),
    });
    await f.call('extensions.probe', { id: f.mcp.id });
    const after = (await running.invoke('extensions_list')).extensions[0].tools.find(
      (tool: { name: string }) => tool.name === 'echo',
    );
    assert.deepEqual(after, before);
    const result = await running.invoke('mcp_call', {
      extension_id: f.mcp.id,
      tool: 'echo',
      arguments: { text: 'original-schema' },
      idempotency_key: 'frozen-schema-call',
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(result.result.result.content[0].text, 'original-schema');
    const current = await f.call('extensions.preview', {
      project_id: f.project_id,
      provider: 'claude',
      session_id: 'another-session',
    });
    assert.notEqual(current.effective_hash, running.session.extensions.effective_hash);
  },
);

test(
  'Session skill resources are version-pinned, cannot self-authorize, and cannot cross grants',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([f.skill]);
    const running = await f.start('skill-session');
    const before = await running.invoke('skills_read', { extension_id: f.skill.id });
    assert.equal(before.content, f.skill.files[0].content);
    await f.call('extensions.update', {
      id: f.skill.id,
      expected_revision: 1,
      definition: {
        ...f.skill,
        files: [{ path: 'SKILL.md', encoding: 'utf8', content: 'SYNTHETIC_SKILL_V2' }],
      },
    });
    const after = await running.invoke('skills_read', { extension_id: f.skill.id });
    assert.equal(after.revision, 1);
    assert.equal(after.content, before.content);
    const partial = await running.invoke('skills_read', {
      extension_id: f.skill.id,
      path: 'references/review.md',
      limit: 6,
    });
    assert.equal(partial.content, 'REVIEW');
    assert.equal(partial.complete, false);
    await assert.rejects(
      running.invoke('skills_read', { extension_id: f.skill.id, path: '../auth.json' }),
      { code: 'NOT_FOUND' },
    );
    await assert.rejects(running.invoke('skills_read', { extension_id: 'not-assigned' }), {
      code: 'SCOPE_DENIED',
    });
    const extraGrant = await f.call('grants.issue', {
      project_id: f.project_id,
      session_id: 'unmanaged-agent',
      modes: ['read'],
    });
    const bridge = JSON.parse(await fs.readFile(extraGrant.bridge_config_file, 'utf8'));
    const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
    await assert.rejects(
      f.host.invoke(token, { protocol_version: '0.1', tool: 'extensions_list', arguments: {} }),
      { code: 'SCOPE_DENIED' },
    );
  },
);

test(
  'MCP calls ignore legacy approval settings while exact-key replay and per-session service state work end to end',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([f.mcp]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const a = await f.start('mcp-a');
    const independentEntry = path.join(f.directory, 'independent-agent.mjs');
    await fs.writeFile(
      independentEntry,
      'import ' +
        JSON.stringify(pathToFileURL(path.resolve('tests/fixtures/extension-agent.mjs')).href) +
        ';',
    );
    const independentProfile = await f.call('agent_profiles.create', {
      id: 'independent-extension-agent',
      name: 'Independent synthetic installation',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [independentEntry],
      web_search: 'disabled',
    });
    const b = await f.start('mcp-b', {
      agent_profile_id: independentProfile.id,
      expected_profile_revision: independentProfile.revision,
    });
    const args = {
      extension_id: f.mcp.id,
      tool: 'increment',
      arguments: {},
      idempotency_key: 'count-once',
    };
    const completed = await a.invoke('mcp_call', args);
    assert.equal(completed.status, 'succeeded');
    assert.deepEqual(f.host.store.pendingApprovals(), []);
    assert.equal(completed.result.result.content[0].text, '1');
    const replay = await a.invoke('mcp_call', args);
    assert.equal(replay.id, completed.id);
    assert.equal(replay.result.result.content[0].text, '1');
    const next = await a.invoke('mcp_call', { ...args, idempotency_key: 'count-twice' });
    assert.equal(next.status,'succeeded',JSON.stringify(next.result));
    assert.equal(next.result.result.content[0].text, '2');
    const independent = await b.invoke('mcp_call', args);
    assert.equal(independent.status,'succeeded',JSON.stringify(independent.result));
    assert.equal(independent.result.result.content[0].text, '1');
    await assert.rejects(
      a.invoke('mcp_call', { ...args, tool: 'secret', idempotency_key: 'forbidden' }),
      { code: 'SCOPE_DENIED' },
    );
    await f.call('sessions.cancel', { session_id: a.session.id });
    await f.finished(a.session.id);
    await f.call('sessions.cancel', { session_id: b.session.id });
    await f.finished(b.session.id);
    const readonly = await f.start('readonly', {}, ['read']);
    await assert.rejects(readonly.invoke('mcp_call', args), { code: 'SCOPE_DENIED' });
  },
);

test(
  'a historical MCP approval after natural CLI exit uses a detached runtime and leaves no client running',
  onlyWindows,
  async (t) => {
    const f = await setup(t, { controlledAgent: true });
    await f.register([f.mcp]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('detached-approved');
    const operation = await running.legacyMcpApproval({
      extension_id: f.mcp.id,
      tool: 'increment',
      arguments: {},
      idempotency_key: 'after-exit',
    });
    await fs.writeFile(path.join(f.directory, 'finish-agent'), 'finish');
    await f.finished(running.session.id);
    await waitUntil(async () => !f.backend.sessions.live.has(running.session.id), 'Agent cleanup');
    assert.equal(f.host.store.revoked(running.grant.id), true);
    const approved = (
      await f.call('approvals.decide', {
        project_id: f.project_id,
        operation_id: operation.id,
        approved: true,
        note: 'Approve exact operation after CLI exit',
      })
    ).data;
    assert.equal(approved.status, 'succeeded');
    assert.equal(approved.result.result.content[0].text, '1');
    assert.equal((f.backend.extensions as any).approvedRuntimeOwners.size, 0);
    assert.equal((f.backend.extensions as any).activeCalls.size, 0);
    assert.equal((f.backend.extensions.mcp as any).entries.size, 0);
  },
);

test(
  'natural CLI cleanup waits for its historical approved call and preserves live MCP session state',
  onlyWindows,
  async (t) => {
    const f = await setup(t, { controlledAgent: true }),
      entry = path.join(f.directory, 'delayed-mcp.mjs');
    const received = path.join(f.directory, 'received'),
      release = path.join(f.directory, 'release');
    await fs.writeFile(
      entry,
      `
    import {Server} from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/index.js'))};
    import {StdioServerTransport} from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))};
    import {ListToolsRequestSchema,CallToolRequestSchema} from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/types.js'))};
    import fs from 'node:fs/promises';
    const server=new Server({name:'delayed-synthetic',version:'1'},{capabilities:{tools:{}}});let count=0;
    server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:['increment','delayed_increment'].map(name=>({name,inputSchema:{type:'object',additionalProperties:false}}))}));
    server.setRequestHandler(CallToolRequestSchema,async request=>{if(request.params.name==='delayed_increment'){
      await fs.writeFile(${JSON.stringify(received)},'received');while(!(await fs.access(${JSON.stringify(release)}).then(()=>true,()=>false)))await new Promise(resolve=>setTimeout(resolve,20));
    }return {content:[{type:'text',text:String(++count)}]};});await server.connect(new StdioServerTransport());
  `,
    );
    await f.register([
      {
        ...f.mcp,
        transport: { ...f.mcp.transport, args: [entry] },
        allowed_tools: ['increment', 'delayed_increment'],
        call_timeout_ms: 15000,
      },
    ]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('live-approved');
    const invoke = (tool: string, key: string) =>
      running.legacyMcpApproval({
        extension_id: f.mcp.id,
        tool,
        arguments: {},
        idempotency_key: key,
      });
    const approve = (id: string) =>
      f.call('approvals.decide', {
        project_id: f.project_id,
        operation_id: id,
        approved: true,
        note: 'Synthetic approved stateful operation',
      });
    assert.equal(
      (await approve((await invoke('increment', 'first')).id)).data.result.result.content[0].text,
      '1',
    );
    const pending = await invoke('delayed_increment', 'second'),
      approval = approve(pending.id);
    await waitUntil(
      () =>
        fs.access(received).then(
          () => true,
          () => false,
        ),
      'MCP call received',
    );
    await fs.writeFile(path.join(f.directory, 'finish-agent'), 'finish');
    await f.finished(running.session.id);
    await pause(60);
    assert.equal(
      f.host.store.localGet(pending.id).status,
      'running',
      'normal CLI cleanup must not kill the approved call',
    );
    await fs.writeFile(release, 'release');
    const result = (await within(approval, 6000, 'Approved MCP completion')).data;
    assert.equal(result.status, 'succeeded');
    assert.equal(
      result.result.result.content[0].text,
      '2',
      'approved calls share the live service state',
    );
    await waitUntil(
      async () => !f.backend.sessions.live.has(running.session.id),
      'Deferred CLI cleanup',
    );
    assert.equal((f.backend.extensions as any).sharedApprovedCalls.size, 0);
    assert.equal((f.backend.extensions as any).activeCalls.size, 0);
    assert.equal((f.backend.extensions.mcp as any).entries.size, 0);
  },
);

test(
  'explicit grant revocation interrupts a detached approved MCP call and drains its runtime',
  onlyWindows,
  async (t) => {
    const f = await setup(t, { controlledAgent: true }),
      received = path.join(f.directory, 'detached-hang');
    await f.register([
      {
        ...f.mcp,
        allowed_tools: ['hang'],
        transport: { ...f.mcp.transport, args: [...f.mcp.transport.args, 'hang-marker', received] },
        call_timeout_ms: 15000,
      },
    ]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('detached-revoke');
    const operation = await running.legacyMcpApproval({
      extension_id: f.mcp.id,
      tool: 'hang',
      arguments: {},
      idempotency_key: 'detached-hang',
    });
    await fs.writeFile(path.join(f.directory, 'finish-agent'), 'finish');
    await f.finished(running.session.id);
    await waitUntil(async () => !f.backend.sessions.live.has(running.session.id), 'Agent cleanup');
    const approval = f.call('approvals.decide', {
      project_id: f.project_id,
      operation_id: operation.id,
      approved: true,
      note: 'Synthetic approved hanging tool',
    });
    await waitUntil(
      () =>
        fs.access(received).then(
          () => true,
          () => false,
        ),
      'Detached MCP call received',
    );
    await within(
      f.call('grants.revoke', { project_id: f.project_id, grant_id: running.grant.id }),
      5000,
      'Explicit grant revoke',
    );
    const result = (await within(approval, 3000, 'Detached operation settled')).data;
    assert.equal(result.status, 'unknown');
    assert.equal(result.result.error.code, 'MCP_EFFECT_UNKNOWN');
    assert.equal((f.backend.extensions as any).approvedRuntimeOwners.size, 0);
    assert.equal((f.backend.extensions as any).activeCalls.size, 0);
    assert.equal((f.backend.extensions.mcp as any).entries.size, 0);
  },
);

for (const change of ['disable', 'archive'] as const) {
  test(`Skill ${change} revokes only the pinned resource, including after re-enable`, onlyWindows, async (t) => {
    const f = await setup(t);
    await f.register([f.skill]);
    const running = await f.start('revoke-skill');
    const read = () => running.invoke('skills_read', { extension_id: f.skill.id });
    assert.equal((await read()).content, f.skill.files[0].content);
    const revoked = async () => {
      assert.equal(f.host.store.revoked(running.grant.id), false);
      assert.deepEqual((await running.invoke('extensions_list')).extensions, []);
      await assert.rejects(read(), { code: 'EXTENSION_REVOKED' });
    };
    if (change === 'archive') {
      await f.call('extensions.archive', { id: f.skill.id, expected_revision: 1 });
      await revoked();
    } else {
      await f.call('extensions.update', {
        id: f.skill.id,
        expected_revision: 1,
        definition: { ...f.skill, enabled: false },
      });
      await revoked();
      await f.call('extensions.update', {
        id: f.skill.id,
        expected_revision: 2,
        definition: f.skill,
      });
      await revoked();
    }
  });
}

test(
  'Disabling an executable MCP extension revokes a running grant and cannot be undone by re-enabling it',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([f.mcp]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('revoke-session');
    const original = await f.call('extensions.get', { id: f.mcp.id });
    await f.call('extensions.update', {
      id: f.mcp.id,
      expected_revision: 1,
      definition: { ...original.definition, enabled: false },
    });
    assert.equal(f.host.store.revoked(running.grant.id), true);
    await f.call('extensions.update', {
      id: f.mcp.id,
      expected_revision: 2,
      definition: original.definition,
    });
    await assert.rejects(running.invoke('extensions_list'), { code: 'GRANT_REVOKED' });
    const replay = await f.call('sessions.create', running.request);
    assert.equal(replay.id, running.session.id);
    assert.equal(replay.extensions.snapshot_hash, running.session.extensions.snapshot_hash);
  },
);

test(
  'MCP uncertain effects warn once on same-args repeat without replay while other tools reconnect',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([{ ...f.mcp, approval: 'never' }]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('unknown-session');
    const args = {
      extension_id: f.mcp.id,
      tool: 'crash',
      arguments: {},
      idempotency_key: 'uncertain-call',
    };
    const unknown = await running.invoke('mcp_call', args);
    assert.equal(unknown.status, 'unknown');
    assert.equal(unknown.result.error.code, 'MCP_EFFECT_UNKNOWN');
    assert.equal((await running.invoke('mcp_call', args)).id, unknown.id);
    const repeatBlocked = await running.invoke('mcp_call', {
      ...args,
      idempotency_key: 'repeat-same-crash',
    });
    assert.equal(repeatBlocked.status, 'unknown');
    assert.equal(repeatBlocked.result.error.code, 'MCP_EFFECT_UNKNOWN');
    const otherTool = await running.invoke('mcp_call', {
      ...args,
      tool: 'increment',
      idempotency_key: 'not-a-retry',
    });
    assert.equal(otherTool.status, 'succeeded');
  },
);

test(
  'Extension revocation interrupts an in-flight approved MCP call without waiting behind the approval queue',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    const receivedMarker = path.join(f.directory, 'approved-hang-received.txt');
    await f.register([
      {
        ...f.mcp,
        allowed_tools: ['hang'],
        transport: {
          ...f.mcp.transport,
          args: [...f.mcp.transport.args, 'hang-marker', receivedMarker],
        },
      },
    ]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('inflight-revoke');
    const operation = await running.legacyMcpApproval({
      extension_id: f.mcp.id,
      tool: 'hang',
      arguments: {},
      idempotency_key: 'pending-hang',
    });
    assert.equal(operation.status, 'awaiting_approval');
    const approval = f.call('approvals.decide', {
      project_id: f.project_id,
      operation_id: operation.id,
      approved: true,
      note: 'Synthetic hang to test cancellation',
    });
    for (let count = 0; count < 100; count++) {
      if (f.host.store.localGet(operation.id).status === 'running') break;
      await pause(20);
    }
    assert.equal(f.host.store.localGet(operation.id).status, 'running');
    // Host "running" includes startup. Wait until the MCP handler has actually received
    // this tool call before revoking it, so the unknown-effect assertion is meaningful.
    const receivedDeadline = Date.now() + 20000;
    let received = false;
    while (Date.now() < receivedDeadline) {
      try {
        received = (await fs.readFile(receivedMarker, 'utf8')) === 'hang-received';
        if (received) break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const current = f.host.store.localGet(operation.id);
      assert.equal(
        current.status,
        'running',
        'Synthetic hang ended before receipt: ' +
          String((current.result as { error?: { code?: string } } | null)?.error?.code),
      );
      await pause(20);
    }
    assert.equal(received, true, 'Synthetic MCP handler did not receive hang within 20s');
    const current = await f.call('extensions.get', { id: f.mcp.id });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        f.call('extensions.update', {
          id: f.mcp.id,
          expected_revision: current.revision,
          definition: { ...current.definition, enabled: false },
        }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Revocation was blocked behind a running approval')),
            10000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const result = (await approval).data;
    assert.equal(result.status, 'unknown');
    assert.equal(result.result.error.code, 'MCP_EFFECT_UNKNOWN');
    assert.equal(f.host.store.revoked(running.grant.id), true);
  },
);

test(
  'A confirmed MCP error retains its result but does not claim side effects were rolled back',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([{ ...f.mcp, approval: 'never' }]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('server-error');
    const result = await running.invoke('mcp_call', {
      extension_id: f.mcp.id,
      tool: 'error',
      arguments: {},
      idempotency_key: 'server-error-once',
    });
    assert.equal(result.status, 'unknown');
    assert.equal(result.result.result.isError, true);
    assert.ok(result.result.result.content[0].text.includes('Synthetic error'));
  },
);

for (const shutdown of ['backend', 'host'] as const) {
  test(
    `${shutdown} shutdown interrupts in-flight MCP before draining requests`,
    onlyWindows,
    async (t) => {
      const f = await setup(t);
      const received = path.join(f.directory, 'shutdown-tool-received');
      await f.register([{ ...f.mcp, allowed_tools: ['hang'], approval: 'never',
        transport: { ...f.mcp.transport, args: [...f.mcp.transport.args, 'hang-marker', received] } }]);
      await f.call('extensions.probe', { id: f.mcp.id });
      const running = await f.start('shutdown-' + shutdown);
      const address = f.host.server!.address();
      assert.ok(address && typeof address !== 'string');
      const pending = fetch(`http://127.0.0.1:${address.port}/v1/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + running.token },
        body: JSON.stringify({
          protocol_version: '0.1',
          tool: 'mcp_call',
          arguments: {
            extension_id: f.mcp.id,
            tool: 'hang',
            arguments: {},
            idempotency_key: 'shutdown-hang',
          },
        }),
      }).then((response) => response.json()) as Promise<any>;
      await waitUntil(() => fs.access(received).then(() => true, () => false), 'MCP tool submission before shutdown');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          shutdown === 'backend' ? f.backend.close() : f.host.close(),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Shutdown waited for the MCP deadline')),
              10000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const response = await pending;
      assert.equal(response.result.data.status, 'unknown');
      assert.equal(response.result.data.result.error.code, 'MCP_EFFECT_UNKNOWN');
    },
  );
}

test('Natural grant expiry cancels an independently running MCP call', onlyWindows, async (t) => {
  const f = await setup(t);
  const received = path.join(f.directory, 'expiry-tool-received');
  await f.register([{ ...f.mcp, allowed_tools: ['hang'], approval: 'never',
    transport: { ...f.mcp.transport, args: [...f.mcp.transport.args, 'hang-marker', received] } }]);
  await f.call('extensions.probe', { id: f.mcp.id });
  const running = await f.start('natural-expiry');
  const grant = f.host.config.grants.find((entry) => entry.id === running.grant.id)!;
  const pending = running.invoke('mcp_call', {
    extension_id: f.mcp.id,
    tool: 'hang',
    arguments: {},
    idempotency_key: 'expiring-tool',
  });
  await waitUntil(() => fs.access(received).then(() => true, () => false), 'MCP tool submission before expiry');
  grant.expires_at = new Date(Date.now() + 150).toISOString();
  const result = await pending;
  assert.equal(result.status, 'unknown');
  assert.equal(result.result.error.code, 'MCP_EFFECT_UNKNOWN');
  assert.equal(f.host.store.revoked(running.grant.id), true);
});

test('shutdown during MCP discovery fails an unsubmitted operation without an unknown-effect claim', onlyWindows, async t => {
  const f = await setup(t), marker = path.join(f.directory, 'pre-submission');
  await f.register([{ ...f.mcp, allowed_tools: ['hang'], approval: 'never',
    transport: { ...f.mcp.transport, args: [...f.mcp.transport.args, 'discovery-marker', marker] } }]);
  await f.call('extensions.probe', { id: f.mcp.id });
  const running = await f.start('discovery-stop');
  await fs.writeFile(marker + '.hold', 'hold next tool discovery');
  const pending = running.invoke('mcp_call', { extension_id: f.mcp.id, tool: 'hang', arguments: {}, idempotency_key: 'never-submitted' });
  await waitUntil(() => fs.access(marker + '.listing').then(() => true, () => false), 'MCP discovery held before tool submission');
  await f.backend.close();
  const operation = await pending;
  assert.equal(operation.status, 'failed');
  assert.equal(operation.result.error.code, 'MCP_UNAVAILABLE');
  await assert.rejects(fs.access(marker + '.called'), { code: 'ENOENT' });
});

test(
  'The node-disconnect callback immediately revokes the separate MCP connection',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    const received = path.join(f.directory, 'disconnect-tool-received');
    await f.register([{ ...f.mcp, allowed_tools: ['hang'], approval: 'never',
      transport: { ...f.mcp.transport, args: [...f.mcp.transport.args, 'hang-marker', received] } }]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('disconnect-callback');
    const state = f.backend.sessions.live.get(running.session.id)!;
    // Simulate only the SSH event delivery, not a real remote server or network test.
    f.backend.nodes.register({ id: 'synthetic-remote-node', name: 'Synthetic disconnect',
      host: '127.0.0.1', username: 'fixture', host_key_sha256: 'SHA256:' + 'a'.repeat(43),
      remote_root: '/synthetic', remote_platform: 'linux' });
    state.node_id = 'synthetic-remote-node';
    const pending = running.invoke('mcp_call', {
      extension_id: f.mcp.id,
      tool: 'hang',
      arguments: {},
      idempotency_key: 'disconnected-call',
    });
    await waitUntil(() => fs.access(received).then(() => true, () => false), 'MCP tool submission before disconnect');
    f.backend.nodes.onDisconnect?.('synthetic-remote-node');
    const operation = await pending;
    assert.equal(operation.status, 'unknown');
    assert.equal(operation.result.error.code, 'MCP_EFFECT_UNKNOWN');
    assert.equal(f.host.store.revoked(running.grant.id), true);
  },
);

test(
  'Synthetic Agent uses versioned skills and MCP through the real stdio bridge',
  onlyWindows,
  async (t) => {
    const f = await setup(t);
    await f.register([f.skill, { ...f.mcp, approval: 'never' }]);
    await f.call('extensions.probe', { id: f.mcp.id });
    const running = await f.start('bridge-session', { prompt: 'exercise' });
    const done = await f.finished('bridge-session');
    assert.equal(done.status, 'succeeded');
    const operations = f.host.store
      .localList(20)
      .filter((operation) => operation.grant_id === running.grant.id);
    const completed = operations.find((operation) => operation.tool === 'mcp_call');
    assert.equal(completed?.status, 'succeeded');
    const result = completed?.result as { result: { content: Array<{ text: string }> } };
    assert.equal(result.result.content[0].text, 'SYNTHETIC_MCP_ROUNDTRIP');
    const events = await f.call('sessions.events', { session_id: done.id });
    assert.ok(JSON.stringify(events).includes('SYNTHETIC_SKILL_V1'));
    assert.ok(JSON.stringify(events).includes('prompt_had_extension_guidance'));
    assert.equal(done.result.model_completion_is_test_evidence, false);
  },
);

test('Explicit native configuration cannot be inside a project, including historical references', async (t) => {
  const f = await setup(t);
  await assert.rejects(
    f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 1,
      profile: {
        ...(({ revision, created_at, updated_at, archived_at, ...definition }) => definition)(
          f.profile,
        ),
        native_config: {
          kind: 'claude',
          config_dir: path.join(f.host.files.root, 'private-config'),
        },
      },
    }),
    { code: 'SCOPE_DENIED' },
  );
  const privateDir = path.join(f.directory, 'private-native');
  await fs.mkdir(privateDir);
  const definition = (({ revision, created_at, updated_at, archived_at, ...value }) => value)(
    f.profile,
  );
  await f.call('agent_profiles.update', {
    id: f.profile.id,
    expected_revision: 1,
    profile: { ...definition, native_config: { kind: 'claude', config_dir: privateDir } },
  });
  await f.call('agent_profiles.archive', { id: f.profile.id, expected_revision: 2 });
  await assert.rejects(
    f.call('projects.register', {
      id: 'exposed-native',
      name: 'Unsafe config project',
      root: privateDir,
    }),
    { code: 'SCOPE_DENIED' },
  );
});
