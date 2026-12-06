import { randomUUID } from 'node:crypto';
import type { SubagentPolicy } from './profile.ts';

export interface ClaudeTurnSettings { model?: string; reasoningEffort?: string; subagentPolicy?: SubagentPolicy }

/** Only inference keys enter this session-only overlay; never settings files or permissions. */
export class ClaudeLiveSettings {
  private selection: ClaudeTurnSettings;
  private pending?: { id: string; finish: (accepted: boolean) => void };
  private send: (frame: unknown) => void;
  private timeoutMs: number;
  constructor(initial: ClaudeTurnSettings, send: (frame: unknown) => void,
    timeoutMs = 5000) { this.selection = { ...initial }; this.send = send; this.timeoutMs = timeoutMs; }

  receive(frame: Record<string, any>): boolean {
    if (frame.type !== 'control_response' || !this.pending || frame.response?.request_id !== this.pending.id) return false;
    this.pending.finish(frame.response.subtype === 'success');
    return true;
  }
  close() { this.pending?.finish(false); }
  hasInferenceChanges(next: ClaudeTurnSettings): boolean {
    return next.model !== this.selection.model || next.reasoningEffort !== this.selection.reasoningEffort;
  }

  async apply(next: ClaudeTurnSettings, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    if (this.pending) throw new Error('Claude inference settings are already being updated.');
    const modelChanged = next.model !== this.selection.model;
    const effortChanged = next.reasoningEffort !== this.selection.reasoningEffort;
    if (!modelChanged && !effortChanged) return true;
    // Native null resets to the model's built-in default, not the selected
    // user's startup settings. Reopen with omitted options for that transition.
    if ((modelChanged && next.model === undefined) || (effortChanged && next.reasoningEffort === undefined)) return false;
    if (next.reasoningEffort !== undefined && !['low', 'medium', 'high', 'xhigh', 'max'].includes(next.reasoningEffort)) return false;
    const settings = {
      ...(modelChanged ? { model: next.model } : {}),
      ...((effortChanged || modelChanged) && next.reasoningEffort !== undefined ? { effortLevel: next.reasoningEffort } : {}),
    };
    const accepted = await new Promise<boolean>(resolve => {
      const id = 'crossnode-inference-' + randomUUID();
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending = undefined;
        resolve(ok);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, this.timeoutMs);
      this.pending = { id, finish };
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      try { this.send({ type: 'control_request', request_id: id, request: { subtype: 'apply_flag_settings', settings } }); }
      catch { finish(false); }
    });
    if (accepted && !signal.aborted) this.selection = { ...next };
    return accepted && !signal.aborted;
  }
}
