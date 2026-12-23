import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationRoute, href } from '../packages/workbench/src/lib-hooks.ts';
import { startupNavigation } from '../packages/workbench/src/lib-navigation-memory.ts';

test('Retired team bookmarks return to the same project conversation list', () => {
  for (const view of ['team', 'squad-run', 'squads'] as const) {
    assert.equal(href({ project: 'work', view, item: 'old-team' }), '#/p/work/sessions');
  }
  for (const item of ['teamchat-old', 'teamrun-old']) {
    assert.deepEqual(conversationRoute({ project: 'work', view: 'sessions', item }), {
      project: 'work', view: 'sessions', item: null,
    });
  }
  const startup = startupNavigation(
    { project: null, view: 'sessions', item: null },
    [{ id: 'work' }],
    { project_id: 'work', view: 'team', item: 'old-team' },
    null,
    false,
  );
  assert.deepEqual(startup, { project: 'work', view: 'sessions', item: null });
  assert.equal(href({ project: 'work', view: 'sessions', item: 'chat-current' }), '#/p/work/sessions/chat-current');
  assert.equal(href({ project: 'work', view: 'executions', item: 'session-current' }), '#/p/work/executions/session-current');
  assert.equal(href({ project: 'work', view: 'sessions', item: 'session-legacy' }), '#/p/work/executions/session-legacy');
  assert.deepEqual(conversationRoute({ project: 'work', view: 'sessions', item: 'session-legacy' }), {
    project: 'work', view: 'executions', item: 'session-legacy',
  });
});
