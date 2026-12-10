import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serviceCall, serviceDirectory } from './control.ts';
import { fail } from '../../contracts/src/index.ts';
import { resolveLocalRunnerSpawn } from '../../platform/src/protected-runtime.ts';
import { rememberServiceLocation } from './location.ts';

const launches = new Map<string, Promise<unknown>>();
/** Start only the bundled service, under the current OS user. No caller-supplied commands. */
export async function startService(input: string, rememberDefault = false): Promise<any> {
  const directory = await serviceDirectory(input);
  const existing = launches.get(directory);
  if (existing) return existing;
  const run = (async () => {
    try {
      const status = await serviceCall(directory, 'service.status');
      if (rememberDefault && process.env.CROSSNODE_SANDBOX !== '1') await rememberServiceLocation(directory);
      return status;
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
    }
    await new Promise<void>((resolve, reject) => {
      const target = resolveLocalRunnerSpawn(
        'connection-service',
        ['start', '--state-dir', directory],
        fileURLToPath(new URL('../../../scripts/connection-service.ts', import.meta.url)),
      );
      const child = spawn(
        target.executable,
        target.args,
        { windowsHide: true, stdio: 'ignore' },
      );
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Service startup timed out.'));
      }, 30000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    try {
      const status = await serviceCall(directory, 'service.status');
      if (rememberDefault && process.env.CROSSNODE_SANDBOX !== '1') await rememberServiceLocation(directory);
      return status;
    } catch {
      fail('SERVICE_UNAVAILABLE', 'Connection service did not become ready.');
    }
  })();
  launches.set(directory, run);
  try {
    return await run;
  } finally {
    if (launches.get(directory) === run) launches.delete(directory);
  }
}
