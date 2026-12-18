import { z } from 'zod';
import { agentToolSchemas, toolNames } from '../../contracts/src/index.ts';
import { sharedToolDescriptions } from '../../mcp-bridge/src/content.ts';
import type {
  DashboardContextBreakdown,
  DashboardContextCategory,
  DashboardUpdate,
} from '../../contracts/src/dashboard.ts';

/**
 * CJK-aware lightweight token estimator for Crossnode-injected prompt/schema overhead.
 * CJK ideographs/kana/hangul average ~1.5 chars/token; Latin/code averages ~3.8 chars/token.
 */
export function estimateTokensForText(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.round(cjk / 1.5 + other / 3.8));
}

export interface ContextBreakdownToolItem {
  server: string;
  name: string;
  tokens: number;
  deferred?: boolean;
}

export interface ContextBreakdownMemoryItem {
  path: string;
  tokens: number;
}

export type ContextMessageBreakdown = NonNullable<
  NonNullable<DashboardContextBreakdown['details']>['message_breakdown']
>;

export interface ContextBreakdownHints {
  system_prompt_tokens?: number;
  system_tools_tokens?: number;
  mcp_tools?: ContextBreakdownToolItem[];
  mcp_instructions_tokens?: number;
  skills?: { total: number; included: number; tokens: number };
  memory_files?: ContextBreakdownMemoryItem[];
  messages_tokens?: number;
  message_breakdown?: ContextMessageBreakdown;
  basis?: 'parsed' | 'estimated';
  preserve_unattributed?: boolean;
}

export interface ContextBreakdownHintsQuery {
  projectId: string;
  conversationId: string | null;
  sessionId: string | null;
  agentProfileId: string | null;
  provider: DashboardUpdate['provider'];
}

export interface ContextBreakdownEstimateInput extends ContextBreakdownHints {
  provider: DashboardUpdate['provider'];
  used_tokens: number;
  window_tokens: number | null;
}

/** Provider baseline overhead estimates (in tokens) when native breakdown is unavailable. */
export const PROVIDER_DEFAULT_SYSTEM_PROMPT_TOKENS: Record<DashboardUpdate['provider'], number> = {
  claude: 3600,
  codex: 3200,
  antigravity: 4200,
  dsh: 2600,
  minimax: 2400,
  grok: 2600,
  zcode: 2600,
  pi: 2400,
};

export const PROVIDER_DEFAULT_CORE_MCP_TOKENS: Record<DashboardUpdate['provider'], number> = {
  claude: 4800,
  codex: 4600,
  antigravity: 5400,
  dsh: 4400,
  minimax: 4400,
  grok: 4400,
  zcode: 4400,
  pi: 4400,
};

const INTERNAL_ONLY_TOOLS = new Set([
  'agent_native_approval',
  'agent_user_input',
  'agent_user_input_cancel',
]);

let cachedCoreTools: Map<string, ContextBreakdownToolItem[]> | null = null;

/**
 * Estimates actual Crossnode built-in tool schema token footprints from the real
 * tool definitions shipped to the provider (cached per provider).
 */
export function buildCrossnodeCoreToolItems(
  provider: DashboardUpdate['provider'],
): ContextBreakdownToolItem[] {
  if (!cachedCoreTools) cachedCoreTools = new Map();
  const existing = cachedCoreTools.get(provider);
  if (existing) return existing.map((item) => ({ ...item }));

  const items: ContextBreakdownToolItem[] = [];
  for (const name of toolNames) {
    if (INTERNAL_ONLY_TOOLS.has(name)) continue;
    try {
      const schema = z.toJSONSchema(agentToolSchemas[name]);
      const description =
        sharedToolDescriptions[name] ??
        `Execute ${name} on the authorized Crossnode workspace. Preserve hashes and idempotency keys.`;
      const serialized = JSON.stringify({
        name: provider === 'codex' ? `crossnode_${name}` : name,
        description,
        inputSchema: schema,
      });
      items.push({
        server: 'crossnode',
        name,
        tokens: Math.max(1, estimateTokensForText(serialized)),
      });
    } catch {
      /* Ignore non-serializable tool schemas. */
    }
  }
  items.sort((a, b) => b.tokens - a.tokens);
  cachedCoreTools.set(provider, items);
  return items.map((item) => ({ ...item }));
}

const safeNonNegInt = (value: number | undefined, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : fallback;

function scaleMessageBreakdown(
  mb: ContextMessageBreakdown,
  targetTotal: number,
): ContextMessageBreakdown {
  const keys = [
    'user_tokens',
    'assistant_tokens',
    'tool_call_tokens',
    'tool_result_tokens',
    'attachment_tokens',
  ] as const;
  const rawTotal = keys.reduce((sum, key) => sum + safeNonNegInt(mb[key], 0), 0);
  if (rawTotal <= 0 || targetTotal <= 0) {
    return {
      user_tokens: 0,
      assistant_tokens: 0,
      tool_call_tokens: 0,
      tool_result_tokens: 0,
      attachment_tokens: 0,
    };
  }
  if (rawTotal === targetTotal) {
    return {
      user_tokens: safeNonNegInt(mb.user_tokens, 0),
      assistant_tokens: safeNonNegInt(mb.assistant_tokens, 0),
      tool_call_tokens: safeNonNegInt(mb.tool_call_tokens, 0),
      tool_result_tokens: safeNonNegInt(mb.tool_result_tokens, 0),
      attachment_tokens: safeNonNegInt(mb.attachment_tokens, 0),
    };
  }
  const scale = targetTotal / rawTotal;
  const nonZeroKeys = keys.filter((key) => safeNonNegInt(mb[key], 0) > 0);
  const out: ContextMessageBreakdown = {
    user_tokens: 0,
    assistant_tokens: 0,
    tool_call_tokens: 0,
    tool_result_tokens: 0,
    attachment_tokens: 0,
  };
  let allocated = 0;
  nonZeroKeys.forEach((key, idx) => {
    const val =
      idx === nonZeroKeys.length - 1
        ? Math.max(0, targetTotal - allocated)
        : Math.max(0, Math.floor(safeNonNegInt(mb[key], 0) * scale));
    allocated += val;
    out[key] = val;
  });
  return out;
}

/**
 * Produces an honest, total-calibrated context breakdown for providers without native
 * per-category telemetry (Codex, Antigravity, DSH, MiniMax, Grok, ZCode, Pi, and Claude
 * before its first native summary).
 *
 * Guarantees:
 * - Sum of all `kind === 'used'` categories equals `Math.round(used_tokens)` exactly.
 * - `free` equals `Math.max(0, window_tokens - used_tokens)` when window is known.
 * - Deferred schemas are reported separately (`kind === 'deferred'`) outside window totals.
 * - When explicit parsed message counts are supplied, any positive unattributed remainder is
 *   surfaced honestly as `other` instead of inflating messages or tools.
 */
export function computeContextBreakdown(
  input: ContextBreakdownEstimateInput,
): DashboardContextBreakdown {
  const totalUsed = safeNonNegInt(input.used_tokens, 0);
  const windowTokens =
    input.window_tokens !== null && Number.isFinite(input.window_tokens) && input.window_tokens > 0
      ? Math.round(input.window_tokens)
      : null;

  const defaultSystemPrompt = PROVIDER_DEFAULT_SYSTEM_PROMPT_TOKENS[input.provider] ?? 2600;
  const defaultCoreMcp = PROVIDER_DEFAULT_CORE_MCP_TOKENS[input.provider] ?? 4400;

  const rawSystemPrompt = safeNonNegInt(input.system_prompt_tokens, defaultSystemPrompt);
  const rawSystemTools = safeNonNegInt(input.system_tools_tokens, 0);
  const rawMcpInstructions = safeNonNegInt(input.mcp_instructions_tokens, 0);

  const mcpTools = input.mcp_tools ?? [];
  const loadedMcpTools = mcpTools.filter((item) => !item.deferred);
  const deferredMcpTools = mcpTools.filter((item) => item.deferred);
  const rawMcpLoaded =
    loadedMcpTools.length > 0
      ? loadedMcpTools.reduce((sum, item) => sum + safeNonNegInt(item.tokens, 0), 0)
      : input.mcp_tools !== undefined
        ? 0
        : defaultCoreMcp;
  const rawMcpDeferred = deferredMcpTools.reduce(
    (sum, item) => sum + safeNonNegInt(item.tokens, 0),
    0,
  );

  const rawSkills = safeNonNegInt(input.skills?.tokens, 0);
  const memoryFiles = input.memory_files ?? [];
  const rawMemory = memoryFiles.reduce((sum, item) => sum + safeNonNegInt(item.tokens, 0), 0);

  const mb = input.message_breakdown;
  const mbSum = mb
    ? safeNonNegInt(mb.user_tokens, 0) +
      safeNonNegInt(mb.assistant_tokens, 0) +
      safeNonNegInt(mb.tool_call_tokens, 0) +
      safeNonNegInt(mb.tool_result_tokens, 0) +
      safeNonNegInt(mb.attachment_tokens, 0)
    : 0;
  const hasExplicitMessages =
    input.messages_tokens !== undefined || mb !== undefined || input.preserve_unattributed === true;
  const rawMessages = hasExplicitMessages
    ? safeNonNegInt(input.messages_tokens, mbSum)
    : 0;

  const fixedCandidates: Array<{ id: DashboardContextCategory['id']; raw: number }> = [
    { id: 'system_prompt', raw: rawSystemPrompt },
    { id: 'system_tools', raw: rawSystemTools },
    { id: 'mcp_tools', raw: rawMcpLoaded },
    { id: 'mcp_instructions', raw: rawMcpInstructions },
    { id: 'skills', raw: rawSkills },
    { id: 'memory', raw: rawMemory },
  ];
  const fixedEntries = fixedCandidates.filter((entry) => entry.raw > 0);
  const fixedSum = fixedEntries.reduce((sum, entry) => sum + entry.raw, 0);
  const categories: DashboardContextCategory[] = [];
  let finalMessagesTokens = 0;

  if (totalUsed === 0) {
    // Nothing used yet; only emit free + deferred if available.
  } else if (hasExplicitMessages) {
    const knownEntries =
      rawMessages > 0
        ? [{ id: 'messages' as const, raw: rawMessages }, ...fixedEntries]
        : [...fixedEntries];
    const knownSum = knownEntries.reduce((sum, entry) => sum + entry.raw, 0);
    if (knownSum <= totalUsed) {
      for (const entry of knownEntries) {
        categories.push({ id: entry.id, tokens: entry.raw, kind: 'used', quality: 'estimated' });
        if (entry.id === 'messages') finalMessagesTokens = entry.raw;
      }
      const unattributed = totalUsed - knownSum;
      if (unattributed > 0) {
        categories.push({ id: 'other', tokens: unattributed, kind: 'used', quality: 'estimated' });
      }
    } else {
      const scale = totalUsed / knownSum;
      let allocated = 0;
      const scaled = knownEntries.map((entry, idx) => {
        const tokens =
          idx === knownEntries.length - 1
            ? Math.max(0, totalUsed - allocated)
            : Math.max(0, Math.floor(entry.raw * scale));
        allocated += tokens;
        return { id: entry.id, tokens };
      });
      for (const entry of scaled) {
        if (entry.tokens > 0) {
          categories.push({ id: entry.id, tokens: entry.tokens, kind: 'used', quality: 'estimated' });
          if (entry.id === 'messages') finalMessagesTokens = entry.tokens;
        }
      }
    }
  } else if (fixedSum <= totalUsed) {
    const messagesTokens = totalUsed - fixedSum;
    if (messagesTokens > 0) {
      categories.push({ id: 'messages', tokens: messagesTokens, kind: 'used', quality: 'estimated' });
      finalMessagesTokens = messagesTokens;
    }
    for (const entry of fixedEntries) {
      categories.push({ id: entry.id, tokens: entry.raw, kind: 'used', quality: 'estimated' });
    }
  } else {
    // Calibrate fixed estimates proportionally so sum(used) === totalUsed strictly.
    const scale = totalUsed / fixedSum;
    let allocated = 0;
    const scaled = fixedEntries.map((entry, idx) => {
      const tokens =
        idx === fixedEntries.length - 1
          ? Math.max(0, totalUsed - allocated)
          : Math.max(0, Math.floor(entry.raw * scale));
      allocated += tokens;
      return { id: entry.id, tokens };
    });
    for (const entry of scaled) {
      if (entry.tokens > 0) {
        categories.push({ id: entry.id, tokens: entry.tokens, kind: 'used', quality: 'estimated' });
      }
    }
  }

  if (windowTokens !== null) {
    const freeTokens = Math.max(0, windowTokens - totalUsed);
    categories.push({ id: 'free', tokens: freeTokens, kind: 'free', quality: 'estimated' });
  }
  if (rawMcpDeferred > 0) {
    categories.push({
      id: 'deferred_mcp_tools',
      tokens: rawMcpDeferred,
      kind: 'deferred',
      quality: 'estimated',
    });
  }

  const details: NonNullable<DashboardContextBreakdown['details']> = {};
  if (mcpTools.length > 0) {
    details.mcp_tools = [...mcpTools]
      .sort((a, b) => safeNonNegInt(b.tokens, 0) - safeNonNegInt(a.tokens, 0))
      .slice(0, 128)
      .map((item) => ({
        server: item.server.slice(0, 120),
        name: item.name.slice(0, 160),
        tokens: safeNonNegInt(item.tokens, 0),
        ...(item.deferred ? { deferred: true } : {}),
      }));
  }
  if (memoryFiles.length > 0) {
    details.memory_files = [...memoryFiles]
      .sort((a, b) => safeNonNegInt(b.tokens, 0) - safeNonNegInt(a.tokens, 0))
      .slice(0, 64)
      .map((item) => ({
        path: item.path.slice(0, 400),
        tokens: safeNonNegInt(item.tokens, 0),
      }));
  }
  if (input.skills && (input.skills.total > 0 || input.skills.tokens > 0)) {
    details.skills = {
      total: safeNonNegInt(input.skills.total, 0),
      included: safeNonNegInt(input.skills.included, 0),
      tokens: safeNonNegInt(input.skills.tokens, 0),
    };
  }
  if (mb && mbSum > 0 && finalMessagesTokens > 0) {
    details.message_breakdown = scaleMessageBreakdown(mb, finalMessagesTokens);
  }

  return {
    basis: input.basis ?? 'estimated',
    categories,
    ...(Object.keys(details).length > 0 ? { details } : {}),
  };
}

/**
 * Reconciles a provider-supplied (native or partial/parsed) breakdown with the latest
 * `used_tokens`, `window_tokens`, and Crossnode hints.
 *
 * - Native breakdowns (e.g. Claude) preserve their native categories and only resync `free`
 *   when window capacity changed or became known via continuity.
 * - Partial / parsed breakdowns (e.g. Codex, ZCode, MiniMax, agy, DSH, Pi, Grok) merge in
 *   any missing Crossnode-recorded fixed categories (system prompt, tools, memory, skills),
 *   keep unattributed remainder honestly as `other`, and always recompute `free`.
 */
export function reconcileContextBreakdown(
  providerBreakdown: DashboardContextBreakdown,
  opts: {
    provider: DashboardUpdate['provider'];
    used_tokens: number;
    window_tokens: number | null;
    hints?: ContextBreakdownHints;
  },
): DashboardContextBreakdown {
  const totalUsed = safeNonNegInt(opts.used_tokens, 0);
  const windowTokens =
    opts.window_tokens !== null && Number.isFinite(opts.window_tokens) && opts.window_tokens > 0
      ? Math.round(opts.window_tokens)
      : null;

  if (providerBreakdown.basis === 'native') {
    const bufferTokens = providerBreakdown.categories
      .filter((c) => c.kind === 'buffer')
      .reduce((sum, c) => sum + safeNonNegInt(c.tokens, 0), 0);
    const hasFree = providerBreakdown.categories.some((c) => c.kind === 'free');
    if (windowTokens === null) {
      if (!hasFree) return providerBreakdown;
      return {
        ...providerBreakdown,
        categories: providerBreakdown.categories.filter((c) => c.kind !== 'free'),
      };
    }
    const targetFree = Math.max(0, windowTokens - totalUsed - bufferTokens);
    const categories = hasFree
      ? providerBreakdown.categories.map((c) =>
          c.kind === 'free' ? { ...c, tokens: targetFree } : c,
        )
      : [
          ...providerBreakdown.categories,
          { id: 'free' as const, tokens: targetFree, kind: 'free' as const, quality: 'estimated' as const },
        ];
    return { ...providerBreakdown, categories };
  }

  const byId = new Map<DashboardContextCategory['id'], DashboardContextCategory>();
  for (const cat of providerBreakdown.categories) {
    byId.set(cat.id, cat);
  }
  const hints = opts.hints;
  const provDetails = providerBreakdown.details;

  const provSystemPrompt = byId.get('system_prompt')?.tokens;
  const provSystemTools = byId.get('system_tools')?.tokens;
  const provMcpToolsCat = byId.get('mcp_tools')?.tokens;
  const provMcpInstructions = byId.get('mcp_instructions')?.tokens;
  const provSkillsCat = byId.get('skills')?.tokens;
  const provMemoryCat = byId.get('memory')?.tokens;
  const provMessagesCat = byId.get('messages')?.tokens;

  const provToolDetails = provDetails?.mcp_tools;
  let mergedMcpTools: ContextBreakdownToolItem[] | undefined;
  if (provToolDetails && provToolDetails.length > 0) {
    const existingKeys = new Set(provToolDetails.map((t) => `${t.server}:${t.name}`));
    const extraDeferred = (hints?.mcp_tools ?? []).filter(
      (t) => t.deferred && !existingKeys.has(`${t.server}:${t.name}`),
    );
    mergedMcpTools = [...provToolDetails, ...extraDeferred];
  } else if (provMcpToolsCat !== undefined && provMcpToolsCat > 0) {
    const deferredOnly = (hints?.mcp_tools ?? []).filter((t) => t.deferred);
    mergedMcpTools = [
      { server: opts.provider, name: 'mcp_tools', tokens: safeNonNegInt(provMcpToolsCat, 0) },
      ...deferredOnly,
    ];
  } else if (hints?.mcp_tools && hints.mcp_tools.length > 0) {
    mergedMcpTools = hints.mcp_tools;
  }

  const mergedMemoryFiles: ContextBreakdownMemoryItem[] | undefined =
    provDetails?.memory_files && provDetails.memory_files.length > 0
      ? provDetails.memory_files
      : provMemoryCat !== undefined && provMemoryCat > 0
        ? [{ path: 'Memory', tokens: safeNonNegInt(provMemoryCat, 0) }]
        : hints?.memory_files;

  const mergedSkills =
    provDetails?.skills
      ? provDetails.skills
      : provSkillsCat !== undefined && provSkillsCat > 0
        ? { total: 1, included: 1, tokens: safeNonNegInt(provSkillsCat, 0) }
        : hints?.skills;

  const mergedMessageBreakdown = provDetails?.message_breakdown ?? hints?.message_breakdown;
  const mbSum = mergedMessageBreakdown
    ? safeNonNegInt(mergedMessageBreakdown.user_tokens, 0) +
      safeNonNegInt(mergedMessageBreakdown.assistant_tokens, 0) +
      safeNonNegInt(mergedMessageBreakdown.tool_call_tokens, 0) +
      safeNonNegInt(mergedMessageBreakdown.tool_result_tokens, 0) +
      safeNonNegInt(mergedMessageBreakdown.attachment_tokens, 0)
    : undefined;

  const explicitMessages =
    provMessagesCat !== undefined
      ? safeNonNegInt(provMessagesCat, 0)
      : mbSum !== undefined && mbSum > 0
        ? mbSum
        : hints?.messages_tokens;

  return computeContextBreakdown({
    provider: opts.provider,
    used_tokens: totalUsed,
    window_tokens: windowTokens,
    system_prompt_tokens: provSystemPrompt ?? hints?.system_prompt_tokens,
    system_tools_tokens: provSystemTools ?? hints?.system_tools_tokens,
    mcp_instructions_tokens: provMcpInstructions ?? hints?.mcp_instructions_tokens,
    ...(mergedMcpTools !== undefined ? { mcp_tools: mergedMcpTools } : {}),
    ...(mergedMemoryFiles !== undefined ? { memory_files: mergedMemoryFiles } : {}),
    ...(mergedSkills !== undefined ? { skills: mergedSkills } : {}),
    ...(explicitMessages !== undefined ? { messages_tokens: explicitMessages } : {}),
    ...(mergedMessageBreakdown !== undefined ? { message_breakdown: mergedMessageBreakdown } : {}),
    basis: providerBreakdown.basis === 'parsed' ? 'parsed' : (hints?.basis ?? 'estimated'),
    preserve_unattributed: explicitMessages !== undefined || providerBreakdown.basis === 'parsed',
  });
}

export const estimateContextBreakdown = computeContextBreakdown;
