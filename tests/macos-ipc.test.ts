import { test } from 'node:test';
import assert from 'node:assert/strict';
import { macControlSocketAddress } from '../packages/connection-service/src/control.ts';

test('macOS service sockets fit sun_path even when application paths are long or contain Unicode', () => {
  const directory = '/Users/很长的用户名/Library/Application Support/CrossnodeWorkstation/' + 'nested/'.repeat(40);
  const address = macControlSocketAddress(directory, 501);
  assert.ok(Buffer.byteLength(address) < 104);
  assert.match(address, /^\/private\/tmp\/crossnode-service-501\/[a-f0-9]{32}\.sock$/);
  assert.equal(address, macControlSocketAddress(directory + '../nested/', 501));
  assert.notEqual(address, macControlSocketAddress(directory, 502));
  assert.notEqual(macControlSocketAddress('/Users/Test/service', 501), macControlSocketAddress('/Users/test/service', 501));
  assert.throws(() => macControlSocketAddress('/tmp', -1));
});
