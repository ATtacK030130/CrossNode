import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const helper=fileURLToPath(new URL('../dist/native/crossnode-agent-process.exe',import.meta.url));
const win={skip:process.platform!=='win32',timeout:15000};
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(check:()=>boolean|Promise<boolean>){
  const end=Date.now()+6000;while(!await check()){if(Date.now()>end)throw Error('Stdio Agent fixture did not settle');await pause(20);}
}
async function directory(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-stdio-agent-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-stdio-agent-'));await fs.rm(root,{recursive:true,force:true});});
  return root;
}

test('stdio Agent wrapper preserves raw bytes, Unicode arguments, cwd/environment and the native exit code',win,async t=>{
  const root=await directory(t),input=Buffer.concat([Buffer.from('C\0中文\n'),Buffer.alloc(256*1024,91)]);
  const args=['中文 folder','','a"b','trailing\\','\\"'];
  const source=`let size=0,parts=[];process.stdin.on('data',bytes=>{parts.push(bytes);size+=bytes.length;if(size===${input.length})process.stdout.write(Buffer.concat(parts),()=>process.stderr.write(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),env:process.env.STDIO_AGENT_FIXTURE})+'\\n',()=>process.exit(7)));});`;
  const child=spawn(helper,['--stdio-agent',process.execPath,'-e',source,...args],{cwd:root,env:{...process.env,STDIO_AGENT_FIXTURE:'环境'},windowsHide:true,stdio:['pipe','pipe','pipe']});
  const stdout:Buffer[]=[],stderr:Buffer[]=[];
  child.stdout.on('data',bytes=>stdout.push(bytes));child.stderr.on('data',bytes=>stderr.push(bytes));child.stdin.on('error',()=>{});
  const closed=new Promise<number|null>(resolve=>child.once('close',resolve));
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;});
  child.stdin.write(input);
  assert.equal(await closed,7);assert.deepEqual(Buffer.concat(stdout),input);
  assert.deepEqual(JSON.parse(Buffer.concat(stderr).toString()),{args,cwd:root,env:'环境'});
});

for(const mode of ['stdin-eof','wrapper-death','root-exit','host-death'] as const){
  test('stdio Agent Job contains inherited stdout descendants after '+mode,win,async t=>{
    const root=await directory(t),heartbeat=path.join(root,'grandchild.txt'),unrelatedBeat=path.join(root,'unrelated.txt');
    const writer=`const fs=require('node:fs');console.log('GRAND_READY:'+process.pid);console.error('GRAND_STDERR');setInterval(()=>fs.appendFileSync(process.argv[1],'x'),15);`;
    const middle=`const{spawn}=require('node:child_process');console.log('CHILD_READY:'+process.pid);const child=spawn(process.execPath,['-e',${JSON.stringify(writer)},${JSON.stringify(heartbeat)}],{detached:true,windowsHide:true,stdio:['ignore','inherit','inherit']});child.unref();setInterval(()=>{},1000);`;
    const agent=`const{spawn}=require('node:child_process');console.log('ROOT_READY:'+process.pid);const child=spawn(process.execPath,['-e',${JSON.stringify(middle)}],{detached:true,windowsHide:true,stdio:['ignore','inherit','inherit']});child.unref();process.stdin.on('data',()=>process.exit(19));setInterval(()=>{},1000);`;
    const unrelated=spawn(process.execPath,['-e',`const fs=require('node:fs');setInterval(()=>fs.appendFileSync(process.argv[1],'x'),15);`,unrelatedBeat],{windowsHide:true,stdio:'ignore'});
    const unrelatedClosed=new Promise<void>(resolve=>unrelated.once('close',()=>resolve()));
    const owner=mode==='host-death'?spawn(process.execPath,['-e',`const{spawn}=require('node:child_process');const child=spawn(${JSON.stringify(helper)},['--stdio-agent',process.execPath,'-e',${JSON.stringify(agent)}],{windowsHide:true,stdio:['pipe','inherit','inherit']});process.stdin.pipe(child.stdin);`],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']})
      :spawn(helper,['--stdio-agent',process.execPath,'-e',agent],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='',errors='';owner.stdout.on('data',bytes=>output+=bytes);owner.stderr.on('data',bytes=>errors+=bytes);owner.stdin.on('error',()=>{});
    const closed=new Promise<number|null>(resolve=>owner.once('close',resolve));
    t.after(async()=>{if(owner.exitCode===null&&owner.signalCode===null)owner.kill();await closed;unrelated.kill();await unrelatedClosed;});
    await until(()=>output.includes('GRAND_READY:')&&errors.includes('GRAND_STDERR'));
    await until(async()=>await fs.stat(heartbeat).then(stat=>stat.size>0,()=>false)&&await fs.stat(unrelatedBeat).then(stat=>stat.size>0,()=>false));
    const pids=['ROOT_READY','CHILD_READY','GRAND_READY'].map(name=>Number(output.match(new RegExp(name+':(\\d+)'))![1]));
    if(mode==='stdin-eof')owner.stdin.end();
    else if(mode==='root-exit')owner.stdin.write('exit\n');
    else owner.kill();
    const exit=await closed;if(mode==='root-exit')assert.equal(exit,19);
    await until(()=>pids.every(pid=>{try{process.kill(pid,0);return false;}catch(error){return(error as NodeJS.ErrnoException).code==='ESRCH';}}));
    const size=(await fs.stat(heartbeat)).size,other=(await fs.stat(unrelatedBeat)).size;
    await pause(100);assert.equal((await fs.stat(heartbeat)).size,size);assert.ok((await fs.stat(unrelatedBeat)).size>other,'Unrelated processes must remain alive');
  });
}

test('shared Job implementation retains command-mode framing and reports spawn failures without raw protocol pollution',win,async()=>{
  const child=spawn(helper,[process.execPath,'-e','console.log("stdout");console.error("stderr");process.exit(11)'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const bytes:Buffer[]=[];let diagnostics='';child.stdout.on('data',value=>bytes.push(value));child.stderr.on('data',value=>diagnostics+=value);child.stdin.on('error',()=>{});
  assert.equal(await new Promise<number|null>(resolve=>child.once('close',resolve)),0);
  const frames:Array<{tag:string;body:Buffer}>=[];let buffer=Buffer.concat(bytes);
  while(buffer.length){assert.ok(buffer.length>=5);const length=buffer.readUInt32LE(1);assert.ok(buffer.length>=5+length);frames.push({tag:String.fromCharCode(buffer[0]),body:buffer.subarray(5,5+length)});buffer=buffer.subarray(5+length);}
  assert.equal(frames[0].tag,'S');assert.equal(frames.at(-1)?.tag,'X');assert.equal(frames.at(-1)?.body.readUInt32LE(),11);
  assert.equal(Buffer.concat(frames.filter(f=>f.tag==='O').map(f=>f.body)).toString(),'stdout\n');
  assert.equal(Buffer.concat(frames.filter(f=>f.tag==='E').map(f=>f.body)).toString(),'stderr\n');assert.equal(diagnostics,'');
  const missing=spawn(helper,['--stdio-agent','not-an-absolute-executable'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let output='',error='';missing.stdout.on('data',value=>output+=value);missing.stderr.on('data',value=>error+=value);missing.stdin.on('error',()=>{});
  assert.equal(await new Promise<number|null>(resolve=>missing.once('close',resolve)),125);assert.equal(output,'');assert.match(error,/Windows Agent supervisor error 87/);
});
