import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {RemoteCompactJobs, validateRemoteCompactObservation} from '../packages/coordinator/src/remote-compact-jobs.ts';
import type {RemoteCompactJobRecord} from '../packages/coordinator/src/remote-compact-jobs.ts';
import {createHash} from 'node:crypto';

const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
function receipt(record:RemoteCompactJobRecord){return {version:1,provider:'claude',control:'compact',session_id:record.session_id,
  native_session_id:record.native_session_id,lease_sha256:record.lease_sha256,status:'completed',model_started:true,
  completed_at:new Date().toISOString(),events:[{type:'result',subtype:'success',session_id:record.native_session_id,
    uuid:'result-one',is_error:false,local_command:'compact',queued_turn_count:0}]};}
function status(record:RemoteCompactJobRecord,state='completed'){
  return {version:1,session_id:record.session_id,native_session_id:record.native_session_id,lease_sha256:record.lease_sha256,
    state,phase:state==='completed'||state==='cancelled'?'settled':'waiting_model',model_started:true,updated_at:new Date().toISOString(),
    ...(state==='completed'?{receipt_filename:'runtime-compact-'+record.lease_sha256.slice(0,32)+'-'+sha(record.session_id).slice(0,32)+'.json'}:{})};
}
function owner(record:RemoteCompactJobRecord){return {version:1,session_id:record.session_id,native_session_id:record.native_session_id,
  lease_sha256:record.lease_sha256,pid:42,start_ticks:'123456',boot_id:'b5480f96-8498-4fbc-b7c1-30b56a82c703',created_at:new Date().toISOString()};}

function fixture(options:{loseLaunch?:boolean;loseObservation?:boolean;hold?:boolean;loseStage?:boolean}={}){
  let launchCount=0,probes=0,connections=0,cancelCount=0,state='running',record:RemoteCompactJobRecord|undefined;
  let release=()=>{state='completed';};
  const files=new Map<string,{bytes:string;mode:number;flag:string}>(),frames:any[]=[],commands:string[]=[],preparations:string[]=[];
  const nodes={
    config:()=>({id:'remote',username:'root',execution_user:'dev',remote_node:'/usr/bin/node',remote_root:'/owned',remote_platform:'linux'}),
    ensureConnected:async()=>{connections++;},
    async sftp(){const sftp=Object.assign(new EventEmitter(),{
      writeFile(name:string,bytes:unknown,opts:any,callback:(error?:unknown)=>void){
        files.set(name,{bytes:String(bytes),mode:opts.mode,flag:opts.flag});
        if(options.loseStage){setImmediate(()=>sftp.emit('close'));return;}
        setImmediate(()=>callback());
      },end(){}});return sftp;},
    async exec(_id:string,command:string){
      commands.push(command);
      const channel=Object.assign(new EventEmitter(),{stderr:{resume(){}},resume(){},end(){},close(){}});
      setImmediate(()=>{
        if(command.includes('const input=JSON.parse(Buffer.from(process.argv[1]')){
          const encoded=command.match(/'([A-Za-z0-9+/=]+)'$/)?.[1];assert.ok(encoded);
          const input=JSON.parse(Buffer.from(encoded,'base64').toString());
          if(command.includes('const child=cp.spawn')){
            launchCount++;state=options.hold?'running':'completed';
            if(options.loseLaunch){channel.emit('error',new Error('synthetic reset'));channel.emit('close',null);return;}
            channel.emit('data',Buffer.from('{"spawned":true}'));channel.emit('close',0);return;
          }
          if(command.includes('Job shutdown ownership changed')){
            cancelCount++;state='cancelled';channel.emit('data',Buffer.from('{"published":true}'));channel.emit('close',0);return;
          }
          probes++;
          if(options.loseObservation&&probes===1){channel.emit('error',new Error('synthetic connection reset'));channel.emit('close',null);return;}
          assert.ok(record);assert.equal(input.lease_sha256,record.lease_sha256);
          channel.emit('data',Buffer.from(JSON.stringify({status:status(record,state),owner:owner(record),alive:state==='running',
            receipt:state==='completed'?receipt(record):null})));channel.emit('close',0);return;
        }
        channel.emit('close',0);
      });return channel;
    },
  };
  const jobs=new RemoteCompactJobs(nodes as any,async()=>({'crossnode-mcp.mjs':Buffer.from('mcp'),'crossnode-compact-job.mjs':Buffer.from('job')}));
  (jobs as any).bundles={ensure:async()=>({directory:'/verified',reused:true})};
  const abort=new AbortController(),host={config:{workspace:{id:'project'}},shutdownHooks:new Set()};
  const input={conversationId:'conversation',args:{id:'session-one',node_id:'remote',provider:'claude',control:'compact',model:'opus'},
    host,profile:{executable:'/usr/bin/claude',executable_args:[],runtime:{}},directory:'/owned/conversation',resume:'native-one',
    signal:abort.signal,confirmedStop:()=>abort.signal.aborted,
    collect:(_stream:string,bytes:Buffer)=>frames.push(JSON.parse(bytes.toString())),
    onPreparation:(stage:string)=>preparations.push(stage),
    onDispatch:(reused:boolean)=>{assert.equal(reused,false);assert.ok(record);},
  } as any;
  const run=()=>jobs.run(input,value=>{record=value;});
  return {jobs,input,run,abort,files,frames,commands,preparations,host,release,
    record:()=>record,counts:()=>({launchCount,probes,connections,cancelCount})};
}

test('a lost launch acknowledgement observes the same compact result without launching or submitting it again',async()=>{
  const f=fixture({loseLaunch:true});await f.run();
  assert.equal(f.counts().launchCount,1);assert.equal(f.counts().cancelCount,0);
  assert.equal(f.frames.filter(x=>x.type==='result').length,1);
  assert.equal(f.frames.find(x=>x.type==='crossnode.exit')?.exit_code,0);
  assert.equal(f.frames.filter(x=>x.method==='crossnode/dashboard').length,1);
  assert.equal(f.frames.find(x=>x.method==='crossnode/dashboard')?.params.context.reason,'compacted');
  assert.ok(f.preparations.includes('reconnecting_compact'));
  assert.ok(f.frames.some(x=>x.method==='crossnode/runtimeProgress'&&x.params.phase==='recovering_compact'));
  assert.equal(f.host.shutdownHooks.size,0);assert.equal(f.jobs.hasSession('session-one'),false);
  for(const [name,file] of f.files){assert.equal(file.mode,0o600,name);assert.equal(file.flag,'wx',name);}
  const source=[...f.files].find(([name])=>name.endsWith('compact-job-input.json'))![1];
  const input=JSON.parse(source.bytes);
  assert.equal(input.native_cwd,'/owned/conversation');assert.equal(input.native_session_id,'native-one');
  assert.ok(f.commands.every(command=>!command.includes(input.lease)),'the job capability is private file content, never argv');
  assert.ok([...f.files.values()].some(file=>file.bytes.includes('http://127.0.0.1:1')),'no live project grant or reverse tunnel belongs to compaction');
});

test('an observer SSH reset reconnects read-only and adopts the original receipt once',async()=>{
  const f=fixture({loseObservation:true});await f.run();
  assert.equal(f.counts().launchCount,1);assert.equal(f.counts().probes,2);assert.equal(f.counts().cancelCount,0);
  assert.equal(f.frames.filter(x=>x.type==='result').length,1);
  assert.equal(f.frames.find(x=>x.type==='result').session_id,'native-one');
  assert.ok(f.preparations.includes('reconnecting_compact'));
});

test('unexpected node disconnect preserves an executing durable job, whereas explicit close publishes cancellation',async()=>{
  const f=fixture({hold:true});const running=f.run();
  while(!f.jobs.hasSession('session-one')||f.counts().probes<1)await delay(1);
  await f.jobs.closeNode('remote',{preserveDurableCompacts:true});
  assert.equal(f.counts().cancelCount,0);assert.equal(f.jobs.hasSession('session-one'),true);
  assert.ok(f.frames.some(x=>x.method==='crossnode/runtimeProgress'&&x.params.phase==='compacting_context'));
  assert.equal(f.frames.some(x=>x.method==='crossnode/runtimeProgress'&&x.params.phase==='waiting_model'),false);
  const rejected=assert.rejects(running);
  await f.jobs.closeNode('remote');await rejected;
  assert.equal(f.counts().launchCount,1);assert.equal(f.counts().cancelCount,1);
  assert.equal(f.frames.some(x=>x.type==='result'),false);
});

test('Host shutdown invokes owned cancellation instead of abandoning an active compact',async()=>{
  const f=fixture({hold:true});const running=f.run();
  while(f.counts().probes<1)await delay(1);
  const rejected=assert.rejects(running);
  const hooks=[...f.host.shutdownHooks] as Array<()=>Promise<void>>;
  assert.equal(hooks.length,1);await hooks[0]();await rejected;
  assert.equal(f.counts().cancelCount,1);assert.equal(f.host.shutdownHooks.size,0);
});

test('SFTP loss before publication never launches a job or exposes it as durable',async()=>{
  const f=fixture({loseStage:true});await assert.rejects(f.run(),{code:'DISCONNECTED'});
  assert.equal(f.counts().launchCount,0);assert.equal(f.jobs.hasSession('session-one'),false);
  assert.equal(f.record(),undefined);
});

test('only exact terminal receipt identity can complete an observed compact; dead or inconclusive owners never fake success',()=>{
  const record:RemoteCompactJobRecord={session_id:'one',node_id:'remote',node_runtime_hash:'runtimehash',runtime_directory:'/owned/job',
    native_session_id:'native-one',lease_sha256:'b'.repeat(64),created_at:new Date().toISOString()};
  const good={status:status(record),owner:owner(record),alive:false,receipt:receipt(record)};
  assert.equal(validateRemoteCompactObservation(good,record).state,'completed');
  for(const key of ['session_id','native_session_id','lease_sha256']){
    assert.throws(()=>validateRemoteCompactObservation({...good,receipt:{...good.receipt,[key]:key==='lease_sha256'?'c'.repeat(64):'other'}},record));
    assert.throws(()=>validateRemoteCompactObservation({...good,status:{...good.status,[key]:key==='lease_sha256'?'c'.repeat(64):'other'}},record));
  }
  assert.throws(()=>validateRemoteCompactObservation({...good,receipt:null},record));
  assert.equal(validateRemoteCompactObservation({status:status(record,'running'),owner:owner(record),alive:false},record).state,'unknown');
  assert.equal(validateRemoteCompactObservation({status:null,owner:null,alive:null},record).state,'pending');
  assert.equal(validateRemoteCompactObservation({status:status(record,'running'),owner:owner(record),alive:true},record).state,'pending');
});
