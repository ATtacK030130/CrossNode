/** A transfer may take longer than its idle limit while bytes keep arriving.
 * The caller supplies the same cancellation signal for headers and body. */
export async function readToolHttpResponse(
  endpoint: string,
  options: {
    body: string;
    headers: Record<string, string>;
    signal?: AbortSignal;
    idleTimeoutMs?: number;
    maxResponseBytes?: number;
    onHeaders?: (response: Response) => void;
    onBytes?: (received: number, response: Response) => void;
  },
) {
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const progress = () => {
    if (timer) clearTimeout(timer);
    if (options.idleTimeoutMs !== undefined)
      timer = setTimeout(() => controller.abort(new Error('Tool response stopped making progress.')), options.idleTimeoutMs);
  };
  progress();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: options.headers, body: options.body,
      signal: controller.signal, redirect: 'error',
    });
    options.onHeaders?.(response);
    reader = response.body?.getReader();
    const chunks: Buffer[] = [];
    let received = 0;
    if (reader) while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      received += value.byteLength;
      if (options.maxResponseBytes !== undefined && received > options.maxResponseBytes)
        throw new RangeError('Tool response exceeded the negotiated chunk size.');
      progress();
      chunks.push(Buffer.from(value));
      options.onBytes?.(received, response);
    }
    return { response, bytes: Buffer.concat(chunks, received) };
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
    reader?.releaseLock();
  }
}
