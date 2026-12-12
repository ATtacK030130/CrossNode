import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {probeRemoteRuntimeStopped,scanLinuxRuntimeProcesses} from '../packages/agent-host/src/runtime-recovery-probe.ts';
import {verifyRemoteRuntimeStopped} from '../packages/coordinator/src/conversation-runtimes.ts';
import {
  nodeCredentialBinding,
  nodeSchema,
  readPrivateKeyFile,
  resolvePrivateKeyFilePath,
  windowsFramedNodeStdinCommand,
  type Nodes,
} from '../packages/coordinator/src/nodes.ts';
import { reasonInfo } from '../packages/workbench/src/lib-onboarding.ts';
import {CrossnodeError as LightweightError} from '../packages/contracts/src/error.ts';
import {CrossnodeError,publicError} from '../packages/contracts/src/index.ts';

test('lightweight runtime errors retain the protocol error identity and public response',()=>{
  assert.equal(LightweightError,CrossnodeError);
  const error=new LightweightError('BUSY','Known runtime lease is active.');
  assert.ok(error instanceof CrossnodeError);
  assert.deepEqual(publicError(error),{code:'BUSY',message:'Known runtime lease is active.'});
});

const lease='e'.repeat(48);
const errno=(code:string)=>Object.assign(new Error(code),{code});
const input={provider:'claude',runtime_directory:'/home/dev/crossnode/run-1'};
function procIo(rows:Record<string,{uid:number;cmd?:string;cwd?:string;cwdUid?:number;cwdError?:string;error?:string;gone?:boolean}>){
  return {
    readdir:async()=>Object.keys(rows),
    stat:async(p:string)=>{
      const row=rows[path.basename(p)];if(!row||row.gone)throw errno('ENOENT');return{uid:row.uid};
    },
    lstat:async(p:string)=>{
      const row=rows[path.basename(path.dirname(p))];if(!row||row.gone)throw errno('ENOENT');return{uid:row.cwdUid??row.uid};
    },
    readFile:async(p:string)=>{const row=rows[path.basename(path.dirname(p))];if(row.error)throw errno(row.error);return row.cmd??'';},
    readlink:async(p:string)=>{const row=rows[path.basename(path.dirname(p))];if(row.error)throw errno(row.error);if(row.cwdError)throw errno(row.cwdError);return row.cwd??'/home/dev';},
  } as unknown as Pick<typeof fs,'readdir'|'stat'|'readFile'|'readlink'|'lstat'>;
}
test('remote scan ignores foreign UIDs and its own helper, and never reads their restricted data',async()=>{
  assert.equal(await scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,io:procIo({
    '10':{uid:0,error:'EACCES'},'99':{uid:1000,error:'EACCES'},'42':{uid:1000,cmd:'node\0other.js',cwd:'/tmp/other'},
  })}),false);
});
test('remote scan catches orphan provider processes by cwd as well as bootstrap and DSH home arguments',async()=>{
  for(const row of [
    {uid:1000,cmd:'node\0'+path.join(input.runtime_directory,'runtime-bootstrap.json')},
    {uid:1000,cmd:'claude\0--resume\0native-id',cwd:input.runtime_directory},
    {uid:1000,cmd:'node\0/home/dev/dsh/profiles/owned/bootstrap.mjs'},
  ])assert.equal(await scanLinuxRuntimeProcesses({...input,dsh_home:'/home/dev/dsh'},
    {uid:1000,selfPid:99,io:procIo({'42':row})}),true);
});
test('own-user permission errors fail verification while an exited proc entry is harmless',async()=>{
  await assert.rejects(scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,
    io:procIo({'42':{uid:1000,error:'EACCES'}})}),{code:'EACCES'});
  await assert.rejects(scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,
    io:procIo({'42':{uid:1000,cmd:'node\0other.js',cwdUid:1000,cwdError:'EACCES'}})}),{code:'EACCES'});
  assert.equal(await scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,
    io:procIo({'42':{uid:1000,gone:true}})}),false);
});
test('remote scan skips root-owned non-dumpable /proc/<pid>/cwd (sshd, sd-pam) after checking cmdline',async()=>{
  assert.equal(await scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,io:procIo({
    '110570':{uid:1000,cmd:'sshd: crossnode@notty\0',cwdUid:0,cwdError:'EACCES'},
    '2933':{uid:1000,cmd:'(sd-pam)\0',cwdUid:0,cwdError:'EACCES'},
    '42':{uid:1000,cmd:'node\0other.js',cwd:'/tmp/other'},
  })}),false);
  // Cmdline match is still detected even if cwd is root-owned and unreadable.
  assert.equal(await scanLinuxRuntimeProcesses(input,{uid:1000,selfPid:99,io:procIo({
    '110570':{uid:1000,cmd:'node\0'+path.join(input.runtime_directory,'runtime-bootstrap.json'),cwdUid:0,cwdError:'EACCES'},
  })}),true);
});
async function fixture(t:{after:(fn:()=>Promise<void>)=>void},provider='dsh'){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-remote-recovery-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const runtime=path.join(root,'runtime'),home=path.join(root,'dsh');await fs.mkdir(runtime);await fs.mkdir(home);
  const command=path.join(runtime,'runtime-command-'+lease+'.json');
  await fs.writeFile(path.join(runtime,'runtime-bootstrap.json'),JSON.stringify({protocol_version:3,parent_stdin:true,
    runtime_directory:runtime,control_lease:lease,command_file:command}));
  await fs.writeFile(command,JSON.stringify({input:{provider,dsh_lease_id:lease,runtime:{dsh:{home}}}}));
  await fs.writeFile(path.join(home,'.crossnode-home'),'crossnode-dsh-controlled-home-v1\n');
  await fs.writeFile(path.join(home,'.crossnode-running'),lease);
  return{input:{provider,runtime_directory:runtime,...(provider==='dsh'?{dsh_home:home}:{})},home,command,
    options:{platform:'linux',uid:(await fs.stat(runtime)).uid,scan:async()=>false}};
}
test('remote recovery preserves native history and releases an exact DSH lease only after absent-process evidence',async t=>{
  const f=await fixture(t);const history=path.join(f.home,'history.jsonl');await fs.writeFile(history,'original-history');
  assert.equal((await probeRemoteRuntimeStopped(f.input,{...f.options,scan:async()=>true})).reason,'RUNTIME_STILL_RUNNING');
  await fs.access(path.join(f.home,'.crossnode-running'));
  assert.equal((await probeRemoteRuntimeStopped(f.input,f.options)).lease_released,true);
  assert.equal(await fs.readFile(history,'utf8'),'original-history');
});
test('remote Claude/Codex recovery also works after normal cleanup removed the old command inbox',async t=>{
  for(const provider of ['claude','codex']){
    const f=await fixture(t,provider);await fs.unlink(f.command);
    assert.equal((await probeRemoteRuntimeStopped(f.input,f.options)).stopped,true);
  }
});
test('changed command binding, foreign directory ownership and unreadable own processes never clear a lease',async t=>{
  const f=await fixture(t);const old=await fs.readFile(f.command);
  await fs.writeFile(f.command,JSON.stringify({input:{provider:'codex',dsh_lease_id:lease}}));
  assert.equal((await probeRemoteRuntimeStopped(f.input,f.options)).stopped,false);
  await fs.writeFile(f.command,old);
  assert.equal((await probeRemoteRuntimeStopped(f.input,{...f.options,uid:f.options.uid+1})).stopped,false);
  assert.equal((await probeRemoteRuntimeStopped(f.input,{...f.options,scan:async()=>{throw errno('EACCES');}})).stopped,false);
  assert.equal(await fs.readFile(path.join(f.home,'.crossnode-running'),'utf8'),lease);
});
function fakeNodes(response:Record<string,unknown>,code=0){
  let command='',source='';
  const config=nodeSchema.parse({id:'remote',name:'Remote',host:'example.test',username:'root',execution_user:'dev',
    port:22,host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/home/dev/runtime'});
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async(_id:string,cmd:string)=>{
    command=cmd;const channel=new EventEmitter() as any;channel.stderr=new PassThrough();channel.close=()=>{};
    channel.end=(body:string)=>{source=body;queueMicrotask(()=>{channel.emit('data',Buffer.from(JSON.stringify(response)));channel.emit('close',code);});};
    return channel;
  }} as unknown as Nodes;
  return{nodes,inspect:()=>({command,source})};
}
test('SSH probe uses the configured execution user and sends the bundled helper through stdin',async()=>{
  const f=fakeNodes({stopped:true,reason:'OWNED_RUNTIME_STOPPED',execution_user:'dev'});
  assert.equal((await verifyRemoteRuntimeStopped(f.nodes,{...input,node_id:'remote'})).stopped,true);
  assert.match(f.inspect().command,/runuser -u 'dev'/);
  assert.match(f.inspect().command,/'--input-type=module' '-'/);
  assert.ok(f.inspect().source.startsWith('globalThis.__crossnodeRuntimeRecoveryInput='));
  assert.ok(f.inspect().source.includes('runtime-bootstrap.json'));
  assert.ok(Buffer.byteLength(f.inspect().source)<64*1024,
    'stdin recovery must remain a small dependency-free helper within the existing SSH probe deadline');
});
test('SSH errors, wrong execution users and malformed responses stay pending',async()=>{
  for(const [response,code] of [
    [{stopped:true,reason:'OWNED_RUNTIME_STOPPED',execution_user:'root'},0],
    [{stopped:true,reason:'RUNTIME_STILL_RUNNING',execution_user:'dev'},0],
    [{stopped:true,reason:'OWNED_RUNTIME_STOPPED',execution_user:'dev'},1],
  ] as const){const f=fakeNodes(response,code);assert.equal((await verifyRemoteRuntimeStopped(f.nodes,{...input,node_id:'remote'})).stopped,false);}
  const nodes={config:()=>({}),ensureConnected:async()=>{throw new Error('connection lost');}} as unknown as Nodes;
  assert.equal((await verifyRemoteRuntimeStopped(nodes,{...input,node_id:'remote'})).reason,'REMOTE_RUNTIME_UNCONFIRMED');
});

test('windowsFramedNodeStdinCommand executes ESM payload and exits even when SSH stdin never sends EOF', async () => {
  const winConfig = nodeSchema.parse({
    id: 'win-remote', name: 'WinRemote', host: 'example.test', username: 'atk',
    port: 22, host_key_sha256: 'SHA256:' + 'b'.repeat(43),
    remote_platform: 'windows', remote_root: 'C:/Users/atk/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  });
  const esmPayload = 'import os from "node:os"; console.log(JSON.stringify({ ok: true, host: os.platform() }));\n' + '//' + 'a'.repeat(18000) + '\n';
  const framed = windowsFramedNodeStdinCommand(winConfig, ['--input-type=module', '-'], esmPayload, 10000);
  // Deliberately write payload WITHOUT calling child.stdin.end() to simulate Win32-OpenSSH lost EOF.
  const result = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', framed.evalScript], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('framed bootstrap hung waiting for stdin EOF')); }, 5000);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stdout: stdout.trim() }); });
    child.stdin.write(framed.payload);
    // NOTE: intentionally NOT calling child.stdin.end()!
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, host: process.platform });

  // Corrupted byte must fail SHA-256 verification and never execute the payload.
  const badBytes = Buffer.from(framed.payload);
  badBytes[badBytes.length - 2] ^= 0x01;
  const badResult = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', framed.evalScript], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('bad hash check hung')); }, 5000);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stdout: stdout.trim() }); });
    child.stdin.write(badBytes);
  });
  assert.equal(badResult.code, 1);
  assert.equal(badResult.stdout, '');
});

test('Windows verifyRemoteRuntimeStopped frames stdin via -e instead of raw stdin EOF', async () => {
  let command = '';
  let body: string | Buffer = '';
  const config = nodeSchema.parse({
    id: 'win-remote', name: 'WinRemote', host: 'example.test', username: 'atk',
    port: 22, host_key_sha256: 'SHA256:' + 'c'.repeat(43),
    remote_platform: 'windows', remote_root: 'C:/Users/atk/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  });
  const nodes = {
    live: new Map([['win-remote', {}]]),
    config: () => config,
    ensureConnected: async () => {},
    exec: async (_id: string, cmd: string) => {
      command = cmd;
      const channel = new EventEmitter() as any;
      channel.stderr = new PassThrough();
      channel.close = () => {};
      channel.end = (data: string | Buffer) => {
        body = data;
        queueMicrotask(() => {
          channel.emit('data', Buffer.from(JSON.stringify({ stopped: true, reason: 'OWNED_RUNTIME_STOPPED', execution_user: 'atk' })));
          channel.emit('close', 0);
        });
      };
      return channel;
    },
  } as unknown as Nodes;
  const res = await verifyRemoteRuntimeStopped(nodes, {
    node_id: 'win-remote', provider: 'antigravity', runtime_directory: 'C:/Users/atk/.crossnode/run-1',
  });
  assert.equal(res.stopped, true);
  assert.match(command, /^powershell\.exe .* -EncodedCommand /);
  const decoded = Buffer.from(command.split('-EncodedCommand ')[1]!, 'base64').toString('utf16le');
  assert.ok(decoded.includes("'-e'"), 'Windows recovery probe should launch framed -e bootstrap');
  assert.ok(!decoded.includes("'--input-type=module'"), 'outer Windows shell must not depend on raw node --input-type=module - EOF');
  assert.ok(Buffer.isBuffer(body));
  const text = body.toString('utf8');
  const split = text.indexOf('\n');
  assert.deepEqual(JSON.parse(text.slice(0, split)), ['--input-type=module', '-']);
  assert.ok(text.slice(split + 1).startsWith('globalThis.__crossnodeRuntimeRecoveryInput='));
});

test('remote Linux scan tolerates cwd EACCES on non-dumpable OS session daemons but rejects unreadable provider cwd', async () => {
  const splitProcIo = (
    rows: Record<string, { uid: number; cmd?: string; cwd?: string; cmdError?: string; cwdError?: string }>,
  ) =>
    ({
      readdir: async () => Object.keys(rows),
      stat: async (p: string) => {
        const row = rows[path.basename(p)];
        if (!row) throw errno('ENOENT');
        return { uid: row.uid };
      },
      readFile: async (p: string) => {
        const row = rows[path.basename(path.dirname(p))]!;
        if (row.cmdError) throw errno(row.cmdError);
        return row.cmd ?? '';
      },
      readlink: async (p: string) => {
        const row = rows[path.basename(path.dirname(p))]!;
        if (row.cwdError) throw errno(row.cwdError);
        return row.cwd ?? '/home/dev';
      },
    }) as unknown as Pick<typeof fs, 'readdir' | 'stat' | 'readFile' | 'readlink'>;

  assert.equal(
    await scanLinuxRuntimeProcesses(input, {
      uid: 1000,
      selfPid: 99,
      io: splitProcIo({
        '314': { uid: 1000, cmd: '/usr/lib/systemd/systemd\0--user\0', cwdError: 'EACCES' },
        '319': { uid: 1000, cmd: '(sd-pam)\0', cwdError: 'EACCES' },
        '549': { uid: 1000, cmd: '/usr/bin/ssh-agent\0-D\0', cwdError: 'EACCES' },
        '17350': { uid: 1000, cmd: 'sshd-session: dev@notty\0', cwdError: 'EACCES' },
        '17351': { uid: 1000, cmd: 'sshd: dev@pts/0\0', cwdError: 'EACCES' },
        '42': { uid: 1000, cmd: 'node\0other.js\0', cwd: '/tmp/other' },
      }),
    }),
    false,
  );

  // An unreadable cwd on a provider or non-system user process must still fail closed.
  await assert.rejects(
    scanLinuxRuntimeProcesses(input, {
      uid: 1000,
      selfPid: 99,
      io: splitProcIo({
        '42': { uid: 1000, cmd: 'claude\0--resume\0abc\0', cwdError: 'EACCES' },
      }),
    }),
    { code: 'EACCES' },
  );
  await assert.rejects(
    scanLinuxRuntimeProcesses(input, {
      uid: 1000,
      selfPid: 99,
      io: splitProcIo({
        '43': { uid: 1000, cmd: '/home/dev/bin/ssh-agent\0', cwdError: 'EACCES' },
      }),
    }),
    { code: 'EACCES' },
  );
});

test('SSH private key path expands tilde/quotes and maps missing or unreadable keys to structured onboarding errors', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ssh-key-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const keyDir = path.join(dir, '.ssh');
  const keyFile = path.join(keyDir, 'id_ed25519');
  await fs.mkdir(keyDir, { recursive: true });
  await fs.writeFile(keyFile, 'PRIVATE-KEY-FIXTURE');

  assert.equal(resolvePrivateKeyFilePath('~/.ssh/id_ed25519', dir), keyFile);
  assert.equal(resolvePrivateKeyFilePath(`  "${keyFile}"  `, dir), keyFile);
  assert.equal(resolvePrivateKeyFilePath(`'~/.ssh/id_ed25519'`, dir), keyFile);
  assert.equal((await readPrivateKeyFile('~/.ssh/id_ed25519', dir)).toString('utf8'), 'PRIVATE-KEY-FIXTURE');

  await assert.rejects(
    readPrivateKeyFile(path.join(dir, '.ssh', 'missing_key'), dir),
    (error: unknown) => error instanceof CrossnodeError && error.code === 'SSH_PRIVATE_KEY_NOT_FOUND',
  );
  await assert.rejects(
    readPrivateKeyFile(keyDir, dir),
    (error: unknown) => error instanceof CrossnodeError && error.code === 'SSH_PRIVATE_KEY_UNREADABLE',
  );

  const base = {
    id: 'node-test-key',
    name: 'Test',
    host: 'example.test',
    port: 22,
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'd'.repeat(43),
    remote_root: '/home/dev/.crossnode',
    remote_node: '/usr/bin/node',
  };
  assert.equal(
    nodeCredentialBinding(nodeSchema.parse({ ...base, private_key_file: '~/.ssh/id_ed25519' })).private_key_file,
    nodeCredentialBinding(nodeSchema.parse({ ...base, private_key_file: path.join(os.homedir(), '.ssh', 'id_ed25519') })).private_key_file,
  );
  assert.equal(reasonInfo('SSH_PRIVATE_KEY_NOT_FOUND').kind, 'ssh');
  assert.equal(reasonInfo('SSH_PRIVATE_KEY_UNREADABLE').kind, 'ssh');
});
