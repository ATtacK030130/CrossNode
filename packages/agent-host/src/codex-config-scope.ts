import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { agentEnvironment, nodeChildEnvironment, type RuntimeSettings } from './runtime-settings.ts';

export interface CodexConfigurationEvidence {
  /** Digest only: native configuration may contain credentials. */
  stamp: string;
  files: string[];
  hasProjectSettings: boolean;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');

/** Public config/read + configRequirements/read evidence from the selected live
 * app-server. Keep effective values and non-file managed layers in the digest,
 * never in a public diagnostic or persisted model catalog. */
export function codexConfigurationEvidence(configRead: unknown, requirementsRead: unknown): CodexConfigurationEvidence | undefined {
  if (!record(configRead) || !record(configRead.config) || !Array.isArray(configRead.layers) ||
      !record(configRead.origins) || !record(requirementsRead) ||
      !Object.hasOwn(requirementsRead, 'requirements') ||
      !(requirementsRead.requirements === null || record(requirementsRead.requirements))) return;
  const files = new Set<string>();
  let hasProjectSettings = false;
  for (const layer of configRead.layers) {
    if (!record(layer) || !record(layer.name) || typeof layer.version !== 'string') return;
    const source = layer.name;
    if (typeof source.file === 'string' && path.isAbsolute(source.file)) files.add(source.file);
    if (source.type === 'project') {
      if (typeof source.dotCodexFolder !== 'string' || !path.isAbsolute(source.dotCodexFolder)) return;
      files.add(path.join(source.dotCodexFolder, 'config.toml'));
      if (!layer.disabledReason) hasProjectSettings = true;
    }
  }
  return { stamp: digest({ configRead, requirementsRead }), files: [...files].sort(), hasProjectSettings };
}

type ScopeInput = {
  native_controls?: {permission_mode?: string};
  native_cwd?: string;
  runtime?: RuntimeSettings;
};
export interface CodexScopeEnvironment {
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
}

/** File metadata complements fresh native evidence: it catches newly created
 * project/system files, deleted files, credential replacement and executable
 * bootstrap configuration before a reused CLI receives a new prompt. */
export async function codexConfigurationScopeSnapshot(
  input: ScopeInput,
  evidence?: CodexConfigurationEvidence,
  context: CodexScopeEnvironment = {},
): Promise<{stamp:string;hasProjectSettings:boolean}> {
  const environment = context.environment ?? process.env;
  const platform = context.platform ?? process.platform;
  const native = input.runtime?.native_config;
  const userHome = (platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? os.homedir();
  // With RuntimeSettings, nativeAgentEnvironment strips ambient CODEX_HOME and
  // applies only the selected native reference. A direct launch inherits it.
  const home = path.resolve(native?.kind === 'codex' ? native.home ?? path.join(userHome,'.codex')
    : input.runtime ? path.join(userHome,'.codex') : environment.CODEX_HOME ?? path.join(userHome,'.codex'));
  const files = new Set<string>(evidence?.files ?? []);
  const projectFiles = new Set<string>();
  for (const name of ['config.toml','auth.json']) files.add(path.join(home,name));
  if (native?.kind === 'codex' && native.profile) files.add(path.join(home,native.profile+'.config.toml'));

  // Do not guess trust or custom repo-root markers. Tracking candidate layers
  // conservatively invalidates reuse; Codex remains the authority that loads them.
  let directory = path.resolve(input.native_controls && input.native_controls.permission_mode !== 'crossnode_read_only'
    ? input.native_cwd ?? context.cwd ?? process.cwd() : context.cwd ?? process.cwd());
  for (;;) {
    const candidate = path.join(directory,'.codex','config.toml');
    files.add(candidate);
    if (path.dirname(candidate) !== home) projectFiles.add(candidate);
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const system = platform === 'win32' ? path.join(environment.ProgramData ?? environment.PROGRAMDATA ?? 'C:\\ProgramData','OpenAI','Codex') : '/etc/codex';
  for (const name of ['config.toml','requirements.toml','managed_config.toml']) files.add(path.join(system,name));
  const metadata = await Promise.all([...files].sort().map(async filename => {
    try {
      const link = await fs.lstat(filename,{bigint:true});
      const stat = link.isSymbolicLink() ? await fs.stat(filename,{bigint:true}) : link;
      return [filename,link.ino,link.mtimeNs,link.ctimeNs,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].map(String);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [filename,'missing'];
      throw new Error('Codex runtime configuration metadata is unavailable.');
    }
  }));
  const selectedEnvironment = input.runtime ? agentEnvironment(input.runtime.environment_keys ?? [], environment)
    : nodeChildEnvironment(environment);
  return {
    stamp:digest({home,metadata,selectedEnvironment,native:evidence?.stamp}),
    hasProjectSettings: evidence ? evidence.hasProjectSettings : metadata.some(row => projectFiles.has(row[0]) && row[1] !== 'missing'),
  };
}
