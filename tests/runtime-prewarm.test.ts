import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimePrewarmSlot, runtimePrewarmInputSchema, runtimePrewarmIdentity, canFallbackClaudePrewarm } from '../packages/agent-host/src/runtime-prewarm.ts';
import type { PreparedRuntime, RuntimePrewarmState } from '../packages/agent-host/src/runtime-prewarm.ts';

const tick = () => delay(0);
test('safe automatic expiry defers busy initialization without aborting and closes once idle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  let resolve!: (value: PreparedRuntime<string>) => void, signal!: AbortSignal, idle = false, closes = 0;
  const states: string[] = [];
  const slot = new RuntimePrewarmSlot({ expiresAt: Date.now() + 20, signal: new AbortController().signal,
    tryExpire: () => idle, state: (state, reason) => states.push(state + ':' + reason),
    prepare: input => { signal = input; return new Promise<PreparedRuntime<string>>(done => { resolve = done; }); } });
  t.mock.timers.tick(25);
  assert.equal(signal.aborted, false); assert.equal(closes, 0);
  resolve({ identity: 'same', value: 'runtime', close: async () => { closes++; } });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.equal(signal.aborted, false); assert.equal(closes, 0);
  idle = true; t.mock.timers.tick(1000);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(signal.aborted, true); assert.equal(closes, 1);
  assert.ok(states.includes('discarded:expired'));
  await slot.close(); assert.equal(closes, 1);
});

test('explicit close still cancels a safely deferred expiry and retires its owned resource', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  let closes = 0;
  const slot = new RuntimePrewarmSlot({ expiresAt: Date.now() + 20, signal: new AbortController().signal,
    tryExpire: () => false, prepare: async () => ({ identity: 'same', value: 'runtime', close: async () => { closes++; } }) });
  await Promise.resolve(); t.mock.timers.tick(25);
  assert.equal(closes, 0);
  await slot.close(); assert.equal(closes, 1);
});
test('cold fallback requires preclaim proof; no-yield after SessionStart is not safe to replay', () => {
  const refusal = {code:'CLAUDE_SDK_PRECLAIM_REJECTED',prewarm_refusal:{reason:'project_settings_not_claimable',claimed:false,input_yielded:false}};
  assert.equal(canFallbackClaudePrewarm(refusal,false),true);
  assert.equal(canFallbackClaudePrewarm(refusal,true),false);
  let hookSideEffects=1;
  const afterHooks={code:'CLAUDE_SDK_PRECLAIM_REJECTED',prewarm_refusal:{reason:'settings_not_applied',claimed:true,input_yielded:false}};
  if (canFallbackClaudePrewarm(afterHooks,false)) hookSideEffects++;
  assert.equal(hookSideEffects,1,'a cold start must not repeat an already executed SessionStart hook');
  for(const reason of ['option_not_applied','settings_not_applied','claim_failed','spare_exited'])
    assert.equal(canFallbackClaudePrewarm({...refusal,prewarm_refusal:{...refusal.prewarm_refusal,reason}},false),false);
  assert.equal(canFallbackClaudePrewarm(new Error('project_settings_not_claimable'),false),false);
});
test('a parked resource is single-use and claimed ownership is not closed by slot shutdown', async () => {
  let closed = 0;
  const value = {key:'isolated-context'};
  const states: RuntimePrewarmState[] = [];
  const slot = new RuntimePrewarmSlot({expiresAt:Date.now()+1000,signal:new AbortController().signal,
    prepare:async()=>({identity:'same',value,close:async()=>{closed++;}}),state:s=>states.push(s)});
  await tick();
  const winners = await Promise.all([Promise.resolve().then(()=>slot.take('same')),Promise.resolve().then(()=>slot.take('same'))]);
  assert.deepEqual(winners,[value,undefined]);
  await slot.close();
  assert.equal(closed,0);
  assert.deepEqual(states,['preparing','ready','claimed']);
});

test('immediate take opts out of waiting and disposes late completion', async () => {
  let resolve!: (v:PreparedRuntime<string>)=>void;
  let signal!:AbortSignal;
  let closed = 0;
  const misses:string[]=[];
  const slot=new RuntimePrewarmSlot({expiresAt:Date.now()+1000,signal:new AbortController().signal,
    state:(_state,reason)=>{if(reason)misses.push(reason);},
    prepare:s=>{signal=s;return new Promise<PreparedRuntime<string>>(r=>{resolve=r;});}});
  assert.equal(slot.take('same'),undefined);
  assert.deepEqual(misses,['not_ready']);
  assert.equal(signal.aborted,true);
  resolve({identity:'same',value:'late',close:async()=>{closed++;}});
  await slot.close();
  assert.equal(closed,1);
  assert.equal(slot.take('same'),undefined);
});

function pendingSlot() {
  let finish!: (value: PreparedRuntime<string>) => void;
  let preparing!: AbortSignal;
  let closed = 0;
  const turn = new AbortController();
  const slot = new RuntimePrewarmSlot<string>({expiresAt:Date.now()+30000,signal:new AbortController().signal,
    prepare: (signal, identify) => {
      preparing = signal;
      identify('startup');
      return new Promise(resolve => { finish = resolve; });
    },
  });
  return {slot, turn, preparing, closed:()=>closed,
    finish:()=>finish({identity:'final',value:'runtime',close:async()=>{closed++;}}),
    join:(startupIdentity='startup', identity='final')=>slot.handoff(async()=>({startupIdentity,identity}),turn.signal)};
}

test('pending handoff checks the final identity, accepts startup refresh and transfers once', async () => {
  const f = pendingSlot();
  let reads = 0;
  const first = f.slot.handoff(async()=>({ startupIdentity:'startup', identity:++reads===1?'old':'final' }),f.turn.signal);
  assert.equal(await f.join(),undefined);
  f.finish();
  assert.equal(await first,'runtime');
  assert.equal(reads,2);
  await f.slot.close();
  assert.equal(f.closed(),0);
});

test('a ready handoff reads identity just once; changed identity during a wait prevents adoption', async () => {
  const ready = pendingSlot();
  ready.finish(); await tick();
  let reads = 0;
  assert.equal(await ready.slot.handoff(async()=>{reads++;return {startupIdentity:'startup',identity:'final'};},ready.turn.signal),'runtime');
  assert.equal(reads,1);
  await ready.slot.close();
  const stale = pendingSlot();
  const joined = stale.join('startup','changed');
  await tick(); stale.finish();
  assert.equal(await joined,undefined);
  await stale.slot.close();
  assert.equal(stale.closed(),1);
});

test('durable shutdown wakes a waiting turn but drains late preparation before releasing ownership', async () => {
  const f = pendingSlot();
  const joined = f.join();
  await tick();
  let released = false;
  const drain = f.slot.close({drainPreparation:true}).then(()=>{released=true;});
  assert.equal(await joined,undefined);
  assert.equal(released,false);
  f.finish();
  await drain;
  assert.equal(f.closed(),1);
});

for (const reason of ['mismatch','abort','timeout','discard','shutdown'] as const) {
  test(`pending handoff: ${reason} wakes the sender even if preparation ignores abort`,{timeout:2000},async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const f = pendingSlot();
    const joined = f.join(reason==='mismatch'?'other':'startup');
    await new Promise(resolve=>setImmediate(resolve));
    if (reason==='abort') f.turn.abort();
    if (reason==='discard') f.slot.discard();
    if (reason==='timeout') t.mock.timers.tick(1000);
    if (reason==='shutdown') await f.slot.close();
    if (reason==='abort') await assert.rejects(joined,{name:'AbortError'});
    else assert.equal(await joined,undefined);
    assert.ok(f.preparing.aborted);
    f.finish(); await new Promise(resolve=>setImmediate(resolve));
    await f.slot.close();
    assert.equal(f.closed(),1);
  });
}

test('stale configuration is disposed and cannot be reclaimed with an old identity', async () => {
  let closed=0;
  const misses:string[]=[];
  const slot=new RuntimePrewarmSlot({expiresAt:Date.now()+1000,signal:new AbortController().signal,
    state:(_state,reason)=>{if(reason)misses.push(reason);},
    prepare:async()=>({identity:'account-A',value:'A',close:async()=>{closed++;}})});
  await tick();
  assert.equal(slot.take('account-B'),undefined);
  assert.equal(slot.take('account-A'),undefined);
  await slot.close();assert.equal(closed,1);
  assert.deepEqual(misses,['configuration_changed']);
});

test('expiry closes a parked process; already-expired bootstraps create nothing', async () => {
  let closed=0, prepared=0;
  const prepare=async()=>{prepared++;return{identity:'same',value:'A',close:async()=>{closed++;}};};
  const expired=new RuntimePrewarmSlot({expiresAt:Date.now()-1,signal:new AbortController().signal,prepare});
  await expired.close();assert.equal(prepared,0);
  const slot=new RuntimePrewarmSlot({expiresAt:Date.now()+25,signal:new AbortController().signal,prepare});
  await delay(50);await slot.close();assert.equal(prepared,1);assert.equal(closed,1);
  assert.equal(slot.take('same'),undefined);
});

test('preparation failure becomes a cache miss and late disposal failure is observable', async () => {
  const states:RuntimePrewarmState[]=[];
  const failed=new RuntimePrewarmSlot({expiresAt:Date.now()+1000,signal:new AbortController().signal,
    prepare:async()=>{throw Error('unsupported CLI');},state:s=>states.push(s)});
  await failed.close();assert.equal(failed.take('same'),undefined);
  assert(!states.includes('ready'));
  const slot=new RuntimePrewarmSlot({expiresAt:Date.now()+1000,signal:new AbortController().signal,
    prepare:async()=>({identity:'same',value:'A',close:async()=>{throw Error('owned cleanup failed');}})});
  await tick();
  await assert.rejects(slot.close(),/owned cleanup failed/);
});

test('bootstrap input cannot carry a prompt, resume, fork or a compatibility permission surface', () => {
  const input={provider:'claude',executable:'claude',mcp_config:path.resolve('synthetic.json'),native_controls:{provider:'claude',permission_mode:'default'}};
  assert(runtimePrewarmInputSchema.safeParse(input).success);
  for(const field of ['prompt','resume','fork'])assert(!runtimePrewarmInputSchema.safeParse({...input,[field]:'must-not-run'}).success);
  assert(!runtimePrewarmInputSchema.safeParse({...input,native_controls:{provider:'claude',permission_mode:'crossnode_read_only'}}).success);
});

test('identity ignores only the changing gate endpoint and detects permission, MCP and project changes', async () => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-prewarm-identity-'));
  try {
    const config=path.join(directory,'config');await fs.mkdir(config);
    const project=path.join(directory,'project');await fs.mkdir(project);
    const mcp=path.join(directory,'mcp.json');
    const write=async(endpoint:string,extra='same')=>fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['bridge.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:endpoint,CROSSNODE_GATE_WAIT:'1',CROSSNODE_TOOL_CATALOG_SIGNAL:endpoint+'.catalog-signal',OTHER:extra}}}}));
    await write('no-grant');
    const input=runtimePrewarmInputSchema.parse({provider:'claude',executable:process.execPath,mcp_config:mcp,
      native_cwd:project,native_controls:{provider:'claude',permission_mode:'default'},
      runtime:{native_config:{kind:'claude',config_dir:config}}});
    const first=(await runtimePrewarmIdentity(input)).identity;
    await write('admitted-turn-capability');assert.equal((await runtimePrewarmIdentity(input)).identity,first);
    assert.notEqual((await runtimePrewarmIdentity({...input,native_controls:{provider:'claude',permission_mode:'plan'}})).identity,first);
    await write('admitted-turn-capability','different');assert.notEqual((await runtimePrewarmIdentity(input)).identity,first);
    await write('no-grant');await fs.mkdir(path.join(project,'.claude'));
    await fs.writeFile(path.join(project,'.claude/settings.json'),JSON.stringify({permissions:{defaultMode:'plan'}}));
    assert.notEqual((await runtimePrewarmIdentity(input)).identity,first);
  } finally {await fs.rm(directory,{recursive:true,force:true});}
});

test('non-Claude prewarm inputs (codex, antigravity, grok, minimax) omit MCP template and preserve identity across model/effort changes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-prewarm-multi-'));
  try {
    const grokHome = path.join(directory, 'grok-home');
    await fs.mkdir(grokHome);
    const authFile = path.join(grokHome, 'auth.json');
    await fs.writeFile(authFile, '{"token":"v1"}\n', 'utf8');

    for (const provider of ['codex', 'antigravity', 'grok', 'minimax','zcode'] as const) {
      const parsed = runtimePrewarmInputSchema.safeParse({
        provider,
        executable: process.execPath,
        native_cwd: directory,
      });
      assert.equal(parsed.success, true, `${provider} should parse without mcp_config or native_controls`);
      assert.equal(
        runtimePrewarmInputSchema.safeParse({
          provider,
          executable: process.execPath,
          native_controls: { provider: 'claude', permission_mode: 'default' },
        }).success,
        false,
        `${provider} must reject mismatched native_controls.provider`,
      );
      for (const forbidden of ['prompt', 'resume', 'fork']) {
        assert.equal(
          runtimePrewarmInputSchema.safeParse({ provider, executable: process.execPath, [forbidden]: 'x' }).success,
          false,
        );
      }
    }

    const grokBase = runtimePrewarmInputSchema.parse({
      provider: 'grok',
      executable: process.execPath,
      native_cwd: directory,
      model: 'grok-4.7',
      native_controls: { provider: 'grok', permission_mode: 'auto' },
      runtime: {
        reasoning_effort: 'medium',
        native_config: { kind: 'grok', grok_home: grokHome },
      },
    });
    const first = await runtimePrewarmIdentity(grokBase);
    assert.equal(first.scope, null);

    // Changing model or reasoning_effort before send must NOT invalidate a parked non-Claude prewarm.
    const differentInference = await runtimePrewarmIdentity({
      ...grokBase,
      model: 'composer-2.5',
      runtime: { ...grokBase.runtime!, reasoning_effort: 'high' },
    });
    assert.equal(differentInference.identity, first.identity);

    // Changing permission_mode MUST invalidate.
    const differentMode = await runtimePrewarmIdentity({
      ...grokBase,
      native_controls: { provider: 'grok', permission_mode: 'full_access' },
    });
    assert.notEqual(differentMode.identity, first.identity);

    // Real auth.json rewrite MUST invalidate.
    await new Promise(resolve => setTimeout(resolve, 25));
    await fs.writeFile(authFile, '{"token":"v2-rotated"}\n', 'utf8');
    const rotated = await runtimePrewarmIdentity(grokBase);
    assert.notEqual(rotated.identity, first.identity);

    // MiniMax: preserves identity across model/effort changes, invalidates when Windows .cmd sibling `current` switches release.
    const minimaxBin = path.join(directory, 'minimax-bin');
    const minimaxData = path.join(directory, 'minimax-data');
    await fs.mkdir(minimaxBin);
    await fs.mkdir(minimaxData);
    const mcodeCmd = path.join(minimaxBin, 'mcode.cmd');
    const currentFile = path.join(minimaxBin, 'current');
    await fs.writeFile(mcodeCmd, '@echo off\n', 'utf8');
    await fs.writeFile(currentFile, '0.8.5\n', 'utf8');
    await fs.writeFile(path.join(minimaxData, 'config.yaml'), 'region: cn\n', 'utf8');

    const minimaxBase = runtimePrewarmInputSchema.parse({
      provider: 'minimax',
      executable: mcodeCmd,
      native_cwd: directory,
      model: 'MiniMax-M2.5',
      runtime: {
        reasoning_effort: 'medium',
        native_config: { kind: 'minimax', data_dir: minimaxData, profile: 'default' },
      },
    });
    const mmFirst = await runtimePrewarmIdentity(minimaxBase);
    assert.equal(mmFirst.scope, null);
    const mmDifferentInference = await runtimePrewarmIdentity({
      ...minimaxBase,
      model: 'MiniMax-M2.5-Highspeed',
      runtime: { ...minimaxBase.runtime!, reasoning_effort: 'high' },
    });
    assert.equal(mmDifferentInference.identity, mmFirst.identity);

    await new Promise(resolve => setTimeout(resolve, 25));
    await fs.writeFile(currentFile, '0.8.6-next\n', 'utf8');
    const mmUpgraded = await runtimePrewarmIdentity(minimaxBase);
    assert.notEqual(mmUpgraded.identity, mmFirst.identity);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
