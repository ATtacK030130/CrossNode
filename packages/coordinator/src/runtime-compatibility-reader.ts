import * as fs from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import { captureDshResumeEvidence, restoreLegacyDshResumeEvidence, dshResumeEvidenceSchema } from '../../agent-host/src/dsh-resume-compatibility.ts';
import type { DshResumeEvidence } from '../../agent-host/src/dsh-resume-compatibility.ts';
import type { AgentRuntimeSnapshot } from './agent-runtime.ts';
import type { Nodes } from './nodes.ts';
import {checkReaderCache, ReaderCacheMiss, runRemoteReader} from './remote-reader-cache.ts';
import { nodeRuntimeHash, remoteCommand } from './nodes.ts';
import type { ClientChannel } from 'ssh2';

export interface RuntimeResumeEvidence {
  current: DshResumeEvidence;
  previous: DshResumeEvidence | null;
}

/** Resolve only non-secret routing evidence on the actual Agent execution node. */
export async function readRuntimeResumeEvidence(
  current: AgentRuntimeSnapshot,
  previous: AgentRuntimeSnapshot | undefined,
  nodes: Nodes,
  signal?: AbortSignal,
): Promise<RuntimeResumeEvidence> {
  if (signal?.aborted) fail('CANCELLED', '续接检查已取消。');
  const saved = previous?.resume_compatibility?.dsh;
  if (current.node_id === 'local') {
    const evidence = await captureDshResumeEvidence(current, { signal });
    return { current: evidence, previous: saved ?? (previous ? await restoreLegacyDshResumeEvidence(previous, { signal }) : null) };
  }
  const node = nodes.config(current.node_id);
  const binding = nodeRuntimeHash(node);
  await nodes.ensureConnected(node.id, signal);
  const bundle = await readRemoteBundleText('crossnode-runtime-compatibility.mjs', new URL('../../../dist/remote/crossnode-runtime-compatibility.mjs', import.meta.url));
  const input = {
    current: {
      model: current.model,
      runtime: current.runtime,
      executable: current.executable,
      executable_args: current.executable_args,
    },
    previous:
      previous && !saved
        ? {
            model: previous.model,
            runtime: previous.runtime,
            executable: previous.executable,
            executable_args: previous.executable_args,
          }
        : undefined,
    execution_user: node.execution_user ?? node.username,
  };
  const execute = (program: string) => new Promise<RuntimeResumeEvidence>((resolve, reject) => {
    if (nodeRuntimeHash(nodes.config(node.id)) !== binding)
      fail('NODE_CONFIG_CHANGED','The execution node changed during the compatibility check.');
    const source = 'globalThis.__crossnodeResumeInput=' + JSON.stringify(input) + ';\n' + program;
    let channel: ClientChannel | undefined;
    let settled = false, output = '', bytes = 0;
    const decoder = new StringDecoder('utf8');
    const owned = new AbortController();
    const finish = (error?: unknown, value?: RuntimeResumeEvidence) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      owned.abort();
      if (error) { try { channel?.signal('TERM'); } catch {} }
      try { channel?.close(); } catch {}
      if (error) reject(error); else resolve(value!);
    };
    const cancel = () => finish(new CrossnodeError('CANCELLED', '续接检查已取消。'));
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) return cancel();
    void nodes.exec(node.id, remoteCommand(node, ['--input-type=module', '-']), { signal: owned.signal }).then(stream => {
      channel = stream;
      if (settled) { stream.close(); return; }
      stream.on('data', (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > 1024 * 1024) { finish(new CrossnodeError('RUNTIME_COMPATIBILITY_INVALID', '服务器返回的续接检查结果无效。')); return; }
        output += decoder.write(chunk);
      });
      stream.stderr.resume();
      stream.once('error', () => finish(new CrossnodeError('NODE_DISCONNECTED', '服务器连接中断，可连接后重试续接。')));
      stream.once('close', (code: number | null) => {
        if (settled) return;
        try {
          const response = JSON.parse(output + decoder.end());
          if (code === 0) checkReaderCache(response);
          if (response.error) {
            const known = ['NATIVE_CONFIG_CHANGED', 'NATIVE_CONFIG_UNAVAILABLE', 'NATIVE_CONFIG_UNPINNED',
              'NATIVE_PROVIDER_UNAVAILABLE', 'EXECUTION_USER_MISMATCH', 'AGENT_PROFILE_CHANGED'];
            throw new CrossnodeError(known.includes(response.error) ? response.error : 'RUNTIME_COMPATIBILITY_INVALID', '无法核实服务器上的会话配置，请检查后重试。');
          }
          if (code !== 0 || response.execution_user !== input.execution_user) throw new Error('identity');
          const value = { current: dshResumeEvidenceSchema.parse(response.current),
            previous: saved ?? (response.previous ? dshResumeEvidenceSchema.parse(response.previous) : null) };
          finish(undefined, value);
        } catch (error) { finish(error instanceof ReaderCacheMiss || error instanceof CrossnodeError ? error : new CrossnodeError('RUNTIME_COMPATIBILITY_INVALID', '服务器返回的续接检查结果无效。')); }
      });
      try { stream.end(source); } catch { finish(new CrossnodeError('NODE_DISCONNECTED', '服务器连接中断，可连接后重试续接。')); }
    }, error => finish(error));
  });
  return runRemoteReader(bundle,!!node.remote_root && node.remote_platform !== 'windows',signal,execute,async()=>bundle);
}
