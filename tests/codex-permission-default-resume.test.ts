import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';

const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(check:()=>Promise<boolean>|boolean){const end=Date.now()+4000;while(!await check()){if(Date.now()>end)throw Error('Default permission fixture did not reach its request boundary');await pause(10);}}
for(const mode of ['accepted','rejected','missing-notification','wrong-policy'] as const){
  test('cold resume converges to the complete native legacy default before user input: '+mode,{timeout:10000},async t=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-permission-resume-'));
    const script=path.join(directory,'cli.mjs'),log=path.join(directory,'wire.jsonl'),release=path.join(directory,'release');
    const desired={type:'workspaceWrite',writableRoots:[path.join(directory,'first-root'),path.join(directory,'second-root')],networkAccess:true,excludeTmpdirEnvVar:true,excludeSlashTmp:true};
    const previous={...desired,writableRoots:[path.join(directory,'old-root')],networkAccess:false};
    await fs.writeFile(script,`import{createInterface}from'node:readline';import fs from'node:fs';import path from'node:path';
      if(process.argv.includes('generate-json-schema')){const out=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'ClientRequest.json'),'{}');process.exit(0);}
      const send=value=>process.stdout.write(JSON.stringify(value)+'\\n'),log=value=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(value)+'\\n');
      const desired=${JSON.stringify(desired)},previous=${JSON.stringify(previous)};let confirmed=false;
      createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
        if(m.method==='initialize')send({id:m.id,result:{}});
        if(m.method==='config/read')send({id:m.id,result:{config:{model:'fixture'}}});
        if(m.method==='thread/start'){
          if(!m.params.ephemeral)throw Error('The existing conversation must not be replaced');
          send({method:'thread/started',params:{thread:{id:'default-probe'}}});
          send({id:m.id,result:{thread:{id:'default-probe'},sandbox:desired,approvalPolicy:'on-request',activePermissionProfile:null}});
        }
        if(m.method==='thread/unsubscribe')send({id:m.id,result:{status:'unsubscribed'}});
        if(m.method==='thread/resume')send({id:m.id,result:{thread:{id:'owned-native'},sandbox:previous,approvalPolicy:'on-request',activePermissionProfile:null,model:'fixture',reasoningEffort:null}});
        if(m.method==='thread/settings/update'){
          if(${JSON.stringify(mode)}==='rejected'){send({id:m.id,error:{code:-32600,message:'Fixture requirements rejected the update'}});return;}
          send({id:m.id,result:{}});log({fixture:'settings-ack'});
          const sendState=()=>{confirmed=${JSON.stringify(mode)}!=='wrong-policy';log({fixture:'settings-notification'});send({method:'thread/settings/updated',params:{threadId:'owned-native',threadSettings:{sandboxPolicy:confirmed?m.params.sandboxPolicy:previous,approvalPolicy:'on-request',activePermissionProfile:null,model:'fixture',effort:null}}});};
          if(${JSON.stringify(mode)}==='wrong-policy')sendState();
          if(${JSON.stringify(mode)}==='accepted'){const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);sendState();}},10);}
        }
        if(m.method==='turn/start'){
          if(!confirmed)throw Error('User input reached native execution before permissions were confirmed');
          send({id:m.id,result:{turn:{id:'native-turn'}}});send({method:'turn/completed',params:{threadId:'owned-native',turn:{id:'native-turn',status:'completed'}}});
        }
      });`);
    const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,resume:'owned-native',nativeControls:{provider:'codex',codex_permissions:{mode:'default'}},signal:AbortSignal.timeout(8000)});
    t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
    const calls=async()=>(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal((await calls()).filter(value=>value.method==='turn/start').length,0);
    const abort=new AbortController(),events:any[]=[];
    const running=runtime.prompt({prompt:'The only explicit fixture input',signal:abort.signal,emit:value=>events.push(value)});void running.catch(()=>{});
    await until(async()=>(await calls()).some(value=>value.method==='thread/settings/update'));
    const before=await calls(),settings=before.find(value=>value.method==='thread/settings/update');
    assert.equal(settings.params.threadId,'owned-native');assert.deepEqual(settings.params.sandboxPolicy,desired);assert.equal(Object.hasOwn(settings.params,'permissions'),false);
    assert.equal(before.filter(value=>value.method==='turn/start').length,0);
    if(mode==='accepted'){
      await until(async()=>(await calls()).some(value=>value.fixture==='settings-ack'));
      assert.equal((await calls()).filter(value=>value.method==='turn/start').length,0,'ACK alone is not a permission receipt');
      await fs.writeFile(release,'allow native notification');
      assert.equal((await running).status,'completed');assert.equal(runtime.sessionId,'owned-native');
      const all=await calls();assert.equal(all.filter(value=>value.method==='turn/start').length,1);
      assert.ok(all.findIndex(value=>value.fixture==='settings-notification')<all.findIndex(value=>value.method==='turn/start'));
      assert.deepEqual(all.find(value=>value.method==='turn/start').params.sandboxPolicy,desired);
      assert.equal(events.find(value=>value.method==='crossnode/sessionConfigured')?.params.native_permissions_confirmed,false);
      assert.ok(events.every(value=>value.method!=='thread/started'||value.params.thread.id!=='default-probe'),'A temporary default probe cannot enter the conversation');
      assert.equal(events.find(value=>value.method==='crossnode/nativePermissionsApplied')?.params.native_session_id,'owned-native');
    }else{
      if(mode==='missing-notification'){
        await until(async()=>(await calls()).some(value=>value.fixture==='settings-ack'));
        abort.abort(new Error('Fixture observation ended without a settings notification'));
      }
      await assert.rejects(running);assert.equal((await calls()).filter(value=>value.method==='turn/start').length,0);
    }
  });
}
