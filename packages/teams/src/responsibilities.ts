import { z } from 'zod';

// Kept independent of the Host contracts to avoid a circular schema dependency.
export const responsibilityKindSchema = z.enum([
  'analysis',
  'design',
  'implementation',
  'review',
  'verification',
  'delivery',
  'coordination',
]);
export const responsibilitySchema = z
  .object({
    kind: responsibilityKindSchema,
    domain: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  })
  .strict();
export const responsibilitiesSchema = z
  .array(responsibilitySchema)
  .min(1)
  .max(12)
  .refine(
    (entries) =>
      new Set(entries.map((entry) => entry.kind + '/' + entry.domain)).size === entries.length,
    'Responsibilities must be unique within a job.',
  );
export type Responsibility = z.infer<typeof responsibilitySchema>;

export function legacyResponsibilityRole(entries: Responsibility[], fallback = 'reviewer') {
  if (entries.some((entry) => ['implementation', 'delivery'].includes(entry.kind)))
    return 'builder';
  if (entries.some((entry) => entry.kind === 'verification')) return 'tester';
  return entries.length ? 'reviewer' : fallback;
}
