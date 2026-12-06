import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Host } from '../packages/p0-host/src/host.ts';
import type { RevocationReason } from '../packages/p0-host/src/store.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-approval-life-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].approval_tools = ['changes_apply', 'commands_start'];
  let host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(actual, path.resolve(directory));
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-approval-life-'));
    await fs.rm(actual, { recursive: true });
  });
  const request = (key = 'change', filename = 'result.txt') => ({
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: filename, expected_hash: null, content: 'Approved exactly once' }],
      idempotency_key: key,
    },
  });
  return {
    fixture,
    get host() {
      return host;
    },
    request,
    async pending(key = 'change') {
      return seedLegacyApproval(host,host.config.grants[0],'changes_apply',request(key,key+'.txt').arguments);
    },
    async reopen() {
      const config = host.config;
      await host.close();
      host = await Host.open(config);
    },
  };
}

test('an exact pending operation remains approvable after normal CLI cleanup without retaining its token grant', async (t) => {
  const f = await setup(t),
    grant = f.host.config.grants[0];
  f.host.startSessionLease(grant.id, grant.session_id);
  const op = await f.pending();
  f.host.endSessionLease(grant.id, grant.session_id);
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
  f.host.config.grants = [];
  const approval = new LocalControl(f.host).approval(op.id, true);
  assert.equal(approval.session_id, grant.session_id);
  assert.equal(approval.revalidation_required, false);
  const envelope = f.host.store.approvalEnvelope(op.id)!;
  assert.equal('token_hash' in envelope.grant, false);
  assert.equal(
    ((await f.host.decideApproval(op.id, true, 'Approve exact saved operation')) as any).data
      .status,
    'succeeded',
  );
  assert.equal(
    await fs.readFile(path.join(f.fixture.root, 'change.txt'), 'utf8'),
    'Approved exactly once',
  );
  assert.equal(f.host.store.revoked(grant.id), true);
});

test('normal Host close preserves pending approval but never executes it during reopen', async (t) => {
  const f = await setup(t),
    grant = f.host.config.grants[0];
  f.host.startSessionLease(grant.id, grant.session_id);
  const op = await f.pending();
  await f.reopen();
  assert.equal(f.host.store.localGet(op.id).status, 'awaiting_approval');
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'change.txt')), { code: 'ENOENT' });
  await f.host.decideApproval(op.id, true, 'Owner chooses to continue after reopening');
  assert.equal(f.host.store.localGet(op.id).status, 'succeeded');
});

test('duplicate and concurrent approval decisions consume one execution and do not overwrite later user edits', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  let writes = 0;
  const original = f.host.files.apply.bind(f.host.files);
  t.mock.method(f.host.files, 'apply', async (...args: Parameters<typeof original>) => {
    writes++;
    return original(...args);
  });
  await Promise.all([
    f.host.decideApproval(op.id, true, 'first'),
    f.host.decideApproval(op.id, true, 'duplicate'),
  ]);
  assert.equal(writes, 1);
  assert.equal(f.host.store.localGet(op.id).status, 'succeeded');
  await fs.writeFile(path.join(f.fixture.root, 'change.txt'), 'Later user edit');
  await f.host.decideApproval(op.id, true, 'retry after response loss');
  assert.equal(writes, 1);
  assert.equal(
    await fs.readFile(path.join(f.fixture.root, 'change.txt'), 'utf8'),
    'Later user edit',
  );
});

for (const reason of [
  'owner_revoked',
  'session_cancelled',
  'task_cancelled',
  'permission_changed',
  'authorization_invalid',
] as RevocationReason[])
  test(`explicit ${reason} cancels pending operation and cannot be downgraded by normal cleanup`, async (t) => {
    const f = await setup(t),
      op = await f.pending(),
      grant = f.host.config.grants[0];
    f.host.store.revoke(grant.id, reason);
    f.host.store.revoke(grant.id, 'session_finished');
    assert.equal(f.host.store.revocationReason(grant.id), reason);
    assert.equal(f.host.store.localGet(op.id).status, 'cancelled');
    await assert.rejects(f.host.decideApproval(op.id, true, 'Do not revive'), {
      code: 'GRANT_REVOKED',
    });
    await assert.rejects(f.host.revalidateApproval(op.id, op.request_hash), {
      code: 'VERSION_CONFLICT',
    });
    assert.equal(f.host.store.pendingApprovals().length, 0);
  });

test('denial is repeatable and terminal without executing the proposed operation', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  await f.host.decideApproval(op.id, false, 'No');
  await f.host.decideApproval(op.id, false, 'Repeat No');
  assert.equal(f.host.store.localGet(op.id).status, 'denied');
  await assert.rejects(f.host.decideApproval(op.id, true, 'Opposite choice'), {
    code: 'VERSION_CONFLICT',
  });
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'change.txt')), { code: 'ENOENT' });
  assert.equal(
    f.host.store.approvalOutcomes(f.fixture.config.grants[0].id)[0].approval_state,
    'denied',
  );
});

test('an approved but provably unstarted operation survives recovery and runs only on explicit continuation', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.decideApproval(op.id, true, 'Durable user decision before interruption');
  assert.equal(f.host.store.approval(op.id)!.execution_state, 'not_started');
  await f.reopen();
  assert.equal(f.host.store.localGet(op.id).status, 'accepted');
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'change.txt')), { code: 'ENOENT' });
  await f.host.decideApproval(op.id, true, 'Continue original approved action');
  assert.equal(f.host.store.localGet(op.id).status, 'succeeded');
});

test('an interrupted claimed operation becomes unknown and cannot be replayed by repeated approval', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.decideApproval(op.id, true, 'Approved');
  assert.equal(f.host.store.claimApprovedOperation(op.id), true);
  await f.reopen();
  assert.equal(f.host.store.localGet(op.id).status, 'unknown');
  assert.equal(
    ((await f.host.decideApproval(op.id, true, 'Retry response')) as any).data.status,
    'unknown',
  );
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'change.txt')), { code: 'ENOENT' });
});

test('a failure after durable decision but before claim is recoverable without inventing another operation', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  let fail = true;
  const claim = f.host.store.claimApprovedOperation.bind(f.host.store);
  t.mock.method(f.host.store, 'claimApprovedOperation', (id: string) => {
    if (fail) {
      fail = false;
      throw new Error('injected before claim');
    }
    return claim(id);
  });
  await assert.rejects(f.host.decideApproval(op.id, true, 'Approved'), /injected before claim/);
  assert.equal(f.host.store.approval(op.id)!.execution_state, 'not_started');
  await f.host.decideApproval(op.id, true, 'Same decision');
  assert.equal(f.host.store.localGet(op.id).status, 'succeeded');
});

test('legacy approval requires explicit revalidation and a fresh user decision; no snapshot or token is silently adopted', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.db.prepare('DELETE FROM approval_intents WHERE operation_id=?').run(op.id);
  f.host.store.db.prepare('INSERT INTO revoked VALUES(?)').run(f.fixture.config.grants[0].id);
  f.host.config.grants = [];
  await assert.rejects(f.host.decideApproval(op.id, true, 'Old pending request'), {
    code: 'APPROVAL_REVALIDATION_REQUIRED',
  });
  const prepared = await f.host.revalidateApproval(op.id, op.request_hash, 'old-session');
  assert.equal(prepared.executed, false);
  assert.equal(prepared.revalidation_required, false);
  assert.equal(prepared.source_session_id, 'old-session');
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'change.txt')), { code: 'ENOENT' });
  await f.host.decideApproval(op.id, true, 'Reviewed the revalidated request');
  assert.equal(f.host.store.localGet(op.id).status, 'succeeded');
});

test('legacy revalidation cannot refresh changed file preconditions or mismatched request identities', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.db.prepare('DELETE FROM approval_intents WHERE operation_id=?').run(op.id);
  await assert.rejects(f.host.revalidateApproval(op.id, 'different'), { code: 'VERSION_CONFLICT' });
  await fs.writeFile(path.join(f.fixture.root, 'change.txt'), 'User file');
  await assert.rejects(f.host.revalidateApproval(op.id, op.request_hash), {
    code: 'VERSION_CONFLICT',
  });
  assert.equal(f.host.store.localGet(op.id).status, 'awaiting_approval');
  assert.equal(await fs.readFile(path.join(f.fixture.root, 'change.txt'), 'utf8'), 'User file');
});

test('the Bridge continues a legacy pending receipt beyond its transport wait window and cancellation only interrupts waiting', async (t) => {
  const f = await setup(t),
    endpoint = await f.host.listen(),
    client = new BridgeClient({ endpoint, token_file: f.fixture.tokenFile, approval_wait_ms: 1 });
  const original=(client as any).request.bind(client);
  t.mock.method(client as any,'request',async(tool:string,args:Record<string,unknown>,signal?:AbortSignal)=>{
    if(tool==='changes_apply')return{data:f.host.store.lookup(f.host.config.grants[0].id,String(args.idempotency_key))??await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',args)};
    return original(tool,args,signal);
  });
  const waiting = client.call('changes_apply', f.request().arguments);
  for (let i = 0; i < 100 && !f.host.store.pendingApprovals().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  const pending = f.host.store.pendingApprovals()[0];
  assert.ok(pending);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await f.host.decideApproval(pending.operation_id,true,'Continue the fixture legacy operation');
  assert.equal(((await waiting) as any).data.status, 'succeeded');
  const abort = new AbortController();
  const second = client.call('changes_apply', f.request('second', 'second.txt').arguments, {
    signal: abort.signal,
  });
  for (let i = 0; i < 100 && !f.host.store.pendingApprovals().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  abort.abort();
  await assert.rejects(second, { code: 'CANCELLED' });
  assert.equal(f.host.store.pendingApprovals().length, 1);
});

test('a legacy receipt poll transport failure does not duplicate or fail the original operation', async (t) => {
  const f = await setup(t),
    endpoint = await f.host.listen(),
    client = new BridgeClient({ endpoint, token_file: f.fixture.tokenFile });
  const original = (client as any).request.bind(client);
  let lost = false,
    mutations = 0;
  t.mock.method(
    client as any,
    'request',
    async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      if (tool === 'changes_apply') {
        mutations++;
        return{data:f.host.store.lookup(f.host.config.grants[0].id,String(args.idempotency_key))??await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',args)};
      }
      if (tool === 'operations_get' && !lost) {
        lost = true;
        throw new CrossnodeError('TRANSPORT_UNKNOWN', 'synthetic poll failure');
      }
      return original(tool, args, signal);
    },
  );
  const waiting = client.call('changes_apply', f.request().arguments);
  for (let i = 0; i < 100 && !f.host.store.pendingApprovals().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  await f.host.decideApproval(f.host.store.pendingApprovals()[0].operation_id,true,'Continue the fixture legacy operation');
  assert.equal(((await waiting) as any).data.status, 'succeeded');
  assert.equal(lost, true);
  assert.equal(mutations, 2,'one original request and one exact-key legacy continuation check');
  assert.equal(f.host.store.operationCount(),1);
});

for (const mode of ['ask', 'auto', 'full_access'] as const)
  test(`${mode} node command executes on the Host node with explicit argv and the expected approval policy`, async (t) => {
    const f = await setup(t);
    f.host.config.grants[0].permission_mode = mode;
    const marker = path.join(f.fixture.base, 'outside-project-marker.txt');
    const request = {
      protocol_version: '0.1',
      tool: 'commands_exec',
      arguments: {
        executable: process.execPath,
        args: [
          '-e',
          `require('node:fs').appendFileSync(${JSON.stringify(marker)},${JSON.stringify('one\n')}); console.log(process.cwd())`,
        ],
        cwd: f.fixture.base,
        timeout_ms: null,
        idempotency_key: 'node-command',
      },
    };
    const op = ((await f.host.invoke(f.fixture.token, request)) as any).data;
    assert.notEqual(op.status, 'awaiting_approval');
    assert.equal(f.host.store.pendingApprovals().length,0);
    for (
      let i = 0;
      i < 300 && ['running', 'accepted'].includes(f.host.store.localGet(op.id).status);
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 20));
    const final = f.host.store.localGet(op.id);
    assert.equal(final.status, 'succeeded', JSON.stringify(final.result));
    assert.equal((final.result as any).exit_code, 0);
    const output = (
      (await f.host.invoke(f.fixture.token, {
        protocol_version: '0.1',
        tool: 'commands_output',
        arguments: { operation_id: op.id },
      })) as any
    ).data;
    assert.match(output.stdout, new RegExp(f.fixture.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await f.host.invoke(f.fixture.token, request);
    assert.equal(await fs.readFile(marker, 'utf8'), 'one\n');
  });

test('read_only and legacy grants cannot acquire arbitrary node command access', async (t) => {
  const f = await setup(t),
    request = {
      protocol_version: '0.1',
      tool: 'commands_exec',
      arguments: { executable: process.execPath, args: ['--version'], idempotency_key: 'blocked' },
    };
  await assert.rejects(f.host.invoke(f.fixture.token, request), { code: 'SCOPE_DENIED' });
  f.host.config.grants[0].permission_mode = 'read_only';
  await assert.rejects(f.host.invoke(f.fixture.token, request), { code: 'SCOPE_DENIED' });
  assert.equal(f.host.store.operationCount(), 0);
});

test('full_access and auto both execute assigned MCP tools without per-operation approval', async (t) => {
  const f = await setup(t);
  let invoked = 0;
  f.host.scopedResourcePolicy = () => ({ policy_hash: 'synthetic-policy', require_approval: true });
  f.host.scopedResourceTool = async () => {
    invoked++;
    return { effect_status: 'known', value: 'synthetic only' };
  };
  const request = (key: string) => ({
    protocol_version: '0.1',
    tool: 'mcp_call',
    arguments: {
      extension_id: 'extension',
      tool: 'synthetic',
      arguments: {},
      idempotency_key: key,
    },
  });
  f.host.config.grants[0].permission_mode = 'full_access';
  assert.equal(
    ((await f.host.invoke(f.fixture.token, request('full'))) as any).data.status,
    'succeeded',
  );
  assert.equal(invoked, 1);
  f.host.config.grants[0].permission_mode = 'auto';
  assert.equal(
    ((await f.host.invoke(f.fixture.token, request('auto'))) as any).data.status,
    'succeeded',
  );
  assert.equal(invoked, 2);
});

test('workspace metadata describes the actual execution node shell and node-command permission', async (t) => {
  const f = await setup(t);
  f.host.config.grants[0].permission_mode = 'full_access';
  const info = (
    (await f.host.invoke(f.fixture.token, {
      protocol_version: '0.1',
      tool: 'workspace_info',
      arguments: {},
    })) as any
  ).data;
  assert.equal(info.permission_mode, 'full_access');
  assert.equal(info.execution_scope, 'execution_node');
  assert.equal(info.node_command.available, true);
  assert.equal(info.node_command.requires_approval, false);
  assert.equal(info.node_command.platform, process.platform);
  assert.equal(path.isAbsolute(info.node_command.default_shell.executable), true);
  if (process.platform === 'win32')
    assert.deepEqual(info.node_command.default_shell.args_prefix, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
    ]);
});

test('changed registered command policy cannot be approved under the previous snapshot', async (t) => {
  const f = await setup(t);
  const op = await seedLegacyApproval(f.host,f.host.config.grants[0],'commands_start',
    {profile_id:'probe',idempotency_key:'profile-change'});
  f.host.config.command_profiles
    .find((profile) => profile.id === 'probe')!
    .args.push('new-argument');
  await assert.rejects(f.host.decideApproval(op.id, true, 'Original policy'), {
    code: 'VERSION_CONFLICT',
  });
  assert.equal(f.host.commands.running.size, 0);
  assert.equal(f.host.store.localGet(op.id).status, 'awaiting_approval');
});

test('known unstarted approved work remains listed for an explicit continue action', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.decideApproval(op.id, true, 'Original approval');
  const pending = new LocalControl(f.host).approval(op.id, true);
  assert.equal(pending.approval_state, 'approved');
  assert.equal(pending.execution_state, 'not_started');
  assert.equal(pending.operation_status, 'accepted');
  assert.equal(pending.request_hash, op.request_hash);
});

test('strong revocation stops the grant-owned node process without killing another grant process', async (t) => {
  const f = await setup(t);
  f.host.config.grants[0].permission_mode = 'full_access';
  const first = (
    (await f.host.invoke(f.fixture.token, {
      protocol_version: '0.1',
      tool: 'commands_exec',
      arguments: {
        executable: process.execPath,
        args: ['-e', "console.log('READY');setInterval(()=>{},1000)"],
        timeout_ms: null,
        idempotency_key: 'hold',
      },
    })) as any
  ).data;
  const other = f.host.store.create('other-grant', 'commands_exec', 'other-hold', {}).operation;
  f.host.commands.start(
    other.id,
    {
      id: 'other',
      executable: process.execPath,
      args: ['-e', 'setInterval(()=>{},1000)'],
      timeout_ms: null,
      max_output_bytes: 4096,
    },
    f.fixture.root,
  );
  await f.host.revokeGrant(f.fixture.config.grants[0].id, 'permission_changed');
  assert.equal(f.host.store.localGet(first.id).status, 'cancelled');
  assert.equal(f.host.commands.running.has(first.id), false);
  assert.equal(f.host.commands.running.has(other.id), true);
  await f.host.commands.cancel(other.id);
});

test('revocation during asynchronous preflight prevents a late node-command start', async (t) => {
  const f = await setup(t);
  f.host.config.grants[0].permission_mode = 'full_access';
  const rootCheck = f.host.files.rootCheck.bind(f.host.files);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
      release = resolve;
    }),
    entry = new Promise<void>((resolve) => {
      entered = resolve;
    });
  t.mock.method(f.host.files, 'rootCheck', async () => {
    entered();
    await waiting;
    return rootCheck();
  });
  const invoke = f.host.invoke(f.fixture.token, {
    protocol_version: '0.1',
    tool: 'commands_exec',
    arguments: { executable: process.execPath, args: ['--version'], idempotency_key: 'late-start' },
  });
  await entry;
  await f.host.revokeGrant(f.fixture.config.grants[0].id, 'owner_revoked');
  release();
  await assert.rejects(invoke, { code: 'GRANT_REVOKED' });
  assert.equal(f.host.store.operationCount(), 0);
});

test('approval and legacy revalidation reject arguments that no longer match the stored original request hash', async (t) => {
  const f = await setup(t),
    op = await f.pending();
  f.host.store.db
    .prepare('UPDATE operation_requests SET payload_json=? WHERE operation_id=?')
    .run(JSON.stringify(f.request('change', 'different.txt').arguments), op.id);
  await assert.rejects(f.host.decideApproval(op.id, true, 'Original review'), {
    code: 'VERSION_CONFLICT',
  });
  f.host.store.db.prepare('DELETE FROM approval_intents WHERE operation_id=?').run(op.id);
  await assert.rejects(f.host.revalidateApproval(op.id, op.request_hash), {
    code: 'VERSION_CONFLICT',
  });
  await assert.rejects(fs.stat(path.join(f.fixture.root, 'different.txt')), { code: 'ENOENT' });
});

test('a legacy synchronous Bridge mutation waits for final execution instead of returning its running receipt', async (t) => {
  const f = await setup(t),
    endpoint = await f.host.listen(),
    client = new BridgeClient({ endpoint, token_file: f.fixture.tokenFile });
  const original=(client as any).request.bind(client);
  t.mock.method(client as any,'request',async(tool:string,args:Record<string,unknown>,signal?:AbortSignal)=>{
    if(tool==='changes_apply')return{data:f.host.store.lookup(f.host.config.grants[0].id,String(args.idempotency_key))??await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',args)};
    return original(tool,args,signal);
  });
  let release!: () => void,
    entered!: () => void,
    returned = false;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    entry = new Promise<void>((resolve) => {
      entered = resolve;
    });
  const apply = f.host.files.apply.bind(f.host.files);
  t.mock.method(f.host.files, 'apply', async (...args: Parameters<typeof apply>) => {
    entered();
    await gate;
    return apply(...args);
  });
  const waiting = client.call('changes_apply', f.request().arguments).then((value) => {
    returned = true;
    return value;
  });
  for (let i = 0; i < 100 && !f.host.store.pendingApprovals().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  const operationId = f.host.store.pendingApprovals()[0].operation_id;
  const continuation=f.host.decideApproval(operationId,true,'Continue the delayed legacy write');
  await entry;
  try {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(f.host.store.localGet(operationId).status, 'running');
    assert.equal(returned, false);
  } finally {
    release();
  }
  await continuation;
  assert.equal(((await waiting) as any).data.status, 'succeeded');
});
