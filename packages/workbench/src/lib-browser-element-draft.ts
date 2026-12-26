import { useEffect, useRef, type RefObject } from 'react';
import { t as tr } from './lib-i18n.ts';
import type { ChatAttachment } from './lib-chat-attachments.ts';
import {
  formatBrowserDestination,
  formatPreviewOriginBadge,
  type BrowserPreviewProvenance,
} from './lib-browser-diagnostics.ts';

export type BrowserElementTarget = { kind: 'conversation' | 'team_conversation'; id: string };

export interface PickedElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PickedElement {
  pick_id: string;
  browser_id: string;
  page_revision: number;
  viewport_epoch: number;
  viewport: { width: number; height: number; device_scale_factor: number };
  url: string;
  pathname: string;
  page_title: string;
  tag: string;
  role?: string;
  name: string;
  selector?: string;
  rect: PickedElementRect;
  cross_origin_frame?: boolean;
  captured_at: string;
}

export interface BrowserPickerState {
  active: boolean;
  strategy?: 'overlay' | 'dom' | 'stream';
  page_revision: number;
  viewport_epoch: number;
  picked: PickedElement | null;
}

export interface BrowserElementDraftPayload {
  project_id: string;
  target: BrowserElementTarget;
  pick_id: string;
  text: string;
  screenshot?: ChatAttachment | null;
}

export type BrowserElementDraftResult =
  | { ok: true; attachment_skipped?: string }
  | { ok: false; reason: 'empty' | 'too_large' | 'no_composer' | 'uncertain' };

export function formatPickedElementSummary(
  picked: PickedElement,
  preview?: BrowserPreviewProvenance,
): string {
  const elementLabel = picked.name ? `${picked.tag}「${picked.name}」` : picked.tag;
  const sourceLabel = preview
    ? formatPreviewOriginBadge(preview).label
    : formatBrowserDestination(picked.url) || picked.page_title || tr('网页', 'Web page');
  const pathPart = picked.pathname && picked.pathname !== '/' ? picked.pathname : '/';
  if (preview) {
    return `${elementLabel} · ${sourceLabel} · ${pathPart}`;
  }
  return `${elementLabel} · ${sourceLabel}`;
}

/**
 * Formats a concise, readable, non-executable page element reference for the composer draft.
 * Never includes raw viewport bounding boxes as click commands, input values, or raw HTML.
 */
export function formatPickedElementDraft(
  picked: PickedElement,
  preview?: BrowserPreviewProvenance,
): string {
  const summary = formatPickedElementSummary(picked, preview);
  const lines = [`[${tr('网页元素引用', 'Page element')}] ${summary}`];
  if (picked.url) {
    lines.push(`- ${tr('页面', 'Page')}: ${picked.url}`);
  }
  if (picked.role && picked.role !== picked.tag) {
    lines.push(`- ${tr('角色', 'Role')}: ${picked.role}`);
  }
  if (picked.selector && !picked.cross_origin_frame) {
    lines.push(`- ${tr('选择器', 'Selector')}: \`${picked.selector}\``);
  }
  if (picked.cross_origin_frame) {
    lines.push(
      `- ${tr('说明', 'Note')}: ${tr(
        '元素位于跨域子框架内，仅保留页面级引用；如需操作请先重新观察页面。',
        'Element is inside a cross-origin frame; only page-level context is attached.',
      )}`,
    );
  }
  return lines.join('\n');
}

export function appendBrowserElementText(
  draft: string,
  referenceText: string,
  maximum: number,
): { ok: true; text: string } | { ok: false; reason: 'empty' | 'too_large' } {
  const cleaned = referenceText.trim();
  if (!cleaned) return { ok: false, reason: 'empty' };
  const combined = draft + (draft ? '\n\n' : '') + cleaned;
  if (combined.length > maximum) return { ok: false, reason: 'too_large' };
  return { ok: true, text: combined };
}

type Receiver = {
  projectId: string;
  target: BrowserElementTarget;
  visible(): boolean;
  accept(payload: BrowserElementDraftPayload): BrowserElementDraftResult;
};

const receivers = new Map<string, Receiver>();
const channelName = 'crossnode-browser-element-v1';
let channel: BroadcastChannel | null = null;
let windowId: string | undefined;
const uid = () => crypto.randomUUID();

function receiverScope(receiver: Receiver, payload: Pick<BrowserElementDraftPayload, 'project_id' | 'target'>) {
  return (
    receiver.projectId === payload.project_id &&
    receiver.target.kind === payload.target.kind &&
    receiver.target.id === payload.target.id
  );
}

function validScope(value: unknown): value is Pick<BrowserElementDraftPayload, 'project_id' | 'target'> {
  if (!value || typeof value !== 'object') return false;
  const input = value as BrowserElementDraftPayload;
  return (
    typeof input.project_id === 'string' &&
    input.project_id.length > 0 &&
    input.project_id.length <= 200 &&
    Boolean(input.target) &&
    ['conversation', 'team_conversation'].includes(input.target.kind) &&
    typeof input.target.id === 'string' &&
    input.target.id.length > 0 &&
    input.target.id.length <= 200
  );
}

function ensureChannel() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(channelName);
  } catch {
    return;
  }
  windowId ??= uid();
  const completed = new Map<string, BrowserElementDraftResult>();
  channel.onmessage = ({ data }) => {
    if (
      !data ||
      typeof data !== 'object' ||
      typeof data.id !== 'string' ||
      data.id.length > 100 ||
      typeof data.at !== 'number' ||
      Math.abs(Date.now() - data.at) > 5000
    ) {
      return;
    }
    const requestId = data.id;
    if (data.type === 'offer' && validScope(data)) {
      const match = [...receivers].find(([, receiver]) => receiverScope(receiver, data) && receiver.visible());
      if (match) {
        channel?.postMessage({ type: 'ready', id: requestId, window_id: windowId, receiver_id: match[0] });
      }
    } else if (data.type === 'commit' && data.window_id === windowId && validScope(data.payload)) {
      if (completed.has(requestId)) {
        channel?.postMessage({ type: 'ack', id: requestId, result: completed.get(requestId) });
        return;
      }
      const payload = data.payload as BrowserElementDraftPayload;
      const receiver = receivers.get(data.receiver_id);
      const result: BrowserElementDraftResult =
        typeof payload.text !== 'string' || payload.text.length > 20000
          ? { ok: false, reason: 'too_large' }
          : !receiver || !receiverScope(receiver, payload) || !receiver.visible()
            ? { ok: false, reason: 'no_composer' }
            : receiver.accept(payload);
      completed.set(requestId, result);
      if (completed.size > 64) completed.delete(completed.keys().next().value!);
      channel?.postMessage({ type: 'ack', id: requestId, result });
    }
  };
}

export function registerBrowserElementDraftReceiver(receiver: Receiver) {
  const id = uid();
  receivers.set(id, receiver);
  ensureChannel();
  return () => {
    receivers.delete(id);
    if (!receivers.size) {
      channel?.close();
      channel = null;
    }
  };
}

export async function attachBrowserElementToDraft(
  payload: BrowserElementDraftPayload,
): Promise<BrowserElementDraftResult> {
  if (!validScope(payload) || typeof payload.text !== 'string' || !payload.text.trim()) {
    return { ok: false, reason: 'empty' };
  }
  if (payload.text.length > 20000) return { ok: false, reason: 'too_large' };
  for (const receiver of receivers.values()) {
    if (receiverScope(receiver, payload) && receiver.visible()) {
      return receiver.accept(payload);
    }
  }
  if (typeof BroadcastChannel === 'undefined') return { ok: false, reason: 'no_composer' };
  let sender: BroadcastChannel;
  try {
    sender = new BroadcastChannel(channelName);
  } catch {
    return { ok: false, reason: 'no_composer' };
  }
  const id = uid();
  const at = Date.now();
  return new Promise<BrowserElementDraftResult>((resolve) => {
    let committed = false;
    let finished = false;
    const finish = (result: BrowserElementDraftResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      sender.close();
      resolve(result);
    };
    const timeout = setTimeout(() => finish({ ok: false, reason: committed ? 'uncertain' : 'no_composer' }), 1800);
    sender.onmessage = ({ data }) => {
      if (data?.id !== id) return;
      if (data.type === 'ready' && !committed && typeof data.window_id === 'string' && typeof data.receiver_id === 'string') {
        committed = true;
        sender.postMessage({ type: 'commit', id, at, window_id: data.window_id, receiver_id: data.receiver_id, payload });
      } else if (data.type === 'ack' && committed) {
        if (data.result?.ok === true) {
          finish({
            ok: true,
            ...(typeof data.result.attachment_skipped === 'string'
              ? { attachment_skipped: data.result.attachment_skipped }
              : {}),
          });
        } else if (['empty', 'too_large', 'no_composer'].includes(data.result?.reason)) {
          finish({ ok: false, reason: data.result.reason });
        }
      }
    };
    sender.postMessage({ type: 'offer', id, at, project_id: payload.project_id, target: payload.target });
  });
}

function isComposerElementDisabled(input: HTMLElement): boolean {
  return input instanceof HTMLTextAreaElement
    ? input.disabled
    : input.getAttribute('aria-disabled') === 'true' || input.contentEditable === 'false';
}

function focusComposerElementAtEnd(input: HTMLElement): void {
  input.focus({ preventScroll: true });
  if (input instanceof HTMLTextAreaElement) {
    input.setSelectionRange(input.value.length, input.value.length);
  } else if (input.isContentEditable) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (input.lastChild instanceof HTMLBRElement && input.lastChild.dataset.quoteSentinel === '1') {
      range.setStartBefore(input.lastChild);
      range.collapse(true);
    } else {
      range.selectNodeContents(input);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }
  if (input.scrollHeight > input.clientHeight) {
    input.scrollTop = input.scrollHeight;
  }
}

export function useBrowserElementDraft(options: {
  projectId?: string;
  target?: BrowserElementTarget;
  draft: string;
  setDraft(text: string): void;
  input: RefObject<HTMLTextAreaElement | HTMLElement | null>;
  maximum: number;
  supportsAttachments: boolean;
  addAttachment?: (artifact: ChatAttachment) => { ok: true } | { ok: false; reason: string };
}) {
  const current = useRef(options);
  current.current = options;
  const projectId = options.projectId;
  const targetKind = options.target?.kind;
  const targetId = options.target?.id;
  const seenPickIds = useRef(new Set<string>());

  useEffect(() => {
    const target = current.current.target;
    if (!projectId || !targetKind || !targetId || !target) return;
    return registerBrowserElementDraftReceiver({
      projectId,
      target,
      visible() {
        const input = current.current.input.current;
        return (
          document.visibilityState !== 'hidden' &&
          Boolean(input?.isConnected) &&
          !isComposerElementDisabled(input!) &&
          input!.getClientRects().length > 0
        );
      },
      accept(payload) {
        const value = current.current;
        if (payload.pick_id && seenPickIds.current.has(payload.pick_id)) {
          return { ok: true };
        }
        const next = appendBrowserElementText(value.draft, payload.text, value.maximum);
        if (!next.ok) return next;
        let attachmentSkipped: string | undefined;
        if (payload.screenshot) {
          if (!value.supportsAttachments || !value.addAttachment) {
            attachmentSkipped = tr(
              '当前会话暂不支持图片附件，已仅加入文字引用。',
              'This chat does not support image attachments; added text reference only.',
            );
          } else {
            const added = value.addAttachment(payload.screenshot);
            if (!added.ok) {
              attachmentSkipped = tr(
                `已加入文字引用；未能附加截图：${added.reason}`,
                `Added text reference; screenshot skipped: ${added.reason}`,
              );
            }
          }
        }
        if (payload.pick_id) {
          seenPickIds.current.add(payload.pick_id);
          if (seenPickIds.current.size > 64) {
            seenPickIds.current.delete(seenPickIds.current.values().next().value!);
          }
        }
        current.current = { ...value, draft: next.text };
        value.setDraft(next.text);
        requestAnimationFrame(() => {
          const input = current.current.input.current;
          if (input) focusComposerElementAtEnd(input);
        });
        return {
          ok: true,
          ...(attachmentSkipped ? { attachment_skipped: attachmentSkipped } : {}),
        };
      },
    });
  }, [projectId, targetKind, targetId]);
}
