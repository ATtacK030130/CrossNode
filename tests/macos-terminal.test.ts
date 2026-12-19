import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localTerminalShell, startLocalTerminal, terminalHelperFilename } from '../packages/coordinator/src/local-terminal.ts';
import { terminalProcedures } from '../packages/coordinator/src/terminal-contracts.ts';

test('macOS shell selection uses executable argv and login mode without interpreting commands', async () => {
  const available = async (file: string) => ['/bin/zsh', '/bin/bash', '/bin/sh', '/opt/homebrew/bin/fish'].includes(file);
  assert.deepEqual(await localTerminalShell('default', { SHELL: '/opt/homebrew/bin/fish' }, { platform: 'darwin', available }),
    { executable: '/opt/homebrew/bin/fish', args: ['-l'], name: 'fish' });
  assert.deepEqual(await localTerminalShell('default', { SHELL: 'zsh -c unsafe' }, { platform: 'darwin', available }),
    { executable: '/bin/zsh', args: ['-l'], name: 'zsh' });
  assert.deepEqual(await localTerminalShell('bash', {}, { platform: 'darwin', available }),
    { executable: '/bin/bash', args: ['-l'], name: 'bash' });
  await assert.rejects(localTerminalShell('zsh -c unsafe', {}, { platform: 'darwin', available }), { code: 'INVALID_INPUT' });
  await assert.rejects(localTerminalShell('cmd', {}, { platform: 'darwin', available }), { code: 'INVALID_INPUT' });
  await assert.rejects(localTerminalShell('default', {}, { platform: 'darwin', available: async () => false }), { code: 'NOT_FOUND' });
  const request = { project_id: 'p', target: { kind: 'conversation', id: 'c' }, id: 't' };
  for (const shell of ['default', 'zsh', 'bash', 'sh']) assert.equal(terminalProcedures['terminals.create'].parse({ ...request, shell }).shell, shell);
});

test('macOS terminal manifests cannot select a Windows image or a relative path outside the helper directory', () => {
  const name = 'crossnode-terminal-0123456789abcdef';
  assert.equal(terminalHelperFilename(name, 'darwin'), true);
  assert.equal(terminalHelperFilename(name + '.exe', 'win32'), true);
  for (const file of [name + '.exe', '../' + name, '/tmp/' + name, name + '/child', name + ';cmd'])
    assert.equal(terminalHelperFilename(file, 'darwin'), false);
  assert.equal(terminalHelperFilename(name, 'win32'), false);
});

const until = async (condition: () => boolean | Promise<boolean>, label: string) => {
  const end = Date.now() + 12000;
  while (Date.now() < end) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 30)); }
  assert.fail(label);
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const plain = (value: string) => value.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

const shell = process.platform === 'linux' ? 'bash' : 'zsh';
const posix = ['darwin', 'linux'].includes(process.platform);
test('POSIX shell is a real controlling PTY with resize, Ctrl+C and session-wide foreground/background cleanup',
  { skip: !posix, timeout: 45000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-macos-terminal-'));
    let output = '', result: { code: number | null } | undefined;
    const errors: Error[] = [];
    const terminal = await startLocalTerminal({ cwd: directory, cols: 90, rows: 30, shell,
      onData: bytes => { output += bytes.toString('utf8'); }, onExit: value => { result = value; }, onError: error => errors.push(error) });
    t.after(async () => {
      await terminal.transport.close();
      const real = await fs.realpath(directory);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-macos-terminal-'));
      await fs.rm(real, { recursive: true });
    });
    assert.equal(terminal.shell, shell);
    await terminal.transport.write("[ -t 0 ] && [ -t 1 ] && printf '\\nPTY_IS_REAL\\n'\r");
    await until(() => /\r?\nPTY_IS_REAL\r?\n/.test(plain(output)), 'Shell does not have real terminal stdio');
    await terminal.transport.resize(117, 37);
    await terminal.transport.write("stty size\r");
    await until(() => /\r?\n37 117\r?\n/.test(plain(output)), 'PTY resize did not reach the kernel');
    await terminal.transport.write("printf '%s\\n' '{\"type\":\"exit\",\"code\":99}'\r");
    await until(() => output.includes('"code":99'), 'Shell JSON output was lost');
    assert.equal(result, undefined, 'Shell bytes cannot forge helper control events');
    const program = path.join(directory, 'wait.cjs'), childPid = path.join(directory, 'child.pid');
    await fs.writeFile(program, `require('node:fs').writeFileSync(process.argv[2],String(process.pid));setInterval(()=>{},1000);`);
    await terminal.transport.write(`${quote(process.execPath)} ${quote(program)} ${quote(childPid)}\r`);
    await until(() => fs.access(childPid).then(() => true, () => false), 'Foreground child did not start');
    const interrupted = Number(await fs.readFile(childPid, 'utf8'));
    await terminal.transport.write('\x03');
    await until(() => !alive(interrupted), 'Ctrl+C did not interrupt the foreground job');
    await terminal.transport.write("printf '\\nAFTER_INTERRUPT\\n'\r");
    await until(() => /\r?\nAFTER_INTERRUPT\r?\n/.test(plain(output)), 'Shell did not remain interactive after interrupt');
    const backgroundPid = path.join(directory, 'background.pid'), foregroundPid = path.join(directory, 'foreground.pid');
    await terminal.transport.write(`${quote(process.execPath)} ${quote(program)} ${quote(backgroundPid)} &\r`);
    await until(() => fs.access(backgroundPid).then(() => true, () => false), 'Background job did not start');
    await terminal.transport.write(`${quote(process.execPath)} ${quote(program)} ${quote(foregroundPid)}\r`);
    await until(() => fs.access(foregroundPid).then(() => true, () => false), 'Second foreground job did not start');
    const foreground = Number(await fs.readFile(foregroundPid, 'utf8'));
    const background = Number(await fs.readFile(backgroundPid, 'utf8'));
    await terminal.transport.close();
    await until(() => !alive(terminal.pid!) && !alive(foreground) && !alive(background), 'Owned terminal session left running jobs');
    assert.ok(result);
    assert.deepEqual(errors, []);
  });

test('POSIX normal shell exit reports the real status', { skip: !posix, timeout: 15000 }, async () => {
  let result: { code: number | null } | undefined;
  const terminal = await startLocalTerminal({ cwd: process.cwd(), cols: 80, rows: 24, shell, onData: () => {}, onExit: value => { result = value; } });
  try {
    await terminal.transport.write('exit 7\r');
    await until(() => !!result, 'No shell exit result');
    assert.equal(result?.code, 7);
  } finally { await terminal.transport.close(); }
});
