import { z } from 'zod';
import { nativeControlsSchema } from './native-controls.ts';

const dshControls = nativeControlsSchema.refine(value => !value.provider || value.provider === 'dsh',
  'DeepSeek control state cannot contain another provider.');

/** Last explicit Host intent, separate from the SDK's persisted command state. */
export const dshControlIntentSchema = z.object({
  mode: z.enum(['default', 'plan']),
  native_controls: dshControls.optional(),
  legacy_plan_permissions: z.boolean().optional(),
}).strict();
export type DshControlIntent = z.infer<typeof dshControlIntentSchema>;

/** Official goal projection; activation is an observation, never restart authority. */
const goalView = z.object({
  id: z.string().min(1), revision: z.number().int().nonnegative(),
  objective: z.string(), phase: z.enum(['active', 'paused', 'blocked', 'complete']),
  activation: z.enum(['armed', 'disarmed']), roundsStarted: z.number().int().nonnegative(),
  maxGoalRounds: z.number().int().positive(), createdAt: z.number(), updatedAt: z.number(),
  blockedReason: z.object({code:z.string(),message:z.string()}).optional(),
});

export const dshNativeControlStateSchema = z.object({
  provider: z.literal('dsh'), native_session_id: z.string().min(1).max(200),
  mode: z.enum(['default', 'plan']), native_controls: dshControls.optional(),
  legacy_plan_permissions: z.boolean().optional(),
  goal: goalView.nullable().optional(), source: z.enum(['command', 'restore', 'native']),
  command_id: z.string().min(1).optional(), intent: dshControlIntentSchema,
}).strict();
export type DshNativeControlState = z.infer<typeof dshNativeControlStateSchema>;
