import { useCapabilities } from './lib-caps.ts';

export type HostPlatform = 'darwin' | 'win32' | 'linux';

export interface PlatformExamplePaths {
  projectFolder: string;
  restoreFolder: string;
  worktreeFolder: string;
  agentInstallDir: string;
  sshPrivateKey: string;
  claudeExecutable: string;
  remoteSearchDir: string;
  tlsCertFile: string;
  tlsKeyFile: string;
}

/** Normalize backend/node platform strings (`win32`, `windows`, `darwin`, `macos`, `linux`, etc.). */
export function normalizePlatform(raw?: string | null): HostPlatform | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (value === 'darwin' || value === 'macos' || value === 'mac' || value === 'osx') return 'darwin';
  if (value === 'win32' || value === 'windows' || value === 'win') return 'win32';
  if (value === 'linux' || value === 'posix' || value === 'unix') return 'linux';
  return null;
}

/** Synchronous fallback before `system.capabilities` resolves, preventing placeholder flicker. */
export function detectBrowserPlatform(
  nav?: { platform?: string; userAgent?: string } | null,
): HostPlatform {
  const source =
    nav !== undefined
      ? nav
      : typeof navigator !== 'undefined'
        ? { platform: navigator.platform, userAgent: navigator.userAgent }
        : null;
  const text = `${source?.platform ?? ''} ${source?.userAgent ?? ''}`;
  if (/Mac|iPhone|iPad|iPod|Darwin/i.test(text)) return 'darwin';
  if (/Win/i.test(text)) return 'win32';
  return 'linux';
}

/** Prefer explicit Host/node platform when known, falling back to the local browser OS. */
export function resolvePlatform(
  explicitPlatform?: string | null,
  nav?: { platform?: string; userAgent?: string } | null,
): HostPlatform {
  return normalizePlatform(explicitPlatform) ?? detectBrowserPlatform(nav);
}

const EXAMPLES: Record<HostPlatform, PlatformExamplePaths> = {
  darwin: {
    projectFolder: '/Users/me/Projects/my-project',
    restoreFolder: '/Users/me/Crossnode/restore',
    worktreeFolder: '/Users/me/worktrees/feature-a',
    agentInstallDir: '/Users/me/.local/bin',
    sshPrivateKey: '/Users/me/.ssh/id_ed25519',
    claudeExecutable: '/usr/local/bin/claude',
    remoteSearchDir: '/srv/crossnode',
    tlsCertFile: '/etc/certs/fullchain.pem',
    tlsKeyFile: '/etc/certs/privkey.pem',
  },
  linux: {
    projectFolder: '/home/me/projects/my-project',
    restoreFolder: '/home/me/crossnode/restore',
    worktreeFolder: '/home/me/worktrees/feature-a',
    agentInstallDir: '/home/me/.local/bin',
    sshPrivateKey: '/home/me/.ssh/id_ed25519',
    claudeExecutable: '/usr/local/bin/claude',
    remoteSearchDir: '/srv/crossnode',
    tlsCertFile: '/etc/certs/fullchain.pem',
    tlsKeyFile: '/etc/certs/privkey.pem',
  },
  win32: {
    projectFolder: 'D:\\Projects\\my-project',
    restoreFolder: 'D:\\Crossnode\\restore',
    worktreeFolder: 'D:\\worktrees\\feature-a',
    agentInstallDir: 'D:\\Tools\\agents',
    sshPrivateKey: 'C:\\Users\\me\\.ssh\\id_ed25519',
    claudeExecutable: 'C:\\Users\\me\\.local\\bin\\claude.exe',
    remoteSearchDir: 'C:/Users/username/.crossnode',
    tlsCertFile: 'C:\\certs\\fullchain.pem',
    tlsKeyFile: 'C:\\certs\\privkey.pem',
  },
};

export function examplePaths(platform?: string | null): PlatformExamplePaths {
  return EXAMPLES[resolvePlatform(platform)];
}

/** Reactive local host OS platform from `system.capabilities` + browser UA fallback. */
export function useLocalPlatform(): HostPlatform {
  const caps = useCapabilities();
  const data = caps.data as
    | { platform?: string; features?: { windows_job_object?: boolean } }
    | undefined;
  if (data?.platform) return resolvePlatform(data.platform);
  if (data?.features?.windows_job_object === true) return 'win32';
  return detectBrowserPlatform();
}
