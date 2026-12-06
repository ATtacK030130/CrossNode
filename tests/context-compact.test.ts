import {seedLegacyApproval} from './helpers/legacy-approval.ts';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { toolMcpResult } from '../packages/mcp-bridge/src/content.ts';
import { presentToolResult } from '../packages/contracts/src/tool-presentation.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import type { HostConfig, ToolName } from '../packages/contracts/src/index.ts';

async function setup(t: TestContext, configure?: (config: HostConfig) => void) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-compact-context-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  configure?.(fixture.config);
  const host = await Host.open(fixture.config);
  const endpoint = await host.listen();
  const bridge = new BridgeClient({ endpoint, token_file: fixture.tokenFile });
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-compact-context-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    ...fixture,
    host,
    call: async (tool: ToolName, args: Record<string, unknown> = {}) =>
      (await bridge.call(tool, args)) as { data: any },
  };
}

async function waitFor<T>(read: () => T | Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw new Error('Compact context fixture did not reach the required state.');
}

test('Bridge compact writes retain full local evidence, exact-key identity and legacy Owner responses', async (t) => {
  const f = await setup(t);
  const content = Array.from(
    { length: 1000 },
    (_, i) => `line ${i}: ORIGINAL_LARGE_CONTENT\n`,
  ).join('');
  const intent = {
    files: [{ path: 'large.txt', expected_hash: null, content }],
    idempotency_key: 'create-large',
  };
  const compact = await f.call('changes_apply', intent);
  assert.equal(compact.data.status, 'succeeded');
  assert.equal(Object.hasOwn(compact.data.result.files[0], 'diff'), false);
  assert.equal(compact.data.result.files[0].after_hash, hash(Buffer.from(content)));
  assert.equal(await fs.readFile(path.join(f.root, 'large.txt'), 'utf8'), content);
  const stored = f.host.store.localGet(compact.data.id);
  assert.ok((stored.result as any).files[0].diff.includes('ORIGINAL_LARGE_CONTENT'));
  const full = await f.call('changes_apply', { ...intent, response_detail: 'full' });
  assert.equal(full.data.id, compact.data.id);
  assert.deepEqual(full.data, stored);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length / 20);
  const details = await f.call('changes_get', { operation_id: compact.data.id });
  assert.equal(details.data.result.files[0].diff, (stored.result as any).files[0].diff);
  const compactReplay = await f.call('changes_apply', { ...intent, response_detail: 'compact' });
  assert.equal(compactReplay.data.id, compact.data.id);
  assert.equal(f.host.store.operationCount(), 1);
  assert.equal(
    Object.hasOwn(f.host.store.operationRequest(compact.data.id), 'response_detail'),
    false,
  );
  const raw = (await f.host.invoke(f.token, {
    protocol_version: '0.1',
    tool: 'operations_get',
    arguments: { operation_id: compact.data.id },
  })) as any;
  assert.deepEqual(raw.data, stored);
  const owner = (await f.host.invokeLocalOwner({
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: 'owner.txt', expected_hash: null, content }],
      idempotency_key: 'owner-create',
    },
  })) as any;
  assert.ok(owner.data.result.files[0].diff.includes('ORIGINAL_LARGE_CONTENT'));
});

test('Literal replacements preserve version checks and exact approval identity', async (t) => {
  const f = await setup(t);
  const original = '\uFEFFfirst\r\nunique target\r\nlast\r\n';
  await fs.writeFile(path.join(f.root, 'literal.txt'), original);
  const version = hash(Buffer.from(original));
  const replacement = {
    path: 'literal.txt',
    expected_hash: version,
    replacements: [{ old_text: 'unique target', new_text: 'changed target' }],
  };
  const preview = await f.call('changes_preview', { files: [replacement] });
  assert.ok(preview.data.files[0].diff.includes('changed target'));
  assert.equal(await fs.readFile(path.join(f.root, 'literal.txt'), 'utf8'), original);
  const stale = await f.call('changes_apply', {
    files: [{ ...replacement, expected_hash: 'sha256:' + '0'.repeat(64) }],
    idempotency_key: 'stale-literal',
  });
  assert.equal(stale.data.status, 'failed');
  assert.equal(stale.data.result.error.code, 'VERSION_CONFLICT');
  const absent = await f.call('changes_apply', {
    files: [{ ...replacement, replacements: [{ old_text: 'absent target', new_text: 'wrong' }] }],
    idempotency_key: 'absent-literal',
  });
  assert.equal(absent.data.status, 'failed');
  assert.equal(await fs.readFile(path.join(f.root, 'literal.txt'), 'utf8'), original);
  f.host.config.grants[0].approval_tools = ['changes_apply'];
  const intent = { files: [replacement], idempotency_key: 'approved-literal' };
  const accepted = await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',intent);
  assert.ok(accepted);
  const masked = f.host.store.pendingApprovals().find((item) => item.operation_id === accepted.id)!;
  const maskedFile = (masked.request.files as any[])[0];
  assert.equal(Object.hasOwn(maskedFile.replacements[0], 'old_text'), false);
  assert.equal(Object.hasOwn(maskedFile.replacements[0], 'new_text'), false);
  assert.equal(maskedFile.replacements[0].old_text_hash, hash('unique target'));
  assert.equal(maskedFile.replacements[0].new_text_hash, hash('changed target'));
  assert.equal(maskedFile.replacement_count, 1);
  assert.equal(await fs.readFile(path.join(f.root, 'literal.txt'), 'utf8'), original);
  await f.host.decideApproval(accepted.id, true, 'Synthetic literal replacement approved');
  const applied = await f.call('changes_apply',intent);
  assert.equal(applied.data.status, 'succeeded');
  assert.equal(applied.data.id, accepted.id);
  assert.equal(Object.hasOwn(applied.data.result.files[0], 'diff'), false);
  assert.equal(
    await fs.readFile(path.join(f.root, 'literal.txt'), 'utf8'),
    original.replace('unique target', 'changed target'),
  );
  const repeated = await f.call('changes_apply', { ...intent, response_detail: 'full' });
  assert.equal(repeated.data.id, accepted.id);
  assert.ok(repeated.data.result.files[0].diff.includes('changed target'));
});

test('Browser presentation choices preserve the stored approval request and operation identity', async (t) => {
  const f = await setup(t);
  f.host.config.grants[0].approval_tools = ['browser_action'];
  const snapshots: unknown[] = [];
  f.host.scopedResourceTool = async (_grant, tool, args) => {
    assert.equal(tool, 'browser_action');
    snapshots.push(args.snapshot);
    return {
      browser_id: 'fixture-browser',
      detail: 'full',
      text: 'PAGE'.repeat(2000),
      elements: [],
    };
  };
  const intent = {
    browser_id: 'fixture-browser',
    action: 'click',
    selector: '#fixture',
    idempotency_key: 'browser-present',
    snapshot: { detail: 'full', selector: '#region' },
  };
  const accepted = await seedLegacyApproval(f.host,f.host.config.grants[0],'browser_action',intent);
  assert.ok(accepted);
  assert.deepEqual(f.host.store.operationRequest(accepted.id).snapshot, intent.snapshot);
  await f.host.decideApproval(accepted.id, true, 'Synthetic scoped browser approval');
  assert.equal((await f.call('browser_action',intent)).data.status,'succeeded');
  assert.deepEqual(snapshots, [intent.snapshot]);
  const repeated = await f.call('browser_action', {
    ...intent,
    response_detail: 'full',
    snapshot: { detail: 'compact' },
  });
  assert.equal(repeated.data.id, accepted.id);
  assert.equal(snapshots.length, 1);
});

test('Command status omits logs while retaining live and terminal evidence and output cursors', async (t) => {
  const stdout = 'stdout 中💡\n',
    stderr = 'stderr 中💡\n';
  const f = await setup(t, (config) => {
    config.command_profiles.find((profile) => profile.id === 'probe')!.args = [
      '-e',
      `process.stdout.write(${JSON.stringify(stdout)});process.stderr.write(${JSON.stringify(stderr)});setTimeout(()=>{},1500);`,
    ];
  });
  const started = await f.call('commands_start', {
    profile_id: 'probe',
    idempotency_key: 'compact-command',
  });
  await waitFor(
    () => f.host.commands.running.get(started.data.id)?.output(),
    (output) => output?.stdout === stdout && output?.stderr === stderr,
  );
  const running = await f.call('commands_status', { operation_id: started.data.id });
  assert.equal(running.data.status, 'running');
  assert.equal(running.data.result.exit_code, null);
  assert.equal(running.data.result.output.stdout_end_offset, stdout.length);
  assert.equal(Object.hasOwn(running.data.result, 'stdout'), false);
  const first = await f.call('commands_output', { operation_id: started.data.id, limit: 3 });
  const rest = await f.call('commands_output', {
    operation_id: started.data.id,
    stdout_offset: first.data.next_stdout_offset,
    stderr_offset: first.data.next_stderr_offset,
  });
  assert.equal(first.data.stdout + rest.data.stdout, stdout);
  assert.equal(first.data.stderr + rest.data.stderr, stderr);
  await waitFor(
    () => f.host.store.localGet(started.data.id),
    (op) => op.status !== 'running' && op.status !== 'accepted',
  );
  const complete = await f.call('commands_status', { operation_id: started.data.id });
  assert.equal(complete.data.status, 'succeeded');
  assert.equal(complete.data.result.exit_code, 0);
  assert.equal(complete.data.result.timed_out, false);
  assert.equal(complete.data.result.output.stderr_end_offset, stderr.length);
  assert.equal(Object.hasOwn(complete.data.result, 'stdout'), false);
  const full = await f.call('operations_get', {
    operation_id: started.data.id,
    response_detail: 'full',
  });
  assert.equal(full.data.result.stdout, stdout);
  assert.equal(full.data.result.stderr, stderr);
});

test('Compact unknown and partial results retain failure evidence without mutating stored data', () => {
  for (const status of ['unknown', 'partial']) {
    const source = {
      execution_node_id: 'fixture',
      workspace_id: 'fixture',
      data: {
        id: 'op-fixture',
        tool: 'changes_apply',
        status,
        result: {
          error: { code: 'STATE_UNKNOWN', message: 'Inspect before retrying' },
          files: [
            {
              path: 'file.txt',
              status: 'applied',
              after_hash: 'sha256:' + '0'.repeat(64),
              diff: 'LARGE_DIFF'.repeat(1000),
            },
          ],
        },
      },
    };
    const original = JSON.stringify(source);
    const compact = presentToolResult('operations_get', source, 'compact') as typeof source;
    assert.equal(compact.data.status, status);
    assert.deepEqual(compact.data.result.error, source.data.result.error);
    assert.equal(compact.data.result.files[0].status, 'applied');
    assert.equal(Object.hasOwn(compact.data.result.files[0], 'diff'), false);
    // Reading evidence succeeded; unknown/partial remains in the operation,
    // rather than making the observation itself a second tool failure.
    assert.equal(toolMcpResult('operations_get', compact).isError, false);
    assert.equal(JSON.stringify(source), original);
  }
});
