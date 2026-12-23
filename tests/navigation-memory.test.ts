import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startupNavigation, explicitNavigation, navigationAfterRemoval, selectProjectRoute } from '../packages/workbench/src/lib-navigation-memory.ts';

const projects = [{ id: 'first', is_primary: false }, { id: 'primary', is_primary: true }, { id: 'last', is_primary: false }];
const empty = { project: null, view: 'sessions' as const, item: null };

test('startup restores ordinary conversations and clears retired targets in the same project', () => {
  for (const item of ['chat-ordinary', 'teamchat-squad', 'teamrun-legacy', 'session-legacy']) {
    assert.deepEqual(startupNavigation(empty, projects, { project_id: 'last', view: 'sessions', item }, 'first', false),
      { project: 'last', view: 'sessions', item: item === 'chat-ordinary' ? item : null });
  }
  assert.deepEqual(startupNavigation(empty, projects, null, null, false), { ...empty, project: 'first' });
  assert.deepEqual(startupNavigation(empty, projects, { project_id: 'removed', view: 'sessions', item: 'chat-old' }, 'last', false),
    { ...empty, project: 'last' });
});

test('explicit project and global deep links win over saved navigation', () => {
  const remembered = { project_id: 'last', view: 'sessions' as const, item: 'chat-saved' };
  for (const project of ['first', 'missing-project']) {
    const link = { project, view: 'sessions' as const, item: 'chat-explicit' };
    assert.equal(explicitNavigation(link), true);
    assert.deepEqual(startupNavigation(link, projects, remembered, null, true), link);
  }
  assert.deepEqual(startupNavigation({ project: null, view: 'nodes', item: null }, projects, remembered, null, true),
    { project: 'last', view: 'nodes', item: null });
  assert.equal(explicitNavigation(empty), false);
});

test('removing the selected project clears its conversation and chooses an available peer without primary priority', () => {
  const list = [{ id: 'closed', open: false }, { id: 'open', open: true }, { id: 'current', open: true }];
  const current = { project: 'current', view: 'team' as const, item: 'teamchat-old' };
  assert.deepEqual(navigationAfterRemoval(current, list, 'current'), { project: 'open', view: 'sessions', item: null });
  assert.deepEqual(navigationAfterRemoval(current, [list[0], list[2]], 'current'), { project: 'closed', view: 'sessions', item: null });
  assert.deepEqual(navigationAfterRemoval(current, [list[2]], 'current'), { project: null, view: 'projects', item: null });
  assert.equal(navigationAfterRemoval(current, list, 'open'), current, 'removing another project never steals navigation');
});

test('switching project in management views stays on the current page without jumping back to sessions', () => {
  for (const view of ['executions', 'records', 'memories', 'lab'] as const) {
    assert.deepEqual(
      selectProjectRoute({ project: 'project-a', view, item: 'old-item' }, 'project-b', { view: 'sessions', item: 'chat-b' }),
      { project: 'project-b', view, item: null },
    );
  }
  assert.deepEqual(
    selectProjectRoute({ project: 'project-a', view: 'system', item: 'archive' }, 'project-b', { view: 'sessions', item: 'chat-b' }),
    { project: 'project-b', view: 'system', item: 'archive' },
  );
  assert.deepEqual(
    selectProjectRoute({ project: 'project-a', view: 'agents', item: null }, 'project-b', { view: 'sessions', item: 'chat-b' }),
    { project: 'project-b', view: 'agents', item: null },
  );
  assert.deepEqual(
    selectProjectRoute({ project: 'project-a', view: 'sessions', item: 'chat-a' }, 'project-b', { view: 'sessions', item: 'chat-b' }),
    { project: 'project-b', view: 'sessions', item: 'chat-b' },
  );
});
