import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Files } from '../packages/p0-host/src/files.ts';
import { gitHeadOid } from '../packages/p0-host/src/git.ts';
import { classifySwarmSnapshotDelivery } from '../packages/contracts/src/swarm-delivery.ts';
import { isPendingSwarmDispatchTurn } from '../packages/workbench/src/lib-swarm-core.ts';

test('gitHeadOid reads only HEAD and returns null without a commit', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-head-oid-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  const files = await Files.open(root);

  assert.equal(await gitHeadOid(files), null, 'non-Git directory');
  git('init');
  assert.equal(await gitHeadOid(files), null, 'unborn branch');
  await fs.writeFile(path.join(root, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-m', 'first');
  await fs.writeFile(path.join(root, 'a.txt'), 'dirty\n');
  assert.equal(await gitHeadOid(files), git('rev-parse', 'HEAD'), 'dirty tree still reports HEAD');
});

const dispatchTurn = (id: string, text: string, swarm_id = 'sw_1', phase = 'dispatch') => ({
  id,
  text,
  swarm: { swarm_id, role: 'coordinator', phase },
});

test('a starting Swarm bubble is replaced by the first dispatch turn, however short the prompt', () => {
  const classified = classifySwarmSnapshotDelivery({
    swarmId: '',
    idempotencyKey: 'swstart_1',
    knownTurnIds: new Set(['old']),
    snapshot: {
      swarm: { id: 'sw_1', status: 'active', board_head_seq: 1 },
      members: [{ name: 'coordinator', role: 'coordinator', member_state: 'spawning', delivered_seq: 0 }],
      recent_messages: [{ seq: 1, idempotency_key: 'swstart_1' }],
    },
  });
  assert.equal(classified.swarm_id, 'sw_1');
  assert.equal(classified.status, 'queued_on_board');
  assert.equal(classified.seq, 1);

  const pending = {
    swarmId: classified.swarm_id,
    text: '/swarm',
    seq: classified.seq,
    starts: true,
    knownTurnIds: new Set(['old']),
  };
  // The status snapshot may still say delivered_seq 0 when the turn is already loaded.
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi'), pending, 0), true);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi'), pending), true);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('old', '/swarm hi'), pending), false);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi', 'sw_2'), pending), false);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '', 'sw_1', 'report'), pending), false);
  assert.equal(isPendingSwarmDispatchTurn({ id: 't1', text: '/swarm hi' }, pending), false);
});

test('messages to a running Swarm keep the seq and text matching rules', () => {
  const pending = { swarmId: 'sw_1', text: 'hi', seq: 5, knownTurnIds: new Set<string>() };
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi'), pending, 4), false);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi'), pending, 5), true);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm hi'), pending), false);
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', 'hi'), pending), true);
  const long = { ...pending, text: 'a message longer than sixteen' };
  assert.equal(isPendingSwarmDispatchTurn(dispatchTurn('t1', '/swarm ' + long.text), long), true);
});
