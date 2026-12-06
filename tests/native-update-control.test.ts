import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NativeUpdateControl } from '../packages/coordinator/src/native-update-control.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const frame = (id: string, method: string, params: Record<string, unknown> = {}) =>
  ({ native_update: 1, type: 'request', id, method, params });
const updateTarget = { version: '0.1.1', schema_version: 1 };
function fixture(installed = true) {
  const responses: any[] = [];
  let prepareCalls = 0, cancelCalls = 0, closing = false;
  let current: { phase: 'idle' | 'checking' | 'prepared'; target_version: string | null;
    checkpoint_id: string | null; expires_at: number | null; blockers: []; schema_version: number } =
    { phase: 'idle', target_version: null, checkpoint_id: null, expires_at: null, blockers: [], schema_version: 1 };
  const ports = {
    installed, closing: () => closing, send: (value: any) => responses.push(value),
    updates: {
      status: () => ({ ...current }),
      prepare: async (_value: typeof updateTarget) => {
        prepareCalls++; current = { ...current, phase: 'prepared', checkpoint_id: 'fixture', expires_at: Date.now() + 120000 };
        return { ready: true as const, checkpoint_id: 'fixture', expires_at: current.expires_at! };
      },
      cancel: async () => { cancelCalls++; current = { ...current, phase: 'idle', checkpoint_id: null, expires_at: null }; return ports.updates.status(); },
    },
  };
  return { bridge: new NativeUpdateControl(ports), ports, responses,
    stats: () => ({ prepareCalls, cancelCalls }), close: () => { closing = true; } };
}

test('native update control accepts only scoped typed parent requests and rejects extra install options', async () => {
  const f = fixture();
  for (const input of [{}, frame('id', 'install'), { ...frame('id', 'prepare', updateTarget), token: 'wrong' }, frame('../id', 'status')])
    assert.equal(f.bridge.handle(input), false);
  assert.equal(f.bridge.handle(frame('bad-params', 'prepare', { ...updateTarget, executable: 'untrusted.exe' })), true);
  await tick();
  assert.equal(f.responses[0].error.code, 'INVALID_REQUEST');
  assert.equal(f.stats().prepareCalls, 0);
});

test('source build and closing Host cannot prepare installation, while status stays readable', async () => {
  const dev = fixture(false);
  dev.bridge.handle(frame('dev', 'prepare', updateTarget));
  dev.bridge.handle(frame('read', 'status'));
  const closing = fixture(); closing.close(); closing.bridge.handle(frame('closing', 'prepare', updateTarget));
  await tick();
  assert.equal(dev.responses.find(x => x.id === 'dev').error.code, 'DEVELOPMENT_BUILD');
  assert.equal(dev.responses.find(x => x.id === 'read').ok, true);
  assert.equal(closing.responses[0].error.code, 'UPDATE_HOST_CLOSING');
  assert.equal(dev.stats().prepareCalls + closing.stats().prepareCalls, 0);
});

test('same desktop request replays its receipt without a second checkpoint and changed intent is rejected', async () => {
  const f = fixture();
  f.bridge.handle(frame('same', 'prepare', updateTarget));
  f.bridge.handle(frame('same', 'prepare', updateTarget));
  f.bridge.handle(frame('same', 'prepare', { ...updateTarget, version: '0.1.2' }));
  await tick();
  assert.equal(f.stats().prepareCalls, 1);
  assert.equal(f.responses.filter(x => x.ok).length, 2);
  assert.equal(f.responses.find(x => !x.ok).error.code, 'VERSION_CONFLICT');
});

test('cancellation can join a preparation in flight instead of waiting behind its reply', async () => {
  const f = fixture();
  let finish!: (value: { ready: true; checkpoint_id: string; expires_at: number }) => void;
  f.ports.updates.prepare = () => new Promise(resolve => { finish = resolve; });
  f.ports.updates.cancel = async () => { finish({ ready: true, checkpoint_id: 'discarded', expires_at: 0 }); return f.ports.updates.status(); };
  f.bridge.handle(frame('prepare', 'prepare', updateTarget));
  f.bridge.handle(frame('cancel', 'cancel'));
  await tick();
  assert.equal(f.responses.length, 2);
  assert.equal(f.responses.find(x => x.id === 'cancel').ok, true);
});

test('unexpected private preparation exceptions do not disclose internal paths or credentials', async () => {
  const f = fixture();
  f.ports.updates.prepare = async () => { throw new Error('secret-token /private/checkpoint'); };
  f.bridge.handle(frame('failure', 'prepare', updateTarget));
  await tick();
  assert.equal(f.responses[0].error.code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(f.responses).includes('secret-token'), false);
});

test('cached successful preparation cannot authorize installation after cancellation or expiry', async () => {
  const f = fixture();
  f.bridge.handle(frame('prepare-once', 'prepare', updateTarget)); await tick();
  assert.equal(f.responses[0].result.ready, true);
  f.bridge.handle(frame('cancel-once', 'cancel')); await tick();
  f.bridge.handle(frame('prepare-once', 'prepare', updateTarget)); await tick();
  assert.equal(f.responses.at(-1).error.code, 'UPDATE_PREPARATION_EXPIRED');
  assert.equal(f.stats().prepareCalls, 1, 'receipt replay never performs another preparation');
  const g = fixture();
  g.bridge.handle(frame('expired', 'prepare', updateTarget)); await tick();
  const prepared = g.ports.updates.status();
  g.ports.updates.status = () => ({ ...prepared, expires_at: Date.now() - 1 });
  g.bridge.handle(frame('expired', 'prepare', updateTarget)); await tick();
  assert.equal(g.responses.at(-1).error.code, 'UPDATE_PREPARATION_EXPIRED');
});
