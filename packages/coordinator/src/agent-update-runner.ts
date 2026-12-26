import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { resolveAgentExecutableUpdate } from '../../agent-host/src/agent-executable-update.ts';
import { DISCOVERY_ADAPTERS } from './agent-discovery-adapters.ts';
import {
  buildRegistryCheckPlan, buildUpdateCommandPlan, classifyLocalInstallation, classifyRemoteInstallation,
  compareSemver, extractSemver, fetchClaudeReleaseChannels, installationEntry, isBrokenProbe, isPackageOwner,
  normalizePathForKey, parseGrokLeaderList, publicRegistry, resolveCommandOnPath,
  resolveReinstallMeta, writeClaudeUpdateChannel,
} from './agent-updates-classify.ts';
import {
  fetchAntigravityReleaseChannels, fetchNpmDistTags, inspectGitSourceRepo, installMinimaxPrefixRelease,
  queryGrokReleaseChannels, readGrokConfiguredChannel, resolveGrokHome, updateGitSourceRepo,
  type ProviderCommandRunner,
} from './agent-updates-providers.ts';
import type {
  AgentUpdateBlocker, AgentUpdateChannel, InstallationClassification, RemoteCheckItemResult, RemoteInspectTarget,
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
  if (owner === 'source_checkout') {
    const pnpmHome = process.env.PNPM_HOME
      || (windows && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'pnpm') : path.join(home, '.local', 'share', 'pnpm'));
    if (pnpmHome) bins.push(pnpmHome);
  }
  if (item.classification.update_executable && path.isAbsolute(item.classification.update_executable)) {
    bins.push(path.dirname(item.classification.update_executable));
  }
  if (item.resolved_path && path.isAbsolute(item.resolved_path)) {
    bins.push(path.dirname(item.resolved_path));
  }
  // Avoid duplicate Path/PATH keys on Windows (spawn picks one by sort order).
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || strip.includes(key.toUpperCase())) delete env[key];
  }
  env.PATH = [...new Set([...bins, process.env.PATH, path.dirname(process.execPath)].filter(Boolean))].join(path.delimiter);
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
          output[key] = (output[key] + `${line}\n`).slice(-65536);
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
    configDir: target.config_dir ?? null, homeDir: home,
  }) : classifyRemoteInstallation(installationEntry(target.executable, args));
  return {
    installation_key: target.installation_key, resolved_path: resolved, classification,
    available: false, current_version: null, probe_reason: null, check_error: null,
    latest_version: null, update_available: null, dist_tag: classification.dist_tag, channel_versions: null,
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

function makeProviderRunner(baseEnv: NodeJS.ProcessEnv, stream = false): ProviderCommandRunner {
  return async (opts) => {
    const res = await run(
      { executable: opts.executable, args: opts.args, cwd: opts.cwd },
      opts.env ? { ...baseEnv, ...opts.env } : baseEnv,
      opts.timeoutMs,
      stream || Boolean(opts.onOutput),
    );
    return {
      exitCode: res.code,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: res.error === 'TIMEOUT',
      error: res.error ?? null,
    };
  };
}

async function latest(item: RemoteCheckItemResult) {
  const c = item.classification;
  const env = environment(item);
  const runner = makeProviderRunner(env, false);
  if (c.check_mode === 'npm_registry') {
    if (c.package_name) {
      const httpRes = await fetchNpmDistTags(c.package_name, { registry: c.registry, timeoutMs: 20000 });
      if (Object.keys(httpRes.channels).length) {
        item.channel_versions = httpRes.channels;
        const tag = item.dist_tag || 'latest';
        item.latest_version = httpRes.channels[tag] ?? httpRes.channels.latest ?? null;
        if (item.latest_version) item.dist_tag = httpRes.channels[tag] ? tag : 'latest';
      }
    }
    if (!item.latest_version) {
      const plan = buildRegistryCheckPlan(c);
      const result = plan && await run(plan, env, 20000);
      item.latest_version = result?.code === 0 ? extractSemver(result.stdout) : null;
      if (!item.latest_version) {
        // Never forward raw stderr: npm may include proxy URLs and credentials.
        const reason = result?.error ?? result?.stderr.match(/^npm (?:error|ERR!) code ([A-Z0-9_]+)$/m)?.[1]
          ?? (result?.code === 0 ? 'version not recognized' : `exit ${result?.code ?? 'unknown'}`);
        item.check_error = `Registry check failed (${reason}). Check the package manager, registry and proxy on this node.`;
      }
    }
  } else if (c.check_mode === 'grok_cli_json' && c.update_executable) {
    const grokHome = await resolveGrokHome(c.update_executable);
    const configured = await readGrokConfiguredChannel(grokHome);
    const res = await queryGrokReleaseChannels({
      executable: c.update_executable,
      grokHome,
      preferredChannel: item.dist_tag ?? configured,
      runCommand: runner,
      timeoutMs: 20000,
      baseEnv: env,
    });
    item.channel_versions = Object.keys(res.channels).length ? res.channels : null;
    item.dist_tag = res.activeChannel;
    item.latest_version = res.latestVersion;
    item.update_available = res.updateAvailable;
    if (!res.latestVersion && res.error) item.check_error = res.error;
  } else if (c.check_mode === 'claude_native_release') {
    const res = await fetchClaudeReleaseChannels();
    item.channel_versions = Object.keys(res.channels).length ? res.channels : null;
    const channel = item.dist_tag === 'stable' ? 'stable' : 'latest';
    item.dist_tag = channel;
    item.latest_version = res.channels[channel] ?? res.channels.latest ?? null;
    if (!item.latest_version && res.error) item.check_error = res.error;
  } else if (c.check_mode === 'antigravity_release') {
    const res = await fetchAntigravityReleaseChannels({ executablePath: item.resolved_path ?? c.update_executable });
    item.channel_versions = Object.keys(res.channels).length ? res.channels : null;
    item.dist_tag = 'stable';
    item.latest_version = res.channels.stable ?? res.channels.latest ?? null;
    if (!item.latest_version && res.error) item.check_error = res.error;
  } else if (c.check_mode === 'git_source' && c.install_dir) {
    const res = await inspectGitSourceRepo({ installDir: c.install_dir, runCommand: runner, timeoutMs: 20000 });
    item.source_branch = res.upstream ?? res.branch;
    item.source_commit = res.localCommit;
    item.source_remote_commit = res.remoteCommit;
    item.source_dirty = res.dirty;
    item.update_available = res.updateAvailable;
    if (res.error) item.check_error = res.error;
  }
  const comparison = compareSemver(item.current_version, item.latest_version);
  if (comparison !== null) item.update_available = comparison < 0;
}

async function update(request: RemoteUpdateTargetRequest): Promise<RemoteUpdateTargetResult> {
  const item = await inspect(request);
  const c = item.classification;
  let exact = request.exact_version;
  const targetChannel = request.target_channel ?? null;
  const explicitTarget = Boolean(request.exact_version || targetChannel);
  const receipt = (status: RemoteUpdateTargetResult['status'], message: string,
    code?: AgentUpdateBlocker['code']): RemoteUpdateTargetResult => ({
    status, message, from_version: item.current_version, to_version: item.current_version,
    target_version: exact, broken: false, blockers: code ? [{ code, message }] : [],
    resolved_path: item.resolved_path, classification: c, channel_versions: item.channel_versions ?? null,
    source_branch: item.source_branch ?? null, source_commit: item.source_commit ?? null,
    source_remote_commit: item.source_remote_commit ?? null, source_dirty: item.source_dirty ?? null,
  });
  const blocked = () => receipt('blocked', '未执行更新：安装位置或来源已变化，请重新检查该节点。', 'UNSUPPORTED_TARGET');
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
  const gitSource = c.owner === 'source_checkout' && (request.provider === 'dsh' || request.provider === 'zcode');
  if (!item.available && !(request.reinstall && (pkg || gitSource))) {
    return { ...receipt('failed', '未执行更新：无法确认当前安装版本，请重新检查该节点。'),
      broken: isBrokenProbe(item.probe_reason) };
  }
  const grok = c.check_mode === 'grok_cli_json';
  const claudeNative = request.provider === 'claude' && c.owner === 'native_self_updater';
  const minimaxPrefix = request.provider === 'minimax' && c.owner === 'npm_prefix';
  const grokHome = grok && c.update_executable ? await resolveGrokHome(c.update_executable) : null;
  let switchedChannel: AgentUpdateChannel | null = null;
  if (claudeNative && (targetChannel === 'stable' || targetChannel === 'latest')) {
    const previousChannel = c.dist_tag === 'stable' ? 'stable' : 'latest';
    try {
      await writeClaudeUpdateChannel(targetChannel, { configDir: request.config_dir ?? null, homeDir: home });
      c.dist_tag = targetChannel;
      item.dist_tag = targetChannel;
      if (previousChannel !== targetChannel) {
        switchedChannel = targetChannel;
        log(`已将 Claude 更新通道从 ${previousChannel} 切换为 ${targetChannel}。\n`);
      }
    } catch (error) {
      return receipt('failed', `切换 Claude 更新通道失败：${error instanceof Error ? error.message : '无法写入 settings.json'}。`);
    }
  }
  if (targetChannel && !claudeNative) {
    if (c.dist_tag !== targetChannel) switchedChannel = targetChannel;
    c.dist_tag = targetChannel;
    item.dist_tag = targetChannel;
  }
  if (gitSource && c.install_dir) {
    await latest(item);
    if (item.check_error && !request.reinstall) {
      return receipt('failed', item.check_error);
    }
    if (!request.reinstall && item.update_available === false) {
      return receipt('up_to_date', item.source_commit ? `源码仓库已是最新提交（${item.source_commit}）。` : `已是最新版本 ${item.current_version}。`);
    }
    const env = environment(item);
    const runner = makeProviderRunner(env, false);
    const gitRes = await updateGitSourceRepo({
      provider: request.provider as 'dsh' | 'zcode',
      installDir: c.install_dir,
      baseEnv: env,
      runCommand: runner,
      onLog: log,
    });
    if (gitRes.blockedDirty) {
      item.source_dirty = true;
      return receipt('blocked', gitRes.error ?? '源码仓库存在未提交改动，未执行自动更新。', 'SOURCE_DIRTY');
    }
    const after = await inspect({ ...request, executable: item.resolved_path });
    await probe(request, after);
    await latest(after);
    item.source_branch = after.source_branch;
    item.source_commit = after.source_commit;
    item.source_remote_commit = after.source_remote_commit;
    item.source_dirty = after.source_dirty;
    if (!gitRes.ok || !after.current_version) {
      return {
        ...receipt('failed', gitRes.error ?? '源码更新失败，请查看输出日志。'),
        to_version: after.current_version,
        broken: isBrokenProbe(after.probe_reason),
      };
    }
    const commitChanged = Boolean(gitRes.beforeCommit && gitRes.afterCommit && gitRes.beforeCommit !== gitRes.afterCommit);
    const changed = Boolean(commitChanged || after.current_version !== item.current_version || request.reinstall);
    const noteSuffix = gitRes.note ? `（${gitRes.note}）` : '';
    const okMessage = changed
      ? commitChanged
        ? `已更新源码至 ${gitRes.afterCommit ?? after.current_version}${noteSuffix}。`
        : `已重新构建源码（${gitRes.afterCommit ?? after.current_version}，v${after.current_version}）${noteSuffix}。`
      : `源码仓库已是最新（${gitRes.afterCommit ?? after.current_version}）。`;
    return {
      ...receipt(changed ? 'updated' : 'up_to_date', okMessage),
      to_version: after.current_version,
    };
  }
  if (claudeNative || grok || pkg || minimaxPrefix || c.check_mode === 'antigravity_release') {
    await latest(item);
    if (!exact) {
      if (targetChannel) {
        exact = item.channel_versions?.[targetChannel] ?? null;
        if (!exact && !grok && !(claudeNative && (targetChannel === 'stable' || targetChannel === 'latest'))) {
          return receipt('failed', `未在官方发布源查到 ${targetChannel} 通道版本，请直接指定版本号安装。`);
        }
      } else {
        exact = item.latest_version;
      }
      if (!exact && item.check_error && !claudeNative) return receipt('failed', `未执行更新：${item.check_error}`);
      if (!exact && item.update_available === false && !request.reinstall)
        return receipt('up_to_date', `已是最新版本 ${item.current_version}。`);
    }
  }
  const activeChannel = claudeNative ? (c.dist_tag === 'stable' ? 'stable' : 'latest') : item.dist_tag;
  const comparison = compareSemver(item.current_version, exact);
  if (!explicitTarget && (comparison === 1 || (comparison === 0 && !request.reinstall))) {
    const msg = claudeNative || grok
      ? comparison === 1
        ? `当前版本 ${item.current_version} 高于 ${activeChannel} 通道最新 ${exact}，已跳过。`
        : `当前 ${activeChannel} 通道已是最新（${item.current_version}）。`
      : comparison === 1
        ? `当前版本 ${item.current_version} 高于目标版本 ${exact}，已跳过。`
        : `已是最新版本 ${item.current_version}。`;
    return receipt('up_to_date', msg);
  }
  if (explicitTarget && exact && comparison === 0 && !request.reinstall && !(grok && switchedChannel)) {
    const msg = switchedChannel
      ? `已切换至 ${switchedChannel} 通道，当前已是 ${item.current_version}。`
      : `当前已是目标版本 ${item.current_version}。`;
    return receipt(switchedChannel ? 'updated' : 'up_to_date', msg);
  }
  if (minimaxPrefix && c.install_dir && c.package_name) {
    if (!exact) return receipt('failed', '未获取到 MiniMax 目标版本号，请重新检查该节点。');
    const mmRes = await installMinimaxPrefixRelease({
      installRoot: c.install_dir,
      targetVersion: exact,
      packageName: c.package_name,
      registry: c.registry,
      reinstall: request.reinstall,
      runCommand: makeProviderRunner(environment(item), true),
      onLog: log,
    });
    if (!mmRes.ok) return receipt('failed', mmRes.error ?? `MiniMax ${exact} 安装失败。`);
    if (mmRes.cliScriptPath) c.display_path = mmRes.cliScriptPath;
    const after = await inspect({ ...request, executable: item.resolved_path });
    await probe(request, after);
    const to = after.current_version ?? mmRes.verifiedVersion;
    if (!to || compareSemver(to, exact) !== 0) {
      return { ...receipt('failed', `更新后版本 ${to ?? '未知'} 与目标版本 ${exact} 不一致。`), to_version: to };
    }
    const status = to !== item.current_version || request.reinstall || !!switchedChannel ? 'updated' : 'up_to_date';
    return {
      ...receipt(status, status === 'updated' ? `已从 ${item.current_version} 升级到 ${to}。` : `已是目标版本 ${to}。`),
      to_version: to,
    };
  }
  const planExact = grok && !request.exact_version ? null : exact;
  const plan = buildUpdateCommandPlan({
    provider: request.provider, owner: c.owner, executable: item.resolved_path, updateExecutable: c.update_executable,
    packageName: c.package_name, installDir: c.install_dir, registry: c.registry,
    distTag: item.dist_tag ?? request.expected_dist_tag, targetChannel, exactVersion: planExact, reinstall: request.reinstall,
  });
  if (!plan) return blocked();
  const runEnv = environment(item, plan.stripEnvKeys);
  if (plan.extraEnv) Object.assign(runEnv, plan.extraEnv);
  if (grokHome && !runEnv.GROK_HOME) runEnv.GROK_HOME = grokHome;
  if (grok) {
    const leader = await run({ executable: plan.executable, args: ['leader', 'list'] }, runEnv, 20000);
    if (parseGrokLeaderList(leader.stdout, leader.stderr, leader.code).active)
      return receipt('blocked', '外部 Grok leader 正在运行，请先结束对应会话后再更新。', 'GROK_LEADER_ACTIVE');
  }
  log(`$ ${plan.displayCommand}\n`);
  const result = await run(plan, runEnv, 300000, true);
  // Pin verification to the original logical entry, not a second PATH lookup
  // which might find another installation after a failed package replacement.
  const after = await inspect({ ...request, executable: item.resolved_path });
  await probe(request, after);
  const to = after.current_version;
  const verified = (status: RemoteUpdateTargetResult['status'], message: string): RemoteUpdateTargetResult => ({
    ...receipt(status, message), to_version: to, broken: status !== 'uncertain' && isBrokenProbe(after.probe_reason),
    classification: after.classification.owner === 'unknown' ? c : after.classification,
    channel_versions: item.channel_versions ?? null,
  });
  if (result.error === 'TIMEOUT' || (result.code === null && !result.error) || (!to && !isBrokenProbe(after.probe_reason)))
    return verified('uncertain', '更新结果未确认，请重新检查当前版本后再试。');
  if (!to) return verified('failed', `更新后无法确认版本：${after.probe_reason}。`);
  if (result.code !== 0) return verified('failed', `更新命令失败（${result.error ?? result.code}），当前版本为 ${to}。`);
  if (explicitTarget && exact) {
    if (compareSemver(to, exact) !== 0) {
      return verified('failed', `更新后版本 ${to} 与目标版本 ${exact} 不一致，请检查安装位置。`);
    }
  } else if (compareSemver(to, exact) === -1 || compareSemver(to, item.current_version) === -1) {
    return verified('failed', `更新后版本 ${to} 低于预期，请检查安装位置。`);
  }
  if (item.current_version === to && !request.reinstall) {
    if (switchedChannel) return verified('updated', `已切换至 ${switchedChannel} 通道，当前版本为 ${to}。`);
    const msg = claudeNative ? `当前 ${activeChannel} 通道已是最新（${to}）。` : `已是最新版本 ${to}。`;
    return verified('up_to_date', msg);
  }
  const prefix = switchedChannel ? `已切换至 ${switchedChannel} 通道并` : '已';
  return verified('updated', item.current_version ? `${prefix}从 ${item.current_version} 更新到 ${to}。` : `${prefix}确认安装版本 ${to}。`);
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
