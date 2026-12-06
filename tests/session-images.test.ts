import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { MAX_IMAGE_BYTES, normalizeToolResult } from '../packages/mcp-bridge/src/content.ts';
import { publicError } from '../packages/contracts/src/index.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

const active = new Set(['accepted', 'preparing', 'running', 'cancelling']);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-images-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-session-images-'));
    await fs.rm(real, { recursive: true });
  });
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    requestId: string = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  const projectId = fixture.config.workspace.id;
  const importImage = (
    bytes = testPng(),
    label = 'reference.png',
    project_id = projectId,
    requestId?: string,
  ) =>
    call(
      'artifacts.import_image',
      { project_id, label, mime_type: 'image/png', image_base64: bytes.toString('base64') },
      requestId,
    );
  const issue = (session_id: string, extra = {}) =>
    call('grants.issue', { project_id: projectId, session_id, modes: ['read'], ...extra });
  const bridge = async (grant: { bridge_config_file: string }) =>
    new BridgeClient(JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8')));
  const request = (id: string, grant_id: string, executableArgs: string[] = [], extra = {}) => ({
    id,
    project_id: projectId,
    grant_id,
    node_id: 'local',
    provider: 'claude',
    local_executable: process.execPath,
    local_executable_args: executableArgs,
    prompt: 'Inspect the authorized image',
    timeout_ms: 10000,
    idempotency_key: id,
    ...extra,
  });
  const finished = async (id: string) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const value = await call('sessions.get', { session_id: id });
      if (!active.has(value.status)) {
        await backend.sessions.live.get(id)?.done;
        return await call('sessions.get', { session_id: id });
      }
      await pause(40);
    }
    throw new Error('Synthetic image session did not finish.');
  };
  return {
    ...fixture,
    directory,
    host,
    backend,
    projectId,
    call,
    importImage,
    issue,
    bridge,
    request,
    finished,
  };
}

/** Independent CLI assertion: actual stdin must parse as a native user/image envelope. */
async function fakeClaude(directory: string, bytes: Buffer, echoes = 2) {
  const executable = path.join(directory, 'fake-image-claude.mjs');
  const receipt = path.join(directory, 'image-receipt.jsonl');
  const frame = testPngFrame(Buffer.from(bytes));
  await fs.writeFile(
    executable,
    `
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
const argv=process.argv.slice(2);
assert.equal(argv[argv.indexOf('--input-format')+1],'stream-json');
assert.equal(argv[argv.indexOf('--output-format')+1],'stream-json');
createInterface({input:process.stdin}).on('line',line=>{
const user=JSON.parse(line);
if(user.type==='control_request'){console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:user.request_id,response:{}}}));return;}
assert.equal(user.type,'user');
assert.equal(user.parent_tool_use_id,null);
assert.equal(user.message.role,'user');
assert.equal(user.message.content[0].type,'text');
const promptParts=user.message.content[0].text.split('\\n\\n[Workstation-assigned extensions]\\n');
const [basePrompt,attachmentBlock]=promptParts[0].split('\\n\\n<crossnode_message_attachments>\\n');
assert.equal(basePrompt,'Inspect the authorized image');
assert.ok(promptParts.length===1||promptParts.length===2);
if(promptParts.length===2){assert.ok(attachmentBlock&&attachmentBlock.includes('artifacts_save')&&attachmentBlock.includes('"delivery":"native_image"'));assert.equal(promptParts[1].split('\\n')[0],'[]');assert.ok(promptParts[1].includes('extensions_list')||promptParts[1].includes('skills_install'));}
const images=user.message.content.filter(block=>block.type==='image');
assert.equal(images.length,1);
assert.equal(images[0].source.type,'base64');
assert.equal(images[0].source.media_type,'image/png');
const data=Buffer.from(images[0].source.data,'base64');
assert.equal(data.length,${bytes.length});
const sha='sha256:'+createHash('sha256').update(data).digest('hex');
assert.equal(sha,${JSON.stringify(frame.sha256)});
assert.equal(user.message.content[0].text.includes(images[0].source.data),false);
appendFileSync(${JSON.stringify(receipt)},JSON.stringify({input_type:user.type,image_type:images[0].type,mime_type:images[0].source.media_type,bytes:data.length,sha256:sha,extension_context:promptParts.length===2,argv})+'\\n');
const send=value=>console.log(JSON.stringify(value));
send({type:'system',subtype:'init',session_id:'image-fixture-native'});
for(let i=0;i<${echoes};i++)send({...user,session_id:'image-fixture-native'});
send({type:'result',subtype:'success',is_error:false,session_id:'image-fixture-native',result:'Image bytes validated by synthetic CLI, not a real model.'});
});
`,
  );
  return { executable, receipt, frame };
}

test('Owner image imports are complete immutable artifacts and invalid/oversize PNGs never persist', async (t) => {
  const f = await setup(t);
  const bytes = testPng();
  const requestId = randomUUID();
  const artifact = await f.importImage(bytes, 'reference.png', f.projectId, requestId);
  assert.equal(artifact.mime_type, 'image/png');
  assert.equal(artifact.bytes, bytes.length);
  assert.equal(artifact.hash, testPngFrame(bytes).sha256);
  assert.equal(artifact.project_id, f.projectId);
  assert.equal(artifact.path, 'attachment/reference.png');
  assert.deepEqual(await f.importImage(bytes, 'reference.png', f.projectId, requestId), artifact);
  assert.equal((await f.call('artifacts.list', { project_id: f.projectId })).length, 1);
  const stored = await f.call('artifacts.read', {
    project_id: f.projectId,
    artifact_id: artifact.id,
    limit: 262144,
  });
  assert.deepEqual(Buffer.from(stored.content, 'base64'), bytes);

  const badInputs = [
    { mime_type: 'image/jpeg', image_base64: bytes.toString('base64') },
    { image_base64: Buffer.from('PNG!').toString('base64') },
    { image_base64: bytes.subarray(0, -12).toString('base64') },
    { image_base64: bytes.toString('base64') + '\n' },
    { image_base64: testPng(MAX_IMAGE_BYTES + 1).toString('base64') },
    { image_base64: testPng(MAX_IMAGE_BYTES + 3).toString('base64') },
    { label: '../outside.png', image_base64: bytes.toString('base64') },
  ];
  for (const extra of badInputs) {
    await assert.rejects(
      f.call('artifacts.import_image', {
        project_id: f.projectId,
        label: 'invalid.png',
        mime_type: 'image/png',
        ...extra,
      }),
      (error: unknown) => publicError(error).code === 'INVALID_REQUEST',
    );
    assert.equal((await f.call('artifacts.list', { project_id: f.projectId })).length, 1);
  }
  const persistedMetadata = JSON.stringify([
    artifact,
    f.backend.db.prepare('SELECT * FROM artifacts').all(),
    f.backend.db.prepare('SELECT * FROM management_requests').all(),
    f.backend.db.prepare('SELECT * FROM management_events').all(),
  ]);
  assert.equal(persistedMetadata.includes(bytes.toString('base64')), false);
});

test('session attachments require an explicit same-project artifact grant before any Agent launch', async (t) => {
  const f = await setup(t);
  const artifact = await f.importImage();
  const grant = await f.issue('missing-attachment-grant');
  await assert.rejects(
    f.call(
      'sessions.create',
      f.request('missing-attachment-grant', grant.id, [], {
        attachments: [{ artifact_id: artifact.id }],
      }),
    ),
    { code: 'SCOPE_DENIED' },
  );
  assert.equal((await f.call('sessions.list')).length, 0);

  const otherRoot = path.join(f.directory, 'other-project');
  await fs.mkdir(otherRoot);
  await f.call('projects.register', {
    id: 'other-project',
    name: 'Other project',
    root: otherRoot,
  });
  const other = await f.importImage(testPng(), 'other.png', 'other-project');
  await assert.rejects(f.issue('foreign-artifact-grant', { artifact_ids: [other.id] }), {
    code: 'NOT_FOUND',
  });
  const localGrant = await f.issue('cross-project-image', { artifact_ids: [artifact.id] });
  await assert.rejects(
    f.call(
      'sessions.create',
      f.request('cross-project-image', localGrant.id, [], {
        attachments: [{ artifact_id: other.id }],
      }),
    ),
    { code: 'SCOPE_DENIED' },
  );
  const foreignGrant = await f.call('grants.issue', {
    project_id: 'other-project',
    session_id: 'cross-project-grant',
    modes: ['read'],
    artifact_ids: [other.id],
  });
  await assert.rejects(
    f.call(
      'sessions.create',
      f.request('cross-project-grant', foreignGrant.id, [], {
        attachments: [{ artifact_id: other.id }],
      }),
    ),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    f.call(
      'sessions.create',
      f.request('too-many-images', localGrant.id, [], {
        attachments: Array.from({ length: 4 }, () => ({ artifact_id: artifact.id })),
      }),
    ),
    (error: unknown) => publicError(error).code === 'INVALID_REQUEST',
  );
  assert.equal((await f.call('sessions.list')).length, 0);
  assert.equal(f.backend.sessions.live.size, 0);
});

test(
  'authorized Owner artifact reaches the real Claude runner as a native image without persisting image bodies in sessions',
  {
    skip: process.platform !== 'win32',
    timeout: 20000,
  },
  async (t) => {
    const f = await setup(t);
    const bytes = testPng();
    const fake = await fakeClaude(f.directory, bytes);
    const artifact = await f.importImage(bytes);
    const grant = await f.issue('authorized-image-session', { artifact_ids: [artifact.id] });
    const input = f.request('authorized-image-session', grant.id, [fake.executable], {
      attachments: [{ artifact_id: artifact.id }],
    });
    await f.call('sessions.create', input);
    const session = await f.finished(input.id);
    assert.equal(session.status, 'succeeded', JSON.stringify(session.result));
    assert.equal(session.result.model_completion_is_test_evidence, false);
    assert.deepEqual(session.attachments, [{ artifact_id: artifact.id }]);
    const receipts = (await fs.readFile(fake.receipt, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].image_type, 'image');
    assert.equal(receipts[0].sha256, artifact.hash);
    assert.equal(receipts[0].extension_context, true, 'the native input retains the trusted Workstation extension context beside the exact user text');
    const events = await f.call('sessions.events', { session_id: input.id });
    const prepared = events.find((event: any) => event.kind === 'attachments.prepared');
    assert.equal(prepared.payload.images[0].sha256, artifact.hash);
    assert.equal(prepared.payload.model_consumption_verified, false);
    assert.ok(events.some((event: any) => event.kind === 'session.started'));
    assert.ok(events.some((event: any) => event.kind === 'turn.finished'));
    assert.equal(
      JSON.stringify([
        events,
        session,
        f.backend.db.prepare('SELECT * FROM session_events').all(),
        f.backend.db.prepare('SELECT * FROM agent_sessions').all(),
      ]).includes(bytes.toString('base64')),
      false,
    );
    assert.deepEqual(
      await f.call('sessions.create', input),
      session,
      'same intent returns its existing session',
    );
    assert.equal((await fs.readFile(fake.receipt, 'utf8')).trim().split('\n').length, 1);
    const runtime = f.backend.db
      .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
      .get(input.id);
    await assert.rejects(
      fs.stat(path.join(String(runtime?.runtime_directory), input.id + '.input.json')),
      { code: 'ENOENT' },
    );
  },
);

test(
  'stored attachment integrity is rechecked before the Agent executable starts',
  {
    skip: process.platform !== 'win32',
    timeout: 15000,
  },
  async (t) => {
    const f = await setup(t);
    const fake = await fakeClaude(f.directory, testPng());
    const artifact = await f.importImage();
    const grant = await f.issue('changed-image', { artifact_ids: [artifact.id] });
    const changed = testPng();
    changed[changed.length - 1] ^= 1;
    await fs.writeFile(path.join(f.state, 'artifacts', artifact.id), changed);
    await f.call(
      'sessions.create',
      f.request('changed-image', grant.id, [fake.executable], {
        attachments: [{ artifact_id: artifact.id }],
      }),
    );
    const session = await f.finished('changed-image');
    assert.equal(session.status, 'failed');
    assert.equal(session.result.error.code, 'VERSION_CONFLICT');
    await assert.rejects(fs.stat(fake.receipt), { code: 'ENOENT' });
    assert.equal(
      (await f.call('sessions.events', { session_id: 'changed-image' })).some(
        (event: any) => event.kind === 'attachments.prepared',
      ),
      false,
    );
  },
);

test('browser grants return a complete 1 MiB screenshot without granting arbitrary artifact reads', async (t) => {
  const f = await setup(t);
  let bytes = testPng(MAX_IMAGE_BYTES);
  let captures = 0;
  f.backend.browsers.list = (host) =>
    host.config.workspace.id === f.projectId
      ? [
          {
            id: 'granted-browser',
            project_id: f.projectId,
            origin: 'http://127.0.0.1:39001',
            navigation_mode: 'service',
            url: 'http://127.0.0.1:39001/',
            isolated_profile: true,
            headless: true, presentation: 'stream',
            status: 'running',
            active: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            closed_at: null,
            last_url: 'http://127.0.0.1:39001/',
          },
        ]
      : [];
  f.backend.browsers.screenshot = async (host, id) => {
    assert.equal(id, 'granted-browser');
    captures++;
    return {
      ...(await f.backend.artifacts.capture(host, 'browser/' + id + '.png', bytes)),
      mime_type: 'image/png',
      viewport: { width: 1, height: 1 },
      page_revision: 1, viewport_epoch: 1, page_changed: false,
      control: { browser_id:id, mode:'agent', control_epoch:1, owner_id:null, controller_session_id:null,
        navigation_mode:'service',owner_control_mode:null,device_scale_factor:1,
        page_revision:1, viewport_epoch:1, width:1,height:1,title:'',url:'http://127.0.0.1:39001/',
        streaming:false,watchers:0,closed:false,owner_lease_expires_at:null,agent_lease_expires_at:null },
      url: 'http://127.0.0.1:39001/',
    };
  };
  const otherArtifact = await f.importImage();
  const grant = await f.issue('browser-images', { browser_ids: ['granted-browser'] });
  const client = await f.bridge(grant);
  const screenshot = (await client.call('browser_screenshot', {
    browser_id: 'granted-browser',
  })) as any;
  const normalized = normalizeToolResult('browser_screenshot', screenshot);
  assert.equal(normalized.images.length, 1);
  assert.equal(normalized.images[0].bytes, MAX_IMAGE_BYTES);
  assert.deepEqual(Buffer.from(normalized.images[0].data, 'base64'), bytes);
  assert.equal(screenshot.data.frames[0].sha256, screenshot.data.hash);
  assert.equal(screenshot.data.image_chunk, undefined);
  assert.equal(captures, 1);
  for (const artifact_id of [screenshot.data.id, otherArtifact.id])
    await assert.rejects(client.call('artifacts_read', { artifact_id, offset: 0, limit: 262144 }), {
      code: 'SCOPE_DENIED',
    });
  assert.deepEqual(f.host.config.grants.find((item) => item.id === grant.id)?.artifact_ids, []);
  await assert.rejects(client.call('browser_screenshot', { browser_id: 'ungranted-browser' }), {
    code: 'SCOPE_DENIED',
  });
  const ungranted = await f.bridge(await f.issue('no-browser-scope'));
  await assert.rejects(ungranted.call('browser_screenshot', { browser_id: 'granted-browser' }), {
    code: 'SCOPE_DENIED',
  });
  assert.equal(captures, 1, 'denied browser IDs must never reach screenshot capture');
  bytes = testPng(MAX_IMAGE_BYTES + 1);
  await assert.rejects(client.call('browser_screenshot', { browser_id: 'granted-browser' }), {
    code: 'OUTPUT_LIMIT',
  });
  assert.deepEqual(f.host.config.grants.find((item) => item.id === grant.id)?.artifact_ids, []);
  assert.equal(
    JSON.stringify(f.host.store.db.prepare('SELECT payload_json FROM events').all()).includes(
      normalized.images[0].data,
    ),
    false,
  );
});

test(
  'Claude runner accepts a legal 1 MiB input image and native echoes beyond the old line and aggregate limits',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const bytes = testPng(MAX_IMAGE_BYTES);
    const fake = await fakeClaude(f.directory, bytes, 7);
    const { offset_ms, actual_offset_ms, ...image } = fake.frame;
    const inputFile = path.join(f.directory, 'large-image-input.json');
    await fs.writeFile(
      inputFile,
      JSON.stringify({
        provider: 'claude',
        executable: process.execPath,
        executable_args: [fake.executable],
        mcp_config: path.join(f.directory, 'unused-mcp.json'),
        prompt: 'Inspect the authorized image',
        monitor_stdin: false,
        timeout_ms: 10000,
        images: [image],
      }),
    );
    const runner = fileURLToPath(
      new URL('../packages/agent-host/src/session-runner.ts', import.meta.url),
    );
    const child = spawn(process.execPath, [runner, inputFile], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const guard = setTimeout(() => child.kill(), 12000);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    }).finally(() => clearTimeout(guard));
    assert.equal(code, 0, stderr);
    const events = stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.equal(events.find((event) => event.type === 'crossnode.exit')?.exit_code, 0);
    assert.equal(events.filter((event) => event.type === 'user').length, 0,
      'the shared runtime consumes input acknowledgements instead of replaying image echoes');
    assert.equal(events.filter((event) => event.method === 'crossnode/promptAnchor').length, 1,
      'repeated native echoes still acknowledge exactly one current input');
    assert.equal(
      events.some((event) => ['LINE_LIMIT', 'OUTPUT_LIMIT'].includes(event.code)),
      false,
    );
    assert.equal(stdout.includes(image.image_base64), false);
    assert.ok(
      Buffer.byteLength(stdout) < 65536,
      'image echoes are omitted before crossing the Coordinator link',
    );
    assert.equal(
      JSON.parse((await fs.readFile(fake.receipt, 'utf8')).trim()).bytes,
      MAX_IMAGE_BYTES,
    );
  },
);
