import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  conversationTree,
  visibleConversationRows,
  conversationAncestors,
  conversationForkTitle,
  loadConversationRoots,
  FOLDER_CONVERSATION_LIMIT,
  foldConversationRoots,
} from '../packages/workbench/src/lib-conversation-tree.ts';

const entry = (id: string, created: number, parent?: string, root?: string, title = id) => ({
  id, created_at: String(created).padStart(3, '0'), kind: 'agent',
  value: { title, fork_parent_id: parent, fork_root_id: root },
});

test('forks and forks of forks all sit one level below their original conversation', () => {
  const tree = conversationTree([
    entry('nested', 4, 'child', 'original'), entry('other', 3),
    entry('child', 2, 'original', 'original'), entry('original', 1),
  ]);
  assert.deepEqual(visibleConversationRows(tree.roots, new Set()).map(row => [row.node.entry.id, row.depth]),
    [['original', 0], ['nested', 1], ['child', 1], ['other', 0]]);
  assert.equal(tree.nodes.get('nested')!.children.length, 0);
  assert.deepEqual(conversationAncestors(tree.nodes, 'nested'), ['original']);
});

test('collapsing the original hides every fork and selection can reopen the single containing group', () => {
  const tree = conversationTree([entry('original', 1), entry('child', 2, 'original', 'original'), entry('nested', 3, 'child', 'original')]);
  const closed = new Set(['original']);
  assert.deepEqual(visibleConversationRows(tree.roots, closed).map(row => row.node.entry.id), ['original']);
  for (const id of conversationAncestors(tree.nodes, 'nested')) closed.delete(id);
  assert.deepEqual(visibleConversationRows(tree.roots, closed).map(row => row.depth), [0, 1, 1]);
});

test('missing or hidden original conversations do not hide their surviving forks or invent another parent', () => {
  const tree = conversationTree([entry('child', 2, 'original', 'original'), entry('nested', 3, 'child', 'original')]);
  assert.deepEqual(visibleConversationRows(tree.roots, new Set(['child'])).map(row => [row.node.entry.id, row.depth]),
    [['nested', 0], ['child', 0]]);
});

test('identical fork titles remain separate rows and keep creation ordering', () => {
  const tree = conversationTree([entry('original', 1), entry('fork-b', 3, 'original', 'original', 'Title (fork)'), entry('fork-a', 2, 'original', 'original', 'Title (fork)')]);
  assert.deepEqual(tree.roots[0].children.map(row => row.entry.id), ['fork-b', 'fork-a']);
  assert.deepEqual(conversationForkTitle('A very long title (fork)'), { title:'A very long title', suffix:' (fork)' });
  assert.deepEqual(conversationForkTitle('A very long title (fork 2)'), { title:'A very long title', suffix:' (fork 2)' });
  assert.deepEqual(conversationForkTitle('My custom title'), { title:'My custom title', suffix:'' });
});

test('cross-page root loading deduplicates requests and leaves page rows and cursor untouched', async () => {
  const page: Array<{id:string;project_id:string;fork_root_id?:string}> = [{id:'a',project_id:'p',fork_root_id:'original'}, {id:'b',project_id:'p',fork_root_id:'original'}];
  const before = JSON.stringify(page), calls: string[] = [];
  const roots = await loadConversationRoots('p', page, async id => { calls.push(id); return {id,project_id:'p',fork_root_id:undefined}; });
  assert.deepEqual(calls, ['original']);
  assert.deepEqual(roots.map(row => row.id), ['original']);
  assert.equal(JSON.stringify(page), before);
});

test('root loading never brings deleted, archived, unavailable or another-project roots into the active list', async () => {
  const page: Array<{id:string;project_id:string;fork_root_id?:string;archived?:boolean;deleted?:boolean}> = ['deleted','archived','missing','foreign'].map(id => ({id:'child-'+id,project_id:'p',fork_root_id:id}));
  const roots = await loadConversationRoots('p', page, async id => {
    if(id==='missing')throw new Error('NOT_FOUND');
    return {id,project_id:id==='foreign'?'other':'p',fork_root_id:undefined,deleted:id==='deleted',archived:id==='archived'};
  });
  assert.deepEqual(roots, []);
});

test('foldConversationRoots defaults to 6 rows and preserves selected and priority roots', () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry(`c${i + 1}`, 10 - i));
  const tree = conversationTree(entries, 'created');
  assert.equal(FOLDER_CONVERSATION_LIMIT, 6);

  // Collapsed default: first 6 shown, 4 hidden, total 10.
  const collapsed = foldConversationRoots(tree.roots, { expanded: false });
  assert.deepEqual(collapsed.shown.map((r) => r.entry.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  assert.equal(collapsed.hiddenCount, 4);
  assert.equal(collapsed.totalCount, 10);
  assert.equal(collapsed.canCollapse, false);

  // Selected conversation past index 6 and priority (running) conversation stay visible.
  const retained = foldConversationRoots(tree.roots, {
    expanded: false,
    selectedRootId: 'c9',
    isPriority: (node) => node.entry.id === 'c8',
  });
  assert.deepEqual(retained.shown.map((r) => r.entry.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c8', 'c9']);
  assert.equal(retained.hiddenCount, 2);

  // Expanded shows all and enables "See less".
  const expanded = foldConversationRoots(tree.roots, { expanded: true });
  assert.equal(expanded.shown.length, 10);
  assert.equal(expanded.hiddenCount, 0);
  assert.equal(expanded.canCollapse, true);

  // Folders at or below limit never show fold toggle.
  const small = foldConversationRoots(tree.roots.slice(0, 6), { expanded: false });
  assert.equal(small.shown.length, 6);
  assert.equal(small.hiddenCount, 0);
  assert.equal(small.canCollapse, false);
});
