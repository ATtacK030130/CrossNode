import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { agentToolSchemas, type Grant } from '../packages/contracts/src/index.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { Workspaces } from '../packages/coordinator/src/workspaces.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
  return res.stdout;
}

/** Twenty numbered lines, with the given ones replaced: far apart edits merge, equal lines collide. */
function lines(edits: Record<number, string> = {}): string {
  return Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
}

interface LandResult {
  stage: string;
  landing: { id: string; status: string };
  landed_commit_oid: string | null;
  primary_dirty_overlaps?: string[];
  conflict_files?: string[];
}

async function createHarness(t: TestContext, options: { subproject?: string } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-snapshot-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const repo = fixture.root;
  const root = options.subproject ? path.join(repo, ...options.subproject.split('/')) : repo;
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'shared.txt'), lines());
  await fs.writeFile(path.join(root, 'src', 'a.txt'), 'a\n');
  await fs.writeFile(path.join(root, 'src', 'b.txt'), 'b\n');
  await fs.writeFile(path.join(repo, '.gitignore'), 'ignored/\n');
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Swarm Snapshot');
  await git(repo, 'config', 'user.email', 'snapshot@crossnode.test');
  await git(repo, 'config', 'core.autocrlf', 'false');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-m', 'initial commit');
  fixture.config.workspace.root = root;

  const host = await Host.open(fixture.config);
  const db = new DatabaseSync(':memory:');
  const workspaces = new Workspaces(db);
  const store = new SwarmStore(db);
  const grants = new Map<string, Grant>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  let seq = 0;
  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id: string) =>
        ({
          id,
          provider: 'claude',
          node_id: 'local',
          model: 'claude-opus-4-6',
          reasoning_effort: 'high',
          revision: 1,
        }) as ReturnType<SwarmService['ports']['profiles']['get']>,
    },
    sessions: {
      create: () => {
        throw new Error('dispatchTurn intercepts sessions.create');
      },
      cancel: (id: string) => ({ id, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    workspaces,
    checkoutLeases: new CheckoutLeases(db),
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_snapshot_${++seq}`;
      const checkoutId = input.checkout_id ?? PRIMARY_CHECKOUT_ID;
      const checkout =
        checkoutId === PRIMARY_CHECKOUT_ID
          ? await host.checkouts.ensurePrimary()
          : host.checkouts.get(checkoutId);
      const grant: Grant = {
        id,
        token_hash: createHash('sha256').update(id).digest('hex'),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        checkout: {
          id: checkout.checkout_id,
          generation: checkout.generation,
          root_identity: checkout.root_fs_id,
        },
        swarm: input.swarm,
      };
      host.config.grants.push(grant);
      grants.set(id, grant);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  });
  t.after(async () => {
    await service.close();
    await host.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const snap = (await service.ownerInvoke('swarm.start', {
    project_id: host.config.workspace.id,
    host_conversation_id: 'conv_snapshot',
    prompt: 'Edit in worktrees',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_snapshot',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordinator = grants.get(dispatched[0]!.grant_id)!;
  const invoke = async <T>(tool: string, args: Record<string, unknown>) =>
    (await service.invoke(coordinator, tool, { idempotency_key: `key_${++seq}`, ...args })) as T;
  const plan = async (names: string[]) =>
    (await service.invoke(coordinator, 'swarm_land_plan', { member_names: names })) as {
      ready_to_land: boolean;
      predicted_stage4_outcome: string;
      pairwise_conflicts: unknown[];
    };
  const turn = (name: string) => dispatched.find((ctx) => ctx.member.name === name);

  /** Spawns a worktree worker, lets it make `edit`, and brings it to a landable state. */
  const work = async (
    name: string,
    edit: (root: string) => Promise<unknown>,
    spawnArgs: Record<string, unknown> = {},
  ) => {
    const result = await invoke<{
      worktree_base?: {
        commit: string;
        includes_uncommitted_edits: boolean;
        excluded_path_count: number;
        excluded_paths: string[];
      };
    }>('swarm_spawn', {
      name,
      brief: `Task for ${name}`,
      permission: 'workspace_full',
      workspace: 'worktree',
      ...spawnArgs,
    });
    const checkout = host.checkouts.get(store.getMember(swarmId, name).checkout_id);
    await edit(checkout.code_root);
    await service.dispatchMemberTurn(swarmId, name);
    const deadline = Date.now() + 20_000;
    while (!turn(name)) {
      if (Date.now() > deadline) assert.fail(`${name} was not dispatched`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const ctx = turn(name)!;
    await service.settleTurn(swarmId, name, ctx.session_id, ctx.grant_id, null, {
      outcome: 'succeeded',
      final_assistant_text: 'Done.',
      had_external_evidence: true,
    });
    await service.anchorVerifiedTree(swarmId, { member_name: name });
    return { base: result.worktree_base, checkout, prompt: ctx.prompt };
  };
  const land = (names: string[], extra: Record<string, unknown> = {}) =>
    invoke<LandResult>('swarm_land_execute', { member_names: names, ...extra });

  return {
    repo,
    root,
    host,
    store,
    service,
    workspaces,
    swarmId,
    invoke,
    work,
    plan,
    land,
    write: (name: string, text: string) => fs.writeFile(path.join(root, name), text),
    read: (name: string) => fs.readFile(path.join(root, name), 'utf8'),
    head: async () => (await git(repo, 'rev-parse', 'HEAD')).trim(),
    status: () => git(repo, 'status', '--porcelain=v1', '-uall'),
  };
}

test('a worktree starts from the current content, and taking the snapshot changes nothing in primary', async (t) => {
  const h = await createHarness(t);
  await h.write('src/a.txt', 'a edited\n');
  await h.write('src/b.txt', 'b staged\n');
  await git(h.repo, 'add', 'src/b.txt');
  await h.write('draft.md', 'my draft\n');
  await h.write('.env', 'SECRET=1\n');
  await fs.mkdir(path.join(h.root, 'ignored'));
  await h.write('ignored/cache.txt', 'cache\n');
  const [status, head] = [await h.status(), await h.head()];
  const index = await fs.readFile(path.join(h.repo, '.git', 'index'));

  const { base, checkout, prompt } = await h.work('worker', async (root) => {
    assert.equal(await fs.readFile(path.join(root, 'src', 'a.txt'), 'utf8'), 'a edited\n');
    assert.equal(await fs.readFile(path.join(root, 'src', 'b.txt'), 'utf8'), 'b staged\n');
    assert.equal(await fs.readFile(path.join(root, 'draft.md'), 'utf8'), 'my draft\n');
    await assert.rejects(fs.access(path.join(root, '.env')));
    await assert.rejects(fs.access(path.join(root, 'ignored')));
    assert.equal(await git(root, 'status', '--porcelain'), '');
  });

  assert.equal(base?.includes_uncommitted_edits, true);
  assert.deepEqual(base?.excluded_paths, ['.env']);
  assert.equal(checkout.base_oid, base?.commit);
  assert.match(prompt, /a snapshot that includes the user's uncommitted edits/);
  assert.equal(await h.status(), status);
  assert.equal(await h.head(), head);
  assert.ok(index.equals(await fs.readFile(path.join(h.repo, '.git', 'index'))));
  assert.equal((await git(h.repo, 'log', '--oneline', 'main')).trim().split('\n').length, 1);
});

test('a clean primary and worktree_base="head" both start from HEAD', async (t) => {
  const h = await createHarness(t);
  const head = await h.head();
  const clean = await h.work('clean', async () => {});
  assert.equal(clean.checkout.base_oid, head);
  assert.equal(clean.base?.includes_uncommitted_edits, false);
  assert.doesNotMatch(clean.prompt, /includes the user's uncommitted edits/);

  await h.write('src/a.txt', 'a edited\n');
  const fromHead = await h.work(
    'from-head',
    async (root) => assert.equal(await fs.readFile(path.join(root, 'src', 'a.txt'), 'utf8'), 'a\n'),
    { worktree_base: 'head' },
  );
  assert.equal(fromHead.checkout.base_oid, head);
  assert.doesNotMatch(fromHead.prompt, /includes the user's uncommitted edits/);
});

test('the bridge sends worktree_base only when the caller chose one, so a not yet restarted Host still accepts spawns', () => {
  const call = { idempotency_key: 'k', name: 'w', brief: 'b', permission: 'workspace_full', workspace: 'worktree' };
  assert.equal('worktree_base' in agentToolSchemas.swarm_spawn.parse(call), false);
  assert.equal(agentToolSchemas.swarm_spawn.parse({ ...call, worktree_base: 'head' }).worktree_base, 'head');
  assert.equal(agentToolSchemas.swarm_spawn.safeParse({ ...call, worktree_base: 'other' }).success, false);
});

test('landing brings in only the worker edits and leaves the user edits uncommitted, even in one file', async (t) => {
  const h = await createHarness(t);
  await h.write('src/shared.txt', lines({ 2: 'user edit' }));
  await h.write('draft.md', 'my draft\n');
  const head = await h.head();
  await h.work('worker', async (root) => {
    await fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 18: 'worker edit' }));
    await fs.writeFile(path.join(root, 'draft.md'), 'my draft\nworker addition\n');
  });
  // The user keeps typing while the worker runs.
  await h.write('src/shared.txt', lines({ 2: 'user edit', 9: 'later user edit' }));

  const plan = await h.plan(['worker']);
  assert.equal(plan.ready_to_land, true);
  assert.equal(plan.predicted_stage4_outcome, 'auto_land');
  const landed = await h.land(['worker']);
  assert.equal(landed.stage, 'landed');
  assert.equal(
    await h.read('src/shared.txt'),
    lines({ 2: 'user edit', 9: 'later user edit', 18: 'worker edit' }),
  );
  assert.equal(await h.read('draft.md'), 'my draft\nworker addition\n');
  assert.equal(await h.head(), head);
});

test('without tracked edits in primary, landing is one commit that holds only the worker edits', async (t) => {
  const h = await createHarness(t);
  await h.write('draft.md', 'my draft\n');
  const head = await h.head();
  await h.work('worker', (root) => fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n'));
  const landed = await h.land(['worker']);
  assert.equal(landed.stage, 'landed');
  assert.equal(landed.landed_commit_oid, await h.head());
  assert.equal((await git(h.repo, 'rev-parse', 'HEAD^@')).trim(), head);
  assert.equal((await git(h.repo, 'show', '--name-only', '--format=', 'HEAD')).trim(), 'src/a.txt');
  assert.equal((await h.status()).trim(), '?? draft.md');
});

test('members that started from different snapshots land together', async (t) => {
  const h = await createHarness(t);
  await h.write('src/shared.txt', lines({ 2: 'user edit' }));
  const first = await h.work('first', (root) =>
    fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 18: 'first' })));
  await h.write('src/shared.txt', lines({ 2: 'user edit', 10: 'second user edit' }));
  const second = await h.work('second', (root) =>
    fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 6: 'second', 10: 'second user edit' })));
  assert.notEqual(first.checkout.base_oid, second.checkout.base_oid);

  const plan = await h.plan(['first', 'second']);
  assert.deepEqual(plan.pairwise_conflicts, []);
  assert.equal(plan.ready_to_land, true);
  assert.equal((await h.land(['first', 'second'])).stage, 'landed');
  assert.equal(
    await h.read('src/shared.txt'),
    lines({ 2: 'user edit', 6: 'second', 10: 'second user edit', 18: 'first' }),
  );
});

test('a line changed on both sides stops as a conflict and leaves primary as it was', async (t) => {
  const h = await createHarness(t);
  await h.write('src/shared.txt', lines({ 2: 'user edit' }));
  await h.work('worker', (root) =>
    fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 12: 'worker edit' })));
  const current = lines({ 2: 'user edit', 12: 'user edit too' });
  await h.write('src/shared.txt', current);
  const result = await h.land(['worker']);
  assert.equal(result.stage, 'conflict');
  assert.deepEqual(result.conflict_files, ['src/shared.txt']);
  assert.equal(await h.read('src/shared.txt'), current);
});

test('edits made after staging hold the landing; aborting and landing again merges them', async (t) => {
  const h = await createHarness(t);
  await h.write('src/shared.txt', lines({ 2: 'user edit' }));
  await h.work('worker', (root) =>
    fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 18: 'worker edit' })));
  assert.equal((await h.land(['worker'], { stage_only: true })).stage, 'verifying');
  const current = lines({ 2: 'user edit', 9: 'edit during verification' });
  await h.write('src/shared.txt', current);

  const held = await h.land(['worker']);
  assert.equal(held.stage, 'held_for_user');
  assert.deepEqual(held.primary_dirty_overlaps, ['src/shared.txt']);
  assert.equal(await h.read('src/shared.txt'), current);
  const owner = { project_id: h.host.config.workspace.id, swarm_id: h.swarmId, landing_id: held.landing.id };
  await assert.rejects(
    async () => await h.service.ownerInvoke('swarm.landing_confirm', { ...owner, idempotency_key: 'confirm' }),
    /Abort it and land again to merge the newer edits/,
  );
  assert.equal(await h.read('src/shared.txt'), current);

  await h.service.ownerInvoke('swarm.landing_abort', { ...owner, idempotency_key: 'abort' });
  assert.equal((await h.land(['worker'])).stage, 'landed');
  assert.equal(
    await h.read('src/shared.txt'),
    lines({ 2: 'user edit', 9: 'edit during verification', 18: 'worker edit' }),
  );
});

test('an idle snapshot worktree counts as landed; one with work does not', async (t) => {
  const h = await createHarness(t);
  await h.write('src/a.txt', 'a edited\n');
  await h.work('idle', async () => {});
  await h.work('busy', (root) => fs.writeFile(path.join(root, 'src', 'b.txt'), 'b by worker\n'));
  const kill = (target_name: string) =>
    h.invoke<{ worktree_cleanup?: { removed: boolean } }>('swarm_kill', {
      target_name,
      worktree_action: 'require_landed',
    });
  assert.equal((await kill('idle')).worktree_cleanup?.removed, true);
  await assert.rejects(kill('busy'), (err: { code?: string }) => err.code === 'UNLANDED_WORKTREE_CHANGES');
});

test('the worktree dialog counts only worker commits and does not merge a snapshot base into the branch', async (t) => {
  const h = await createHarness(t);
  await h.write('draft.md', 'my draft\n');
  const { checkout } = await h.work('worker', async (root) => {
    await fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n');
    await git(root, 'commit', '-am', 'worker commit');
  });
  const id = checkout.checkout_id;
  assert.equal((await h.workspaces.changes(h.host, id)).ahead_commits, 1);
  const head = await h.head();
  await assert.rejects(
    h.workspaces.merge(h.host, id, { mode: 'merge', idempotency_key: 'merge_snapshot' }),
    /Not merged\. .*Use Integrate/,
  );
  assert.equal(await h.head(), head);

  const clean = await createHarness(t);
  const fromHead = await clean.work('worker', async (root) => {
    await fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n');
    await git(root, 'commit', '-am', 'worker commit');
  });
  const merged = await clean.workspaces.merge(clean.host, fromHead.checkout.checkout_id, {
    mode: 'merge',
    idempotency_key: 'merge_head',
  });
  assert.equal(merged.merged, true);
  assert.equal(await clean.read('src/a.txt'), 'a by worker\n');
});

test('a project in a repository subdirectory snapshots and lands its own files', async (t) => {
  const h = await createHarness(t, { subproject: 'apps/web' });
  await h.write('src/shared.txt', lines({ 2: 'user edit' }));
  await fs.writeFile(path.join(h.repo, 'outside.txt'), 'not part of the project\n');
  const { base } = await h.work('worker', (root) =>
    fs.writeFile(path.join(root, 'src', 'shared.txt'), lines({ 2: 'user edit', 18: 'worker edit' })));
  assert.equal(base?.includes_uncommitted_edits, true);
  assert.equal((await git(h.repo, 'ls-tree', '--name-only', base!.commit, 'outside.txt')).trim(), '');
  assert.equal((await h.land(['worker'])).stage, 'landed');
  assert.equal(await h.read('src/shared.txt'), lines({ 2: 'user edit', 18: 'worker edit' }));
});

test('landing keeps an ignored file that a worker staged on purpose, and same-size edits', async (t) => {
  const h = await createHarness(t);
  await h.work('worker', async (root) => {
    await fs.mkdir(path.join(root, 'ignored'));
    await fs.writeFile(path.join(root, 'ignored', 'kept.txt'), 'kept\n');
    await git(root, 'add', '-f', 'ignored/kept.txt');
    await fs.writeFile(path.join(root, 'src', 'a.txt'), 'A\n');
    await fs.rm(path.join(root, 'src', 'b.txt'));
  });
  assert.equal((await h.land(['worker'])).stage, 'landed');
  assert.equal(await h.read('ignored/kept.txt'), 'kept\n');
  assert.equal(await h.read('src/a.txt'), 'A\n');
  await assert.rejects(h.read('src/b.txt'), { code: 'ENOENT' });
});

test('removing a worktree leaves a directory it links to in primary alone', async (t) => {
  const h = await createHarness(t);
  await fs.mkdir(path.join(h.root, 'ignored', 'dep'), { recursive: true });
  await h.write('ignored/dep/index.js', 'dep\n');
  const linked = async (id: string) => {
    const created = await h.workspaces.create(h.host, { id });
    await fs.mkdir(path.join(created.code_root, 'ignored'));
    await fs.symlink(path.join(h.root, 'ignored', 'dep'), path.join(created.code_root, 'ignored', 'dep'), 'junction');
    await fs.access(path.join(created.code_root, 'ignored', 'dep', 'index.js'));
    return created.code_root;
  };
  for (const [id, remove] of [
    ['wt_plain', () => h.workspaces.remove(h.host, 'wt_plain')],
    ['wt_forced', () => h.workspaces.remove(h.host, 'wt_forced', { force: true })],
    ['wt_rolled_back', () => h.workspaces.rollbackCreated(h.host, 'wt_rolled_back')],
  ] as const) {
    const root = await linked(id);
    await remove();
    await assert.rejects(fs.access(root), { code: 'ENOENT' }, id);
    assert.equal(await h.read('ignored/dep/index.js'), 'dep\n', id);
  }
});

test('a rollback stops when it cannot detach a link, so what the link points to survives', { skip: process.platform !== 'win32' }, async (t) => {
  const h = await createHarness(t);
  await fs.mkdir(path.join(h.root, 'ignored', 'dep'), { recursive: true });
  await h.write('ignored/dep/index.js', 'dep\n');
  const created = await h.workspaces.create(h.host, { id: 'wt_stuck' });
  await fs.mkdir(path.join(created.code_root, 'ignored'));
  await fs.symlink(path.join(h.root, 'ignored', 'dep'), path.join(created.code_root, 'ignored', 'dep'), 'junction');

  const unlink = t.mock.method((await import('node:fs/promises')).default, 'unlink', async () => {
    throw Object.assign(new Error('in use'), { code: 'EBUSY' });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(h.workspaces.rollbackCreated(h.host, 'wt_stuck'), { code: 'EBUSY' });
  } finally {
    unlink.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await h.read('ignored/dep/index.js'), 'dep\n');

  // The worktree is still listed, so it can be removed once the link is free.
  await h.workspaces.remove(h.host, 'wt_stuck', { force: true });
  assert.equal(await h.read('ignored/dep/index.js'), 'dep\n');
});

/** The setup script logs each run, waits for `release` when asked to, then does `body`. */
async function useSetup(h: Awaited<ReturnType<typeof createHarness>>, body: string, wait = false) {
  const outside = path.dirname(h.repo);
  const [runs, release] = [path.join(outside, 'runs.log'), path.join(outside, 'release')];
  await h.write(
    'setup.mjs',
    [
      "import fs from 'node:fs';",
      `fs.appendFileSync(${JSON.stringify(runs)}, process.cwd() + '\\n');`,
      wait ? `while (!fs.existsSync(${JSON.stringify(release)})) await new Promise((r) => setTimeout(r, 20));` : '',
      body,
    ].join('\n'),
  );
  h.workspaces.policySet(h.host, { bootstrap_command: ' node setup.mjs ' });
  return {
    runs: async () => (await fs.readFile(runs, 'utf8').catch(() => '')).split('\n').filter(Boolean),
    release: () => fs.writeFile(release, ''),
  };
}
// Installers spawn piped children, which the worker sandbox on Windows refuses.
const INSTALL = [
  "const { execFileSync } = await import('node:child_process');",
  "fs.mkdirSync('ignored', { recursive: true });",
  "fs.writeFileSync('ignored/dep.txt', execFileSync(process.execPath, ['-e', 'process.stdout.write(`installed`)']));",
].join('\n');

test('a worker starts once the setup command has prepared its worktree', async (t) => {
  const h = await createHarness(t);
  const setup = await useSetup(h, INSTALL, true);
  const { checkout, prompt } = await h.work('worker', async (root) => {
    const id = path.basename(root);
    assert.equal(h.workspaces.setupRunning(id), true);
    assert.equal(h.workspaces.get(h.host, id).bootstrap_status, 'running');
    await h.service.dispatchMemberTurn(h.swarmId, 'worker');
    assert.equal(h.store.getMember(h.swarmId, 'worker').active_session_id, null);
    await setup.release();
    await fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n');
  });
  assert.equal(await fs.readFile(path.join(checkout.code_root, 'ignored', 'dep.txt'), 'utf8'), 'installed');
  assert.match(prompt, /setup command has finished in this worktree/);

  // Only a staging worktree that commands will run in needs the setup.
  assert.equal((await h.land(['worker'])).stage, 'landed');
  assert.equal((await setup.runs()).length, 1);
  assert.equal(await h.read('src/a.txt'), 'a by worker\n');
});

test('a landing that pauses for verification prepares its staging worktree', async (t) => {
  const h = await createHarness(t);
  await h.work('worker', (root) => fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n'));
  const setup = await useSetup(h, INSTALL, true);
  await git(h.repo, 'add', 'setup.mjs');
  await git(h.repo, 'commit', '-m', 'setup');
  const staged = await h.land(['worker'], { stage_only: true }) as LandResult & { note?: string; staging_checkout_id: string };
  assert.equal(staged.stage, 'verifying');
  assert.match(staged.note ?? '', /setup command is still running/);
  await setup.release();
  while (h.workspaces.setupRunning(staged.staging_checkout_id)) await new Promise((r) => setTimeout(r, 20));
  const root = h.host.checkouts.get(staged.staging_checkout_id).code_root;
  assert.equal(await fs.readFile(path.join(root, 'ignored', 'dep.txt'), 'utf8'), 'installed');
  assert.equal((await h.land(['worker'])).stage, 'landed');
});

test('a failed setup command keeps the worktree usable and tells the worker why', async (t) => {
  const h = await createHarness(t);
  await useSetup(h, "console.error('registry unreachable'); process.exit(3);");
  const { checkout, prompt } = await h.work('worker', (root) =>
    fs.writeFile(path.join(root, 'src', 'a.txt'), 'a by worker\n'));
  assert.match(prompt, /setup did not complete/);
  assert.match(prompt, /node setup\.mjs/);
  assert.match(prompt, /registry unreachable/);
  assert.equal(h.workspaces.get(h.host, checkout.checkout_id).status, 'ready_degraded');
  assert.equal((await h.land(['worker'])).stage, 'landed');
});

test('removing a worktree stops its setup command, and a restart does not leave one marked as running', async (t) => {
  const h = await createHarness(t);
  const setup = await useSetup(h, INSTALL, true);
  await git(h.repo, 'add', 'setup.mjs');
  await git(h.repo, 'commit', '-m', 'setup');
  const created = await h.workspaces.create(h.host, { id: 'wt_busy', defer_bootstrap: true });
  while ((await setup.runs()).length === 0) await new Promise((r) => setTimeout(r, 20));
  await h.workspaces.remove(h.host, 'wt_busy', { force: true });
  assert.equal(h.workspaces.setupRunning('wt_busy'), false);
  await assert.rejects(fs.access(created.code_root), { code: 'ENOENT' });

  await h.workspaces.create(h.host, { id: 'wt_interrupted', defer_bootstrap: true });
  const reopened = new Workspaces(h.workspaces.db);
  assert.equal(reopened.get(h.host, 'wt_interrupted').bootstrap_status, 'ready_degraded');
  assert.match(reopened.get(h.host, 'wt_interrupted').bootstrap_error ?? '', /interrupted/);
  await h.workspaces.remove(h.host, 'wt_interrupted', { force: true });

  assert.equal(h.workspaces.policySet(h.host, { bootstrap_command: '  ' }).bootstrap_command, null);
  assert.equal((await h.workspaces.create(h.host, { id: 'wt_none' })).bootstrap_status, 'none');
});
