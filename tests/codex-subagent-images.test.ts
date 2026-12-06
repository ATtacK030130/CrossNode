import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {OutputImageCollector} from '../packages/agent-host/src/output-images.ts';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';
import {SessionImageOutputs} from '../packages/coordinator/src/session-image-output.ts';
import {Artifacts} from '../packages/coordinator/src/artifacts.ts';
import {assistantOutputView, projectAssistantOutput, type AssistantOutputProjection} from '../packages/coordinator/src/assistant-output.ts';
import {AssistantOutputStore} from '../packages/coordinator/src/assistant-output-store.ts';
import {outputImageEventSchema} from '../packages/contracts/src/output-image.ts';
import type {AssistantOutputImage} from '../packages/contracts/src/assistant-output.ts';
import type {Host} from '../packages/p0-host/src/host.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';
import {testPng} from './fixtures/png.ts';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-child-images-'));
  const cwd = path.join(root, 'runtime');
  await fs.mkdir(cwd);
  const db = new DatabaseSync(':memory:');
  const runtimes: Array<{close(): Promise<void>}> = [];
  t.after(async () => {
    for (const runtime of runtimes) await runtime.close();
    db.close();
    const canonical = await fs.realpath(root);
    assert.equal(path.dirname(canonical), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(canonical).startsWith('crossnode-child-images-'));
    await fs.rm(canonical, {recursive: true, force: true});
  });
  return {root, cwd, db, own<T extends {close(): Promise<void>}>(runtime: T) { runtimes.push(runtime); return runtime; }};
}
const source = (native_id: string) => ({native_id, parent_native_id: 'root', title: 'Image ' + native_id});
const image = (threadId: string, id = 'same', result = testPng().toString('base64')) => ({
  method: 'item/completed', params: {threadId, turnId: 'turn', item: {type: 'imageGeneration', id, status: 'completed', result}},
});

test('child image identity and source survive materialization, artifact transfer and cached display independently of parent text', async t => {
  const f = await fixture(t);
  const host = {config: {state_dir: path.join(f.root, 'state'), workspace: {id: 'fixture'}}} as Host;
  const artifacts = new Artifacts(f.db), updates: AssistantOutputImage[] = [], wire: Record<string, any>[] = [];
  f.db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  f.db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session', 'codex');
  let projection: AssistantOutputProjection | undefined;
  const receiver = new SessionImageOutputs({host, artifacts, nodes: {} as Nodes, nodeId: 'local', directory: f.cwd,
    signal: new AbortController().signal, publish: value => {
      updates.push(value);
      const payload = {kind: 'image.updated', image: value};
      projection = projectAssistantOutput('codex', projection, payload);
      f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run('session', payload.kind, JSON.stringify(payload));
    }});
  const collector = new OutputImageCollector({cwd: f.cwd, emit: value => {
    outputImageEventSchema.parse(value.params); wire.push(value); receiver.accept(value.params);
  }});
  collector.observe('codex', image('root'));
  for (const id of ['child-a', 'child-b']) {
    const event = image(id);
    collector.observe('codex', {...event, method: 'item/started'}, source(id));
    collector.observe('codex', event, source(id));
    collector.observe('codex', event, source(id));
    collector.observe('codex', {method: 'turn/completed', params: {threadId: id, turn: {id: 'turn', status: 'completed', items: [event.params.item]}}}, source(id));
  }
  collector.observe('codex', image('foreign', 'foreign'), source('child-a'));
  await collector.finish('completed');
  await receiver.finish('completed');
  const complete = updates.filter(value => value.status === 'completed');
  assert.equal(complete.length, 3);
  assert.equal(new Set(complete.map(value => value.id)).size, 3);
  assert.equal(complete.find(value => !value.agent_source)?.id, 'codex:same');
  assert.deepEqual(complete.filter(value => value.agent_source).map(value => value.agent_source), [source('child-a'), source('child-b')]);
  assert.equal(artifacts.list('fixture').length, 3);
  for (const value of complete) assert.deepEqual((await artifacts.readBytes(host, value.asset!.artifact_id)).bytes, testPng());
  assert.deepEqual(assistantOutputView(projection!).messages, []);
  const cached = new AssistantOutputStore(f.db).read('session', 'running', '');
  assert.deepEqual(cached.images, assistantOutputView(projection!).images);
  assert.deepEqual(new AssistantOutputStore(f.db).read('session', 'running', '').images, cached.images);
  assert.doesNotMatch(JSON.stringify({wire, updates}), /data:image|iVBOR|image_base64/);
});

test('child cancellation and native failures retain their source and ignore late image completions', async t => {
  const f = await fixture(t), events: Record<string, any>[] = [];
  const abort = new AbortController();
  const collector = new OutputImageCollector({cwd: f.cwd, signal: abort.signal, emit: event => events.push(event)});
  collector.observe('codex', image('child'), source('child'));
  abort.abort();
  await collector.finish('cancelled');
  collector.observe('codex', image('child'), source('child'));
  assert.deepEqual(events.map(event => event.params.status), ['generating', 'cancelled']);
  assert.ok(events.every(event => event.params.agent_source.native_id === 'child'));
  const failed: Record<string, any>[] = [];
  const other = new OutputImageCollector({cwd: f.cwd, emit: event => failed.push(event)});
  const event = image('child');
  other.observe('codex', {...event, params: {...event.params, item: {...event.params.item, status: 'failed', failure: {type: 'usageLimitExceeded'}}}}, source('child'));
  await other.finish('completed');
  assert.equal(failed.at(-1)?.params.status, 'failed');
  assert.deepEqual(failed.at(-1)?.params.agent_source, source('child'));
  assert.equal(failed.at(-1)?.params.error.code, 'IMAGE_USAGE_LIMIT_EXCEEDED');
});

test('the same child item ID in two native turns remains two independent images', async t => {
  const f = await fixture(t), events: Record<string, any>[] = [];
  const collector = new OutputImageCollector({cwd: f.cwd, emit: event => events.push(event)});
  const event = image('child');
  collector.observe('codex', event, source('child'));
  collector.observe('codex', {...event, params: {...event.params, turnId: 'next-turn'}}, source('child'));
  await collector.finish('completed');
  const completed = events.filter(value => value.params.status === 'completed');
  assert.equal(completed.length, 2);
  assert.notEqual(completed[0].params.id, completed[1].params.id);
});

test('a child interruption settles its unfinished image without cancelling completed images or sibling generation', async t => {
  const f = await fixture(t), events: Record<string, any>[] = [];
  const collector = new OutputImageCollector({cwd: f.cwd, emit: event => events.push(event)});
  const pending = image('child', 'pending');
  collector.observe('codex', {...pending, method: 'item/started'}, source('child'));
  collector.observe('codex', image('child', 'already-completed'), source('child'));
  collector.observe('codex', image('sibling'), source('sibling'));
  collector.observe('codex', {method: 'turn/completed', params: {threadId: 'child', turn: {id: 'turn', status: 'interrupted', items: []}}}, source('child'));
  collector.observe('codex', pending, source('child'));
  await collector.finish('completed');
  const latest = [...new Map(events.map(event => [event.params.id, event.params])).values()];
  assert.equal(latest.filter(value => value.status === 'cancelled').length, 1);
  assert.equal(latest.filter(value => value.status === 'completed').length, 2);
  assert.ok(latest.find(value => value.status === 'cancelled')?.agent_source.native_id === 'child');
  assert.ok(latest.find(value => value.agent_source.native_id === 'sibling')?.status === 'completed');
});

test('Codex adapter captures only the owned child turn, drains late image bytes before parent completion and keeps the same context', {timeout: 12000}, async t => {
  const f = await fixture(t), script = path.join(f.cwd, 'server.mjs');
  const png = testPng(3 * 1024 * 1024);
  await fs.writeFile(path.join(f.cwd, 'input.png'), png);
  await fs.writeFile(script, `import{createInterface}from'node:readline';import{readFileSync}from'node:fs';
const png=readFileSync(new URL('./input.png',import.meta.url)).toString('base64');
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');let count=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'root'}}});
 if(m.method==='turn/start'){
  const turn='root-'+(++count);send({id:m.id,result:{turn:{id:turn}}});
  send({method:'turn/started',params:{threadId:'root',turn:{id:turn}}});
  if(count>1){send({method:'turn/completed',params:{threadId:'root',turn:{id:turn,status:'completed',items:[]}}});return;}
  const item={type:'imageGeneration',id:'same',status:'completed',result:png};
  send({method:'thread/started',params:{thread:{id:'child',parentThreadId:'root',name:'Image child'}}});
  send({method:'turn/started',params:{threadId:'child',turn:{id:'child-turn'}}});
  send({method:'item/completed',params:{threadId:'foreign',turnId:'foreign-turn',item:{...item,id:'foreign'}}});
  send({method:'item/completed',params:{threadId:'child',turnId:'old-child-turn',item:{...item,id:'old'}}});
  send({method:'item/completed',params:{threadId:'root',turnId:turn,item}});
  send({method:'turn/completed',params:{threadId:'root',turn:{id:turn,status:'completed',items:[item]}}});
  setTimeout(()=>{
   send({method:'item/completed',params:{threadId:'child',turnId:'child-turn',item}});
   send({method:'item/completed',params:{threadId:'child',turnId:'child-turn',item}});
   send({method:'turn/completed',params:{threadId:'child',turn:{id:'child-turn',status:'completed',items:[item]}}});
   send({method:'item/completed',params:{threadId:'child',turnId:'child-turn',item:{...item,id:'after-terminal'}}});
  },20);
 }
});`);
  const runtime = f.own(await createCodexRuntime({executable: process.execPath, executableArgs: [script], cwd: f.cwd, signal: AbortSignal.timeout(10000)}));
  const events: Record<string, any>[] = [];
  const result = await runtime.prompt({prompt: 'Isolated image fixture', signal: AbortSignal.timeout(8000), emit: event => events.push(event)});
  assert.equal(result.status, 'completed');
  assert.equal(result.sessionId, 'root');
  const complete = events.filter(event => event.method === 'crossnode/imageOutput' && event.params.status === 'completed');
  assert.equal(complete.length, 2);
  assert.equal(complete.filter(event => event.params.agent_source?.native_id === 'child').length, 1);
  for (const event of complete) assert.deepEqual(await fs.readFile(path.join(f.cwd, event.params.source.filename)), png);
  assert.ok(events.indexOf(complete.at(-1)!) < events.findIndex(event => event.method === 'turn/completed'));
  assert.equal(events.some(event => event.method === 'item/completed' && event.params?.threadId === 'child'), false);
  assert.equal(JSON.stringify(events).includes(png.toString('base64')), false);
  const next: Record<string, any>[] = [];
  const resumed = await runtime.prompt({prompt: 'Same-context fixture', signal: AbortSignal.timeout(2000), emit: event => next.push(event)});
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.sessionId, 'root');
  assert.equal(next.some(event => event.method === 'crossnode/imageOutput'), false);
});
