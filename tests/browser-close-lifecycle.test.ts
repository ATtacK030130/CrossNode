import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Browsers} from '../packages/coordinator/src/browsers.ts';
import {BrowserLive} from '../packages/coordinator/src/browser-live.ts';
import {testBrowser} from './helpers/browser.ts';
import {TaskBrowsers} from '../packages/coordinator/src/task-browsers.ts';

function fixture(){const browsers=Object.create(Browsers.prototype) as any;browsers.closingBrowsers=new Map();return browsers;}

test('page destruction interrupts an in-flight browser wait without awaiting its normal timeout',{timeout:15000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const context=await browser.newContext(),page=await context.newPage();await page.setContent('<button>Fixture</button>');
  const live=new BrowserLive(page,'close-fixture','about:blank',()=>{},'public_web');
  const manager=fixture();let started!:()=>void;const entered=new Promise<void>(resolve=>{started=resolve;});
  let nativeRequested=false,networkClosed=false;
  const operation=live.runAction(undefined,async()=>{started();await page.locator('#never').click({timeout:10000});}).catch(error=>error);
  await entered;
  const closing=manager.closeOwnedBrowser('close-fixture','project',{close:async()=>{nativeRequested=true;assert.equal(live.state().closed,true);await context.close();}},live,{close:async()=>{networkClosed=true;}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(nativeRequested,true,'Close dispatch must not wait for the existing action');
  await closing;const outcome=await operation;assert.ok(outcome instanceof Error);assert.equal(networkClosed,true);assert.equal(manager.closingBrowsers.size,0);
});

test('close is idempotent and waits for both operation cleanup and native destruction',async()=>{
  const manager=fixture(),order:string[]=[];let drain!:()=>void,destroy!:()=>void;
  const interaction={close:()=>{order.push('fence');return new Promise<void>(resolve=>{drain=resolve;});}};
  const browser={close:()=>{order.push('native');return new Promise<void>(resolve=>{destroy=resolve;});}};
  const network={close:async()=>{order.push('network');}};
  const closing=manager.closeOwnedBrowser('one','project',browser,interaction,network);
  assert.equal(manager.closeOwnedBrowser('one','project',browser,interaction,network),closing);
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(order,['fence','native']);
  const host={config:{workspace:{id:'project'}}};
  assert.equal(manager.cleanupPending(host,'one'),true);assert.equal(manager.cleanupPending({config:{workspace:{id:'other'}}},'one'),false);
  destroy();await Promise.resolve();assert.deepEqual(order,['fence','native']);
  drain();await closing;assert.deepEqual(order,['fence','native','network']);assert.equal(manager.cleanupPending(host,'one'),false);
});

test('one slow page does not delay another page and cleanup failure is retained',async()=>{
  const manager=fixture();let release!:()=>void;
  const slow=manager.closeOwnedBrowser('slow','project',{close:()=>new Promise<void>(resolve=>{release=resolve;})});
  await manager.closeOwnedBrowser('fast','project',{close:async()=>{}});assert.ok(manager.closingBrowsers.has('slow'));
  release();await slow;
  let network=0;
  const failed=manager.closeOwnedBrowser('failed','project',{close:async()=>{throw Error('native unavailable');}},
    {close:async()=>{throw Error('drain failed');}},{close:async()=>{network++;}});
  await assert.rejects(failed,error=>error instanceof AggregateError&&error.errors.length===2);
  assert.equal(manager.closingBrowsers.get('failed').done,failed);assert.equal(network,1);
  assert.equal(manager.cleanupPending({config:{workspace:{id:'project'}}},'failed'),true);
});

test('task cleanup includes the preview server and keeps its unconfirmed failure',async()=>{
  const task=Object.create(TaskBrowsers.prototype) as any;task.closing=new Map();task.localProofs=new Map();
  let native=0,previews=0,release!:()=>void;
  task.tab=()=>({});task.browsers={close:async()=>{native++;return{closed:true};}};
  task.filePreviews={close:async()=>{previews++;await new Promise<void>(resolve=>{release=resolve;});throw Error('preview close failed');}};
  const closing=task.close({}, {},'browser');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(task.closing.has('browser'),true);
  const repeated=task.close({}, {},'browser');
  const firstRejected=assert.rejects(closing,/preview close failed/),secondRejected=assert.rejects(repeated,/preview close failed/);
  release();await Promise.all([firstRejected,secondRejected]);
  assert.equal(native,1);assert.equal(previews,1);assert.equal(task.closing.has('browser'),true);
});
