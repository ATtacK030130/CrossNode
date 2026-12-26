import { StringDecoder } from 'node:string_decoder';
import type { ClientChannel } from 'ssh2';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import type {
  RemoteAgentUpdater, RemoteCheckNodeResult, RemoteInspectTarget,
  RemoteUpdateTargetRequest, RemoteUpdateTargetResult,
} from './agent-updates-types.ts';
import { publicRegistry } from './agent-updates-classify.ts';
import { remoteCommand, windowsFramedNodeStdinCommand, type Nodes } from './nodes.ts';
import { resolveRemoteProviderExecutable } from './provider-capabilities.ts';

type Request = { action: 'check'; targets: readonly RemoteInspectTarget[] }
  | { action: 'update'; request: RemoteUpdateTargetRequest };
type Result = RemoteCheckNodeResult | RemoteUpdateTargetResult;
const prefix = '__CROSSNODE_AGENT_UPDATE__ ';

// The caller may hold a full installation/profile. Only ship the selected entry
// and the identity to re-check; never a profile, environment or command plan.
function payload(node: ReturnType<Nodes['config']>, input: Request): Request {
  const target = (item: RemoteInspectTarget): RemoteInspectTarget => ({
    installation_key: item.installation_key,
    provider: item.provider,
    executable: item.executable ?? resolveRemoteProviderExecutable(item.provider, node) ?? null,
    executable_args: item.executable_args,
    ...(item.config_dir ? { config_dir: item.config_dir } : {}),
  });
  if (input.action === 'check') return { action: 'check', targets: input.targets.map(target) };
  const r = input.request;
  return { action: 'update', request: {
    ...target(r), expected_owner: r.expected_owner, expected_package_name: r.expected_package_name,
    expected_install_dir: r.expected_install_dir, expected_registry: publicRegistry(r.expected_registry),
    expected_dist_tag: r.expected_dist_tag, expected_update_executable: r.expected_update_executable,
    exact_version: r.exact_version, ...(r.target_channel ? { target_channel: r.target_channel } : {}),
    reinstall: r.reinstall,
  } };
}

function failure(input: Request, message: string, offline = false, dispatched = false): Result {
  if (input.action === 'check') return { ok: false, offline, error: message, items: [] };
  return {
    status: dispatched ? 'uncertain' : offline ? 'blocked' : 'failed',
    from_version: null, to_version: null, target_version: input.request.exact_version, broken: false,
    blockers: offline ? [{ code: 'NODE_OFFLINE', message }] : [], message,
  };
}

async function execute(
  nodes: Nodes, nodeId: string, input: Request, signal?: AbortSignal, onLog?: (chunk: string) => void,
): Promise<Result> {
  const offline = () => failure(input, '节点未连接，未执行。请重新连接节点后检查。', true);
  const cancelled = () => failure(input, '已取消，未向节点发送请求。');
  try { await nodes.ensureConnected(nodeId, signal); }
  catch { return signal?.aborted ? cancelled() : offline(); }
  if (signal?.aborted) return cancelled();
  const bundle = await readRemoteBundleText('crossnode-agent-update.mjs',
    new URL('../../../dist/remote/crossnode-agent-update.mjs', import.meta.url)).catch(() => null);
  if (!bundle) return failure(input, '未执行：缺少 Agent 更新组件。请重新构建远端组件或更新 Crossnode。');
  const node = nodes.config(nodeId);
  const source = `globalThis.__crossnodeAgentUpdateInput=${JSON.stringify(payload(node, input))};\n${bundle}`;
  const args = ['--input-type=module', '-'];
  const frame = node.remote_platform === 'windows'
    ? windowsFramedNodeStdinCommand(node, args, source)
    : { command: remoteCommand(node, args), payload: source };

  return new Promise<Result>((resolve) => {
    const owned = new AbortController();
    const decoder = new StringDecoder('utf8');
    let channel: ClientChannel | undefined;
    let done = false, dispatched = false, pending = '';
    // Allow a full registry/Grok check per target, and up to a 10 minute source
    // build/install plus both version probes for updates. Activity refreshes the deadline.
    const timer = setTimeout(() => interrupted(), input.action === 'check' ? 90_000 : 660_000);
    const finish = (result: Result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', interrupted);
      owned.abort();
      try { channel?.close(); } catch { /* Only release this SSH channel. */ }
      resolve(result);
    };
    const interrupted = () => {
      if (done) return;
      if (!dispatched) return finish(signal?.aborted ? cancelled() : offline());
      finish(failure(input, input.action === 'update'
        ? '未收到远端更新结果，可能已执行。请重新检查版本后再决定是否更新。'
        : '远端检查中断，请重新检查。', false, true));
    };
    const consume = (text: string) => {
      pending += text;
      let newline: number;
      while (!done && (newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (!line.startsWith(prefix)) continue;
        const event = JSON.parse(line.slice(prefix.length));
        timer.refresh();
        if (event.type === 'log' && typeof event.chunk === 'string') onLog?.(event.chunk);
        if (event.type !== 'result') continue;
        const result = event.result;
        if (input.action === 'check'
          ? typeof result?.ok === 'boolean' && Array.isArray(result.items)
          : ['updated', 'up_to_date', 'blocked', 'failed', 'uncertain'].includes(result?.status) && Array.isArray(result.blockers))
          finish(result);
        else interrupted();
      }
    };
    signal?.addEventListener('abort', interrupted, { once: true });
    if (signal?.aborted) return interrupted();
    // Single dispatch: once end(payload) starts, neither EOF, cancellation,
    // timeout nor an SSH transport error can prove that no write took place.
    void nodes.exec(nodeId, frame.command, { signal: owned.signal, on_disconnect: interrupted }).then(stream => {
      channel = stream;
      if (done) { stream.close(); return; }
      stream.stderr.resume();
      stream.once('error', interrupted);
      stream.on('data', (bytes: Buffer) => {
        if (done) return;
        try { consume(decoder.write(bytes)); } catch { interrupted(); }
      });
      stream.once('close', () => {
        if (done) return;
        try { consume(decoder.end() + '\n'); } catch { /* No valid receipt. */ }
        interrupted();
      });
      dispatched = true;
      stream.end(frame.payload);
    }).catch(interrupted);
  });
}

export function createRemoteAgentUpdater(nodes: Nodes): RemoteAgentUpdater {
  return {
    checkNode: (nodeId, targets, signal) =>
      execute(nodes, nodeId, { action: 'check', targets }, signal) as Promise<RemoteCheckNodeResult>,
    updateTarget: (nodeId, request, hooks) =>
      execute(nodes, nodeId, { action: 'update', request }, hooks?.signal, hooks?.onLog) as Promise<RemoteUpdateTargetResult>,
  };
}
