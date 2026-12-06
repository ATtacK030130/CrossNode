import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type { SFTPWrapper } from 'ssh2';
import { readBridgeMetadata } from '../packages/connection-service/src/bridge-metadata.ts';

const directory = '/fixture/bridge';
function source(files: Record<string, string | Buffer>) {
  const opened: string[] = [];
  const sftp = { createReadStream(file: string) {
    opened.push(file);
    const value = files[file];
    const stream = new PassThrough();
    queueMicrotask(() => value === undefined ? stream.destroy(new Error('missing')) : stream.end(value));
    return stream;
  } } as unknown as SFTPWrapper;
  return { sftp, opened };
}
const bridge = (extra: Record<string, unknown> = {}) => JSON.stringify({
  endpoint: 'http://127.0.0.1:54321', token_file: directory + '/capability.token', ...extra,
});

test('metadata overlaps independent reads and only reads endpoint indirection when configured', async () => {
  const streams = new Map<string, PassThrough>();
  const sftp = { createReadStream(file: string) {
    const stream = new PassThrough(); streams.set(file, stream); return stream;
  } } as unknown as SFTPWrapper;
  const pending = readBridgeMetadata(sftp, directory);
  // No response has arrived. Both independent SFTP reads must already exist.
  assert.deepEqual([...streams.keys()], [directory + '/bridge.json', directory + '/capability.token']);
  streams.get(directory + '/bridge.json')!.end(bridge());
  streams.get(directory + '/capability.token')!.end(' fixture-token\n');
  assert.deepEqual(await pending, { port: 54321, capability: 'fixture-token' });
  assert.equal(streams.size, 2);
  const f = source({
    [directory + '/bridge.json']: bridge({ endpoint: undefined, endpoint_file: directory + '/endpoint.json' }),
    [directory + '/capability.token']: 'fixture-token',
    [directory + '/endpoint.json']: JSON.stringify({ endpoint: 'http://127.0.0.1:12345' }),
  });
  assert.equal((await readBridgeMetadata(f.sftp, directory)).port, 12345);
  assert.deepEqual(f.opened, [directory + '/bridge.json', directory + '/capability.token', directory + '/endpoint.json']);
});

test('metadata rejects unexpected endpoint and token paths before any foreign file read', async () => {
  for (const extra of [
    { endpoint: 'http://example.com:12345' },
    { endpoint: 'http://127.0.0.1:12345/path' },
    { endpoint: 'http://name:secret@127.0.0.1:12345' },
    { endpoint: undefined, endpoint_file: '/another/endpoint.json' },
    { token_file: '/another/token' },
  ]) {
    const f = source({ [directory + '/bridge.json']: bridge(extra), [directory + '/capability.token']: 'fixture-token' });
    await assert.rejects(readBridgeMetadata(f.sftp, directory), { code: 'INVALID_CONFIG' });
    assert.deepEqual(f.opened, [directory + '/bridge.json', directory + '/capability.token']);
  }
});

test('missing, oversized and prematurely closed metadata reject instead of hanging or forwarding', async () => {
  for (const value of [undefined, Buffer.alloc(4097, 65)]) {
    const f = source({ [directory + '/bridge.json']: bridge(), ...(value ? { [directory + '/capability.token']: value } : {}) });
    await assert.rejects(readBridgeMetadata(f.sftp, directory), { code: 'REMOTE_CONFIG_UNAVAILABLE' });
  }
  const sftp = { createReadStream() { const stream = new PassThrough(); queueMicrotask(() => stream.destroy()); return stream; } } as unknown as SFTPWrapper;
  await assert.rejects(readBridgeMetadata(sftp, directory), { code: 'REMOTE_CONFIG_UNAVAILABLE' });
});
