import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  hasExplicitProxy,
  parseWindowsProxyServer,
  readWindowsSystemProxy,
  type SystemProxySetting,
} from './antigravity-proxy.ts';

const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const PROXY_CACHE_MS = 10_000;
let cachedPiProxy: { at: number; value: Promise<Record<string, string>> } | undefined;

export interface PiLaunchExecutable {
  executable: string;
  prefixArgs: string[];
  executableArgs: string[];
  scriptPath: string | null;
}

/**
 * Pi runs on Node.js built-in fetch, which ignores both WinINET system proxy settings
 * and HTTP_PROXY/HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set. Inherit a local
 * loopback Windows system proxy via http:// (Node/undici rejects socks5://) when no
 * explicit proxy is configured, and enable NODE_USE_ENV_PROXY when any proxy applies.
 */
export async function resolvePiProxyEnv(
  env: NodeJS.ProcessEnv,
  dependencies: {
    platform?: NodeJS.Platform;
    readSystemProxy?: () => Promise<SystemProxySetting>;
  } = {},
): Promise<Record<string, string>> {
  const enableEnvProxy = !env.NODE_USE_ENV_PROXY?.trim();
  if (hasExplicitProxy(env)) {
    return enableEnvProxy ? { NODE_USE_ENV_PROXY: '1' } : {};
  }
  if ((dependencies.platform ?? process.platform) !== 'win32') return {};
  const load = (): Promise<Record<string, string>> =>
    (dependencies.readSystemProxy ?? readWindowsSystemProxy)()
      .then((setting): Record<string, string> => {
        const endpoint = setting.enabled ? parseWindowsProxyServer(setting.server) : null;
        if (!endpoint) return {};
        const proxyUrl = `http://${endpoint.host}:${endpoint.port}`;
        return { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl };
      })
      .catch((): Record<string, string> => ({}));

  let resolved: Record<string, string>;
  if (dependencies.readSystemProxy) {
    resolved = await load();
  } else {
    const now = Date.now();
    let entry = cachedPiProxy;
    if (!entry || now - entry.at > PROXY_CACHE_MS) {
      entry = { at: now, value: load() };
      cachedPiProxy = entry;
    }
    resolved = await entry.value;
  }
  if (!resolved.HTTPS_PROXY) return {};
  const out: Record<string, string> = { ...resolved };
  if (enableEnvProxy) out.NODE_USE_ENV_PROXY = '1';
  if (!env.NO_PROXY && !env.no_proxy) out.NO_PROXY = DEFAULT_NO_PROXY;
  return out;
}

/** Resolve explicit Pi agent directory from native_config or env; returns null to keep Pi's default `~/.pi/agent`. */
export function piAgentDirectory(
  nativeConfig?: { kind: string; agent_dir?: string } | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const configured = nativeConfig?.kind === 'pi' ? nativeConfig.agent_dir?.trim() : undefined;
  if (configured) return path.resolve(configured);
  const fromEnv = env.PI_CODING_AGENT_DIR?.trim();
  return fromEnv ? path.resolve(fromEnv) : null;
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function findExecutableOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    return (await isExistingFile(name)) ? path.resolve(name) : null;
  }
  const pathEnv = env.PATH ?? env.Path ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT ?? '.CMD;.EXE;.BAT;.COM')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean)
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(
        dir,
        ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name,
      );
      if (await isExistingFile(candidate)) return candidate;
    }
  }
  return null;
}

function expandCmdDp0(raw: string, cmdDir: string): string {
  return path.resolve(raw.replace(/%~dp0|%dp0%/gi, cmdDir + path.sep));
}

async function parsePiLauncherCmd(
  cmdPath: string,
): Promise<{ nodePath: string; scriptPath: string } | null> {
  const cmdDir = path.dirname(path.resolve(cmdPath));
  let content: string;
  try {
    content = await fs.readFile(cmdPath, 'utf8');
  } catch {
    return null;
  }
  for (const line of content.split(/\r?\n/)) {
    const chainMatch = /"([^"]*(?:%~dp0|%dp0%)[^"]+\.(?:cmd|bat))"/i.exec(line);
    if (chainMatch) {
      const targetCmd = expandCmdDp0(chainMatch[1]!, cmdDir);
      if (targetCmd !== path.resolve(cmdPath) && (await isExistingFile(targetCmd))) {
        const nested = await parsePiLauncherCmd(targetCmd);
        if (nested) return nested;
      }
    }
    const scriptMatch = /"([^"]*(?:%~dp0|%dp0%)[^"]+\.(?:js|mjs|cjs))"/i.exec(line);
    if (scriptMatch) {
      const candidateScript = expandCmdDp0(scriptMatch[1]!, cmdDir);
      if (await isExistingFile(candidateScript)) {
        return { nodePath: process.execPath, scriptPath: candidateScript };
      }
    }
  }
  for (const rel of [
    path.join('node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'),
    path.join('node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'cli.js'),
    path.join('..', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'),
    path.join('..', '@mariozechner', 'pi-coding-agent', 'dist', 'cli.js'),
  ]) {
    const candidate = path.resolve(cmdDir, rel);
    if (await isExistingFile(candidate)) {
      return { nodePath: process.execPath, scriptPath: candidate };
    }
  }
  return null;
}

/**
 * Unwrap Windows `.cmd`/`.bat` wrappers and `.js`/`.mjs`/`.cjs` entrypoints
 * so Crossnode spawns Pi with `shell: false` safely on every platform.
 */
export async function resolvePiLaunchExecutable(
  executable: string,
  executableArgs: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): Promise<PiLaunchExecutable> {
  const baseArgs = [...executableArgs];
  const trimmed = executable.trim();
  if (!trimmed) {
    throw Object.assign(new Error('Pi executable path is required.'), {
      code: 'EXECUTABLE_REQUIRED',
    });
  }

  const found =
    process.platform === 'win32' || /\.(?:cmd|bat|cjs|js|mjs)$/i.test(trimmed)
      ? await findExecutableOnPath(trimmed, env)
      : null;
  const resolvedPath = found ?? trimmed;

  if (/\.(?:cmd|bat)$/i.test(resolvedPath)) {
    const parsed = await parsePiLauncherCmd(resolvedPath);
    if (parsed) {
      return {
        executable: parsed.nodePath,
        prefixArgs: [parsed.scriptPath],
        executableArgs: [parsed.scriptPath, ...baseArgs],
        scriptPath: parsed.scriptPath,
      };
    }
  }

  if (/\.(?:cjs|js|mjs)$/i.test(resolvedPath)) {
    const resolvedScript = path.resolve(resolvedPath);
    return {
      executable: process.execPath,
      prefixArgs: [resolvedScript],
      executableArgs: [resolvedScript, ...baseArgs],
      scriptPath: resolvedScript,
    };
  }

  let scriptPath: string | null = null;
  try {
    const real = await fs.realpath(resolvedPath);
    if (/\.(?:cjs|js|mjs)$/i.test(real)) scriptPath = real;
  } catch {
    /* Resolved from PATH on spawn. */
  }
  return {
    executable: resolvedPath,
    prefixArgs: [],
    executableArgs: baseArgs,
    scriptPath,
  };
}
