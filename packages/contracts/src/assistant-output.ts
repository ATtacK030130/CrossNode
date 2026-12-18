import type {NativeAgentSource} from './native-subagents.ts';
import type {Plan} from './plan.ts';

/** Structured non-blocking question emitted on a provider async agentMessage (e.g. Codex `request_user_input_async`). */
export interface AsyncUserInputQuestion {
  title: string;
  options?: string[];
}

/** Owner-visible assistant text. Tool receipts and private reasoning are not message bodies. */
export interface AssistantOutputMessage {
  id: string;
  text: string;
  channel: 'progress' | 'answer' | 'unclassified';
  status: 'streaming' | 'complete' | 'partial';
  basis: 'protocol' | 'sequence' | 'legacy';
  step?: number;
  /** Session event sequence at which this text began; absent on replies recorded before it existed. */
  event_sequence?: number;
  /** Non-blocking delivery mode emitted by providers such as Codex (`request_user_input_async` / `send_message_to_user_async`). */
  delivery?: 'async';
  /** Structured async questions attached to an async agentMessage; answered via steer/follow-up user message. */
  questions?: AsyncUserInputQuestion[];
}

/** Stored image bytes are fetched separately; event streams contain metadata only. */
export interface AssistantImageAsset {
  artifact_id: string;
  asset_url: string;
  mime_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  width?: number;
  height?: number;
}

export interface AssistantOutputImage {
  id: string;
  /** Verified native subagent identity; absent for the parent Agent's images. */
  agent_source?: NativeAgentSource;
  status: 'generating' | 'completed' | 'failed' | 'cancelled' | 'unavailable';
  started_at: string;
  updated_at: string;
  asset?: AssistantImageAsset;
  preview?: AssistantImageAsset;
  error?: { code: string; message: string };
}

/** Immutable per-turn snapshot of a local Markdown image (`![alt](src)`). */
export interface ReplyImageSnapshot {
  /** Exact Markdown image destination (`src`) from the assistant reply. */
  src: string;
  asset: AssistantImageAsset;
}

/** A final reply describes the Agent's answer, never user acceptance or verified task success. */
export interface AssistantOutput {
  version: 1;
  messages: AssistantOutputMessage[];
  /** Confirmed native input reads, anchored in one structured message's UTF-16 text. */
  input_anchors?: Array<{ id: string; message_id: string | null; offset: number; event_sequence?: number }>;
  /** Owner question request receipts, anchored where they occurred in this response. */
  question_anchors?: Array<{ id: string; message_id: string | null; offset: number; event_sequence?: number }>;
  images?: AssistantOutputImage[];
  /** Immutable per-turn snapshots of local Markdown images so later overwrites never mutate earlier turns. */
  reply_images?: ReplyImageSnapshot[];
  /** Materialized latest execution plan for this turn (Claude/Codex/Antigravity). */
  plan?: Plan;
  final_message_id: string | null;
  status: 'streaming' | 'completed' | 'interrupted' | 'unknown';
  truncated: boolean;
  /** More persisted events remain to be replayed. Clients may refresh this turn. */
  rebuilding?: boolean;
}
