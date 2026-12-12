/** A completed session/prompt is a turn result, never a startup acknowledgement.
 * Select the restore method before submitting any user input. A method-not-found
 * response proves the peer did not perform the restore; timeouts and transport
 * loss do not. Keep the original session, working directory and tool bindings. */
export async function resumeAcpSession(
  capabilities: Record<string, unknown>,
  params: Record<string, unknown>,
  request: (method: 'session/resume' | 'session/load', params: Record<string, unknown>) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const session = capabilities.sessionCapabilities as {resume?:unknown} | undefined;
  const advertised = session?.resume;
  signal?.throwIfAborted();
  if (advertised && typeof advertised === 'object' && !Array.isArray(advertised)) {
    try {
      return await request('session/resume', params);
    } catch (error) {
      const code = error as {rpcCode?: unknown; code?: unknown} | null;
      if ((code?.rpcCode ?? code?.code) !== -32601 || capabilities.loadSession !== true) throw error;
      signal?.throwIfAborted();
    }
  }
  if (capabilities.loadSession !== true)
    throw Object.assign(new Error('The Agent did not advertise exact-session recovery.'),{code:'NATIVE_RESUME_UNAVAILABLE'});
  return request('session/load', params);
}
