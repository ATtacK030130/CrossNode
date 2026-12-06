import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationDataDirectory } from '../packages/platform/src/paths.ts';

test('macOS stores application state in Application Support independently of Windows variables', () => {
  assert.equal(applicationDataDirectory({ platform: 'darwin', home: '/Users/Space Name',
    environment: { LOCALAPPDATA: 'C:\\Unexpected', APPDATA: 'C:\\Roaming' } }),
  '/Users/Space Name/Library/Application Support/CrossnodeWorkstation');
});

test('Windows keeps its existing application data identity and installed path requirement', () => {
  assert.equal(applicationDataDirectory({ platform: 'win32', home: 'C:\\Users\\Me',
    environment: { LOCALAPPDATA: 'C:\\Users\\Me\\AppData\\Local' } }),
  'C:\\Users\\Me\\AppData\\Local\\CrossnodeWorkstation');
  assert.throws(() => applicationDataDirectory({ platform: 'win32', home: 'C:\\Users\\Me',
    environment: {}, requireWindowsLocalAppData: true }), /LOCALAPPDATA/);
});

test('other existing development platforms retain their previous home directory identity', () => {
  assert.equal(applicationDataDirectory({ platform: 'linux', home: '/home/me', environment: {} }),
    '/home/me/CrossnodeWorkstation');
});
