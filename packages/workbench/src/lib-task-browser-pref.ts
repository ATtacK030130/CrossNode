/** Pure right-hand task-browser preference parsing and Swarm dock restore policy. */

export type TaskBrowserTool =
  | 'overview'
  | 'terminal'
  | 'browser'
  | 'files'
  | 'changes'
  | 'side_questions'
  | 'swarm'
  | 'subagents'
  /** A plugin's panel. Never restored from the saved preference: the plugin may be gone. */
  | `plugin:${string}`;

export interface TaskBrowserPreference {
  open: boolean;
  selected: string;
  width: number;
  revealed: string[];
  tool: TaskBrowserTool;
  hasSavedTool: boolean;
  autoOpenSuppressed: boolean;
  /** True only when the user (or an explicit open action) explicitly picked `tool`, not auto-opened Overview. */
  manualTool: boolean;
}

export interface InitialTaskBrowserOptions {
  saved: TaskBrowserPreference;
  initiallyOpen: boolean;
  viewer: boolean;
  hasChangesScope: boolean;
}

export interface InitialTaskBrowserState {
  open: boolean;
  tool: TaskBrowserTool;
}

export interface OverviewAutoOpenOptions {
  viewer: boolean;
  initiallyOpen: boolean;
  canShowOverview: boolean;
  open: boolean;
  autoOpenSuppressed: boolean;
  overviewDefaultOpen: boolean;
  /** False until a brand-new conversation sends its first message; omitted means started. */
  started?: boolean;
}

export interface SwarmAutoRestoreOptions {
  viewer: boolean;
  initiallyOpen: boolean;
  swarmStatus: string | null | undefined;
  open: boolean;
  tool: TaskBrowserTool;
  autoOpenSuppressed: boolean;
  manualTool: boolean;
}

const VALID_TOOLS: ReadonlySet<string> = new Set<TaskBrowserTool>([
  'overview',
  'terminal',
  'browser',
  'files',
  'changes',
  'side_questions',
  'swarm',
  'subagents',
]);

const ACTIVE_SWARM_STATUSES: ReadonlySet<string> = new Set(['active', 'needs_attention']);

export function defaultTaskBrowserPreference(): TaskBrowserPreference {
  return {
    open: false,
    selected: '',
    width: 480,
    revealed: [],
    tool: 'browser',
    hasSavedTool: false,
    autoOpenSuppressed: false,
    manualTool: false,
  };
}

export function parseTaskBrowserPreference(raw: string | null | undefined): TaskBrowserPreference {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultTaskBrowserPreference();
    }
    const saved = parsed as Record<string, unknown>;
    const savedTool: TaskBrowserTool | null =
      typeof saved.tool === 'string' && VALID_TOOLS.has(saved.tool)
        ? (saved.tool as TaskBrowserTool)
        : null;
    return {
      open: saved.open === true,
      tool: savedTool ?? 'browser',
      hasSavedTool: savedTool !== null,
      autoOpenSuppressed: saved.autoOpenSuppressed === true,
      manualTool: saved.manualTool === true,
      selected: typeof saved.selected === 'string' ? saved.selected : '',
      width: Math.min(960, Math.max(320, Number(saved.width) || 480)),
      revealed: Array.isArray(saved.revealed)
        ? saved.revealed.filter((id: unknown): id is string => typeof id === 'string').slice(-100)
        : [],
    };
  } catch {
    return defaultTaskBrowserPreference();
  }
}

function savedPluginTool(raw: string | null | undefined): TaskBrowserTool | null {
  try {
    const tool: unknown = JSON.parse(raw ?? '{}')?.tool;
    return typeof tool === 'string' && tool.startsWith('plugin:') ? (tool as TaskBrowserTool) : null;
  } catch {
    return null;
  }
}

/** Plugin panels count here, unlike in the initial restore: some window is showing one now. */
const savedTool = (raw: string | null | undefined): TaskBrowserTool =>
  savedPluginTool(raw) ?? parseTaskBrowserPreference(raw).tool;

/**
 * The tool another window of the same conversation just picked, or `null` to keep this window on its
 * own. Width and other settings are saved in the same entry: with `before`, what it held until now,
 * a change to those moves no window.
 */
export function followedTaskBrowserTool(
  raw: string | null | undefined, viewer: boolean, before?: string | null,
): TaskBrowserTool | null {
  const tool = savedTool(raw);
  if (before !== undefined && savedTool(before) === tool) return null;
  return viewer && (tool === 'swarm' || tool === 'subagents' || tool.startsWith('plugin:')) ? null : tool;
}

/**
 * The tool a window writes back with its other settings. Other windows follow what is saved, so only
 * a pick belongs there. A window that shows nothing and never picked holds a mere fallback, and an
 * Overview that opened by itself (`auto`) is for its own window: both leave the saved tool alone.
 */
export function taskBrowserToolToSave(
  raw: string | null | undefined,
  tool: TaskBrowserTool,
  own: { changed: boolean; showing: boolean; auto: boolean },
): TaskBrowserTool {
  return own.auto || !(own.changed || own.showing) ? savedTool(raw) : tool;
}

export function isActiveSwarmStatus(status: string | null | undefined): boolean {
  return typeof status === 'string' && ACTIVE_SWARM_STATUSES.has(status);
}

/**
 * Compute initial dock open/tool state on mount.
 * - `initiallyOpen` always opens the Browser tab.
 * - Detached `viewer` always opens, mapping host-bound tabs (`overview`, `side_questions`, `swarm`, `subagents`) to `browser`.
 * - For normal conversations, an open Swarm or Browser panel restores immediately with zero flicker
 *   when switching back to that conversation; other saved tools (`terminal`, etc.) still do not
 *   auto-open solely from an old preference.
 */
export function resolveInitialTaskBrowserState(options: InitialTaskBrowserOptions): InitialTaskBrowserState {
  const { saved, initiallyOpen, viewer, hasChangesScope } = options;
  if (initiallyOpen) {
    return { open: true, tool: 'browser' };
  }
  if (viewer) {
    if (
      saved.tool === 'overview' ||
      saved.tool === 'side_questions' ||
      saved.tool === 'swarm' ||
      saved.tool === 'subagents' ||
      (saved.tool === 'changes' && !hasChangesScope)
    ) {
      return { open: true, tool: 'browser' };
    }
    return { open: true, tool: saved.tool };
  }
  if (saved.tool === 'swarm' || (saved.tool === 'browser' && saved.hasSavedTool)) {
    return { open: saved.open, tool: saved.tool };
  }
  const fallbackTool: TaskBrowserTool =
    saved.tool === 'overview' ||
    saved.tool === 'side_questions' ||
    saved.tool === 'subagents' ||
    (saved.tool === 'changes' && !hasChangesScope)
      ? 'browser'
      : saved.tool;
  return { open: false, tool: fallbackTool };
}

/**
 * Decide whether Overview should auto-open when the conversation's Overview host registers.
 * Never overrides an already-open dock (e.g., restored Swarm) or an explicit user collapse (`autoOpenSuppressed`).
 */
export function shouldAutoOpenOverview(options: OverviewAutoOpenOptions): boolean {
  return (
    !options.viewer &&
    !options.initiallyOpen &&
    options.canShowOverview &&
    !options.open &&
    !options.autoOpenSuppressed &&
    options.overviewDefaultOpen &&
    options.started !== false
  );
}

/**
 * Decide whether an active Swarm host arriving asynchronously should open/switch the dock to Swarm.
 * Respects manual collapse (`autoOpenSuppressed`) and explicit user selection of another tool (`manualTool`),
 * while seamlessly upgrading legacy/auto-opened Overview (`manualTool === false`) into the active Swarm panel.
 */
export function shouldAutoRestoreSwarmPanel(options: SwarmAutoRestoreOptions): boolean {
  if (options.viewer || options.initiallyOpen) return false;
  if (!isActiveSwarmStatus(options.swarmStatus)) return false;
  if (options.autoOpenSuppressed) return false;
  if (options.open && options.tool === 'swarm') return false;
  if (options.manualTool && options.tool !== 'swarm') return false;
  return true;
}
