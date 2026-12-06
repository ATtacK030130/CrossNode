import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { testPng } from './fixtures/png.ts';
import { MAX_MEDIA_IMAGE_BYTES, MAX_MEDIA_TOTAL_BYTES } from '../packages/mcp-bridge/src/content.ts';

const ffmpeg = fileURLToPath(new URL('../dist/native/media-tools/ffmpeg.exe', import.meta.url));
async function convert(args: string[], input?: Buffer) {
  const process = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-threads', '1', ...args],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [], errors: Buffer[] = [];
  process.stdout.on('data', chunk => chunks.push(chunk));
  process.stderr.on('data', chunk => errors.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    process.once('error', reject);
    process.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(Buffer.concat(errors).toString())));
  });
  process.stdin.end(input);
  return done;
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-media-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].modes = ['read'];
  fixture.config.grants[0].command_profiles = [];
  const base64 = testPng().toString('base64');
  const commandToken = randomBytes(32).toString('base64url');
  const commandTokenFile = path.join(fixture.base, 'command.token');
  await fs.writeFile(commandTokenFile, commandToken, { mode: 0o600 });
  fixture.config.command_profiles.push({ id: 'base64-print', executable: process.execPath,
    args: ['-e', 'console.log(' + JSON.stringify(base64) + ')'], timeout_ms: 10000, max_output_bytes: 65536 });
  fixture.config.grants.push({ ...fixture.config.grants[0], id: 'command-grant', session_id: 'command-session',
    token_hash: tokenHash(commandToken), modes: ['read', 'execute'], command_profiles: ['base64-print'] });
  const host = await Host.open(fixture.config);
  const endpoint = await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-connections'), allowQuotaReads: false });
  await backend.initialize();
  const now = new Date().toISOString();
  // This association exercises the production receipt logger without launching any Agent.
  backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('p0-session', fixture.config.workspace.id, 'local', 'p0-developer', 'claude',
      'media-metadata-session', 'fixture', '{}', 'succeeded', now, now);
  const clients: Client[] = [];
  const additionalHosts: Host[] = [];
  const stderr: string[] = [];
  const connect = async (config: Record<string, unknown>) => {
    const configFile = path.join(fixture.base, 'bridge-' + clients.length + '.json');
    await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
    const client = new Client({ name: 'media-api-test', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
      env: { ...commandEnvironment() as Record<string, string>, CROSSNODE_BRIDGE_CONFIG: configFile }, stderr: 'pipe' });
    transport.stderr?.on('data', chunk => stderr.push(chunk.toString()));
    clients.push(client);
    await client.connect(transport);
    return client;
  };
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await backend.close();
    await host.close();
    await Promise.all(additionalHosts.map(value => value.close()));
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-media-api-'));
    await fs.rm(real, { recursive: true });
  });
  const client = await connect({ endpoint, token_file: fixture.tokenFile });
  const bridge = new BridgeClient({ endpoint, token_file: fixture.tokenFile });
  return { directory, fixture, host, backend, endpoint, client, bridge, connect, commandTokenFile, stderr, additionalHosts,
    call: async (name: string, args: Record<string, unknown>) => await client.callTool({ name, arguments: args }) as any };
}

function images(result: any) {
  assert.equal(result.isError, false, JSON.stringify(result.content));
  return result.content.filter((block: any) => block.type === 'image') as Array<{ mimeType: string; data: string }>;
}
function denied(result: any, code?: string) {
  assert.equal(result.isError, true);
  assert.ok(!result.content.some((block: any) => block.type === 'image'));
  if (code) assert.match(JSON.stringify(result.content), new RegExp(code));
}

test('read-only images cross real MCP as unchanged complete PNGs without leaking image bodies into receipts',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const f = await setup(t);
    const first = testPng(1024 * 1024 + 1), second = testPng(256);
    await fs.writeFile(path.join(f.fixture.root, 'first.png'), first);
    await fs.writeFile(path.join(f.fixture.root, 'second.png'), second);
    const listed = (await f.client.listTools()).tools.map(tool => tool.name);
    assert.ok(listed.includes('images_read') && listed.includes('video_frames'));
    const result = await f.call('images_read', { paths: ['second.png', 'first.png'] });
    const blocks = images(result);
    assert.deepEqual(blocks.map(block => block.mimeType), ['image/png', 'image/png']);
    assert.deepEqual(blocks.map(block => Buffer.from(block.data, 'base64')), [second, first]);
    assert.deepEqual(result.structuredContent.data.frames.map((frame: any) => frame.source_path), ['second.png', 'first.png']);
    const direct = ((await f.bridge.call('images_read', { paths: ['first.png'] })) as { data: any }).data;
    assert.equal(direct.frames[0].image_base64, blocks[1].data, 'the stdio hop preserves the Host PNG exactly');
    assert.deepEqual(await convert(['-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], first), Buffer.from([255, 0, 0]));
    for (const body of [JSON.stringify(result.structuredContent), JSON.stringify(result.content.filter((block: any) => block.type === 'text'))]) {
      assert.ok(!body.includes(first.toString('base64')) && !body.includes(second.toString('base64')));
    }
    const receipts = f.backend.db.prepare("SELECT payload_json FROM session_events WHERE session_id='p0-session' AND kind='host.tool_result'").all();
    assert.ok(receipts.length >= 2, 'the real Coordinator observer persisted metadata-only receipts');
    assert.ok(!JSON.stringify(receipts).includes(first.toString('base64')));
    assert.ok(!JSON.stringify(f.host.store.db.prepare('SELECT payload_json FROM events').all()).includes(first.toString('base64')));
    assert.ok(!f.stderr.join('').includes(first.toString('base64')));
    denied(await f.call('files_read', { paths: ['first.png'] }), 'PATH_UNSUPPORTED');
    for (const args of [{ paths: ['first.png', 'first.png', 'first.png', 'first.png'] },
      { paths: ['first.png'], crop: { x: 0, y: 0, width: 0, height: 1 } }]) denied(await f.call('images_read', args));
    assert.equal(result.structuredContent.data.frames[1].encoding, 'original');
    assert.equal(result.structuredContent.data.frames[1].original_preserved, true);
    await fs.writeFile(path.join(f.fixture.root, 'broken.png'), first.subarray(0, 30));
    denied(await f.call('images_read', { paths: ['first.png', 'broken.png'] }));
    assert.equal(images(await f.call('images_read', { paths: ['first.png'] }))[0].data, first.toString('base64'), 'decoder failures release the read slot');
    assert.equal(f.backend.sessions.live.size, 0);
  });

test('high-fidelity JPEG viewing copies cross real MCP with matching MIME and metadata-only receipts',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const f = await setup(t), width = 1600, height = 1000;
    const pixels = randomBytes(width * height * 3);
    const original = await convert(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-video_size', `${width}x${height}`,
      '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], pixels);
    assert.ok(original.length > MAX_MEDIA_IMAGE_BYTES);
    await fs.writeFile(path.join(f.fixture.root, 'dense.png'), original);
    await fs.writeFile(path.join(f.fixture.root, 'plain.png'), testPng());
    const result = await f.call('images_read', { paths: ['plain.png', 'dense.png'] });
    const blocks = images(result);
    assert.deepEqual(blocks.map(block => block.mimeType), ['image/png', 'image/jpeg']);
    const meta = result.structuredContent.data.frames[1], jpeg = Buffer.from(blocks[1].data, 'base64');
    assert.deepEqual([meta.width, meta.height, meta.resized], [width, height, false]);
    assert.equal(meta.encoding, 'jpeg'); assert.equal(meta.mime_type, 'image/jpeg');
    assert.equal(meta.sha256, 'sha256:' + createHash('sha256').update(jpeg).digest('hex'));
    assert.equal(meta.bytes, jpeg.length);
    assert.ok(jpeg.length <= MAX_MEDIA_IMAGE_BYTES);
    assert.ok(result.structuredContent.data.frames.reduce((sum: number, frame: any) => sum + frame.bytes, 0) <= MAX_MEDIA_TOTAL_BYTES);
    const decoded = await convert(['-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], jpeg);
    assert.equal(decoded.length, width * height * 3, 'MCP JPEG contains a complete decodable frame');
    for (const stored of [JSON.stringify(result.structuredContent), JSON.stringify(result.content.filter((block: any) => block.type === 'text')),
      JSON.stringify(f.backend.db.prepare("SELECT payload_json FROM session_events WHERE session_id='p0-session'").all()),
      JSON.stringify(f.host.store.db.prepare('SELECT payload_json FROM events').all()), f.stderr.join('')])
      assert.ok(!stored.includes(blocks[1].data), 'image payload never leaks into metadata or persistent receipts');
    assert.deepEqual(await fs.readFile(path.join(f.fixture.root, 'dense.png')), original);
    await fs.writeFile(path.join(f.fixture.root, 'broken.jpg'), jpeg.subarray(0, jpeg.length - 8));
    denied(await f.call('images_read', { paths: ['broken.jpg'] }), 'INVALID_IMAGE_RESULT');
    assert.equal(f.backend.sessions.live.size, 0);
  });

test('video frame requests retain requested time order, decode real pixels and report crop/scale metadata',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const f = await setup(t), width = 320, height = 240;
    const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    const pixels = Buffer.concat(colors.map(color => {
      const frame = Buffer.alloc(width * height * 3);
      for (let offset = 0; offset < frame.length; offset += 3) frame.set(color, offset);
      return frame;
    }));
    const video = path.join(f.fixture.root, 'colors.mkv');
    await convert(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-video_size', '320x240', '-framerate', '1', '-i', 'pipe:0',
      '-frames:v', '3', '-c:v', 'ffv1', '-y', video], pixels);
    const result = await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [2000, 0, 1000] });
    const blocks = images(result);
    assert.equal(blocks.length, 3);
    assert.deepEqual(result.structuredContent.data.frames.map((frame: any) => frame.requested_timestamp_ms), [2000, 0, 1000]);
    for (const [index, color] of [colors[2], colors[0], colors[1]].entries()) {
      const raw = await convert(['-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], Buffer.from(blocks[index].data, 'base64'));
      assert.equal(raw.length, width * height * 3);
      assert.deepEqual([...raw.subarray(0, 3)], color);
      assert.deepEqual([...raw.subarray(raw.length - 3)], color);
      assert.equal(result.structuredContent.data.frames[index].source_path, 'colors.mkv');
      assert.ok(!JSON.stringify(result.structuredContent).includes(blocks[index].data));
    }
    const cropped = await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [1000],
      crop: { x: 32, y: 16, width: 256, height: 192 }, max_width: 128 });
    const cropImage = images(cropped)[0], meta = cropped.structuredContent.data.frames[0];
    assert.deepEqual([meta.source_width, meta.source_height, meta.width, meta.height], [320, 240, 128, 96]);
    assert.deepEqual(meta.crop, { x: 32, y: 16, width: 256, height: 192 });
    assert.equal(meta.resized, true);
    const raw = await convert(['-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], Buffer.from(cropImage.data, 'base64'));
    assert.equal(raw.length, 128 * 96 * 3);
    assert.deepEqual([...raw.subarray(0, 3)], colors[1]);
    denied(await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [0, 1, 2, 3] }));
    denied(await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [-1] }));
    denied(await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [0], crop: { x: 319, y: 0, width: 2, height: 2 } }));
    assert.equal(images(await f.call('video_frames', { path: 'colors.mkv', timestamps_ms: [0] })).length, 1);
    assert.equal(f.backend.sessions.live.size, 0);
  });

test('media reads preserve project and grant boundaries while base64 command output remains plain text',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const f = await setup(t), png = testPng();
    const outside = path.join(f.directory, 'outside.png'); await fs.writeFile(outside, png);
    await fs.writeFile(path.join(f.fixture.root, 'inside.png'), png);
    denied(await f.call('images_read', { paths: [outside] }), 'SCOPE_DENIED');
    denied(await f.call('images_read', { paths: ['../../outside.png'] }), 'SCOPE_DENIED');
    denied(await f.call('video_frames', { path: '../../outside.png', timestamps_ms: [0] }), 'SCOPE_DENIED');
    await fs.link(outside, path.join(f.fixture.root, 'linked.png'));
    denied(await f.call('images_read', { paths: ['linked.png'] }), 'PATH_UNSUPPORTED');
    const foreign = await createFixture(path.join(f.directory, 'other'));
    foreign.config.workspace.id = 'other-project'; foreign.config.grants[0].workspace_id = 'other-project';
    const foreignHost = await Host.open(foreign.config), foreignEndpoint = await foreignHost.listen();
    f.additionalHosts.push(foreignHost);
    const cross = await f.connect({ endpoint: foreignEndpoint, token_file: f.fixture.tokenFile });
    const crossed = await cross.callTool({ name: 'images_read', arguments: { paths: ['inside.png'] } });
    denied(crossed, 'AUTH_REQUIRED');
    const commands = await f.connect({ endpoint: f.endpoint, token_file: f.commandTokenFile });
    const started = await commands.callTool({ name: 'commands_start', arguments: { profile_id: 'base64-print', idempotency_key: 'base64-fixture' } });
    const operation = (started.structuredContent as any).data;
    let status: any;
    do { status = await commands.callTool({ name: 'commands_status', arguments: { operation_id: operation.id, wait_ms: 1000, response_detail: 'full' } }); }
    while ((status.structuredContent as any).data.status === 'running');
    assert.equal((status.structuredContent as any).data.status, 'succeeded');
    assert.equal((status.content as any[]).filter(block => block.type === 'image').length, 0);
    assert.ok(JSON.stringify(status.content).includes(png.toString('base64')), 'base64 printed by a command is ordinary output, not an implicit image tool');
    await f.host.revokeGrant('p0-developer', 'session_cancelled');
    denied(await f.call('images_read', { paths: ['inside.png'] }), 'GRANT_REVOKED');
    denied(await f.call('video_frames', { path: 'missing.mkv', timestamps_ms: [0] }), 'GRANT_REVOKED');
    assert.equal(f.backend.sessions.live.size, 0);
  });
