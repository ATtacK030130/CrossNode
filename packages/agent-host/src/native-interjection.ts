import type { AgentAudioInput, AgentEmbeddedContextInput, AgentImageInput } from './image-input.ts';

/** Owner-authored additional input for the exact currently executing native turn. */
export interface NativeInterjectionInput {
  id: string;
  text: string;
  images?: AgentImageInput[];
  audio?: AgentAudioInput[];
  embeddedContexts?: AgentEmbeddedContextInput[];
  signal: AbortSignal;
}

/** Accepted proves native admission only, never model application or completion. */
export interface NativeInterjectionResult {
  status: 'accepted' | 'rejected' | 'unknown';
  delivery: 'current_turn' | 'native_queue';
  native_message_id?: string;
  reason?: string;
}

export interface NativeInterjectionCapability {
  supported: boolean;
  images?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
  reason?: string;
}

export function rejectedInterjection(reason: string): NativeInterjectionResult {
  return { status: 'rejected', delivery: 'current_turn', reason };
}

/** Cancellation after dispatch cannot prove that the provider did not admit input. */
export async function awaitInterjectionReceipt<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancelled = () => reject(new Error('INTERJECTION_CANCELLED'));
    signal.addEventListener('abort', cancelled, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancelled));
    if (signal.aborted) cancelled();
  });
}
