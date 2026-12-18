import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { resolveAgentExecutableUpdate } from '../../agent-host/src/agent-executable-update.ts';
import { DISCOVERY_ADAPTERS } from './agent-discovery-adapters.ts';
import {
  buildRegistryCheckPlan, buildUpdateCommandPlan, classifyLocalInstallation, classifyRemoteInstallation,
  compareSemver, extractSemver, installationEntry, isBrokenProbe, isPackageOwner, normalizePathForKey,
  parseGrokLeaderList, parseGrokUpdateCheckJson, publicRegistry, resolveCommandOnPath, resolveReinstallMeta,
} from './agent-updates-classify.ts';
import type {
  AgentUpdateBlocker, InstallationClassification, RemoteCheckItemResult, RemoteInspectTarget,
  RemoteUpdateTargetRequest, RemoteUpdateTargetResult, UpdateCommandPlan,
} from './agent-updates-types.ts';

type Request = { action: 'check'; targets: RemoteInspectTarget[] }
  | { action: 'update'; request: RemoteUpdateTargetRequest };
type Command = Pick<UpdateCommandPlan, 'executable' | 'args' | 'cwd' | 'stripEnvKeys'>;
type Exit = { code: number | null; stdout: string; stderr: string; error?: string };
const windows = process.platform === 'win32';
const home = os.userInfo().homedir;
const emit = (frame: unknown) => process.stdout.write('__CROSSNODE_AGENT_UPDATE__ ' + JSON.stringify(frame) + '\n');
const log = (chunk: string) => emit({ type: 'log', chunk });

// runuser need not start a login shell. Prefer the selected installation's
// toolchain (including nvm/fnm), then the execution user's PATH and remote Node.
function environment(item: RemoteCheckItemResult, strip: string[] = []): NodeJS.ProcessEnv {
  const env = { ...process.env, HOME: home } as NodeJS.ProcessEnv;
  const { owner, install_dir: dir } = item.classification;
  const bins: string[] = [];
  if (dir && owner === 'npm_global') bins.push(windows ? dir : path.join(dir, 'bin'));
  if (dir && owner === 'pnpm_global') {
    env.PNPM_HOME = path.dirname(dir);
    bins.push(env.PNPM_HOME);
  }
  if (dir && owner === 'bun_global') {
    env.BUN_INSTALL = path.dirname(path.dirname(dir));
    bins.push(path.join(env.BUN_INSTALL, 'bin'));
  }
  if (item.resolved_path && /^node(?:js)?(?:\.exe)?$/i.test(path.basename(item.resolved_path)))
    bins.push(path.dirname(item.resolved_path));
  // Avoid duplicate Path/PATH keys on Windows (spawn picks one by sort order).
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || strip.includes(key.toUpperCase())) delete env[key];
  }
  env.PATH = [...bins, process.env.PATH, path.dirname(process.execPath)].filter(Boolean).join(path.delimiter);
  return env;
}

function run(command: Command, env: NodeJS.ProcessEnv, timeout: number, stream = false): Promise<Exit> {
  let { executable, args } = command;
  const batch = windows && /\.(cmd|bat)$/i.test(executable);
  if (batch) {
    const parts = [executable, ...args];
    // Only .cmd/.bat require cmd.exe. Keep paths containing spaces, '&' or
    // parentheses quoted; never allow an embedded quote or %VAR% expansion.
    if (parts.some(part => /["%\r\n]/.test(part)))
      return Promise.resolve({ code: null, stdout: '', stderr: '', error: 'UNSAFE_BATCH_ARGUMENT' });
    executable = process.env.ComSpec || 'cmd.exe';
    const line = parts.map(part => /[\s()&|<>^]/.test(part) ? `"${part}"` : part).join(' ');
    args = ['/d', '/v:off', '/s', '/c', `"${line}"`];
  }
  return new Promise<Exit>(resolve => {
    const child = spawn(executable, args, {
      env, cwd: command.cwd ?? home, windowsHide: true, windowsVerbatimArguments: batch,
      stdio: ['ignore', 'pipe', 'pipe'], timeout,
    });
    const output: Exit = { code: null, stdout: '', stderr: '' };
    for (const key of ['stdout', 'stderr'] as const) {
      if (stream) {
        createInterface({ input: child[key] }).on('line', line => {
          log(line.replace(/https?:\/\/\S+/gi, '[URL]')
            .replace(/(?:Bearer|token|password|secret|api[_-]?key)[=:\s]+\S+/gi, '[REDACTED]') + '\n');
        });
      } else {
        child[key].setEncoding('utf8').on('data', text => {
          if (output[key].length < 65536) output[key] += text;
        });
      }
    }
    child.once('error', error => { output.error = (error as NodeJS.ErrnoException).code ?? 'SPAWN_FAILED'; });
    child.once('close', code => {
      output.code = code;
      if (child.killed) output.error = 'TIMEOUT';
      resolve(output);
    });
  }).catch(() => ({ code: null, stdout: '', stderr: '', error: 'SPAWN_FAILED' }));
}

async function inspect(target: RemoteInspectTarget): Promise<RemoteCheckItemResult> {
  const { provider, executable_args: args } = target;
  const adapter = DISCOVERY_ADAPTERS.find(candidate => candidate.provider === provider);
  const entry = target.executable || adapter?.binaries[0];
  let resolved: string | null = null;
  if (adapter && entry && (path.isAbsolute(entry) || /^[\w.-]+$/.test(entry)) &&
      args.length <= 1 && args.every(arg => path.isAbsolute(arg) && /\.[cm]?js$/i.test(arg))) {
    const command = path.isAbsolute(entry) ? entry : await resolveCommandOnPath(entry, process.platform);
    if (command) resolved = (await resolveAgentExecutableUpdate({ provider, executable: command, executable_args: args })).executable;
  }
  const classification = resolved ? await classifyLocalInstallation({
    provider, executable: target.executable, resolvedPath: resolved, executableArgs: args,
  }) : classifyRemoteInstallation(installationEntry(target.executable, args));
  return {
    installation_key: target.installation_key, resolved_path: resolved, classification,
    available: false, current_version: null, probe_reason: null, check_error: null,
    latest_version: null, update_available: null, dist_tag: classification.dist_tag,
  };
}

async function probe(target: RemoteInspectTarget, item: RemoteCheckItemResult) {
  let executable = item.resolved_path;
  if (!executable) { item.probe_reason = 'EXECUTABLE_NOT_FOUND'; return; }
  const env = environment(item);
  if (target.provider === 'antigravity') env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  if (target.provider === 'claude') env.DISABLE_AUTOUPDATER = '1';
  if (target.provider === 'minimax') {
    env.MCODE_DISABLE_TELEMETRY = '1';
    env.DO_NOT_TRACK = '1';
  }
  let args = target.executable_args;
  // mcode's shim reads current on every invocation, including after replacement.
  if (item.classification.owner === 'npm_prefix' && item.classification.update_executable) {
    executable = item.classification.update_executable;
    args = [];
  } else if (/\.[cm]?js$/i.test(executable)) {
    args = [executable];
    executable = process.execPath;
  }
  const result = await run({ executable, args: [...args, '--version'] }, env, 12000);
  const version = result.code === 0 ? extractSemver(result.stdout) ?? extractSemver(result.stderr) : null;
  item.current_version = version;
  item.available = !!version;
  item.probe_reason = result.error === 'TIMEOUT' ? 'EXECUTABLE_CHECK_TIMEOUT'
    : result.error ?? (result.code !== 0 ? 'EXECUTABLE_CHECK_FAILED' : version ? null : 'VERSION_UNRECOGNIZED');
}

async function latest(item: RemoteCheckItemResult) {
  const c = item.classification;
  const env = environment(item);
  if (c.check_mode === 'npm_registry') {
    const plan = buildRegistryCheckPlan(c);
    const result = plan && await run(plan, env, 20000);
    item.latest_version = result?.code === 0 ? extractSemver(result.stdout) : null;
    if (!item.latest_version) {
      // Never forward raw stderr: npm may include proxy URLs and credentials.
      const reason = result?.error ?? result?.stderr.match(/^npm (?:error|ERR!) code ([A-Z0-9_]+)$/m)?.[1]
        ?? (result?.code === 0 ? 'version not recognized' : `exit ${result?.code ?? 'unknown'}`);
      item.check_error = `Registry check failed (${reason}). Check the package manager, registry and proxy on this node.`;
    }
  } else if (c.check_mode === 'grok_cli_json' && c.update_executable) {
    const executable = c.update_executable;
    const check = (flags: string[]) => run({ executable, args: ['update', '--check', '--json', ...flags] }, env, 20000);
    let result = await check([]);
    let info = parseGrokUpdateCheckJson(result.stdout || result.stderr);
    if (!info && /custom channel|no\s+channel/i.test(result.stdout + '\n' + result.stderr)) {
      result = await check(['--stable']);
      info = parseGrokUpdateCheckJson(result.stdout || result.stderr);
      if (info) item.dist_tag = 'stable';
    }
    if (!info || result.code !== 0) item.check_error = 'Grok update check did not return version information.';
    else {
      item.current_version ??= info.currentVersion;
      item.latest_version = info.latestVersion;
      item.update_available = info.updateAvailable;
    }
  }
  const comparison = compareSemver(item.current_version, item.latest_version);
  if (comparison !== null) item.update_available = comparison < 0;
}

async function update(request: RemoteUpdateTargetRequest): Promise<RemoteUpdateTargetResult> {
  const item = await inspect(request);
  const c = item.classification;
  let exact = request.exact_version;
  const receipt = (status: RemoteUpdateTargetResult['status'], message: string,
    code?: AgentUpdateBlocker['code']): RemoteUpdateTargetResult => ({
    status, message, from_version: item.current_version, to_version: item.current_version,
    target_version: exact, broken: false, blockers: code ? [{ code, message }] : [],
    resolved_path: item.resolved_path, classification: c,
  });
  const blocked = () => receipt('blocked', 'Not executed: installation changed or not self-managed. Check this node again.', 'UNSUPPORTED_TARGET');
  if (request.reinstall && c.owner === 'unknown' && item.resolved_path) {
    const meta = await resolveReinstallMeta(request.provider, c.display_path, {
      owner: request.expected_owner, package_name: request.expected_package_name, verified: true,
      install_dir: request.expected_install_dir, registry: publicRegistry(request.expected_registry), dist_tag: request.expected_dist_tag,
    });
    if (meta) Object.assign(c, { owner: meta.owner, package_name: meta.package_name, install_dir: meta.install_dir,
      registry: meta.registry, dist_tag: meta.dist_tag, capability: 'auto_update', check_mode: 'npm_registry' });
  }
  const differs = (expected: string | null, actual: string | null) =>
    normalizePathForKey(expected) !== normalizePathForKey(actual);
  if (c.capability !== 'auto_update' || c.owner !== request.expected_owner ||
      c.package_name !== request.expected_package_name || differs(request.expected_install_dir, c.install_dir) ||
      differs(request.expected_update_executable, c.update_executable) ||
      (c.owner === 'native_self_updater' && differs(c.update_executable, item.resolved_path))) return blocked();

  await probe(request, item);
  const pkg = isPackageOwner(c.owner);
  if (!item.available && !(request.reinstall && pkg)) {
    return { ...receipt('failed', 'Not executed: could not verify the installed version. Check this node again.'),
      broken: isBrokenProbe(item.probe_reason) };
  }
  const grok = c.check_mode === 'grok_cli_json';
  if (!exact && (pkg || grok)) {
    await latest(item);
    exact = item.latest_version;
    if (item.check_error) return receipt('failed', `Not executed: ${item.check_error}`);
    if (!exact && item.update_available === false && !request.reinstall)
      return receipt('up_to_date', 'The installed version is already current.');
  }
  const comparison = compareSemver(item.current_version, exact);
  if (comparison === 1 || (comparison === 0 && !request.reinstall))
    return receipt('up_to_date', 'The installed version is already current or newer.');
  const plan = buildUpdateCommandPlan({
    provider: request.provider, owner: c.owner, executable: item.resolved_path, updateExecutable: c.update_executable,
    packageName: c.package_name, installDir: c.install_dir, registry: c.registry,
    distTag: item.dist_tag ?? request.expected_dist_tag, exactVersion: exact, reinstall: request.reinstall,
  });
  if (!plan) return blocked();
  if (grok) {
    const leader = await run({ executable: plan.executable, args: ['leader', 'list'] }, environment(item), 20000);
    if (parseGrokLeaderList(leader.stdout, leader.stderr, leader.code).active)
      return receipt('blocked', 'Not executed: finish the running Grok leader and retry.', 'GROK_LEADER_ACTIVE');
  }
  log(`$ ${plan.displayCommand}\n`);
  const result = await run(plan, environment(item, plan.stripEnvKeys), 300000, true);
  // Pin verification to the original logical entry, not a second PATH lookup
  // which might find another installation after a failed package replacement.
  const after = await inspect({ ...request, executable: item.resolved_path });
  await probe(request, after);
  const to = after.current_version;
  const verified = (status: RemoteUpdateTargetResult['status'], message: string): RemoteUpdateTargetResult => ({
    ...receipt(status, message), to_version: to, broken: status !== 'uncertain' && isBrokenProbe(after.probe_reason),
    classification: after.classification.owner === 'unknown' ? c : after.classification,
  });
  if (result.error === 'TIMEOUT' || (result.code === null && !result.error) || (!to && !isBrokenProbe(after.probe_reason)))
    return verified('uncertain', 'Update not confirmed. Check the installed version before retrying.');
  if (!to) return verified('failed', `Version check after update failed: ${after.probe_reason}.`);
  if (result.code !== 0) return verified('failed', `Updater failed (${result.error ?? result.code}); installed version: ${to}.`);
  if (compareSemver(to, exact) === -1 || compareSemver(to, item.current_version) === -1)
    return verified('failed', `Installed version ${to} is lower than expected. Check this installation.`);
  if (item.current_version === to && !request.reinstall) return verified('up_to_date', `Already at ${to}.`);
  return verified('updated', `Verified installed version ${to}.`);
}

const bootstrap = globalThis as typeof globalThis & { __crossnodeAgentUpdateInput?: Request };
const input = bootstrap.__crossnodeAgentUpdateInput;
delete bootstrap.__crossnodeAgentUpdateInput;
emit({ type: 'hello', platform: process.platform });
if (input?.action === 'check') {
  const items: RemoteCheckItemResult[] = [];
  for (const target of input.targets) {
    const item = await inspect(target);
    await probe(target, item);
    await latest(item);
    item.check_error ??= item.probe_reason;
    items.push(item);
    log(`Checked ${target.provider}.\n`);
  }
  emit({ type: 'result', result: { ok: true, platform: process.platform, items } });
} else if (input?.action === 'update') {
  emit({ type: 'result', result: await update(input.request) });
}
