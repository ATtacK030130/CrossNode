import {
  antigravityForkInputSchema,
  materializeLocalAntigravityFork,
} from './antigravity-fork.ts';

function errorPayload(error: unknown) {
  const code =
    typeof (error as { code?: unknown } | null)?.code === 'string' &&
    (error as { code: string }).code.trim()
      ? (error as { code: string }).code.trim()
      : 'NATIVE_FORK_UNAVAILABLE';
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Could not materialize Antigravity session fork.';
  return { ok: false as const, code, message };
}

try {
  const flagIndex = process.argv.indexOf('--input-base64');
  if (flagIndex < 0 || !process.argv[flagIndex + 1]) {
    throw Object.assign(new Error('Missing --input-base64 payload.'), { code: 'INVALID_CONFIG' });
  }
  const parsed = antigravityForkInputSchema.parse(
    JSON.parse(Buffer.from(process.argv[flagIndex + 1]!, 'base64').toString('utf8')),
  );
  const result = await materializeLocalAntigravityFork(parsed);
  process.stdout.write(JSON.stringify({ ok: true, ...result }) + '\n');
} catch (error) {
  process.stdout.write(JSON.stringify(errorPayload(error)) + '\n');
  process.exitCode = 1;
}
