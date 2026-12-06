import { chatSendPrefix, chatStorageElementId, chatStorageEndpoint } from '../chat-storage-contract.ts';
import { t } from './lib-i18n.ts';
import { toast } from './lib-store.ts';

const seed = typeof document === 'undefined' ? null : document.getElementById(chatStorageElementId);
const state = seed ? new Map<string, string | null>(JSON.parse(seed.textContent || '[]')) : null;
seed?.remove();
const saves = new Map<string, Promise<boolean>>();
const activeSendWrites = new Set<Promise<unknown>>();
const pendingPrefix = 'crossnode.pending-chat-draft.';
const initializedDrafts = new Set<string>();

export const CHAT_STORAGE_TIMEOUT_MS = 15_000;
export const hasChatStorage = state !== null;

export type ChatStorageWriter = (
  key: string,
  value: string | null,
  signal: AbortSignal,
) => Promise<void>;

let chatStorageWriter: ChatStorageWriter | null = null;

export function setChatStorageTransport(writer: ChatStorageWriter | null): void {
  chatStorageWriter = writer;
}

function persist(key: string, value: string | null, newestDraftOnly = false): Promise<boolean> {
  if (!state) return Promise.resolve(false);
  const previous = saves.get(key);
  const save = async () => {
    if (newestDraftOnly) {
      while (activeSendWrites.size > 0) {
        await Promise.allSettled([...activeSendWrites]);
      }
      if (state.get(key) !== value) return false;
    }
    const signal = AbortSignal.timeout(CHAT_STORAGE_TIMEOUT_MS);
    if (chatStorageWriter) {
      await chatStorageWriter(key, value, signal);
      return true;
    }
    const response = await fetch(chatStorageEndpoint, {
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
      body: JSON.stringify({ key, value }),
      signal,
    });
    if (!response.ok) throw new Error('Chat storage write failed');
    return true;
  };
  const pending = previous ? previous.then(save, save) : save();
  saves.set(key, pending);
  if (!newestDraftOnly) {
    activeSendWrites.add(pending);
  }
  const complete = () => {
    if (saves.get(key) === pending) saves.delete(key);
    if (!newestDraftOnly) activeSendWrites.delete(pending);
  };
  void pending.then(complete, complete);
  return pending;
}

export function readChatDraft(key: string): string | null {
  if (state && !initializedDrafts.has(key)) {
    initializedDrafts.add(key);
    try {
      const pending = localStorage.getItem(pendingPrefix + key);
      // A same-origin reload can happen before the most recent save reached the Host.
      if (pending !== null) {
        const value: unknown = JSON.parse(pending);
        if (value === null || typeof value === 'string') writeChatDraft(key, value);
      } else if (!state.has(key)) {
        const legacy = localStorage.getItem(key);
        if (legacy !== null) writeChatDraft(key, legacy);
      }
    } catch { /* Browser storage may be unavailable. */ }
  }
  if (state) return state.get(key) ?? null;
  try { return localStorage.getItem(key); } catch { return null; }
}

const failedDrafts = new Set<string>();
export function writeChatDraft(key: string, value: string | null) {
  if (!state) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {}
    return;
  }
  initializedDrafts.add(key);
  if ((state.get(key) ?? null) === value && !saves.has(key) && !failedDrafts.has(key)) {
    // An acknowledged value, or a local journal entry left after its response was lost.
    try { localStorage.removeItem(key); localStorage.removeItem(pendingPrefix + key); } catch {}
    return;
  }
  state.set(key, value);
  const encoded = JSON.stringify(value);
  try { localStorage.setItem(pendingPrefix + key, encoded); } catch {}
  void persist(key, value, true).then(saved => {
    if (!saved || state.get(key) !== value) return;
    failedDrafts.delete(key);
    try {
      localStorage.removeItem(key);
      if (localStorage.getItem(pendingPrefix + key) === encoded) localStorage.removeItem(pendingPrefix + key);
    } catch {}
  }, () => {
    if (state.get(key) !== value || failedDrafts.has(key)) return;
    failedDrafts.add(key);
    toast(t('草稿暂时无法存到本机。请保留当前窗口，下一次编辑时会重试。', 'The draft could not be saved to this device. Keep this window open and edit to retry.'), 'bad');
  });
}

export function restoredChatSends() {
  return state ? [...state].filter(([key]) => key.startsWith(chatSendPrefix)) : [];
}

export async function writeChatSend(requestId: string, value: string | null) {
  const key = chatSendPrefix + requestId;
  if (await persist(key, value)) {
    if (value === null) state?.delete(key);
    else state?.set(key, value);
  }
}
