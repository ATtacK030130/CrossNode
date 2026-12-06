import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  CompactReceiptCollector,
  compactReceiptDashboardUpdate,
  compactReceiptFilename,
  compactReceiptMaxBytes,
  parseCompactReceipt,
  persistCompactReceipt,
} from '../packages/agent-host/src/compact-receipt.ts';

const lease = 'd'.repeat(48),
  sessionId = 'session-compact',
  nativeSessionId = 'native-compact';
const boundary = {
  type: 'system',
  subtype: 'compact_boundary',
  session_id: nativeSessionId,
  uuid: 'boundary-one',
  compact_metadata: { trigger: 'manual', pre_tokens: 234768, post_tokens: 10099 },
};
const result = {
  type: 'result',
  subtype: 'success',
  session_id: nativeSessionId,
  uuid: 'result-one',
  is_error: false,
};
const binding = { lease, sessionId, nativeSessionId };
const complete = { ...binding, status: 'completed', submitted: true };
const secret = 'private-prompt-and-summary-not-for-the-receipt';

function collect(events: Record<string, any>[]) {
  const collector = new CompactReceiptCollector();
  for (const event of events) collector.observe(event);
  return collector;
}

test('missing optional summary preserves confirmed post_tokens while a later boundary invalidates them', () => {
  const collector = collect([boundary, result]);
  collector.setContextUsage(undefined);
  assert.equal(collector.build(complete)?.context_usage?.used_tokens, 10099);
  collector.observe({ ...boundary, uuid: 'later-boundary', compact_metadata: { trigger: 'manual', pre_tokens: 10099 } });
  collector.setContextUsage(undefined);
  collector.observe(result);
  assert.equal(collector.build(complete)?.context_usage, undefined);
});

async function directory(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-compact-receipt-'));
  t.after(async () => {
    const real = await fs.realpath(root);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-compact-receipt-'));
    await fs.rm(real, { recursive: true });
  });
  return root;
}

test('receipt requires an actual terminal result in addition to manual compact evidence', () => {
  assert.equal(collect([boundary]).build(complete), undefined);
  assert.equal(collect([result]).build(complete), undefined);
  assert.equal(collect([boundary, result]).build({ ...complete, status: 'unknown' }), undefined);
  assert.equal(collect([boundary, result]).build({ ...complete, status: 'cancelled' }), undefined);
  assert.equal(collect([boundary, result]).build({ ...complete, submitted: false }), undefined);
  assert.equal(
    collect([boundary, result]).build({ ...complete, nativeSessionId: null }),
    undefined,
  );
  assert.equal(collect([boundary, { ...result, is_error: true }]).build(complete), undefined);
  assert.equal(collect([boundary, { ...result, queued_turn_count: 1 }]).build(complete), undefined);
  assert.equal(
    collect([
      { ...boundary, compact_metadata: { ...boundary.compact_metadata, trigger: 'auto' } },
      result,
    ]).build(complete),
    undefined,
  );
  const receipt = collect([boundary, result]).build(complete)!;
  assert.equal(receipt.status, 'completed');
  assert.deepEqual(receipt.events, [boundary, result]);
  const local = collect([{ ...result, local_command: 'compact' }]).build(complete)!;
  assert.equal(
    local.events.length,
    1,
    'supported CLI versions may explicitly complete a compact without a boundary',
  );
});

test('receipt strips arbitrary native content and rejects mismatched bindings, forged order and unbounded data', () => {
  const receipt = collect([
    {
      ...boundary,
      content: secret,
      compact_metadata: { ...boundary.compact_metadata, summary: secret },
    },
    { ...result, result: secret, prompt: secret, errors: [secret] },
  ]).build(complete)!;
  const source = JSON.stringify(receipt);
  assert.equal(source.includes(secret), false);
  assert.equal(source.includes(lease), false);
  assert.equal(compactReceiptFilename(lease, sessionId).includes(lease), false);
  assert.deepEqual(parseCompactReceipt(Buffer.from(source), binding), receipt);
  for (const expected of [
    { ...binding, lease: 'e'.repeat(48) },
    { ...binding, sessionId: 'another-turn' },
    { ...binding, nativeSessionId: 'another-native' },
  ])
    assert.throws(() => parseCompactReceipt(source, expected));
  assert.throws(() => compactReceiptFilename(lease, '../escape'));
  assert.throws(() => compactReceiptFilename(lease, 'session:alternate-stream'));
  assert.ok(Buffer.byteLength(compactReceiptFilename(lease, 's'.repeat(200))) < 128);
  assert.throws(() => parseCompactReceipt(source + ' '.repeat(compactReceiptMaxBytes), binding));
  assert.throws(() =>
    parseCompactReceipt(JSON.stringify({ ...receipt, summary: secret }), binding),
  );
  assert.throws(() =>
    parseCompactReceipt(JSON.stringify({ ...receipt, events: [result, boundary] }), binding),
  );
  assert.equal(
    collect([boundary, { ...result, session_id: 'wrong-session' }]).build(complete),
    undefined,
  );
});

test('receipt publication is atomic, bounded, private and leaves no temporary file', async (t) => {
  const root = await directory(t),
    receipt = collect([boundary, result]).build(complete)!;
  await persistCompactReceipt(root, lease, receipt);
  const filename = path.join(root, compactReceiptFilename(lease, sessionId));
  assert.deepEqual(parseCompactReceipt(await fs.readFile(filename), binding), receipt);
  assert.ok((await fs.stat(filename)).size < compactReceiptMaxBytes);
  if (process.platform !== 'win32') assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
  assert.deepEqual(await fs.readdir(root), [path.basename(filename)]);
  await assert.rejects(persistCompactReceipt(root, 'f'.repeat(48), receipt));
  assert.deepEqual(await fs.readdir(root), [path.basename(filename)]);
});

test('compact receipt accepts available numeric readings including zero and invalidates old receipts without inventing usage', () => {
  const collector = collect([boundary, result]);
  const reading = { used_tokens: 0, window_tokens: 1000000, used_percent: 0,
    quality: 'reported' as const, observed_at: new Date().toISOString(), model: 'opus' };
  collector.setContextUsage(reading);
  const receipt = collector.build(complete)!;
  assert.deepEqual(parseCompactReceipt(JSON.stringify(receipt), binding).context_usage, reading);
  assert.deepEqual(compactReceiptDashboardUpdate(receipt), {
    version: 1, provider: 'claude', native_session_id: nativeSessionId, observed_at: reading.observed_at,
    model: 'opus', context: { used_tokens: 0, window_tokens: 1000000, used_percent: 0, quality: 'reported' },
  });
  for (const invalid of [{ ...reading, used_tokens: -1 }, { ...reading, used_tokens: null },
    { ...reading, quality: 'unavailable' }, { ...reading, categories: [{ name: secret }] }]) {
    assert.throws(() => parseCompactReceipt(JSON.stringify({ ...receipt, context_usage: invalid }), binding));
  }
  const old = collect([{ ...result, local_command: 'compact' }]).build(complete)!;
  const update = compactReceiptDashboardUpdate(parseCompactReceipt(JSON.stringify(old), binding));
  assert.equal(update.context?.used_tokens, null);
  assert.equal(update.context?.reason, 'compacted');
  assert.equal(update.observed_at, old.completed_at);
  assert.equal(update.quota, undefined); assert.equal(update.speed, undefined);
  const replaced = collect([boundary, result]);
  assert.equal(replaced.build(complete)?.context_usage?.used_tokens, 10099);
  replaced.observe({ ...boundary, compact_metadata: { trigger: 'manual', pre_tokens: 99999 } });
  assert.equal(replaced.build(complete)?.context_usage, undefined, 'a later boundary without post_tokens cannot inherit a prior post reading');
});

async function workerFixture(t: TestContext, scenario: string) {
  const root = await directory(t),
    command = path.join(root, 'command.json'),
    bootstrap = path.join(root, 'bootstrap.json');
  const fake = path.join(root, 'fake-claude.mjs'),
    log = path.join(root, 'calls.jsonl');
  const token = path.join(root, 'source.token'),
    bridge = path.join(root, 'source.bridge.json'),
    mcp = path.join(root, 'source.mcp.json');
  const receiptFile = path.join(root, compactReceiptFilename(lease, sessionId));
  await fs.writeFile(token, 'synthetic-token'.repeat(5));
  await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
  await fs.writeFile(
    mcp,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['unused-fixture.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: bridge },
        },
      },
    }),
  );
  await fs.writeFile(
    bootstrap,
    JSON.stringify({
      command_file: command,
      runtime_directory: root,
      parent_stdin: true,
      protocol_version: 3,
      control_lease: lease,
    }),
  );
  if (scenario === 'write-failure') await fs.mkdir(receiptFile);
  await fs.writeFile(
    fake,
    `
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const scenario=${JSON.stringify(scenario)}, native=${JSON.stringify(nativeSessionId)};
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
createInterface({input:process.stdin}).on('close',()=>process.exit(0)).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request'){
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[{name:'compact',builtin:true}]}}});return;
 }
 if(m.type!=='user')return;
 appendFileSync(${JSON.stringify(log)},JSON.stringify({uuid:m.uuid,text:m.message.content[0].text})+'\\n');
 send({type:'system',subtype:'init',session_id:native});send({...m,session_id:native});
 if(!['missing-boundary','local-command'].includes(scenario))send(${JSON.stringify(boundary)});
 if(scenario==='lost-after-boundary'){process.exit(7);return;}
 send({...${JSON.stringify(result)},is_error:scenario==='failed',result:${JSON.stringify(secret)},
  ...(scenario==='local-command'?{local_command:'compact'}:{})});
});`,
  );
  const worker = spawn(
    process.execPath,
    [
      fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url)),
      bootstrap,
    ],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let closed = false,
    buffer = '',
    stderr = '';
  const frames: Record<string, any>[] = [],
    receiptAtResult: (string | null)[] = [];
  const done = new Promise<void>((resolve) =>
    worker.once('close', () => {
      closed = true;
      resolve();
    }),
  );
  // This cleanup is registered after the directory cleanup; node:test executes
  // these in registration order, so stop the worker explicitly in the test.
  const close = async () => {
    worker.stdin.end();
    const timer = setTimeout(() => worker.kill(), 2000);
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  };
  worker.stdout.on('data', (bytes: Buffer) => {
    buffer += bytes.toString('utf8');
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const frame = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      frames.push(frame);
      if (frame.type === 'crossnode.runtime.event' && frame.event?.type === 'result') {
        try {
          receiptAtResult.push(readFileSync(receiptFile, 'utf8'));
        } catch {
          receiptAtResult.push(null);
        }
      }
    }
  });
  worker.stderr.on('data', (bytes: Buffer) => {
    stderr += bytes;
  });
  const until = async (predicate: () => boolean) => {
    for (let n = 0; n < 600; n++) {
      if (predicate()) return;
      if (closed) throw Error('Fixture worker exited: ' + stderr);
      await delay(10);
    }
    throw Error('Fixture worker did not settle: ' + stderr);
  };
  const send = async () => {
    await fs.writeFile(
      command + '.tmp',
      JSON.stringify({
        id: sessionId,
        input: {
          provider: 'claude',
          executable: process.execPath,
          executable_args: [fake],
          mcp_config: mcp,
          prompt: '/compact',
          control: 'compact',
          resume: nativeSessionId,
        },
      }),
    );
    await fs.rename(command + '.tmp', command);
  };
  try {
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.ready'));
    await send();
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.done'));
    await send();
    await delay(100);
    const calls = (await fs.readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.length, 1, 'the worker never retries the accepted compact');
    assert.equal(frames.filter((frame) => frame.type === 'crossnode.runtime.done').length, 1);
    assert.equal(calls[0].text, '/compact');
    return {
      root,
      receiptFile,
      frames,
      receiptAtResult,
      terminal: frames.find((frame) => frame.type === 'crossnode.runtime.done')!,
    };
  } finally {
    await close();
  }
}

for (const scenario of ['normal', 'local-command'])
  test(
    `real worker persists ${scenario} compact before result and done`,
    { timeout: 12000 },
    async (t) => {
      const fixture = await workerFixture(t, scenario);
      assert.equal(fixture.terminal.status, 'completed');
      assert.equal(fixture.terminal.model_started, true);
      assert.equal(fixture.receiptAtResult.length, 1);
      const receipt = parseCompactReceipt(fixture.receiptAtResult[0]!, binding);
      assert.equal(receipt.events.at(-1)?.type, 'result');
      assert.equal(JSON.stringify(receipt).includes(secret), false);
      assert.equal(
        (await fs.readdir(fixture.root)).some((name) => name.endsWith('.tmp')),
        false,
      );
    },
  );

for (const scenario of ['missing-boundary', 'failed', 'lost-after-boundary'])
  test(
    `real worker refuses a completion receipt for ${scenario}`,
    { timeout: 12000 },
    async (t) => {
      const fixture = await workerFixture(t, scenario);
      assert.equal(
        fixture.terminal.status,
        scenario === 'lost-after-boundary' ? 'unknown' : 'failed',
      );
      await assert.rejects(fs.stat(fixture.receiptFile), { code: 'ENOENT' });
    },
  );

test(
  'receipt disk failure keeps the confirmed live result without replaying compact',
  { timeout: 12000 },
  async (t) => {
    const fixture = await workerFixture(t, 'write-failure');
    assert.equal(fixture.terminal.status, 'completed');
    assert.deepEqual(fixture.receiptAtResult, [null]);
    assert.equal(
      fixture.frames.some(
        (frame) =>
          frame.type === 'crossnode.runtime.stderr' &&
          frame.text.includes('could not be persisted'),
      ),
      true,
    );
    assert.equal(
      (await fs.readdir(fixture.root)).some((name) => name.endsWith('.tmp')),
      false,
    );
  },
);
