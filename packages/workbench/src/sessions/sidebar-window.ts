import { conversationPageSize as PAGE } from '../../bootstrap-contract.ts';

type Row = { id: string; created_at: string };

// conversations.list orders by created_at DESC, id DESC (including the cursor tie-break).
function before(a: Row, b: Row) {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id > b.id);
}

/** Refresh through the previous last visible row, even when new rows pushed it onto another page. */
export async function readSidebarWindow<T extends Row>(
  older: readonly T[],
  end: boolean,
  read: (limit: number, before?: string) => Promise<T[]>,
) {
  const last = older.at(-1);
  const items: T[] = [];
  // Stay within conversations.list's existing page size. A probe row preserves an exact end.
  const wanted = PAGE + older.length + Number(end);
  let cursor: T | undefined;
  let more: boolean;
  do {
    const limit = Math.min(200, Math.max(PAGE, wanted - items.length));
    const page = await read(limit, cursor?.id);
    // A Host that ignores "before" must not leave a refresh requesting the same page forever.
    if (cursor && page.length && !before(cursor, page[0])) {
      return { first: items.slice(0, PAGE), older: [...older], end };
    }
    items.push(...page);
    more = page.length === limit;
    cursor = page.at(-1);
  } while (more && cursor && last && before(cursor, last));
  if (end && more && last && cursor?.id === last.id) {
    // The old tail landed exactly on a full page (for example after an insertion).
    more = (await read(1, cursor.id)).length > 0;
  }

  // Don't silently expand by a full page on every insertion. Only the first PAGE rows
  // are shared with the folder cache. The remainder belongs to this expanded sidebar.
  const boundary = items.findIndex((item, i) => i >= PAGE && (!last || before(last, item)));
  return {
    first: items.slice(0, PAGE),
    older: items.slice(PAGE, boundary === -1 ? undefined : boundary),
    end: !more && boundary === -1,
  };
}
