import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {BrowserDaemonPool, type EphemeralPageLease} from '../packages/coordinator/src/browser-daemon.ts';
import {SharedBrowserProxy} from '../packages/coordinator/src/browser-shared-proxy.ts';
import type {NativeBrowserRuntime} from '../packages/coordinator/src/native-browser-runtime.ts';
import {requestErrorOutcome} from '../packages/contracts/src/request-outcome.ts';
import {Browsers,BROWSER_NAVIGATION_TIMEOUT_MS,browserOpenFailureMessage} from '../packages/coordinator/src/browsers.ts';
import {BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE,classifyBrowserFailure} from '../packages/coordinator/src/browser-diagnostics.ts';
import {BrowserLive} from '../packages/coordinator/src/browser-live.ts';
import {BrowserOpenTiming} from '../packages/coordinator/src/browser-open-timing.ts';
import {PublicBrowserProxy} from '../packages/coordinator/src/browser-network.ts';
import {Artifacts} from '../packages/coordinator/src/artifacts.ts';
import {CrossnodeError,publicError} from '../packages/contracts/src/index.ts';
import {BROWSER_CLEANUP_UNCONFIRMED} from '../packages/contracts/src/browser-recovery.ts';
import type {Host} from '../packages/p0-host/src/host.ts';

const direct = {source: 'direct' as const, forTarget: () => null};
const nativeTarget = {project_id: 'owner', target: {kind: 'conversation' as const, id: 'chat'}};
const openOptions = {id: 'tab', url: 'https://github/', navigation_mode: 'public_web' as const,
  channel: 'msedge' as const, width: 400, height: 400};
const owner = () => ({closed: false, config: {workspace: {id: 'owner'}}, shutdownHooks: new Set()} as unknown as Host);

for (const native of [true, false]) test(`${native ? 'native' : 'stream'}: DNS preflight rejects without navigation or fallback`, async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  t.after(async () => { await browsers.closeAll(); db.close(); });
  const queries: string[] = [];
  const resolver = async (host: string) => {
    queries.push(host);
    throw Object.assign(new Error('getaddrinfo ENOTFOUND secret URL'), {code: 'ENOTFOUND'});
  };
  const openNative = PublicBrowserProxy.open.bind(PublicBrowserProxy);
  const openShared = SharedBrowserProxy.open.bind(SharedBrowserProxy);
  const nativeProxy = t.mock.method(PublicBrowserProxy, 'open', () => openNative({resolver, upstream: direct}));
  const sharedProxy = t.mock.method(SharedBrowserProxy, 'open', () => openShared({resolver, upstream: direct}));
  const create = t.mock.fn(async () => { throw new Error('must not create a native surface'); });
  browsers.setNativeRuntime({create} as unknown as NativeBrowserRuntime);
  const launch = t.mock.method(BrowserDaemonPool.prototype, 'acquireEphemeralPage', async () => { throw new Error('must not launch'); });
  const beforeNavigate = t.mock.fn(() => {});
  await assert.rejects(browsers.create(owner(), {...openOptions, native_target: native ? nativeTarget : undefined}, undefined, beforeNavigate), error => {
    const safe = publicError(error);
    assert.equal(safe.code, 'BROWSER_DNS_FAILED');
    assert.equal(requestErrorOutcome(error), 'rejected');
    assert.match(safe.message, /DNS/);
    assert.doesNotMatch(safe.message, /secret|github|https:/);
    return true;
  });
  assert.deepEqual(queries, ['github']);
  assert.equal(nativeProxy.mock.callCount(), Number(native));
  assert.equal(sharedProxy.mock.callCount(), Number(!native));
  assert.equal(create.mock.callCount(), 0);
  assert.equal(launch.mock.callCount(), 0);
  assert.equal(beforeNavigate.mock.callCount(), 0);
  assert.equal(browsers.live.size, 0);
  assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('tab')!.status, 'failed');
  if (native) await assert.rejects((await nativeProxy.mock.calls[0].result!).resolve('github'), {code: 'BROWSER_CLOSED'});
  else assert.equal(browsers.daemonStats().proxy?.activeContexts, 0);
});

test('network preflight keeps policy errors and unconfirmed cleanup distinct from DNS rejection', async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  t.after(() => db.close());
  const host = owner();
  browsers.setNativeRuntime({} as NativeBrowserRuntime);
  const open = (id: string) => browsers.create(host, {...openOptions, id, native_target: nativeTarget});
  let address: string | undefined;
  t.mock.method(PublicBrowserProxy, 'open', async () => {
    const proxy = new PublicBrowserProxy(direct, {resolver: async () => {
      if (!address) throw Object.assign(new Error('secret'), {code: 'EAI_AGAIN'});
      return [{address, family: 4}];
    }});
    if (!address) t.mock.method(proxy, 'close', async () => { throw new Error('secret cleanup error'); });
    return proxy;
  });
  for (const [ip, code] of [['10.0.0.1', 'SCOPE_DENIED'], ['198.18.0.1', 'BROWSER_PROXY_DNS_UNSUPPORTED']]) {
    address = ip;
    await assert.rejects(open(ip), error => {
      assert.equal(publicError(error).code, code);
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    });
  }
  address = undefined;
  await assert.rejects(open('cleanup'), error => {
    assert.equal(publicError(error).code, 'BROWSER_EFFECT_UNKNOWN');
    assert.equal(requestErrorOutcome(error), 'unknown');
    assert.ok(publicError(error).message.endsWith(BROWSER_CLEANUP_UNCONFIRMED));
    assert.doesNotMatch(publicError(error).message, /secret/);
    return true;
  });
  await assert.rejects(browsers.closeAll(), /Owned browser cleanup failed/);
});

test('persistent preflight requires a closed page, not just a released profile lease', async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  t.after(() => db.close());
  const proxy = await SharedBrowserProxy.open({upstream: direct, resolver: async () => { throw new Error('DNS'); }});
  t.mock.method(SharedBrowserProxy, 'open', async () => proxy);
  const network = proxy.registerContext({mode: 'public_web'});
  t.mock.method(browsers.profiles, 'ensureProjectProfile', () => ({id: 'fixture'} as any));
  for (const closed of [true, false]) {
    let released = false;
    const page = Object.assign(new EventEmitter(), {isClosed: () => released && closed});
    const lease = streamLease(page, async () => { released = true; });
    const acquire = t.mock.method(BrowserDaemonPool.prototype, 'acquirePersistentPage', async () => ({...lease, profileId: 'fixture', network}));
    await assert.rejects(browsers.create(owner(), {...openOptions, id: `tab-${closed}`, profile_mode: 'project'}), error => {
      assert.equal(released, true);
      assert.equal(browsers.cleanupPending(owner(), `tab-${closed}`), !closed);
      assert.equal(publicError(error).code, closed ? 'BROWSER_DNS_FAILED' : 'BROWSER_EFFECT_UNKNOWN');
      assert.equal(requestErrorOutcome(error), closed ? 'rejected' : 'unknown');
      assert.equal(proxy.stats().activeContexts, 1, 'the registration belongs to the profile');
      return true;
    });
    acquire.mock.restore();
  }
  await assert.rejects(browsers.closeAll(), /Owned browser cleanup failed/);
});

test('a DNS error after goto starts stays unknown without another attempt', async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  t.after(async () => { await browsers.closeAll(); db.close(); });
  const goto = t.mock.fn(async () => { throw new CrossnodeError('BROWSER_DNS_FAILED', 'secret'); });
  const page = Object.assign(new EventEmitter(), {setDefaultTimeout(){}, setDefaultNavigationTimeout(){}, title: async () => '', goto});
  t.mock.method(BrowserDaemonPool.prototype, 'acquireEphemeralPage', async () => streamLease(page));
  const open = SharedBrowserProxy.open.bind(SharedBrowserProxy);
  t.mock.method(SharedBrowserProxy, 'open', () => open({upstream: direct, resolver: async () => [{address: '1.1.1.1', family: 4}]}));
  await assert.rejects(browsers.create(owner(), openOptions), error => {
    assert.equal(publicError(error).code, 'BROWSER_EFFECT_UNKNOWN');
    assert.match(publicError(error).message, /Name resolution failed/);
    assert.equal(requestErrorOutcome(error), 'unknown');
    assert.doesNotMatch(publicError(error).message, /secret/);
    return true;
  });
  assert.equal(goto.mock.callCount(), 1);
});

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

test('an earlier proxy DNS failure cannot diagnose a later navigation or snapshot', () => {
  const network = {code: 'BROWSER_DNS_FAILED'};
  for (const [stage, message, category] of [
    ['navigation', 'net::ERR_CERT_AUTHORITY_INVALID', 'tls'],
    ['navigation', 'net::ERR_CONNECTION_TIMED_OUT', 'timeout'],
    ['navigation', 'net::ERR_TUNNEL_CONNECTION_FAILED', 'proxy'],
    ['snapshot', 'snapshot error', 'snapshot_failed'],
  ] as const) {
    const actual = classifyBrowserFailure(stage, new Error(message), network, 'public_web');
    assert.equal(actual.category, category);
    assert.doesNotMatch(actual.message, /DNS|Name resolution/);
  }
});

test('safe network diagnosis retains recognised proxy evidence without copying its message',()=>{
  const error=new Error('browser returned secret URL');
  const current=classifyBrowserFailure('navigation',new CrossnodeError('BROWSER_DNS_FAILED','secret'));
  assert.equal(current.category,'dns');assert.match(current.message,/Name resolution failed/);assert.doesNotMatch(current.message,/secret/);
  const dns=browserOpenFailureMessage('navigation',error,{code:'BROWSER_PROXY_DNS_UNSUPPORTED',message:'secret'} as any,'public_web');
  assert.match(dns,/synthetic DNS/);assert.doesNotMatch(dns,/secret/);
  assert.match(browserOpenFailureMessage('navigation',error,{code:'SCOPE_DENIED'},'public_web'),/local, private or reserved/);
  assert.match(browserOpenFailureMessage('navigation',error,{code:'BROWSER_NETWORK_UNAVAILABLE'},'service'),/development service/);
  assert.doesNotMatch(browserOpenFailureMessage('snapshot',error,{code:'secret-injected'}),/secret/);
});

// A streamed tab owns a page lease and a proxy registration, not the shared browser process.
function streamLease(page: EventEmitter, release = async () => {}): EphemeralPageLease {
  const context = Object.assign(new EventEmitter(), {route: async () => {}, routeWebSocket: async () => {}});
  return {daemonId: 'fixture', browser: new EventEmitter(), page, context, release} as unknown as EphemeralPageLease;
}

for(const phase of ['navigation','snapshot'] as const)test('failed '+phase+' retains uncertain effect while releasing browser and interaction',async t=>{
  const db=new DatabaseSync(':memory:'), browsers=new Browsers(new Artifacts(db),db);
  const host={closed:false,config:{workspace:{id:'owner'},node_id:'local'},shutdownHooks:new Set()} as unknown as Host;
  let closed=0,goto=0;
  const page=Object.assign(new EventEmitter(),{setDefaultTimeout(){},setDefaultNavigationTimeout(){},
    title:async()=>'',goto:async()=>{goto++;if(phase==='navigation')throw new Error('net::ERR_CONNECTION_RESET secret');}});
  t.mock.method(BrowserDaemonPool.prototype,'acquireEphemeralPage',async()=>streamLease(page,async()=>{closed++;}));
  const snapshotMock=phase==='snapshot'?t.mock.method(browsers,'snapshot',async()=>{throw new Error('secret snapshot URL');}):undefined;
  try{
    await assert.rejects(browsers.create(host,{id:'browser',url:'http://127.0.0.1:18080/',channel:'msedge',width:400,height:400}),error=>{
      const p=publicError(error);assert.equal(p.code,'BROWSER_EFFECT_UNKNOWN');
      assert.match(p.message,phase==='navigation'?/^Page navigation failed: Connection was reset/:/^Initial page snapshot failed:/);
      assert.doesNotMatch(p.message,/secret|18080/);return true;
    });
    assert.equal(goto,1);assert.equal(closed,1);assert.equal(browsers.daemonStats().proxy?.activeContexts,0);assert.equal(browsers.live.size,0);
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
  t.mock.method(BrowserDaemonPool.prototype,'acquireEphemeralPage',async()=>streamLease(page,async()=>{throw new Error('private cleanup path');}));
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
  t.mock.method(BrowserDaemonPool.prototype,'acquireEphemeralPage',async()=>streamLease(page,async()=>{
    closeCount++;rejectNavigation(new Error('Target page, context or browser has been closed'));
  }));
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
      goto:async()=>{if(failNav)throw new Error('net::ERR_CONNECTION_RESET');},
    });
    return streamLease(page);
  };
  let failNext=false;
  t.mock.method(BrowserDaemonPool.prototype,'acquireEphemeralPage',async()=>makeFixture(failNext));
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
        assert.match(p.message,/^Page navigation failed: Connection was reset/);
        return true;
      },
    );
    assert.equal(snapshotCalls,0);
  }finally{snapshotMock.mock.restore();await browsers.closeAll();db.close();}
});

test('a network-level connection timeout is a finished failure, not a page that is still loading', async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  t.after(async () => { await browsers.closeAll(); db.close(); });
  const host = {closed: false, config: {workspace: {id: 'owner'}, node_id: 'local'}, shutdownHooks: new Set()} as unknown as Host;
  const page = Object.assign(new EventEmitter(), {setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, title: async () => '',
    goto: async () => { throw new Error('net::ERR_CONNECTION_TIMED_OUT secret'); }});
  t.mock.method(BrowserDaemonPool.prototype, 'acquireEphemeralPage', async () => streamLease(page));
  await assert.rejects(browsers.create(host, {id: 'unreachable', url: 'http://127.0.0.1:18080/', channel: 'msedge', width: 400, height: 400}), error => {
    const p = publicError(error);
    assert.equal(p.code, 'BROWSER_EFFECT_UNKNOWN');
    assert.match(p.message, /Timed out/);
    return true;
  });
  assert.equal(browsers.live.has('unreachable'), false);
});

test('service mode uses 45s navigation timeout and GET open/navigate/reload timeout reports TIMEOUT without locking the page', async t => {
  const db = new DatabaseSync(':memory:'), browsers = new Browsers(new Artifacts(db), db);
  const host = {closed: false, config: {workspace: {id: 'owner'}, node_id: 'local'}, shutdownHooks: new Set()} as unknown as Host;
  const navTimeouts: number[] = [];
  let gotoShouldTimeout = true;
  const page = Object.assign(new EventEmitter(), {
    setDefaultTimeout() {},
    setDefaultNavigationTimeout(ms: number) { navTimeouts.push(ms); },
    viewportSize: () => ({width: 400, height: 400}),
    isClosed: () => false,
    url: () => 'http://127.0.0.1:18080/',
    title: async () => 'Slow Dev Server',
    goto: async () => {
      if (gotoShouldTimeout) throw Object.assign(new Error('Timeout 45000ms exceeded secret'), {name: 'TimeoutError'});
    },
    reload: async () => {
      throw Object.assign(new Error('Timeout 45000ms exceeded secret'), {name: 'TimeoutError'});
    },
    mouse: {
      move: async () => { throw new Error('mouse click transport failed'); },
      down: async () => { throw new Error('mouse click transport failed'); },
      up: async () => {},
    },
    keyboard: {
      down: async () => { throw new Error('keyboard dispatch failed'); },
      up: async () => {},
    },
  });
  t.mock.method(BrowserDaemonPool.prototype, 'acquireEphemeralPage', async () => streamLease(page));
  const snapshotMock = t.mock.method(browsers, 'snapshot', async (_host: Host, id: string) => ({
    browser_id: id,
    url: 'http://127.0.0.1:18080/',
    title: 'Slow Dev Server',
  } as any));
  try {
    assert.equal(BROWSER_NAVIGATION_TIMEOUT_MS, 45000);
    await assert.rejects(
      browsers.create(host, {id: 'slow-dev', url: 'http://127.0.0.1:18080/', channel: 'msedge', width: 400, height: 400}),
      error => {
        const p = publicError(error);
        assert.equal(p.code, 'TIMEOUT');
        assert.equal(p.message, BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE);
        assert.doesNotMatch(p.message, /secret|18080/);
        assert.equal(requestErrorOutcome(error), 'unknown', 'started GET timeout is not marked rejected for auto-replay');
        return true;
      },
    );
    assert.deepEqual(navTimeouts, [45000]);
    assert.equal(browsers.live.has('slow-dev'), true, 'page stays open after GET open timeout');
    assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('slow-dev')!.status, 'running');
    const liveState = browsers.liveState(host, 'slow-dev');
    assert.equal(liveState.last_error?.category, 'timeout');
    assert.equal(liveState.last_error?.uncertain, false);
    const snapAfterOpen = await browsers.snapshot(host, 'slow-dev');
    assert.equal(snapAfterOpen.browser_id, 'slow-dev');

    // GET browser_navigate timeout reports TIMEOUT and keeps the page unlocked for snapshot.
    await assert.rejects(
      browsers.navigate(host, 'slow-dev', 'http://127.0.0.1:18080/dashboard'),
      error => {
        const p = publicError(error);
        assert.equal(p.code, 'TIMEOUT');
        assert.equal(p.message, BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE);
        return true;
      },
    );
    assert.equal(browsers.live.has('slow-dev'), true);
    const snapAfterNav = await browsers.snapshot(host, 'slow-dev');
    assert.equal(snapAfterNav.browser_id, 'slow-dev');

    // Reload timeout through BrowserLive reports TIMEOUT with uncertain=false, while side-effect click still throws BROWSER_EFFECT_UNKNOWN.
    const live = new BrowserLive(page as any, 'live-tab', 'http://127.0.0.1:18080', () => {}, 'service');
    try {
      const taken = await live.takeControl('owner-1');
      const owned = {owner_id: 'owner-1', control_epoch: taken.control_epoch, viewport_epoch: taken.viewport_epoch};
      await assert.rejects(
        live.input({...owned, sequence: 1, input: {type: 'history', direction: 'reload'}}),
        error => {
          const p = publicError(error);
          assert.equal(p.code, 'TIMEOUT');
          assert.equal(p.message, BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE);
          assert.equal(requestErrorOutcome(error), 'unknown');
          return true;
        },
      );
      assert.equal(live.state().last_error?.category, 'timeout');
      assert.equal(live.state().last_error?.uncertain, false);

      await assert.rejects(
        live.input({...owned, viewport_epoch: live.state().viewport_epoch, sequence: 2, input: {type: 'down', x: 10, y: 10, button: 'left'}}),
        error => {
          const p = publicError(error);
          assert.equal(p.code, 'BROWSER_EFFECT_UNKNOWN');
          assert.equal(requestErrorOutcome(error), 'unknown');
          return true;
        },
      );
    } finally {
      await live.close();
    }
  } finally {
    snapshotMock.mock.restore();
    await browsers.closeAll();
    db.close();
  }
});
