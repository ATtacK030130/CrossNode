import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { fail } from '../../contracts/src/index.ts';
import { loadSsh2, nodeSchema, sshConnectionFailure } from './nodes.ts';
import type { Nodes } from './nodes.ts';
import { openConfiguredSshTunnel } from './ssh-http-proxy.ts';

export const hostIdentitySchema = z.object({ host: nodeSchema.shape.host, port: nodeSchema.shape.port }).strict();
const fingerprint = (key: Buffer) =>
  'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
export function knownHostFingerprints(source: string, host: string, port: number) {
  const target = port === 22 ? host : `[${host}]:${port}`;
  const result: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (!parts[0] || parts[0].startsWith('#') || parts[0].startsWith('@') || parts.length < 3)
      continue;
    const matches = parts[0].split(',').some((value) => {
      if (value === target) return true;
      if (!value.startsWith('|1|')) return false;
      const [, , salt, digest] = value.split('|');
      try {
        const actual = createHmac('sha1', Buffer.from(salt, 'base64')).update(target).digest();
        const expected = Buffer.from(digest, 'base64');
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      } catch {
        return false;
      }
    });
    if (matches && /^(ssh-|ecdsa-)/.test(parts[1]) && /^[A-Za-z0-9+/]+=*$/.test(parts[2]))
      result.push(fingerprint(Buffer.from(parts[2], 'base64')));
  }
  return [...new Set(result)];
}
export function knownHostRevoked(source: string, host: string, port: number, candidate: string) {
  return source
    .split(/\r?\n/)
    .some(
      (line) =>
        /^\s*@revoked\s+/.test(line) &&
        knownHostFingerprints(line.trim().replace(/^@revoked\s+/, ''), host, port).includes(
          candidate,
        ),
    );
}
export interface HostIdentity {
  id: string;
  host: string;
  port: number;
  fingerprint: string;
  algorithm: string;
  trust: 'known' | 'new' | 'changed';
  known_fingerprints: string[];
  existing_node_ids: string[];
  expires_at: string;
  authentication_attempted: false;
  revoked: boolean;
}
/** Collects a candidate during SSH key exchange; never sends a password or writes known_hosts. */
export class HostIdentities {
  private probes = new Map<string, HostIdentity>();
  private active = new Set<() => void>();
  private closed = false;
  nodes: Nodes;
  constructor(nodes: Nodes) {
    this.nodes = nodes;
  }
  get(id: string) {
    const value = this.probes.get(id);
    if (!value || Date.parse(value.expires_at) <= Date.now())
      fail('HOST_PROBE_EXPIRED', 'Inspect this server again before confirming its identity.');
    return value;
  }
  async inspect(input: unknown) {
    if (this.closed) fail('BUSY', 'Node onboarding is shutting down.');
    if (this.active.size >= 4) fail('BUSY', 'Wait for another host identity check to finish.');
    for (const [id, value] of this.probes)
      if (Date.parse(value.expires_at) <= Date.now()) this.probes.delete(id);
    if (this.probes.size >= 32) this.probes.delete(this.probes.keys().next().value!);
    const { host, port } = hostIdentitySchema.parse(input);
    const ssh2 = await loadSsh2();
    const candidate = await new Promise<{ fingerprint: string; algorithm: string }>(
      (resolve, reject) => {
        const client = new ssh2.Client();
        const transport = new AbortController();
        let settled = false;
        const finish = (value?: { fingerprint: string; algorithm: string }, error?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.active.delete(cancel);
          transport.abort();
          client.destroy();
          value ? resolve(value) : reject(error ?? sshConnectionFailure(undefined));
        };
        const cancel = () => finish(undefined, sshConnectionFailure(undefined));
        const timer = setTimeout(
          () => finish(undefined, sshConnectionFailure({ code: 'ETIMEDOUT' })),
          8000,
        );
        this.active.add(cancel);
        client.on('error', (e) => finish(undefined, sshConnectionFailure(e)));
        client.once('close', () => finish());
        void openConfiguredSshTunnel(host, port, transport.signal).then(socket => {
          if (settled) { socket?.destroy(); return; }
          try {
            client.connect({
              host,
              port,
              sock: socket,
              username: 'crossnode-host-key-probe',
              readyTimeout: 7000,
              authHandler: () => false,
              hostVerifier: (key: Buffer) => {
                let algorithm = 'unknown';
                if (key.length >= 4) {
                  const length = key.readUInt32BE(0);
                  if (length < 100 && length + 4 <= key.length)
                    algorithm = key.subarray(4, 4 + length).toString('ascii');
                }
                finish({ fingerprint: fingerprint(key), algorithm });
                return false;
              },
            });
          } catch (error) {
            socket?.destroy();
            finish(undefined, sshConnectionFailure(error));
          }
        }, error => finish(undefined, error));
      },
    );
    const existing = this.nodes
      .list()
      .filter((node) => node.host.toLowerCase() === host.toLowerCase() && node.port === port);
    let known: string[] = [],
      revoked = false;
    try {
      const filename = path.join(os.homedir(), '.ssh/known_hosts');
      const info = await fs.stat(filename);
      if (info.isFile() && info.size <= 1024 * 1024) {
        const source = await fs.readFile(filename, 'utf8');
        known = knownHostFingerprints(source, host, port);
        revoked = knownHostRevoked(source, host, port, candidate.fingerprint);
      }
    } catch {}
    const registered = existing.map((node) => node.host_key_sha256);
    const expected = registered.length ? registered : known;
    const value: HostIdentity = {
      id: randomUUID(),
      host,
      port,
      ...candidate,
      trust: expected.includes(candidate.fingerprint)
        ? 'known'
        : expected.length
          ? 'changed'
          : 'new',
      known_fingerprints: [...new Set(expected)],
      existing_node_ids: existing.map((node) => node.id),
      expires_at: new Date(Date.now() + 600000).toISOString(),
      authentication_attempted: false,
      revoked,
    };
    this.probes.set(value.id, value);
    return value;
  }
  close() {
    this.closed = true;
    for (const cancel of [...this.active]) cancel();
    this.probes.clear();
  }
}
