import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

// agy 1.5.x hands image requests to its built-in `image-generator` subagent. ACP only
// shows the parent's `invoke_subagent` call; neither the subagent's `generate_image`
// call nor any image bytes cross ACP. The subagent saves each result at the top level
// of the parent conversation's brain directory (user uploads live in `.user_uploaded`).
// Verified with Windows CLI 1.5.9: .scratch/antigravity-imagegen-20261117/.

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue => !!value && typeof value === 'object' && !Array.isArray(value);
const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif)$/i;
const MAX_TRACKED = 4096;
// image-generator names each result `<slug>_<save time in epoch ms>.<ext>` (older agy:
// `media_<ms>_<hex>.<ext>`). The parent agent can also write into its own brain directory,
// e.g. a downscaled preview it embeds in its Markdown reply; those are not native output and
// surfacing them showed the same picture twice (verified 2026-12-04, agy 1.5.x).
const GENERATED_NAME = /(?:^|_)(\d{13})(?:_[0-9a-f]{6,})?\.(?:png|jpe?g|webp|gif)$/i;
const GENERATED_NAME_CLOCK_SKEW_MS = 10 * 60_000;

/** True when a brain-directory file name carries image-generator's own save timestamp. */
export function isAntigravityGeneratedImageName(name: string, mtimeMs: number): boolean {
  const match = GENERATED_NAME.exec(name);
  return !!match && Math.abs(Number(match[1]) - mtimeMs) <= GENERATED_NAME_CLOCK_SKEW_MS;
}

export const antigravityBrainDirectory = (geminiDir: string, appDataDir: string, sessionId: string) =>
  path.join(geminiDir, appDataDir, 'brain', sessionId);

/** True for an ACP tool update that starts native image generation in this conversation. */
export function isAntigravityImageGeneration(update: unknown): boolean {
  if (!record(update) || !['tool_call', 'tool_call_update'].includes(update.sessionUpdate as string)) return false;
  if (update.name === 'generate_image') return true;
  if (update.name !== 'invoke_subagent') return false;
  return [update.args, update.rawInput].some(input => record(input) && input.TypeName === 'image-generator');
}

/** New top-level image-generator files in one brain directory, each reported once per runtime. */
export class AntigravityGeneratedImages {
  private readonly seen = new Set<string>();
  readonly directory: string;
  constructor(directory: string) { this.directory = directory; }

  private async list() {
    let entries: import('node:fs').Dirent[];
    try { entries = await fs.readdir(this.directory, { withFileTypes: true }); }
    catch { return []; }
    const files: Array<{ key: string; name: string; path: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !IMAGE_FILE.test(entry.name)) continue;
      const filename = path.join(this.directory, entry.name);
      const stat = await fs.lstat(filename).catch(() => undefined);
      if (!stat?.isFile() || !isAntigravityGeneratedImageName(entry.name, stat.mtimeMs)) continue;
      files.push({ key: `${entry.name}:${stat.size}:${stat.mtimeMs}`, name: entry.name, path: filename, mtimeMs: stat.mtimeMs });
    }
    return files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  }

  /** Existing (e.g. resumed) images are history, never output of the next turn. */
  async baseline() {
    for (const file of await this.list()) this.remember(file.key);
  }

  async collect(): Promise<Array<{ id: string; path: string }>> {
    const found: Array<{ id: string; path: string }> = [];
    for (const file of await this.list()) {
      if (this.seen.has(file.key)) continue;
      this.remember(file.key);
      found.push({ id: 'antigravity:' + createHash('sha256').update(this.directory + '\0' + file.key).digest('hex').slice(0, 32), path: file.path });
    }
    return found;
  }

  private remember(key: string) {
    if (this.seen.size >= MAX_TRACKED) this.seen.delete(this.seen.values().next().value as string);
    this.seen.add(key);
  }
}
