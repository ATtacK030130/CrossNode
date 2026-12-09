import os from 'node:os';
import { z } from 'zod';
import { runtimeSettingsSchema } from './runtime-settings.ts';
import { captureDshResumeEvidence, restoreLegacyDshResumeEvidence } from './dsh-resume-compatibility.ts';
const globalInput = globalThis as typeof globalThis & { __crossnodeResumeInput?: unknown };
const snapshot = z.object({
  model: z.string().nullable().optional(),
  runtime: runtimeSettingsSchema,
  executable: z.string().optional(),
  executable_args: z.array(z.string()).optional(),
}).strict();
try {
  const input = z.object({ current: snapshot, previous: snapshot.optional(), execution_user: z.string() }).strict().parse(globalInput.__crossnodeResumeInput);
  delete globalInput.__crossnodeResumeInput;
  const user = os.userInfo().username;
  if (input.execution_user !== user) throw Object.assign(new Error(), { code: 'EXECUTION_USER_MISMATCH' });
  const current = await captureDshResumeEvidence(input.current);
  const previous = input.previous ? await restoreLegacyDshResumeEvidence(input.previous) : null;
  process.stdout.write(JSON.stringify({ current, previous, execution_user: user }) + '\n');
} catch (error) {
  const code = (error as { code?: string }).code;
  process.stdout.write(JSON.stringify({ error: code && /^[A-Z0-9_]+$/.test(code) ? code : 'RUNTIME_COMPATIBILITY_INVALID' }) + '\n');
  process.exitCode = 1;
}
