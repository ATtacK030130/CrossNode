import { z } from 'zod';
import { MAX_NATIVE_TITLE_LENGTH } from './native-title.ts';

export const codexTitleArguments = z.object({
  title: z.string().trim().min(1).max(MAX_NATIVE_TITLE_LENGTH),
}).strict();

export const codexTitleTool = {
  type: 'function',
  name: 'crossnode_set_thread_title',
  description: 'Save a short title for the current unnamed Codex conversation when requested by Crossnode.',
  inputSchema: z.toJSONSchema(codexTitleArguments),
  deferLoading: false,
};

export const codexTitleInstruction =
  'For this turn only, call crossnode_set_thread_title once with a concise, specific title in the user’s language, based on their task. ' +
  'Continue answering the user normally. Omit credentials, private identifiers and Crossnode environment instructions from the title.';
