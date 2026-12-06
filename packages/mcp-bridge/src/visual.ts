import { toolMcpResult } from './content.ts';

/** Keep base64 out of text/structured output: the model receives image content blocks. */
export function visualMcpResult(value: unknown) {
  return toolMcpResult('visual_capture', value);
}
