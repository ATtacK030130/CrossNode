import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  commandActivity,
  hostSessionActivity,
  lifecycleSessionActivity,
  nativeSessionActivity,
  advanceNativeActivity,
  activityHint,
} from '../packages/coordinator/src/session-activity.ts';
import { commandProfileSchema } from '../packages/contracts/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Store } from '../packages/p0-host/src/store.ts';

test('image transfer projection accepts only aggregate progress fields and retains unrelated native activity',()=>{
  const params={phase:'transferring_images',received_bytes:512,total_bytes:1024,transfer_state:'receiving',token:'PRIVATE',images:['PRIVATE']};
  const hint=nativeSessionActivity('claude','native.event',{method:'crossnode/imageTransferProgress',params})!;
  assert.deepEqual(hint,{phase:'transferring_images',source:'native',tool:null,command_profile:null,received_bytes:512,total_bytes:1024,transfer_state:'receiving'});
  assert.doesNotMatch(JSON.stringify(hint),/PRIVATE|token|"images"/);
  for(const change of [{received_bytes:-1},{received_bytes:Infinity},{total_bytes:511},{transfer_state:'complete'},{phase:'responding'}])
    assert.equal(nativeSessionActivity('claude','native.event',{method:'crossnode/imageTransferProgress',params:{...params,...change}}),undefined);
  const current=advanceNativeActivity({native:activityHint('reading','native','images_read')},hint,'crossnode/imageTransferProgress');
  const during=advanceNativeActivity(current,activityHint('responding'),'message.delta');
  assert.equal(during.image?.received_bytes,512);
  assert.equal(advanceNativeActivity(during,activityHint('waiting_model'),'crossnode/imageTransferProgress').native.phase,'responding');
  assert.equal(advanceNativeActivity(current,activityHint('waiting_model'),'crossnode/imageTransferProgress').native.phase,'waiting_model');
  assert.deepEqual(advanceNativeActivity(during,activityHint('starting_cli','lifecycle'),'crossnode/runtimeProgress'),during);
});

test('pending native questions expose waiting_input ahead of ordinary work without becoming approvals', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const host = {store, config:{command_profiles:[]}} as unknown as Host;
  const input = store.create('question-grant','agent_user_input','question',{}).operation;
  store.finish(input.id,'running',{state:'pending'});
  const command = store.create('question-grant','commands_start','command',{}).operation;
  store.finish(command.id,'running',{profile_id:'ordinary-command'});
  assert.equal(hostSessionActivity(host,'other-grant'),null);
  assert.deepEqual(hostSessionActivity(host,'question-grant'),{
    phase:'waiting_input',source:'host',tool:'agent_user_input',command_profile:null,
  });
  assert.equal(store.pendingApprovals().length,0);
  store.finish(input.id,'succeeded',{answers:[]});
  assert.equal(hostSessionActivity(host,'question-grant')?.phase,'running_command');
  store.finish(command.id,'succeeded',{});
  assert.equal(hostSessionActivity(host,'question-grant'),null);
  const cancelled = store.create('question-grant','agent_user_input','cancel',{}).operation;
  store.finish(cancelled.id,'running',{state:'pending'});
  assert.equal(hostSessionActivity(host,'question-grant')?.phase,'waiting_input');
  store.revoke('question-grant','session_cancelled');
  assert.equal(hostSessionActivity(host,'question-grant'),null);
  assert.equal(lifecycleSessionActivity('cancelled',false)?.phase,'idle');
});

test('Running node commands show command activity while fixed command profiles retain their classification', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const profile = commandProfileSchema.parse({
    id: 'test', executable: process.execPath, args: ['--test', 'suite.mjs'],
  });
  const host = { store, config: { command_profiles: [profile] } } as unknown as Host;
  const fixed = store.create('fixed-grant', 'commands_start', 'fixed-command', {}).operation;
  store.finish(fixed.id, 'running', { profile_id: profile.id });
  assert.equal(hostSessionActivity(host, 'fixed-grant')?.phase, 'testing');

  const command = store.create('node-grant', 'commands_exec', 'node-command', {}).operation;
  store.finish(command.id, 'running', { profile_id: profile.id });
  assert.deepEqual(hostSessionActivity(host, 'node-grant'), {
    phase: 'running_command', source: 'host', tool: 'commands_exec', command_profile: null,
  });
  assert.equal(hostSessionActivity(host, 'other-grant'), null);
  store.finish(command.id, 'succeeded', { exit_code: 0 });
  assert.equal(hostSessionActivity(host, 'node-grant'), null);
  assert.equal(hostSessionActivity(host, 'fixed-grant')?.phase, 'testing');
});

test('Only structured native events provide thinking/response activity; model prose never becomes execution evidence', () => {
  assert.equal(
    nativeSessionActivity('codex', 'native.event', {
      method: 'item/started',
      params: { item: { type: 'reasoning' } },
    })?.phase,
    'thinking',
  );
  assert.equal(
    nativeSessionActivity('codex', 'native.event', {
      method: 'item/reasoning/summaryTextDelta',
      params: { delta: 'PRIVATE_REASONING' },
    })?.phase,
    'thinking',
  );
  assert.equal(
    nativeSessionActivity('claude', 'stream.event', {
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'thinking', thinking: 'PRIVATE' },
      },
    })?.phase,
    'thinking',
  );
  assert.equal(
    nativeSessionActivity('dsh', 'native.event', {
      method: 'crossnode/activity',
      params: { phase: 'thinking' },
    })?.phase,
    'thinking',
  );
  for (const provider of ['codex', 'claude', 'dsh']) {
    const hint = nativeSessionActivity(provider, 'message.delta', {
      text: 'I am testing and editing files now. PRIVATE',
    });
    assert.equal(hint?.phase, 'responding');
    assert.equal(JSON.stringify(hint).includes('PRIVATE'), false);
    assert.equal(nativeSessionActivity(provider, 'native.event', { text: 'testing' }), undefined);
  }
  assert.equal(
    nativeSessionActivity('codex', 'native.event', {
      method: 'item/commandExecution/requestApproval',
    })?.phase,
    undefined,
  );
  assert.equal(
    nativeSessionActivity('codex', 'tool.requested', {
      method: 'item/tool/call',
      params: { tool: 'crossnode_files_read' },
    })?.phase,
    'reading',
  );
  assert.equal(
    nativeSessionActivity('codex', 'tool.requested', {
      method: 'item/tool/call',
      params: { tool: 'crossnode_commands_start', arguments: { profile_id: 'test' } },
    })?.phase,
    'waiting_model',
  );
});

test('Pi receipts show compaction and retries mid-reply, and its unlabelled tools are classified by name', () => {
  const receipt = (event: string) => ({ method: 'crossnode/pi', params: { event, sessionId: 'pi-1' } });
  const advance = (from: ReturnType<typeof activityHint>, native: { method: string; params: unknown }) =>
    advanceNativeActivity({ native: from }, nativeSessionActivity('pi', 'native.event', native)!, native.method).native.phase;
  assert.equal(advance(activityHint('responding'), receipt('compaction_started')), 'compacting_context');
  assert.equal(advance(activityHint('compacting_context', 'lifecycle'), receipt('compaction_finished')), 'waiting_model');
  assert.equal(advance(activityHint('responding'), receipt('retry_scheduled')), 'waiting_model');
  assert.equal(nativeSessionActivity('pi', 'native.event', receipt('message_usage')), undefined);

  const tool = (provider: string, update: Record<string, unknown>) => nativeSessionActivity(provider, 'tool.requested', {
    method: 'session/update', params: { sessionId: 'pi-1', update: { sessionUpdate: 'tool_call', status: 'in_progress', ...update } },
  })?.phase;
  assert.equal(tool('pi', { name: 'mcp__crossnode__files_read' }), 'reading');
  assert.equal(tool('pi', { name: 'mcp__crossnode__files_search' }), 'searching');
  assert.equal(tool('pi', { name: 'mcp__crossnode__commands_exec' }), 'waiting_model');
  assert.equal(tool('pi', { name: 'mcp__crossnode__files_read', status: 'completed' }), 'waiting_model');
  assert.equal(tool('grok', { name: 'mcp__crossnode__files_read' }), 'waiting_model');
});

test('Codex compacting its context is shown from the start of the item to its end', () => {
  const item = (method: string, type: string) => ({ method, params: { threadId: 't', turnId: 'u', item: { id: 'i', type } } });
  const advance = (from: ReturnType<typeof activityHint>, native: ReturnType<typeof item>) =>
    advanceNativeActivity({ native: from }, nativeSessionActivity('codex', 'native.event', native)!, native.method).native;
  const compacting = advance(activityHint('responding'), item('item/started', 'contextCompaction'));
  assert.deepEqual(compacting, activityHint('compacting_context', 'lifecycle'));
  assert.equal(advance(compacting, item('item/completed', 'contextCompaction')).phase, 'waiting_model');
  assert.equal(nativeSessionActivity('codex', 'native.event', item('item/started', 'plan')), undefined);
  // A subagent's compaction arrives wrapped and is its own.
  assert.equal(nativeSessionActivity('codex', 'native.event',
    { method: 'crossnode/subagentEvent', params: { event: item('item/started', 'contextCompaction') } }), undefined);
});

test('ZCode tools, which carry no ACP kind, are classified by name from scheduling to the result', () => {
  const phase = (update: Record<string, unknown>) => nativeSessionActivity('zcode', 'native.event', {
    method: 'session/update', params: { sessionId: 'z-1', update: { sessionUpdate: 'tool_call_update', status: 'in_progress', ...update } },
  })?.phase;
  assert.equal(nativeSessionActivity('zcode', 'native.event', {
    method: 'crossnode/zcode', params: { event: 'message_usage', sessionId: 'z-1' },
  }), undefined, 'a token count is not an activity');
  // Built-in tool names of ZCode 0.18.4 (packages/contracts/src/tools).
  for (const [name, expected] of [
    ['Read', 'reading'], ['Glob', 'searching'], ['Grep', 'searching'], ['WebFetch', 'searching'], ['WebSearch', 'searching'],
    ['Edit', 'editing'], ['Write', 'editing'], ['ApplyPatch', 'editing'], ['Bash', 'running_command'],
    ['mcp__crossnode__files_read', 'reading'], ['mcp__crossnode__files_search', 'searching'],
    // The Host reports the phase of its own commands and edits, once they are approved.
    ['mcp__crossnode__commands_exec', 'waiting_model'], ['mcp__crossnode__changes_apply', 'waiting_model'],
    ['Agent', 'waiting_model'], ['TodoWrite', 'waiting_model'],
  ] as const) {
    assert.equal(phase({ sessionUpdate: 'tool_call', status: 'pending', name }), expected, name);
    assert.equal(phase({ name }), expected, name);
    assert.equal(phase({ name, status: 'completed' }), 'waiting_model', name);
    assert.equal(phase({ name, status: 'failed' }), 'waiting_model', name);
  }
  assert.equal(phase({}), 'waiting_model');
});

test('Antigravity post-end_turn subagent and generated-image waits transition out of responding to finishing', () => {
  for (const event of ['awaiting_subagents', 'awaiting_generated_images'] as const) {
    const native = {
      method: 'crossnode/antigravity',
      params: { event, sessionId: 'ag-session-1', pending: 1 },
    };
    const hint = nativeSessionActivity('antigravity', 'native.event', native);
    assert.deepEqual(hint, {
      phase: 'finishing',
      source: 'lifecycle',
      tool: null,
      command_profile: null,
    });
    const next = advanceNativeActivity(
      { native: activityHint('responding') },
      hint!,
      native.method,
    );
    assert.equal(next.native.phase, 'finishing');
    assert.equal(next.native.source, 'lifecycle');
    assert.equal(
      nativeSessionActivity('antigravity', 'native.event', {
        ...native,
        crossnode: { replay: true },
      }),
      undefined,
    );
  }
  assert.equal(
    nativeSessionActivity('antigravity', 'native.event', {
      method: 'crossnode/antigravity',
      params: { event: 'available_commands', sessionId: 'ag-session-1', commands: [] },
    }),
    undefined,
  );
});

test('Testing/building are classified from Owner-configured command executable and argv only', () => {
  const p = (executable: string, args: string[]) =>
    commandProfileSchema.parse({ id: 'test', executable, args });
  assert.equal(commandActivity(p(process.execPath, ['--test', 'suite.mjs'])), 'testing');
  assert.equal(commandActivity(p('C:/Python/python.exe', ['-m', 'pytest'])), 'testing');
  assert.equal(commandActivity(p('C:/node/npm.cmd', ['run', 'build:workbench'])), 'building');
  assert.equal(commandActivity(p(process.execPath, ['scripts/build-workbench.ts'])), 'building');
  assert.equal(commandActivity(p(process.execPath, ['just-print.mjs'])), 'running_command');
  assert.equal(
    commandActivity(p(process.execPath, ['ordinary-script.mjs', '--test'])),
    'running_command',
  );
  assert.equal(commandActivity(p('C:/Python/pytest.exe', ['--version'])), 'running_command');
  assert.equal(commandActivity(undefined), 'running_command');
  assert.equal(lifecycleSessionActivity('unknown', false)?.phase, 'unknown');
  assert.equal(lifecycleSessionActivity('running', true, true)?.phase, 'finishing');
  assert.equal(lifecycleSessionActivity('cancelling', true, true)?.phase, 'cancelling');
  assert.equal(lifecycleSessionActivity('succeeded', false)?.phase, 'idle');
  assert.equal(lifecycleSessionActivity('failed', false)?.phase, 'failed');
});

test('Host activity notifications observe committed state, respect grant scope and cannot interrupt execution', async () => {
  const store = new Store(':memory:');
  let a = 0,
    b = 0;
  const seen: string[] = [];
  const unsubscribe = store.subscribeActivity('a', () => {
    a++;
    seen.push(
      ...store.db
        .prepare('SELECT status FROM operations WHERE grant_id=?')
        .all('a')
        .map((row) => String(row.status)),
    );
  });
  store.subscribeActivity('b', () => {
    b++;
  });
  store.subscribeActivity('a', () => {
    throw new Error('Synthetic observer failure');
  });
  try {
    assert.throws(
      () =>
        store.transaction(() => {
          store.db
            .prepare('INSERT INTO operations(id,grant_id,tool,key,request_hash,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
            .run('rolled-back', 'a', 'changes_apply', 'once', 'h', 'running', null, 'now', 'now');
          store.event('a', 'rolled-back', 'operation.running', {});
          throw new Error('rollback');
        }),
      /rollback/,
    );
    await Promise.resolve();
    assert.equal(seen.length, 0, 'Rollback cannot leak a running operation');
    const op = store.create('a', 'commands_start', 'real', {}).operation;
    store.requestApproval(op.id, 'policy');
    await Promise.resolve();
    assert.ok(seen.includes('awaiting_approval'));
    const before = a;
    store.decideApproval(op.id, false, 'Synthetic Owner denial');
    await Promise.resolve();
    assert.equal(a, before + 1, 'Owner decisions wake only the original operation grant');
    assert.equal(b, 0);
    assert.equal(seen.at(-1), 'denied');
    unsubscribe();
    const stopped = a;
    store.event('a', null, 'files.read', {});
    await Promise.resolve();
    assert.equal(a, stopped);
  } finally {
    store.close();
  }
});

async function until<T>(read: () => T, matches: (value: T) => boolean) {
  const limit = Date.now() + 12000;
  while (Date.now() < limit) {
    const value = read();
    if (matches(value)) return value;
    await delay(30);
  }
  throw new Error('Activity fixture did not reach expected state: ' + JSON.stringify(read()));
}

test(
  'Actual Host test execution directly overrides native thinking, then completion stops all activity',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-activity-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    fixture.config.grants[0].approval_tools = ['commands_start'];
    fixture.config.command_profiles[0].args = ['--test', 'slow-test.mjs'];
    await fs.writeFile(
      path.join(fixture.root, 'slow-test.mjs'),
      "import {test} from 'node:test';test('synthetic test',async()=>{await new Promise(r=>setTimeout(r,2500));});",
    );
    const finishFile = path.join(directory, 'finish');
    const executable = path.join(directory, 'fake-claude.mjs');
    await fs.writeFile(
      executable,
      `import fs from 'node:fs';
import {createInterface} from 'node:readline';
const emit=v=>console.log(JSON.stringify(v));
createInterface({input:process.stdin}).on('line',line=>{
 const input=JSON.parse(line);
 if(input.type==='control_request'){
  emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});return;
 }
 if(input.type!=='user')return;
 emit({...input,session_id:'synthetic'});
 emit({type:'system',subtype:'init',session_id:'synthetic'});
 emit({type:'stream_event',event:{type:'content_block_start',content_block:{type:'thinking'}}});
 const timer=setInterval(()=>{
  if(!fs.existsSync(${JSON.stringify(finishFile)}))return;clearInterval(timer);
  emit({type:'assistant',message:{content:[{type:'text',text:'Fixture completed'}]}});
  emit({type:'result',subtype:'success',is_error:false,session_id:'synthetic',result:'Fixture completed'});
  // Keep the real finishing phase visible until this one-shot worker exits.
  setTimeout(()=>process.exit(0),700);
 },50);
});`,
    );
    const host = await Host.open(fixture.config);
    await host.listen();
    await fs.mkdir(path.join(fixture.state, 'capabilities'), { recursive: true });
    await fs.writeFile(path.join(fixture.state, 'capabilities/p0-developer.token'), fixture.token, {
      mode: 0o600,
    });
    const backend = new Backend(host, {
      connectionServiceDirectory: path.join(directory, 'no-service'),
    });
    // A bounded synthetic CLI does not depend on unrelated desktop memory pressure.
    backend.sessions.prepareNode = async () =>
      backend.sessions.scheduler.sample('local', {
        received_at: new Date().toISOString(),
        available_bytes: 8 * 1024 ** 3,
        cpu_percent: 0,
      });
    t.after(async () => {
      await backend.close();
      await host.close();
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-session-activity-'));
      await fs.rm(directory, { recursive: true });
    });
    const id = fixture.config.grants[0].session_id;
    backend.sessions.create(
      {
        id,
        project_id: fixture.config.workspace.id,
        grant_id: 'p0-developer',
        node_id: 'local',
        provider: 'claude',
        local_executable: process.execPath,
        local_executable_args: [executable],
        prompt: 'Synthetic status fixture',
        idempotency_key: 'activity-once',
      },
      host,
    );
    const activity = () => {
      const session = backend.sessions.get(id);
      if (session.status === 'failed')
        throw new Error('Synthetic runtime failed: ' + JSON.stringify(session.result));
      return session.runtime.activity;
    };
    await until(activity, (a) => a.phase === 'thinking');
    const command = (await host.invoke(fixture.token, {
      protocol_version: '0.1',
      tool: 'commands_start',
      arguments: { profile_id: 'test', idempotency_key: 'test-once' },
    })) as any;
    await until(activity, (a) => a.phase === 'testing');
    assert.equal(activity().source, 'host');
    assert.equal(activity().tool, 'commands_start');
    assert.equal(hostSessionActivity(host, 'different-grant'), null);
    assert.equal(host.store.pendingApprovals().length,0);
    assert.equal(activity().command_profile, 'test');
    await until(activity, (a) => a.phase === 'waiting_model');
    const file = await host.files.read('arithmetic.mjs');
    const changed = (await host.invoke(fixture.token, {
      protocol_version: '0.1',
      tool: 'changes_apply',
      arguments: {
        files: [
          {
            path: 'arithmetic.mjs',
            expected_hash: file.hash,
            content: 'export const fixtureValue = 1;\n',
          },
        ],
        idempotency_key: 'small-change',
      },
    })) as any;
    assert.equal(changed.data.status, 'succeeded');
    assert.ok(
      backend.sessions
        .events(id, 0, 200)
        .some((e) => e.kind === 'session.activity' && e.payload.phase === 'editing'),
      'A completed short edit must be observable without waiting for the one-second monitor',
    );
    await fs.writeFile(finishFile, 'done');
    await until(activity, (a) => a.phase === 'finishing');
    await until(
      () => backend.sessions.live.has(id),
      (present) => !present,
    );
    assert.equal(activity().phase, 'idle');
    const phases = backend.sessions
      .events(id, 0, 200)
      .filter((e) => e.kind === 'session.activity')
      .map((e) => (e.payload as any).phase);
    let previous = -1;
    assert.equal(phases.includes('waiting_approval'),false,'authorized execution has no manual approval stage');
    for (const phase of [
      'testing',
      'waiting_model',
      'responding',
      'finishing',
    ]) {
      const next = phases.indexOf(phase, previous + 1);
      assert.ok(next > previous, `Missing ordered phase ${phase}: ${phases.join(',')}`);
      previous = next;
    }
  },
);

test('Claude CLI 2.1.347 streaming blocks, system states, tool_progress and native tools map cleanly', () => {
  const claude = (payload: Record<string, unknown>) =>
    nativeSessionActivity('claude', 'stream.event', payload);

  // thinking -> content_block_stop (keeps phase) -> tool_use(changes_apply) -> input_json_delta (keeps editing) -> message_stop (waiting_model)
  let state = { native: activityHint('waiting_model') };
  const push = (payload: Record<string, unknown>) => {
    const hint = claude(payload);
    if (hint) state = advanceNativeActivity(state, hint, payload.type);
    return hint;
  };
  assert.equal(
    push({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } })?.phase,
    'thinking',
  );
  assert.equal(push({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }), undefined);
  assert.equal(state.native.phase, 'thinking', 'content_block_stop must not reset back to waiting_model');
  const startEdit = push({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      content_block: { type: 'tool_use', name: 'mcp__crossnode__changes_apply' },
    },
  });
  assert.deepEqual(startEdit, activityHint('editing', 'native', 'changes_apply'));
  assert.equal(
    push({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"files":[' } },
    }),
    undefined,
  );
  assert.equal(state.native.phase, 'editing');
  assert.equal(state.native.tool, 'changes_apply');
  assert.equal(push({ type: 'stream_event', event: { type: 'message_stop' } })?.phase, 'waiting_model');
  assert.equal(state.native.phase, 'waiting_model');

  // redacted_thinking, signature_delta, citations_delta, text block, server_tool_use, and fallback tools
  assert.equal(
    claude({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'redacted_thinking' } } })?.phase,
    'thinking',
  );
  assert.equal(
    claude({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'sig' } } })?.phase,
    'thinking',
  );
  assert.equal(
    claude({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })?.phase,
    'responding',
  );
  assert.equal(
    claude({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'citations_delta' } } })?.phase,
    'responding',
  );
  assert.deepEqual(
    claude({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'server_tool_use', name: 'web_search' } } }),
    activityHint('searching', 'native', 'web_search'),
  );
  assert.deepEqual(
    claude({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__crossnode__skills_install' } } }),
    activityHint('responding', 'native', 'skills_install'),
  );
  assert.deepEqual(
    claude({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__custom__do_work' } } }),
    activityHint('responding', 'native', 'mcp__custom__do_work'),
  );

  // compaction_delta & system events (thinking_tokens, status compacting/requesting, compact_boundary)
  assert.deepEqual(
    claude({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'compaction_delta' } } }),
    activityHint('compacting_context', 'lifecycle'),
  );
  assert.deepEqual(
    claude({ type: 'system', subtype: 'thinking_tokens' }),
    activityHint('thinking'),
  );
  assert.deepEqual(
    claude({ type: 'system', subtype: 'status', status: 'compacting' }),
    activityHint('compacting_context', 'lifecycle'),
  );
  assert.deepEqual(
    claude({ type: 'system', subtype: 'status', status: 'requesting' }),
    activityHint('waiting_model'),
  );
  assert.deepEqual(
    claude({ type: 'system', subtype: 'compact_boundary' }),
    activityHint('waiting_model'),
  );

  // Main-agent tool_progress heartbeats
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'mcp__crossnode__commands_exec' }),
    activityHint('running_command', 'native', 'commands_exec'),
  );
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'Bash' }),
    activityHint('running_command', 'native', 'Bash'),
  );
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'Write' }),
    activityHint('editing', 'native', 'Write'),
  );
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'mcp__crossnode__browser_action' }),
    activityHint('browsing', 'native', 'browser_action'),
  );
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'Read' }),
    activityHint('reading', 'native', 'Read'),
  );
  assert.deepEqual(
    claude({ type: 'tool_progress', tool_name: 'mcp__third_party__ping' }),
    activityHint('responding', 'native', 'mcp__third_party__ping'),
  );

  // Assistant frames with Claude native tools, server_tool_use, and thinking/redacted_thinking blocks
  const nativeCases: Array<[string, string]> = [
    ['Read', 'reading'],
    ['NotebookRead', 'reading'],
    ['LS', 'reading'],
    ['Glob', 'searching'],
    ['Grep', 'searching'],
    ['ToolSearch', 'searching'],
    ['WebSearch', 'searching'],
    ['WebFetch', 'searching'],
    ['web_search', 'searching'],
    ['web_fetch', 'searching'],
    ['Edit', 'editing'],
    ['Write', 'editing'],
    ['MultiEdit', 'editing'],
    ['NotebookEdit', 'editing'],
    ['Bash', 'running_command'],
    ['PowerShell', 'running_command'],
  ];
  for (const [toolName, expectedPhase] of nativeCases) {
    assert.deepEqual(
      claude({
        type: 'assistant',
        message: { content: [{ type: toolName.startsWith('web_') ? 'server_tool_use' : 'tool_use', name: toolName }] },
      }),
      activityHint(expectedPhase as any, 'native', toolName),
      `Expected ${toolName} -> ${expectedPhase}`,
    );
  }
  assert.deepEqual(
    claude({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__crossnode__changes_apply' }] } }),
    activityHint('waiting_model'),
    'Crossnode approval-gated tools keep waiting_model in assistant toolActivity',
  );
  assert.deepEqual(
    claude({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'PRIVATE' }] } }),
    activityHint('thinking'),
  );
  assert.deepEqual(
    claude({ type: 'assistant', message: { content: [{ type: 'redacted_thinking', data: 'OPAQUE' }] } }),
    activityHint('thinking'),
  );
  assert.deepEqual(
    claude({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] } }),
    activityHint('waiting_model'),
  );
});
