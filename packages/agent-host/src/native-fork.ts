import { z } from 'zod';
import { createHash } from 'node:crypto';

const anchor = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
/** Execution-node anchors. Never accepted directly from an unverified UI/native transcript. */
export const nativeForkSchema = z.object({
  source_native_session_id: anchor,
  /** Optional execution-node working directory where the source native session was created (needed by providers whose fork RPC keys sessions by cwd). */
  source_cwd: z.string().min(1).max(1024).refine((value) => !/[\x00-\x1f\x7f]/.test(value)).optional(),
  /** By default cut before this user input; after retains its complete native turn. */
  boundary: z.literal('after').optional(),
  before_turn_id: anchor.optional(),
  before_message_id: anchor.optional(),
  before_event_sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  expected_prompt_sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(),
}).strict().refine(
  (value) => [value.before_turn_id, value.before_message_id, value.before_event_sequence,
    value.expected_prompt_sha256].filter((item) => item !== undefined).length === 1,
  { message: 'A fork must identify exactly one native message boundary.' },
);
export type NativeForkSpec = z.infer<typeof nativeForkSchema>;

export function promptSha256(text: string) {
  return 'sha256:' + createHash('sha256').update(text).digest('hex');
}

export function forkUnavailable(message = 'The installed Agent cannot fork this exact message safely.'): never {
  throw Object.assign(new Error(message), { code: 'NATIVE_FORK_UNAVAILABLE' });
}
