import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {startLocalTerminal,localTerminalEnvironment,localTerminalShell} from '../packages/coordinator/src/local-terminal.ts';

const waitFor=async(check:()=>boolean|Promise<boolean>,message:string,timeout=10000)=>{
  const end=Date.now()+timeout;
  while(Date.now()<end){if(await check())return;await new Promise(resolve=>setTimeout(resolve,30));}
  throw new Error(message);
};
const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
const text=(value:string)=>value.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');

test('terminal environment preserves user shell variables without controller capabilities',()=>{
  const env=localTerminalEnvironment({PATH:'path',HOME:'home',USERPROFILE:'home',CROSSNODE_TOKEN:'secret',CODEX_THREAD_ID:'owner',CODEX_HOME:'user-config',NODE_EXTRA_CA_CERTS:'user-ca',NODE_CHANNEL_FD:'3',USER_SETTING:'value'});
  assert.equal(env.USER_SETTING,'value');assert.equal(env.CROSSNODE_TOKEN,undefined);assert.equal(env.CODEX_THREAD_ID,undefined);assert.equal(env.NODE_CHANNEL_FD,undefined);
  assert.equal(env.CODEX_HOME,'user-config');assert.equal(env.NODE_EXTRA_CA_CERTS,'user-ca');
  assert.equal(env.TERM,'xterm-256color');
});

test('native terminal shell refuses startup commands masquerading as shell selection',{skip:process.platform!=='win32'},async()=>{
  await assert.rejects(localTerminalShell('cmd.exe /c echo unsafe'),{code:'INVALID_INPUT'});
});

test('Windows ConPTY owns an interactive shell, supports input/resize/Ctrl+C and reaps descendants',{skip:process.platform!=='win32',timeout:30000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-terminal-test-'));
  let output='',exit:{code:number|null;signal?:string}|undefined;
  const errors:Error[]=[];
  const terminal=await startLocalTerminal({cwd:directory,cols:90,rows:30,shell:'cmd',onData:bytes=>{output+=bytes.toString('utf8');},onExit:value=>{exit=value;},onError:error=>errors.push(error)});
  const shellPid=terminal.pid!;
  t.after(async()=>{await terminal.transport.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-terminal-test-'));await fs.rm(directory,{recursive:true});});
  assert.ok(shellPid>0);assert.equal(terminal.cwd,directory);assert.equal(terminal.shell,'cmd');
  await terminal.transport.write('echo CROSSNODE_PTY_READY\r');
  await waitFor(()=>/\r?\nCROSSNODE_PTY_READY/.test(text(output)),'No real shell echo received');
  await terminal.transport.resize(117,37);
  await terminal.transport.write('echo {"type":"exit","code":99}\r');
  await waitFor(()=>output.includes('"code":99'),'Shell output did not arrive');
  assert.equal(exit,undefined,'Shell text cannot forge the helper control protocol');
  await terminal.transport.write('cd\r');
  await waitFor(()=>output.toLowerCase().includes(directory.toLowerCase()),'Shell working directory did not match');
  const childFile=path.join(directory,'child.cjs'),pidFile=path.join(directory,'child.pid');
  await fs.writeFile(childFile,`require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`);
  await terminal.transport.write(`"${process.execPath}" "${childFile}"\r`);
  await waitFor(()=>fs.access(pidFile).then(()=>true,()=>false),'Child did not start');
  const childPid=Number(await fs.readFile(pidFile,'utf8'));assert.ok(alive(childPid));
  const interruptedAt=output.length;
  await terminal.transport.write('\x03');
  await waitFor(()=>!alive(childPid),'Ctrl+C did not interrupt the terminal foreground process');
  await waitFor(()=>output.slice(interruptedAt).toLowerCase().includes(directory.toLowerCase()+'>'),'Shell did not return to its prompt');
  await terminal.transport.write('echo CROSSNODE_AFTER_INTERRUPT\r');
  await waitFor(()=>/\r?\nCROSSNODE_AFTER_INTERRUPT/.test(text(output)),'Shell was not interactive after Ctrl+C');
  await fs.unlink(pidFile);
  await terminal.transport.write(`"${process.execPath}" "${childFile}"\r`);
  await waitFor(()=>fs.access(pidFile).then(()=>true,()=>false),'Second child did not start');
  const ownedChild=Number(await fs.readFile(pidFile,'utf8'));
  await terminal.transport.close();
  await waitFor(()=>!alive(shellPid)&&!alive(ownedChild),'Closing terminal left owned processes alive');
  assert.ok(exit);assert.equal(errors.length,0);
});

test('aborted terminal creation launches no helper',{skip:process.platform!=='win32'},async()=>{
  const abort=new AbortController();abort.abort();
  await assert.rejects(startLocalTerminal({cwd:process.cwd(),cols:80,rows:24,signal:abort.signal,onData:()=>{},onExit:()=>{}}),{name:'AbortError'});
});

test('normal shell exit reports the actual shell status',{skip:process.platform!=='win32',timeout:15000},async()=>{
  let result:{code:number|null;signal?:string}|undefined;
  const terminal=await startLocalTerminal({cwd:process.cwd(),cols:80,rows:24,shell:'cmd',onData:()=>{},onExit:exit=>{result=exit;}});
  try{await terminal.transport.write('exit 7\r');await waitFor(()=>!!result,'Shell exit was not delivered');assert.equal(result?.code,7);await assert.rejects(terminal.transport.write('echo too-late\r'),{code:'TERMINAL_CLOSED'});}
  finally{await terminal.transport.close();}
});
