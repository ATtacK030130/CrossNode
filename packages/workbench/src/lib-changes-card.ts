export type ChangeDiffLine = {kind: 'file' | 'hunk' | 'add' | 'del' | 'context' | 'meta'; text: string; before: number | null; after: number | null};

/** Only unified hunk headers establish file line numbers. Edit fragments have none. */
export function changeDiffLines(diff: string, fragment = false): ChangeDiffLine[] {
  let before: number | null = null, after: number | null = null, inHunk = false;
  let beforeRemaining = 0, afterRemaining = 0;
  return diff.replace(/\n$/, '').split('\n').map(text => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      before = Number(hunk[1]); after = Number(hunk[3]);
      beforeRemaining = Number(hunk[2] ?? 1); afterRemaining = Number(hunk[4] ?? 1);
      inHunk = beforeRemaining > 0 || afterRemaining > 0;
      if (!inHunk) before = after = null;
      return {kind: 'hunk', text, before: null, after: null};
    }
    if (text.startsWith('diff ') || text.startsWith('Index:') || text.startsWith('===')) {
      before = after = null; inHunk = false;
      return {kind: 'file', text, before: null, after: null};
    }
    if (!inHunk && (text.startsWith('---') || text.startsWith('+++')))
      return {kind: 'file', text, before: null, after: null};
    if (text.startsWith('\\')) return {kind: 'meta', text, before: null, after: null};
    const kind = text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'context';
    const line: ChangeDiffLine = {kind, text, before: fragment || kind === 'add' ? null : before, after: fragment || kind === 'del' ? null : after};
    if (inHunk && kind !== 'add' && before !== null) { before++; beforeRemaining--; }
    if (inHunk && kind !== 'del' && after !== null) { after++; afterRemaining--; }
    if (inHunk && beforeRemaining <= 0 && afterRemaining <= 0) {
      inHunk = false; before = after = null;
    }
    return line;
  });
}

export function changePathParts(path: string) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return {directory: path.slice(0, separator + 1), name: path.slice(separator + 1) || path};
}

/** Reopening a file drawer must reuse an unconfirmed restore rather than create another write. */
export function pendingRestoreIntent<T extends {method: string; params: unknown}>(intents: readonly T[], projectId: string, operationId: string): T | undefined {
  return intents.find(intent => {
    if (intent.method !== 'tools.invoke') return false;
    const params = intent.params as {project_id?: string; request?: {tool?: string; arguments?: {operation_id?: string; idempotency_key?: string}}} | null;
    return params?.project_id === projectId && params.request?.tool === 'changes_restore' &&
      params.request.arguments?.operation_id === operationId && typeof params.request.arguments.idempotency_key === 'string';
  });
}
