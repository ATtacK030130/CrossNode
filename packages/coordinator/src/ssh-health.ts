import type { Client, ConnectConfig } from 'ssh2';

export const SSH_KEEPALIVE_INTERVAL_MS = 10_000;
export const SSH_PROGRESS_TIMEOUT_MS = 90_000;

/** ssh2's documented debug callback exposes packet names without accessing its
 * private protocol/socket. Only authenticated acknowledgements count here:
 * receiving an application heartbeat does not prove that uploads still move.
 * These patterns are covered against the pinned ssh2 dependency in tests. */
const acknowledgement = /^(?:Inbound: (?:Received )?REQUEST_(?:SUCCESS|FAILURE)|Inbound: CHANNEL_(?:SUCCESS|FAILURE|EOF|CLOSE) \(r:\d+\)|Inbound: CHANNEL_WINDOW_ADJUST \(r:\d+, [1-9]\d*\)|Inbound: CHANNEL_OPEN_CONFIRMATION \(r:\d+, s:\d+\)|Inbound: CHANNEL_OPEN_FAILURE \(r:\d+\)|Inbound: CHANNEL_OPEN \(s:\d+, forwarded-tcpip\))$/;

export class SshProgressHealth {
  private lastAcknowledged = 0;
  private active = false;
  private timer?: ReturnType<typeof setInterval>;
  private readonly stalled: () => void;
  private readonly now: () => number;
  readonly timeoutMs: number;
  private readonly checkIntervalMs: number;
  constructor(
    stalled: () => void,
    now: () => number = () => performance.now(),
    timeoutMs = SSH_PROGRESS_TIMEOUT_MS,
    checkIntervalMs = 1_000,
  ) { this.stalled=stalled;this.now=now;this.timeoutMs=timeoutMs;this.checkIntervalMs=checkIntervalMs; }
  start() {
    if (this.active) return;
    this.active = true;
    this.lastAcknowledged = this.now();
    this.timer = setInterval(() => this.check(), this.checkIntervalMs);
    this.timer.unref();
  }
  /** The line is deliberately neither retained nor logged: other debug lines
   * may include a remote command or authentication metadata. */
  observe = (line: string) => {
    if (this.active && acknowledgement.test(line)) this.lastAcknowledged = this.now();
  };
  check() {
    if (!this.active || this.now() - this.lastAcknowledged < this.timeoutMs) return;
    this.stop();
    this.stalled();
  }
  stop() {
    this.active = false;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Keep protocol pings, but replace ssh2's count-only failure rule with the same
 * 90-second deadline on confirmed peer progress. A queued ping cannot kill a
 * slow upload that is still receiving window acknowledgements. Conversely,
 * downstream heartbeats alone never postpone a stalled upload indefinitely. */
export function sshProgressConnectOptions(client: Client): Pick<ConnectConfig, 'debug' | 'keepaliveInterval' | 'keepaliveCountMax'> {
  const health = new SshProgressHealth(() => {
    const error = Object.assign(new Error('SSH peer stopped acknowledging transport progress.'), { level: 'client-timeout' });
    try { client.emit('error', error); } finally { client.destroy(); }
  });
  client.once('ready', () => health.start());
  client.once('close', () => health.stop());
  return {
    debug: health.observe,
    keepaliveInterval: SSH_KEEPALIVE_INTERVAL_MS,
    // Only the progress watchdog owns termination. This does not extend its
    // deadline; ssh2 has no separate public "send pings without count timeout".
    keepaliveCountMax: Number.MAX_SAFE_INTEGER,
  };
}
