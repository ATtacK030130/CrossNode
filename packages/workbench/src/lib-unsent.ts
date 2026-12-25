/**
 * Input that lives only in this page's memory, such as a half-answered question or an upload still
 * under way. Text in the main composer is saved as it is typed and needs no entry here.
 */
const sources: Array<() => boolean> = [];

export function keepsUnsent(source: () => boolean) { sources.push(source); }
/** Whether reloading the page now would lose something the user entered. */
export const hasUnsent = () => sources.some((source) => source());
