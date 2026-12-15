import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import ssh2 from 'ssh2';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import type { CredentialProtector } from '../packages/connection-service/src/credential-vault.ts';
import { loadAgent } from '../packages/coordinator/src/agent-loading.ts';
import { readAgentModels } from '../packages/coordinator/src/agent-models.ts';
import {
  diagnoseAgentProfile,
  probeAgentProfile,
} from '../packages/coordinator/src/agent-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { unavailableNativeDiagnostic } from '../packages/agent-host/src/native-diagnostics.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

const password = 'SYNTHETIC-startup-node-recovery-password';
const options = { timeout: 15000 };

async function until(predicate: () => boolean, message: string) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// This test-only protector keeps fixtures portable. Production still uses DPAPI.
function protector(): CredentialProtector {
  const key = randomBytes(32);
  return {
    async protect(plaintext, entropy) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(entropy);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
    },
    async unprotect(ciphertext, entropy) {
      const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12));
      decipher.setAAD(entropy);
      decipher.setAuthTag(ciphertext.subarray(12, 28));
      return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]);
    },
  };
}

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-startup-recovery-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1' })
    .toString();
  const parsed = ssh2.utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  const clients = new Set<ssh2.Connection>();
  const authentications = new Map<string, number>();
  const rejected = new Set<string>();
  const authHandlers = new Map<
    string,
    (info: {
      password: string;
      accept: () => void;
      reject: () => void;
      client: ssh2.Connection;
    }) => void
  >();
  const commands: string[] = [];
  let response = '';
  const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
    clients.add(client);
    let clientClosed = false;
    client.on('error', () => {});
    client.on('close', () => {
      clientClosed = true;
      clients.delete(client);
    });
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'password') return ctx.reject();
      authentications.set(ctx.username, (authentications.get(ctx.username) ?? 0) + 1);
      const handler = authHandlers.get(ctx.username);
      if (handler) {
        handler({
          password: ctx.password,
          accept: () => {
            if (!clientClosed) ctx.accept();
          },
          reject: () => {
            if (!clientClosed) ctx.reject();
          },
          client,
        });
        return;
      }
      if (ctx.password === password && !rejected.has(ctx.username)) ctx.accept();
      else ctx.reject();
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('exec', (accept, _reject, info) => {
        commands.push(info.command);
        const stream = accept();
        stream.on('error', () => {});
        stream.on('data', () => {});
        const finish = () => {
          stream.write(response);
          stream.exit(0);
          stream.end();
        };
        if (info.command.includes("'--version'")) setImmediate(finish);
        else stream.once('end', finish);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dbFile = path.join(directory, 'nodes.sqlite');
  const vault = new CredentialVault(path.join(directory, 'vault'), { protector: protector() });
  let db = new DatabaseSync(dbFile);
  let nodes = new Nodes(db);
  nodes.credentialVault = vault;
  t.after(async () => {
    nodes.close();
    for (const client of clients) client.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-startup-recovery-'));
    await fs.rm(resolved, { recursive: true });
  });
  return {
    get nodes() {
      return nodes;
    },
    rejected,
    authHandlers,
    commands,
    reply(value: unknown) {
      response = typeof value === 'string' ? value : JSON.stringify(value);
    },
    count(id: string) {
      return authentications.get(id) ?? 0;
    },
    async add(id: string, saved = true) {
      nodes.register({
        id,
        name: id,
        username: id,
        host: '127.0.0.1',
        port: address.port,
        host_key_sha256:
          'SHA256:' +
          createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, ''),
        remote_root: '/tmp/synthetic-crossnode',
      });
      if (saved) {
        await nodes.connect(id, { password }, undefined, { remember_credentials: true });
        nodes.disconnect(id);
      }
    },
    reopen(options?: { reconnectDelaysMs?: number[] }) {
      nodes.close();
      db.close();
      db = new DatabaseSync(dbFile);
      nodes = new Nodes(db, options);
      nodes.credentialVault = vault;
      return nodes;
    },
    dropAllClients() {
      for (const client of clients) client.end();
    },
  };
}

test(
  'Desktop startup restores a saved task node without opening the nodes or telemetry page',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('saved-node');
    const count = f.count('saved-node');
    const nodes = f.reopen();
    await nodes.startRecovery();
    assert.equal(nodes.live.has('saved-node'), true);
    assert.equal(f.count('saved-node'), count + 1);
    assert.equal(nodes.poolStatus('saved-node').manually_stopped, false);
  },
);

test(
  'Startup recovery skips explicitly stopped and unconfigured nodes while restoring another node',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('stopped-node');
    f.nodes.disconnect('stopped-node', true);
    await f.add('unconfigured-node', false);
    await f.add('ready-node');
    const stoppedCount = f.count('stopped-node');
    const nodes = f.reopen();
    await nodes.startRecovery();
    assert.equal(nodes.live.has('ready-node'), true);
    assert.equal(nodes.live.has('stopped-node'), false);
    assert.equal(nodes.live.has('unconfigured-node'), false);
    assert.equal(f.count('stopped-node'), stoppedCount);
    assert.equal(f.count('unconfigured-node'), 0);
    await assert.rejects(nodes.ensureConnected('stopped-node'), { code: 'NODE_STOPPED' });
  },
);

test(
  'A rejected saved login does not prevent startup recovery of another node or retry passwords in a loop',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('rejected-node');
    await f.add('healthy-node');
    f.rejected.add('rejected-node');
    const before = f.count('rejected-node');
    const nodes = f.reopen();
    await nodes.startRecovery();
    assert.equal(nodes.live.has('healthy-node'), true);
    assert.equal(nodes.live.has('rejected-node'), false);
    assert.equal(f.count('rejected-node'), before + 1);
  },
);

test(
  'Concurrent startup recovery and Agent preparation share one saved SSH handshake',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('shared-node');
    const before = f.count('shared-node');
    const nodes = f.reopen();
    const recovering = nodes.startRecovery();
    const results = await Promise.all([
      nodes.ensureConnected('shared-node'),
      nodes.ensureConnected('shared-node'),
      nodes.ensureConnected('shared-node'),
    ]);
    assert.equal(
      results.every((result) => result.connected),
      true,
    );
    await recovering;
    assert.equal(f.count('shared-node'), before + 1);
  },
);

test(
  'Closing during asynchronous startup preparation prevents a late SSH connection',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('closing-node');
    const before = f.count('closing-node');
    const nodes = f.reopen();
    let entered = false;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    nodes.beforeAutomaticConnect = async () => {
      entered = true;
      await barrier;
    };
    const recovering = nodes.startRecovery();
    await until(() => entered, 'startup recovery never began preparing the registered node');
    nodes.close();
    release();
    await recovering;
    assert.equal(nodes.live.size, 0);
    assert.equal(f.count('closing-node'), before);
    await assert.rejects(nodes.ensureConnected('closing-node'));
  },
);

test(
  'Direct remote Agent load, model catalog, probe and diagnosis reconnect with saved auth without page side effects',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('agent-node');
    const initialCount = f.count('agent-node');
    const profile = agentProfileSchema.parse({
      id: 'synthetic-codex',
      name: 'Synthetic Codex',
      provider: 'codex',
      node_id: 'agent-node',
      executable: '/synthetic/codex',
    });
    const record = {
      ...profile,
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      archived_at: null,
    };
    const catalog = {
      ...emptyModelCatalog('codex'),
      current_model: 'synthetic-model',
      models: [
        {
          id: 'synthetic-model',
          name: 'Synthetic model',
          reasoning_efforts: [],
          default_reasoning_effort: null,
          is_default: true,
        },
      ],
    };
    let nodes = f.reopen();
    f.reply({
      profile,
      catalog,
      loaded: true,
      configuration_ready: true,
      issues: [],
      model_called: false,
      registered: false,
    });
    const loaded = await loadAgent({ profile }, nodes);
    assert.equal(loaded.loaded, true);
    assert.equal(loaded.catalog.current_model, 'synthetic-model');
    assert.equal(loaded.model_called, false);
    assert.equal(f.count('agent-node'), initialCount + 1);

    nodes = f.reopen();
    f.reply(catalog);
    // loadAgent seeds the persistent model cache. Exercise an actual remote refresh.
    const models = await readAgentModels({ profile, refresh: true }, nodes);
    assert.equal(models.models[0]?.id, 'synthetic-model');
    assert.equal(models.model_called, false);
    assert.equal(f.count('agent-node'), initialCount + 2);

    nodes = f.reopen();
    f.reply('codex 1.2.3\n');
    const probe = await probeAgentProfile(record, nodes);
    assert.equal(probe.available, true);
    assert.equal(probe.version, '1.2.3');
    assert.equal(probe.model_called, false);
    assert.equal(f.count('agent-node'), initialCount + 3);

    nodes = f.reopen();
    const diagnostic = unavailableNativeDiagnostic(profile, null);
    diagnostic.executable = { available: true, version: '1.2.3', reason: null };
    diagnostic.execution = {
      checked: true,
      actual_user: 'agent-node',
      actual_uid: 1000,
      home_source: 'HOME',
      home_matches_os_account: true,
    };
    f.reply(diagnostic);
    const diagnosed = await diagnoseAgentProfile(record, nodes);
    assert.equal(diagnosed.executable.available, true);
    assert.equal(diagnosed.remote_verified, true);
    assert.equal(diagnosed.execution.actual_user, 'agent-node');
    assert.equal(diagnosed.model_called, false);
    assert.equal(f.count('agent-node'), initialCount + 4);
    assert.equal(f.commands.length, 4);
  },
);

test(
  'A stopped service parent blocks startup recovery and direct Agent loading without an SSH login',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('service-stopped');
    await f.add('service-enabled');
    const initialCount = f.count('service-stopped');
    const nodes = f.reopen();
    nodes.beforeAutomaticConnect = async (id) => {
      if (id === 'service-stopped')
        throw new CrossnodeError('NODE_STOPPED', 'Synthetic stopped parent.');
    };
    await nodes.startRecovery();
    assert.equal(nodes.live.has('service-enabled'), true);
    assert.equal(nodes.live.has('service-stopped'), false);
    await assert.rejects(
      loadAgent(
        {
          profile: {
            provider: 'codex',
            node_id: 'service-stopped',
            executable: '/synthetic/codex',
          },
        },
        nodes,
      ),
      { code: 'NODE_STOPPED' },
    );
    assert.equal(f.count('service-stopped'), initialCount);
    assert.equal(f.commands.length, 0);
  },
);

test(
  'Direct Agent load without saved authentication returns AUTH_REQUIRED before any remote dispatch',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('auth-needed', false);
    const nodes = f.reopen();
    const profile = { provider: 'codex', node_id: 'auth-needed', executable: '/synthetic/codex' };
    await assert.rejects(loadAgent({ profile }, nodes), { code: 'AUTH_REQUIRED' });
    assert.equal((await readAgentModels({ profile }, nodes)).reason, 'AUTH_REQUIRED');
    assert.equal(f.count('auth-needed'), 0);
    assert.equal(f.commands.length, 0);
  },
);

test(
  'Unexpected runtime disconnect automatically reconnects saved nodes while manual disconnect stops retries',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('runtime-drop');
    const nodes = f.reopen({ reconnectDelaysMs: [30, 60] });
    const events: string[] = [];
    nodes.onTransportEvent = (event) => {
      if (event.node_id === 'runtime-drop') events.push(event.kind);
    };
    await nodes.startRecovery();
    assert.equal(nodes.live.has('runtime-drop'), true);
    const beforeDrop = f.count('runtime-drop');
    f.dropAllClients();
    await until(() => !nodes.live.has('runtime-drop'), 'node never observed dropped SSH peer');
    await until(() => nodes.live.has('runtime-drop'), 'node did not auto-reconnect after unexpected drop');
    assert.equal(f.count('runtime-drop'), beforeDrop + 1);
    assert.ok(events.includes('unexpected_disconnect'));
    assert.ok(events.includes('reconnect_scheduled'));
    assert.ok(events.includes('reconnect_succeeded'));

    // Explicit disconnect must not trigger automatic reconnect.
    const afterReconnect = f.count('runtime-drop');
    nodes.disconnect('runtime-drop', true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(nodes.live.has('runtime-drop'), false);
    assert.equal(f.count('runtime-drop'), afterReconnect);
  },
);

test(
  'Runtime auto-reconnect stops cleanly on authentication rejection without looping',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('runtime-auth-fail');
    const nodes = f.reopen({ reconnectDelaysMs: [25, 25] });
    const stoppedCodes: string[] = [];
    nodes.onTransportEvent = (event) => {
      if (event.node_id === 'runtime-auth-fail' && event.kind === 'reconnect_stopped' && event.code) {
        stoppedCodes.push(event.code);
      }
    };
    await nodes.startRecovery();
    assert.equal(nodes.live.has('runtime-auth-fail'), true);
    const beforeDrop = f.count('runtime-auth-fail');
    f.rejected.add('runtime-auth-fail');
    f.dropAllClients();
    await until(() => stoppedCodes.length > 0, 'runtime reconnect did not stop after auth failure');
    assert.equal(stoppedCodes[0], 'SSH_AUTH_FAILED');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(f.count('runtime-auth-fail'), beforeDrop + 1);
    assert.equal(nodes.live.has('runtime-auth-fail'), false);
  },
);

test(
  'ensureConnected aborts underlying SSH connection when the sole waiter cancels, but keeps running when another waiter remains',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('abort-sole');
    await f.add('abort-multi');
    const nodes = f.reopen();

    // Part 1: Sole waiter abort immediately tears down the SSH attempt and frees isConnecting.
    let soleEntered = false;
    let solePeerClosed = false;
    f.authHandlers.set('abort-sole', ({ client }) => {
      soleEntered = true;
      client.once('close', () => {
        solePeerClosed = true;
      });
    });
    const soleAbort = new AbortController();
    const solePromise = nodes.ensureConnected('abort-sole', soleAbort.signal);
    await until(
      () => soleEntered && nodes.isConnecting('abort-sole'),
      'sole ensureConnected never entered SSH handshake',
    );
    soleAbort.abort();
    await assert.rejects(solePromise, { code: 'CANCELLED' });
    assert.equal(nodes.isConnecting('abort-sole'), false);
    assert.equal(nodes.live.has('abort-sole'), false);
    await until(() => solePeerClosed, 'aborted sole ensureConnected did not close underlying SSH peer');

    // Part 2: With two waiters, cancelling one rejects only that caller while the other succeeds on the same handshake.
    const multiBefore = f.count('abort-multi');
    let multiEntered = false;
    let multiPeerClosed = false;
    let releaseMulti!: () => void;
    f.authHandlers.set('abort-multi', ({ accept, client }) => {
      multiEntered = true;
      client.once('close', () => {
        multiPeerClosed = true;
      });
      releaseMulti = accept;
    });
    const abortA = new AbortController();
    const abortB = new AbortController();
    const waiterA = nodes.ensureConnected('abort-multi', abortA.signal);
    const waiterB = nodes.ensureConnected('abort-multi', abortB.signal);
    await until(
      () => multiEntered && nodes.isConnecting('abort-multi'),
      'multi ensureConnected never entered SSH handshake',
    );
    abortA.abort();
    await assert.rejects(waiterA, { code: 'CANCELLED' });
    assert.equal(nodes.isConnecting('abort-multi'), true);
    assert.equal(multiPeerClosed, false);
    releaseMulti();
    const connected = await waiterB;
    assert.equal(connected.connected, true);
    assert.equal(nodes.live.has('abort-multi'), true);
    assert.equal(nodes.isConnecting('abort-multi'), false);
    assert.equal(f.count('abort-multi'), multiBefore + 1);
  },
);

test(
  'Manual connect with saved credentials coalesces into an in-flight ensureConnected without BUSY',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('coalesce-node');
    const before = f.count('coalesce-node');
    const nodes = f.reopen();
    let entered = false;
    let release!: () => void;
    f.authHandlers.set('coalesce-node', ({ accept }) => {
      entered = true;
      release = accept;
    });
    const bgAbort = new AbortController();
    const bgPromise = nodes.ensureConnected('coalesce-node', bgAbort.signal);
    await until(
      () => entered && nodes.isConnecting('coalesce-node'),
      'background ensureConnected never entered SSH handshake',
    );
    const manualPromise = nodes.connect('coalesce-node', {});
    // Even if the background caller cancels, the manual waiter keeps the shared connection alive.
    bgAbort.abort();
    await assert.rejects(bgPromise, { code: 'CANCELLED' });
    assert.equal(nodes.isConnecting('coalesce-node'), true);
    release();
    const manualResult = await manualPromise;
    assert.equal(manualResult.connected, true);
    assert.equal(nodes.live.has('coalesce-node'), true);
    assert.equal(nodes.isConnecting('coalesce-node'), false);
    assert.equal(f.count('coalesce-node'), before + 1);
  },
);

test(
  'Manual connect with explicit credentials preempts a stalled background ensureConnected without BUSY',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('preempt-node');
    const nodes = f.reopen();
    const newPassword = 'SYNTHETIC-updated-node-password';
    let stalled = false;
    let stalledPeerClosed = false;
    f.authHandlers.set('preempt-node', ({ password: presented, accept, reject, client }) => {
      if (presented === password) {
        stalled = true;
        client.once('close', () => {
          stalledPeerClosed = true;
        });
        return;
      }
      if (presented === newPassword) accept();
      else reject();
    });
    const bgOutcome = nodes.ensureConnected('preempt-node').then(
      () => null,
      (error: unknown) => error,
    );
    await until(
      () => stalled && nodes.isConnecting('preempt-node'),
      'background ensureConnected never reached stalled handshake',
    );
    const manualResult = await nodes.connect('preempt-node', { password: newPassword }, undefined, {
      remember_credentials: true,
    });
    assert.equal(manualResult.connected, true);
    assert.equal(manualResult.credential_save?.saved, true);
    assert.equal(nodes.live.has('preempt-node'), true);
    assert.equal(nodes.isConnecting('preempt-node'), false);
    const bgError = (await bgOutcome) as { code?: string } | null;
    assert.equal(bgError?.code, 'CANCELLED');
    await until(() => stalledPeerClosed, 'preempted background SSH transport was not closed');

    // Reopen and verify the newly remembered credentials reconnect cleanly.
    const reopened = f.reopen();
    await reopened.startRecovery();
    assert.equal(reopened.live.has('preempt-node'), true);
  },
);

test(
  'Two concurrent manual connect calls still reject the second attempt with BUSY',
  options,
  async (t) => {
    const f = await fixture(t);
    await f.add('double-manual', false);
    const before = f.count('double-manual');
    const nodes = f.reopen();
    let entered = false;
    let release!: () => void;
    f.authHandlers.set('double-manual', ({ accept }) => {
      entered = true;
      release = accept;
    });
    const first = nodes.connect('double-manual', { password });
    await until(
      () => entered && nodes.isConnecting('double-manual'),
      'first manual connect never entered SSH handshake',
    );
    await assert.rejects(nodes.connect('double-manual', { password }), { code: 'BUSY' });
    release();
    const result = await first;
    assert.equal(result.connected, true);
    assert.equal(nodes.live.has('double-manual'), true);
    assert.equal(nodes.isConnecting('double-manual'), false);
    assert.equal(f.count('double-manual'), before + 1);
  },
);
