import { execFile, type ExecFileException } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { getProtectedArchive } from '../../platform/src/protected-runtime.ts';
import type { DshControlModules } from './dsh-session-controls.ts';
import type { DshNativeProfile } from './dsh-native.ts';
import { DSH_DESKTOP_BUNDLE, DSH_DESKTOP_RESULT, type DshDesktopLauncher } from './dsh-desktop.ts';

type ProfileRequest = { kind: 'profile'; home: string; profile: string };
type DesktopRequest = ProfileRequest | { kind: 'controls' };
type DesktopData = DshNativeProfile | DshControlModules | null;
type PendingRead = { controller: AbortController; result: Promise<DesktopData>; readers: number };

const PROFILE_CACHE_MS = 2000;
const STDERR_LIMIT = 4096;
const cached = new Map<string, DesktopData>();
const pending = new Map<string, PendingRead>();

export async function readDshDesktopRunnerSource(moduleUrl: string): Promise<string> {
  try {
    const archive = await getProtectedArchive();
    if (archive) return await archive.readText('remote/' + DSH_DESKTOP_BUNDLE);

    const filename = fileURLToPath(moduleUrl);
    const directory = path.dirname(filename);
    const sourceModule = path.basename(filename) === 'dsh-desktop-reader.ts';
    const bundleDirectory = sourceModule
      ? path.resolve(directory, '../../../dist/remote')
      : path.basename(path.dirname(directory)) === 'dist' &&
          ['native', 'remote'].includes(path.basename(directory))
        ? path.resolve(directory, '../remote')
        : undefined;
    if (bundleDirectory) {
      try {
        return await fs.readFile(path.join(bundleDirectory, DSH_DESKTOP_BUNDLE), 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    if (sourceModule) {
      const source = new URL('./dsh-desktop-runner.ts', moduleUrl);
      if ((await fs.stat(source)).isFile()) return `await import(${JSON.stringify(source.href)});`;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fail(
    'NATIVE_CONFIG_UNSUPPORTED',
    'The DeepSeek Harness Desktop reader bundle is missing. Rebuild the remote bundles or use an installed Crossnode runtime that includes the desktop reader.',
  );
}

function electronFailureMessage(error: ExecFileException, stderr: string) {
  // Electron diagnostics can include paths, source lines and secrets. Report only known categories.
  const tail = stderr.slice(-STDERR_LIMIT);
  const details =
    typeof error.code === 'number'
      ? `exit code ${error.code}`
      : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        ? 'output limit exceeded'
        : error.killed
          ? 'timed out'
          : error.signal
            ? `terminated by ${error.signal}`
            : error.code === 'ENOENT' || error.code === 'EACCES'
              ? `could not start Electron (${error.code})`
              : 'Electron process failed';
  const hint =
    /ERR_UNKNOWN_FILE_EXTENSION|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/.test(
      tail,
    )
      ? '; its reader module could not be loaded. Run npm run build:remote and retry'
      : tail.trim()
        ? '; Electron reported an error on stderr'
        : '';
  return `DeepSeek Harness Desktop could not read its bundled runtime (${details}${hint}).`;
}

async function readDesktop(
  desktop: DshDesktopLauncher,
  request: DesktopRequest,
  signal: AbortSignal,
): Promise<DesktopData> {
  const source = await readDshDesktopRunnerSource(import.meta.url);
  signal.throwIfAborted();
  const args = [
    '--expose-internals',
    '--input-type=module',
    '-',
    JSON.stringify({ ...request, installAnchor: desktop.installAnchor }),
  ];
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      desktop.electron,
      args,
      {
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          ...(process.platform === 'win32'
            ? {
                SystemRoot: process.env.SystemRoot,
                ComSpec: process.env.ComSpec,
                USERPROFILE: process.env.USERPROFILE,
                TEMP: process.env.TEMP,
                TMP: process.env.TMP,
              }
            : {}),
        },
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
        timeout: 10_000,
        killSignal: 'SIGKILL',
        signal,
      },
      (error, stdout, stderr) => {
        if (signal.aborted) reject(signal.reason);
        else if (error)
          reject(
            new CrossnodeError('NATIVE_CONFIG_UNAVAILABLE', electronFailureMessage(error, stderr)),
          );
        else resolve(stdout);
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(source);
  });

  const frame = output.split(/\r?\n/).findLast((line) => line.startsWith(DSH_DESKTOP_RESULT));
  let result;
  try {
    result = JSON.parse(frame?.slice(DSH_DESKTOP_RESULT.length) ?? '');
  } catch {
    fail('NATIVE_CONFIG_INVALID', 'DeepSeek Harness Desktop returned invalid metadata.');
  }
  if (
    result?.ok === true &&
    typeof result.data === 'object' &&
    !Array.isArray(result.data) &&
    (result.data !== null || request.kind === 'controls')
  )
    return result.data;
  if (result?.ok === false) {
    if (
      [
        'INVALID_CONFIG',
        'NATIVE_CONFIG_UNAVAILABLE',
        'NATIVE_CONFIG_UNSUPPORTED',
        'NATIVE_CONFIG_INVALID',
      ].includes(result.code) &&
      typeof result.message === 'string' &&
      /^[^\x00-\x1f\x7f]{1,512}$/.test(result.message)
    )
      fail(result.code, result.message);
    fail(
      'NATIVE_CONFIG_UNAVAILABLE',
      'The selected DeepSeek Harness Desktop configuration could not be read.',
    );
  }
  fail('NATIVE_CONFIG_INVALID', 'DeepSeek Harness Desktop returned invalid metadata.');
}

async function fileRevision(filename: string, optional = false) {
  try {
    const stat = await fs.lstat(filename, { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    fail(
      'NATIVE_CONFIG_UNAVAILABLE',
      'DeepSeek Harness Desktop could not inspect its runtime or profile files.',
    );
  }
}

export function readDshDesktop<T extends DesktopRequest>(
  desktop: DshDesktopLauncher,
  request: T,
  options?: { signal?: AbortSignal },
): Promise<T extends ProfileRequest ? DshNativeProfile : DshControlModules | null>;
/** Read bundled metadata with the desktop app's ASAR-aware Electron runtime. */
export async function readDshDesktop(
  desktop: DshDesktopLauncher,
  request: DesktopRequest,
  { signal }: { signal?: AbortSignal } = {},
) {
  signal?.throwIfAborted();
  const files = [desktop.archive, desktop.electron];
  if (
    request.kind === 'profile' &&
    path.isAbsolute(request.home) &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(request.profile)
  ) {
    const directory = path.join(request.home, 'profiles', request.profile);
    files.push(
      ...['package.json', 'cordis.yml', 'cordis.patch.yml'].map((file) =>
        path.join(directory, file),
      ),
    );
    files.push(path.join(request.home, 'cordis.patch.yml'));
  }
  const revisions = await Promise.all(files.map((file, index) => fileRevision(file, index > 1)));
  signal?.throwIfAborted();
  const key = JSON.stringify([desktop.executable, desktop.installAnchor, request, revisions]);
  if (cached.has(key)) return structuredClone(cached.get(key));

  let read = pending.get(key);
  if (!read || read.controller.signal.aborted) {
    const controller = new AbortController();
    const result = readDesktop(desktop, request, controller.signal)
      .then((data) => {
        controller.signal.throwIfAborted();
        if (cached.size >= 32) cached.delete(cached.keys().next().value!);
        cached.set(key, data);
        if (request.kind === 'profile') {
          setTimeout(() => {
            if (cached.get(key) === data) cached.delete(key);
          }, PROFILE_CACHE_MS).unref();
        }
        return data;
      })
      .finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
    read = { controller, result, readers: 0 };
    pending.set(key, read);
  }

  read.readers++;
  // A cancelled caller releases its share of the read. The last caller stops Electron.
  let onAbort: (() => void) | undefined;
  try {
    const result = signal
      ? await Promise.race([
          read.result,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
          }),
        ])
      : await read.result;
    return structuredClone(result);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (--read.readers === 0 && pending.get(key) === read) read.controller.abort();
  }
}
