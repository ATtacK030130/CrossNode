import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {streamBrowserLaunchOptions} from '../packages/coordinator/src/browsers.ts';
import {macBrowserUpstream} from '../packages/coordinator/src/browser-network.ts';
import {localAgentExecution, observeMacRuntime, parseMacProcessIdentity,
  parseMacRuntimeProcessList} from '../packages/coordinator/src/local-agent-execution.ts';
import {parseDarwinBootIdentity, darwinRuntimeFileSystemIsLocal, dshHomeProfilePrefix, runtimeBootIdentity}
  from '../packages/agent-host/src/runtime-lease.ts';
import {ConversationRuntimes, verifyLocalRuntimeStopped} from '../packages/coordinator/src/conversation-runtimes.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('macOS browser chooses installed Chromium browsers or bundled headless shell, without changing Windows', () => {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const edge = '/Users/test/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
  const arc = '/Applications/Arc.app/Contents/MacOS/Arc';
  const bundled = '/Applications/Crossnode.app/Contents/Resources/runtime/dist/native/browser/chrome-headless-shell';
  assert.deepEqual(streamBrowserLaunchOptions('msedge', {platform: 'win32', exists: () => false}), {channel: 'msedge'});
  assert.deepEqual(streamBrowserLaunchOptions('chrome', {platform: 'darwin', exists: file => file === chrome}), {executablePath: chrome});
  assert.deepEqual(streamBrowserLaunchOptions('chrome', {platform: 'darwin', home: '/Users/test', exists: file => file === edge}), {executablePath: edge});
  assert.deepEqual(streamBrowserLaunchOptions('msedge', {platform: 'darwin', exists: file => file === chrome}), {executablePath: chrome});
  assert.deepEqual(streamBrowserLaunchOptions('chrome', {platform: 'darwin', exists: file => file === arc}), {executablePath: arc});
  assert.deepEqual(streamBrowserLaunchOptions('chrome', {platform: 'darwin', bundledPath: bundled, exists: file => file === bundled}), {executablePath: bundled});
  assert.throws(() => streamBrowserLaunchOptions('chrome', {platform: 'darwin', exists: () => false}), {code: 'BROWSER_NOT_INSTALLED'});
});

test('macOS effective static proxies retain protocol routing and exceptions; PAC is explicit', () => {
  const route = macBrowserUpstream(`<dictionary> {
    HTTPEnable : 1
    HTTPProxy : 127.0.0.1
    HTTPPort : 7890
    HTTPSEnable : 1
    HTTPSProxy : ::1
    HTTPSPort : 7891
    ExceptionsList : <array> {
      0 : *.internal.example
    }
  }`);
  assert.equal(route.source, 'macos_static');
  assert.equal(route.forTarget(new URL('https://public.example'))?.host, '::1');
  assert.equal(route.forTarget(new URL('https://public.example'))?.port, 7891);
  assert.equal(route.forTarget(new URL('http://public.example'))?.port, 7890);
  assert.equal(route.forTarget(new URL('https://a.internal.example')), null);
  assert.equal(macBrowserUpstream('<dictionary> {}').source, 'direct');
  assert.equal(macBrowserUpstream('SOCKSEnable : 1\nSOCKSProxy : localhost\nSOCKSPort : 1080').forTarget(new URL('https://public.example'))?.protocol, 'socks5:');
  assert.throws(() => macBrowserUpstream('ProxyAutoConfigEnable : 1'), {code: 'BROWSER_PROXY_UNSUPPORTED'});
  assert.throws(() => macBrowserUpstream('HTTPEnable : 1\nHTTPProxy : 127.0.0.1'), {code: 'BROWSER_PROXY_UNAVAILABLE'});
});

test('macOS boot and filesystem evidence identifies the exact boot and refuses nested network mounts', () => {
  const boot = parseDarwinBootIdentity('AABBCCDD-1234-5678-90AB-0123456789AB', '{ sec = 1700000000, usec = 123456 } Wed Nov 15',
    '  "IOPlatformUUID" = "12345678-1234-1234-1234-1234567890AB"');
  assert.equal(boot?.source, 'darwin');
  assert.equal(boot?.started_at, '2023-11-14T22:13:20.123Z');
  assert.match(boot!.machine_id, /^[a-f0-9]{64}$/);
  assert.equal(parseDarwinBootIdentity('bad', '{ sec = 1700000000, usec = 0 }', ''), null);
  assert.equal(parseDarwinBootIdentity('AABBCCDD-1234-5678-90AB-0123456789AB', '{ sec = 9999999999999, usec = 0 }',
    '"IOPlatformUUID" = "12345678-1234-1234-1234-1234567890AB"'), null);
  const mounts = '/dev/disk1 on / (apfs, local, journaled)\nserver:/share on /Volumes/Network (nfs, nodev)\n/dev/disk2 on /Volumes/Local Drive (apfs, local)';
  assert.equal(darwinRuntimeFileSystemIsLocal('/Users/test/.crossnode', mounts), true);
  assert.equal(darwinRuntimeFileSystemIsLocal('/Volumes/Network/home', mounts), false);
  assert.equal(darwinRuntimeFileSystemIsLocal('/Volumes/Local Drive/home', mounts), true);
  assert.equal(darwinRuntimeFileSystemIsLocal('/Users/test', 'unreadable'), false);
});

test('macOS process evidence ignores other users/self and preserves creation identity without shell interpolation', async () => {
  const input = {runtime_directory: '/Users/test/runtime with spaces', dsh_home: '/Users/test/dsh'};
  const table = '100 501 /usr/local/bin/node /Users/test/runtime with spaces/runtime-bootstrap.json\n'
    + '101 502 /usr/local/bin/node /Users/test/dsh\n102 501 /usr/local/bin/node /Users/test/dsh\n103 501 <defunct>\n';
  assert.equal(parseMacRuntimeProcessList(table, input, 501, 102), 1);
  const desktopWorker = `104 501 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness /Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js --profile ${dshHomeProfilePrefix(input.dsh_home)}11111111-2222-3333-4444-555555555555\n`;
  const otherDesktopWorker = `105 501 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness .../cli.js --profile ${dshHomeProfilePrefix('/Users/test/other-dsh')}11111111-2222-3333-4444-555555555555\n`;
  assert.equal(parseMacRuntimeProcessList(table + desktopWorker + otherDesktopWorker, input, 501, 102), 2);
  assert.throws(() => parseMacRuntimeProcessList('truncated', input, 501, 102));
  const requested: string[][] = [];
  const observation = await observeMacRuntime(input, 100, {uid: 501, selfPid: 102, query: async args => {
    requested.push(args);
    if (args.includes('-axo')) return table;
    return args.includes('lstart=') ? 'Wed Nov  4 05:30:00 2026\n' : '/usr/local/bin/node\n';
  }});
  assert.equal(observation.matching_workers, 1);
  assert.deepEqual(observation.supervisor, {pid: 100, created_at: '2026-11-04T05:30:00.000Z', executable: '/usr/local/bin/node'});
  assert.deepEqual(requested[0], ['-ww', '-axo', 'pid=,uid=,args=']);
  assert.throws(() => parseMacProcessIdentity(100, 'invalid', '/usr/local/bin/node'));
});

test('real POSIX local worker starts without a model, owns its runtime and closes cleanly',
  {skip: !['darwin', 'linux'].includes(process.platform), timeout: 25000}, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-macos-worker-'));
    t.after(async () => { await fs.rm(directory, {recursive: true, force: true}); });
    const boot = await runtimeBootIdentity();
    assert.equal(boot?.source, process.platform, 'A real kernel boot identity is required before publishing a worker.');
    const entry = {key: 'macos-claude-fixture', binding: 'fixture', node: 'local', provider: 'claude',
      directory, lease: 'a'.repeat(48), alive: true, preparing: true, idleAt: Date.now(), intentionalStop: false,
      shutdown: async () => {}, readyResolve: () => {}, readyReject: () => {},
      host: {server: {address: () => ({port: 12345})}, shutdownHooks: new Set()}};
    const pool = new ConversationRuntimes({} as Nodes) as any;
    const transport = await pool.start(entry, process.env, new AbortController().signal);
    entry.preparing = false; Object.assign(entry, {transport});
    t.after(() => pool.drop(entry, true));
    const owner = JSON.parse(await fs.readFile(path.join(directory, 'runtime-owner.json'), 'utf8'));
    assert.equal(owner.boot.source, process.platform);
    if (process.platform === 'linux') assert.match(owner.supervisor.start_ticks, /^\d+$/);
    assert.equal(owner.supervisor.executable, process.execPath);
    assert.equal((await verifyLocalRuntimeStopped({node_id: 'local', provider: 'claude', runtime_directory: directory})).reason, 'RUNTIME_STILL_RUNNING');
    await pool.drop(entry, true);
    assert.equal(await fs.access(path.join(directory, 'runtime-owner.json')).then(() => true, () => false), false);
  });

test('real POSIX local execution passes literal arguments and cancels its owned process group',
  {skip: !['darwin', 'linux'].includes(process.platform), timeout: 10000}, async () => {
    let output = '';
    const literal = 'a path; $(do-not-execute) 中文';
    const execution = localAgentExecution(process.execPath, ['-e',
      'console.log(JSON.stringify(process.argv[1]));process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)', literal],
      process.cwd(), process.env, (stream, bytes) => { if (stream === 'stdout') output += bytes.toString(); });
    const closed = new Promise<void>((resolve, reject) => { execution.child.once('close', () => resolve()); execution.child.once('error', reject); });
    try {
      const deadline = Date.now() + 3000;
      while (!output.includes('\n') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(JSON.parse(output.trim()), literal);
    } finally { execution.stop(); await closed; }
    assert.equal(execution.exitCode, 0);
  });

test('POSIX stop waits for a TERM-ignoring descendant even after its group leader exits',
  {skip: !['darwin', 'linux'].includes(process.platform), timeout: 12000}, async () => {
    let output = '';
    const script = `const {spawn}=require('node:child_process');
      spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});console.log(process.pid);setInterval(()=>{},1000)'],
        {stdio:['ignore','inherit','inherit']});
      process.on('SIGTERM',()=>process.exit(0));
      setInterval(()=>{},1000);`;
    const execution = localAgentExecution(process.execPath, ['-e', script], process.cwd(), process.env,
      (stream, bytes) => { if (stream === 'stdout') output += bytes.toString(); });
    const closed = new Promise<void>((resolve, reject) => { execution.child.once('close', () => resolve()); execution.child.once('error', reject); });
    try {
      const deadline = Date.now() + 3000;
      while (!output.includes('\n') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      const descendant = Number(output.trim()); assert.ok(Number.isInteger(descendant) && descendant > 1);
      execution.stop(); await closed;
      const status = await promisify(execFile)('/bin/ps', ['-p', String(descendant), '-o', 'stat='], {encoding: 'utf8'})
        .then(result => result.stdout.trim(), error => { if (error.code === 1) return ''; throw error; });
      assert.ok(!status || status.startsWith('Z'), 'The owned descendant stopped; an unreaped zombie cannot execute.');
      assert.equal(execution.error?.code, 'EXECUTOR_FORCED_STOP');
    } finally { execution.stop(); await closed; }
  });
