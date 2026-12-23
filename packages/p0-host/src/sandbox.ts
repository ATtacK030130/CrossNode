import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { PermissionMode } from '../../contracts/src/permissions.ts';
import { windowsExecutorPath } from './windows-executor.ts';

export type SandboxMode = 'host_contained' | 'workspace_sandbox' | 'strict_offline';
export type SandboxBackend =
  | 'windows-restricted-token'
  | 'windows-appcontainer'
  | 'windows-job-object'
  | 'macos-seatbelt'
  | 'linux-bwrap'
  | 'posix-process-group';

export interface SandboxCapabilities {
  platform: NodeJS.Platform;
  workspace_sandbox_available: boolean;
  strict_offline_available: boolean;
  default_backend: SandboxBackend;
  degraded_reason: string | null;
  bwrap_path: string | null;
  seatbelt_path: string | null;
}

export interface SandboxPolicy {
  mode: SandboxMode;
  workspaceRoot: string;
  stateDir: string;
  extraWritableRoots?: string[];
}

export interface SandboxReceipt {
  sandbox_mode: SandboxMode;
  sandbox_backend: SandboxBackend;
  native_sandbox: boolean;
  sandbox_writable_roots: string[];
  sandbox_degraded_reason: string | null;
}

export interface WindowsSandboxArgs {
  mode: SandboxMode;
  sandboxId: string;
  writableRoots: string[];
}

export interface PreparedPosixSandbox {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  receipt: SandboxReceipt;
}

export function workspaceSandboxId(workspaceRoot: string): string {
  const canonical =
    process.platform === 'win32'
      ? path.resolve(workspaceRoot).toLowerCase()
      : path.resolve(workspaceRoot);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

export function sandboxModeForGrant(
  permissionMode: PermissionMode | undefined,
  configuredMode?: SandboxMode,
  workspaceJailed = false,
  platform: NodeJS.Platform = process.platform,
): SandboxMode {
  if (configuredMode) return configuredMode;
  if (workspaceJailed) return 'workspace_sandbox';
  // Legacy grants without permission_mode and explicit full_access retain host_contained.
  // On Windows, restricted-token sandboxes break common dev tooling (Node stdio named pipes,
  // esbuild, MSYS2/Git Bash, Playwright), so ask/auto default to host_contained unless opted in.
  // Linux/macOS ask/auto sessions continue to default to workspace_sandbox.
  if (!permissionMode || permissionMode === 'full_access') return 'host_contained';
  if (platform === 'win32') return 'host_contained';
  return 'workspace_sandbox';
}

export interface LinuxSandboxTempDirOptions {
  homeDir?: string;
  xdgCacheHome?: string;
  expectedUid?: number;
  lstat?: typeof lstatSync;
}

function resolveLinuxSandboxCacheBase(homeDir: string, xdgCacheHome?: string): string {
  if (xdgCacheHome && path.posix.isAbsolute(xdgCacheHome)) {
    const resolvedXdg = path.posix.resolve(xdgCacheHome);
    if (resolvedXdg !== '/tmp' && !resolvedXdg.startsWith('/tmp/')) {
      return path.resolve(xdgCacheHome);
    }
  }
  return path.join(homeDir, '.cache');
}

/**
 * Create and verify a per-user, per-workspace persistent 0700 temp directory under
 * `~/.cache/crossnode/sandbox/<id>/tmp` (never under shared `/tmp`) for Linux bwrap `/tmp`.
 * Rejects symlinks, non-directories, and unexpected UID ownership.
 */
export function ensureLinuxSandboxTempDir(
  workspaceRoot: string,
  options: LinuxSandboxTempDirOptions = {},
): string {
  const homeDir = options.homeDir ?? os.homedir();
  if (!homeDir || !path.isAbsolute(homeDir)) {
    throw new Error('Cannot resolve user home directory for private Linux sandbox temp dir.');
  }
  const rawXdg =
    options.xdgCacheHome !== undefined
      ? options.xdgCacheHome
      : options.homeDir !== undefined
        ? undefined
        : process.env.XDG_CACHE_HOME;
  const cacheBase = resolveLinuxSandboxCacheBase(homeDir, rawXdg);
  const expectedUid =
    options.expectedUid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const statFn = options.lstat ?? lstatSync;

  const verifyOwnedDir = (dir: string, enforceMode0700: boolean) => {
    const st = statFn(dir);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlinked sandbox temp directory: ${dir}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Sandbox temp path is not a directory: ${dir}`);
    }
    if (expectedUid !== undefined && st.uid !== expectedUid) {
      throw new Error(
        `Sandbox temp directory ${dir} is owned by uid ${st.uid}, expected ${expectedUid}.`,
      );
    }
    if (enforceMode0700 && process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
      chmodSync(dir, 0o700);
      const tightened = statFn(dir);
      if (
        tightened.isSymbolicLink() ||
        !tightened.isDirectory() ||
        (tightened.mode & 0o077) !== 0
      ) {
        throw new Error(`Failed to enforce 0700 permissions on sandbox temp directory: ${dir}`);
      }
    }
  };

  let cacheBaseExists = true;
  try {
    statFn(cacheBase);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') cacheBaseExists = false;
    else throw err;
  }
  if (!cacheBaseExists) {
    mkdirSync(cacheBase, { recursive: true, mode: 0o700 });
  }
  verifyOwnedDir(cacheBase, false);

  const segments = ['crossnode', 'sandbox', workspaceSandboxId(workspaceRoot), 'tmp'];
  let current = cacheBase;
  for (const seg of segments) {
    current = path.join(current, seg);
    let exists = true;
    try {
      statFn(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') exists = false;
      else throw err;
    }
    if (!exists) {
      mkdirSync(current, { mode: 0o700 });
    }
    verifyOwnedDir(current, true);
  }
  return path.resolve(current);
}

function canonicalFsKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveRealPath(target: string): string {
  return typeof realpathSync.native === 'function'
    ? realpathSync.native(target)
    : realpathSync(target);
}

function fsDevInoId(target: string): string {
  const st = lstatSync(target, { bigint: true });
  return `${st.dev.toString()}:${st.ino.toString()}`;
}

/**
 * Parse and verify Git linked-worktree metadata from `<worktreeRoot>/.git` and return ONLY
 * the subdirectories required for `git add` / `git commit` inside an OS sandbox:
 * `<commonDir>/worktrees/<thisWorktree>`, `<commonDir>/objects`, `<commonDir>/refs`,
 * and `<commonDir>/logs` (when present).
 * Never exposes `<commonDir>` itself, `<commonDir>/config`, or `<commonDir>/hooks`.
 * Fails closed (returns []) if metadata is missing, malformed, symlinked, or fails verification.
 */
export function resolveLinkedWorktreeGitWritableRoots(
  worktreeRoot: string,
  options?: {
    expectedCommonDirFsId?: string | null;
    expectedGitDirFsId?: string | null;
  },
): string[] {
  try {
    if (!worktreeRoot || !path.isAbsolute(worktreeRoot)) return [];
    const realWorktreeRoot = resolveRealPath(worktreeRoot);
    const dotGit = path.join(realWorktreeRoot, '.git');
    const dotGitStat = lstatSync(dotGit);
    if (!dotGitStat.isFile() || dotGitStat.isSymbolicLink()) return [];
    if (dotGitStat.size <= 0 || dotGitStat.size > 8192) return [];

    const raw = readFileSync(dotGit, 'utf8').trim();
    const match = raw.match(/^gitdir:\s*(.+)$/i);
    if (!match) return [];
    const gitDirTarget = match[1].trim();
    if (!gitDirTarget) return [];

    const resolvedGitDirRaw = path.resolve(realWorktreeRoot, gitDirTarget);
    const gitDirLstat = lstatSync(resolvedGitDirRaw);
    if (!gitDirLstat.isDirectory() || gitDirLstat.isSymbolicLink()) return [];
    const resolvedGitDir = resolveRealPath(resolvedGitDirRaw);

    const commondirFile = path.join(resolvedGitDir, 'commondir');
    const commondirStat = lstatSync(commondirFile);
    if (!commondirStat.isFile() || commondirStat.isSymbolicLink()) return [];
    if (commondirStat.size <= 0 || commondirStat.size > 8192) return [];
    const commonRel = readFileSync(commondirFile, 'utf8').trim();
    if (!commonRel) return [];

    const resolvedCommonDirRaw = path.resolve(resolvedGitDir, commonRel);
    const commonDirLstat = lstatSync(resolvedCommonDirRaw);
    if (!commonDirLstat.isDirectory() || commonDirLstat.isSymbolicLink()) return [];
    const resolvedCommonDir = resolveRealPath(resolvedCommonDirRaw);

    if (canonicalFsKey(resolvedCommonDir) === canonicalFsKey(resolvedGitDir)) return [];

    const worktreesParentRaw = path.join(resolvedCommonDir, 'worktrees');
    const worktreesParentStat = lstatSync(worktreesParentRaw);
    if (!worktreesParentStat.isDirectory() || worktreesParentStat.isSymbolicLink()) return [];
    const realWorktreesParent = resolveRealPath(worktreesParentRaw);
    const worktreeName = path.relative(realWorktreesParent, resolvedGitDir);
    if (
      !worktreeName ||
      worktreeName === '.' ||
      worktreeName === '..' ||
      path.isAbsolute(worktreeName) ||
      worktreeName.includes('/') ||
      worktreeName.includes('\\') ||
      canonicalFsKey(path.dirname(resolvedGitDir)) !== canonicalFsKey(realWorktreesParent)
    ) {
      return [];
    }

    const backPtrFile = path.join(resolvedGitDir, 'gitdir');
    const backPtrStat = lstatSync(backPtrFile);
    if (!backPtrStat.isFile() || backPtrStat.isSymbolicLink()) return [];
    if (backPtrStat.size <= 0 || backPtrStat.size > 8192) return [];
    const backPtrTarget = readFileSync(backPtrFile, 'utf8').trim();
    if (!backPtrTarget) return [];
    const backResolved = resolveRealPath(path.resolve(resolvedGitDir, backPtrTarget));
    const expectedDotGit = resolveRealPath(dotGit);
    if (canonicalFsKey(backResolved) !== canonicalFsKey(expectedDotGit)) return [];

    if (options?.expectedGitDirFsId && fsDevInoId(resolvedGitDir) !== options.expectedGitDirFsId) {
      return [];
    }
    if (
      options?.expectedCommonDirFsId &&
      fsDevInoId(resolvedCommonDir) !== options.expectedCommonDirFsId
    ) {
      return [];
    }

    const validateCommonSubdir = (
      name: 'objects' | 'refs' | 'logs',
      required: boolean,
    ): string | null => {
      const candidate = path.join(resolvedCommonDir, name);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(candidate);
      } catch {
        return required ? null : '';
      }
      if (!st.isDirectory() || st.isSymbolicLink()) return null;
      const realCandidate = resolveRealPath(candidate);
      if (
        canonicalFsKey(path.dirname(realCandidate)) !== canonicalFsKey(resolvedCommonDir) ||
        path.basename(realCandidate).toLowerCase() !== name
      ) {
        return null;
      }
      return realCandidate;
    };

    const objectsDir = validateCommonSubdir('objects', true);
    const refsDir = validateCommonSubdir('refs', true);
    const logsDir = validateCommonSubdir('logs', false);
    if (!objectsDir || !refsDir || logsDir === null) return [];

    const roots = [resolvedGitDir, objectsDir, refsDir];
    if (logsDir) roots.push(logsDir);
    return dedupeAbsolutePaths(roots);
  } catch {
    return [];
  }
}

export function ensureSandboxTempDir(workspaceRoot: string): string {
  const dir = path.join(os.tmpdir(), 'crossnode-sandbox', workspaceSandboxId(workspaceRoot), 'tmp');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    return typeof realpathSync.native === 'function' ? realpathSync.native(dir) : realpathSync(dir);
  } catch {
    return dir;
  }
}

function dedupeAbsolutePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of paths) {
    if (!item || !path.isAbsolute(item)) continue;
    const resolved = path.resolve(item);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

export function buildWritableRoots(policy: SandboxPolicy, sandboxTempDir: string): string[] {
  return dedupeAbsolutePaths([
    policy.workspaceRoot,
    sandboxTempDir,
    ...(policy.extraWritableRoots ?? []),
  ]);
}

function findExecutableOnPath(candidates: string[]): string | null {
  for (const cand of candidates) {
    if (path.isAbsolute(cand)) {
      if (existsSync(cand)) return cand;
      continue;
    }
    const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
      const full = path.join(dir, cand);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

let cachedCapabilities: SandboxCapabilities | null = null;

export function detectSandboxCapabilities(forceRefresh = false): SandboxCapabilities {
  if (cachedCapabilities && !forceRefresh) return cachedCapabilities;
  const platform = process.platform;
  if (platform === 'win32') {
    const hasExecutor = existsSync(windowsExecutorPath);
    cachedCapabilities = {
      platform,
      workspace_sandbox_available: hasExecutor,
      strict_offline_available: hasExecutor,
      default_backend: hasExecutor ? 'windows-restricted-token' : 'windows-job-object',
      degraded_reason: hasExecutor ? null : 'Windows native executor binary is not built.',
      bwrap_path: null,
      seatbelt_path: null,
    };
    return cachedCapabilities;
  }
  if (platform === 'darwin') {
    const seatbelt = existsSync('/usr/bin/sandbox-exec') ? '/usr/bin/sandbox-exec' : null;
    cachedCapabilities = {
      platform,
      workspace_sandbox_available: seatbelt !== null,
      strict_offline_available: seatbelt !== null,
      default_backend: seatbelt ? 'macos-seatbelt' : 'posix-process-group',
      degraded_reason: seatbelt ? null : '/usr/bin/sandbox-exec is unavailable on this macOS host.',
      bwrap_path: null,
      seatbelt_path: seatbelt,
    };
    return cachedCapabilities;
  }
  if (platform === 'linux') {
    const bwrap = findExecutableOnPath(['/usr/bin/bwrap', '/bin/bwrap', 'bwrap']);
    if (bwrap) {
      const probe = spawnSync(bwrap, ['--ro-bind', '/', '/', '--', '/bin/true'], {
        stdio: 'ignore',
        timeout: 3000,
      });
      if (probe.status === 0) {
        cachedCapabilities = {
          platform,
          workspace_sandbox_available: true,
          strict_offline_available: true,
          default_backend: 'linux-bwrap',
          degraded_reason: null,
          bwrap_path: bwrap,
          seatbelt_path: null,
        };
        return cachedCapabilities;
      }
      cachedCapabilities = {
        platform,
        workspace_sandbox_available: false,
        strict_offline_available: false,
        default_backend: 'posix-process-group',
        degraded_reason:
          'bubblewrap (bwrap) failed user-namespace probe (unprivileged userns may be disabled).',
        bwrap_path: null,
        seatbelt_path: null,
      };
      return cachedCapabilities;
    }
    cachedCapabilities = {
      platform,
      workspace_sandbox_available: false,
      strict_offline_available: false,
      default_backend: 'posix-process-group',
      degraded_reason: 'bubblewrap (bwrap) is not installed on this Linux execution node.',
      bwrap_path: null,
      seatbelt_path: null,
    };
    return cachedCapabilities;
  }
  cachedCapabilities = {
    platform,
    workspace_sandbox_available: false,
    strict_offline_available: false,
    default_backend: 'posix-process-group',
    degraded_reason: `Native OS sandbox is not implemented for platform ${platform}.`,
    bwrap_path: null,
    seatbelt_path: null,
  };
  return cachedCapabilities;
}

function escapeSbpl(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function dedupePosixPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of paths) {
    if (!item || !path.posix.isAbsolute(item)) continue;
    const resolved = path.posix.resolve(item);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
  }
  return result;
}

/** Generate a minimal macOS Seatbelt (SBPL) profile enforcing workspace writes and secret-read shielding. */
export function buildMacosSeatbeltProfile(
  mode: Exclude<SandboxMode, 'host_contained'>,
  writableRoots: string[],
  stateDir: string,
  homeDir = os.homedir(),
): string {
  const denyReadPaths = dedupePosixPaths([
    path.posix.join(homeDir, '.ssh'),
    path.posix.join(homeDir, '.aws'),
    path.posix.join(homeDir, '.azure'),
    path.posix.join(homeDir, '.gnupg'),
    path.posix.join(homeDir, '.kube'),
    path.posix.join(homeDir, 'Library', 'Keychains'),
    stateDir,
  ]);
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process*)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow file-read*)',
    ...denyReadPaths.map((dir) => `(deny file-read* (subpath "${escapeSbpl(dir)}"))`),
    ...writableRoots.map((dir) => `(allow file-write* (subpath "${escapeSbpl(dir)}"))`),
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (subpath "/dev/fd"))',
  ];
  if (mode === 'workspace_sandbox') {
    lines.push('(allow network*)');
  }
  return lines.join('\n');
}

export function detectLinuxGpuDevicePaths(devEntries?: string[]): string[] {
  let entries: string[];
  if (devEntries !== undefined) {
    entries = devEntries;
  } else {
    if (process.platform !== 'linux') return [];
    try {
      entries = readdirSync('/dev');
    } catch {
      return [];
    }
  }
  const devices: string[] = [];
  for (const name of entries) {
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      continue;
    }
    if (name === 'dri' || name === 'kfd' || name.startsWith('nvidia')) {
      devices.push(`/dev/${name}`);
    }
  }
  devices.sort();
  return devices;
}

/** Build bubblewrap (bwrap) argv enforcing mount-namespace read-only root, workspace write bind,
 * secret masking, GPU device passthrough, --die-with-parent, and optional --unshare-net for strict_offline. */
export function buildLinuxBwrapArgs(
  mode: Exclude<SandboxMode, 'host_contained'>,
  writableRoots: string[],
  sandboxTempDir: string,
  stateDir: string,
  cwd: string,
  executable: string,
  args: string[],
  homeDir = os.homedir(),
  devEntries?: string[],
): string[] {
  const out: string[] = [
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
  ];
  for (const devPath of detectLinuxGpuDevicePaths(devEntries)) {
    out.push('--dev-bind-try', devPath, devPath);
  }
  out.push('--proc', '/proc');
  if (sandboxTempDir && sandboxTempDir !== '/tmp') {
    out.push('--bind', sandboxTempDir, '/tmp');
  } else {
    out.push('--tmpfs', '/tmp');
  }
  for (const root of writableRoots) {
    if (root === '/tmp' || root === sandboxTempDir) continue;
    out.push('--bind', root, root);
  }
  const maskDirs = dedupePosixPaths([
    path.posix.join(homeDir, '.ssh'),
    path.posix.join(homeDir, '.aws'),
    path.posix.join(homeDir, '.azure'),
    path.posix.join(homeDir, '.gnupg'),
    path.posix.join(homeDir, '.kube'),
    stateDir,
  ]);
  for (const dir of maskDirs) {
    // /tmp is already private unless a workspace under it was rebound above.
    if ((dir === '/tmp' || dir.startsWith('/tmp/')) &&
        !writableRoots.some(root => root !== sandboxTempDir && (dir === root || dir.startsWith(root + '/')))) continue;
    if (existsSync(dir)) {
      out.push('--tmpfs', dir);
    }
  }
  if (mode === 'strict_offline') {
    out.push('--unshare-net');
  }
  out.push('--chdir', cwd, '--', executable, ...args);
  return out;
}

export function prepareWindowsSandbox(
  policy: SandboxPolicy,
  baseEnv: NodeJS.ProcessEnv,
): { env: NodeJS.ProcessEnv; windowsSandbox?: WindowsSandboxArgs; receipt: SandboxReceipt } {
  if (policy.mode === 'host_contained') {
    return {
      env: baseEnv,
      receipt: {
        sandbox_mode: 'host_contained',
        sandbox_backend: 'windows-job-object',
        native_sandbox: false,
        sandbox_writable_roots: [],
        sandbox_degraded_reason: null,
      },
    };
  }
  const sandboxTempDir = ensureSandboxTempDir(policy.workspaceRoot);
  const writableRoots = buildWritableRoots(policy, sandboxTempDir);
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    TEMP: sandboxTempDir,
    TMP: sandboxTempDir,
    TMPDIR: sandboxTempDir,
  };
  return {
    env,
    windowsSandbox: {
      mode: policy.mode,
      sandboxId: workspaceSandboxId(policy.workspaceRoot),
      writableRoots,
    },
    receipt: {
      sandbox_mode: policy.mode,
      sandbox_backend:
        policy.mode === 'strict_offline' ? 'windows-appcontainer' : 'windows-restricted-token',
      native_sandbox: true,
      sandbox_writable_roots: writableRoots,
      sandbox_degraded_reason: null,
    },
  };
}

export function preparePosixSandbox(
  policy: SandboxPolicy,
  executable: string,
  args: string[],
  cwd: string,
  baseEnv: NodeJS.ProcessEnv,
  capabilities = detectSandboxCapabilities(),
  options?: {
    linuxTempDirOptions?: LinuxSandboxTempDirOptions;
    devEntries?: string[];
  },
): PreparedPosixSandbox {
  if (policy.mode === 'host_contained') {
    return {
      executable,
      args,
      env: baseEnv,
      receipt: {
        sandbox_mode: 'host_contained',
        sandbox_backend: 'posix-process-group',
        native_sandbox: false,
        sandbox_writable_roots: [],
        sandbox_degraded_reason: null,
      },
    };
  }
  if (capabilities.platform === 'linux' && capabilities.bwrap_path) {
    // Bind a per-user, per-workspace 0700 persistent dir to /tmp (never under shared /tmp).
    // Fall back safely to an ephemeral --tmpfs /tmp if verification fails.
    let linuxHostTempDir = '/tmp';
    try {
      linuxHostTempDir = ensureLinuxSandboxTempDir(
        policy.workspaceRoot,
        options?.linuxTempDirOptions,
      );
    } catch {
      linuxHostTempDir = '/tmp';
    }
    const writableRoots = buildWritableRoots(policy, linuxHostTempDir);
    const bwrapEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      TMPDIR: '/tmp',
      TEMP: '/tmp',
      TMP: '/tmp',
    };
    const bwrapArgs = buildLinuxBwrapArgs(
      policy.mode,
      writableRoots,
      linuxHostTempDir,
      policy.stateDir,
      cwd,
      executable,
      args,
      options?.linuxTempDirOptions?.homeDir ?? os.homedir(),
      options?.devEntries,
    );
    return {
      executable: capabilities.bwrap_path,
      args: bwrapArgs,
      env: bwrapEnv,
      receipt: {
        sandbox_mode: policy.mode,
        sandbox_backend: 'linux-bwrap',
        native_sandbox: true,
        sandbox_writable_roots: writableRoots,
        sandbox_degraded_reason: null,
      },
    };
  }
  const sandboxTempDir =
    capabilities.platform === 'linux' ? '' : ensureSandboxTempDir(policy.workspaceRoot);
  const writableRoots = buildWritableRoots(policy, sandboxTempDir);
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    TMPDIR: sandboxTempDir,
    TEMP: sandboxTempDir,
    TMP: sandboxTempDir,
  };
  if (capabilities.platform === 'darwin' && capabilities.seatbelt_path) {
    const profile = buildMacosSeatbeltProfile(policy.mode, writableRoots, policy.stateDir);
    return {
      executable: capabilities.seatbelt_path,
      args: ['-p', profile, '--', executable, ...args],
      env,
      receipt: {
        sandbox_mode: policy.mode,
        sandbox_backend: 'macos-seatbelt',
        native_sandbox: true,
        sandbox_writable_roots: writableRoots,
        sandbox_degraded_reason: null,
      },
    };
  }
  // Honest degradation when OS sandbox primitive is unavailable (never pretend native_sandbox=true).
  return {
    executable,
    args,
    env: baseEnv,
    receipt: {
      sandbox_mode: policy.mode,
      sandbox_backend: 'posix-process-group',
      native_sandbox: false,
      sandbox_writable_roots: writableRoots,
      sandbox_degraded_reason: capabilities.degraded_reason ?? 'OS sandbox backend unavailable.',
    },
  };
}

const PERMISSION_DENIED_PATTERN =
  /EACCES|EPERM|Access is denied|UnauthorizedAccessException|Read-only file system|Operation not permitted|os error 5\b/i;

const WINDOWS_SPAWN_EPERM_PATTERN =
  /\bspawn\b[\s\S]{0,80}\bEPERM\b|\bsyscall['":\s]+spawn\b/i;

export function buildSandboxErrorHint(
  receipt: SandboxReceipt,
  exitCode: number | null,
  stderr: string,
): string | null {
  if (!receipt.native_sandbox || exitCode === 0 || exitCode === null) return null;
  if (!PERMISSION_DENIED_PATTERN.test(stderr)) return null;
  if (
    receipt.sandbox_backend === 'windows-restricted-token' &&
    WINDOWS_SPAWN_EPERM_PATTERN.test(stderr)
  ) {
    return `Command ran but failed with spawn EPERM inside Windows ${receipt.sandbox_mode} (${receipt.sandbox_backend}). Windows restricted-token sandboxes block Node/child_process stdio named-pipe creation (affecting tools such as esbuild, node --test, and Playwright). Do not retry piped child spawns in a loop; run single-process checks instead, change 项目设置 → 命令执行沙箱 → host_contained, or hand off build/test verification to @coordinator / full_access.`;
  }
  const scope =
    receipt.sandbox_mode === 'strict_offline'
      ? 'Writes are limited to the workspace and sandbox temp, and all network access is disabled.'
      : 'Writes are limited to the workspace and sandbox temp.';
  return `Command ran but failed with a permission error inside ${receipt.sandbox_mode} (${receipt.sandbox_backend}). ${scope} To allow host-level writes, change 项目设置 → 命令执行沙箱 → host_contained (switching to full_access alone may not bypass a project sandbox or jailed worker).`;
}
