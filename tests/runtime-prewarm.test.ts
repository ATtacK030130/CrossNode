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

test('first input never waits for pending prewarm and late completion is disposed without adoption', async () => {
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
