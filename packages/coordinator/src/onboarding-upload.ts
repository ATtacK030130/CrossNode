import type { SFTPWrapper } from 'ssh2';

const CHUNK_BYTES = 32 * 1024;
const MAX_IN_FLIGHT = 32;
const IDLE_TIMEOUT_MS = 180000;

const uploadError = (code: string, message: string) => Object.assign(new Error(message), { code });

/**
 * Pipeline independent SFTP writes on one exclusive file handle. The window bounds
 * outstanding work (1 MiB), not bytes per second. Source buffers are not copied.
 * The caller owns the SFTP session; this operation closes only its file handle.
 */
export async function uploadRemoteBuffer(
  sftp: SFTPWrapper,
  filename: string,
  bytes: Buffer,
  mode: number,
  signal: AbortSignal,
  onAcknowledged?: (bytes: number, total: number) => void,
  options: { idleTimeoutMs?: number } = {},
): Promise<void> {
  signal.throwIfAborted();
  const idleMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  if (!Number.isFinite(idleMs) || idleMs <= 0) throw new Error('Invalid upload idle timeout.');
  return new Promise<void>((resolve, reject) => {
    let handle: Buffer | undefined;
    let settled = false, closeRequested = false, pumping = false;
    let nextOffset = 0, inFlight = 0, acknowledged = 0;
    let timer: ReturnType<typeof setTimeout>;

    const closeAfterFailure = () => {
      if (!handle || closeRequested) return;
      closeRequested = true;
      try { sftp.close(handle, () => {}); } catch { /* Transport already unavailable. */ }
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      sftp.removeListener('error', channelError);
      sftp.removeListener('close', channelClosed);
      sftp.removeListener('end', channelClosed);
      if (error) { closeAfterFailure(); reject(error); }
      else resolve();
    };
    const resetIdle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(uploadError('ONBOARDING_TIMEOUT', 'Runtime upload made no progress before its idle deadline.')), idleMs);
    };
    const abort = () => finish(uploadError('ONBOARDING_CANCELLED', 'Onboarding cancelled.'));
    const channelError = () => finish(uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload channel failed.'));
    const channelClosed = () => finish(uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload channel closed before completion.'));
    const report = () => {
      if (settled) return;
      try { onAcknowledged?.(acknowledged, bytes.length); }
      catch (error) { finish(error instanceof Error ? error : uploadError('REMOTE_UPLOAD_FAILED', 'Upload progress observer failed.')); }
    };
    const closeCompleted = () => {
      if (settled || closeRequested || !handle) return;
      closeRequested = true;
      try {
        sftp.close(handle, error => {
          if (settled) return;
          finish(error ? uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload close was not acknowledged.') : undefined);
        });
      } catch { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload handle could not be closed.')); }
    };
    const pump = () => {
      if (settled || pumping || !handle) return;
      pumping = true;
      while (!settled && inFlight < MAX_IN_FLIGHT && nextOffset < bytes.length) {
        const offset = nextOffset;
        const length = Math.min(CHUNK_BYTES, bytes.length - offset);
        nextOffset += length;
        inFlight++;
        let replied = false;
        try {
          sftp.write(handle, bytes, offset, length, offset, error => {
            if (replied) return;
            replied = true;
            inFlight--;
            if (settled) return;
            if (error) { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload write was rejected.')); return; }
            acknowledged += length;
            resetIdle();
            report();
            pump();
          });
        } catch { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Runtime upload write failed.')); }
      }
      pumping = false;
      if (!settled && nextOffset === bytes.length && inFlight === 0) closeCompleted();
    };

    signal.addEventListener('abort', abort, { once: true });
    sftp.on('error', channelError);
    sftp.on('close', channelClosed);
    sftp.on('end', channelClosed);
    resetIdle();
    if (signal.aborted) { abort(); return; }
    report();
    if (settled) return;
    try {
      sftp.open(filename, 'wx', { mode }, (error, opened) => {
        if (opened) handle = opened;
        if (settled) { closeAfterFailure(); return; }
        if (error || !opened) { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Could not exclusively open the runtime upload.')); return; }
        try {
          sftp.fstat(opened, (statError, attrs) => {
            if (settled) return;
            if (statError || !attrs || (attrs.mode & 0o170000) !== 0o100000 || attrs.size !== 0) {
              finish(uploadError('UNSAFE_REMOTE_PATH', 'Runtime upload requires a new regular file.'));
              return;
            }
            pump();
          });
        } catch { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Could not inspect the runtime upload handle.')); }
      });
    } catch { finish(uploadError('REMOTE_UPLOAD_FAILED', 'Could not open the runtime upload.')); }
  });
}
