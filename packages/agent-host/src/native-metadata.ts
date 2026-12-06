import { z } from 'zod';
import { claudeNativeMetadataSchema } from './claude-metadata.ts';

const codexNativeMetadataSchema = z.object({
  source: z.literal('codex_thread_read'),
  native_session_id: z.string().min(1).max(200),
  title: z.object({ value: z.string().min(1).max(200), source: z.literal('provider') }).strict().optional(),
}).strict();

export const nativeMetadataSchema = z.discriminatedUnion('source', [
  claudeNativeMetadataSchema,
  codexNativeMetadataSchema,
]);
export type NativeMetadata = z.infer<typeof nativeMetadataSchema>;
export type CodexNativeMetadata = z.infer<typeof codexNativeMetadataSchema>;
