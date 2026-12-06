import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  OutputImageCollector,
  nativeImageLineLimit,
} from '../packages/agent-host/src/output-images.ts';
import {
  outputImageEventSchema,
  MAX_OUTPUT_IMAGE_BYTES,
} from '../packages/contracts/src/output-image.ts';
import { sanitizeToolEvent } from '../packages/mcp-bridge/src/content.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { testPng } from './fixtures/png.ts';

async function workspace(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-output-images-'));
  const cwd = path.join(root, 'runtime');
  await fs.mkdir(cwd);
  t.after(async () => {
    const canonical = await fs.realpath(root);
    assert.equal(path.dirname(canonical), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(canonical).startsWith('crossnode-output-images-'));
    await fs.rm(canonical, { recursive: true, force: true });
  });
  return { root, cwd };
}
const nativeImage = (id: string, fields: Record<string, unknown> = {}) => ({
  method: 'item/completed',
  params: { item: { type: 'imageGeneration', id, status: 'completed', ...fields } },
});
function collector(
  cwd: string,
  options: Partial<ConstructorParameters<typeof OutputImageCollector>[0]> = {},
) {
  const events: Record<string, any>[] = [];
  const images = new OutputImageCollector({
    cwd,
    emit: (event) => {
      outputImageEventSchema.parse(event.params);
      events.push(event);
    },
    ...options,
  });
  return { images, events, completed: () => events.filter((e) => e.params.status === 'completed') };
}

test('native image lifecycle is synchronous, sidecars are private and final snapshots deduplicate', async (t) => {
  const { cwd } = await workspace(t);
  const { images, events, completed } = collector(cwd);
  const png = testPng();
  const start = nativeImage('one', { result: '' });
  start.method = 'item/started';
  images.observe('codex', start);
  assert.deepEqual(
    events.map((e) => e.params.status),
    ['generating'],
  );
  const complete = nativeImage('one', { result: png.toString('base64') });
  images.observe('codex', complete);
  images.observe('codex', {
    method: 'turn/completed',
    params: { turn: { items: [complete.params.item] } },
  });
  await images.finish();
  assert.equal(completed().length, 1);
  const source = completed()[0].params.source;
  assert.match(source.filename, /^crossnode-output-[a-f0-9]{32}\.png$/);
  assert.equal(source.sha256, 'sha256:' + createHash('sha256').update(png).digest('hex'));
  assert.deepEqual([source.width, source.height, source.bytes], [1, 1, png.length]);
  assert.deepEqual(await fs.readFile(path.join(cwd, source.filename)), png);
  if (process.platform !== 'win32')
    assert.equal((await fs.stat(path.join(cwd, source.filename))).mode & 0o077, 0);
  assert.ok(!JSON.stringify(events).includes(png.toString('base64')));
});

test('savedPath permits only canonical runtime/native generated_images files and preserves originals', async (t) => {
  const { root, cwd } = await workspace(t);
  const codexHome = path.join(root, 'codex');
  const generated = path.join(codexHome, 'generated_images');
  const outside = path.join(root, 'outside');
  await fs.mkdir(generated, { recursive: true });
  await fs.mkdir(outside);
  const png = testPng();
  const local = path.join(cwd, 'original.png'),
    native = path.join(generated, 'native.png');
  const secret = path.join(outside, 'outside.png');
  await Promise.all([local, native, secret].map((file) => fs.writeFile(file, png)));
  await fs.symlink(
    outside,
    path.join(cwd, 'escape'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const { images, completed, events } = collector(cwd, { codexHome });
  for (const [id, savedPath] of [
    ['local', local],
    ['native', native],
    ['outside', secret],
    ['escape', path.join(cwd, 'escape', 'outside.png')],
    ['relative', 'original.png'],
  ])
    images.observe('codex', nativeImage(id, { savedPath, fileId: 'file-reference', result: '' }));
  await images.finish();
  assert.equal(completed().length, 2);
  assert.equal(events.filter((e) => e.params.error?.code === 'OUTPUT_IMAGE_PATH').length, 3);
  assert.deepEqual(await fs.readFile(local), png);
  assert.deepEqual(await fs.readFile(native), png);
});

test('sidecarDir stages output sidecars in runtime directory while keeping project cwd clean', async (t) => {
  const { root, cwd: sidecarDir } = await workspace(t);
  const projectCwd = path.join(root, 'project');
  const codexHome = path.join(root, 'codex');
  const generated = path.join(codexHome, 'generated_images');
  await fs.mkdir(projectCwd, { recursive: true });
  await fs.mkdir(generated, { recursive: true });
  const png = testPng();
  const native = path.join(generated, 'outpaint.png');
  await fs.writeFile(native, png);
  const events: Record<string, any>[] = [];
  const images = new OutputImageCollector({
    cwd: projectCwd,
    sidecarDir,
    codexHome,
    emit: (event) => events.push(event),
  });
  images.observe('codex', nativeImage('outpaint', { savedPath: native, result: '' }));
  await images.finish();
  const completed = events.filter((e) => e.params.status === 'completed');
  assert.equal(completed.length, 1);
  const filename = completed[0].params.source.filename;
  assert.deepEqual(await fs.readFile(path.join(sidecarDir, filename)), png);
  assert.deepEqual(await fs.readdir(projectCwd), []);
});

test('fileId-only, invalid encodings, incomplete files and excessive pixel dimensions are unavailable', async (t) => {
  const { cwd } = await workspace(t);
  const { images, events, completed } = collector(cwd);
  const enormous = testPng();
  enormous.writeUInt32BE(16384, 16);
  enormous.writeUInt32BE(16384, 20);
  images.observe('codex', nativeImage('reference', { fileId: 'native-private-file', result: '' }));
  images.observe(
    'codex',
    nativeImage('url', { result: 'https://example.invalid/no-download.png' }),
  );
  images.observe('codex', nativeImage('bad', { result: 'arbitrary plain text' }));
  images.observe(
    'codex',
    nativeImage('truncated', { result: testPng().subarray(0, 28).toString('base64') }),
  );
  images.observe('codex', nativeImage('enormous', { result: enormous.toString('base64') }));
  await images.finish();
  assert.equal(completed().length, 0);
  assert.equal(events.filter((e) => e.params.status === 'unavailable').length, 5);
  assert.ok(events.some((e) => e.params.error?.code === 'OUTPUT_IMAGE_DIMENSIONS'));
  assert.deepEqual(await fs.readdir(cwd), []);
});

test(
  '20 MiB per-image and 100 MiB per-turn limits retain a complete, bounded prefix',
  { timeout: 30000 },
  async (t) => {
    const { cwd } = await workspace(t);
    const png = testPng(MAX_OUTPUT_IMAGE_BYTES),
      encoded = png.toString('base64');
    const { images, completed, events } = collector(cwd);
    for (let i = 0; i < 6; i++)
      images.observe('codex', nativeImage(String(i), { result: encoded }));
    images.observe('codex', nativeImage('oversized', { result: encoded + 'AAAA' }));
    await images.finish();
    assert.equal(completed().length, 5);
    assert.equal(
      completed().reduce((sum, e) => sum + e.params.source.bytes, 0),
      100 * 1024 * 1024,
    );
    assert.equal(events.filter((e) => e.params.error?.code === 'OUTPUT_IMAGE_LIMIT').length, 2);
  },
);

test('image count is bounded, native failures remain failures, cancellation does not publish late completion', async (t) => {
  const { cwd } = await workspace(t);
  const { images, events, completed } = collector(cwd);
  for (let i = 0; i < 40; i++)
    images.observe('codex', nativeImage(String(i), { result: testPng().toString('base64') }));
  await images.finish();
  assert.equal(completed().length, 32);
  assert.equal(events.filter((e) => e.params.id === 'output-image-limit').length, 1);
  const cancellation = new AbortController();
  const cancelled = collector(cwd, { signal: cancellation.signal });
  cancelled.images.observe(
    'codex',
    nativeImage('cancel', { result: testPng().toString('base64') }),
  );
  cancellation.abort();
  await cancelled.images.finish();
  assert.deepEqual(
    cancelled.events.map((e) => e.params.status),
    ['generating', 'cancelled'],
  );
  const failed = collector(cwd);
  failed.images.observe(
    'codex',
    nativeImage('limit', { failure: { type: 'usageLimitExceeded' }, result: '' }),
  );
  await failed.images.finish();
  assert.equal(failed.events.at(-1)?.params.status, 'failed');
});

test('only native assistant image blocks become output, never user echoes, tool-input images or Markdown', async (t) => {
  const { cwd } = await workspace(t);
  const { images, completed } = collector(cwd);
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: testPng().toString('base64') },
  };
  images.observe('claude', { type: 'user', message: { content: [image] } });
  images.observe('claude', { type: 'assistant', message: { role: 'user', content: [image] } });
  images.observe('claude', {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: '![generated](C:/private/secret.png)' }],
    },
  });
  images.observe('codex', {
    method: 'crossnode/toolResult',
    params: { result: { content: [image] } },
  });
  const assistant = {
    type: 'assistant',
    message: { id: 'a', role: 'assistant', content: [image] },
  };
  images.observe('claude', assistant);
  images.observe('claude', assistant);
  images.observe('dsh', {
    method: 'session.event',
    params: {
      event: {
        type: 'assistant/message',
        data: {
          message: {
            id: 'd',
            role: 'assistant',
            content: [{ type: 'image', mimeType: 'image/png', data: testPng().toString('base64') }],
          },
        },
      },
    },
  });
  await images.finish();
  assert.deepEqual(
    completed().map((e) => e.params.id),
    ['claude:a:0', 'dsh:d:0'],
  );
});

test('sanitization strips image bodies and previews without dropping image metadata or ordinary tool text', () => {
  const body = testPng().toString('base64');
  const value = {
    ordinary: { result: 'ordinary result text', data: 'ordinary data', text: 'normal tool text' },
    image: {
      type: 'imageGeneration',
      id: 'one',
      result: body,
      preview: body,
      savedPath: '/runtime/output.png',
    },
    assistant: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: body } },
    serialized: JSON.stringify({ type: 'imageGeneration', result: body }),
    event: { method: 'crossnode/imageOutput', params: { id: 'one', status: 'generating' } },
  };
  const safe = sanitizeToolEvent(value);
  assert.ok(!JSON.stringify(safe).includes(body));
  assert.deepEqual(safe.ordinary, value.ordinary);
  assert.deepEqual(safe.event, value.event);
  const limit = 2 * 1024 * 1024;
  assert.equal(
    nativeImageLineLimit(
      JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: 'text' } }),
      'codex',
      limit,
    ),
    limit,
  );
  assert.ok(
    nativeImageLineLimit(JSON.stringify(nativeImage('one', { result: body })), 'codex', limit) >
      limit,
  );
});

async function nativeFixture(
  t: TestContext,
  provider: 'codex' | 'claude',
  imageBytes: number,
  textOnly = false,
) {
  const f = await workspace(t);
  await fs.writeFile(path.join(f.cwd, 'fixture.png'), testPng(imageBytes));
  const script = path.join(f.cwd, 'fake.mjs'),
    mcp = path.join(f.cwd, 'mcp.json');
  await fs.writeFile(mcp, '{"mcpServers":{}}');
  await fs.writeFile(
    script,
    `
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
const png=readFileSync(new URL('./fixture.png',import.meta.url)).toString('base64');
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');
createInterface({input:process.stdin}).on('line',line=>{
const m=JSON.parse(line);
if(${JSON.stringify(provider)}==='codex'){
 if(m.method==='initialize'||m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
 if(m.method==='turn/start'){
  send({id:m.id,result:{turn:{id:'turn'}}});
  const item={type:'imageGeneration',id:'generated',status:'completed',result:png};
  send({method:'item/completed',params:{threadId:'thread',turnId:'older-turn',item:{type:'imageGeneration',id:'stale-image',status:'completed',result:png}}});
  if(${textOnly})send({method:'item/agentMessage/delta',params:{threadId:'thread',turnId:'turn',delta:'x'.repeat(3*1024*1024)}});
  else {
   send({method:'item/started',params:{threadId:'thread',turnId:'turn',item:{...item,status:'in_progress',result:''}}});
   send({method:'item/completed',params:{threadId:'thread',turnId:'turn',item}});
   send({method:'item/agentMessage/delta',params:{threadId:'thread',turnId:'turn',delta:'The image is ready.'}});
  }
  send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed',items:${textOnly ? '[]' : '[item]'}}}});
 }
} else {
 if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
 if(m.type==='user'){
  send({type:'system',subtype:'init',session_id:'session'});send({...m,session_id:'session'});
  send({type:'assistant',session_id:'session',message:{id:'generated',role:'assistant',content:[{type:'image',source:{type:'base64',media_type:'image/png',data:png}}]}});
  send({type:'result',subtype:'success',session_id:'session',uuid:'result',is_error:false,result:'done'});
 }
}
});`,
  );
  const base = {
    executable: process.execPath,
    executableArgs: [script],
    cwd: f.cwd,
    mcpConfig: mcp,
    stderr: () => {},
  };
  const runtime =
    provider === 'codex' ? await createCodexRuntime(base) : await createClaudeRuntime(base);
  t.after(() => runtime.close());
  return { ...f, runtime };
}

test(
  'Codex large inline generation survives raw line budget and flushes metadata before terminal return',
  { timeout: 20000 },
  async (t) => {
    const f = await nativeFixture(t, 'codex', 3 * 1024 * 1024);
    const events: Record<string, any>[] = [];
    const result = await f.runtime.prompt({
      prompt: 'fixture',
      signal: AbortSignal.timeout(15000),
      emit: (e) => events.push(e),
    });
    assert.equal(result.status, 'completed');
    const complete = events.findIndex(
      (e) => e.method === 'crossnode/imageOutput' && e.params.status === 'completed',
    );
    const terminal = events.findIndex((e) => e.method === 'turn/completed');
    assert.ok(complete >= 0 && complete < terminal);
    assert.equal(
      events.filter((e) => e.method === 'crossnode/imageOutput' && e.params.status === 'completed')
        .length,
      1,
    );
    assert.ok(
      !events.some(
        (e) => e.method === 'crossnode/imageOutput' && e.params.id === 'codex:stale-image',
      ),
    );
    assert.equal(
      (await fs.stat(path.join(f.cwd, events[complete].params.source.filename))).size,
      3 * 1024 * 1024,
    );
    assert.ok(JSON.stringify(events).length < 10000);
    await f.runtime.close();
  },
);

test(
  'ordinary oversized Codex text still fails its existing line bound',
  { timeout: 15000 },
  async (t) => {
    const f = await nativeFixture(t, 'codex', 100, true);
    await assert.rejects(
      f.runtime.prompt({ prompt: 'fixture', signal: AbortSignal.timeout(10000), emit: () => {} }),
      /line exceeded/,
    );
    await f.runtime.close();
  },
);

test(
  'Claude native assistant images exceed ordinary 8 MiB line allowance without leaking base64',
  { timeout: 25000 },
  async (t) => {
    const f = await nativeFixture(t, 'claude', 9 * 1024 * 1024);
    const events: Record<string, any>[] = [];
    const result = await f.runtime.prompt({
      prompt: 'fixture',
      signal: AbortSignal.timeout(20000),
      emit: (e) => events.push(e),
    });
    assert.equal(result.status, 'completed');
    const complete = events.findIndex(
      (e) => e.method === 'crossnode/imageOutput' && e.params.status === 'completed',
    );
    assert.ok(complete >= 0 && complete < events.findIndex((e) => e.type === 'result'));
    assert.equal(
      (await fs.stat(path.join(f.cwd, events[complete].params.source.filename))).size,
      9 * 1024 * 1024,
    );
    assert.ok(JSON.stringify(events).length < 10000);
    await f.runtime.close();
  },
);
