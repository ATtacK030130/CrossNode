import { z } from 'zod';

/** Selection intent only. A profile name does not describe its authority. */
export const codexPermissionSelectionSchema = z.discriminatedUnion('mode', [
  z.object({mode:z.literal('profile'),id:z.string().min(1)}).strict(),
  z.object({mode:z.literal('default')}).strict(),
]);
export type CodexPermissionSelection = z.infer<typeof codexPermissionSelectionSchema>;

/** Display-only metadata. Native `allowed` does not describe permission scope
 * and must never be converted into a Crossnode execution grant. */
export const codexPermissionProfileSchema = z.object({
  id: z.string(),
  description: z.string().optional(),
  allowed: z.boolean(),
}).strict();
export const codexPermissionProfilesSchema = z.object({
  status: z.enum(['available', 'unavailable']),
  profiles: z.array(codexPermissionProfileSchema),
  reason: z.enum([
    'NATIVE_PERMISSION_PROFILES_UNAVAILABLE',
    'NATIVE_PERMISSION_PROFILES_UNSUPPORTED',
    'NATIVE_PERMISSION_PROFILES_INVALID',
  ]).optional(),
}).strict();
export type CodexPermissionProfile = z.infer<typeof codexPermissionProfileSchema>;
export type CodexPermissionProfiles = z.infer<typeof codexPermissionProfilesSchema>;
