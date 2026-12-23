import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Lands the current worktree on main and publishes it: rebase if main moved, check, fast-forward
 * main, then build from the landed commit. No session waits for another to finish its work: whoever
 * lands second rebases. Only the fast-forward and the build take turns, and those locks die with
 * their process.
 */

const MAIN = 'main';

/** A stop the caller can act on. The message says what already happened and what to do next. */
export class LandStop extends Error {}

export interface LandContext {
  /** The worktree being landed; its files are exactly `commit` while publishing. */
  worktree: string;
  /** The main checkout, which holds the live `dist`. */
  primary: string;
  commit: string;
  /** Files changed since the last publication, or null when that is unknown. */
  changed: string[] | null;
}

export interface LandOptions {
  cwd: string;
  check: (context: Omit<LandContext, 'changed'>) => Promise<void>;
  publish: (context: LandContext) => Promise<string[]>;
  log?: (line: string) => void;
}

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd, windowsHide: true, maxBuffer: 1 << 28 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') return reject(error);
        resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
      },
    );
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run(cwd, args);
  if (result.code !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
}

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const exists = (file: string) => fs.access(file).then(() => true, () => false);

async function locate(cwd: string) {
  const worktree = path.resolve(await git(cwd, 'rev-parse', '--show-toplevel'));
  const first = lines(await git(cwd, 'worktree', 'list', '--porcelain'))[0] ?? '';
  const primary = path.resolve(first.replace(/^worktree /, ''));
  if ((await fs.realpath(worktree)) === (await fs.realpath(primary)))
    throw new LandStop(
      `Nothing was landed. ${primary} is the main checkout; run this in the worktree that has your commits.`,
    );
  return { worktree, primary };
}

async function assertReady(worktree: string) {
  for (const state of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD']) {
    const file = path.resolve(worktree, await git(worktree, 'rev-parse', '--git-path', state));
    if (await exists(file))
      throw new LandStop(
        'Nothing was landed. This worktree has an unfinished rebase or merge. Resolve it, run `git rebase --continue`, then land again.',
      );
  }
  const dirty = lines(await git(worktree, 'status', '--porcelain'));
  if (dirty.length)
    throw new LandStop(
      `Nothing was landed. Commit these changes in this worktree first, or remove them:\n${dirty.slice(0, 20).join('\n')}`,
    );
}

async function rebaseOnto(worktree: string, target: string) {
  const result = await run(worktree, ['rebase', target]);
  if (result.code === 0) return;
  const conflicts = lines((await run(worktree, ['diff', '--name-only', '--diff-filter=U'])).stdout);
  if (!conflicts.length)
    throw new LandStop(`Nothing was landed. The rebase failed: ${(result.stderr || result.stdout).trim()}`);
  throw new LandStop(
    `Nothing was landed; main and the live build are unchanged. Your commits conflict with main in:\n${conflicts.join('\n')}\n` +
      'Resolve them in this worktree, `git add` them, run `git rebase --continue`, then land again.',
  );
}

/** Returns false when main moved meanwhile, so the caller rebases again. */
async function fastForward(primary: string, base: string, commit: string): Promise<boolean> {
  for (;;) {
    if ((await git(primary, 'rev-parse', MAIN)) !== base) return false;
    const branch = await git(primary, 'rev-parse', '--abbrev-ref', 'HEAD');
    if (branch !== MAIN)
      throw new LandStop(
        `Nothing was landed. ${primary} is on "${branch}"; switch it back to ${MAIN}, then land again.`,
      );
    const result = await run(primary, ['merge', '--ff-only', '--no-overwrite-ignore', commit]);
    if (result.code === 0) return true;
    if ((await git(primary, 'rev-parse', MAIN)) !== base) return false;
    // Another Git command holds the index for a moment.
    if (/index\.lock/.test(result.stderr)) {
      const lock = path.resolve(primary, await git(primary, 'rev-parse', '--git-path', 'index.lock'));
      const age = await fs.stat(lock).then((stat) => Date.now() - stat.mtimeMs, () => 0);
      if (age < 60_000) {
        await delay(300);
        continue;
      }
    }
    throw new LandStop(
      `Nothing was landed; main is unchanged. Git could not update ${primary}:\n${(result.stderr || result.stdout).trim()}`,
    );
  }
}

/** The operating system releases this lock when the process ends, however it ends. */
async function withLock<T>(
  primary: string,
  name: 'land-merge' | 'land-publish',
  onWait: () => void,
  work: (db: DatabaseSync) => Promise<T>,
): Promise<T> {
  const directory = path.join(primary, '.crossnode');
  await fs.mkdir(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, `${name}.sqlite`));
  try {
    for (let waiting = false; ; waiting = true) {
      try {
        db.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (!/locked|busy/i.test(String((error as Error).message))) throw error;
        if (!waiting) onWait();
        await delay(100);
      }
    }
    try {
      const result = await work(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

const isAncestor = async (cwd: string, older: string, newer: string) =>
  (await run(cwd, ['merge-base', '--is-ancestor', older, newer])).code === 0;

export async function land(options: LandOptions) {
  const log = options.log ?? (() => {});
  const { worktree, primary } = await locate(options.cwd);
  await assertReady(worktree);

  let commit: string;
  let landed = false;
  for (;;) {
    const base = await git(primary, 'rev-parse', MAIN);
    if (!(await isAncestor(worktree, base, 'HEAD'))) {
      log(`main moved to ${base.slice(0, 7)}; rebasing.`);
      await rebaseOnto(worktree, base);
    }
    commit = await git(worktree, 'rev-parse', 'HEAD');
    if (commit === base) break; // Already on main; it may still need publishing.
    await options.check({ worktree, primary, commit });
    await assertReady(worktree); // What gets merged and built is what was checked.
    if ((await git(worktree, 'rev-parse', 'HEAD')) !== commit) continue;
    // Two merges at once would trip over each other's files in the main checkout.
    if (await withLock(primary, 'land-merge', () => {}, () => fastForward(primary, base, commit))) {
      landed = true;
      log(`Landed ${commit.slice(0, 7)} on main.`);
      break;
    }
  }

  const onWait = () => log('Another worktree is building right now; this one builds next.');
  const published = await withLock(primary, 'land-publish', onWait, async (db) => {
    db.exec('CREATE TABLE IF NOT EXISTS published (id INTEGER PRIMARY KEY CHECK (id=1), commit_oid TEXT NOT NULL)');
    const previous = db.prepare('SELECT commit_oid FROM published WHERE id=1').get()?.commit_oid as
      | string
      | undefined;
    if (previous === commit) return { state: 'current' as const, notes: [] };
    // A newer landing contains this one, and building this one now would take its changes offline.
    const head = await git(primary, 'rev-parse', MAIN);
    if (head !== commit) return { state: 'superseded' as const, notes: [] };
    // The build reads this worktree's files, which may have changed while waiting for the lock.
    if (
      (await git(worktree, 'rev-parse', 'HEAD')) !== commit ||
      (await git(worktree, 'status', '--porcelain'))
    )
      throw new LandStop(
        `${commit.slice(0, 7)} is on main but not live yet: this worktree changed while it waited to build. Commit the changes or remove them, then land again.`,
      );
    const changed =
      previous && (await isAncestor(worktree, previous, commit))
        ? lines(await git(worktree, 'diff', '--name-only', '--no-renames', previous, commit))
        : null;
    let notes: string[];
    try {
      notes = await options.publish({ worktree, primary, commit, changed });
    } catch (error) {
      throw new LandStop(
        `${commit.slice(0, 7)} is on main, but building it failed, so it is not live yet. Fix it, commit, and land again; if the cause was temporary, just land again.\n${(error as Error).message}`,
      );
    }
    db.prepare(
      'INSERT INTO published VALUES (1,?) ON CONFLICT(id) DO UPDATE SET commit_oid=excluded.commit_oid',
    ).run(commit);
    return { state: 'published' as const, notes };
  });
  return { commit, landed, ...published };
}

function node(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`node ${args.join(' ')} failed:\n${output.trim().slice(-6000)}`)),
    );
  });
}

/** Replaces files whose content differs and returns their names; `last` goes in after the rest. */
async function replaceChanged(from: string, to: string, last?: string) {
  await fs.mkdir(to, { recursive: true });
  const names = (await fs.readdir(from)).sort((a, b) => Number(a === last) - Number(b === last));
  const replaced: string[] = [];
  for (const name of names) {
    const [next, current] = await Promise.all([
      fs.readFile(path.join(from, name)),
      fs.readFile(path.join(to, name)).catch(() => null),
    ]);
    if (current?.equals(next)) continue;
    await fs.rename(path.join(from, name), path.join(to, name));
    replaced.push(name);
  }
  return replaced;
}

/** Nothing outside the frontend, tests and docs reaches the bundles that run on nodes. */
const affectsRemote = (file: string) =>
  !/^(?:packages\/workbench|tests|docs|native|site)\//.test(file) && !/^[^/]+\.md$/.test(file);

export async function publishBuilds({ worktree, primary, changed }: LandContext): Promise<string[]> {
  const dist = path.join(primary, 'dist');
  const notes: string[] = [];
  await fs.mkdir(dist, { recursive: true });
  const staging = await fs.mkdtemp(path.join(dist, '.land-'));
  try {
    const remote = !changed || changed.some(affectsRemote);
    const { buildDesktopHost } = (await import(
      pathToFileURL(path.join(worktree, 'scripts/desktop-host-build.ts')).href
    )) as typeof import('./desktop-host-build.ts');
    await Promise.all([
      buildDesktopHost(path.join(staging, 'native', 'workbench-host.mjs'), { sourceRoot: primary }),
      remote ? node(worktree, ['scripts/build-remote.ts'], { CROSSNODE_BUILD_OUTPUT: staging }) : null,
    ]);
    // The workbench build only touches the live files once it has succeeded, so a failure in any
    // of the builds leaves everything that is live alone.
    const manifest = path.join(dist, 'workbench', 'build-manifest.json');
    const before = await fs.readFile(manifest, 'utf8').catch(() => '');
    await node(worktree, ['scripts/build-workbench.ts'], { CROSSNODE_BUILD_OUTPUT: dist });
    if (currentFiles(before) !== currentFiles(await fs.readFile(manifest, 'utf8')))
      notes.push('Workbench updated; refresh the page to see it.');
    if (remote && (await replaceChanged(path.join(staging, 'remote'), path.join(dist, 'remote'), 'manifest.json')).length)
      notes.push('Agent runtime bundles updated; new sessions use them.');
    if ((await replaceChanged(path.join(staging, 'native'), path.join(dist, 'native'))).length)
      notes.push('Desktop Host updated; restart Crossnode to apply it.');
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
  if (!changed || changed.some((file) => file.startsWith('native/')))
    notes.push('Native code is not built here. If it changed, run `npm run build:desktop` in the main checkout.');
  if (changed?.includes('package-lock.json'))
    notes.push('Dependencies changed; run `npm install` in the main checkout.');
  return notes;
}

const currentFiles = (manifest: string) => (manifest ? JSON.stringify(JSON.parse(manifest).files) : '');

async function main() {
  const tests = process.argv.slice(2);
  const result = await land({
    cwd: process.cwd(),
    log: (line) => console.log(line),
    check: async ({ worktree, commit }) => {
      console.log(`Checking ${commit.slice(0, 7)}${tests.length ? ` and ${tests.length} test file(s)` : ''}.`);
      try {
        // The two halves of `npm run check`.
        const tsc = path.join('node_modules', 'typescript', 'bin', 'tsc');
        await Promise.all([
          node(worktree, [tsc, '--noEmit']),
          node(worktree, [tsc, '-p', 'tsconfig.workbench.json', '--noEmit']),
        ]);
        if (tests.length) await node(worktree, ['--test', '--test-concurrency=1', ...tests]);
      } catch (error) {
        throw new LandStop(`Nothing was landed; main and the live build are unchanged.\n${(error as Error).message}`);
      }
    },
    publish: publishBuilds,
  });
  if (result.state === 'superseded')
    console.log('main already has a newer landing, which builds both. If it reports a failed build, land again.');
  else if (result.state === 'current') console.log(`${result.commit.slice(0, 7)} is already live.`);
  else console.log([`Built ${result.commit.slice(0, 7)}.`, ...result.notes].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main().catch((error: Error) => {
    console.error(error instanceof LandStop ? error.message : error.stack);
    process.exitCode = 1;
  });
