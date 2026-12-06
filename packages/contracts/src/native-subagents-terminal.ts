import type { NativeSubagentUpdate } from './native-subagents.ts';

/** Free of zod at runtime (type-only import) so the workbench can use it directly. */
export const subagentTerminal = (status: NativeSubagentUpdate['status']) =>
  ['completed', 'failed', 'cancelled', 'unknown'].includes(status);
