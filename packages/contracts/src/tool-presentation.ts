/** Presentation never changes the durable operation or its execution identity. */
export const compactDefaultTools = new Set([
  'changes_apply',
  'changes_restore',
  'commands_start',
  'commands_exec',
  'commands_cancel',
  'commands_status',
  'operations_get',
  'operations_lookup',
  'browser_action',
  'browser_batch',
  'browser_navigate',
]);
const isRecord = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function executionArguments(tool: string, input: Record<string, unknown>) {
  const args = { ...input };
  delete args.response_detail;
  if (tool === 'commands_start' || tool === 'commands_exec') delete args.wait_ms;
  if (tool === 'browser_action' || tool === 'browser_batch' || tool === 'browser_navigate') delete args.snapshot;
  return args;
}

export function agentArguments(tool: string, input: Record<string, unknown>) {
  const args = { ...input };
  if (compactDefaultTools.has(tool) && args.response_detail === undefined)
    args.response_detail = 'compact';
  if (tool === 'browser_snapshot' && args.detail === undefined) args.detail = 'compact';
  if ((tool === 'browser_action' || tool === 'browser_batch' || tool === 'browser_navigate') && args.snapshot === undefined)
    args.snapshot = { detail: args.response_detail === 'full' ? 'full' : 'compact' };
  return args;
}

type Output = { stdout: string; stderr: string; truncated: boolean };
export function presentToolResult(
  tool: string,
  value: unknown,
  detail: 'full' | 'compact',
  liveOutput?: Output,
): unknown {
  if (detail === 'full' || !isRecord(value) || !isRecord(value.data)) return value;
  const project = (operation: unknown): unknown => {
    if (
      !isRecord(operation) ||
      typeof operation.id !== 'string' ||
      typeof operation.status !== 'string'
    )
      return operation;
    const result = isRecord(operation.result)
      ? operation.result
      : ['commands_start', 'commands_exec'].includes(operation.tool)
        ? {}
        : null;
    if (!result) return operation;
    let projected: Record<string, unknown>;
    if (operation.tool === 'changes_apply') {
      projected = { ...result };
      if (Array.isArray(result.files))
        projected.files = result.files.map((file: unknown) => {
          if (!isRecord(file)) return file;
          const { diff, ...metadata } = file;
          return { ...metadata, ...(typeof diff === 'string' ? { diff_chars: diff.length } : {}) };
        });
    } else if (['commands_start','commands_exec'].includes(operation.tool)) {
      projected = Object.fromEntries(
        Object.entries(result).filter(([key]) => !['stdout', 'stderr'].includes(key)),
      );
      const output = liveOutput ?? {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        truncated: result.truncated ?? false,
      };
      projected.exit_code = result.exit_code ?? null;
      projected.output = {
        stdout_end_offset: output.stdout.length,
        stderr_end_offset: output.stderr.length,
        offset_unit: 'utf16_code_units',
        truncated: output.truncated,
        read_tool: 'commands_output',
      };
    } else if (operation.tool === 'browser_action' || operation.tool === 'browser_batch' || operation.tool === 'browser_navigate') {
      if (tool === 'browser_action' || tool === 'browser_batch' || tool === 'browser_navigate') {
        if (result.detail === 'compact') return operation;
        const text = typeof result.text === 'string' ? result.text : '';
        const elements = Array.isArray(result.elements) ? result.elements : [];
        const { browser_events, ...metadata } = result;
        projected = {
          ...metadata,
          detail: 'compact',
          text: text.slice(0, 6000),
          elements: elements.slice(0, 60),
          truncated: Boolean(result.truncated) || text.length > 6000,
          text_truncated: Boolean(result.text_truncated) || text.length > 6000,
          elements_truncated: Boolean(result.elements_truncated) || elements.length > 60,
        };
      } else
        projected = Object.fromEntries(
          Object.entries(result).filter(
            ([key]) => !['text', 'tree', 'elements', 'refs', 'browser_events'].includes(key),
          ),
        );
    } else return operation;
    return {
      ...operation,
      result: projected,
      details_available: true,
      details_tool: operation.tool === 'changes_apply' ? 'changes_get' : 'operations_get',
      response_detail: 'compact',
    };
  };
  return {
    ...value,
    data:
      tool === 'operations_lookup'
        ? { ...value.data, operation: project(value.data.operation) }
        : project(value.data),
  };
}
