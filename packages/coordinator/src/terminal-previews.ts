import type { Backend } from './backend.ts';
import type { BrowserTaskTarget } from './task-browser-contracts.ts';
import type { TerminalPreviewOrigin } from './task-browsers.ts';
import { localPlatformNodeLabel } from './browser-diagnostics.ts';
import { fail } from '../../contracts/src/index.ts';

interface PreviewOwner {
  projectId: string;
  nodeId?: string;
  terminalId: string;
  browserId: string;
  target: BrowserTaskTarget;
}
interface ForwardEntry {
  projectId: string;
  nodeId: string;
  terminalId: string;
  target: BrowserTaskTarget;
  holders: Set<string>;
  abort: AbortController;
  forward: Promise<{ localPort: number; close(): Promise<void> }>;
}

export class TerminalPreviews {
  private forwards = new Map<string, ForwardEntry>();
  private pending = new Set<PreviewOwner & { cancelled: boolean }>();
  private nodeRevisions = new Map<string, number>();
  private closing = false;
  private backend: Backend;
  constructor(backend: Backend) {
    this.backend = backend;
  }
  async open(p: {
    project_id: string;
    target: BrowserTaskTarget;
    terminal_id: string;
    id: string;
    url: string;
    native_view?: boolean;
  }) {
    if (this.closing) fail('BUSY', 'Terminal preview service is closing.');
    // Register before the first await, so closing a chat cannot miss a pending lookup.
    const operation: PreviewOwner & { cancelled: boolean } = {
      projectId: p.project_id,
      terminalId: p.terminal_id,
      browserId: p.id,
      target: { ...p.target },
      cancelled: false,
    };
    const initialNodeRevisions = new Map(this.nodeRevisions);
    this.pending.add(operation);
    const assertOpen = () => {
      if (
        this.closing ||
        operation.cancelled ||
        (operation.nodeId &&
          (this.nodeRevisions.get(operation.nodeId) ?? 0) !==
            (initialNodeRevisions.get(operation.nodeId) ?? 0))
      )
        fail('CANCELLED', 'Terminal preview was closed.');
    };
    try {
      const terminal = await this.backend.terminals.get({
        project_id: p.project_id,
        target: p.target,
        terminal_id: p.terminal_id,
      });
      operation.nodeId = terminal.node_id;
      assertOpen();
      let target: URL;
      try {
        target = new URL(p.url);
      } catch {
        fail('INVALID_REQUEST', 'Enter a valid development server address.');
      }
      if (
        !['http:', 'https:'].includes(target.protocol) ||
        target.username ||
        target.password ||
        !['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]'].includes(target.hostname)
      )
        fail('SCOPE_DENIED', 'Open a local development server URL from this terminal.');
      const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
      if (port < 1 || port > 65535) fail('INVALID_REQUEST', 'Invalid development server port.');
      const normalizedLogical = new URL(target.href);
      if (normalizedLogical.hostname === '0.0.0.0') normalizedLogical.hostname = '127.0.0.1';
      if (normalizedLogical.hostname === '[::]') normalizedLogical.hostname = '[::1]';
      const originalOrigin = normalizedLogical.origin;
      const terminalName =
        typeof (terminal as { name?: unknown }).name === 'string' && (terminal as { name?: string }).name
          ? (terminal as { name: string }).name
          : undefined;
      let nodeLabel = localPlatformNodeLabel();
      if (terminal.node_id !== 'local') {
        try {
          const node = (this.backend.nodes as { get?: (id: string) => { name?: string } })?.get?.(terminal.node_id);
          nodeLabel = node?.name || terminal.node_id;
        } catch {
          nodeLabel = terminal.node_id;
        }
      }
      let createdForward: string | undefined;
      let activeForward: { key: string; entry: ForwardEntry } | undefined;
      if (terminal.node_id === 'local') {
        if (target.hostname === '0.0.0.0') target.hostname = '127.0.0.1';
        if (target.hostname === '[::]') target.hostname = '[::1]';
      } else {
        const destination =
          target.hostname === '[::1]' || target.hostname === '[::]' ? '::1' : '127.0.0.1';
        const key = [p.project_id, p.terminal_id, p.id, terminal.node_id, destination, port].join(
          '/',
        );
        let entry = this.forwards.get(key);
        if (!entry) {
          const abort = new AbortController();
          const forward = (async () => {
            await this.backend.nodes.ensureConnected(terminal.node_id, abort.signal);
            abort.signal.throwIfAborted();
            return this.backend.nodes.forwardToRemote(terminal.node_id, port, {
              project_id: p.project_id,
              signal: abort.signal,
              host: destination,
            });
          })();
          entry = {
            projectId: p.project_id,
            nodeId: terminal.node_id,
            terminalId: p.terminal_id,
            target: { ...p.target },
            holders: new Set([p.id]),
            abort,
            forward,
          };
          this.forwards.set(key, entry);
          createdForward = key;
          void forward.catch(() => {
            if (this.forwards.get(key) === entry) this.forwards.delete(key);
          });
        } else {
          entry.holders.add(p.id);
        }
        const forward = await entry.forward;
        if (operation.cancelled || this.closing || this.forwards.get(key) !== entry) {
          await forward.close();
          fail('CANCELLED', 'Terminal preview was closed.');
        }
        activeForward = { key, entry };
        target.hostname = '127.0.0.1';
        target.port = String(forward.localPort);
      }
      const provenance: TerminalPreviewOrigin = {
        kind: terminal.node_id === 'local' ? 'terminal_local' : 'terminal_remote',
        node_id: terminal.node_id,
        node_label: nodeLabel,
        terminal_id: p.terminal_id,
        ...(terminalName ? { terminal_name: terminalName } : {}),
        original_origin: originalOrigin,
        original_port: port,
        forwarded: terminal.node_id !== 'local',
      };
      try {
        const host = this.backend.requireOpen(p.project_id);
        return await this.backend.taskBrowsers.open(
          host,
          p.target,
          { id: p.id, url: target.href, ...(p.native_view && !provenance.forwarded ? { native_view: true } : {}) },
          () => {
            assertOpen();
            if (activeForward && this.forwards.get(activeForward.key) !== activeForward.entry)
              fail('CANCELLED', 'Terminal preview was closed.');
            this.backend.taskBrowsers.assertTarget(host, p.target);
          },
          true,
          undefined,
          provenance,
        );
      } catch (error) {
        if (createdForward && activeForward) {
          const entry = activeForward.entry;
          entry.holders.delete(p.id);
          if (entry.holders.size === 0) {
            if (this.forwards.get(createdForward) === entry) this.forwards.delete(createdForward);
            entry.abort.abort();
            await entry.forward.then((forward) => forward.close()).catch(() => {});
          }
        }
        throw error;
      }
    } catch (error) {
      assertOpen();
      throw error;
    } finally {
      this.pending.delete(operation);
    }
  }
  /**
   * Grants a webpage-spawned child tab shared ownership of its parent's active remote forward
   * so closing either tab keeps the tunnel alive until the last holder closes.
   */
  retainForChildBrowser(
    projectId: string,
    parentBrowserId: string,
    childBrowserId: string,
    scope?: { target?: BrowserTaskTarget; terminalId?: string },
  ): boolean {
    if (this.closing) return false;
    for (const entry of this.forwards.values()) {
      if (
        entry.projectId === projectId &&
        !entry.abort.signal.aborted &&
        entry.holders.has(parentBrowserId) &&
        (!scope?.target ||
          (entry.target.kind === scope.target.kind && entry.target.id === scope.target.id)) &&
        (!scope?.terminalId || entry.terminalId === scope.terminalId)
      ) {
        entry.holders.add(childBrowserId);
        return true;
      }
    }
    return false;
  }
  hasActiveForward(projectId: string, browserId: string): boolean {
    for (const entry of this.forwards.values()) {
      if (entry.projectId === projectId && entry.holders.has(browserId) && !entry.abort.signal.aborted) {
        return true;
      }
    }
    return false;
  }
  private async closeWhere(match: (entry: Omit<PreviewOwner, 'browserId'>) => boolean) {
    for (const operation of this.pending) if (match(operation)) operation.cancelled = true;
    const pending: Promise<unknown>[] = [];
    for (const [key, entry] of this.forwards)
      if (match(entry)) {
        this.forwards.delete(key);
        entry.abort.abort();
        const taskBrowsers = this.backend.taskBrowsers as
          | { notifyForwardClosed?: (projectId: string, browserId: string) => void }
          | undefined;
        for (const holderId of entry.holders) {
          taskBrowsers?.notifyForwardClosed?.(entry.projectId, holderId);
        }
        entry.holders.clear();
        pending.push(entry.forward.then((forward) => forward.close()).catch(() => {}));
      }
    await Promise.all(pending);
  }
  closeTerminal(id: string) {
    return this.closeWhere((entry) => entry.terminalId === id);
  }
  async closeBrowser(projectId: string, browserId: string) {
    for (const operation of this.pending) {
      if (operation.projectId === projectId && operation.browserId === browserId) {
        operation.cancelled = true;
      }
    }
    const pending: Promise<unknown>[] = [];
    for (const [key, entry] of this.forwards) {
      if (entry.projectId === projectId && entry.holders.has(browserId)) {
        entry.holders.delete(browserId);
        if (entry.holders.size === 0) {
          this.forwards.delete(key);
          entry.abort.abort();
          (
            this.backend.taskBrowsers as { notifyForwardClosed?: (projectId: string, browserId: string) => void }
          )?.notifyForwardClosed?.(entry.projectId, browserId);
          pending.push(entry.forward.then((forward) => forward.close()).catch(() => {}));
        }
      }
    }
    await Promise.all(pending);
  }
  closeTarget(scope: { project_id: string; target: BrowserTaskTarget }) {
    return this.closeWhere(
      (entry) =>
        entry.projectId === scope.project_id &&
        entry.target.kind === scope.target.kind &&
        entry.target.id === scope.target.id,
    );
  }
  closeProject(id: string) {
    return this.closeWhere((entry) => entry.projectId === id);
  }
  closeNode(id: string) {
    this.nodeRevisions.set(id, (this.nodeRevisions.get(id) ?? 0) + 1);
    return this.closeWhere((entry) => entry.nodeId === id);
  }
  close() {
    this.closing = true;
    return this.closeWhere(() => true);
  }
}
