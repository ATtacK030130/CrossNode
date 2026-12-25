import { z } from 'zod';
import type { NativeSlashCommandCapability } from './native-controls.ts';

/**
 * Compliance-first Antigravity ACP slash-command policy.
 *
 * Only commands genuinely advertised by the installed official `agy acp` binary
 * via standard ACP `available_commands_update` are surfaced, and only strictly
 * interactive single-user commands are permitted. Host/TUI configuration,
 * credential, permission-bypass, unattended scheduling, and outer-loop commands
 * are intentionally excluded.
 */

const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,63}$/;
const SAFE_TEXT = /^[^\x00-\x1f\x7f]+$/;

export const antigravityAdvertisedCommandSchema = z
  .object({
    name: z.string().regex(COMMAND_NAME),
    description: z.string().min(1).max(300).regex(SAFE_TEXT),
    input_hint: z.string().min(1).max(200).regex(SAFE_TEXT).optional(),
  })
  .strict();

export type AntigravityAdvertisedCommand = z.infer<typeof antigravityAdvertisedCommandSchema>;

/** Interactive single-user workflow commands allowed when advertised by ACP. */
export const ANTIGRAVITY_ALLOWED_INTERACTIVE_WORKFLOW_COMMANDS = new Set<string>([
  'grill-me',
  'learn',
  'boost',
  'btw',
  'antigravity-guide',
]);

/**
 * Known Antigravity CLI/ACP slash commands that must not bypass Crossnode
 * controls via raw `session/prompt` text.
 *
 * - `goal`: native `agy /goal` stays sticky across `session/cancel` without an
 *   ACP clear RPC; Crossnode exposes `/goal` through its managed compatibility
 *   goal loop (`ConversationGoals`) instead.
 * - `compact`: must run through Crossnode's `control({ action: 'compact' })`.
 * - `schedule`/`teamwork`/`swarm`/`browser`/host/TUI commands: conflict with
 *   Crossnode's per-turn grant, `crossnode_only` tool bridge, or lifecycle bounds.
 */
export const ANTIGRAVITY_BLOCKED_SLASH_COMMANDS = new Set<string>([
  'goal',
  'compact',
  'schedule',
  'teamwork',
  'swarm',
  'browser',
  'codesearch',
  'cs',
  'search',
  'add-dir',
  'permissions',
  'config',
  'settings',
  'logout',
  'exit',
  'quit',
  'fork',
  'branch',
  'rewind',
  'undo',
  'hooks',
  'keybindings',
  'mcp',
  'plugin',
  'plugins',
  'remote-control',
  'resume',
  'switch',
  'conversation',
  'voice',
  'statusline',
  'tasks',
  'agents',
  'skills',
  'artifact',
  'changelog',
  'copy',
  'credits',
  'help',
  'open',
  'title',
  'maestri',
  'maestri-manager',
  'maestri-portal',
  'maestri-portal-devices',
  'maestri-routines',
  'maestri-workspace',
  'run-workflow',
]);

const LEADING_SLASH_COMMAND = /^\s*\/([A-Za-z0-9][A-Za-z0-9_:-]{0,63})(?:\s|$)/;

/**
 * Extract a leading slash command name (lowercased) from user prompt text.
 * Paths such as `/usr/bin/env` or `/api/v1/users` do not match because `/`
 * immediately follows the first segment instead of whitespace or end-of-string.
 */
export function extractAntigravitySlashCommand(prompt: string): string | null {
  const match = prompt.match(LEADING_SLASH_COMMAND);
  return match ? match[1].toLowerCase() : null;
}

export function isBlockedAntigravitySlashCommand(command: string): boolean {
  return ANTIGRAVITY_BLOCKED_SLASH_COMMANDS.has(command.toLowerCase());
}

const WORKFLOW_METADATA: Record<
  string,
  Pick<NativeSlashCommandCapability, 'accepts_argument' | 'requires_argument' | 'argument_hint'>
> = {
  'grill-me': { accepts_argument: true, argument_hint: '[task]' },
  learn: { accepts_argument: true, argument_hint: '[instruction]' },
  boost: { accepts_argument: true, argument_hint: '[task]' },
  btw: { accepts_argument: true, requires_argument: true, argument_hint: '<question>' },
  'antigravity-guide': { accepts_argument: true, argument_hint: '[topic]' },
};

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const cleanText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
};

/** Extract and validate official ACP `availableCommands` entries without inventing fields. */
export function extractAntigravityAvailableCommands(raw: unknown): AntigravityAdvertisedCommand[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AntigravityAdvertisedCommand[] = [];
  for (const entry of raw.slice(0, 100)) {
    if (!record(entry) || typeof entry.name !== 'string') continue;
    const rawName = entry.name.trim().replace(/^\/+/, '');
    if (!COMMAND_NAME.test(rawName)) continue;
    const key = rawName.toLowerCase();
    if (seen.has(key)) continue;
    const description = cleanText(entry.description, 300) ?? rawName;
    const inputHint = record(entry.input) ? cleanText(entry.input.hint, 200) : undefined;
    const parsed = antigravityAdvertisedCommandSchema.safeParse({
      name: rawName,
      description,
      ...(inputHint ? { input_hint: inputHint } : {}),
    });
    if (!parsed.success) continue;
    seen.add(key);
    out.push(parsed.data);
  }
  return out;
}

/**
 * Project advertised ACP commands into Crossnode control capabilities.
 * Never fabricates commands the installed `agy` binary did not advertise,
 * and never exposes raw native `/goal` or unsafe host/automation commands as
 * passthrough prompts.
 */
export function antigravitySlashCommandSupport(
  advertised: readonly AntigravityAdvertisedCommand[] | undefined,
): { compact: boolean; slash_commands: NativeSlashCommandCapability[] } {
  if (!advertised?.length) return { compact: false, slash_commands: [] };
  let compact = false;
  const slash_commands: NativeSlashCommandCapability[] = [];
  for (const command of advertised) {
    const lower = command.name.toLowerCase();
    if (lower === 'compact') {
      compact = true;
      continue;
    }
    if (!ANTIGRAVITY_ALLOWED_INTERACTIVE_WORKFLOW_COMMANDS.has(lower)) continue;
    const meta = WORKFLOW_METADATA[lower];
    const hint = command.input_hint ?? meta?.argument_hint;
    slash_commands.push({
      name: command.name,
      description: command.description,
      ...(hint ? { argument_hint: hint } : {}),
      accepts_argument: meta?.accepts_argument ?? Boolean(command.input_hint),
      ...(meta?.requires_argument ? { requires_argument: true } : {}),
    });
  }
  return { compact, slash_commands };
}

const CROSSNODE_CONTEXT_MARKERS = [
  '\n\n[Crossnode current-turn authorization]\n',
  '\n\n[Crossnode subagent policy]\n',
  '\n\n<crossnode_message_attachments>\n',
  '\n\n[Workstation-assigned extensions]\n',
  '\n\n[Crossnode project rules]\n',
  '\n\n[Crossnode persistent memory]\n',
] as const;

function firstCrossnodeContextMarker(prompt: string): number {
  let earliest = -1;
  for (const marker of CROSSNODE_CONTEXT_MARKERS) {
    const idx = prompt.indexOf(marker);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx;
  }
  return earliest;
}

/**
 * Keep whitelisted ACP slash commands clean in `prompt[0]` per ACP spec,
 * moving Crossnode's appended per-turn authorization, attachment, or extension
 * context into a separate text content block instead of contaminating the slash
 * command line.
 */
export function splitAntigravitySlashPrompt(
  prompt: string,
): Array<{ type: 'text'; text: string }> {
  const command = extractAntigravitySlashCommand(prompt);
  if (!command || !ANTIGRAVITY_ALLOWED_INTERACTIVE_WORKFLOW_COMMANDS.has(command)) {
    return [{ type: 'text', text: prompt }];
  }
  const markerIndex = firstCrossnodeContextMarker(prompt);
  if (markerIndex < 0) {
    return [{ type: 'text', text: prompt }];
  }
  const commandPart = prompt.slice(0, markerIndex).trimEnd();
  const contextPart = prompt.slice(markerIndex + 2);
  if (!commandPart || !contextPart.trim()) {
    return [{ type: 'text', text: prompt }];
  }
  return [
    { type: 'text', text: commandPart },
    { type: 'text', text: contextPart },
  ];
}
