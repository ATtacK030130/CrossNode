import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';

test('last conversation location survives database reopen and independent preference changes', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-navigation-'));
  t.after(async () => {
    db.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-navigation-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const filename = path.join(directory, 'catalogue.sqlite');
  let db = new DatabaseSync(filename);
  let preferences = new WorkbenchPreferences(db);
  const first = { project_id: 'project-b', view: 'sessions' as const, item: 'chat-conversation-b' };
  preferences.set('en', first);
  preferences.set('zh-CN');
  db.close();
  db = new DatabaseSync(filename);
  preferences = new WorkbenchPreferences(db);
  assert.deepEqual(preferences.get(), { locale: 'zh-CN', notify_mode: 'background', notify_approvals: true, last_route: first });
  const team = { ...first, item: 'teamchat-last-team' };
  preferences.set('zh-CN', team);
  assert.deepEqual(preferences.get().last_route, team);
  preferences.set('en');
  assert.deepEqual(preferences.get().last_route, team);
  preferences.set('en', null);
  assert.deepEqual(preferences.get(), { locale: 'en', notify_mode: 'background', notify_approvals: true, last_route: null });
});

test('navigation preference patches support conversation routes and explicit clearing', () => {
  for (const view of ['sessions', 'team', 'squad-run']) {
    const update = { last_route: { project_id: 'project-b', view, item: 'last-chat' } };
    assert.equal(procedures['system.preferences.set'].safeParse(update).success, true);
  }
  assert.equal(procedures['system.preferences.set'].safeParse({ last_route: null }).success, true);
  assert.equal(procedures['system.preferences.set'].safeParse({}).success, false);
  assert.equal(procedures['system.preferences.set'].safeParse({ last_route: { project_id: 'project-b', view: 'sessions', item: null } }).success, true);
});
