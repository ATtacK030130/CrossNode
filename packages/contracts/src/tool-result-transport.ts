/** Negotiated only by durable clients; older peers retain the JSON response. */
export const TOOL_RESULT_TRANSPORT = 'chunks-v1';
export const TOOL_RESULT_CHUNK_BYTES = 128 * 1024;
/** Independent blocks keep offsets and integrity hashes in original byte units. */
export const TOOL_RESULT_ENCODING = 'br';

export interface ToolReceiptManifest {
  version: 1;
  request_id: string;
  receipt_sha256: string;
  total_bytes: number;
  chunk_bytes: number;
}
