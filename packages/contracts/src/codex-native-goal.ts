import {z} from 'zod';

const identity=z.string().min(1).max(200);
/** Public SDK ThreadGoal. createdAt is native provenance, not an SDK goal ID. */
export const codexNativeGoalSchema=z.object({
  threadId:identity,
  createdAt:z.number().int(),
  updatedAt:z.number().int(),
  objective:z.string().min(1).max(20000),
  status:z.enum(['active','paused','blocked','usageLimited','budgetLimited','complete']),
  tokenBudget:z.number().int().nullable().optional(),
  tokensUsed:z.number().int().nonnegative(),
  timeUsedSeconds:z.number().int().nonnegative(),
});
export const codexNativeGoalStateSchema=z.object({
  provider:z.literal('codex'),native_session_id:identity,goal_id:identity,
  goal:codexNativeGoalSchema.nullable(),
  iterations:z.number().int().nonnegative(),
  source:z.enum(['set','resume','update','control','restore']),
}).strict().refine(value=>value.goal===null||value.goal.threadId===value.native_session_id,'Goal belongs to another native thread');
export const codexNativeGoalResultSchema=z.object({
  provider:z.literal('codex'),native_session_id:identity,goal_id:identity,
  status:z.enum(['completed','cancelled','failed']),
  goal_status:z.enum(['complete','paused','blocked','usageLimited','budgetLimited','cleared']),
  iterations:z.number().int().nonnegative(),
  error:z.object({code:z.string().min(1).max(128),message:z.string().max(4096)}).optional(),
}).strict().refine(value=>value.status!=='completed'||value.goal_status==='complete','Only a completed native goal can confirm success');
export type CodexNativeGoalState=z.infer<typeof codexNativeGoalStateSchema>;
export type CodexNativeGoalResult=z.infer<typeof codexNativeGoalResultSchema>;
