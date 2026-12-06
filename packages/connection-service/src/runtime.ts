import { setTimeout as delay } from 'node:timers/promises';
import { fail } from '../../contracts/src/index.ts';
import { emptyHealth, retryDelay, safeCode, authCodes, terminalCodes } from './contracts.ts';
import type { ConnectionProfile, Health, RuntimeStatus } from './contracts.ts';

export interface ConnectionTransport {
  connect(signal: AbortSignal): Promise<void>;
  probe(signal: AbortSignal): Promise<Health>;
  disconnect(): Promise<void>;
  close(): Promise<void>;
  grantState(): { expires_at: string; revoked: boolean; unresolved: number };
  health?(): Health;
}

/** Single loop: there can never be overlapping handshakes, retries or health checks. */
export class ConnectionRuntime {
  private abort = new AbortController();
  status: RuntimeStatus;
  readonly profile: ConnectionProfile;
  readonly transport: ConnectionTransport;
  readonly emit: (status: RuntimeStatus) => void;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  constructor(
    profile: ConnectionProfile,
    transport: ConnectionTransport,
    emit: (status: RuntimeStatus) => void,
    sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }),
  ) {
    this.profile = profile;
    this.transport = transport;
    this.emit = emit;
    this.sleep = sleep;
    this.status = {
      state: 'starting',
      health: emptyHealth(),
      reason: null,
      attempt: 0,
      retry_at: null,
      last_healthy_at: null,
      heartbeat_at: new Date().toISOString(),
      expires_at: transport.grantState().expires_at,
      expiry_warning: false,
      unresolved_operations: 0,
    };
  }
  private publish(patch: Partial<RuntimeStatus> = {}) {
    const grant = this.transport.grantState();
    Object.assign(this.status, patch, {
      heartbeat_at: new Date().toISOString(),
      expires_at: grant.expires_at,
      expiry_warning:
        this.profile.lifetime !== 'application' &&
        Date.parse(grant.expires_at) - Date.now() < 15 * 60000,
      unresolved_operations: grant.unresolved,
    });
    this.emit(structuredClone(this.status));
  }
  stop() {
    this.abort.abort();
  }
  async run() {
    const signal = this.abort.signal;
    let connected = false;
    let failures = 0;
    let terminal = false;
    try {
      while (!signal.aborted) {
        try {
          const grant = this.transport.grantState();
          if (grant.revoked) fail('GRANT_REVOKED', 'Grant revoked.');
          if (Date.parse(grant.expires_at) <= Date.now()) fail('GRANT_EXPIRED', 'Grant expired.');
          if (!connected) {
            this.publish({
              state: 'connecting',
              reason: null,
              retry_at: null,
              health: this.transport.health?.() ?? emptyHealth(),
            });
            await this.transport.connect(signal);
            connected = true;
          }
          const health = await this.transport.probe(signal);
          if (!Object.values(health).every(Boolean))
            fail('HEALTH_CHECK_FAILED', 'End-to-end health check failed.');
          failures = 0;
          this.publish({
            state: grant.unresolved ? 'degraded' : 'ready',
            reason: grant.unresolved ? 'OPERATIONS_UNRESOLVED' : null,
            health,
            attempt: 0,
            retry_at: null,
            last_healthy_at: new Date().toISOString(),
          });
          await this.sleep(
            Math.max(
              1,
              Math.min(this.profile.health_interval_ms, Date.parse(grant.expires_at) - Date.now()),
            ),
            signal,
          );
        } catch (error) {
          if (signal.aborted) break;
          const code = safeCode(error);
          connected = false;
          await this.transport.disconnect();
          const state =
            code === 'GRANT_EXPIRED'
              ? 'expired'
              : code === 'GRANT_REVOKED'
                ? 'revoked'
                : authCodes.has(code)
                  ? 'auth_required'
                  : 'blocked';
          if (
            terminalCodes.has(code) ||
            authCodes.has(code) ||
            ++failures >= this.profile.max_attempts
          ) {
            terminal = true;
            this.publish({
              state,
              reason: code,
              health: this.transport.health?.() ?? emptyHealth(),
              attempt: failures,
              retry_at: null,
            });
            break;
          }
          const wait = retryDelay(failures, this.profile.retry_base_ms, this.profile.retry_max_ms);
          this.publish({
            state: 'backoff',
            reason: code,
            health: this.transport.health?.() ?? emptyHealth(),
            attempt: failures,
            retry_at: new Date(Date.now() + wait).toISOString(),
          });
          await this.sleep(wait, signal);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        terminal = true;
        this.publish({ state: 'blocked', reason: safeCode(error), health: emptyHealth() });
      }
    } finally {
      if (!terminal)
        this.publish({
          state: 'stopped',
          reason: 'STOPPED_BY_OWNER',
          health: emptyHealth(),
          retry_at: null,
        });
      await this.transport.close();
      this.status.health = emptyHealth();
      this.status.heartbeat_at = new Date().toISOString();
      this.emit(structuredClone(this.status));
    }
  }
}
