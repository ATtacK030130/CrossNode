import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import ssh2 from 'ssh2';
import type { SFTPWrapper } from 'ssh2';
import { serviceCall, serviceDirectory } from '../packages/connection-service/src/control.ts';
import { trustedFingerprint } from './frontend-connection.ts';
import { shellQuote } from '../packages/coordinator/src/nodes.ts';
import { toolNames } from '../packages/contracts/src/index.ts';
const id = process.argv[process.argv.indexOf('--id') + 1];
const settingsIndex = process.argv.indexOf('--claude-settings');
const claudeSettings = settingsIndex < 0 ? undefined : process.argv[settingsIndex + 1];
if (settingsIndex >= 0 && (!claudeSettings || !/^\/[a-zA-Z0-9_./-]+$/.test(claudeSettings) || claudeSettings.split('/').includes('..')))
  throw new Error('--claude-settings requires an absolute remote file path.');
if (!id?.startsWith('frontend-')) throw new Error('Pass --id <managed frontend connection>.');
const state = await serviceCall(await serviceDirectory(), 'connections.get', { id });
if (!state.available) throw new Error('Connection is not available.');
const profile = state.profile,
  remote = profile.remote_directory as string,
  node = profile.node;
const pin = trustedFingerprint(
  await fs.readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8'),
  (node.port ?? 22) === 22 ? node.host : '[' + node.host + ']:' + node.port,
);
if (pin !== node.host_key_sha256) throw new Error('SSH host key changed');
if (!process.stdin.isTTY) throw new Error('Use an interactive terminal for hidden SSH input.');
let secret = await new Promise<string>((resolve, reject) => {
  process.stdout.write('SSH password (hidden, memory only): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  let value = '';
  const receive = (chunk: string) => {
    for (const ch of chunk) {
      if (['\r', '\n', '\u0003'].includes(ch)) {
        process.stdin.off('data', receive);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write('\n');
        if (ch === '\u0003' || !value) reject(new Error('Cancelled'));
        else resolve(value);
        value = '';
        return;
      }
      if (ch === '\b' || ch === '\u007f') value = value.slice(0, -1);
      else if (ch >= ' ') value += ch;
    }
  };
  process.stdin.on('data', receive);
});
const client = new ssh2.Client();
let sftp: SFTPWrapper | undefined;
const probe = remote + '/probe-visual-' + randomUUID() + '.mjs';
try {
  await new Promise<void>((resolve, reject) => {
    client.once('ready', resolve);
    client.on('error', () => reject(new Error('SSH connection failed')));
    client.connect({
      host: node.host,
      port: node.port,
      username: node.username,
      password: secret,
      readyTimeout: 15000,
      hostVerifier: (key: Buffer) =>
        'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') === pin,
    });
  });
  secret = '';
  sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
    client.sftp((err, s) => (err ? reject(err) : resolve(s))),
  );
  const bytes = await fs.readFile(fileURLToPath(new URL('probe-visual-mcp.mjs', import.meta.url)));
  await new Promise<void>((resolve, reject) =>
    sftp!.writeFile(probe, bytes, { mode: 0o600, flag: 'wx' }, (err) =>
      err ? reject(err) : resolve(),
    ),
  );
  const args = [node.remote_node, probe, remote + '/crossnode-mcp.mjs', remote + '/bridge.json'];
  if (node.execution_user && node.execution_user !== node.username)
    args.unshift('runuser', '-u', node.execution_user, '--');
  const uidgid = await new Promise<{ uid: number; gid: number }>((resolve, reject) =>
    sftp!.stat(remote + '/start-claude.sh', (err, attrs) => (err ? reject(err) : resolve(attrs))),
  );
  await new Promise<void>((resolve, reject) =>
    sftp!.chown(probe, uidgid.uid, uidgid.gid, (err) => (err ? reject(err) : resolve())),
  );
  const output = await new Promise<string>((resolve, reject) => {
    client.exec(args.map(shellQuote).join(' '), (err, channel) => {
      if (err) return reject(new Error('Remote probe launch failed'));
      let text = '',
        stderr = '';
      const timer = setTimeout(() => {
        channel.close();
        reject(new Error('Remote probe timed out'));
      }, 75000);
      channel.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.length > 5 * 1024 * 1024) {
          channel.close();
          reject(new Error('Remote probe output limit'));
        }
      });
      channel.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-1200);
      });
      channel.once('error', () => {
        clearTimeout(timer);
        reject(new Error('Remote probe failed'));
      });
      channel.once('close', (code: number) => {
        clearTimeout(timer);
        code === 0
          ? resolve(text)
          : reject(new Error('Remote probe exited ' + code + ': ' + stderr));
      });
    });
  });
  const result = JSON.parse(output);
  const evidence = path.resolve('.crossnode', 'remote-visual-' + Date.now());
  await fs.mkdir(evidence, { recursive: true });
  for (const [index, frame] of result.frames.entries()) {
    const image = Buffer.from(frame.image_base64, 'base64');
    if ('sha256:' + createHash('sha256').update(image).digest('hex') !== frame.sha256)
      throw new Error('Received image hash mismatch');
    frame.path = path.join(evidence, 'frame-' + index + '.png');
    await fs.writeFile(frame.path, image);
    delete frame.image_base64;
  }
  result.remote_verified = true;
  result.image_model_verified = false;
  if (process.argv.includes('--model')) {
    const allowed = ['workspace_info', 'visual_capture'];
    const args = [
      node.remote_claude,
      '-p',
      '--no-session-persistence',
      '--max-turns',
      '4',
      '--output-format',
      'stream-json',
      '--verbose',
      '--tools',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      remote + '/mcp.json',
      '--setting-sources',
      '',
      ...(claudeSettings ? ['--settings', claudeSettings] : []),
      '--allowedTools',
      ...allowed.map((tool) => 'mcp__crossnode__' + tool),
      '--disallowedTools',
      ...toolNames
        .filter((tool) => !allowed.includes(tool))
        .map((tool) => 'mcp__crossnode__' + tool),
    ];
    if (node.execution_user && node.execution_user !== node.username)
      args.unshift('runuser', '-u', node.execution_user, '--');
    const command = 'cd ' + shellQuote(remote) + ' && ' + args.map(shellQuote).join(' ');
    const prompt =
      'This is a read-only visual transport acceptance test. Use only mcp__crossnode__workspace_info and mcp__crossnode__visual_capture. Call visual_capture once for https://belay.coldsmirk.com/ with width 1280, height 800, frame_offsets_ms [1500]. Inspect the actual returned image content block. In English, describe the left and right halves of the image, two visible colors and the position of the main call-to-action buttons. State explicitly whether you received an actual image or only text. If no image is available, report that instead of guessing from metadata. Do not open other URLs or perform any file or command work.';
    result.model = await new Promise((resolve, reject) => {
      client.exec(command, (err, channel) => {
        if (err) return reject(new Error('Could not launch isolated Claude verification'));
        let buffer = '',
          text = '';
        let final: { is_error?: boolean; result?: string; subtype?: string } | undefined;
        let imageBlocks = 0;
        const calls: string[] = [];
        const consume = (line: string) => {
          try {
            const e = JSON.parse(line);
            if (e.type === 'result')
              final = {
                is_error: e.is_error,
                result: typeof e.result === 'string' ? e.result.slice(0, 12000) : undefined,
                subtype: e.subtype,
              };
            const walk = (value: unknown) => {
              if (!value || typeof value !== 'object') return;
              const object = value as Record<string, unknown>;
              if (object.type === 'tool_use' && typeof object.name === 'string')
                calls.push(object.name);
              if (object.type === 'image') imageBlocks++;
              if (object.type === 'text' && typeof object.text === 'string')
                text = (text + '\n' + object.text).slice(-12000);
              for (const [key, nested] of Object.entries(object))
                if (!['data', 'text', 'result', 'delta'].includes(key)) {
                  if (Array.isArray(nested)) nested.forEach(walk);
                  else walk(nested);
                }
            };
            walk(e.message);
          } catch {
            /* Only normalized diagnostic evidence is retained. */
          }
        };
        const timer = setTimeout(() => {
          channel.signal('TERM');
          channel.close();
          reject(new Error('Claude visual verification timed out'));
        }, 150000);
        channel.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          if (buffer.length > 6 * 1024 * 1024) {
            channel.close();
            reject(new Error('Claude verification output limit'));
            return;
          }
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            consume(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
          }
        });
        channel.stderr.resume();
        channel.once('error', () => {
          clearTimeout(timer);
          reject(new Error('Claude verification channel failed'));
        });
        channel.once('close', (code: number) => {
          clearTimeout(timer);
          if (buffer.trim()) consume(buffer);
          resolve({
            exit_code: code,
            called_tools: calls,
            image_blocks_in_transcript: imageBlocks,
            final: final ?? null,
            assistant_text: final?.result ?? text,
            separate_session: true,
            no_session_persistence: true,
          });
        });
        channel.end(prompt + '\n');
      });
    });
    result.model_called = true;
    result.image_model_verified =
      result.model.exit_code === 0 &&
      !result.model.final?.is_error &&
      result.model.called_tools.includes('mcp__crossnode__visual_capture') &&
      result.model.image_blocks_in_transcript > 0;
  }
  await fs.writeFile(path.join(evidence, 'report.json'), JSON.stringify(result, null, 2));
  console.log(
    JSON.stringify({
      status: result.status,
      report: path.join(evidence, 'report.json'),
      frames: result.frames,
      remote_verified: true,
      image_model_verified: result.image_model_verified,
      model: result.model ?? null,
    }),
  );
} finally {
  secret = '';
  if (sftp) {
    await new Promise<void>((resolve) => sftp!.unlink(probe, () => resolve()));
    sftp.end();
  }
  client.end();
}
