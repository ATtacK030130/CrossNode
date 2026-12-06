import { randomUUID } from 'node:crypto';
import type { ConsoleMessage, Dialog, Page, Request, Response } from 'playwright-core';
import { fail } from '../../contracts/src/index.ts';

export interface BrowserConsoleEntry {
  seq: number;
  level: 'error' | 'warning';
  text: string;
  url?: string;
  line?: number;
  at: string;
}

export interface BrowserPageErrorEntry {
  seq: number;
  message: string;
  stack?: string;
  at: string;
}

export interface BrowserFailedRequestEntry {
  seq: number;
  method: string;
  url: string;
  resource_type: string;
  status?: number;
  failure?: string;
  at: string;
}

export interface BrowserPendingDialog {
  id: string;
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  default_value: string;
  opened_at: string;
}

export interface BrowserDiagnosticsSummary {
  console_errors: BrowserConsoleEntry[];
  page_errors: BrowserPageErrorEntry[];
  failed_requests: BrowserFailedRequestEntry[];
  pending_dialog: BrowserPendingDialog | null;
  next_diag_seq: number;
  dropped: boolean;
}

interface StoredDialog {
  meta: BrowserPendingDialog;
  dialog: Dialog;
}

type TaggedDiagnostic =
  | { kind: 'console'; seq: number; entry: BrowserConsoleEntry }
  | { kind: 'page_error'; seq: number; entry: BrowserPageErrorEntry }
  | { kind: 'failed_request'; seq: number; entry: BrowserFailedRequestEntry };

const RING_BUFFER_CAPACITY = 50;
const CONSOLE_TEXT_LIMIT = 500;
const PAGE_ERROR_MESSAGE_LIMIT = 1000;
const PAGE_ERROR_STACK_LIMIT = 2000;
const FAILURE_TEXT_LIMIT = 300;
const DIALOG_MESSAGE_LIMIT = 1000;
const DIALOG_DEFAULT_VALUE_LIMIT = 500;
const DEFAULT_SNAPSHOT_LIMIT = 20;

function sanitizeText(raw: string, maxChars: number): string {
  // Strip non-printable ASCII control characters except tab and newline, normalize CRLF.
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1)}…`;
}

function sanitizeDiagnosticUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      // Strip userinfo (credentials), query string secrets, and fragment.
      return `${parsed.origin}${parsed.pathname}`;
    }
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    }
    if (parsed.protocol === 'file:') {
      return `file://${parsed.pathname}`;
    }
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
      return `${parsed.protocol}[redacted]`;
    }
    return sanitizeText(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, 300);
  } catch {
    // Strip query/hash/credentials heuristically for malformed URLs.
    const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
    const withoutAuth = withoutQuery.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]+@/, '$1');
    return sanitizeText(withoutAuth, 300);
  }
}

function sanitizeEmbeddedUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"'`<>)\]]+/gi, (match) => {
    let core = match;
    let suffix = '';
    // Preserve trailing V8 stack-frame :line:col (e.g. https://host/app.js?tok=1:42:15).
    const lineCol = /:(\d+):(\d+)$/.exec(core);
    if (lineCol) {
      suffix = lineCol[0];
      core = core.slice(0, -suffix.length);
    } else {
      const punct = /[.,;!?]+$/.exec(core);
      if (punct) {
        suffix = punct[0];
        core = core.slice(0, -suffix.length);
      }
    }
    return `${sanitizeDiagnosticUrl(core)}${suffix}`;
  });
}

function normalizeDialogType(raw: string): BrowserPendingDialog['type'] {
  if (raw === 'alert' || raw === 'confirm' || raw === 'prompt' || raw === 'beforeunload') {
    return raw;
  }
  return 'alert';
}

export class BrowserObserver {
  private readonly page: Page;
  private diagSeq = 0;
  private maxEvictedSeq = 0;
  private consoleEntries: BrowserConsoleEntry[] = [];
  private pageErrors: BrowserPageErrorEntry[] = [];
  private failedRequests: BrowserFailedRequestEntry[] = [];
  private pendingDialog: StoredDialog | null = null;
  private dialogWaiters = new Set<(dialog: BrowserPendingDialog) => void>();
  private disposed = false;

  private readonly onConsole: (msg: ConsoleMessage) => void;
  private readonly onPageError: (err: Error) => void;
  private readonly onRequestFailed: (req: Request) => void;
  private readonly onResponse: (res: Response) => void;
  private readonly onDialog: (dialog: Dialog) => void;

  constructor(page: Page) {
    this.page = page;

    this.onConsole = (msg: ConsoleMessage) => {
      if (this.disposed) return;
      const type = msg.type();
      if (type !== 'error' && type !== 'warning') return;
      const loc = msg.location();
      const sanitizedUrl = loc?.url ? sanitizeDiagnosticUrl(loc.url) : '';
      const entry: BrowserConsoleEntry = {
        seq: ++this.diagSeq,
        level: type,
        text: sanitizeText(sanitizeEmbeddedUrls(msg.text()), CONSOLE_TEXT_LIMIT),
        ...(sanitizedUrl ? { url: sanitizedUrl } : {}),
        ...(typeof loc?.lineNumber === 'number' && loc.lineNumber >= 0 && sanitizedUrl
          ? { line: loc.lineNumber }
          : {}),
        at: new Date().toISOString(),
      };
      this.pushRing(this.consoleEntries, entry);
    };

    this.onPageError = (err: Error) => {
      if (this.disposed) return;
      const message = sanitizeText(
        sanitizeEmbeddedUrls(err?.message || String(err)),
        PAGE_ERROR_MESSAGE_LIMIT,
      );
      const stack = err?.stack
        ? sanitizeText(sanitizeEmbeddedUrls(err.stack), PAGE_ERROR_STACK_LIMIT)
        : undefined;
      const entry: BrowserPageErrorEntry = {
        seq: ++this.diagSeq,
        message,
        ...(stack ? { stack } : {}),
        at: new Date().toISOString(),
      };
      this.pushRing(this.pageErrors, entry);
    };

    this.onRequestFailed = (req: Request) => {
      if (this.disposed) return;
      const failureText = req.failure()?.errorText;
      const entry: BrowserFailedRequestEntry = {
        seq: ++this.diagSeq,
        method: req.method(),
        url: sanitizeDiagnosticUrl(req.url()),
        resource_type: req.resourceType(),
        ...(failureText ? { failure: sanitizeText(failureText, FAILURE_TEXT_LIMIT) } : {}),
        at: new Date().toISOString(),
      };
      this.pushRing(this.failedRequests, entry);
    };

    this.onResponse = (res: Response) => {
      if (this.disposed) return;
      const status = res.status();
      if (status < 400) return;
      const req = res.request();
      const statusText = res.statusText();
      const entry: BrowserFailedRequestEntry = {
        seq: ++this.diagSeq,
        method: req.method(),
        url: sanitizeDiagnosticUrl(res.url()),
        resource_type: req.resourceType(),
        status,
        ...(statusText ? { failure: sanitizeText(statusText, FAILURE_TEXT_LIMIT) } : {}),
        at: new Date().toISOString(),
      };
      this.pushRing(this.failedRequests, entry);
    };

    this.onDialog = (dialog: Dialog) => {
      if (this.disposed) {
        void dialog.dismiss().catch(() => {});
        return;
      }
      // Clear any stale previous dialog reference safely so we never leak an unclosed modal.
      if (this.pendingDialog) {
        const stale = this.pendingDialog;
        this.pendingDialog = null;
        void stale.dialog.dismiss().catch(() => {});
      }
      const meta: BrowserPendingDialog = {
        id: `dlg_${randomUUID().slice(0, 12)}`,
        type: normalizeDialogType(dialog.type()),
        message: sanitizeText(dialog.message(), DIALOG_MESSAGE_LIMIT),
        default_value: sanitizeText(dialog.defaultValue(), DIALOG_DEFAULT_VALUE_LIMIT),
        opened_at: new Date().toISOString(),
      };
      this.pendingDialog = { meta, dialog };
      for (const waiter of this.dialogWaiters) {
        try { waiter({ ...meta }); } catch {}
      }
      this.dialogWaiters.clear();
    };

    this.page.on('console', this.onConsole);
    this.page.on('pageerror', this.onPageError);
    this.page.on('requestfailed', this.onRequestFailed);
    this.page.on('response', this.onResponse);
    this.page.on('dialog', this.onDialog);
  }

  private pushRing<T extends { seq: number }>(buffer: T[], entry: T): void {
    buffer.push(entry);
    while (buffer.length > RING_BUFFER_CAPACITY) {
      const evicted = buffer.shift();
      if (evicted && evicted.seq > this.maxEvictedSeq) {
        this.maxEvictedSeq = evicted.seq;
      }
    }
  }

  getPendingDialog(): BrowserPendingDialog | null {
    return this.pendingDialog ? { ...this.pendingDialog.meta } : null;
  }

  /** Subscribes for the next dialog open event; returns an unsubscribe callback. */
  onDialogOpened(listener: (dialog: BrowserPendingDialog) => void): () => void {
    this.dialogWaiters.add(listener);
    return () => {
      this.dialogWaiters.delete(listener);
    };
  }

  async resolveDialog(accept: boolean, promptText?: string): Promise<BrowserPendingDialog> {
    const current = this.pendingDialog;
    if (!current) {
      fail('NOT_FOUND', 'No pending browser dialog.');
    }
    this.pendingDialog = null;
    if (accept) {
      if (current.meta.type === 'prompt' && promptText !== undefined) {
        await current.dialog.accept(promptText);
      } else {
        await current.dialog.accept();
      }
    } else {
      await current.dialog.dismiss();
    }
    return { ...current.meta };
  }

  snapshot(afterSeq?: number, limit?: number): BrowserDiagnosticsSummary {
    const cursor = Math.max(0, Math.floor(afterSeq ?? 0));
    const cap = Math.max(0, Math.floor(limit ?? DEFAULT_SNAPSHOT_LIMIT));

    const combined: TaggedDiagnostic[] = [];
    for (const entry of this.consoleEntries) {
      if (entry.seq > cursor) {
        combined.push({ kind: 'console', seq: entry.seq, entry: { ...entry } });
      }
    }
    for (const entry of this.pageErrors) {
      if (entry.seq > cursor) {
        combined.push({ kind: 'page_error', seq: entry.seq, entry: { ...entry } });
      }
    }
    for (const entry of this.failedRequests) {
      if (entry.seq > cursor) {
        combined.push({ kind: 'failed_request', seq: entry.seq, entry: { ...entry } });
      }
    }

    combined.sort((a, b) => a.seq - b.seq);
    // When no cursor is provided, return the most recent `cap` entries so fresh
    // snapshots never get stuck behind old errors; with an explicit cursor,
    // paginate forward from `afterSeq`.
    const sliced =
      afterSeq === undefined && combined.length > cap
        ? combined.slice(-cap)
        : combined.slice(0, cap);

    const consoleErrors: BrowserConsoleEntry[] = [];
    const pageErrors: BrowserPageErrorEntry[] = [];
    const failedRequests: BrowserFailedRequestEntry[] = [];

    for (const item of sliced) {
      if (item.kind === 'console') consoleErrors.push(item.entry);
      else if (item.kind === 'page_error') pageErrors.push(item.entry);
      else failedRequests.push(item.entry);
    }

    const nextDiagSeq =
      sliced.length > 0
        ? sliced[sliced.length - 1]!.seq
        : Math.max(cursor, this.diagSeq);

    const dropped = this.maxEvictedSeq > cursor;

    return {
      console_errors: consoleErrors,
      page_errors: pageErrors,
      failed_requests: failedRequests,
      pending_dialog: this.pendingDialog ? { ...this.pendingDialog.meta } : null,
      next_diag_seq: nextDiagSeq,
      dropped,
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.page.off('console', this.onConsole);
      this.page.off('pageerror', this.onPageError);
      this.page.off('requestfailed', this.onRequestFailed);
      this.page.off('response', this.onResponse);
      this.page.off('dialog', this.onDialog);
    } catch {
      // Page may already be closed.
    }
    const pending = this.pendingDialog;
    this.pendingDialog = null;
    if (pending) {
      await pending.dialog.dismiss().catch(() => {});
    }
  }
}
