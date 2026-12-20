import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const source=await readFile(new URL('./update-bridge.js',import.meta.url),'utf8');
test('Owner update bridge forwards explicit actions and native status events',async()=>{
  const calls=[],events=[];let callback;
  const window={__TAURI_INTERNALS__:{invoke:async(name,args)=>{calls.push([name,args]);return {phase:'idle'};},transformCallback:fn=>{callback=fn;return 42;}},dispatchEvent:event=>events.push(event)};
  window.top=window;
  runInNewContext(source,{window,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}}});
  assert.equal(Object.isFrozen(window.crossnodeUpdates),true);
  for(const action of ['status','check','download','install','cancel','restart'])await window.crossnodeUpdates[action]();
  await window.crossnodeUpdates.revealCheckpoint('update_abc');
  await window.crossnodeUpdates.listOrphanCheckpoints();
  assert.deepEqual(calls.map(([name])=>name),['plugin:event|listen',...['status','check','download','install','cancel','restart'].map(action=>'update_'+action),'update_reveal_checkpoint','update_list_orphans']);
  assert.equal(calls[calls.length - 2][1].checkpointId, 'update_abc');
  assert.equal(calls[0][1].target.label,'main');
  callback({payload:{phase:'ready'}});assert.equal(events[0].type,'crossnode:update');assert.equal(events[0].detail.phase,'ready');
});
test('Subframes do not receive the updater bridge',()=>{
 const window={top:{}};runInNewContext(source,{window});assert.equal(window.crossnodeUpdates,undefined);
});
