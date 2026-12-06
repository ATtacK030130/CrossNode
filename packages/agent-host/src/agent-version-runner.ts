import path from 'node:path';
import { execFile } from 'node:child_process';
import { resolveAgentExecutableUpdate } from './agent-executable-update.ts';

// Keep this entry dependency-light: a settings version check must not transfer account/config code.
try {
  const encoded = process.argv[3] ?? '';
  if (process.argv[2] !== '--executable-base64' || !/^[A-Za-z0-9+/=]{1,24000}$/.test(encoded))
    throw new Error('Invalid version input.');
  const input = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  const absolute = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length <= 4096 &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    path.isAbsolute(value);
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !['provider', 'executable', 'executable_args'].includes(key),
    ) ||
    !['claude', 'codex', 'dsh', 'antigravity'].includes(input.provider) ||
    !absolute(input.executable) ||
    !Array.isArray(input.executable_args) ||
    input.executable_args.length > 1 ||
    input.executable_args.some((value: unknown) => !absolute(value) || !/\.[cm]?js$/i.test(value))
  )
    throw new Error('Invalid version input.');
  const selected = await resolveAgentExecutableUpdate(input);
  await new Promise<void>((resolve) => {
    execFile(
      selected.executable,
      [...input.executable_args, '--version'],
      {
        timeout: 10000,
        maxBuffer: 16384,
        windowsHide: true,
        encoding: 'utf8',
        ...(input.provider === 'antigravity'
          ? { env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } }
          : {}),
      },
      (error, stdout) => {
        const version = stdout?.match(
          /\bv?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][A-Za-z0-9.-]{1,60})?)\b/,
        )?.[1];
        if (!error && version) process.stdout.write(version + '\n');
        else process.exitCode = 1;
        resolve();
      },
    );
  });
} catch {
  // Do not echo arbitrary CLI output or invalid input, which could contain credentials.
  process.stderr.write('Agent version check failed.\n');
  process.exitCode = 1;
}
