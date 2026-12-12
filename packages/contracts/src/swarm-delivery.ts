export type SwarmMainChatDeliveryStatus =
  | 'dispatched'
  | 'queued_on_board'
  | 'coordinator_unavailable';

export interface SwarmMainChatDelivery {
  status: SwarmMainChatDeliveryStatus;
  swarm_id: string;
  seq?: number;
  turn_id?: string;
  coordinator_state?: string;
  swarm_status?: string;
  urgent_delivery?: unknown;
}

export type SwarmUiDeliveryStatus =
  | 'sending'
  | SwarmMainChatDeliveryStatus
  | 'delivered_mid_turn';

export interface SwarmSnapshotDeliveryClassification {
  status: SwarmMainChatDeliveryStatus | 'delivered_mid_turn';
  swarm_id: string;
  seq?: number;
  turn_id?: string;
  coordinator_state?: string;
  swarm_status?: string;
}

const UNAVAILABLE_COORDINATOR_STATES = new Set(['unknown', 'killed', 'killing', 'failed']);

export function isSwarmCoordinatorUnavailableState(state: unknown): boolean {
  return typeof state === 'string' && UNAVAILABLE_COORDINATOR_STATES.has(state);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export interface ExtractedSwarmSnapshotMeta {
  swarmId?: string;
  swarmStatus?: string;
  seq?: number;
  coordinatorState?: string;
  coordinatorActiveSessionId?: string;
  coordinatorDeliveredSeq?: number;
  urgentDelivery?: unknown;
}

export function extractSwarmSnapshotMeta(
  snapshot: unknown,
  idempotencyKey?: string,
): ExtractedSwarmSnapshotMeta {
  const root = asRecord(snapshot);
  if (!root) return {};

  const swarmObj = asRecord(root.swarm);
  const swarmId =
    typeof swarmObj?.id === 'string' && swarmObj.id.length > 0 ? swarmObj.id : undefined;
  const swarmStatus =
    typeof swarmObj?.status === 'string' && swarmObj.status.length > 0
      ? swarmObj.status
      : undefined;
  const boardHeadSeqRaw = asFiniteNumber(swarmObj?.board_head_seq);
  const boardHeadSeq =
    boardHeadSeqRaw !== undefined && boardHeadSeqRaw > 0 ? boardHeadSeqRaw : undefined;

  const members = Array.isArray(root.members) ? root.members : [];
  let coordinator: Record<string, unknown> | null = null;
  for (const item of members) {
    const rec = asRecord(item);
    if (!rec) continue;
    if (rec.role === 'coordinator' || rec.name === 'coordinator') {
      coordinator = rec;
      break;
    }
  }

  const coordinatorState =
    typeof coordinator?.member_state === 'string' && coordinator.member_state.length > 0
      ? coordinator.member_state
      : undefined;
  const coordinatorActiveSessionId =
    typeof coordinator?.active_session_id === 'string' && coordinator.active_session_id.length > 0
      ? coordinator.active_session_id
      : undefined;
  const coordinatorDeliveredSeq = asFiniteNumber(coordinator?.delivered_seq);

  let matchedSeq: number | undefined;
  const recentMessages = Array.isArray(root.recent_messages) ? root.recent_messages : [];
  if (idempotencyKey) {
    for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
      const msg = asRecord(recentMessages[i]);
      if (msg && msg.idempotency_key === idempotencyKey) {
        const msgSeq = asFiniteNumber(msg.seq);
        if (msgSeq !== undefined) {
          matchedSeq = msgSeq;
          break;
        }
      }
    }
  }
  const directSeq = asFiniteNumber(root.seq);
  const seq = matchedSeq ?? directSeq ?? boardHeadSeq;

  const urgentDelivery =
    root.urgent_delivery !== undefined
      ? root.urgent_delivery
      : root.urgent_deliveries !== undefined
        ? root.urgent_deliveries
        : undefined;

  return {
    ...(swarmId ? { swarmId } : {}),
    ...(swarmStatus ? { swarmStatus } : {}),
    ...(seq !== undefined ? { seq } : {}),
    ...(coordinatorState ? { coordinatorState } : {}),
    ...(coordinatorActiveSessionId ? { coordinatorActiveSessionId } : {}),
    ...(coordinatorDeliveredSeq !== undefined ? { coordinatorDeliveredSeq } : {}),
    ...(urgentDelivery !== undefined ? { urgentDelivery } : {}),
  };
}

export function resolveSwarmMainChatDelivery(options: {
  swarmId: string;
  idempotencyKey?: string;
  preferredTurnId: string;
  hasPreferredTurn: boolean;
  swarmResult: unknown;
  hasTurnRow?: (turnId: string) => boolean;
}): SwarmMainChatDelivery {
  const meta = extractSwarmSnapshotMeta(options.swarmResult, options.idempotencyKey);
  const swarmId = meta.swarmId ?? options.swarmId;
  const base = {
    swarm_id: swarmId,
    ...(meta.seq !== undefined ? { seq: meta.seq } : {}),
    ...(meta.coordinatorState ? { coordinator_state: meta.coordinatorState } : {}),
    ...(meta.swarmStatus ? { swarm_status: meta.swarmStatus } : {}),
    ...(meta.urgentDelivery !== undefined ? { urgent_delivery: meta.urgentDelivery } : {}),
  };

  if (options.hasPreferredTurn) {
    return {
      status: 'dispatched',
      ...base,
      turn_id: options.preferredTurnId,
    };
  }

  if (
    meta.coordinatorActiveSessionId &&
    meta.seq !== undefined &&
    meta.coordinatorDeliveredSeq !== undefined &&
    meta.coordinatorDeliveredSeq >= meta.seq &&
    options.hasTurnRow?.(meta.coordinatorActiveSessionId)
  ) {
    return {
      status: 'dispatched',
      ...base,
      turn_id: meta.coordinatorActiveSessionId,
    };
  }

  const unavailable =
    (meta.swarmStatus !== undefined && meta.swarmStatus !== 'active') ||
    isSwarmCoordinatorUnavailableState(meta.coordinatorState);

  return {
    status: unavailable ? 'coordinator_unavailable' : 'queued_on_board',
    ...base,
  };
}

export function classifySwarmSnapshotDelivery(options: {
  swarmId: string;
  idempotencyKey?: string;
  snapshot: unknown;
  knownTurnIds: ReadonlySet<string>;
}): SwarmSnapshotDeliveryClassification {
  const meta = extractSwarmSnapshotMeta(options.snapshot, options.idempotencyKey);
  const swarmId = meta.swarmId ?? options.swarmId;
  const base = {
    swarm_id: swarmId,
    ...(meta.seq !== undefined ? { seq: meta.seq } : {}),
    ...(meta.coordinatorState ? { coordinator_state: meta.coordinatorState } : {}),
    ...(meta.swarmStatus ? { swarm_status: meta.swarmStatus } : {}),
  };

  const unavailable =
    (meta.swarmStatus !== undefined && meta.swarmStatus !== 'active') ||
    isSwarmCoordinatorUnavailableState(meta.coordinatorState);
  if (unavailable) {
    return {
      status: 'coordinator_unavailable',
      ...base,
    };
  }

  if (
    meta.coordinatorActiveSessionId &&
    meta.seq !== undefined &&
    meta.coordinatorDeliveredSeq !== undefined &&
    meta.coordinatorDeliveredSeq >= meta.seq
  ) {
    if (!options.knownTurnIds.has(meta.coordinatorActiveSessionId)) {
      return {
        status: 'dispatched',
        ...base,
        turn_id: meta.coordinatorActiveSessionId,
      };
    }
    return {
      status: 'delivered_mid_turn',
      ...base,
      turn_id: meta.coordinatorActiveSessionId,
    };
  }

  return {
    status: 'queued_on_board',
    ...base,
  };
}

export function readSwarmMainChatDelivery(payload: unknown): SwarmMainChatDelivery | null {
  const root = asRecord(payload);
  const raw = asRecord(root?.swarm_delivery);
  if (!raw) return null;
  const status = raw.status;
  if (
    status !== 'dispatched' &&
    status !== 'queued_on_board' &&
    status !== 'coordinator_unavailable'
  ) {
    return null;
  }
  if (typeof raw.swarm_id !== 'string' || raw.swarm_id.length === 0) {
    return null;
  }
  const seq = asFiniteNumber(raw.seq);
  return {
    status,
    swarm_id: raw.swarm_id,
    ...(seq !== undefined ? { seq } : {}),
    ...(typeof raw.turn_id === 'string' && raw.turn_id.length > 0 ? { turn_id: raw.turn_id } : {}),
    ...(typeof raw.coordinator_state === 'string' && raw.coordinator_state.length > 0
      ? { coordinator_state: raw.coordinator_state }
      : {}),
    ...(typeof raw.swarm_status === 'string' && raw.swarm_status.length > 0
      ? { swarm_status: raw.swarm_status }
      : {}),
    ...(raw.urgent_delivery !== undefined ? { urgent_delivery: raw.urgent_delivery } : {}),
  };
}
