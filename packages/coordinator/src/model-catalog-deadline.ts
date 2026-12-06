import { CrossnodeError } from '../../contracts/src/index.ts';

export const MODEL_CATALOG_TIMEOUT_MS = 45000;

/** Metadata reads must settle even if a dependency ignores cancellation. */
export function withModelCatalogDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs = MODEL_CATALOG_TIMEOUT_MS,
  parent?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (failed: boolean, error?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parent?.removeEventListener('abort', cancel);
      if (failed) {
        controller.abort(error);
        reject(error);
      } else resolve(value as T);
    };
    const cancel = () =>
      finish(true, new CrossnodeError('CANCELLED', 'Model catalog reading was cancelled.'));
    const timeout = () =>
      finish(true, new CrossnodeError('MODEL_CATALOG_TIMEOUT', 'Model catalog reading timed out.'));
    parent?.addEventListener('abort', cancel, { once: true });
    if (parent?.aborted) {
      cancel();
      return;
    }
    if (timeoutMs <= 0) {
      timeout();
      return;
    }
    timer = setTimeout(timeout, timeoutMs);
    void Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return work(controller.signal);
      })
      .then(
        (value) => finish(false, undefined, value),
        (error) => finish(true, error),
      );
  });
}
