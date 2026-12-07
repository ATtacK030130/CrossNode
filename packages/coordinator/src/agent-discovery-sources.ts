import path from 'node:path';
import type { AgentProvider } from '../../agent-host/src/profile.ts';
import { DISCOVERY_ADAPTERS } from './agent-discovery-adapters.ts';

export type DiscoverySource =
  | 'path'
  | 'known_location'
  | 'additional_directory'
  | 'project_directory'
  | 'project_parent'
  | 'package_manager'
  | 'registered_location';

export interface DiscoverySeed {
  directory: string;
  source: DiscoverySource;
  /** Only these declared relative patterns are enumerated; never an entire drive. */
  pattern?: string;
  children?: number;
}

/** Collect paths without reading shell profiles, npm credentials, or executing package managers. */
export function discoverySeeds(options: {
  platform: NodeJS.Platform;
  environment: NodeJS.ProcessEnv;
  home: string;
  defaults: boolean;
  expanded: boolean;
  additional: string[];
  projects: string[];
  providers?: ReadonlySet<AgentProvider>;
}): DiscoverySeed[] {
  const { environment: env, home, platform } = options;
  const seeds: DiscoverySeed[] = [];
  const add = (
    directory: string | undefined,
    source: DiscoverySource,
    pattern?: string,
    children?: number,
  ) => {
    if (directory) seeds.push({ directory, source, pattern, children });
  };
  for (const directory of options.additional)
    add(directory, 'additional_directory', undefined, options.expanded ? 3 : 1);
  for (const directory of options.projects) {
    add(directory, 'project_directory', undefined, options.expanded ? 3 : 0);
    // A project at a drive root must not turn its parent into an automatic disk scan.
    const parent = path.dirname(directory);
    if (parent !== path.parse(parent).root && parent !== directory)
      add(parent, 'project_parent', undefined, 1);
  }
  for (const directory of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':'))
    add(directory, 'path');
  if (!options.defaults) return seeds;

  for (const directory of [
    path.join(home, '.local', 'bin'),
    path.join(home, 'bin'),
    path.join(home, '.cargo', 'bin'),
  ])
    add(directory, 'known_location');
  for (const prefix of [
    env.NPM_CONFIG_PREFIX,
    env.npm_config_prefix,
    path.join(home, '.npm-global'),
  ]) {
    add(prefix, 'package_manager');
    if (prefix) add(path.join(prefix, 'bin'), 'package_manager');
  }
  const pnpmHomes = new Set([
    env.PNPM_HOME,
    platform === 'win32' && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'pnpm') : undefined,
    path.join(home, '.local', 'share', 'pnpm'),
    path.join(home, 'Library', 'pnpm'),
  ]);
  for (const directory of pnpmHomes) {
    add(directory, 'package_manager');
    if (directory) add(directory, 'package_manager', 'global/*');
  }
  const bun = env.BUN_INSTALL ?? path.join(home, '.bun');
  add(path.join(bun, 'bin'), 'package_manager');
  add(path.join(bun, 'install', 'global'), 'package_manager');
  const volta = env.VOLTA_HOME ?? path.join(home, '.volta');
  add(path.join(volta, 'bin'), 'package_manager');
  add(path.join(volta, 'tools', 'image', 'packages'), 'package_manager', '*');
  add(path.join(volta, 'tools', 'image', 'packages'), 'package_manager', '@*/*');
  add(path.join(volta, 'tools', 'image', 'packages'), 'package_manager', '*/*');
  add(path.join(volta, 'tools', 'image', 'packages'), 'package_manager', '@*/*/*');
  add(path.join(volta, 'tools', 'image', 'node'), 'package_manager', '*/bin');
  add(env.NVM_SYMLINK, 'package_manager');
  for (const nvm of new Set([env.NVM_HOME, env.NVM_DIR, path.join(home, '.nvm')])) {
    add(nvm, 'package_manager');
    if (nvm) {
      add(nvm, 'package_manager', 'v*');
      add(nvm, 'package_manager', 'versions/node/*/bin');
      add(nvm, 'package_manager', 'versions/node/*');
    }
  }
  add(env.FNM_MULTISHELL_PATH, 'package_manager');
  for (const fnm of new Set([
    env.FNM_DIR,
    path.join(home, '.fnm'),
    path.join(home, '.local', 'share', 'fnm'),
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'fnm') : undefined,
  ])) {
    if (fnm) {
      add(fnm, 'package_manager', 'node-versions/*/installation');
      add(fnm, 'package_manager', 'node-versions/*/installation/bin');
    }
  }
  for (const adapter of DISCOVERY_ADAPTERS) {
    if (options.providers && !options.providers.has(adapter.provider)) continue;
    for (const seed of adapter.knownSeeds({ platform, environment: env, home }))
      add(seed.directory, seed.source, seed.pattern, seed.children);
  }
  if (platform === 'win32') {
    if (env.APPDATA) add(path.join(env.APPDATA, 'npm'), 'package_manager');
    if (env.LOCALAPPDATA) add(path.join(env.LOCALAPPDATA, 'Programs', 'nodejs'), 'known_location');
    if (env.ProgramFiles) add(path.join(env.ProgramFiles, 'nodejs'), 'known_location');
  } else {
    for (const prefix of ['/usr/local', '/usr', '/opt/homebrew', '/home/linuxbrew/.linuxbrew']) {
      add(prefix, 'package_manager');
      add(path.join(prefix, 'bin'), 'known_location');
    }
  }
  return seeds;
}
