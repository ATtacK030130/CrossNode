import * as fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Gives a new worktree the ignored files it needs: a link to the main checkout's node_modules, and
 * copies of the built helpers that tests start. `dist` itself is never linked, because a build in
 * the worktree would then overwrite the live one.
 */
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const worktree = path.resolve(git('rev-parse', '--show-toplevel'));
const primary = path.resolve(git('worktree', 'list', '--porcelain').split(/\r?\n/)[0]!.replace(/^worktree /, ''));
if ((await fs.realpath(worktree)) === (await fs.realpath(primary))) throw new Error('Run this inside a worktree.');

const modules = path.join(worktree, 'node_modules');
if (!(await fs.lstat(modules).catch(() => null)))
  await fs.symlink(path.join(primary, 'node_modules'), modules, 'junction');

for (const [folder, wanted] of [
  ['native', /^crossnode-(?!desktop).*\.(?:exe|json)$|^crossnode-(?!desktop)[^.]*$/],
  ['remote', /./],
] as const) {
  const from = path.join(primary, 'dist', folder);
  const to = path.join(worktree, 'dist', folder);
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true }).catch(() => []))
    if (entry.isFile() && wanted.test(entry.name))
      await fs.copyFile(path.join(from, entry.name), path.join(to, entry.name));
}
console.log(`Ready: ${worktree}`);
