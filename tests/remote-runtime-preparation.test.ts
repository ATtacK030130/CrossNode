import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';
import {runtimeShutdownFilename} from '../packages/agent-host/src/runtime-shutdown.ts';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CompactReceiptCollector} from '../packages/agent-host/src/compact-receipt.ts';
const isPosixWorker=(command:string)=>/(?:^| && )exec /.test(command);

function fixture(failBundle=false, windows=false){
  const began=new Set<string>(),commands:string[]=[],writes:string[]=[],unlinks:string[]=[],renames:string[]=[],bootstraps:Record<string,unknown>[]=[];
  const sftps:EventEmitter[]=[];
  let workerChannel:PassThrough & {stderr?:PassThrough}|undefined;
  let heldMethod:'writeFile'|'rename'|'shutdownWrite'|undefined,heldCallback:Function|undefined;
  let heldCommit=false,commitChannel:PassThrough|undefined;
  let heldProbe:Promise<void>|undefined,releaseProbe:(()=>void)|undefined,probeCount=0,workerEnds=0;
  let release!:()=>void,sftpCount=0,sftpCloses=0,forwardCloses=0,failAcl=false;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const makeSftp=()=>Object.assign(new EventEmitter(),{
    writeFile(name:string,bytes:unknown,_options:unknown,cb:Function){writes.push(name);if(name.endsWith('runtime-bootstrap.json'))bootstraps.push(JSON.parse(String(bytes)));if(heldMethod==='writeFile'||heldMethod==='shutdownWrite'&&name.includes('runtime-close-')){heldMethod=undefined;heldCallback=cb;return;}queueMicrotask(()=>cb());},
    unlink(name:string,cb:Function){unlinks.push(name);queueMicrotask(()=>cb({code:2}));},
    rename(_from:string,to:string,cb:Function){renames.push(to);if(heldMethod==='rename'){heldMethod=undefined;heldCallback=cb;return;}queueMicrotask(()=>cb());},
    end(){sftpCloses++;},
  });
  const config=windows ? {username:'agent',remote_platform:'windows',remote_node:'C:/Node/node.exe',remote_root:'C:/owned'}
    : {username:'root',execution_user:'worker',remote_node:'/usr/bin/node',remote_root:'/owned'};
  const nodes={config:()=>config,live:new Map([['node',{}]]),
    async ensureConnected(){},
    async forward(){began.add('forward');await barrier;return {remotePort:1234,async close(){forwardCloses++;}};},
    async sftp(){began.add('sftp');sftpCount++;await barrier;const sftp=makeSftp();sftps.push(sftp);return sftp;},
    async exec(_node:string,command:string){
      commands.push(command);if(command.startsWith('mkdir')){began.add('directory');await barrier;}
      const channel=new PassThrough() as any;channel.stderr=new PassThrough();
      const worker = isPosixWorker(command) || (windows && command.startsWith('powershell.exe') &&
        Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le').includes('crossnode-persistent-session.mjs'));
      if(worker){workerChannel=channel;channel.end=()=>{workerEnds++;queueMicrotask(()=>channel.emit('close',0));return channel;};}
      else if(heldCommit&&/(?:^| && )mv -fT -- /.test(command)){heldCommit=false;commitChannel=channel;}
      else setImmediate(()=>{
        const code = failAcl && windows && command.startsWith('powershell.exe') &&
          Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le').includes('GetAccessControl') ? 1 : 0;
        channel.emit('close',code);
      });
      return channel;
    },
  } as unknown as Nodes;
  const pool=new ConversationRuntimes(nodes) as any;
  const stop={stopped:true,reason:'OWNED_RUNTIME_STOPPED'};
  pool.verifyRemoteStop=async()=>{probeCount++;await heldProbe;return {...stop};};
  pool.bundleFiles=async()=>({code:Buffer.from('synthetic')});
  pool.remoteBundles={async ensure(options:any){began.add('bundle');await barrier;if(failBundle)throw Error('synthetic checksum failure');options.onProgress?.({stage:'uploading',transferred_bytes:50,total_bytes:100});options.onProgress?.({stage:'verifying'});return {directory:'/verified',reused:true};}};
  const entry={node:'node',provider:'claude',directory:windows?'C:/owned/run':'/owned/run',lease:'a'.repeat(48),alive:true,
    host:{config:{workspace:{id:'project'}},server:{address:()=>({port:12345})},shutdownHooks:new Set()},
    readyReject(){},readyResolve(){},key:'synthetic',shutdown(){},intentionalStop:false};
  return {pool,entry,began,commands,writes,unlinks,renames,bootstraps,release,sftps,stop,
    worker:()=>{assert.ok(workerChannel);return workerChannel;},
    hold:(method:'writeFile'|'rename'|'shutdownWrite')=>{heldMethod=method;heldCallback=undefined;},
    holdCommit:()=>{heldCommit=true;commitChannel=undefined;},
    commitHeld:()=>!!commitChannel,releaseCommit:()=>{assert.ok(commitChannel);commitChannel.emit('close',0);commitChannel=undefined;},
    holdProbe:()=>{heldProbe=new Promise<void>(resolve=>{releaseProbe=resolve;});},
    releaseProbe:()=>{assert.ok(releaseProbe);releaseProbe();heldProbe=undefined;releaseProbe=undefined;},
    probes:()=>probeCount,workerEnds:()=>workerEnds,
    failAcl:()=>{failAcl=true;},
    held:()=>!!heldCallback,releaseCallback:()=>{assert.ok(heldCallback);const callback=heldCallback;heldCallback=undefined;callback();},
    counts:()=>({sftpCount,sftpCloses,forwardCloses})};
}

test('Windows startup checks directory and each staged file before publishing a turn', async () => {
  const f=fixture(false,true),starting=f.pool.start(f.entry,undefined,new AbortController().signal);
  f.release(); const transport=await starting;
  assert.equal(f.bootstraps.length,1);
  const bootstrapCommands=f.commands.map(command=>Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le'));
  assert.ok(bootstrapCommands.some(command=>command.includes('GetAccessControl')),'private directory and bootstrap ACLs are checked');
  assert.equal(f.commands.length,5,'root check, directory creation, child check, bootstrap ACL, then worker');
  const before=f.commands.length;
  await transport.prepareTurn([{name:'turn.token',bytes:'token'},{name:'turn.bridge.json',bytes:'bridge'}],
    {name:'runtime-command.json',bytes:'prompt'},()=>{},()=>{});
  assert.equal(f.commands.length-before,3,'every staged file is ACL-checked before publishing');
  assert.equal(f.renames.length,1);
  f.failAcl();
  await assert.rejects(transport.prepareTurn([{name:'another.token',bytes:'token'}],
    {name:'runtime-command-2.json',bytes:'prompt'},()=>{},()=>{}));
  assert.equal(f.renames.length,1,'a failed ACL check cannot publish the next turn');
  await transport.close();
});

for(const mode of ['confirmed','partly-received','mismatched','missing','live-worker','ordinary-message','windows-channel-only'] as const)
test(`lost compact terminal reconciliation: ${mode}`,async t=>{
  const f=fixture(false,mode==='windows-channel-only');
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-compact-transport-'));
  t.after(async()=>{
    const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-compact-transport-'));
    await fs.rm(resolved,{recursive:true});
  });
  await fs.mkdir(path.join(directory,'capabilities'));await fs.writeFile(path.join(directory,'capabilities/grant.token'),'synthetic');
  (f.entry.host.config as any).state_dir=directory;
  f.pool.bundles.identity=async()=>'synthetic-components';
  const start=f.pool.start.bind(f.pool),output:any[]=[];
  let reads=0,dispatches=0;
  f.pool.start=async(entry:any,...args:any[])=>{
    const transport=await start(entry,...args);entry.readyResolve();
    const prepare=transport.prepareTurn;
    transport.readCompactReceipt=async()=>{
      reads++;
      if(mode==='missing')throw Error('ENOENT');
      const collector=new CompactReceiptCollector();
      collector.observe({type:'system',subtype:'compact_boundary',session_id:'native-context',uuid:'boundary-one',
        compact_metadata:{trigger:'manual',pre_tokens:300,post_tokens:30}});
      collector.observe({type:'result',subtype:'success',session_id:'native-context',uuid:'result-one',is_error:false});
      return JSON.stringify(collector.build({lease:entry.lease,sessionId:mode==='mismatched'?'different-turn':'compact-turn',
        nativeSessionId:'native-context',status:'completed',submitted:true}));
    };
    transport.prepareTurn=async(...values:any[])=>{
      await prepare(...values);
      const receive=f.pool.receiver(entry),id=entry.active.id;
      for(const frame of [{type:'crossnode.runtime.accepted'},
        {type:'crossnode.runtime.event',event:{method:'crossnode/runtimeProgress',params:{phase:'submitting_message'}}}])
        receive('stdout',Buffer.from(JSON.stringify({id,...frame})+'\n'));
      if(mode==='partly-received') for(const event of [
        {type:'system',subtype:'compact_boundary',session_id:'native-context',uuid:'boundary-one',
          compact_metadata:{trigger:'manual',pre_tokens:300,post_tokens:30}},
        {type:'result',subtype:'success',session_id:'native-context',uuid:'result-one',is_error:false},
      ]) receive('stdout',Buffer.from(JSON.stringify({id,type:'crossnode.runtime.event',event})+'\n'));
      f.worker().emit('close',137);
    };
    return transport;
  };
  if(mode==='live-worker'){f.stop.stopped=false;f.stop.reason='RUNTIME_STILL_RUNNING';}
  // Exercise reconciliation for pre-existing stdio workers. New Linux compact
  // dispatch is covered by the detached job transport tests.
  const running=f.pool.runOwned({conversationId:'compact-test',args:{id:'compact-turn',provider:'claude',node_id:'remote',grant_id:'grant',
      ...(mode==='ordinary-message'?{}:{control:'compact'})},
    host:f.entry.host,profile:{provider:'claude',runtime_hash:'profile',runtime:{},executable:'/fixture/claude',executable_args:[]},
    directory:f.entry.directory,prompt:'synthetic',images:[],resume:'native-context',signal:new AbortController().signal,confirmedStop:()=>false,
    collect:(stream:string,chunk:Buffer)=>{if(stream==='stdout')output.push(...chunk.toString().trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));},
    onDispatch:()=>{dispatches++;}});
  const confirmed=mode==='confirmed'||mode==='partly-received';
  const observed=confirmed?running:assert.rejects(running,{code:'RUNTIME_TRANSPORT_LOST'});
  f.release();await observed;
  assert.equal(dispatches,1);assert.equal(f.commands.filter(isPosixWorker).length,mode==='windows-channel-only'?0:1);
  const diagnostics=output.filter(event=>event.type==='crossnode.transport_lost');
  assert.equal(diagnostics.length,1,'late cleanup close cannot replace the first failure');
  assert.equal(diagnostics[0].phase,'submitting_message');assert.equal(diagnostics[0].exit_code,137);
  assert.equal(output.some(event=>event.type==='crossnode.compact_receipt_recovered'),confirmed);
  assert.equal(output.filter(event=>event.type==='result').length,confirmed?1:0,'a result already received before disconnect is not replayed');
  assert.equal(output.filter(event=>event.type==='system'&&event.subtype==='compact_boundary').length,confirmed?1:0);
  assert.equal(output.some(event=>event.type==='crossnode.exit'&&event.exit_code===0),confirmed);
  assert.equal(reads,['live-worker','ordinary-message','windows-channel-only'].includes(mode)?0:1);
  if(mode==='live-worker'){f.stop.stopped=true;await f.pool.drop([...f.pool.entries.values()][0]);}
});

test('remote startup overlaps independent handshakes and one resident SFTP owns batched turns',async()=>{
  const f=fixture(),stages:string[]=[];
  const starting=f.pool.start(f.entry,undefined,new AbortController().signal,(stage:string)=>stages.push(stage));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...f.began].sort(),['bundle','directory','forward','sftp']);
  assert.equal(stages[0],'checking_components');
  assert.equal(f.writes.length,0,'bootstrap waits for its directory and SFTP readiness');
  f.release();const transport=await starting;
  assert.equal(f.bootstraps.length,1);
  assert.equal(f.bootstraps[0].parent_stdin,true);
  assert.equal('local_boot_identity' in f.bootstraps[0],false,'remote workers must observe their own execution node');
  assert.equal(f.counts().sftpCount,1);
  assert.equal(f.unlinks.length,0,'fresh cryptographic lease has no stale inbox to unlink');
  for(const stage of ['tunnel_ready','file_channel_ready','runtime_directory_ready','bootstrap_staged',
    'components_reused','preparing_remote_runtime','starting_worker','worker_started'])assert.ok(stages.includes(stage),stage);
  assert.ok(stages.indexOf('preparing_remote_runtime')>stages.indexOf('components_reused'));
  assert.ok(stages.indexOf('starting_worker')>stages.indexOf('bootstrap_staged'));
  assert.ok(stages.indexOf('worker_started')>stages.indexOf('starting_worker'));
  const launch=f.commands.find(isPosixWorker)!;
  assert.match(launch,/^chown -- 'worker' '\/owned\/run\/runtime-bootstrap.json' && exec /);
  assert.equal(f.commands.length,2,'directory preparation and guarded worker launch need only two SSH execs');
  assert.ok(f.commands[0].includes('mkdir -p')&&f.commands[0].includes(' && chown --'));
  assert.ok(f.commands.every(command=>!command.includes('chown -R')));
  const before=f.commands.length;let prepared=false,published=false;
  await transport.prepareTurn([{name:'turn.token',bytes:'token'},{name:'turn.bridge.json',bytes:'bridge'},{name:'turn.mcp.json',bytes:'mcp'}],
    {name:'runtime-command.json',bytes:'prompt'},()=>{prepared=true;},()=>{assert.equal(prepared,true);published=true;});
  const preparation=f.commands.slice(before);
  assert.equal(preparation.length,1);assert.match(preparation[0],/chown --/);
  assert.ok(['turn.token','turn.bridge.json','turn.mcp.json','.tmp'].every(name=>preparation[0].includes(name)));
  assert.match(preparation[0],/^chown -- 'worker' .*\.tmp' && mv -fT -- '\/owned\/run\/runtime-command\.json\.[a-f0-9-]+\.tmp' '\/owned\/run\/runtime-command\.json'$/,
    'the execution user can read all staged files before the same-directory atomic replacement');
  assert.equal(published,true);assert.equal(f.counts().sftpCount,1);
  assert.equal(f.unlinks.length,0,'a Linux commit needs no separate inbox delete');
  assert.equal(f.renames.length,0,'the single SSH commit also replaces the SFTP rename');
  const warmBefore=f.commands.length;
  await transport.prepareTurn([],{name:'runtime-command.json',bytes:'second'},()=>{},()=>{});
  assert.equal(f.commands.length-warmBefore,1,'a later turn also needs exactly one commit exec');
  assert.equal(f.unlinks.length,0);assert.equal(f.renames.length,0,'same-directory mv replaces the existing inbox atomically');
  // Force the independent shutdown path here; healthy stdin retirement is
  // covered separately with a held publication and a real stop-proof boundary.
  (f.entry as any).transportLost=true;
  await transport.close();assert.equal(f.counts().forwardCloses,1);assert.equal(f.counts().sftpCloses,2);
  assert.equal(f.counts().sftpCount,2,'explicit shutdown uses an independently authenticated file channel');
  assert.ok(f.renames.some(name=>name.endsWith(runtimeShutdownFilename(f.entry.lease))));
  assert.ok(f.commands.every(command=>!command.includes(f.entry.lease)),'shutdown capability is private file data, never argv');
});

test('parallel startup failure waits for owned acquisitions and closes SFTP and forwarding',async()=>{
  const f=fixture(true);const starting=f.pool.start(f.entry,undefined,new AbortController().signal);
  const rejected=assert.rejects(starting,/synthetic checksum failure/);
  await new Promise(resolve=>setImmediate(resolve));f.release();await rejected;
  assert.deepEqual(f.counts(),{sftpCount:1,sftpCloses:1,forwardCloses:1});
  assert.ok(f.commands.every(command=>!isPosixWorker(command)),'failed code verification never launches the worker');
});

async function started() {
  const f=fixture();
  const starting=f.pool.start(f.entry,undefined,new AbortController().signal);
  f.release();return {...f,transport:await starting};
}

async function until(predicate:()=>boolean){
  const deadline=Date.now()+2000;
  while(!predicate()){
    assert.ok(Date.now()<deadline,'fixture did not reach the required asynchronous boundary');
    await new Promise(resolve=>setImmediate(resolve));
  }
}

test('healthy stdin retirement skips held shutdown publication only after an independent positive stop probe',async()=>{
  const f=await started();f.hold('shutdownWrite');f.holdProbe();
  let settled=false;
  const closing=f.transport.close().then(()=>{settled=true;});
  await until(()=>f.held()&&f.probes()===1);
  assert.equal(f.workerEnds(),1,'healthy stdin retirement starts alongside the SFTP fallback');
  assert.equal(settled,false,'an SSH close without process proof cannot release ownership');
  assert.equal(f.counts().forwardCloses,0);assert.equal(f.renames.length,0);
  f.releaseProbe();await closing;
  assert.equal(settled,true);assert.equal(f.counts().forwardCloses,1);
  assert.equal(f.renames.length,0,'the independent positive probe permits skipping a stalled publication');
  f.releaseCallback();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.renames.length,0,'late completion of staging cannot publish after cleanup was cancelled');
});

for(const reason of ['RUNTIME_STILL_RUNNING','RUNTIME_OWNER_UNVERIFIED'])
test(`a healthy closed SSH channel retains ownership and awaits fallback when its stop probe is ${reason}`,async()=>{
  const f=await started(),entry=f.entry as any;
  entry.transport=f.transport;entry.lastSessionId='pending-retirement';
  f.pool.entries.set(entry.key,entry);entry.host.shutdownHooks.add(entry.shutdown);
  f.stop.stopped=false;f.stop.reason=reason;f.hold('shutdownWrite');
  let settled=false;
  const closing=f.pool.drop(entry).finally(()=>{settled=true;});
  const rejected=assert.rejects(closing,{code:'RUNTIME_TERMINATION_UNCONFIRMED'});
  await until(()=>f.held()&&f.probes()===1);
  assert.equal(settled,false);assert.equal(f.pool.entries.get(entry.key),entry);
  assert.equal(f.counts().forwardCloses,0,'a negative/unknown early probe cannot skip the held fallback');
  f.releaseCallback();await rejected;
  assert.ok(f.renames.some(name=>name.endsWith(runtimeShutdownFilename(entry.lease))),
    'the authenticated shutdown file was published before checking final stop state');
  assert.equal(f.pool.entries.get(entry.key),entry);
  assert.equal(entry.closing,undefined);assert.equal(entry.host.shutdownHooks.has(entry.shutdown),true);
  f.stop.stopped=true;f.stop.reason='OWNED_RUNTIME_STOPPED';
  await f.pool.drop(entry);
  assert.equal(f.pool.entries.has(entry.key),false,'a later independently confirmed cleanup can release the same owner');
});

test('an already lost worker never bypasses shutdown publication using a channel-close fast path',async()=>{
  const f=await started(),entry=f.entry as any;
  entry.transport=f.transport;entry.transportLost=true;entry.lastSessionId='lost-retirement';
  f.pool.entries.set(entry.key,entry);entry.host.shutdownHooks.add(entry.shutdown);
  f.hold('shutdownWrite');f.holdProbe();let settled=false;
  const closing=f.pool.drop(entry).then(()=>{settled=true;});
  await until(()=>f.held());
  assert.equal(f.probes(),0,'lost workers cannot issue the healthy-channel early probe');
  assert.equal(settled,false);assert.equal(f.pool.entries.get(entry.key),entry);
  f.releaseCallback();await until(()=>f.probes()===1);
  assert.ok(f.renames.some(name=>name.endsWith(runtimeShutdownFilename(entry.lease))),
    'lost ownership keeps the independent publication path even if stdin closes');
  assert.equal(settled,false);assert.equal(f.pool.entries.get(entry.key),entry);
  f.releaseProbe();await closing;
  assert.equal(f.pool.entries.has(entry.key),false);
});

test('resident SFTP loss preserves the active worker and later file work opens one fresh subsystem',async()=>{
  const f=await started();let rejected=0;
  (f.entry as any).active={reject:()=>{rejected++;}};
  const workerCommands=f.commands.filter(isPosixWorker).length;
  f.sftps[0].emit('error',new Error('synthetic subsystem failure'));
  f.sftps[0].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.entry.alive,true);assert.equal(rejected,0);
  assert.equal(f.counts().forwardCloses,0);assert.equal(f.counts().sftpCount,1);
  await Promise.all([f.transport.write('next-a','a'),f.transport.write('next-b','b')]);
  assert.equal(f.counts().sftpCount,2,'concurrent future work shares the fresh subsystem');
  assert.equal(f.commands.filter(isPosixWorker).length,workerCommands,'no worker/model restart');
  f.sftps[0].emit('close');
  await f.transport.remove('next-a');
  assert.equal(f.counts().sftpCount,2,'late old-channel close cannot evict the replacement');
  delete (f.entry as any).active;await f.transport.close();
});

test('SFTP loss during staging rejects without publication or retry, including a late successful callback',async()=>{
  const f=await started();f.hold('writeFile');let published=0;
  const preparing=f.transport.prepareTurn([],{name:'runtime-command.json',bytes:'prompt'},()=>{},()=>{published++;});
  const rejected=assert.rejects(preparing,{code:'RUNTIME_FILE_PREPARATION_FAILED',publication_started:false});
  while(!f.held())await new Promise(resolve=>setImmediate(resolve));
  const writes=f.writes.length;f.sftps[0].emit('close');await rejected;
  f.releaseCallback();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(published,0);assert.equal(f.renames.length,0);assert.equal(f.writes.length,writes);
  assert.equal(f.counts().sftpCount,1,'failed operation never automatically reopens or retries');
  assert.equal(f.entry.alive,true);
  await f.transport.write('later','new explicit file work');assert.equal(f.counts().sftpCount,2);
  await f.transport.close();
});

test('SFTP loss while a combined command commit is in flight stays publication-unknown and never replays',async()=>{
  const f=await started();f.holdCommit();let published=0;
  const preparing=f.transport.prepareTurn([],{name:'runtime-command.json',bytes:'prompt'},()=>{},()=>{published++;});
  const rejected=assert.rejects(preparing,{code:'RUNTIME_FILE_PUBLICATION_UNCONFIRMED',publication_started:true});
  while(!f.commitHeld())await new Promise(resolve=>setImmediate(resolve));
  assert.equal(published,1);assert.equal(f.renames.length,0);
  const commitCount=()=>f.commands.filter(command=>/(?:^| && )mv -fT -- /.test(command)).length;
  assert.equal(commitCount(),1);
  const writes=f.writes.length;f.sftps[0].emit('close');await rejected;
  f.releaseCommit();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(published,1);assert.equal(commitCount(),1);assert.equal(f.renames.length,0);assert.equal(f.writes.length,writes);
  assert.equal(f.counts().sftpCount,1);assert.equal(f.entry.alive,true);
  await f.transport.close();
});

test('a closed remote SSH channel cannot clear live worker ownership; explicit continuation retries the same lease',async()=>{
  const f=await started(),entry=f.entry as any;
  entry.transport=f.transport; entry.lastSessionId='interrupted-turn';
  entry.active={id:'interrupted-turn',reject(){}};
  f.pool.entries.set(entry.key,entry);
  entry.host.shutdownHooks.add(entry.shutdown);
  f.stop.stopped=false;f.stop.reason='RUNTIME_STILL_RUNNING';
  await assert.rejects(f.pool.drop(entry),{code:'RUNTIME_TERMINATION_UNCONFIRMED'});
  assert.equal(f.pool.entries.get(entry.key),entry);
  assert.equal(entry.closing,undefined,'the rejected close promise must not poison a later cleanup');
  assert.equal(entry.active,undefined);
  assert.equal(entry.host.shutdownHooks.has(entry.shutdown),true);
  assert.equal(await f.pool.retryInterruptedCleanup('unrelated-turn'),undefined);
  assert.equal(await f.pool.retryInterruptedCleanup('interrupted-turn'),false);
  const before=f.writes.filter(name=>name.includes('runtime-command-')).length;
  f.stop.stopped=true;f.stop.reason='OWNED_RUNTIME_STOPPED';
  assert.equal(await f.pool.retryInterruptedCleanup('interrupted-turn'),true);
  assert.equal(f.pool.entries.has(entry.key),false);
  assert.equal(entry.host.shutdownHooks.has(entry.shutdown),false);
  assert.equal(f.writes.filter(name=>name.includes('runtime-command-')).length,before,'cleanup never republishes a model command');
  const stops=f.renames.filter(name=>name.includes('runtime-close-'));
  assert.equal(stops.length,3);
  assert.equal(new Set(stops).size,1,'all explicit retries address only the original lease');
});

test('remote Windows channel-only closure cannot become a positive process-stop proof during recovery',async()=>{
  const f=fixture(false,true),starting=f.pool.start(f.entry,undefined,new AbortController().signal);
  f.release();const transport=await starting,entry=f.entry as any;
  entry.transport=transport;entry.lastSessionId='windows-interrupted';entry.alive=false;
  f.pool.entries.set(entry.key,entry);
  assert.equal(transport.verifiesStop,false);
  assert.equal(await f.pool.retryInterruptedCleanup('windows-interrupted'),undefined,
    'Sessions must continue through its existing unsupported/unknown Windows probe');
  assert.equal(f.pool.entries.get(entry.key),entry);
  assert.equal(f.counts().forwardCloses,0,'a recovery check must not invent stronger Windows cleanup semantics');
  await transport.close();f.pool.entries.delete(entry.key);
});
