import * as fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DashboardContextBreakdown,
  DashboardContextCategory,
  DashboardUpdate,
} from '../../contracts/src/dashboard.ts';

export type ContextMessageBreakdown = NonNullable<
  NonNullable<DashboardContextBreakdown['details']>['message_breakdown']
>;
export type ContextToolBreakdownItem = NonNullable<
  NonNullable<DashboardContextBreakdown['details']>['mcp_tools']
>[number];

const IMAGE_PLACEHOLDER_TOKENS = 1000;
const MAX_TEXT_SAMPLE_CHARS = 524_288;
const MAX_TAIL_READ_BYTES = 2 * 1024 * 1024;
const MAX_INCREMENTAL_READ_BYTES = 4 * 1024 * 1024;
const MAX_SCAN_DATE_DIRS = 60;

const isRecord = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const nonNegInt = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

/**
 * CJK-aware bounded token estimator. Never retains or emits input text.
 * Scales proportionally when a single string exceeds `maxChars`.
 */
export function estimateContextTextTokens(text: string, maxChars = MAX_TEXT_SAMPLE_CHARS): number {
  if (!text) return 0;
  const totalLen = text.length;
  const sampleLen = Math.min(totalLen, maxChars);
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < sampleLen; i++) {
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
  const sampleTokens = cjk / 1.5 + other / 3.8;
  const scaled = sampleLen < totalLen ? sampleTokens * (totalLen / sampleLen) : sampleTokens;
  return Math.max(1, Math.round(scaled));
}

function isBase64DataUrl(text: string): boolean {
  return text.startsWith('data:image/') || text.startsWith('data:audio/') || text.startsWith('data:application/pdf;base64,');
}

/**
 * Bounded token estimator for arbitrary tool call/result payloads.
 * Counts embedded base64 media as fixed attachment weight instead of text bytes.
 */
export function estimateContextPayloadTokens(
  value: unknown,
  charBudget = 262_144,
): { textTokens: number; attachmentTokens: number } {
  let textTokens = 0;
  let attachmentTokens = 0;
  const budget = { remaining: charBudget };
  const walk = (node: unknown, depth: number): void => {
    if (node === null || node === undefined || depth > 10 || budget.remaining <= 0) return;
    if (typeof node === 'string') {
      if (!node.length) return;
      if (isBase64DataUrl(node)) {
        attachmentTokens += IMAGE_PLACEHOLDER_TOKENS;
        return;
      }
      const sampleLen = Math.min(node.length, budget.remaining);
      budget.remaining -= sampleLen;
      const sample = sampleLen === node.length ? node : node.slice(0, sampleLen);
      const est = estimateContextTextTokens(sample);
      textTokens += sampleLen < node.length ? Math.round(est * (node.length / sampleLen)) : est;
      return;
    }
    if (typeof node === 'number' || typeof node === 'boolean') {
      textTokens += 1;
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        if (budget.remaining <= 0) break;
        walk(item, depth + 1);
      }
      return;
    }
    if (isRecord(node)) {
      if (
        node.type === 'image' ||
        node.type === 'input_image' ||
        node.type === 'image_url' ||
        node.type === 'document'
      ) {
        attachmentTokens += IMAGE_PLACEHOLDER_TOKENS;
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (budget.remaining <= 0) break;
        if (k === 'data' && typeof v === 'string' && v.length > 512 && typeof node.mimeType === 'string') {
          attachmentTokens += IMAGE_PLACEHOLDER_TOKENS;
          continue;
        }
        textTokens += 1;
        walk(v, depth + 1);
      }
    }
  };
  walk(value, 0);
  return { textTokens, attachmentTokens };
}

/**
 * Ensures a `DashboardContextBreakdown` conforms to schema caps and stays strictly
 * within a UTF-8 byte budget so `crossnode.runtime.dashboard` frames never exceed the
 * coordinator's 32 KiB transport cap. Always preserves `categories` and `message_breakdown`.
 */
export function fitBreakdownToFrameBudget(
  breakdown: DashboardContextBreakdown,
  maxBytes = 20_000,
): DashboardContextBreakdown {
  const categories = breakdown.categories.slice(0, 32).map((c) => ({
    ...c,
    ...(c.label !== undefined ? { label: c.label.slice(0, 120) } : {}),
    tokens: nonNegInt(c.tokens),
  }));
  const srcDetails = breakdown.details;
  if (!srcDetails) return { ...breakdown, categories };

  let mcpTools = srcDetails.mcp_tools
    ? [...srcDetails.mcp_tools]
        .sort((a, b) => nonNegInt(b.tokens) - nonNegInt(a.tokens))
        .slice(0, 128)
        .map((t) => ({
          server: String(t.server).slice(0, 120),
          name: String(t.name).slice(0, 160),
          tokens: nonNegInt(t.tokens),
          ...(t.deferred ? { deferred: true } : {}),
        }))
    : undefined;
  let memoryFiles = srcDetails.memory_files
    ? [...srcDetails.memory_files]
        .sort((a, b) => nonNegInt(b.tokens) - nonNegInt(a.tokens))
        .slice(0, 64)
        .map((m) => ({
          path: String(m.path).slice(0, 400),
          tokens: nonNegInt(m.tokens),
        }))
    : undefined;

  const assemble = (): DashboardContextBreakdown => {
    const details: NonNullable<DashboardContextBreakdown['details']> = {};
    if (mcpTools && mcpTools.length > 0) details.mcp_tools = mcpTools;
    if (memoryFiles && memoryFiles.length > 0) details.memory_files = memoryFiles;
    if (srcDetails.skills) details.skills = srcDetails.skills;
    if (srcDetails.message_breakdown) details.message_breakdown = srcDetails.message_breakdown;
    return {
      basis: breakdown.basis,
      categories,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    };
  };

  let candidate = assemble();
  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) return candidate;

  // Trim mcp_tools first (preserving highest-token entries), then memory_files.
  if (mcpTools && mcpTools.length > 0) {
    let lo = 0;
    let hi = mcpTools.length;
    const allTools = mcpTools;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      mcpTools = allTools.slice(0, mid);
      candidate = assemble();
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    mcpTools = lo > 0 ? allTools.slice(0, lo) : undefined;
    candidate = assemble();
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) return candidate;
  }

  if (memoryFiles && memoryFiles.length > 0) {
    let lo = 0;
    let hi = memoryFiles.length;
    const allFiles = memoryFiles;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      memoryFiles = allFiles.slice(0, mid);
      candidate = assemble();
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    memoryFiles = lo > 0 ? allFiles.slice(0, lo) : undefined;
    candidate = assemble();
  }

  return candidate;
}

/**
 * Trims `update.context.breakdown` if needed so the serialized `crossnode.runtime.dashboard`
 * line stays strictly below the coordinator's 32,768-byte cap.
 */
export function fitDashboardUpdateToFrameBudget(
  update: DashboardUpdate,
  maxFrameBytes = 30_000,
): DashboardUpdate {
  if (!update.context?.breakdown) return update;
  const serializedBytes = Buffer.byteLength(JSON.stringify(update), 'utf8') + 256;
  if (serializedBytes <= maxFrameBytes) return update;
  const withoutBreakdown: DashboardUpdate = {
    ...update,
    context: { ...update.context, breakdown: undefined },
  };
  const baseBytes = Buffer.byteLength(JSON.stringify(withoutBreakdown), 'utf8') + 256;
  const breakdownBudget = Math.max(1024, maxFrameBytes - baseBytes);
  return {
    ...update,
    context: {
      ...update.context,
      breakdown: fitBreakdownToFrameBudget(update.context.breakdown, breakdownBudget),
    },
  };
}

/**
 * Lightweight, numeric-only live accumulator for the 5 message breakdown buckets.
 * Reused across ACP/RPC runtimes (agy, MiniMax, DSH, Pi, Grok) and resets on compaction.
 */
export class TurnMessageAccumulator {
  private user = 0;
  private assistant = 0;
  private toolCall = 0;
  private toolResult = 0;
  private attachment = 0;

  reset() {
    this.user = 0;
    this.assistant = 0;
    this.toolCall = 0;
    this.toolResult = 0;
    this.attachment = 0;
  }

  addUserText(text: string | undefined) {
    if (text) this.user += estimateContextTextTokens(text);
  }

  addAssistantText(text: string | undefined) {
    if (text) this.assistant += estimateContextTextTokens(text);
  }

  addToolCallPayload(value: unknown) {
    const est = estimateContextPayloadTokens(value);
    this.toolCall += est.textTokens;
    this.attachment += est.attachmentTokens;
  }

  addToolResultPayload(value: unknown) {
    const est = estimateContextPayloadTokens(value);
    this.toolResult += est.textTokens;
    this.attachment += est.attachmentTokens;
  }

  addAttachmentCount(count: number) {
    if (Number.isFinite(count) && count > 0) {
      this.attachment += Math.round(count) * IMAGE_PLACEHOLDER_TOKENS;
    }
  }

  addTokens(part: keyof ContextMessageBreakdown, tokens: number) {
    const n = nonNegInt(tokens);
    if (!n) return;
    if (part === 'user_tokens') this.user += n;
    else if (part === 'assistant_tokens') this.assistant += n;
    else if (part === 'tool_call_tokens') this.toolCall += n;
    else if (part === 'tool_result_tokens') this.toolResult += n;
    else if (part === 'attachment_tokens') this.attachment += n;
  }

  hasContent(): boolean {
    return this.totalTokens() > 0;
  }

  totalTokens(): number {
    return this.user + this.assistant + this.toolCall + this.toolResult + this.attachment;
  }

  snapshot(): ContextMessageBreakdown {
    return {
      user_tokens: Math.round(this.user),
      assistant_tokens: Math.round(this.assistant),
      tool_call_tokens: Math.round(this.toolCall),
      tool_result_tokens: Math.round(this.toolResult),
      attachment_tokens: Math.round(this.attachment),
    };
  }

  toBreakdown(extra?: {
    systemPromptTokens?: number;
    systemToolsTokens?: number;
    mcpTools?: ContextToolBreakdownItem[];
  }): DashboardContextBreakdown | undefined {
    const totalMsg = this.totalTokens();
    const categories: DashboardContextCategory[] = [];
    if (extra?.systemPromptTokens && extra.systemPromptTokens > 0) {
      categories.push({
        id: 'system_prompt',
        tokens: nonNegInt(extra.systemPromptTokens),
        kind: 'used',
        quality: 'estimated',
      });
    }
    if (extra?.systemToolsTokens && extra.systemToolsTokens > 0) {
      categories.push({
        id: 'system_tools',
        tokens: nonNegInt(extra.systemToolsTokens),
        kind: 'used',
        quality: 'estimated',
      });
    }
    if (extra?.mcpTools && extra.mcpTools.length > 0) {
      const loaded = extra.mcpTools
        .filter((t) => !t.deferred)
        .reduce((sum, t) => sum + nonNegInt(t.tokens), 0);
      if (loaded > 0) {
        categories.push({ id: 'mcp_tools', tokens: loaded, kind: 'used', quality: 'estimated' });
      }
    }
    if (totalMsg > 0) {
      categories.push({ id: 'messages', tokens: totalMsg, kind: 'used', quality: 'estimated' });
    }
    if (categories.length === 0) return undefined;
    const details: NonNullable<DashboardContextBreakdown['details']> = {};
    if (totalMsg > 0) details.message_breakdown = this.snapshot();
    if (extra?.mcpTools && extra.mcpTools.length > 0) details.mcp_tools = extra.mcpTools;
    return fitBreakdownToFrameBudget({
      basis: 'parsed',
      categories,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    });
  }
}

function classifyToolName(rawName: string): { isMcp: boolean; server: string; name: string } {
  const name = rawName.trim();
  if (name.startsWith('crossnode_')) {
    return { isMcp: true, server: 'crossnode', name: name.slice('crossnode_'.length) || name };
  }
  if (name.startsWith('mcp__')) {
    const rest = name.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    if (sep > 0) {
      return { isMcp: true, server: rest.slice(0, sep), name: rest.slice(sep + 2) || rest };
    }
    return { isMcp: true, server: 'mcp', name: rest || name };
  }
  if (name.startsWith('mcp_')) {
    const rest = name.slice('mcp_'.length);
    const sep = rest.indexOf('_');
    if (sep > 0) {
      return { isMcp: true, server: rest.slice(0, sep), name: rest.slice(sep + 1) || rest };
    }
    return { isMcp: true, server: 'mcp', name: rest || name };
  }
  if (name.startsWith('ext_')) {
    return { isMcp: true, server: 'extension', name };
  }
  return { isMcp: false, server: 'system', name };
}

function classifyAnthropicOrOpenAiContent(
  content: unknown,
  role: string,
  acc: TurnMessageAccumulator,
  onSystemReminder?: (tokens: number) => void,
) {
  if (typeof content === 'string') {
    if (!content) return;
    if (role === 'user') acc.addUserText(content);
    else if (role === 'assistant') acc.addAssistantText(content);
    else if (role === 'tool' || role === 'toolResult') acc.addToolResultPayload(content);
    return;
  }
  if (!Array.isArray(content)) {
    if (isRecord(content)) {
      if (role === 'tool' || role === 'toolResult') acc.addToolResultPayload(content);
      else if (role === 'assistant') acc.addAssistantText(JSON.stringify(content));
      else if (role === 'user') acc.addUserText(JSON.stringify(content));
    }
    return;
  }
  for (const block of content) {
    if (typeof block === 'string') {
      if (role === 'user') acc.addUserText(block);
      else if (role === 'assistant') acc.addAssistantText(block);
      else if (role === 'tool' || role === 'toolResult') acc.addToolResultPayload(block);
      continue;
    }
    if (!isRecord(block)) continue;
    const type = typeof block.type === 'string' ? block.type : '';
    if (type === 'image' || type === 'input_image' || type === 'image_url' || type === 'document') {
      acc.addAttachmentCount(1);
    } else if (type === 'tool_use' || type === 'toolCall' || type === 'function_call') {
      acc.addToolCallPayload({ name: block.name, input: block.input ?? block.arguments });
    } else if (type === 'tool_result') {
      acc.addToolResultPayload(block.content ?? block.output ?? '');
    } else if (type === 'thinking' || type === 'reasoning') {
      const t = typeof block.thinking === 'string' ? block.thinking : typeof block.text === 'string' ? block.text : '';
      if (t) acc.addAssistantText(t);
    } else {
      const text =
        typeof block.text === 'string'
          ? block.text
          : typeof block.input_text === 'string'
            ? block.input_text
            : typeof block.output_text === 'string'
              ? block.output_text
              : '';
      if (!text) continue;
      if (
        role === 'user' &&
        onSystemReminder &&
        (text.includes('<system-reminder>') || text.includes('<agent-context>'))
      ) {
        let reminderChars = 0;
        const stripped = text.replace(
          /<(system-reminder|agent-context)>[\s\S]*?<\/\1>/gi,
          (match) => {
            reminderChars += match.length;
            onSystemReminder(estimateContextTextTokens(match));
            return '';
          },
        );
        if (reminderChars === 0 && (text.trimStart().startsWith('<system-reminder>') || text.trimStart().startsWith('<agent-context>'))) {
          onSystemReminder(estimateContextTextTokens(text));
        } else if (stripped.trim()) {
          acc.addUserText(stripped);
        }
      } else if (role === 'user') {
        acc.addUserText(text);
      } else if (role === 'assistant') {
        acc.addAssistantText(text);
      } else if (role === 'tool' || role === 'toolResult') {
        acc.addToolResultPayload(text);
      }
    }
  }
}

async function readIncrementalLines(
  filePath: string,
  state: { offset: number; remainder: string },
): Promise<{ lines: string[]; reset: boolean } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    const stat = await fs.stat(filePath);
    let reset = false;
    if (stat.size < state.offset) {
      state.offset = 0;
      state.remainder = '';
      reset = true;
    }
    if (stat.size === state.offset) return { lines: [], reset };
    const unread = stat.size - state.offset;
    let readStart = state.offset;
    let toRead = unread;
    if (unread > MAX_INCREMENTAL_READ_BYTES) {
      // Skip ahead to tail window for exceptionally large historical logs.
      readStart = stat.size - MAX_INCREMENTAL_READ_BYTES;
      toRead = MAX_INCREMENTAL_READ_BYTES;
      state.remainder = '';
    }
    handle = await fs.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, readStart);
    state.offset = readStart + bytesRead;
    const raw = state.remainder + buf.subarray(0, bytesRead).toString('utf8');
    const parts = raw.split(/\r?\n/);
    if (readStart > 0 && unread > MAX_INCREMENTAL_READ_BYTES) parts.shift();
    state.remainder = parts.pop() ?? '';
    return { lines: parts, reset };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readLastCompleteJsonLine(
  filePath: string,
  maxBytes = MAX_TAIL_READ_BYTES,
): Promise<Record<string, any> | null> {
  let handle: fs.FileHandle | undefined;
  try {
    const stat = await fs.stat(filePath);
    if (stat.size <= 0) return null;
    const toRead = Math.min(stat.size, maxBytes);
    const start = stat.size - toRead;
    handle = await fs.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await handle.read(buf, 0, toRead, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim();
      if (!line || !line.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(line);
        if (isRecord(parsed)) return parsed;
      } catch {
        /* Try previous line if last line was partially written. */
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function findRecentFileBySuffix(
  rootDir: string,
  suffix: string,
  maxDirs = MAX_SCAN_DATE_DIRS,
): Promise<string | null> {
  let scannedDirs = 0;
  const search = async (dir: string, depth: number): Promise<string | null> => {
    if (depth > 4 || scannedDirs >= maxDirs) return null;
    scannedDirs++;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    // Sort descending so newest YYYY/MM/DD directories are checked first.
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(suffix)) {
        return path.join(dir, entry.name);
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const found = await search(path.join(dir, entry.name), depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return search(rootDir, 0);
}

async function findRecentDirContaining(
  rootDir: string,
  needle: string,
  maxDirs = MAX_SCAN_DATE_DIRS,
): Promise<string | null> {
  let scannedDirs = 0;
  const search = async (dir: string, depth: number): Promise<string | null> => {
    if (depth > 4 || scannedDirs >= maxDirs) return null;
    scannedDirs++;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.includes(needle)) {
        return path.join(dir, entry.name);
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const found = await search(path.join(dir, entry.name), depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return search(rootDir, 0);
}

/**
 * Incremental parser for Codex rollout JSONL files under `$CODEX_HOME/sessions/`.
 * Supports `base_instructions`, `session_meta.dynamic_tools`, `response_item.additional_tools`,
 * `history_base` branch inheritance, `compacted` resets, and 5-part message breakdowns.
 */
export class CodexRolloutBreakdownTracker {
  private threadId: string | undefined;
  private rolloutPath: string | null = null;
  private readState = { offset: 0, remainder: '' };
  private baseInstructionsTokens = 0;
  private developerPromptTokens = 0;
  private systemToolsTokens = 0;
  private mcpToolMap = new Map<string, ContextToolBreakdownItem>();
  private runtimeToolMap = new Map<string, ContextToolBreakdownItem>();
  private messages = new TurnMessageAccumulator();
  private inheritedParents = new Set<string>();
  private hasParsedData = false;

  setDynamicTools(tools: ReadonlyArray<{ name: string; description?: string; inputSchema?: unknown; deferLoading?: boolean }>) {
    this.runtimeToolMap.clear();
    for (const tool of tools) {
      if (!tool?.name) continue;
      const serialized = JSON.stringify(tool);
      const tokens = estimateContextTextTokens(serialized);
      const cls = classifyToolName(tool.name);
      const key = `${cls.server}:${cls.name}`;
      this.runtimeToolMap.set(key, {
        server: cls.server,
        name: cls.name,
        tokens,
        ...(tool.deferLoading ? { deferred: true } : {}),
      });
    }
  }

  reset(threadId?: string) {
    this.threadId = threadId;
    this.rolloutPath = null;
    this.readState = { offset: 0, remainder: '' };
    this.baseInstructionsTokens = 0;
    this.developerPromptTokens = 0;
    this.systemToolsTokens = 0;
    this.mcpToolMap.clear();
    this.messages.reset();
    this.inheritedParents.clear();
    this.hasParsedData = false;
  }

  onCompacted() {
    this.messages.reset();
  }

  private ingestToolsArray(tools: unknown[]) {
    for (const entry of tools) {
      if (!isRecord(entry)) continue;
      if (entry.type === 'namespace' && Array.isArray(entry.tools)) {
        this.ingestToolsArray(entry.tools);
        continue;
      }
      const rawName =
        typeof entry.name === 'string'
          ? entry.name
          : isRecord(entry.function) && typeof entry.function.name === 'string'
            ? entry.function.name
            : '';
      if (!rawName) continue;
      const tokens = estimateContextTextTokens(JSON.stringify(entry));
      const cls = classifyToolName(rawName);
      if (cls.isMcp) {
        this.mcpToolMap.set(`${cls.server}:${cls.name}`, {
          server: cls.server,
          name: cls.name,
          tokens,
          ...(entry.deferLoading === true ? { deferred: true } : {}),
        });
      } else {
        this.systemToolsTokens += tokens;
      }
    }
  }

  private async ingestRolloutLines(
    lines: string[],
    codexHome: string,
    depth: number,
  ): Promise<void> {
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry: Record<string, any>;
      try {
        const parsed = JSON.parse(trimmed);
        if (!isRecord(parsed)) continue;
        entry = parsed;
      } catch {
        continue;
      }
      const type = entry.type;
      const payload = isRecord(entry.payload) ? entry.payload : entry;

      if (type === 'session_meta') {
        this.hasParsedData = true;
        const baseText =
          typeof payload.base_instructions === 'string'
            ? payload.base_instructions
            : isRecord(payload.base_instructions) && typeof payload.base_instructions.text === 'string'
              ? payload.base_instructions.text
              : '';
        if (baseText) {
          this.baseInstructionsTokens = estimateContextTextTokens(baseText);
        }
        if (Array.isArray(payload.dynamic_tools)) {
          this.ingestToolsArray(payload.dynamic_tools);
        }
        // Handle forked rollout branch inheritance (`history_base`) up to depth 2.
        if (depth < 2 && isRecord(payload.history_base)) {
          const parentId =
            typeof payload.history_base.session_id === 'string'
              ? payload.history_base.session_id
              : typeof payload.history_base.thread_id === 'string'
                ? payload.history_base.thread_id
                : undefined;
          if (parentId && !this.inheritedParents.has(parentId)) {
            this.inheritedParents.add(parentId);
            const parentFile = await findRecentFileBySuffix(
              path.join(codexHome, 'sessions'),
              `${parentId}.jsonl`,
            );
            if (parentFile) {
              const parentState = { offset: 0, remainder: '' };
              const parentRes = await readIncrementalLines(parentFile, parentState);
              if (parentRes?.lines.length) {
                await this.ingestRolloutLines(parentRes.lines, codexHome, depth + 1);
              }
            }
          }
        }
      } else if (type === 'compacted') {
        this.hasParsedData = true;
        this.messages.reset();
        if (typeof payload.message === 'string' && payload.message) {
          this.messages.addAssistantText(payload.message);
        }
        if (Array.isArray(payload.replacement_history)) {
          for (const item of payload.replacement_history) {
            if (isRecord(item)) this.ingestResponseItem(item);
          }
        }
      } else if (type === 'event_msg') {
        if (payload.type === 'context_compacted' || payload.type === 'thread_compacted') {
          this.messages.reset();
        }
      } else if (type === 'response_item') {
        this.hasParsedData = true;
        this.ingestResponseItem(payload);
      }
    }
  }

  private ingestResponseItem(payload: Record<string, any>) {
    const itemType = payload.type;
    if (itemType === 'additional_tools' && Array.isArray(payload.tools)) {
      this.ingestToolsArray(payload.tools);
      return;
    }
    if (itemType === 'compacted' || itemType === 'context_compaction') {
      this.messages.reset();
      if (typeof payload.summary === 'string') this.messages.addAssistantText(payload.summary);
      return;
    }
    if (itemType === 'message') {
      const role = typeof payload.role === 'string' ? payload.role : '';
      if (role === 'developer' || role === 'system') {
        const est = estimateContextPayloadTokens(payload.content);
        this.developerPromptTokens += est.textTokens;
      } else if (role === 'user' || role === 'assistant') {
        classifyAnthropicOrOpenAiContent(payload.content, role, this.messages);
      }
      return;
    }
    if (itemType === 'reasoning') {
      const est = estimateContextPayloadTokens(payload.summary ?? payload.content ?? '');
      this.messages.addTokens('assistant_tokens', est.textTokens);
      return;
    }
    if (itemType === 'function_call' || itemType === 'custom_tool_call') {
      this.messages.addToolCallPayload({ name: payload.name, arguments: payload.arguments ?? payload.input });
      return;
    }
    if (itemType === 'function_call_output' || itemType === 'custom_tool_call_output') {
      this.messages.addToolResultPayload(payload.output ?? payload.content ?? '');
    }
  }

  async refresh(codexHome: string | undefined, threadId: string | undefined): Promise<DashboardContextBreakdown | undefined> {
    if (!codexHome || !threadId) return this.currentBreakdown();
    if (this.threadId !== threadId) {
      this.reset(threadId);
    }
    if (!this.rolloutPath) {
      this.rolloutPath = await findRecentFileBySuffix(
        path.join(codexHome, 'sessions'),
        `${threadId}.jsonl`,
      );
    }
    if (this.rolloutPath) {
      const res = await readIncrementalLines(this.rolloutPath, this.readState);
      if (res?.reset) {
        this.baseInstructionsTokens = 0;
        this.developerPromptTokens = 0;
        this.systemToolsTokens = 0;
        this.mcpToolMap.clear();
        this.messages.reset();
      }
      if (res && res.lines.length > 0) {
        await this.ingestRolloutLines(res.lines, codexHome, 0);
      }
    }
    return this.currentBreakdown();
  }

  currentBreakdown(): DashboardContextBreakdown | undefined {
    const mergedMcp = new Map<string, ContextToolBreakdownItem>(this.runtimeToolMap);
    for (const [key, item] of this.mcpToolMap) {
      mergedMcp.set(key, item);
    }
    const mcpTools = [...mergedMcp.values()];
    const systemPrompt = this.baseInstructionsTokens + this.developerPromptTokens;
    const loadedMcpTokens = mcpTools
      .filter((t) => !t.deferred)
      .reduce((sum, t) => sum + nonNegInt(t.tokens), 0);
    const totalMsg = this.messages.totalTokens();

    if (!this.hasParsedData && loadedMcpTokens === 0) return undefined;

    const categories: DashboardContextCategory[] = [];
    if (systemPrompt > 0) {
      categories.push({ id: 'system_prompt', tokens: systemPrompt, kind: 'used', quality: 'estimated' });
    }
    if (this.systemToolsTokens > 0) {
      categories.push({ id: 'system_tools', tokens: this.systemToolsTokens, kind: 'used', quality: 'estimated' });
    }
    if (loadedMcpTokens > 0) {
      categories.push({ id: 'mcp_tools', tokens: loadedMcpTokens, kind: 'used', quality: 'estimated' });
    }
    if (totalMsg > 0) {
      categories.push({ id: 'messages', tokens: totalMsg, kind: 'used', quality: 'estimated' });
    }
    if (categories.length === 0) return undefined;

    const details: NonNullable<DashboardContextBreakdown['details']> = {};
    if (mcpTools.length > 0) details.mcp_tools = mcpTools;
    if (totalMsg > 0) details.message_breakdown = this.messages.snapshot();

    return fitBreakdownToFrameBudget({
      basis: 'parsed',
      categories,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    });
  }
}

/**
 * Tail parser for ZCode rollout logs (`<baseDir>/.zcode/cli/rollout/model-io-<sessionId>.jsonl`).
 * Reads the latest complete `request.body` to extract system prompt, tools, and messages.
 */
export class ZcodeRolloutBreakdownTracker {
  private lastKey = '';
  private cached: DashboardContextBreakdown | undefined;

  reset() {
    this.lastKey = '';
    this.cached = undefined;
  }

  private candidatePaths(baseDir: string, sessionId: string): string[] {
    const rolloutDir = path.join(baseDir, '.zcode', 'cli', 'rollout');
    const clean = sessionId.trim();
    if (!clean) return [];
    const names = clean.startsWith('sess_')
      ? [`model-io-${clean}.jsonl`, `model-io-sess_${clean}.jsonl`]
      : [`model-io-sess_${clean}.jsonl`, `model-io-${clean}.jsonl`];
    return names.map((name) => path.join(rolloutDir, name));
  }

  async refresh(baseDir: string | undefined, sessionId: string | undefined): Promise<DashboardContextBreakdown | undefined> {
    if (!baseDir || !sessionId) return undefined;
    let targetPath: string | null = null;
    let statKey = '';
    for (const candidate of this.candidatePaths(baseDir, sessionId)) {
      try {
        const st = await fs.stat(candidate);
        if (st.isFile() && st.size > 0) {
          targetPath = candidate;
          statKey = `${candidate}:${st.mtimeMs}:${st.size}`;
          break;
        }
      } catch {
        /* Try next candidate. */
      }
    }
    if (!targetPath) return undefined;
    if (statKey === this.lastKey && this.cached) return this.cached;

    const entry = await readLastCompleteJsonLine(targetPath);
    if (!entry) return this.cached;
    const body = isRecord(entry.request) && isRecord(entry.request.body) ? entry.request.body : undefined;
    if (!body) return this.cached;

    let systemTokens = 0;
    if (typeof body.system === 'string') {
      systemTokens = estimateContextTextTokens(body.system);
    } else if (Array.isArray(body.system)) {
      for (const block of body.system) {
        if (typeof block === 'string') systemTokens += estimateContextTextTokens(block);
        else if (isRecord(block) && typeof block.text === 'string') {
          systemTokens += estimateContextTextTokens(block.text);
        }
      }
    }

    let systemToolsTokens = 0;
    const mcpTools: ContextToolBreakdownItem[] = [];
    if (Array.isArray(body.tools)) {
      for (const tool of body.tools) {
        if (!isRecord(tool)) continue;
        const rawName =
          typeof tool.name === 'string'
            ? tool.name
            : isRecord(tool.function) && typeof tool.function.name === 'string'
              ? tool.function.name
              : '';
        const tokens = estimateContextTextTokens(JSON.stringify(tool));
        if (!rawName) {
          systemToolsTokens += tokens;
          continue;
        }
        const cls = classifyToolName(rawName);
        if (cls.isMcp) {
          mcpTools.push({ server: cls.server, name: cls.name, tokens });
        } else {
          systemToolsTokens += tokens;
        }
      }
    }

    const acc = new TurnMessageAccumulator();
    if (Array.isArray(body.messages)) {
      for (const msg of body.messages) {
        if (!isRecord(msg)) continue;
        const role = typeof msg.role === 'string' ? msg.role : '';
        if (role === 'system') {
          systemTokens += estimateContextPayloadTokens(msg.content).textTokens;
          continue;
        }
        classifyAnthropicOrOpenAiContent(msg.content, role, acc, (rem) => {
          systemTokens += rem;
        });
        if (Array.isArray(msg.tool_calls)) {
          acc.addToolCallPayload(msg.tool_calls);
        }
      }
    }

    const breakdown = acc.toBreakdown({
      systemPromptTokens: systemTokens,
      systemToolsTokens,
      mcpTools,
    });
    if (breakdown) {
      this.lastKey = statKey;
      this.cached = breakdown;
    }
    return this.cached;
  }
}

/**
 * Local session parser for MiniMax v2 sessions (`<dataDir>/v2/sessions/.../*<sessionId>/`).
 * Reads `llm-call.json` (systemPrompt + tools) and incremental `messages.jsonl`.
 */
export class MinimaxSessionBreakdownTracker {
  private sessionId: string | undefined;
  private sessionDir: string | null = null;
  private llmCallKey = '';
  private systemPromptTokens = 0;
  private reminderPromptTokens = 0;
  private systemToolsTokens = 0;
  private mcpTools: ContextToolBreakdownItem[] = [];
  private msgState = { offset: 0, remainder: '' };
  private messages = new TurnMessageAccumulator();
  private hasParsedData = false;

  reset(sessionId?: string) {
    this.sessionId = sessionId;
    this.sessionDir = null;
    this.llmCallKey = '';
    this.systemPromptTokens = 0;
    this.reminderPromptTokens = 0;
    this.systemToolsTokens = 0;
    this.mcpTools = [];
    this.msgState = { offset: 0, remainder: '' };
    this.messages.reset();
    this.hasParsedData = false;
  }

  onCompacted() {
    this.messages.reset();
    this.reminderPromptTokens = 0;
  }

  async refresh(dataDir: string | undefined, sessionId: string | undefined): Promise<DashboardContextBreakdown | undefined> {
    if (!dataDir || !sessionId) return undefined;
    if (this.sessionId !== sessionId) this.reset(sessionId);
    if (!this.sessionDir) {
      const encoded = Buffer.from(sessionId, 'utf8').toString('base64url').replace(/=+$/g, '');
      const sessionsRoot = path.join(dataDir, 'v2', 'sessions');
      this.sessionDir =
        (await findRecentDirContaining(sessionsRoot, sessionId)) ??
        (encoded ? await findRecentDirContaining(sessionsRoot, encoded) : null);
    }
    if (!this.sessionDir) return undefined;

    // 1. Read llm-call.json if changed
    const llmCallPath = path.join(this.sessionDir, 'llm-call.json');
    try {
      const st = await fs.stat(llmCallPath);
      const key = `${st.mtimeMs}:${st.size}`;
      if (key !== this.llmCallKey && st.size > 0 && st.size <= 4 * 1024 * 1024) {
        const raw = await fs.readFile(llmCallPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (isRecord(parsed)) {
          this.hasParsedData = true;
          this.llmCallKey = key;
          this.systemPromptTokens =
            typeof parsed.systemPrompt === 'string'
              ? estimateContextTextTokens(parsed.systemPrompt)
              : 0;
          this.systemToolsTokens = 0;
          this.mcpTools = [];
          if (Array.isArray(parsed.tools)) {
            for (const tool of parsed.tools) {
              if (!isRecord(tool)) continue;
              const rawName = typeof tool.name === 'string' ? tool.name : '';
              const tokens = estimateContextTextTokens(JSON.stringify(tool));
              if (!rawName) {
                this.systemToolsTokens += tokens;
                continue;
              }
              const cls = classifyToolName(rawName);
              if (cls.isMcp) this.mcpTools.push({ server: cls.server, name: cls.name, tokens });
              else this.systemToolsTokens += tokens;
            }
          }
        }
      }
    } catch {
      /* Optional file. */
    }

    // 2. Incrementally read messages.jsonl
    const messagesPath = path.join(this.sessionDir, 'messages.jsonl');
    const res = await readIncrementalLines(messagesPath, this.msgState);
    if (res?.reset) {
      this.messages.reset();
      this.reminderPromptTokens = 0;
    }
    if (res && res.lines.length > 0) {
      for (const line of res.lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let row: Record<string, any>;
        try {
          const parsed = JSON.parse(trimmed);
          if (!isRecord(parsed)) continue;
          row = parsed;
        } catch {
          continue;
        }
        this.hasParsedData = true;
        if (row.type === 'compaction' || row.isCompactSummary === true) {
          this.messages.reset();
          this.reminderPromptTokens = 0;
        }
        const msg = isRecord(row.message) ? row.message : row;
        const role = typeof msg.role === 'string' ? msg.role : '';
        if (!role) continue;
        classifyAnthropicOrOpenAiContent(msg.content, role, this.messages, (rem) => {
          this.reminderPromptTokens += rem;
        });
      }
    }

    if (!this.hasParsedData) return undefined;
    return this.messages.toBreakdown({
      systemPromptTokens: this.systemPromptTokens + this.reminderPromptTokens,
      systemToolsTokens: this.systemToolsTokens,
      mcpTools: this.mcpTools,
    });
  }
}

/**
 * Incremental reader for Antigravity local logs (`transcript_full.jsonl` -> fallback `transcript.jsonl`).
 * Supplements live ACP streaming so resumed sessions immediately display 5-part message composition.
 */
export class AntigravityTranscriptBreakdownTracker {
  private sessionId: string | undefined;
  private filePath: string | null = null;
  private readState = { offset: 0, remainder: '' };
  private messages = new TurnMessageAccumulator();
  private hasParsedData = false;

  reset(sessionId?: string) {
    this.sessionId = sessionId;
    this.filePath = null;
    this.readState = { offset: 0, remainder: '' };
    this.messages.reset();
    this.hasParsedData = false;
  }

  onCompacted() {
    this.messages.reset();
  }

  async refresh(logsDir: string | undefined, sessionId: string | undefined): Promise<DashboardContextBreakdown | undefined> {
    if (!logsDir || !sessionId) return undefined;
    if (this.sessionId !== sessionId) this.reset(sessionId);
    if (!this.filePath) {
      const full = path.join(logsDir, 'transcript_full.jsonl');
      const compact = path.join(logsDir, 'transcript.jsonl');
      try {
        await fs.stat(full);
        this.filePath = full;
      } catch {
        try {
          await fs.stat(compact);
          this.filePath = compact;
        } catch {
          return undefined;
        }
      }
    }
    const res = await readIncrementalLines(this.filePath, this.readState);
    if (res?.reset) this.messages.reset();
    if (res && res.lines.length > 0) {
      for (const line of res.lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let row: Record<string, any>;
        try {
          const parsed = JSON.parse(trimmed);
          if (!isRecord(parsed)) continue;
          row = parsed;
        } catch {
          continue;
        }
        this.hasParsedData = true;
        const stepType = typeof row.type === 'string' ? row.type.toUpperCase() : '';
        if (stepType.includes('COMPACT')) {
          this.messages.reset();
          if (typeof row.content === 'string') this.messages.addAssistantText(row.content);
          continue;
        }
        if (stepType === 'USER_INPUT' || row.source === 'USER_EXPLICIT') {
          if (typeof row.content === 'string') this.messages.addUserText(row.content);
          if (Array.isArray(row.images) && row.images.length > 0) {
            this.messages.addAttachmentCount(row.images.length);
          }
          continue;
        }
        if (stepType === 'PLANNER_RESPONSE') {
          if (typeof row.response === 'string') this.messages.addAssistantText(row.response);
          else if (typeof row.content === 'string') this.messages.addAssistantText(row.content);
          if (typeof row.thinking === 'string') this.messages.addAssistantText(row.thinking);
          if (Array.isArray(row.tool_calls) && row.tool_calls.length > 0) {
            this.messages.addToolCallPayload(row.tool_calls);
          }
          continue;
        }
        if (row.content !== undefined) {
          this.messages.addToolResultPayload(row.content);
        }
      }
    }
    if (!this.hasParsedData) return undefined;
    return this.messages.toBreakdown();
  }
}

/**
 * Branch-aware parser for Pi session JSONL files (`sessionFile`).
 * Follows `parentId` ancestry from the active leaf back to the latest `compaction` entry.
 */
export class PiSessionBreakdownTracker {
  private lastKey = '';
  private cached: DashboardContextBreakdown | undefined;

  reset() {
    this.lastKey = '';
    this.cached = undefined;
  }

  async refresh(sessionFile: string | undefined): Promise<DashboardContextBreakdown | undefined> {
    if (!sessionFile) return undefined;
    let statKey = '';
    try {
      const st = await fs.stat(sessionFile);
      if (!st.isFile() || st.size <= 0 || st.size > 16 * 1024 * 1024) return undefined;
      statKey = `${sessionFile}:${st.mtimeMs}:${st.size}`;
    } catch {
      return undefined;
    }
    if (statKey === this.lastKey && this.cached) return this.cached;

    let raw: string;
    try {
      raw = await fs.readFile(sessionFile, 'utf8');
    } catch {
      return this.cached;
    }

    const entries: Record<string, any>[] = [];
    const byId = new Map<string, Record<string, any>>();
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (!isRecord(parsed)) continue;
        entries.push(parsed);
        if (typeof parsed.id === 'string' && parsed.id) byId.set(parsed.id, parsed);
      } catch {
        /* Ignore malformed tail line. */
      }
    }
    if (entries.length === 0) return undefined;

    // Walk active branch from latest entry back to latest compaction or root.
    const chain: Record<string, any>[] = [];
    const hasIds = entries.some((e) => typeof e.id === 'string' && e.id);
    if (hasIds) {
      const visited = new Set<string>();
      let cur: Record<string, any> | undefined = entries[entries.length - 1];
      while (cur) {
        chain.push(cur);
        if (cur.type === 'compaction') break;
        const parentId = typeof cur.parentId === 'string' ? cur.parentId : undefined;
        if (!parentId || visited.has(parentId)) break;
        visited.add(parentId);
        cur = byId.get(parentId);
      }
      chain.reverse();
    } else {
      let startIdx = 0;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i]?.type === 'compaction') {
          startIdx = i;
          break;
        }
      }
      chain.push(...entries.slice(startIdx));
    }

    const acc = new TurnMessageAccumulator();
    for (const item of chain) {
      if (item.type === 'compaction') {
        if (typeof item.summary === 'string') acc.addAssistantText(item.summary);
        continue;
      }
      if (item.type === 'message' && isRecord(item.message)) {
        const msg = item.message;
        const role = typeof msg.role === 'string' ? msg.role : '';
        classifyAnthropicOrOpenAiContent(msg.content, role, acc);
      }
    }

    const breakdown = acc.toBreakdown();
    if (breakdown) {
      this.lastKey = statKey;
      this.cached = breakdown;
    }
    return this.cached;
  }
}
