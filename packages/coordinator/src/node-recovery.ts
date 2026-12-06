import { setTimeout as delay } from 'node:timers/promises';
import type { Nodes } from './nodes.ts';

const retryable = new Set([
  'SSH_TIMEOUT',
  'SSH_CONNECTION_REFUSED',
  'SSH_NETWORK_UNREACHABLE',
  'SSH_CONNECTION_RESET',
  'SSH_CONNECT_FAILED',
  'SERVICE_UNAVAILABLE',
]);

/** Restore task transports independently of bridge records and page visits. */
export async function recoverNodes(nodes: Nodes, signal: AbortSignal): Promise<void> {
  let remaining = nodes.list().map((node) => node.id);
  for (const backoff of [0, 2000, 10000]) {
    if (!remaining.length || signal.aborted) return;
    if (backoff) {
      try {
        await delay(backoff, undefined, { signal });
      } catch {
        return;
      }
    }
    const queue = remaining;
    remaining = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (next < queue.length && !signal.aborted) {
          const id = queue[next++];
          try {
            if (nodes.poolStatus(id).manually_stopped || nodes.live.has(id)) continue;
            const config = nodes.config(id);
            if (!config.private_key_file && !(await nodes.credentialStatus(id)).saved) continue;
            signal.throwIfAborted();
            await nodes.ensureConnected(id, signal);
          } catch (error) {
            // Authentication and host identity failures require an explicit user
            // action. Network failures get bounded retries after other nodes run.
            if (!signal.aborted && retryable.has(String((error as { code?: string })?.code)))
              remaining.push(id);
          }
        }
      }),
    );
  }
}
