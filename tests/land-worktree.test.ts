import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { land, LandStop, type LandContext, type LandOptions } from '../scripts/land.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

async function repository(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-land-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const primary = path.join(root, 'main');
  await fs.mkdir(primary);
  git(primary, 'init', '-q', '-b', 'main');
  git(primary, 'config', 'user.name', 'Test');
  git(primary, 'config', 'user.email', 'test@example.com');
  git(primary, 'config', 'core.autocrlf', 'false');
  const write = (cwd: string, name: string, text: string) => fs.writeFile(path.join(cwd, name), text);
  await write(primary, '.gitignore', '/.crossnode/\n/dist/\n');
  await write(primary, 'shared.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  git(primary, 'add', '-A');
  git(primary, 'commit', '-q', '-m', 'start');

  const live: string[] = [];
  const checks: string[] = [];
  const tree = (name: string) => {
    const directory = path.join(root, name);
    git(primary, 'worktree', 'add', '-q', '-b', name, directory);
    return directory;
  };
  const commit = async (cwd: string, name: string, text: string) => {
    await write(cwd, name, text);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', `edit ${name}`);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const run = (cwd: string, options: Partial<LandOptions> = {}) =>
    land({
      cwd,
      check: async (context) => void checks.push(context.commit),
      publish: async (context) => {
        live.push(context.commit);
        return [];
      },
      ...options,
    });
  const head = () => git(primary, 'rev-parse', 'main');
  return { primary, tree, commit, write, run, head, live, checks };
}

const stops = (pattern: RegExp) => (error: unknown) => error instanceof LandStop && pattern.test(error.message);

test('two finished sessions both go live without waiting for each other', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const b = repo.tree('b');
  const first = await repo.commit(a, 'a.txt', 'a');
  await repo.commit(b, 'b.txt', 'b');

  assert.deepEqual(await repo.run(a), { commit: first, landed: true, state: 'published', notes: [] });
  const second = await repo.run(b);
  assert.equal(second.state, 'published');
  assert.equal(repo.head(), second.commit);
  assert.deepEqual(repo.live, [first, second.commit]);
  assert.equal(git(repo.primary, 'show', 'main:a.txt'), 'a');
  assert.equal(git(repo.primary, 'show', 'main:b.txt'), 'b');
  assert.equal(repo.checks.at(-1), second.commit, 'the rebased commit is what was checked');
});

test('edits to different parts of one file are combined', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const b = repo.tree('b');
  await repo.commit(a, 'shared.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  await repo.commit(b, 'shared.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
  await repo.run(a);
  await repo.run(b);
  assert.equal(git(repo.primary, 'show', 'main:shared.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN');
});

test('main moving during the check leads to another rebase and check', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const b = repo.tree('b');
  await repo.commit(a, 'a.txt', 'a');
  await repo.commit(b, 'b.txt', 'b');
  const checked: string[] = [];
  const result = await repo.run(b, {
    check: async ({ commit }) => {
      checked.push(commit);
      if (checked.length === 1) await repo.run(a);
    },
  });
  assert.equal(checked.length, 2);
  assert.equal(checked[1], result.commit);
  assert.equal(repo.head(), result.commit);
  assert.equal(git(repo.primary, 'show', 'main:a.txt'), 'a');
});

test('landing at the same moment works, and the newest commit ends up live', async (t) => {
  const repo = await repository(t);
  const names = ['a', 'b', 'c'];
  const trees = names.map((name) => repo.tree(name));
  for (const [index, name] of names.entries()) await repo.commit(trees[index]!, `${name}.txt`, name);
  let building = 0;
  await Promise.all(
    trees.map((cwd) =>
      repo.run(cwd, {
        publish: async ({ commit }: LandContext) => {
          assert.equal(++building, 1, 'one build at a time');
          await new Promise((resolve) => setTimeout(resolve, 60));
          building--;
          repo.live.push(commit);
          return [];
        },
      }),
    ),
  );
  assert.equal(repo.live.at(-1), repo.head());
  for (const name of names) assert.equal(git(repo.primary, 'show', `main:${name}.txt`), name);
});

test('an older landing never replaces a newer build', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const b = repo.tree('b');
  const older = await repo.commit(a, 'a.txt', 'a');
  await repo.commit(b, 'b.txt', 'b');
  let started = () => {};
  const holding = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const c = repo.tree('c');
  // c holds the build slot while a and then b land, so a's turn comes after main moved past it.
  const slot = repo.run(c, {
    publish: async () => {
      started();
      await released;
      return [];
    },
  });
  await holding;
  const first = repo.run(a);
  while (repo.head() !== older) await new Promise((resolve) => setTimeout(resolve, 20));
  const second = repo.run(b);
  while (repo.head() === older) await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await slot;
  assert.equal((await first).state, 'superseded');
  assert.equal((await second).state, 'published');
  assert.deepEqual(repo.live, [repo.head()]);
});

test('a worktree edited while it waits to build is not published as the landed commit', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const landed = await repo.commit(a, 'a.txt', 'a');
  let started = () => {};
  const holding = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const slot = repo.run(repo.tree('c'), {
    publish: async () => {
      started();
      await released;
      return [];
    },
  });
  await holding;
  const waiting = assert.rejects(repo.run(a), stops(/is on main but not live yet/));
  while (repo.head() !== landed) await new Promise((resolve) => setTimeout(resolve, 20));
  await repo.write(a, 'a.txt', 'unchecked');
  release();
  await slot;
  await waiting;
  assert.deepEqual(repo.live, []);

  git(a, 'checkout', '--', 'a.txt');
  assert.equal((await repo.run(a)).state, 'published');
  assert.deepEqual(repo.live, [landed]);
});

test('unrelated edits in the main checkout do not block landing and are kept', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  await repo.commit(a, 'a.txt', 'a');
  await repo.write(repo.primary, 'shared.txt', 'someone else is editing\n');
  await repo.write(repo.primary, 'note.txt', 'untracked');
  assert.equal((await repo.run(a)).state, 'published');
  assert.equal(await fs.readFile(path.join(repo.primary, 'shared.txt'), 'utf8'), 'someone else is editing\n');
  assert.equal(await fs.readFile(path.join(repo.primary, 'note.txt'), 'utf8'), 'untracked');
});

test('a failed build can be retried, and publishes the files changed since the last live build', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  await repo.commit(a, 'a.txt', 'a');
  await repo.run(a);
  const commit = await repo.commit(a, 'b.txt', 'b');
  await assert.rejects(
    repo.run(a, { publish: async () => Promise.reject(new Error('disk full')) }),
    stops(/is on main, but building it failed[^]*disk full/),
  );
  assert.equal(repo.head(), commit);
  let changed: string[] | null = null;
  const retry = await repo.run(a, {
    publish: async (context) => {
      changed = context.changed;
      return [];
    },
  });
  assert.deepEqual([retry.state, retry.landed, changed], ['published', false, ['b.txt']]);
  assert.equal((await repo.run(a)).state, 'current');
});

test('conflicts, failed checks and uncommitted work leave main and the live build alone', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  const b = repo.tree('b');
  await repo.commit(a, 'shared.txt', 'from a\n');
  await repo.commit(b, 'shared.txt', 'from b\n');
  await repo.run(a);
  const landed = repo.head();
  const live = [...repo.live];

  await assert.rejects(repo.run(b), stops(/conflict with main in:\nshared\.txt/));
  await assert.rejects(repo.run(b), stops(/unfinished rebase/));
  await repo.write(b, 'shared.txt', 'from a and b\n');
  git(b, 'add', 'shared.txt');
  git(b, '-c', 'core.editor=true', 'rebase', '--continue');

  await assert.rejects(
    repo.run(b, { check: async () => Promise.reject(new LandStop('Nothing was landed: type error')) }),
    stops(/type error/),
  );
  await repo.write(b, 'extra.txt', 'forgotten');
  await assert.rejects(repo.run(b), stops(/Commit these changes[^]*extra\.txt/));
  assert.equal(repo.head(), landed);
  assert.deepEqual(repo.live, live);

  await fs.rm(path.join(b, 'extra.txt'));
  await repo.run(b);
  assert.equal(git(repo.primary, 'show', 'main:shared.txt'), 'from a and b');
});

test('landing never overwrites uncommitted files in the main checkout', async (t) => {
  const repo = await repository(t);
  const a = repo.tree('a');
  await repo.commit(a, 'shared.txt', 'from a\n');
  const before = repo.head();
  await repo.write(repo.primary, 'shared.txt', 'unsaved work\n');
  await assert.rejects(repo.run(a), stops(/main is unchanged[^]*shared\.txt/));
  assert.equal(await fs.readFile(path.join(repo.primary, 'shared.txt'), 'utf8'), 'unsaved work\n');

  git(repo.primary, 'checkout', '--', 'shared.txt');
  const b = repo.tree('b');
  await repo.commit(b, 'new.txt', 'from b\n');
  await repo.write(repo.primary, 'new.txt', 'untracked work\n');
  await assert.rejects(repo.run(b), stops(/main is unchanged[^]*new\.txt/));
  assert.equal(await fs.readFile(path.join(repo.primary, 'new.txt'), 'utf8'), 'untracked work\n');

  const c = repo.tree('c');
  await repo.write(c, '.gitignore', '/.crossnode/\n');
  await fs.mkdir(path.join(c, 'dist'));
  await repo.commit(c, 'dist/local.txt', 'from c\n');
  await fs.mkdir(path.join(repo.primary, 'dist'), { recursive: true });
  await repo.write(repo.primary, 'dist/local.txt', 'ignored work\n');
  await assert.rejects(repo.run(c), stops(/main is unchanged[^]*dist\/local\.txt/));
  assert.equal(await fs.readFile(path.join(repo.primary, 'dist/local.txt'), 'utf8'), 'ignored work\n');
  assert.equal(repo.head(), before);
});

test('the main checkout itself cannot be landed, nor land onto another branch', async (t) => {
  const repo = await repository(t);
  await assert.rejects(repo.run(repo.primary), stops(/is the main checkout/));
  const a = repo.tree('a');
  await repo.commit(a, 'a.txt', 'a');
  git(repo.primary, 'switch', '-q', '-c', 'other');
  await assert.rejects(repo.run(a), stops(/is on "other"/));
  assert.deepEqual(repo.live, []);
});
