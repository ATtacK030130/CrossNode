import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDiscoveryController,
  type DiscoveryJob,
} from '../packages/workbench/src/lib-agent-discovery.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const job = (
  scanId: string,
  nodeId = 'local',
  state: DiscoveryJob<string>['state'] = 'running',
): DiscoveryJob<string> => ({
  scan_id: scanId,
  node_id: nodeId,
  state,
  report: scanId,
  error: null,
  cached: false,
  updated_at: '',
});

test('Closing the form before start acknowledges still cancels its owned scan', async () => {
  const started = deferred<DiscoveryJob<string>>();
  const cancelled: string[] = [],
    rendered: string[] = [];
  const control = createDiscoveryController<string>(
    {
      start: () => started.promise,
      get: async () => {
        throw new Error('No polling after unmount');
      },
      cancel: async (id) => {
        cancelled.push(id);
      },
    },
    {
      job: (value) => rendered.push(value.scan_id),
      error: (error) => {
        throw error;
      },
    },
  );
  control.start({ node_id: 'local' });
  control.dispose();
  started.resolve(job('late'));
  await tick();
  assert.deepEqual(cancelled, ['late']);
  assert.deepEqual(rendered, []);
});

test('Switching devices ignores late old candidates and never cancels the new scan', async () => {
  const old = deferred<DiscoveryJob<string>>();
  const cancelled: string[] = [],
    rendered: string[] = [];
  const control = createDiscoveryController<string>(
    {
      start: (params) =>
        params.node_id === 'local' ? old.promise : Promise.resolve(job('server-scan', 'server')),
      get: async (id) => job(id, 'server'),
      cancel: async (id) => {
        cancelled.push(id);
      },
    },
    {
      job: (value) => rendered.push(value.scan_id),
      error: (error) => {
        throw error;
      },
    },
    10000,
  );
  control.start({ node_id: 'local' });
  control.start({ node_id: 'server' });
  old.resolve(job('old-scan'));
  await tick();
  assert.deepEqual(cancelled, ['old-scan']);
  assert.deepEqual(rendered, ['server-scan']);
  control.dispose();
  assert.deepEqual(cancelled, ['old-scan', 'server-scan']);
});

test('Polling waits for its previous request and cancellation aborts a pending read', async () => {
  const reading = deferred<DiscoveryJob<string>>();
  const requestStarted = deferred<AbortSignal>();
  const cancelled: string[] = [],
    rendered: string[] = [];
  let requests = 0;
  const control = createDiscoveryController<string>(
    {
      start: async () => job('scan'),
      get: (_id, signal) => {
        requests++;
        requestStarted.resolve(signal);
        return reading.promise;
      },
      cancel: async (id) => {
        cancelled.push(id);
      },
    },
    {
      job: (value) => rendered.push(value.state),
      error: (error) => {
        throw error;
      },
    },
    0,
  );
  control.start({ node_id: 'local' });
  const signal = await requestStarted.promise;
  await tick();
  await tick();
  assert.equal(requests, 1);
  control.cancel();
  assert.equal(signal.aborted, true);
  reading.resolve(job('scan', 'local', 'completed'));
  await tick();
  assert.deepEqual(cancelled, ['scan']);
  assert.deepEqual(rendered, ['running']);
});

test('Completed scans stop polling and a failed read releases the owned scan', async () => {
  const cancelled: string[] = [],
    errors: unknown[] = [];
  let gets = 0;
  const control = createDiscoveryController<string>(
    {
      start: async (params) =>
        job(params.node_id, params.node_id, params.node_id === 'local' ? 'completed' : 'running'),
      get: async () => {
        gets++;
        throw new Error('disconnected');
      },
      cancel: async (id) => {
        cancelled.push(id);
      },
    },
    { job: () => {}, error: (error) => errors.push(error) },
    0,
  );
  control.start({ node_id: 'local' });
  await tick();
  await tick();
  assert.equal(gets, 0);
  control.start({ node_id: 'remote' });
  await tick();
  await tick();
  assert.equal(errors.length, 1);
  assert.deepEqual(cancelled, ['remote']);
  control.dispose();
});

test('A response for another node is never presented as a usable installation', async () => {
  const cancelled: string[] = [],
    errors: unknown[] = [],
    rendered: unknown[] = [];
  const control = createDiscoveryController<string>(
    {
      start: async () => job('wrong', 'another-server'),
      get: async () => {
        throw new Error('should not poll');
      },
      cancel: async (id) => {
        cancelled.push(id);
      },
    },
    { job: (value) => rendered.push(value), error: (error) => errors.push(error) },
  );
  control.start({ node_id: 'local' });
  await tick();
  assert.deepEqual(rendered, []);
  assert.deepEqual(cancelled, ['wrong']);
  assert.equal(errors.length, 1);
  control.dispose();
});
