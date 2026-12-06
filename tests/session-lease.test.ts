import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext, ttlMs = 60000) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-lease-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  let now = Date.now();
  fixture.config.grants[0].expires_at = new Date(now + ttlMs).toISOString();
  fixture.config.grants[0].approval_tools = ['changes_apply'];
  let host = await Host.open(fixture.config);
  t.mock.method(Date, 'now', () => now);
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-session-lease-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    fixture,
    get host() {
      return host;
    },
    advance(ms: number) {
      now += ms;
    },
    async reopen() {
      await host.close();
      host = await Host.open(fixture.config);
    },
  };
}

test('Owned execution outlives long work and suspended renewal timers without altering its grant or operation identity', async (t) => {
  const f = await setup(t),
    grant = f.host.config.grants[0];
  const original = JSON.stringify(grant);
  const pending = await seedLegacyApproval(f.host,grant,'changes_apply',{
        idempotency_key: 'pending-across-lease',
        files: [
          {
            path: 'approved-after-original-expiry.txt',
            expected_hash: null,
            content: 'approved exact intent',
          },
        ],
      });
  assert.equal(pending.status, 'awaiting_approval');
  const policy = f.host.store.approval(pending.id)!.policy_hash;
  f.host.startSessionAuthority(grant.id, grant.session_id);
  const first = f.host.grantLifetime(grant.id);
  assert.equal(first.session_managed, true);
  assert.equal(first.original_expires_at, grant.expires_at);
  assert.equal(first.expires_at,null);
  assert.equal(first.lifetime_kind,'session');
  const eventsBefore=f.host.store.localEvents(0,1000).length;
  f.advance(24*3600000);
  f.host.assertSessionAuthority(grant.id, grant.session_id);
  assert.equal(f.host.grantLifetime(grant.id).expires_at, first.expires_at);
  f.advance(30*60000);
  f.host.assertSessionAuthority(grant.id, grant.session_id);
  assert.equal(f.host.grantLifetime(grant.id).expires_at,null);
  assert.equal(f.host.store.localEvents(0,1000).length,eventsBefore,'asserting live ownership never renews or writes an event');
  assert.equal(f.host.authenticate(f.fixture.token).id, grant.id);
  assert.equal(JSON.stringify(grant), original);
  assert.equal(f.host.store.approval(pending.id)!.policy_hash, policy);
  const approved = await f.host.decideApproval(
    pending.id,
    true,
    'Reviewed after rolling lease renewal',
  );
  assert.equal((approved as { data: { status: string } }).data.status, 'succeeded');
  assert.equal(
    await fs.readFile(path.join(f.fixture.root, 'approved-after-original-expiry.txt'), 'utf8'),
    'approved exact intent',
  );
  const publicGrant = new LocalControl(f.host).snapshot().grants[0];
  assert.equal(publicGrant.expires_at, f.host.grantLifetime(grant.id).expires_at);
  assert.equal(publicGrant.original_expires_at, grant.expires_at);
  assert.equal(publicGrant.session_managed, true);
  assert.equal('token_hash' in publicGrant, false);
});

test('External fixed grants expire normally and cannot promote expired credentials into lifecycle authority', async (t) => {
  const fixed = await setup(t);
  const grant = fixed.host.config.grants[0];
  assert.equal(fixed.host.grantLifetime(grant.id).session_managed, false);
  assert.throws(() => fixed.host.assertSessionAuthority(grant.id, grant.session_id), {
    code: 'STATE_UNKNOWN',
  });
  fixed.advance(60001);
  assert.throws(() => fixed.host.authenticate(fixed.fixture.token), { code: 'GRANT_EXPIRED' });
  assert.throws(() => fixed.host.startSessionAuthority(grant.id, grant.session_id), {
    code: 'GRANT_EXPIRED',
  });
});

test('Clock gaps and clock corrections cannot expire an owned execution, while explicit stop immediately revokes it', async t => {
  const f=await setup(t,60_000),grant=f.host.config.grants[0];
  f.host.startSessionAuthority(grant.id,grant.session_id);
  f.advance(24*3600000);
  assert.ok(Date.parse(grant.expires_at)<Date.now(),'the fixed deadline has passed');
  assert.equal(f.host.authenticate(f.fixture.token).id,grant.id);
  f.host.assertSessionAuthority(grant.id,grant.session_id);
  f.advance(-48*3600000);
  assert.equal(f.host.authenticate(f.fixture.token).id,grant.id);
  f.host.endSessionAuthority(grant.id,grant.session_id,'session_cancelled');
  assert.throws(()=>f.host.authenticate(f.fixture.token),{code:'GRANT_REVOKED'});
  assert.throws(()=>f.host.startSessionAuthority(grant.id,grant.session_id),{code:'GRANT_REVOKED'});
  assert.equal(f.host.grantLifetime(grant.id).expires_at,null);
  assert.equal(f.host.grantLifetime(grant.id).session_managed,false);
});

test('Execution ownership, revocation and granted scope changes are enforced before access', async (t) => {
  const f = await setup(t),
    grant = f.host.config.grants[0];
  assert.throws(() => f.host.startSessionAuthority(grant.id, 'other-session'), {
    code: 'SCOPE_DENIED',
  });
  f.host.startSessionAuthority(grant.id, grant.session_id);
  assert.throws(() => f.host.assertSessionAuthority(grant.id, 'other-session'), {
    code: 'SCOPE_DENIED',
  });
  assert.throws(() => f.host.endSessionAuthority(grant.id, 'other-session'), { code: 'SCOPE_DENIED' });
  const profile = f.host.config.command_profiles[0];
  profile.args.push('changed-command-definition');
  assert.throws(() => f.host.assertSessionAuthority(grant.id, grant.session_id), {
    code: 'SCOPE_DENIED',
  });
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'SCOPE_DENIED' });
  profile.args.pop();
  grant.modes = ['read'];
  assert.throws(() => f.host.assertSessionAuthority(grant.id, grant.session_id), {
    code: 'SCOPE_DENIED',
  });
  grant.modes = ['read', 'edit', 'execute'];
  f.host.store.revoke(grant.id);
  assert.throws(() => f.host.assertSessionAuthority(grant.id, grant.session_id), {
    code: 'GRANT_REVOKED',
  });
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
});

test('Ending execution revokes its capability and reopening preserves the completed reason', async (t) => {
  const f = await setup(t, 4 * 3600000),
    grant = f.host.config.grants[0];
  f.host.startSessionAuthority(grant.id, grant.session_id);
  f.host.endSessionAuthority(grant.id, grant.session_id);
  assert.equal(f.host.grantLifetime(grant.id).session_managed, false);
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
  f.host.endSessionAuthority(grant.id,grant.session_id,'session_lost');
  assert.equal(f.host.store.revocationReason(grant.id),'session_finished');
  await f.reopen();
  assert.equal(f.host.store.revocationReason(grant.id),'session_finished');
  assert.equal(f.host.grantLifetime(grant.id).session_managed, false);
  assert.throws(() => f.host.startSessionAuthority(grant.id, grant.session_id), {
    code: 'GRANT_REVOKED',
  });
});

test('Host close explicitly revokes every owned execution before releasing runtime state', async (t) => {
  const f = await setup(t, 4 * 3600000),
    grant = f.host.config.grants[0];
  f.host.startSessionAuthority(grant.id, grant.session_id);
  await f.host.close();
  assert.throws(() => f.host.assertSessionAuthority(grant.id, grant.session_id), {
    code: 'STATE_UNKNOWN',
  });
  await f.reopen();
  assert.equal(f.host.grantLifetime(grant.id).session_managed, false);
  assert.equal(f.host.store.revoked(grant.id), true);
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
});

test('a long-lived managed tool call preserves its original idempotency key and stops accepting writes on cancellation',async t=>{
  const f=await setup(t),grant=f.host.config.grants[0];
  f.host.startSessionAuthority(grant.id,grant.session_id);
  f.advance(3*24*3600000);
  const invoke=(tool:string,args:Record<string,unknown>)=>f.host.invoke(f.fixture.token,{protocol_version:'0.1',tool,arguments:args}) as Promise<any>;
  const args={idempotency_key:'long-task',files:[{path:'long-task.txt',expected_hash:null,content:'one execution'}]};
  const first=await invoke('changes_apply',args);
  assert.equal(first.data.status,'succeeded');
  await fs.writeFile(path.join(f.fixture.root,'long-task.txt'),'later owner edit');
  const again=await invoke('changes_apply',args);
  assert.equal(again.data.id,first.data.id);
  assert.equal(await fs.readFile(path.join(f.fixture.root,'long-task.txt'),'utf8'),'later owner edit');
  f.host.endSessionAuthority(grant.id,grant.session_id,'session_cancelled');
  await assert.rejects(invoke('changes_apply',{...args,idempotency_key:'after-stop',files:[{path:'after-stop.txt',expected_hash:null,content:'never'}]}),{code:'GRANT_REVOKED'});
  await assert.rejects(fs.stat(path.join(f.fixture.root,'after-stop.txt')),{code:'ENOENT'});
});

test('legacy crash markers are migrated without reviving old authority or rewriting completed reasons',async t=>{
  const f=await setup(t,4*3600000),grant=f.host.config.grants[0];
  f.host.store.bind('session-lease:'+grant.id,grant.id);
  await f.reopen();
  assert.equal(f.host.store.revocationReason(grant.id),'session_lost');
  assert.equal(f.host.grantLifetime(grant.id).lifetime_kind,'session');
  assert.equal(f.host.grantLifetime(grant.id).expires_at,null);
  assert.throws(()=>f.host.authenticate(f.fixture.token),{code:'GRANT_REVOKED'});
  const before=f.host.store.db.prepare('SELECT * FROM grant_revocation_reasons WHERE grant_id=?').get(grant.id);
  await f.reopen();
  assert.deepEqual(f.host.store.db.prepare('SELECT * FROM grant_revocation_reasons WHERE grant_id=?').get(grant.id),before);
});

test('an ownership marker must be durable before a credential can become session-managed',async t=>{
  const f=await setup(t),grant=f.host.config.grants[0];
  const bind=f.host.store.bind.bind(f.host.store);
  const fault=t.mock.method(f.host.store,'bind',(key:string,value:string)=>{
    if(key.startsWith('session-authority:'))throw Error('Synthetic persistence failure');
    bind(key,value);
  });
  assert.throws(()=>f.host.startSessionAuthority(grant.id,grant.session_id),/persistence failure/);
  assert.equal(f.host.grantLifetime(grant.id).session_managed,false);
  assert.equal(f.host.grantLifetime(grant.id).lifetime_kind,'fixed');
  fault.mock.restore();
  f.advance(60001);
  assert.throws(()=>f.host.authenticate(f.fixture.token),{code:'GRANT_EXPIRED'});
});

test(
  'An abruptly terminated Host leaves a marker that revokes the managed grant before standalone reopen',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t, 4 * 3600000),
      grant = f.host.config.grants[0];
    await f.host.close();
    const moduleUrl = new URL('../packages/p0-host/src/host.ts', import.meta.url).href;
    const source = `import {Host,readConfig} from ${JSON.stringify(moduleUrl)}; const host=await Host.open(await readConfig(process.argv[1])); host.startSessionAuthority('p0-developer','p0-session'); await host.listen(); process.stdout.write('LEASE_READY\\n');`;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', source, f.fixture.hostFile],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Lease Host did not become ready')), 8000);
        let text = '';
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('exit', () => {
          clearTimeout(timer);
          reject(new Error('Lease Host exited before ready'));
        });
        child.stdout.on('data', (bytes: Buffer) => {
          text += bytes.toString();
          if (text.includes('LEASE_READY')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      child.kill();
      await exited;
      await f.reopen();
      assert.ok(Date.parse(grant.expires_at) > Date.now());
      assert.equal(f.host.grantLifetime(grant.id).session_managed, false);
      assert.equal(f.host.store.revoked(grant.id), true);
      assert.equal(f.host.store.revocationReason(grant.id),'session_lost');
      assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
      assert.throws(() => f.host.startSessionAuthority(grant.id, grant.session_id), {
        code: 'GRANT_REVOKED',
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
    }
  },
);
