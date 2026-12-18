import type { Host } from '../../p0-host/src/host.ts';
import { fail } from '../../contracts/src/index.ts';
import { normalizeToolResult } from '../../mcp-bridge/src/content.ts';
import type { Artifacts } from './artifacts.ts';

export interface ToolImageReceipt {
  version: 1;
  source: 'host_tool_receipt';
  receipt_id: string;
  request_id: string;
  images: Array<{
    path: string;
    artifact: { id: string; sha256: string; mime_type: string; bytes: number };
  }>;
}

/** Persist exactly the image bytes returned by an already-authorized Host tool.
 * No source path is reread, and this reference grants no additional tool scope. */
export async function captureToolImageReceipt(
  artifacts: Artifacts,
  host: Host,
  input: { tool: string; input: Record<string, unknown>; result: unknown; request_id?: string; grant_id: string },
): Promise<ToolImageReceipt | undefined> {
  if (input.tool !== 'images_read' || !input.request_id ||
      !/^[a-f0-9-]{36}$/i.test(input.request_id)) return;
  const normalized = normalizeToolResult(input.tool, input.result);
  if (normalized.isError || !normalized.images.length) return;
  const data = normalized.metadata.data as { frames: Array<{ source_path?: string }> };
  const paths = input.input.paths;
  if (!Array.isArray(paths) || paths.length !== normalized.images.length ||
      paths.some(value => typeof value !== 'string'))
    fail('INVALID_IMAGE_RESULT', 'Host image paths do not match the returned image batch.');
  const images = normalized.images.map((image, index) => ({
    image,
    path: data.frames[index]?.source_path || String(paths[index]),
  }));
  const receiptId = input.grant_id + '/' + input.request_id;
  const projection: ToolImageReceipt = {
    version: 1, source: 'host_tool_receipt', receipt_id: receiptId,
    request_id: input.request_id, images: [],
  };
  for (const { image, path } of images) {
    const artifact = await artifacts.importFile(host, path.replaceAll('\\', '/').split('/').at(-1) || 'tool-image',
      image.mimeType, image.data, 'tool_image');
    // Both routes independently verify their bytes. Never substitute a new file preview.
    if (artifact.hash.replace(/^sha256:/, '') !== image.sha256.replace(/^sha256:/, '') || artifact.bytes !== image.bytes)
      fail('INVALID_IMAGE_RESULT', 'Stored tool image differs from the model image.');
    projection.images.push({ path, artifact: {
      id: artifact.id, sha256: artifact.hash, mime_type: image.mimeType, bytes: image.bytes,
    } });
  }
  return projection;
}
