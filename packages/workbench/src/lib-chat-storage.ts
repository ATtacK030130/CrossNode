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
type DraftWrite = { value: string | null; journal: string; journaled: boolean };
const queuedDrafts = new Map<string, DraftWrite>();
let draftTimer: ReturnType<typeof setTimeout> | undefined;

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

function ownsJournal(key: string, draft: DraftWrite) {
  if (!draft.journaled) return true;
  try {
    // Another window may have replaced or already saved this entry during the batch.
    return localStorage.getItem(pendingPrefix + key) === draft.journal;
  } catch { return true; }
}

function persist(key: string, value: string | null, draft?: DraftWrite): Promise<boolean> {
  if (!state) return Promise.resolve(false);
  const previous = saves.get(key);
  const save = async () => {
    if (draft) {
      while (activeSendWrites.size > 0) {
        await Promise.allSettled([...activeSendWrites]);
      }
      if (state.get(key) !== value || !ownsJournal(key, draft)) return false;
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
  if (!draft) {
    activeSendWrites.add(pending);
  }
  const complete = () => {
    if (saves.get(key) === pending) saves.delete(key);
    if (!draft) activeSendWrites.delete(pending);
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
  if ((state.get(key) ?? null) === value && !failedDrafts.has(key)) {
    if (queuedDrafts.has(key) || saves.has(key)) return;
    // An acknowledged value, or a local journal entry left after its response was lost.
    try {
      localStorage.removeItem(key);
      if (localStorage.getItem(pendingPrefix + key) === JSON.stringify(value)) localStorage.removeItem(pendingPrefix + key);
    } catch {}
    return;
  }
  state.set(key, value);
  // Keep synchronous same-origin crash recovery even for a large quote. Only batch Host writes.
  const draft = { value, journal: JSON.stringify(value), journaled: false };
  try {
    localStorage.setItem(pendingPrefix + key, draft.journal);
    draft.journaled = true;
  } catch {
    // If the new value exceeded quota, the previous smaller entry may still exist.
    // Only clear that exact entry after the direct Host write succeeds.
    try { draft.journal = localStorage.getItem(pendingPrefix + key) ?? draft.journal; } catch {}
  }
  if (draft.journaled && value !== null && !document.hidden &&
      (key.startsWith('crossnode.chat-text.v1.') || key.startsWith('crossnode.chat-doc.v1.'))) {
    queuedDrafts.set(key, draft);
    // A fixed window also checkpoints continuous typing, without waiting for a pause.
    draftTimer ??= setTimeout(flushDrafts, 250);
  } else {
    queuedDrafts.delete(key);
    saveDraft(key, draft);
  }
}

function flushDrafts() {
  clearTimeout(draftTimer);
  draftTimer = undefined;
  for (const [key, draft] of queuedDrafts) saveDraft(key, draft);
  queuedDrafts.clear();
}

if (state && typeof window !== 'undefined') {
  window.addEventListener('hashchange', flushDrafts);
  window.addEventListener('blur', flushDrafts);
  window.addEventListener('crossnode:closing', flushDrafts);
  window.addEventListener('pagehide', flushDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushDrafts();
  });
}

function saveDraft(key: string, draft: DraftWrite) {
  const { value, journal } = draft;
  void persist(key, value, draft).then(saved => {
    if (!saved || state?.get(key) !== value) return;
    failedDrafts.delete(key);
    try {
      localStorage.removeItem(key);
      if (localStorage.getItem(pendingPrefix + key) === journal) localStorage.removeItem(pendingPrefix + key);
    } catch {}
  }, () => {
    if (state?.get(key) !== value || failedDrafts.has(key) || !ownsJournal(key, draft)) return;
    failedDrafts.add(key);
    toast(t('草稿暂时无法存到本机。请保留当前窗口，下一次编辑时会重试。', 'The draft could not be saved to this device. Keep this window open and edit to retry.'), 'bad');
  });
}

export function restoredChatSends() {
  return state ? [...state].filter(([key]) => key.startsWith(chatSendPrefix)) : [];
}

export async function writeChatSend(requestId: string, value: string | null) {
  const key = chatSendPrefix + requestId;
  const pending = persist(key, value);
  // Register the send first. Draft saves yield to it and never gate submission.
  if (value !== null) flushDrafts();
  if (await pending) {
    if (value === null) state?.delete(key);
    else state?.set(key, value);
  }
}
