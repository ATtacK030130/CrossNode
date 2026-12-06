import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {chromium} from 'playwright-core';
import {Browsers,browserOpenFailureMessage} from '../packages/coordinator/src/browsers.ts';
import {BrowserOpenTiming} from '../packages/coordinator/src/browser-open-timing.ts';
import {PublicBrowserProxy} from '../packages/coordinator/src/browser-network.ts';
import {Artifacts} from '../packages/coordinator/src/artifacts.ts';
import {publicError} from '../packages/contracts/src/index.ts';
import {BROWSER_CLEANUP_UNCONFIRMED} from '../packages/contracts/src/browser-recovery.ts';
import type {Host} from '../packages/p0-host/src/host.ts';

for(const [name,error,expected] of [
  ['navigation timeout',Object.assign(new Error('secret URL https://x.invalid/?token=secret Timeout 5000ms exceeded'),{name:'TimeoutError'}),'Page navigation failed: Timed out'],
  ['DNS',new Error('net::ERR_NAME_NOT_RESOLVED at https://private.invalid/?token=secret'),'Name resolution failed'],
  ['connection reset',new Error('net::ERR_CONNECTION_RESET secret'),'Connection was reset'],
  ['proxy failure',new Error('net::ERR_TUNNEL_CONNECTION_FAILED secret'),'Proxy connection failed'],
  ['certificate',new Error('net::ERR_CERT_AUTHORITY_INVALID secret'),'Secure connection failed'],
  ['unknown',new Error('C:\\Users\\private\\token=secret'),'The browser reported an error'],
] as const)test('safe startup failure: '+name,()=>{
  const message=browserOpenFailureMessage('navigation',error);
  assert.ok(message.includes(expected));assert.doesNotMatch(message,/secret|private|https:|C:\\/);
  assert.match(message,/external effects remain unconfirmed/);
});

test('safe network diagnosis retains recognised proxy evidence without copying its message',()=>{
  const error=new Error('browser returned secret URL');
  const dns=browserOpenFailureMessage('navigation',error,{code:'BROWSER_PROXY_DNS_UNSUPPORTED',message:'secret'} as any,'public_web');
  assert.match(dns,/synthetic DNS/);assert.doesNotMatch(dns,/secret/);
  assert.match(browserOpenFailureMessage('navigation',error,{code:'SCOPE_DENIED'},'public_web'),/local, private or reserved/);
  assert.match(browserOpenFailureMessage('navigation',error,{code:'BROWSER_NETWORK_UNAVAILABLE'},'service'),/development service/);
  assert.doesNotMatch(browserOpenFailureMessage('snapshot',error,{code:'secret-injected'}),/secret/);
});

for(const phase of ['navigation','snapshot'] as const)test('failed '+phase+' retains uncertain effect while releasing browser and interaction',async t=>{
  const db=new DatabaseSync(':memory:'), browsers=new Browsers(new Artifacts(db),db);
  const host={closed:false,config:{workspace:{id:'owner'},node_id:'local'},shutdownHooks:new Set()} as unknown as Host;
  let closed=0,networkClosed=0,goto=0;
  const page=Object.assign(new EventEmitter(),{setDefaultTimeout(){},setDefaultNavigationTimeout(){},
    title:async()=>'',goto:async()=>{goto++;if(phase==='navigation')throw Object.assign(new Error('Timeout 5000ms exceeded secret'),{name:'TimeoutError'});}});
  const context=Object.assign(new EventEmitter(),{route:async()=>{},routeWebSocket:async()=>{},newPage:async()=>page});
  const browser=Object.assign(new EventEmitter(),{newContext:async()=>context,close:async()=>{closed++;}});
  t.mock.method(PublicBrowserProxy,'openService',async()=>({resolve:async()=>{},settings:()=>({server:'http://127.0.0.1:9'}),failure:()=>undefined,close:async()=>{networkClosed++;}} as any));
  t.mock.method(chromium,'launch',async()=>browser as any);
  const snapshotMock=phase==='snapshot'?t.mock.method(browsers,'snapshot',async()=>{throw new Error('secret snapshot URL');}):undefined;
  try{
    await assert.rejects(browsers.create(host,{id:'browser',url:'http://127.0.0.1:18080/',channel:'msedge',width:400,height:400}),error=>{
      const p=publicError(error);assert.equal(p.code,'BROWSER_EFFECT_UNKNOWN');
      assert.match(p.message,phase==='navigation'?/^Page navigation failed: Timed out/:/^Initial page snapshot failed:/);
      assert.doesNotMatch(p.message,/secret|18080/);return true;
    });
    assert.equal(goto,1);assert.equal(closed,1);assert.equal(networkClosed,1);assert.equal(browsers.live.size,0);
    assert.equal(page.listenerCount('domcontentloaded'),0,'owned live interaction listeners are removed');
    assert.equal(page.listenerCount('framenavigated'),1,'only the ordinary catalogue listener remains');
    assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('browser')!.status,'failed');
    snapshotMock?.mock.restore();
    await assert.rejects(browsers.snapshot(host,'browser'),{code:'NOT_FOUND',message:'This project browser failed to open and has been closed.'});
    await assert.rejects(browsers.snapshot({config:{workspace:{id:'foreign'}}} as Host,'browser'),{code:'NOT_FOUND',message:'Browser is not owned by this project.'});
  }finally{await browsers.closeAll();db.close();}
});

test('failed browser cleanup cannot turn a navigation with unknown effects into a definite failure',async t=>{
  const db=new DatabaseSync(':memory:'),browsers=new Browsers(new Artifacts(db),db);
  const host={closed:false,config:{workspace:{id:'owner'},node_id:'local'},shutdownHooks:new Set()} as unknown as Host;
  const page=Object.assign(new EventEmitter(),{setDefaultTimeout(){},setDefaultNavigationTimeout(){},title:async()=>'',goto:async()=>{throw new Error('net::ERR_CONNECTION_RESET secret');}});
  const context=Object.assign(new EventEmitter(),{route:async()=>{},routeWebSocket:async()=>{},newPage:async()=>page});
  const browser=Object.assign(new EventEmitter(),{newContext:async()=>context,close:async()=>{throw new Error('private cleanup path');}});
  t.mock.method(PublicBrowserProxy,'openService',async()=>({resolve:async()=>{},settings:()=>({server:'http://127.0.0.1:9'}),failure:()=>undefined,close:async()=>{}} as any));
  t.mock.method(chromium,'launch',async()=>browser as any);
  try{
    await assert.rejects(browsers.create(host,{id:'browser',url:'http://127.0.0.1:18080/',channel:'msedge',width:400,height:400}),error=>{
      const p=publicError(error);assert.equal(p.code,'BROWSER_EFFECT_UNKNOWN');assert.ok(p.message.endsWith(BROWSER_CLEANUP_UNCONFIRMED));
      assert.doesNotMatch(p.message,/secret|private/);return true;
    });
    await assert.rejects(browsers.closeAll(),/Owned browser cleanup failed/);
  }finally{db.close();}
});

test('cancel during navigation closes the existing interaction and browser once, preserving unknown effects',async t=>{
  const db=new DatabaseSync(':memory:'),browsers=new Browsers(new Artifacts(db),db);
  const host={closed:false,config:{workspace:{id:'owner'},node_id:'local'},shutdownHooks:new Set()} as unknown as Host;
  let closeCount=0,atNavigation!:()=>void,rejectNavigation!:(error:Error)=>void;
  const entered=new Promise<void>(resolve=>{atNavigation=resolve;});
  const page=Object.assign(new EventEmitter(),{setDefaultTimeout(){},setDefaultNavigationTimeout(){},title:async()=>'',
    goto:()=>{atNavigation();return new Promise((_resolve,reject)=>{rejectNavigation=reject;});}});
  const context=Object.assign(new EventEmitter(),{route:async()=>{},routeWebSocket:async()=>{},newPage:async()=>page});
  const browser=Object.assign(new EventEmitter(),{newContext:async()=>context,close:async()=>{closeCount++;rejectNavigation(new Error('Target page, context or browser has been closed'));}});
  t.mock.method(PublicBrowserProxy,'openService',async()=>({resolve:async()=>{},settings:()=>({server:'http://127.0.0.1:9'}),failure:()=>undefined,close:async()=>{}} as any));
  t.mock.method(chromium,'launch',async()=>browser as any);
  const abort=new AbortController();
  try{
    const pending=browsers.create(host,{id:'browser',url:'http://127.0.0.1:18080/',channel:'msedge',width:400,height:400},abort.signal);
    const rejected=assert.rejects(pending,{code:'BROWSER_EFFECT_UNKNOWN'});
    await entered;abort.abort();await rejected;
    assert.equal(closeCount,1);assert.equal(browsers.live.size,0);assert.equal(page.listenerCount('domcontentloaded'),0);
    assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('browser')!.status,'failed');
  }finally{abort.abort();await browsers.closeAll();db.close();}
});

test('initial_snapshot=false skips initial snapshot while keeping running status and navigation failure semantics',async t=>{
  const db=new DatabaseSync(':memory:'),browsers=new Browsers(new Artifacts(db),db);
  const host={closed:false,config:{workspace:{id:'owner'},node_id:'local'},shutdownHooks:new Set()} as unknown as Host;
  let snapshotCalls=0;
  const snapshotMock=t.mock.method(browsers,'snapshot',async()=>{snapshotCalls++;throw new Error('must not be called');});
  const makeFixture=(failNav:boolean)=>{
    const page=Object.assign(new EventEmitter(),{
      setDefaultTimeout(){},setDefaultNavigationTimeout(){},
      viewportSize:()=>({width:400,height:400}),
      url:()=>'http://127.0.0.1:18080/page.html',
      title:async()=>'Fast page',
      goto:async()=>{if(failNav)throw Object.assign(new Error('Timeout 5000ms exceeded'),{name:'TimeoutError'});},
    });
    const context=Object.assign(new EventEmitter(),{route:async()=>{},routeWebSocket:async()=>{},newPage:async()=>page});
    const browser=Object.assign(new EventEmitter(),{newContext:async()=>context,close:async()=>{}});
    return browser;
  };
  let failNext=false;
  t.mock.method(PublicBrowserProxy,'openService',async()=>({resolve:async()=>{},settings:()=>({server:'http://127.0.0.1:9'}),failure:()=>undefined,close:async()=>{}} as any));
  t.mock.method(chromium,'launch',async()=>makeFixture(failNext) as any);
  try{
    const timing=new BrowserOpenTiming();
    const state=await browsers.create(host,{id:'no-snap-ok',url:'http://127.0.0.1:18080/page.html',channel:'msedge',width:400,height:400,initial_snapshot:false,timing});
    assert.equal(snapshotCalls,0,'initial_snapshot=false must skip snapshot');
    assert.equal(state.browser_id,'no-snap-ok');
    assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('no-snap-ok')!.status,'running');
    const report=timing.finish();
    assert.equal('snapshot' in report.stages,false,'timing report must omit snapshot stage');
    const timingEvent=browsers.events(host,'no-snap-ok',0).events.find(e=>e.kind==='browser.open_timing');
    assert.ok(timingEvent);
    assert.equal('snapshot' in (timingEvent.data as any).stages,false);

    failNext=true;
    await assert.rejects(
      browsers.create(host,{id:'no-snap-nav-fail',url:'http://127.0.0.1:18080/page.html',channel:'msedge',width:400,height:400,initial_snapshot:false}),
      error=>{
        const p=publicError(error);
        assert.equal(p.code,'BROWSER_EFFECT_UNKNOWN');
        assert.match(p.message,/^Page navigation failed: Timed out/);
        return true;
      },
    );
    assert.equal(snapshotCalls,0);
  }finally{snapshotMock.mock.restore();await browsers.closeAll();db.close();}
});
