import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import type { Conversations } from './conversations.ts';
import { conversationProcedures } from './conversation-contracts.ts';

type Row = Record<string, SQLOutputValue>;

export type ConversationFeedbackTargetKind = 'turn' | 'call';
export type ConversationFeedbackRating = 'positive';

export interface ConversationFeedbackRecord {
  conversation_id: string;
  target_kind: ConversationFeedbackTargetKind;
  target_id: string;
  /** Owner's explicit judgment. Never inferred from model text, exit codes or turn status. */
  rating: ConversationFeedbackRating | null;
  revision: number;
  /** Set once; a later positive rating does not celebrate again. */
  first_positive_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationFeedbackSetResult {
  feedback: ConversationFeedbackRecord;
  /** True only for the first positive rating of this target. Presentation hint, not acceptance. */
  celebrate: boolean;
}

export interface ConversationFeedbackPorts {
  event?: (kind: string, payload: Record<string, unknown> & { project_id: string }) => void;
}

/**
 * Owner feedback on a finished reply or collaborator call. It is presentation data only:
 * it does not accept work, change grants, or feed back into any Agent prompt.
 */
export class ConversationFeedback {
  private readonly db: DatabaseSync;
  private readonly conversations: Conversations;
  private readonly ports: ConversationFeedbackPorts;

  constructor(db: DatabaseSync, conversations: Conversations, ports: ConversationFeedbackPorts = {}) {
    this.db = db;
    this.conversations = conversations;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_feedback(
      conversation_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      rating TEXT,
      revision INTEGER NOT NULL,
      first_positive_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(conversation_id, target_kind, target_id)
    );`);
  }

  list(input: unknown): { feedback: ConversationFeedbackRecord[] } {
    const { conversation_id } = conversationProcedures['conversations.feedback.list'].parse(input);
    this.conversations.get(conversation_id);
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_feedback WHERE conversation_id=?
         ORDER BY created_at ASC, target_kind ASC, target_id ASC`,
      )
      .all(conversation_id);
    return { feedback: rows.map(hydrate) };
  }

  set(input: unknown): ConversationFeedbackSetResult {
    const args = conversationProcedures['conversations.feedback.set'].parse(input);
    const chat = this.conversations.get(args.conversation_id);
    if (this.conversations.sidecarOf(args.conversation_id) !== null)
      fail('INVALID_REQUEST', 'Feedback must target the primary conversation.');
    if (chat.deleted) fail('CONVERSATION_DELETED', 'Restore this conversation before rating replies.');
    if (chat.archived) fail('CONVERSATION_ARCHIVED', 'Unarchive this conversation before rating replies.');
    this.assertFinishedTarget(args.conversation_id, args.target_kind, args.target_id);
    const existing = this.db
      .prepare('SELECT * FROM conversation_feedback WHERE conversation_id=? AND target_kind=? AND target_id=?')
      .get(args.conversation_id, args.target_kind, args.target_id);
    const current = existing ? hydrate(existing) : null;
    if ((current?.revision ?? 0) !== args.expected_revision)
      fail('VERSION_CONFLICT', 'This feedback changed. Reload before rating again.');
    if (current && current.rating === args.rating) return { feedback: current, celebrate: false };
    const now = new Date().toISOString();
    const celebrate = args.rating === 'positive' && !current?.first_positive_at;
    const firstPositiveAt = current?.first_positive_at ?? (args.rating === 'positive' ? now : null);
    if (current)
      this.db
        .prepare(
          `UPDATE conversation_feedback SET rating=?,revision=revision+1,first_positive_at=?,updated_at=?
           WHERE conversation_id=? AND target_kind=? AND target_id=?`,
        )
        .run(args.rating, firstPositiveAt, now, args.conversation_id, args.target_kind, args.target_id);
    else
      this.db
        .prepare('INSERT INTO conversation_feedback VALUES(?,?,?,?,?,?,?,?,?)')
        .run(args.conversation_id, args.target_kind, args.target_id, chat.project_id, args.rating, 1, firstPositiveAt, now, now);
    const feedback = hydrate(
      this.db
        .prepare('SELECT * FROM conversation_feedback WHERE conversation_id=? AND target_kind=? AND target_id=?')
        .get(args.conversation_id, args.target_kind, args.target_id)!,
    );
    this.ports.event?.('conversation.feedback.updated', {
      project_id: chat.project_id,
      conversation_id: args.conversation_id,
      target_kind: args.target_kind,
      target_id: args.target_id,
    });
    return { feedback, celebrate };
  }

  purgeConversation(conversationId: string) {
    this.db.prepare('DELETE FROM conversation_feedback WHERE conversation_id=?').run(conversationId);
  }

  /** Only a reply that finished successfully can be rated; running or failed work cannot. */
  private assertFinishedTarget(conversationId: string, kind: ConversationFeedbackTargetKind, targetId: string) {
    let turnId = targetId;
    if (kind === 'call') {
      const call = this.db
        .prepare('SELECT sidecar_turn_id FROM conversation_call_runs WHERE id=? AND host_conversation_id=?')
        .get(targetId, conversationId);
      if (!call) fail('NOT_FOUND', 'Collaborator call record not found.');
      turnId = String(call.sidecar_turn_id);
    }
    // Status comes from the recorded session, the same value the conversation view shows.
    let turn: { conversation_id: string; status: string } | null = null;
    try {
      turn = this.conversations.getTurn(turnId);
    } catch {
      turn = null;
    }
    if (!turn || (kind === 'turn' && turn.conversation_id !== conversationId))
      fail('NOT_FOUND', kind === 'turn' ? 'Reply not found.' : 'Collaborator reply not found.');
    if (turn.status !== 'succeeded') fail('INVALID_STATE', 'Only a finished reply can be rated.');
  }
}

function hydrate(row: Row): ConversationFeedbackRecord {
  return {
    conversation_id: String(row.conversation_id),
    target_kind: String(row.target_kind) as ConversationFeedbackTargetKind,
    target_id: String(row.target_id),
    rating: row.rating === 'positive' ? 'positive' : null,
    revision: Number(row.revision),
    first_positive_at: row.first_positive_at ? String(row.first_positive_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}
