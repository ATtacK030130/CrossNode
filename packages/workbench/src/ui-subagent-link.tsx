import { createContext, useMemo, useRef } from 'react';
import type { NativeSubagentRecord } from '../../contracts/src/native-subagents.ts';

/** Lets the operation row that launched a subagent open that subagent's own transcript. */
export interface SubagentLinks {
  has: (stepId: string) => boolean;
  open: (stepId: string) => void;
}

export const SubagentLinkContext = createContext<SubagentLinks | null>(null);

/** Changes identity only when a subagent appears, so status polling never re-renders the operation rows. */
export function useSubagentLinks(records: readonly NativeSubagentRecord[], onOpen: (record: NativeSubagentRecord) => void): SubagentLinks {
  const latest = useRef({ records, onOpen });
  latest.current = { records, onOpen };
  // The launching call's id is the native id, or an alias once the runtime has assigned its own.
  const ids = records.flatMap(item => [item.native_id, ...(item.aliases ?? [])]).join('\n');
  return useMemo(() => {
    const known = new Set(ids.split('\n').filter(Boolean));
    return {
      has: stepId => known.has(stepId),
      open: stepId => {
        const record = latest.current.records.find(item => item.native_id === stepId || item.aliases?.includes(stepId));
        if (record) latest.current.onOpen(record);
      },
    };
  }, [ids]);
}
