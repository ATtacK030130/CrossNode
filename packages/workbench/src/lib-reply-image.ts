import type { AssistantImageAsset, ReplyImageSnapshot } from '../../contracts/src/assistant-output.ts';
import { fileRefFromHref } from './lib-file-refs.ts';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Validates an attachment asset URL (mirrors `assistantImageAssetUrl` in `ui-assistant-images.tsx`). */
export function validatedReplyImageAssetUrl(asset?: AssistantImageAsset): string | null {
  if (
    !asset ||
    typeof asset.asset_url !== 'string' ||
    !IMAGE_TYPES.has(asset.mime_type) ||
    !/^artifact_[a-zA-Z0-9_-]+$/.test(asset.artifact_id) ||
    !asset.asset_url.startsWith('/api/v1/attachments/') ||
    /[\\\s#]/.test(asset.asset_url)
  ) {
    return null;
  }
  try {
    const url = new URL(asset.asset_url, 'https://crossnode.invalid');
    const projects = url.searchParams.getAll('project_id');
    if (
      url.origin !== 'https://crossnode.invalid' ||
      url.pathname !== '/api/v1/attachments/' + asset.artifact_id ||
      projects.length !== 1 ||
      !projects[0] ||
      projects[0].length > 100 ||
      [...url.searchParams.keys()].some((key) => key !== 'project_id')
    ) {
      return null;
    }
    return url.pathname + '?' + url.searchParams.toString();
  } catch {
    return null;
  }
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

/**
 * Resolves a validated immutable snapshot URL for a Markdown reply image (`![alt](src)`).
 * Matches exact `src` first, then falls back to comparing `fileRefFromHref(entry.src)?.path`
 * against `normalizedPath` (including `/` slash normalization).
 */
export function findReplyImageSnapshotUrl(
  snapshots: ReadonlyArray<ReplyImageSnapshot> | undefined,
  src: string,
  normalizedPath?: string,
  validateAsset: (asset?: AssistantImageAsset) => string | null = validatedReplyImageAssetUrl,
): string | null {
  if (!snapshots?.length) return null;
  const exact = snapshots.find((entry) => entry.src === src);
  if (exact) return validateAsset(exact.asset);

  const targetPath = normalizedPath ?? fileRefFromHref(src)?.path;
  if (!targetPath) return null;

  let slashFallback: ReplyImageSnapshot | undefined;
  const normalizedTarget = normalizeSlashes(targetPath);
  for (const entry of snapshots) {
    const entryPath = fileRefFromHref(entry.src)?.path;
    if (!entryPath) continue;
    if (entryPath === targetPath) return validateAsset(entry.asset);
    if (!slashFallback && normalizeSlashes(entryPath) === normalizedTarget) {
      slashFallback = entry;
    }
  }
  return slashFallback ? validateAsset(slashFallback.asset) : null;
}

/** Builds a scoped cache key for live `files.preview` reads. */
export function replyPreviewCacheKey(path: string, scopeKey?: string): string {
  return scopeKey ? `${scopeKey}\0${path}` : path;
}
