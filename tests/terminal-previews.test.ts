import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import type {Backend} from '../packages/coordinator/src/backend.ts';
import type {BrowserTaskTarget} from '../packages/coordinator/src/task-browser-contracts.ts';
import {TerminalPreviews} from '../packages/coordinator/src/terminal-previews.ts';

type Scope = {project_id:string;target:BrowserTaskTarget};
type Open = Scope & {terminal_id:string;id:string;url:string};
type Forward = {nodeId:string;port:number;projectId:string;host:string;signal:AbortSignal;localPort:number;closed:boolean;close():Promise<void>};
const scope:Scope = {project_id:'project',target:{kind:'conversation',id:'chat'}};
const request = (extra:Partial<Open> = {}):Open => ({...scope,terminal_id:'terminal',id:'preview',url:'http://localhost:5173/',...extra});
const sameScope = (a:Scope,b:Scope) => a.project_id === b.project_id && a.target.kind === b.target.kind && a.target.id === b.target.id;
function deferred<T>() {
  let resolve!:(value:T|PromiseLike<T>)=>void;
  const promise = new Promise<T>(done => {resolve = done;});
  return {promise,resolve};
}
function rejected(code:string) {return Object.assign(new Error(code),{code});}

function fixture(t:TestContext) {
  const terminals = new Map<string,Scope & {node_id:string}>();
  const connections:{nodeId:string;signal:AbortSignal}[] = [];
  const forwards:Forward[] = [];
  const browsers:{scope:Scope;id:string;url:string;ownerPreview:boolean;native_view?:boolean}[] = [];
  const hooks:{lookup?:()=>Promise<void>;connect?:()=>Promise<void>;forward?:()=>Promise<void>;browser?:()=>Promise<void>;browserError?:Error;hostError?:Error} = {};
  const backend = {
    terminals:{async get(input:Scope & {terminal_id:string}) {
      await hooks.lookup?.();
      const terminal = terminals.get(input.terminal_id);
      if(!terminal || !sameScope(input,terminal)) throw rejected('SCOPE_DENIED');
      return terminal;
    }},
    nodes:{
      async ensureConnected(nodeId:string,signal:AbortSignal) {
        connections.push({nodeId,signal});
        await hooks.connect?.();
      },
      async forwardToRemote(nodeId:string,port:number,options:{project_id:string;host:string;signal:AbortSignal}) {
        await hooks.forward?.();
        const forward:Forward = {nodeId,port,projectId:options.project_id,host:options.host,signal:options.signal,
          localPort:43000+forwards.length,closed:false,async close(){this.closed=true;}};
        forwards.push(forward);
        return forward;
      },
    },
    requireOpen(projectId:string) {if(hooks.hostError)throw hooks.hostError;return {id:projectId};},
    taskBrowsers:{
      assertTarget() {},
      async open(host:{id:string},target:BrowserTaskTarget,input:{id:string;url:string},guard:()=>void,ownerPreview:boolean) {
        await hooks.browser?.();
        guard();
        if(hooks.browserError)throw hooks.browserError;
        const result = {scope:{project_id:host.id,target},...input,ownerPreview};
        browsers.push(result);
        return result;
      },
    },
  };
  const service = new TerminalPreviews(backend as unknown as Backend);
  t.after(()=>service.close());
  const add = (input:Open,nodeId='server') => {terminals.set(input.terminal_id,{project_id:input.project_id,target:input.target,node_id:nodeId});return input;};
  const alive = () => forwards.filter(item=>!item.closed);
  return {service,terminals,connections,forwards,browsers,hooks,add,alive};
}

test('terminal previews open local development URLs directly and normalize wildcard listeners',async t=>{
  const f=fixture(t);
  f.add(request(),'local');
  for(const [url,expected] of [
    ['http://localhost:5173/path?q=one#section','http://localhost:5173/path?q=one#section'],
    ['https://127.0.0.1/page','https://127.0.0.1/page'],
    ['http://0.0.0.0:8080/','http://127.0.0.1:8080/'],
    ['http://[::]:8080/','http://[::1]:8080/'],
    ['http://[::1]:8080/','http://[::1]:8080/'],
  ]) {
    const result=await f.service.open(request({url}));
    assert.equal(result.url,expected);
    assert.equal(f.browsers.at(-1)!.ownerPreview,true);
    assert.deepEqual(f.browsers.at(-1)!.scope,scope);
  }
  assert.equal(f.connections.length,0);
  assert.equal(f.forwards.length,0);
});

test('only opted-in local terminal previews request native presentation',async t=>{
  const f=fixture(t);
  const local=f.add(request(),'local');
  await f.service.open(local);
  await f.service.open({...local,id:'direct',native_view:true});
  const remote=f.add(request({terminal_id:'ssh',id:'forwarded'}),'server');
  await f.service.open({...remote,native_view:true});
  assert.deepEqual(f.browsers.map(tab=>tab.native_view),[undefined,true,undefined]);
});

test('remote preview forwards to the terminal execution node and preserves URL components',async t=>{
  const f=fixture(t);
  const input=f.add(request({url:'http://localhost:3000/app?view=full#panel'}),'actual-agent-server');
  const result=await f.service.open(input);
  assert.deepEqual(f.connections.map(value=>value.nodeId),['actual-agent-server']);
  assert.equal(f.forwards[0].nodeId,'actual-agent-server');
  assert.equal(f.forwards[0].host,'127.0.0.1');
  assert.equal(f.forwards[0].port,3000);
  assert.equal(f.forwards[0].projectId,scope.project_id);
  assert.equal(result.url,'http://127.0.0.1:43000/app?view=full#panel');
  assert.deepEqual(f.browsers[0].scope,scope);
  await f.service.open(input);
  assert.equal(f.forwards.length,1,'the same browser and destination reuse the owned forward');
  const ipv6=f.add(request({terminal_id:'ipv6-terminal',id:'ipv6-browser',url:'https://[::]/secure'}),'ipv6-server');
  const secure=await f.service.open(ipv6);
  assert.equal(f.forwards[1].host,'::1');
  assert.equal(f.forwards[1].port,443);
  assert.equal(secure.url,'https://127.0.0.1:43001/secure');
});

test('preview rejects unrelated terminal scopes and invalid or non-loopback URLs before connecting',async t=>{
  const f=fixture(t);
  f.add(request());
  for(const input of [
    request({project_id:'another-project'}),
    request({target:{kind:'conversation',id:'another-chat'}}),
    request({target:{kind:'team_conversation',id:scope.target.id}}),
    request({terminal_id:'unrelated-terminal'}),
  ]) await assert.rejects(f.service.open(input),{code:'SCOPE_DENIED'});
  for(const url of ['https://example.com/','http://localhost.example.com:3000/','http://192.168.1.10:3000/','http://user:password@localhost:3000/','file:///etc/passwd','javascript:alert(1)']) {
    await assert.rejects(f.service.open(request({url})),{code:'SCOPE_DENIED'});
  }
  for(const url of ['not a URL','http://localhost:65536/','http://localhost:0/']) {
    await assert.rejects(f.service.open(request({url})),{code:'INVALID_REQUEST'});
  }
  assert.equal(f.connections.length,0);
  assert.equal(f.forwards.length,0);
  assert.equal(f.browsers.length,0);
});

test('browser or project-open failure closes the newly allocated remote forward',async t=>{
  const f=fixture(t);
  const input=f.add(request());
  f.hooks.browserError=rejected('BROWSER_FAILED');
  await assert.rejects(f.service.open(input),{code:'BROWSER_FAILED'});
  assert.equal(f.alive().length,0);
  assert.equal(f.forwards[0].signal.aborted,true);
  f.hooks.browserError=undefined;
  f.hooks.hostError=rejected('PROJECT_CLOSED');
  await assert.rejects(f.service.open(input),{code:'PROJECT_CLOSED'});
  assert.equal(f.alive().length,0);
  f.hooks.hostError=undefined;
  await f.service.open(input);
  assert.equal(f.alive().length,1,'failed preview must be retryable without a stale closed forward');
});

test('connection and forwarding failures remain retryable without leaked browser or forward state',async t=>{
  const f=fixture(t);
  const input=f.add(request());
  f.hooks.connect=async()=>{throw rejected('NODE_UNREACHABLE');};
  await assert.rejects(f.service.open(input),{code:'NODE_UNREACHABLE'});
  assert.equal(f.forwards.length,0);
  f.hooks.connect=undefined;
  f.hooks.forward=async()=>{throw rejected('FORWARD_FAILED');};
  await assert.rejects(f.service.open(input),{code:'FORWARD_FAILED'});
  assert.equal(f.alive().length,0);
  assert.equal(f.browsers.length,0);
  f.hooks.forward=undefined;
  await f.service.open(input);
  assert.equal(f.alive().length,1);
  assert.equal(f.browsers.length,1);
});

test('browser and conversation closure clean only forwards in the exact project and target scope',async t=>{
  const f=fixture(t);
  const a=f.add(request({terminal_id:'a',id:'shared-browser'}));
  const b=f.add(request({terminal_id:'b',id:'shared-browser',project_id:'other-project'}));
  const c=f.add(request({terminal_id:'c',id:'other-browser'}));
  const d=f.add(request({terminal_id:'d',id:'team-browser',target:{kind:'team_conversation',id:'chat'}}));
  const e=f.add(request({terminal_id:'e',id:'other-chat-browser',target:{kind:'conversation',id:'other-chat'}}));
  for(const input of [a,b,c,d,e])await f.service.open(input);
  await f.service.closeBrowser('project','shared-browser');
  assert.deepEqual(f.forwards.map(value=>value.closed),[true,false,false,false,false]);
  await f.service.closeTarget(scope);
  assert.deepEqual(f.forwards.map(value=>value.closed),[true,false,true,false,false]);
  await f.service.closeProject('project');
  assert.deepEqual(f.forwards.map(value=>value.closed),[true,false,true,true,true]);
  assert.equal(f.alive()[0].projectId,'other-project');
});

test('terminal, node and service closure release their forwards without closing unrelated nodes',async t=>{
  const f=fixture(t);
  const a=f.add(request({terminal_id:'a',id:'a-preview'}),'one');
  const b=f.add(request({terminal_id:'b',id:'b-preview'}),'two');
  const c=f.add(request({terminal_id:'c',id:'c-preview',project_id:'other-project'}),'one');
  for(const input of [a,b,c])await f.service.open(input);
  await f.service.closeTerminal('a');
  assert.deepEqual(f.forwards.map(value=>value.closed),[true,false,false]);
  await f.service.closeNode('one');
  assert.deepEqual(f.forwards.map(value=>value.closed),[true,false,true]);
  await f.service.close();
  assert.equal(f.alive().length,0);
  await assert.rejects(f.service.open(b),{code:'BUSY'});
});

test('cancellation during remote forwarding closes even a late successful connection',async t=>{
  const f=fixture(t);
  const input=f.add(request());
  const started=deferred<void>(),finish=deferred<void>();
  f.hooks.forward=async()=>{started.resolve();await finish.promise;};
  const outcome=assert.rejects(f.service.open(input),{code:'CANCELLED'});
  await started.promise;
  const closing=f.service.closeTarget(scope);
  assert.equal(f.connections[0].signal.aborted,true);
  finish.resolve();
  await Promise.all([outcome,closing]);
  assert.equal(f.forwards.length,1);
  assert.equal(f.alive().length,0);
  assert.equal(f.browsers.length,0);
});

test('browser closure during browser startup prevents a late browser commit and releases its tunnel',async t=>{
  const f=fixture(t);
  const input=f.add(request());
  const started=deferred<void>(),finish=deferred<void>();
  f.hooks.browser=async()=>{started.resolve();await finish.promise;};
  const outcome=assert.rejects(f.service.open(input),{code:'CANCELLED'});
  await started.promise;
  await f.service.closeBrowser(input.project_id,input.id);
  finish.resolve();
  await outcome;
  assert.equal(f.alive().length,0);
  assert.equal(f.browsers.length,0);
});

test('a cancelled old preview cannot close the new forward opened with the same identifiers',async t=>{
  const f=fixture(t);
  const input=f.add(request());
  const started=deferred<void>(),finish=deferred<void>();
  let attempts=0;
  f.hooks.forward=async()=>{if(attempts++===0){started.resolve();await finish.promise;}};
  const oldOutcome=assert.rejects(f.service.open(input),{code:'CANCELLED'});
  await started.promise;
  const closing=f.service.closeBrowser(input.project_id,input.id);
  const replacement=await f.service.open(input);
  assert.equal(f.alive().length,1);
  const current=f.alive()[0];
  assert.equal(replacement.url,`http://127.0.0.1:${current.localPort}/`);
  finish.resolve();
  await Promise.all([oldOutcome,closing]);
  assert.deepEqual(f.alive(),[current]);
  assert.equal(f.browsers.length,1);
});

test('closure while terminal lookup is pending cannot leave a later forward behind',async t=>{
  const methods:{name:string;close:(service:TerminalPreviews)=>Promise<void>}[] = [
    {name:'conversation',close:service=>service.closeTarget(scope)},
    {name:'browser',close:service=>service.closeBrowser(scope.project_id,'preview')},
    {name:'terminal',close:service=>service.closeTerminal('terminal')},
    {name:'project',close:service=>service.closeProject(scope.project_id)},
    {name:'node before lookup resolves',close:service=>service.closeNode('server')},
    {name:'whole service',close:service=>service.close()},
  ];
  for(const method of methods)await t.test(method.name,async sub=>{
    const f=fixture(sub);
    const input=f.add(request());
    const started=deferred<void>(),finish=deferred<void>();
    f.hooks.lookup=async()=>{started.resolve();await finish.promise;};
    const outcome=assert.rejects(f.service.open(input),{code:'CANCELLED'});
    await started.promise;
    await method.close(f.service);
    finish.resolve();
    await outcome;
    assert.equal(f.alive().length,0);
    assert.equal(f.browsers.length,0);
  });
});

test('R3: shared child forward stays alive after parent closes and closes when last holder or terminal closes',async t=>{
  const f=fixture(t);
  const input=f.add(request({id:'parent-tab'}));
  await f.service.open(input);
  assert.equal(f.service.hasActiveForward('project','parent-tab'),true);
  assert.equal(f.service.hasActiveForward('project','child-tab'),false);
  assert.equal(f.service.retainForChildBrowser('project','parent-tab','child-tab',{target:scope.target,terminalId:'terminal'}),true);
  assert.equal(f.service.hasActiveForward('project','child-tab'),true);
  // Closing parent keeps forward alive for child
  await f.service.closeBrowser('project','parent-tab');
  assert.equal(f.alive().length,1);
  assert.equal(f.service.hasActiveForward('project','parent-tab'),false);
  assert.equal(f.service.hasActiveForward('project','child-tab'),true);
  // Grandchild can inherit from surviving child
  assert.equal(f.service.retainForChildBrowser('project','child-tab','grandchild-tab',{target:scope.target,terminalId:'terminal'}),true);
  await f.service.closeBrowser('project','child-tab');
  assert.equal(f.alive().length,1);
  await f.service.closeBrowser('project','grandchild-tab');
  assert.equal(f.alive().length,0,'tunnel closes once last holder leaves');
  // Cannot retain after forward has closed
  assert.equal(f.service.retainForChildBrowser('project','grandchild-tab','late-child'),false);
});
