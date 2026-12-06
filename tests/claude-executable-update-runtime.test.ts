import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';

// A real executable accepts the native argv and stdio protocol. No model or network is involved.
const source = String.raw`
using System;
using System.IO;
using System.Collections.Generic;
using System.Web.Script.Serialization;
class Fixture {
  static JavaScriptSerializer json = new JavaScriptSerializer();
  static string log = Environment.GetEnvironmentVariable("CROSSNODE_UPDATE_TEST_LOG");
  static void Write(object value) { Console.WriteLine(json.Serialize(value)); Console.Out.Flush(); }
  static void Main(string[] args) {
    File.AppendAllText(log,json.Serialize(new { type="boot", args=args })+"\n");
    string sid="preserved-native-history";
    for(int i=0;i+1<args.Length;i++) if(args[i]=="--resume") sid=args[i+1];
    string line; int count=0;
    while((line=Console.ReadLine())!=null) {
      var m=json.Deserialize<Dictionary<string,object>>(line);
      File.AppendAllText(log,line+"\n");
      if((string)m["type"]=="control_request") {
        Write(new {type="control_response",response=new {subtype="success",request_id=m["request_id"],response=new {models=new object[0]}}});
      }
      if((string)m["type"]!="user") continue;
      count++;
      Write(new {type="system",subtype="init",session_id=sid});
      m["session_id"]=sid; Write(m);
      bool failed=line.Contains("synthetic-failure");
      Write(new {type="result",subtype=failed?"error_during_execution":"success",is_error=failed,
        session_id=sid,uuid="result-"+count,result=failed?"fixture failure":"fixture complete"});
    }
  }
}`;
const run = promisify(execFile);
const compiler = path.join(process.env.SystemRoot ?? 'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe');

async function fixture(t: TestContext) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-update-runtime-'));
  const versions=path.join(directory,'.local/share/claude/versions');
  const bin=path.join(directory,'.local/bin');
  await fs.mkdir(versions,{recursive:true}); await fs.mkdir(bin,{recursive:true});
  const old=path.join(versions,'2.1.308.exe'), next=path.join(versions,'2.1.311.exe');
  const stable=path.join(bin,'claude.exe'), log=path.join(directory,'calls.jsonl');
  const cs=path.join(directory,'Fixture.cs');await fs.writeFile(cs,source);
  await run(compiler,['/nologo','/target:exe','/r:System.Web.Extensions.dll','/out:'+old,cs],{windowsHide:true,timeout:15000});
  await fs.copyFile(old,next);await fs.link(old,stable);
  const mcp=path.join(directory,'mcp.json');await fs.writeFile(mcp,'{"mcpServers":{}}');
  const owned:Array<{close():Promise<void>}>=[];
  t.after(async()=>{
    for(const runtime of owned)await runtime.close();
    const actual=await fs.realpath(directory);
    assert.equal(actual,path.resolve(directory));assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-claude-update-runtime-'));
    await fs.rm(actual,{recursive:true});
  });
  const base={executable:old,cwd:directory,mcpConfig:mcp,resume:'preserved-native-history',
    env:{...process.env,CROSSNODE_UPDATE_TEST_LOG:log},stderr:()=>{}};
  return {directory,old,next,stable,log,base,
    own<T extends {close():Promise<void>}>(runtime:T){owned.push(runtime);return runtime;},
    calls:async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line)),
    update:async()=>{await fs.unlink(stable);await fs.link(next,stable);await fs.unlink(old);},
  };
}

test('a real managed launcher survives version removal and resumes the same native conversation without replay',
  {skip:process.platform!=='win32',timeout:30000},async t=>{
    const f=await fixture(t);
    const first=f.own(await createClaudeRuntime({...f.base,signal:AbortSignal.timeout(10000)}));
    assert.deepEqual(await first.prompt({prompt:'first new message',signal:AbortSignal.timeout(5000),emit:()=>{}}),
      {status:'completed',sessionId:'preserved-native-history'});
    await first.close();await f.update();
    assert.equal(await fs.stat(f.old).then(()=>true,()=>false),false);
    const second=f.own(await createClaudeRuntime({...f.base,signal:AbortSignal.timeout(10000)}));
    assert.deepEqual(await second.prompt({prompt:'second new message',signal:AbortSignal.timeout(5000),emit:()=>{}}),
      {status:'completed',sessionId:'preserved-native-history'});
    await second.close();
    const calls=await f.calls(),boots=calls.filter(c=>c.type==='boot'),users=calls.filter(c=>c.type==='user');
    assert.equal(boots.length,2);assert.equal(users.length,2);
    assert.deepEqual(users.map(u=>u.message.content[0].text),['first new message','second new message']);
    for(const boot of boots)assert.equal(boot.args[boot.args.indexOf('--resume')+1],'preserved-native-history');
  });

test('custom missing executables are not replaced by an available managed installation',
  {skip:process.platform!=='win32',timeout:20000},async t=>{
    const f=await fixture(t);
    await assert.rejects(createClaudeRuntime({...f.base,executable:path.join(f.directory,'custom-missing.exe'),signal:AbortSignal.timeout(5000)}),/unavailable|closed/i);
    assert.equal(await fs.stat(f.log).then(()=>true,()=>false),false,'no managed process was substituted');
  });

test('a model-level failure on an updated launcher is returned without automatic prompt replay',
  {skip:process.platform!=='win32',timeout:20000},async t=>{
    const f=await fixture(t);await f.update();
    const runtime=f.own(await createClaudeRuntime({...f.base,signal:AbortSignal.timeout(10000)}));
    assert.equal((await runtime.prompt({prompt:'synthetic-failure',signal:AbortSignal.timeout(5000),emit:()=>{}})).status,'failed');
    await runtime.close();const calls=await f.calls();
    assert.equal(calls.filter(c=>c.type==='boot').length,1);
    assert.equal(calls.filter(c=>c.type==='user').length,1);
  });
