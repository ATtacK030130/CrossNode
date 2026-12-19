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

test('Linux follows XDG_DATA_HOME when absolute and defaults to ~/.local/share', () => {
  assert.equal(
    applicationDataDirectory({ platform: 'linux', home: '/home/me', environment: {} }),
    '/home/me/.local/share/CrossnodeWorkstation',
  );
  assert.equal(
    applicationDataDirectory({
      platform: 'linux',
      home: '/home/me',
      environment: { XDG_DATA_HOME: '/srv/xdg-data' },
    }),
    '/srv/xdg-data/CrossnodeWorkstation',
  );
  assert.equal(
    applicationDataDirectory({
      platform: 'linux',
      home: '/home/me',
      environment: { XDG_DATA_HOME: 'relative/path' },
    }),
    '/home/me/.local/share/CrossnodeWorkstation',
  );
});

test('other existing development platforms retain their previous home directory identity', () => {
  assert.equal(
    applicationDataDirectory({ platform: 'freebsd', home: '/home/me', environment: {} }),
    '/home/me/CrossnodeWorkstation',
  );
});
