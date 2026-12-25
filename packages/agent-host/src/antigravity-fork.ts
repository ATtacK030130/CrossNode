import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { createAntigravityRuntime } from './antigravity-runtime.ts';
import { agentEnvironment } from './runtime-settings.ts';

const safeNativeId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value), {
    message: 'Native session ID contains invalid control characters.',
  });

export const antigravityForkInputSchema = z
  .object({
    executable: z.string().min(1).max(2048),
    executable_args: z.array(z.string().max(1024)).max(16).default([]),
    runtime_directory: z.string().min(1).max(2048),
    source_native_session_id: safeNativeId,
    native_config: z
      .object({
        kind: z.literal('antigravity'),
        gemini_dir: z.string().min(1).max(2048).optional(),
        app_data_dir: z.string().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
    environment_keys: z.array(z.string().min(1).max(200)).max(64).default([]),
    timeout_ms: z.number().int().min(1000).max(120000).default(25000),
  })
  .strict();

export type AntigravityForkInput = z.infer<typeof antigravityForkInputSchema>;

export const antigravityForkResultSchema = z
  .object({
    native_session_id: safeNativeId,
    runtime_directory: z.string().min(1).max(2048),
  })
  .strict();

export type AntigravityForkResult = z.infer<typeof antigravityForkResultSchema>;

/**
 * Eagerly materialize an Antigravity ACP `session/fork` on the local host
 * without invoking model inference. The spawned ACP process is closed immediately
 * after confirming a distinct child `sessionId`; subsequent turns load it via `session/load`.
 */
export async function materializeLocalAntigravityFork(
  rawInput: AntigravityForkInput,
  signal?: AbortSignal,
  options?: { waitForClose?: boolean },
): Promise<AntigravityForkResult> {
  const input = antigravityForkInputSchema.parse(rawInput);
  signal?.throwIfAborted();
  let createdDir = false;
  try {
    await fs.lstat(input.runtime_directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await fs.mkdir(input.runtime_directory, { recursive: true, mode: 0o700 });
      createdDir = true;
    } else {
      throw error;
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, input.timeout_ms);

  let runtime: Awaited<ReturnType<typeof createAntigravityRuntime>> | undefined;
  let succeeded = false;
  try {
    runtime = await createAntigravityRuntime({
      executable: input.executable,
      executableArgs: input.executable_args,
      cwd: input.runtime_directory,
      mcpServers: [],
      env: agentEnvironment(input.environment_keys),
      ...(input.native_config ? { nativeConfig: input.native_config } : {}),
      fork: {
        source_native_session_id: input.source_native_session_id,
        boundary: 'after',
        before_message_id: 'eager-fork',
      },
      forkOnly: true,
      signal: controller.signal,
    });
    const childSessionId = runtime.sessionId;
    if (
      typeof childSessionId !== 'string' ||
      !childSessionId ||
      childSessionId === input.source_native_session_id
    ) {
      throw Object.assign(
        new Error('Antigravity did not confirm a distinct forked native session.'),
        { code: 'NATIVE_SESSION_MISMATCH' },
      );
    }
    succeeded = true;
    return antigravityForkResultSchema.parse({
      native_session_id: childSessionId,
      runtime_directory: input.runtime_directory,
    });
  } catch (cause) {
    if (timedOut) {
      throw Object.assign(
        new Error('Timed out while materializing Antigravity session fork.'),
        { code: 'TIMEOUT' },
      );
    }
    throw cause;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    if (succeeded && options?.waitForClose === false) {
      void runtime?.close().catch(() => {});
    } else {
      await runtime?.close().catch(() => {});
    }
    if (!succeeded && createdDir) {
      await fs.rm(input.runtime_directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}
