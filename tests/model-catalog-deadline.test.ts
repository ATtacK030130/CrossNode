import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import {
  readAgentModels,
  seedAgentModelCatalog,
  closeAgentModelCatalogs,
} from '../packages/coordinator/src/agent-models.ts';
import {
  catalogProfileSchema,
  emptyModelCatalog,
} from '../packages/agent-host/src/model-catalog.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { ModelCatalogCache } from '../packages/coordinator/src/model-catalog-cache.ts';

const good = (id: string) => ({
  ...emptyModelCatalog('claude'),
  current_model: id,
  models: [
    { id, name: id, reasoning_efforts: [], default_reasoning_effort: null, is_default: true },
  ],
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register({
    id: 'server',
    name: 'Server',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/fixture',
    remote_claude: '/bin/claude',
  });
  return {
    nodes,
    profile: catalogProfileSchema.parse({ provider: 'claude', node_id: 'server' }),
    close: async () => {
      await closeAgentModelCatalogs(nodes);
      nodes.close();
      db.close();
    },
  };
}

test(
  'The catalog deadline includes a hung lifecycle check even when it ignores cancellation',
  { timeout: 2000 },
  async () => {
    const f = fixture();
    let signal: AbortSignal | undefined;
    let release!: () => void;
    f.nodes.beforeAutomaticConnect = async (_id, active) => {
      signal = active;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    let connections = 0;
    f.nodes.ensureConnected = async () => {
      connections++;
      throw new Error('must not connect');
    };
    try {
      const result = await readAgentModels({ profile: f.profile }, f.nodes, { timeoutMs: 25 });
      assert.equal(result.reason, 'MODEL_CATALOG_TIMEOUT');
      assert.equal(result.model_called, false);
      assert.equal(signal?.aborted, true);
      release();
      await tick();
      assert.equal(connections, 0, 'late preflight completion cannot start SSH');
      f.nodes.beforeAutomaticConnect = async () => {};
      await seedAgentModelCatalog(f.profile, good('cached'), f.nodes);
      assert.equal(
        (await readAgentModels({ profile: f.profile }, f.nodes)).current_model,
        'cached',
      );
    } finally {
      await f.close();
    }
  },
);

test('Stopped nodes retain local display metadata while all real refreshes respect the stop', async () => {
  const f = fixture();
  try {
    await seedAgentModelCatalog(f.profile, good('cached'), f.nodes);
    f.nodes.beforeAutomaticConnect = async () => {
      throw new CrossnodeError('NODE_STOPPED', 'Stopped');
    };
    assert.equal((await readAgentModels({ profile: f.profile }, f.nodes)).current_model, 'cached');
    assert.equal((await readAgentModels({ profile: f.profile, refresh: true }, f.nodes)).reason, 'NODE_STOPPED');
    let calls = 0;
    f.nodes.beforeAutomaticConnect = async () => {
      calls++;
    };
    f.nodes.disconnect('server', true);
    assert.equal((await readAgentModels({ profile: f.profile, cached_only: true }, f.nodes)).current_model, 'cached');
    assert.equal((await readAgentModels({ profile: f.profile, refresh: true }, f.nodes)).reason, 'NODE_STOPPED');
    assert.equal(calls, 0);
  } finally {
    await f.close();
  }
});

test(
  'Closing Agent metadata readers also cancels a hung lifecycle check before it reaches the cache',
  { timeout: 2000 },
  async () => {
    const f = fixture();
    let signal: AbortSignal | undefined;
    f.nodes.beforeAutomaticConnect = async (_id, active) => {
      signal = active;
      return new Promise(() => {});
    };
    try {
      const reading = readAgentModels({ profile: f.profile }, f.nodes);
      await tick();
      await closeAgentModelCatalogs(f.nodes);
      assert.equal((await reading).reason, 'CANCELLED');
      assert.equal(signal?.aborted, true);
    } finally {
      await f.close();
    }
  },
);

test(
  'The request deadline includes a hung SSH preparation and a retry can start a new reader',
  { timeout: 2000 },
  async () => {
    const f = fixture();
    let attempts = 0;
    let signal: AbortSignal | undefined;
    f.nodes.ensureConnected = async (_id, active) => {
      signal = active;
      if (++attempts === 1) return new Promise(() => {});
      throw new CrossnodeError('SSH_CONNECT_FAILED', 'Synthetic unavailable connection');
    };
    try {
      const result = await readAgentModels({ profile: f.profile }, f.nodes, { timeoutMs: 25 });
      assert.equal(result.reason, 'MODEL_CATALOG_TIMEOUT');
      const retry = await readAgentModels({ profile: f.profile }, f.nodes, { timeoutMs: 100 });
      assert.equal(retry.reason, 'SSH_CONNECT_FAILED');
      assert.equal(attempts, 2);
    } finally {
      await f.close();
    }
  },
);

test(
  'Timed-out shared reads release the pending slot and ignore a late older result',
  { timeout: 2000 },
  async () => {
    const cache = new ModelCatalogCache({ timeoutMs: 25 });
    let release!: (value: ReturnType<typeof good>) => void;
    let calls = 0;
    let signal: AbortSignal | undefined;
    const first = cache.read('agent', (active) => {
      calls++;
      signal = active;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const follower = cache.read('agent', async () => {
      throw new Error('duplicate loader');
    });
    await Promise.all([
      assert.rejects(first, { code: 'MODEL_CATALOG_TIMEOUT' }),
      assert.rejects(follower, { code: 'MODEL_CATALOG_TIMEOUT' }),
    ]);
    assert.equal(signal?.aborted, true);
    assert.equal(calls, 1);
    assert.equal(
      (await cache.read('agent', async () => good('new-result'))).current_model,
      'new-result',
    );
    release(good('late-old-result'));
    await tick();
    assert.equal(
      (
        await cache.read('agent', async () => {
          throw new Error('lost cache');
        })
      ).current_model,
      'new-result',
    );
    await cache.close();
  },
);

test(
  'A timed-out refresh retains its last successful catalogue with an explicit stale error',
  { timeout: 2000 },
  async () => {
    let now = 100;
    const cache = new ModelCatalogCache({ timeoutMs: 25, ttlMs: 50, now: () => now });
    cache.seed('agent', good('last-success'));
    now += 51;
    await assert.rejects(
      cache.read('agent', () => new Promise(() => {}), { refresh: true }),
      { code: 'MODEL_CATALOG_TIMEOUT' },
    );
    const saved = await cache.read('agent', async () => {
      throw new Error('retry backoff was bypassed');
    });
    assert.equal(saved.current_model, 'last-success');
    assert.equal(saved.cache?.status, 'stale');
    assert.equal(saved.cache?.refresh_error, 'MODEL_CATALOG_TIMEOUT');
    assert.equal(saved.cache?.refreshing, false);
    await cache.close();
  },
);

test(
  'Cache shutdown settles a hung reader without waiting for a cooperative dependency',
  { timeout: 2000 },
  async () => {
    const cache = new ModelCatalogCache();
    let signal: AbortSignal | undefined;
    const reading = cache.read('agent', (active) => {
      signal = active;
      return new Promise(() => {});
    });
    const failure = assert.rejects(reading, { code: 'CANCELLED' });
    await tick();
    await cache.close();
    await failure;
    assert.equal(signal?.aborted, true);
  },
);
