import { z } from 'zod';

/** Connection tests may wait for slow native startup and remote inference. Null is unlimited. */
export const agentTestTimeoutSchema = z
  .number()
  .int()
  .min(1000)
  .max(1800000)
  .nullable()
  .default(300000);
