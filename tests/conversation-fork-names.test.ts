import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationForks, forkTitle } from '../packages/coordinator/src/conversation-forks.ts';

test('legacy forks migrate source-derived suffixes once without renaming custom titles', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,title TEXT,revision INTEGER);
    CREATE TABLE conversation_forks(conversation_id TEXT PRIMARY KEY,source_conversation_id TEXT,
      source_turn_id TEXT,created_at TEXT);
    INSERT INTO conversations VALUES('root','布局讨论',1),('first','布局讨论 · 分支',1),
      ('nested','布局讨论 · 分支 · 分支',1),('custom','另一个方案',2),
      ('custom-child','另一个方案 · 分支',1),('sibling','布局讨论 · 分支',1);
    INSERT INTO conversation_forks VALUES('first','root','turn','2026-01-01'),
      ('nested','first','turn','2026-01-01'),('custom','root','turn','2026-01-02'),
      ('custom-child','custom','turn','2026-01-03'),('sibling','root','turn','2026-01-04');`);
  const forks = new ConversationForks(db);
  assert.equal(forks.get('nested')?.root_conversation_id, 'root');
  assert.equal(db.prepare("SELECT title FROM conversations WHERE id='nested'").get()!.title, '布局讨论 (fork 2)');
  assert.equal(db.prepare("SELECT title FROM conversations WHERE id='first'").get()!.title, '布局讨论 (fork)');
  assert.equal(db.prepare("SELECT title FROM conversations WHERE id='sibling'").get()!.title, '布局讨论 (fork)');
  assert.equal(db.prepare("SELECT title FROM conversations WHERE id='custom'").get()!.title, '另一个方案');
  assert.equal(db.prepare("SELECT title FROM conversations WHERE id='custom-child'").get()!.title, '另一个方案 (fork)');
  const before = db.prepare('SELECT * FROM conversations ORDER BY id').all();
  new ConversationForks(db);
  assert.deepEqual(db.prepare('SELECT * FROM conversations ORDER BY id').all(), before);
  // Purging the root and an intermediate conversation leaves durable family identity.
  db.prepare("DELETE FROM conversations WHERE id IN ('root','first')").run();
  assert.equal(forks.get('nested')?.root_conversation_id, 'root');
  assert.equal(forks.get('nested')?.source_conversation_id, 'first');
  assert.ok(!db.prepare('PRAGMA table_info(conversation_forks)').all().some(row => row.name === 'fork_number'));
});

test('source-title naming matches Claude suffix parsing rather than an independent depth or sequence', () => {
  assert.equal(forkTitle('布局讨论'), '布局讨论 (fork)');
  assert.equal(forkTitle('布局讨论 (fork)'), '布局讨论 (fork 2)');
  assert.equal(forkTitle('布局讨论 (fork 2)'), '布局讨论 (fork 3)');
  assert.equal(forkTitle('另一个方案'), '另一个方案 (fork)');
  assert.equal(forkTitle('布局讨论 (fork 11)'), '布局讨论 (fork 12)');
  assert.equal(forkTitle('布局讨论 (fork x)'), '布局讨论 (fork x) (fork)');
});

test('fork titles retain their readable suffix for long Unicode titles', () => {
  const title = forkTitle('🌱'.repeat(200) + ' (fork 20)');
  assert.equal([...title].length, 200);
  assert.ok(title.endsWith(' (fork 21)'));
});
