import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationRoute, href, readRoute } from '../packages/workbench/src/lib-hooks.ts';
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

test('A chat saved with a bare UUID opens as a chat, while execution records keep their own view', () => {
  const item = '7bd7c6ce-1e52-4dc7-b575-1f8d856da665';
  const chat = { project: 'work', view: 'sessions' as const, item };
  assert.deepEqual(conversationRoute(chat), chat);
  assert.equal(href(chat), '#/p/work/sessions/' + item);
  assert.deepEqual(readRoute(href(chat)), chat);
  assert.deepEqual(
    startupNavigation({ project: null, view: 'sessions', item: null }, [{ id: 'work' }],
      { project_id: 'work', view: 'sessions', item }, null, false),
    chat,
  );
  // An explicit record link is never reinterpreted, whatever its ID looks like.
  const record = { project: 'work', view: 'executions' as const, item };
  assert.deepEqual(readRoute(href(record)), record);
  // Turn IDs sent by the phone are 32 hex digits without dashes: still execution records.
  assert.equal(conversationRoute({ ...chat, item: item.replaceAll('-', '') }).view, 'executions');
});
