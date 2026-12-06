import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dshNativeStateSource} from '../packages/agent-host/src/dsh-native-state-source.ts';

function fixture(initial={mode:false,sandbox:'workspace-write',approval:'ask',goal:null as any}, native=true) {
  const saved={...initial};const writes:any[]=[];const events:any[]=[];
  const agent={session:{id:'s'}};
  const services:any={planMode:{get:()=>({active:saved.mode}),set:(_a:any,active:boolean)=>{writes.push(['plan',active]);saved.mode=active;}},
    goals:{get:()=>saved.goal},sandboxPolicy:{resolve:()=>({mode:saved.sandbox})},approval:{overrideOf:()=>saved.approval}};
  const ctx={agents:{get:(id:string)=>id==='s'?agent:undefined},get:(key:string)=>services[key],on:()=>{}};
  const server={query:()=>{},handleRequest:async(method:string,params:any)=>{assert.equal(method,'session/working-directory/get');assert.equal(params.sessionId,'s');return{};}};
  const transport={notify:(method:string,params:any)=>events.push({method,params})};
  const make=new Function('ctx','server','transport','setSandboxMode','setApprovalPolicy',
    `let rootSessionId,mode,permissions;const sessions=new Set(),applied=new Set();${dshNativeStateSource(native)};return{sync:syncNativeControls,snapshot:nativeSnapshot,publish:publishState,policy:()=>permissions,ceiling:()=>nativeCeiling};`);
  const runtime=make(ctx,server,transport,(_s:any,value:string)=>{writes.push(['sandbox',value]);saved.sandbox=value;},(_s:any,value:string)=>{writes.push(['approval',value]);saved.approval=value;});
  return{...runtime,sync:(params:any)=>runtime.sync({...params,ceiling:params.ceiling ?? params.intent.native_controls}),saved,writes,events};
}
const intent={mode:'default',native_controls:{provider:'dsh',permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'ask'}};
test('native command state survives unchanged Host intent and cold restoration',async()=>{
 const f=fixture();await f.sync({sessionId:'s',intent});f.writes.length=0;
 f.saved.mode=true;f.saved.sandbox='danger-full-access';f.saved.approval='never';f.publish('command','c1');
 await f.sync({sessionId:'s',intent,previous:intent});assert.deepEqual(f.writes,[]);
 assert.equal(f.snapshot('s').mode,'plan');assert.equal(f.policy().sandbox_mode,'danger-full-access');
 const cold=fixture(f.saved);await cold.sync({sessionId:'s',intent,previous:intent,source:'restore'});
 assert.deepEqual(cold.writes,[]);assert.equal(cold.events.at(-1).params.source,'restore');
 assert.equal(cold.snapshot('s').native_controls.permission_mode,'danger-full-access');
});
test('a changed Host control intent changes only the requested native controls',async()=>{
 const f=fixture({mode:true,sandbox:'danger-full-access',approval:'never',goal:null});
 const changed={mode:'plan',native_controls:{provider:'dsh',sandbox_mode:'read-only',permission_mode:'read-only',approval_policy:'never'}};
 await f.sync({sessionId:'s',intent:changed,previous:intent});
 assert.deepEqual(f.writes,[['plan',true],['sandbox','read-only'],['approval','never']]);
 assert.deepEqual(f.events.at(-1).params.intent,{...changed,legacy_plan_permissions:false});
});
test('native plan remains independent of permission and restored goal is not rearmed',async()=>{
 const goal={id:'g',phase:'active',activation:'disarmed',objective:'fixture'};
 const f=fixture({mode:false,sandbox:'danger-full-access',approval:'never',goal});
 const changed={...intent,mode:'plan'};await f.sync({sessionId:'s',intent:changed,previous:intent});
 assert.deepEqual(f.writes,[['plan',true]]);assert.equal(f.snapshot('s').goal.activation,'disarmed');
 assert.equal(f.saved.sandbox,'danger-full-access');
});
test('scoped-tools mode can expose plan and goal without mounting native filesystem permissions',async()=>{
 const f=fixture(undefined,false);await f.sync({sessionId:'s',intent:{mode:'plan'}});
 assert.deepEqual(f.writes,[['plan',true]]);assert.equal(f.snapshot('s').native_controls,undefined);
});
test('native control state cannot replace the separately admitted execution ceiling',async()=>{
 const f=fixture({mode:false,sandbox:'danger-full-access',approval:'never',goal:null});
 const ceiling={provider:'dsh',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'};
 await f.sync({sessionId:'s',intent,previous:intent,ceiling});
 assert.equal(f.snapshot('s').native_controls.sandbox_mode,'danger-full-access');
 assert.equal(f.ceiling().sandbox_mode,'read-only');
 assert.equal(f.policy().sandbox_mode,'danger-full-access');
});
test('a Host legacy-plan admission remains read-only even on a newer native runtime and restores on exit',async()=>{
 const f=fixture({mode:false,sandbox:'danger-full-access',approval:'never',goal:null});
 const full={mode:'default',native_controls:{provider:'dsh',sandbox_mode:'danger-full-access',permission_mode:'danger-full-access',approval_policy:'never'}};
 const plan={...full,mode:'plan'};
 await f.sync({sessionId:'s',intent:plan,previous:full,legacyMode:true,ceiling:{...full.native_controls,sandbox_mode:'read-only',permission_mode:'read-only'}});
 assert.equal(f.snapshot('s').native_controls.sandbox_mode,'read-only');
 await f.sync({sessionId:'s',intent:full,previous:plan,legacyMode:true,ceiling:full.native_controls});
 assert.equal(f.snapshot('s').native_controls.sandbox_mode,'danger-full-access');
});
