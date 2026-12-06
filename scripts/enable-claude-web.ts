import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import ssh2 from 'ssh2';
import type { SFTPWrapper } from 'ssh2';
import { serviceCall, serviceDirectory } from '../packages/connection-service/src/control.ts';
import { shellQuote } from '../packages/coordinator/src/nodes.ts';
import { enableClaudeWebTools, trustedFingerprint } from './frontend-connection.ts';

const index = process.argv.indexOf('--id');
const connectionId = index < 0 ? '' : process.argv[index + 1];
if (!connectionId || !/^[a-zA-Z0-9_-]{1,100}$/.test(connectionId))
  throw new Error('Usage: node scripts/enable-claude-web.ts --id <active-connection-id> [--plan]');
const status = await serviceCall(await serviceDirectory(), 'connections.get', { id: connectionId });
if (!status.available || status.status?.state !== 'ready')
  throw new Error(
    'The selected managed connection is not ready. The existing bridge must remain available.',
  );
const node = status.profile.node;
const remoteDirectory = status.profile.remote_directory as string;
if (!/^\/[a-zA-Z0-9_./-]+$/.test(remoteDirectory) || remoteDirectory.split('/').includes('..'))
  throw new Error('Remote directory is invalid.');
if (process.argv.includes('--plan')) {
  console.log(
    JSON.stringify(
      {
        connection_id: connectionId,
        remote_directory: remoteDirectory,
        target: 'start-claude.sh',
        bridge_restarted: false,
        model_restarted: false,
        action:
          'replace only the built-in tool flags or repair launcher ownership; retain the original backup',
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
if (!process.stdin.isTTY)
  throw new Error('Run in a local interactive terminal for hidden SSH authentication.');
const known = await fs.readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8');
const pinned = trustedFingerprint(known, (node.port ?? 22) === 22 ? node.host : '[' + node.host + ']:' + node.port);
if (pinned !== node.host_key_sha256)
  throw new Error('Stored SSH host key does not match the active connection.');
let password = await new Promise<string>((resolve, reject) => {
  process.stdout.write('SSH password (hidden, memory only): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  let value = '';
  const receive = (chunk: string) => {
    for (const char of chunk) {
      if (char === '\r' || char === '\n' || char === '\u0003') {
        process.stdin.off('data', receive);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write('\n');
        if (char === '\u0003' || !value) reject(new Error('Cancelled.'));
        else resolve(value);
        value = '';
        return;
      }
      if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
      else if (char >= ' ') value += char;
    }
  };
  process.stdin.on('data', receive);
});
const client = new ssh2.Client();
try {
  await new Promise<void>((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', () => reject(new Error('SSH authentication or connection failed.')));
    client.connect({
      host: node.host,
      port: node.port,
      username: node.username,
      password,
      readyTimeout: 15000,
      hostVerifier: (key: Buffer) =>
        'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') === pinned,
    });
  });
  password = '';
  const readableByExecutionUser = (filename: string) =>
    new Promise<void>((resolve, reject) => {
      const command =
        node.execution_user && node.execution_user !== node.username
          ? 'runuser -u ' + shellQuote(node.execution_user) + ' -- test -r ' + shellQuote(filename)
          : 'test -r ' + shellQuote(filename);
      client.exec(command, (error, channel) => {
        if (error)
          return reject(new Error('Could not check launcher readability as the Claude user.'));
        channel.on('data', () => {});
        channel.stderr.on('data', () => {});
        channel.once('error', () => reject(new Error('Launcher readability check failed.')));
        channel.once('close', (code: number) =>
          code === 0
            ? resolve()
            : reject(new Error('Claude execution user cannot read the launcher.')),
        );
      });
    });
  const sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
    client.sftp((error, value) => (error ? reject(error) : resolve(value))),
  );
  try {
    const read = (filename: string) =>
      new Promise<Buffer>((resolve, reject) =>
        sftp.readFile(filename, (error, bytes) => (error ? reject(error) : resolve(bytes))),
      );
    const write = (filename: string, bytes: Buffer) =>
      new Promise<void>((resolve, reject) =>
        sftp.writeFile(filename, bytes, { mode: 0o600, flag: 'wx' }, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    const rename = (from: string, to: string) =>
      new Promise<void>((resolve, reject) =>
        sftp.rename(from, to, (error) => (error ? reject(error) : resolve())),
      );
    const stat = (filename: string) =>
      new Promise<{ uid: number; gid: number; mode: number }>((resolve, reject) =>
        sftp.stat(filename, (error, value) => (error ? reject(error) : resolve(value))),
      );
    const chown = (filename: string, uid: number, gid: number) =>
      new Promise<void>((resolve, reject) =>
        sftp.chown(filename, uid, gid, (error) => (error ? reject(error) : resolve())),
      );
    const chmod = (filename: string, mode: number) =>
      new Promise<void>((resolve, reject) =>
        sftp.chmod(filename, mode, (error) => (error ? reject(error) : resolve())),
      );
    const target = remoteDirectory + '/start-claude.sh';
    const original = await read(target);
    if (original.length > 32768)
      throw new Error('Remote launcher is larger than expected; review it manually.');
    const upgrade = enableClaudeWebTools(original.toString('utf8'));
    if (!upgrade.changed) {
      const backups = await new Promise<Array<{ filename: string }>>((resolve, reject) =>
        sftp.readdir(remoteDirectory, (error, entries) =>
          error ? reject(error) : resolve(entries),
        ),
      );
      const prior = backups
        .map((entry) => entry.filename)
        .filter((name) => /^start-claude[.]sh[.]backup-[0-9TZ-]+-[a-f0-9]{8}$/.test(name))
        .sort()
        .at(-1);
      if (!prior)
        throw new Error('Original launcher backup is missing; cannot infer safe ownership.');
      const backup = remoteDirectory + '/' + prior;
      const backupContent = await read(backup);
      if (enableClaudeWebTools(backupContent.toString('utf8')).script !== upgrade.script)
        throw new Error('Launcher and backup do not match; ownership repair needs manual review.');
      const owner = await stat(backup);
      const current = await stat(target);
      if (current.uid !== owner.uid || current.gid !== owner.gid || (current.mode & 0o400) === 0) {
        await chown(target, owner.uid, owner.gid);
        await chmod(target, 0o600);
      }
      const repaired = await stat(target);
      if (repaired.uid !== owner.uid || repaired.gid !== owner.gid || (repaired.mode & 0o400) === 0)
        throw new Error('Remote launcher ownership repair did not verify.');
      await readableByExecutionUser(target);
      console.log(
        JSON.stringify({
          status:
            current.uid === owner.uid && current.gid === owner.gid
              ? 'already-updated'
              : 'permissions-repaired',
          connection_id: connectionId,
          owner_matches_original: true,
          model_restarted: false,
          web_tool_call_verified: false,
        }),
      );
    } else {
      const suffix =
        new Date().toISOString().replaceAll(':', '').replaceAll('.', '') +
        '-' +
        randomUUID().slice(0, 8);
      const backup = target + '.backup-' + suffix;
      const staged = target + '.staged-' + suffix;
      const bytes = Buffer.from(upgrade.script);
      const owner = await stat(target);
      await write(staged, bytes);
      if (!Buffer.from(await read(staged)).equals(bytes))
        throw new Error(
          'Staged remote launcher verification failed; original launcher remains in place.',
        );
      await chown(staged, owner.uid, owner.gid);
      await chmod(staged, 0o600);
      const stagedOwner = await stat(staged);
      if (
        stagedOwner.uid !== owner.uid ||
        stagedOwner.gid !== owner.gid ||
        (stagedOwner.mode & 0o400) === 0
      )
        throw new Error(
          'Staged remote launcher ownership verification failed; original launcher remains in place.',
        );
      await rename(target, backup);
      try {
        await rename(staged, target);
      } catch (error) {
        await rename(backup, target).catch(() => {});
        throw error;
      }
      if (!Buffer.from(await read(target)).equals(bytes))
        throw new Error(
          'Remote launcher differs after activation; restore the timestamped backup before using it.',
        );
      const activated = await stat(target);
      if (
        activated.uid !== owner.uid ||
        activated.gid !== owner.gid ||
        (activated.mode & 0o400) === 0
      )
        throw new Error(
          'Remote launcher permissions differ after activation; restore the timestamped backup.',
        );
      await readableByExecutionUser(target);
      console.log(
        JSON.stringify({
          status: 'updated',
          connection_id: connectionId,
          backup,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          owner_matches_original: true,
          bridge_restarted: false,
          model_restarted: false,
          web_tool_call_verified: false,
        }),
      );
    }
  } finally {
    sftp.end();
  }
} finally {
  password = '';
  client.end();
}
