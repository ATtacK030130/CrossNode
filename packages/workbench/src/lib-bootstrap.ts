import { bootstrapElementId } from '../bootstrap-contract.ts';
import type { Data } from './lib-api.ts';

export interface WorkbenchBootstrapConversation {
  conversation_id: string;
  conversation?: Data<'conversations.get'>;
  messages?: Data<'conversations.messages'>;
  interjections?: Data<'conversations.interjections'>;
  calls?: Data<'conversations.calls.list'>;
  feedback?: Data<'conversations.feedback.list'>;
}

export interface WorkbenchBootstrapSessions {
  project_id: string;
  conversations?: Data<'conversations.list'>;
  active?: WorkbenchBootstrapConversation;
}

export interface WorkbenchBootstrapBeta {
  protected: boolean;
  channel: string;
  build_id: string;
  expires_at?: string;
  watermark?: string;
  tester_id?: string;
  tester_label?: string;
  licensed: boolean;
  license_required: boolean;
}

export interface WorkbenchBootstrap {
  projects?: Data<'projects.list'>;
  preferences?: Data<'system.preferences.get'>;
  unread_counts?: Data<'conversations.unread_counts'>;
  agent_profiles_all?: Data<'agent_profiles.list'>;
  pending?: Data<'pending.summary'>;
  character_animations?: Data<'character_animations.catalogue'>;
  sessions?: WorkbenchBootstrapSessions;
  stream_cursors?: Record<string, { epoch: string; last_sequence: number }>;
  beta?: WorkbenchBootstrapBeta;
}

function readInitialBootstrap(): WorkbenchBootstrap | null {
  if (typeof document === 'undefined') return null;
  const element = document.getElementById(bootstrapElementId);
  if (!element) return null;
  const raw = element.textContent || '';
  element.remove();
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as WorkbenchBootstrap) : null;
  } catch {
    return null;
  }
}

const seed = readInitialBootstrap();
const consumed = new Set<string>();

export function getBootstrapBeta(): WorkbenchBootstrapBeta | undefined {
  return seed?.beta;
}

/** One-shot read of a server-inlined initial snapshot per consumer.
 * Any later reload or remount fetches fresh data from /api/v1/rpc. */
export function takeBootstrap<K extends keyof WorkbenchBootstrap>(
  key: K,
  consumer: string,
): WorkbenchBootstrap[K] | undefined {
  if (!seed || seed[key] === undefined) return undefined;
  const token = `${String(key)}:${consumer}`;
  if (consumed.has(token)) return undefined;
  consumed.add(token);
  return seed[key];
}

export function takeBootstrapSessionList<
  K extends 'conversations',
>(projectId: string, key: K): WorkbenchBootstrapSessions[K] | undefined {
  const sessions = seed?.sessions;
  if (!sessions || sessions.project_id !== projectId || sessions[key] === undefined) {
    return undefined;
  }
  const token = `sessions:${projectId}:${key}`;
  if (consumed.has(token)) return undefined;
  consumed.add(token);
  return sessions[key];
}

export function takeBootstrapConversationField<
  K extends 'conversation' | 'messages' | 'interjections' | 'calls' | 'feedback',
>(conversationId: string, key: K): WorkbenchBootstrapConversation[K] | undefined {
  const active = seed?.sessions?.active;
  if (!active || active.conversation_id !== conversationId || active[key] === undefined) {
    return undefined;
  }
  const token = `conversation:${conversationId}:${key}`;
  if (consumed.has(token)) return undefined;
  consumed.add(token);
  return active[key];
}

export function takeBootstrapStreamCursor(
  name: string,
): { epoch: string; last_sequence: number } | undefined {
  const entry = seed?.stream_cursors?.[name];
  if (!entry) return undefined;
  const token = `stream_cursor:${name}`;
  if (consumed.has(token)) return undefined;
  consumed.add(token);
  return entry;
}
