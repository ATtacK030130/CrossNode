/**
 * User-chosen order of project folders in the sidebar. Only ids are stored; projects the order
 * has never seen (newly opened ones) keep their incoming order after the known ones.
 */
export type DropPosition = 'before' | 'after';

export function orderProjects<T extends { id: string }>(projects: T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  const known = projects.filter((project) => rank.has(project.id));
  known.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...known, ...projects.filter((project) => !rank.has(project.id))];
}

/** Moves `dragged` next to `target`. Returns the input when nothing changes. */
export function moveProject(ids: readonly string[], dragged: string, target: string, position: DropPosition): string[] {
  if (dragged === target || !ids.includes(dragged)) return [...ids];
  const rest = ids.filter((id) => id !== dragged);
  const at = rest.indexOf(target);
  if (at < 0) return [...ids];
  rest.splice(position === 'after' ? at + 1 : at, 0, dragged);
  return rest;
}

/**
 * Insertion slot for a drag at `y`, given the vertical midpoints of the folder heads in order.
 * Anything above the first midpoint (the section head, the gap, the top half of the first
 * folder) is slot 0; anything below the last is the end. Returns null when the drop would not
 * move the dragged folder, so no line is shown.
 */
export function dropSlot(midpoints: readonly number[], y: number, draggedIndex: number): number | null {
  let slot = midpoints.findIndex((mid) => y < mid);
  if (slot < 0) slot = midpoints.length;
  return slot === draggedIndex || slot === draggedIndex + 1 ? null : slot;
}

/** Moves `dragged` into slot `slot` (0 = first, ids.length = last), slots counted before removal. */
export function moveToSlot(ids: readonly string[], dragged: string, slot: number): string[] {
  const from = ids.indexOf(dragged);
  if (from < 0) return [...ids];
  const rest = ids.filter((id) => id !== dragged);
  rest.splice(Math.max(0, Math.min(rest.length, slot > from ? slot - 1 : slot)), 0, dragged);
  return rest;
}

/** Scroll step for auto-scrolling while dragging near an edge: faster the closer to the edge. */
export function edgeScrollStep(y: number, top: number, bottom: number, edge = 48, max = 18): number {
  if (y < top + edge) return -Math.ceil((Math.min(edge, top + edge - y) / edge) * max);
  if (y > bottom - edge) return Math.ceil((Math.min(edge, y - (bottom - edge)) / edge) * max);
  return 0;
}

/** One step up (-1) or down (+1), for the menu and keyboard path. */
export function shiftProject(ids: readonly string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const target = ids[index + delta];
  if (index < 0 || target === undefined) return [...ids];
  return moveProject(ids, id, target, delta < 0 ? 'before' : 'after');
}
