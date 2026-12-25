import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ClientChannel } from 'ssh2';
import { z } from 'zod';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import {
  antigravityForkResultSchema,
  materializeLocalAntigravityFork,
  type AntigravityForkInput,
  type AntigravityForkResult,
} from '../../agent-host/src/antigravity-fork.ts';
import { executionRuntimeRoot } from '../../agent-host/src/runtime-layout.ts';
import type { AgentProfileRecord } from './agent-profiles.ts';
import { previewAgentProfile } from './agent-runtime.ts';
import { providerSupportsPlatform } from './provider-capabilities.ts';
import type { Nodes } from './nodes.ts';
import { execRemoteNodeChannel, WINDOWS_LOGON_EXEC_FAILED_EXIT } from './windows-logon-exec.ts';

const remoteReplySchema = z.union([
  z
    .object({
      ok: z.literal(true),
      native_session_id: antigravityForkResultSchema.shape.native_session_id,
      runtime_directory: antigravityForkResultSchema.shape.runtime_directory,
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      code: z.string().min(1).max(128),
      message: z.string().min(1).max(2000),
    })
    .strict(),
]);

const LOGON_FALLBACK = Symbol('WINDOWS_LOGON_FALLBACK');
type RemoteForkReply = z.infer<typeof remoteReplySchema> | typeof LOGON_FALLBACK;

async function runRemoteAntigravityFork(
  nodeId: string,
  nodes: Nodes,
  payload: AntigravityForkInput,
  useWindowsLogon: boolean,
  signal?: AbortSignal,
): Promise<AntigravityForkResult> {
  const timeoutMs = payload.timeout_ms + 7000;
  const bundle = await readRemoteBundleText(
    'crossnode-antigravity-fork.mjs',
    new URL('../../../dist/remote/crossnode-antigravity-fork.mjs', import.meta.url),
  ).catch(() => null);
  if (!bundle || Buffer.byteLength(bundle) > 4 * 1024 * 1024) {
    fail(
      'NATIVE_FORK_UNAVAILABLE',
      'Antigravity fork runner bundle is unavailable. Run npm run build:remote and retry.',
    );
  }
  const nodeArgs = [
    '--input-type=module',
    '-',
    '--input-base64',
    Buffer.from(JSON.stringify(payload)).toString('base64'),
  ];

  const execute = (useWindowsLogon: boolean): Promise<RemoteForkReply> =>
    new Promise<RemoteForkReply>((resolve, reject) => {
      let channel: ClientChannel | undefined;
      let settled = false;
      let bytes = 0;
      let output = '';
      const owned = new AbortController();
      const decoder = new StringDecoder('utf8');
      const finish = (outcome: { ok: true; value: RemoteForkReply } | { ok: false; error: unknown }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        owned.abort();
        channel?.close();
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.error);
      };
      const onAbort = () =>
        finish({ ok: false, error: new CrossnodeError('CANCELLED', 'Antigravity fork was cancelled.') });
      const timer = setTimeout(
        () =>
          finish({
            ok: false,
            error: new CrossnodeError('TIMEOUT', 'Timed out while materializing remote Antigravity fork.'),
          }),
        timeoutMs,
      );
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      void execRemoteNodeChannel(nodes, nodeId, nodeArgs, {
        useWindowsLogon,
        signal: owned.signal,
      }).then(
        ({ channel: stream, usedWindowsLogon }) => {
          channel = stream;
          if (settled) {
            stream.close();
            return;
          }
          stream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 256 * 1024) {
              finish({
                ok: false,
                error: new CrossnodeError('NATIVE_FORK_UNAVAILABLE', 'Antigravity fork runner output exceeded limit.'),
              });
            } else {
              output += decoder.write(chunk);
            }
          });
          stream.stderr.resume();
          stream.once('error', () =>
            finish({
              ok: false,
              error: new CrossnodeError('NATIVE_FORK_UNAVAILABLE', 'Remote Antigravity fork channel failed.'),
            }),
          );
          stream.once('close', (code: number | null) => {
            const text = (output + decoder.end()).trim();
            if (usedWindowsLogon && code === WINDOWS_LOGON_EXEC_FAILED_EXIT && !text) {
              finish({ ok: true, value: LOGON_FALLBACK });
              return;
            }
            const lastLine = text
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .at(-1);
            if (!lastLine) {
              finish({
                ok: false,
                error: new CrossnodeError(
                  'NATIVE_FORK_UNAVAILABLE',
                  'Remote Antigravity fork exited without returning a result.',
                ),
              });
              return;
            }
            try {
              const parsed = remoteReplySchema.parse(JSON.parse(lastLine));
              finish({ ok: true, value: parsed });
            } catch {
              finish({
                ok: false,
                error: new CrossnodeError(
                  'NATIVE_FORK_UNAVAILABLE',
                  'Remote Antigravity fork returned an unreadable response.',
                ),
              });
            }
          });
          try {
            stream.end(bundle);
          } catch {
            finish({
              ok: false,
              error: new CrossnodeError('NATIVE_FORK_UNAVAILABLE', 'Could not send Antigravity fork runner.'),
            });
          }
        },
        (cause) =>
          finish({
            ok: false,
            error:
              cause instanceof CrossnodeError
                ? cause
                : new CrossnodeError(
                    signal?.aborted ? 'CANCELLED' : 'NATIVE_FORK_UNAVAILABLE',
                    cause instanceof Error && cause.message
                      ? cause.message
                      : 'Could not launch remote Antigravity fork runner.',
                  ),
          }),
      );
    });

  let reply = await execute(useWindowsLogon);
  if (reply === LOGON_FALLBACK) {
    reply = await execute(false);
  }
  if (reply === LOGON_FALLBACK) {
    fail('NATIVE_FORK_UNAVAILABLE', 'Remote Windows logon fallback did not return a fork result.');
  }
  if (!reply.ok) {
    throw new CrossnodeError(reply.code, reply.message);
  }
  return {
    native_session_id: reply.native_session_id,
    runtime_directory: reply.runtime_directory,
  };
}

/**
 * Eagerly materialize an Antigravity `session/fork` on either the local Windows host
 * or a remote Windows SSH node so subsequent turns on the parent conversation never
 * invalidate the newly branched child conversation.
 */
export async function materializeAntigravityFork(input: {
  profile: AgentProfileRecord;
  nodes: Nodes;
  host: Host;
  forkId: string;
  sourceConversationId?: string;
  sourceSessionId?: string;
  sourceNativeSessionId: string;
  residentFork?: (
    request: {
      conversationId: string;
      sourceSessionId: string;
      sourceNativeSessionId: string;
      forkCwd: string;
      nodeBinding: string | null;
      timeoutMs: number;
    },
    signal?: AbortSignal,
  ) => Promise<{ native_session_id: string } | null>;
  signal?: AbortSignal;
}): Promise<AntigravityForkResult> {
  const { profile, nodes, host, forkId, sourceConversationId, sourceSessionId, sourceNativeSessionId, residentFork, signal } = input;
  if (profile.provider !== 'antigravity') {
    fail('INVALID_CONFIG', 'Eager Antigravity fork requires an Antigravity profile.');
  }
  const preview = previewAgentProfile(profile, nodes);
  if (!preview.executable) {
    fail('EXECUTABLE_REQUIRED', 'Antigravity executable is not configured for this profile.');
  }
  const nativeConfig =
    profile.native_config?.kind === 'antigravity' ? profile.native_config : undefined;

  if (profile.node_id === 'local') {
    if (!providerSupportsPlatform('antigravity', process.platform)) {
      fail('AGENT_PLATFORM_UNSUPPORTED', 'This Agent is not supported on the selected runtime node platform.');
    }
    const runtimeDirectory = path.join(host.config.state_dir, 'agent-runs', 'fork-' + forkId);
    if (residentFork && sourceConversationId && sourceSessionId) {
      const fast = await residentFork(
        {
          conversationId: sourceConversationId,
          sourceSessionId,
          sourceNativeSessionId,
          forkCwd: runtimeDirectory,
          nodeBinding: null,
          timeoutMs: 25000,
        },
        signal,
      );
      if (fast) {
        return { native_session_id: fast.native_session_id, runtime_directory: runtimeDirectory };
      }
    }
    return await materializeLocalAntigravityFork(
      {
        executable: preview.executable,
        executable_args: preview.executable_args,
        runtime_directory: runtimeDirectory,
        source_native_session_id: sourceNativeSessionId,
        ...(nativeConfig ? { native_config: nativeConfig } : {}),
        environment_keys: profile.environment_keys,
        timeout_ms: 25000,
      },
      signal,
      { waitForClose: false },
    );
  }

  await nodes.ensureConnected(profile.node_id, signal);
  const node = nodes.config(profile.node_id);
  if (!providerSupportsPlatform('antigravity', node.remote_platform ?? 'linux')) {
    fail('AGENT_PLATFORM_UNSUPPORTED', 'This Agent is not supported on the selected runtime node platform.');
  }
  const runtimeRoot =
    node.remote_platform === 'windows' || path.posix.normalize(node.remote_root) !== node.remote_root
      ? node.remote_root
      : executionRuntimeRoot(node.remote_root, node.execution_user ?? node.username);
  const runtimeDirectory =
    runtimeRoot + '/fork-' + forkId + '-' + randomBytes(4).toString('hex');
  if (residentFork && sourceConversationId && sourceSessionId) {
    const fast = await residentFork(
      {
        conversationId: sourceConversationId,
        sourceSessionId,
        sourceNativeSessionId,
        forkCwd: runtimeDirectory,
        nodeBinding: preview.node_runtime_hash ?? null,
        timeoutMs: 25000,
      },
      signal,
    );
    if (fast) {
      return { native_session_id: fast.native_session_id, runtime_directory: runtimeDirectory };
    }
  }
  return await runRemoteAntigravityFork(
    profile.node_id,
    nodes,
    {
      executable: preview.executable,
      executable_args: preview.executable_args,
      runtime_directory: runtimeDirectory,
      source_native_session_id: sourceNativeSessionId,
      ...(nativeConfig ? { native_config: nativeConfig } : {}),
      environment_keys: profile.environment_keys,
      timeout_ms: 25000,
    },
    node.remote_platform === 'windows',
    signal,
  );
}
