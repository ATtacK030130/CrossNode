import { z } from 'zod';

export const ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
export const id = z.string().regex(ID_REGEX);

export const IDEMPOTENCY_KEY_HINT =
  '1-100 ASCII letters, digits, _ or - only (no dots or spaces), e.g. cmd_001.';

export const idempotencyKeySchema = z
  .string()
  .regex(ID_REGEX, IDEMPOTENCY_KEY_HINT)
  .describe(IDEMPOTENCY_KEY_HINT);
