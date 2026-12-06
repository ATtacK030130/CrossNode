import { t } from './lib-i18n.ts';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const codes = new Set(['BROWSER_PAGE_CHANGED', 'BROWSER_SNAPSHOT_REQUIRED', 'BROWSER_OWNER_CONTROLLED']);

/** DSH prefixes MCP failures with `Error: `; keep the original result on the step. */
export function parseToolResultJson(value: string): unknown {
  return JSON.parse(value.trim().replace(/^Error:\s*/, ''));
}

export function browserToolFailure(result: unknown): { code: string; detail: string; operationId?: string } | undefined {
  const visit = (value: unknown, depth: number, operationId?: string): ReturnType<typeof browserToolFailure> => {
    if (depth > 8) return;
    if (typeof value === 'string') {
      try { return visit(parseToolResultJson(value), depth + 1, operationId); } catch { return; }
    }
    if (!record(value)) return;
    // Unknown effects must stay unknown, even when their nested cause is a familiar error.
    if (value.status === 'unknown' || value.status === 'partial') return;
    if (typeof value.operation_id === 'string') operationId = value.operation_id;
    else if (typeof value.status === 'string' && typeof value.id === 'string') operationId = value.id;
    const error = record(value.error) ? value.error : undefined;
    if (error && typeof error.code === 'string' && codes.has(error.code)) {
      const code = error.code;
      const recovery = record(error.browser_recovery) ? error.browser_recovery : undefined;
      let detail = code === 'BROWSER_PAGE_CHANGED'
        ? t('页面已变化，本次未执行；请重新读取页面', 'Page changed; action not performed. Read the page again.')
        : code === 'BROWSER_SNAPSHOT_REQUIRED'
          ? t('缺少页面版本，本次未执行；请重新读取页面', 'Page revision missing; action not performed. Read the page again.')
          : t('用户正在操作浏览器，等待控制权返回', 'The user is using the browser; wait for control to return.');
      if (code === 'BROWSER_OWNER_CONTROLLED' && recovery?.action_executed === false)
        detail = t('用户正在操作浏览器，本次未执行；等待控制权返回', 'The user is using the browser; action not performed. Wait for control to return.');
      if (code !== 'BROWSER_OWNER_CONTROLLED' && recovery?.next_action === 'review_snapshot'
        && record(recovery.snapshot) && recovery.snapshot.page_changed !== true)
        detail = code === 'BROWSER_PAGE_CHANGED'
          ? t('页面已变化，本次未执行；已返回新快照', 'Page changed; action not performed. A fresh snapshot is available.')
          : t('缺少页面版本，本次未执行；已返回新快照', 'Page revision missing; action not performed. A fresh snapshot is available.');
      // Recovery state can change while the diagnostic snapshot is being read.
      if (recovery?.next_action === 'wait_for_owner')
        detail = code !== 'BROWSER_OWNER_CONTROLLED' || recovery.action_executed === false
          ? t('用户正在操作浏览器，本次未执行；等待控制权返回', 'The user is using the browser; action not performed. Wait for control to return.')
          : t('用户正在操作浏览器，等待控制权返回', 'The user is using the browser; wait for control to return.');
      const expected = recovery?.expected_revision ?? error.expected_revision;
      const current = recovery?.current_revision ?? error.current_revision;
      if (Number.isSafeInteger(expected) && Number.isSafeInteger(current))
        detail += t('（版本 {expected} → {current}）', ' (revision {expected} → {current})', {
          expected: expected as number, current: current as number,
        });
      return { code, detail, operationId };
    }
    // Only unwrap transport envelopes; do not interpret arbitrary page text as a failure.
    for (const key of ['data', 'result', 'structuredContent']) {
      const found = visit(value[key], depth + 1, operationId);
      if (found) return found;
    }
    if (Array.isArray(value.content)) for (const block of value.content) {
      if (record(block) && block.type === 'text') {
        const found = visit(block.text, depth + 1, operationId);
        if (found) return found;
      }
    }
  };
  return visit(result, 0);
}
