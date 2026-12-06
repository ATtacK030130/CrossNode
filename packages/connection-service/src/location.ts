import { lstatSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { secureDirectory } from '../../../scripts/fixture.ts';
import { fail } from '../../contracts/src/index.ts';

// A user-profile location survives LocalAppData redirection between an MSIX tool,
// Explorer, desktop shortcuts and Task Scheduler. It contains no authentication.
export const serviceLocationFile = () =>
  path.join(os.homedir(), '.crossnode', 'service-location.json');
export function readServiceLocation(file: string, fallback: string, override?: string): string {
  const valid = (value: unknown): value is string =>
    typeof value === 'string' && path.isAbsolute(value) && !/[\0\r\n]/.test(value);
  if (override !== undefined) {
    if (!valid(override)) fail('INVALID_CONFIG', 'The service directory must be absolute.');
    return path.resolve(override);
  }
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192)
      fail('INVALID_CONFIG', 'Invalid shared service location.');
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (record.version !== 1 || !valid(record.directory))
      fail('INVALID_CONFIG', 'Invalid shared service location.');
    return path.resolve(record.directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.resolve(fallback);
    fail('INVALID_CONFIG', 'Cannot read the shared connection service location.');
  }
}
export async function rememberServiceLocation(directory: string, file = serviceLocationFile()) {
  directory = await fs.realpath(directory);
  if (!(await fs.stat(directory)).isDirectory())
    fail('INVALID_CONFIG', 'Service state must be a directory.');
  const parent = path.dirname(file);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(parent);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail('INVALID_CONFIG', 'Service location must use a private directory.');
  await secureDirectory(parent);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify({ version: 1, directory }), {
      flag: 'wx',
      mode: 0o600,
    });
    await fs.rename(temporary, file);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
  return directory;
}
