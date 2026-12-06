import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WriteFileOptions } from 'ssh2';
import { RemoteRuntimeFileError, writeRemoteRuntimeFile, writeRemoteRuntimeBatch } from '../packages/coordinator/src/remote-runtime-files.ts';
import type { RemoteRuntimeSftp } from '../packages/coordinator/src/remote-runtime-files.ts';

type File = { bytes: string; owner: string; mode: number };
function fixture() {
  const files = new Map<string, File>();
  const calls: Array<{ action: string; path: string }> = [];
  let observe = (_file: string) => {};
  let renameFailure: Error | undefined;
  let applyRenameBeforeFailure = false;
  let writeFault: { error: Error; sync: boolean; existing: boolean } | undefined;
  const missing = () => Object.assign(new Error('Missing file'), { code: 2 });
  const sftp = {
    writeFile(file: string, bytes: string | Buffer, options: WriteFileOptions, callback: (error?: Error) => void) {
      calls.push({ action: 'write', path: file });
      if (options.flag === 'wx' && files.has(file)) return callback(Object.assign(new Error('Exists'), { code: 'EEXIST' }));
      if (writeFault) {
        files.set(file, { bytes: writeFault.existing ? 'preexisting' : bytes.toString().slice(0, 5),
          owner: writeFault.existing ? 'other-owner' : 'root', mode: options.mode! });
        if (writeFault.sync) throw writeFault.error;
        return callback(writeFault.error);
      }
      files.set(file, { bytes: bytes.toString(), owner: 'root', mode: options.mode! });
      callback();
    },
    unlink(file: string, callback: (error?: Error) => void) {
      calls.push({ action: 'unlink', path: file });
      callback(files.delete(file) ? undefined : missing());
    },
    rename(from: string, to: string, callback: (error?: Error) => void) {
      calls.push({ action: 'rename', path: to });
      if (!renameFailure || applyRenameBeforeFailure) {
        const entry = files.get(from);
        if (!entry) return callback(missing());
        files.set(to, entry); files.delete(from);
        // A worker can observe the destination before the SFTP acknowledgement.
        observe(to);
      }
      callback(renameFailure);
    },
  } as unknown as RemoteRuntimeSftp;
  return { sftp, files, calls, setObserver(value: typeof observe) { observe = value; },
    failWrite(error: Error, options: { sync?: boolean; existing?: boolean } = {}) {
      writeFault = { error, sync: options.sync ?? false, existing: options.existing ?? false };
    },
    failRename(error: Error, alreadyApplied = false) { renameFailure = error; applyRenameBeforeFailure = alreadyApplied; } };
}

test('a worker observing the command at rename sees complete dev-owned 0600 data', async () => {
  const f = fixture(), destination = '/owned/runtime-command-lease.json';
  f.files.set(destination, { bytes: 'previous', owner: 'dev', mode: 0o600 });
  let releaseOwner!: () => void, ownerStarted!: () => void;
  const started = new Promise<void>(resolve => { ownerStarted = resolve; });
  let boundary = false, observed = false;
  f.setObserver(file => {
    assert.equal(boundary, true);
    assert.deepEqual(f.files.get(file), { bytes: '{"id":"new-turn"}', owner: 'dev', mode: 0o600 });
    observed = true;
  });
  const writing = writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: '{"id":"new-turn"}', atomic: true,
    prepareOwner: async temporary => {
      assert.notEqual(temporary, destination);
      assert.match(temporary, /\.[a-f0-9-]{36}\.tmp$/);
      assert.deepEqual(f.files.get(temporary), { bytes: '{"id":"new-turn"}', owner: 'root', mode: 0o600 });
      ownerStarted();
      await new Promise<void>(resolve => { releaseOwner = resolve; });
      f.files.get(temporary)!.owner = 'dev';
    }, beforePublish: () => { boundary = true; } });
  await started;
  assert.equal(f.files.get(destination)?.bytes, 'previous', 'ownership preparation never exposes the new command');
  assert.equal(f.calls.some(call => call.action === 'rename'), false);
  assert.equal(boundary, false);
  releaseOwner(); await writing;
  assert.equal(observed, true);
  assert.deepEqual([...f.files.keys()], [destination]);
});

test('ownership failure never publishes or removes the prior inbox and only cleans its own temporary file', async () => {
  const f = fixture(), destination = '/owned/runtime-command.json';
  f.files.set(destination, { bytes: 'previous', owner: 'dev', mode: 0o600 });
  f.files.set('/owned/unrelated.tmp', { bytes: 'keep', owner: 'root', mode: 0o600 });
  let dispatched = false;
  await assert.rejects(writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: 'SECRET_PROMPT', atomic: true,
    prepareOwner: async () => { throw Object.assign(new Error('PRIVATE_CREDENTIAL in /private/path'), { code: 'EACCES' }); },
    beforePublish: () => { dispatched = true; } }), (error: unknown) => {
      assert.ok(error instanceof RemoteRuntimeFileError);
      assert.equal(error.phase, 'prepare'); assert.equal(error.publication_started, false);
      assert.equal(error.code, 'RUNTIME_FILE_PREPARATION_FAILED'); assert.equal(error.cause_code, 'EACCES');
      assert.doesNotMatch(error.message + JSON.stringify(error), /SECRET|PRIVATE|private\/path/);
      return true;
    });
  assert.equal(dispatched, false);
  assert.equal(f.calls.some(call => call.action === 'rename'), false);
  assert.deepEqual([...f.files.keys()], [destination, '/owned/unrelated.tmp']);
  assert.equal(f.files.get(destination)?.bytes, 'previous');
});

test('partial writes are cleaned after callback errors or synchronous exceptions without publishing', async () => {
  for (const [code, sync] of [['ENOSPC', false], ['EIO', false], ['EIO', true]] as const) {
    const f = fixture(), destination = '/owned/runtime-command.json';
    f.files.set(destination, { bytes: 'previous', owner: 'dev', mode: 0o600 });
    f.failWrite(Object.assign(new Error('private partial content'), { code }), { sync });
    let ownerCalled = false, dispatched = false;
    await assert.rejects(writeRemoteRuntimeFile({ sftp: f.sftp, file: destination,
      bytes: 'secret partial input', atomic: true,
      prepareOwner: async () => { ownerCalled = true; },
      beforePublish: () => { dispatched = true; } }), (error: unknown) => {
      assert.ok(error instanceof RemoteRuntimeFileError);
      assert.equal(error.phase, 'prepare'); assert.equal(error.cause_code, code);
      assert.equal(error.publication_started, false);
      return true;
    });
    assert.equal(ownerCalled, false); assert.equal(dispatched, false);
    assert.deepEqual([...f.files.keys()], [destination]);
    assert.equal(f.files.get(destination)?.bytes, 'previous');
    assert.equal(f.calls.some(call => call.action === 'rename'), false);
  }
});

test('an exclusive staging-file collision never removes another owner\'s file', async () => {
  for (const code of ['EEXIST', 11]) {
    const f = fixture(), destination = '/owned/runtime-command.json';
    f.failWrite(Object.assign(new Error('Already exists'), { code }), { existing: true });
    await assert.rejects(writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: 'new',
      atomic: true, prepareOwner: async () => { assert.fail('no ownership change after collision'); } }),
      { code: 'RUNTIME_FILE_PREPARATION_FAILED' });
    assert.equal(f.files.size, 1);
    assert.deepEqual([...f.files.values()][0], { bytes: 'preexisting', owner: 'other-owner', mode: 0o600 });
    assert.equal(f.calls.some(call => call.action === 'unlink' || call.action === 'rename'), false);
  }
});

test('lost rename acknowledgement stays uncertain and preserves an already consumed destination', async () => {
  const f = fixture(), destination = '/owned/runtime-command.json';
  const delivered: string[] = [];
  f.setObserver(file => delivered.push(f.files.get(file)!.bytes));
  f.failRename(Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }), true);
  await assert.rejects(writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: 'current', atomic: true,
    prepareOwner: async file => { f.files.get(file)!.owner = 'dev'; } }), (error: unknown) => {
      assert.ok(error instanceof RemoteRuntimeFileError);
      assert.equal(error.code, 'RUNTIME_FILE_PUBLICATION_UNCONFIRMED');
      assert.equal(error.phase, 'publish'); assert.equal(error.publication_started, true);
      assert.equal('model_started' in error, false, 'a failed response must not assert that the model never ran');
      return true;
    });
  assert.deepEqual(delivered, ['current']);
  assert.equal(f.files.get(destination)?.bytes, 'current');
  assert.equal(f.calls.filter(call => call.action === 'rename').length, 1, 'no automatic replay');
});

test('each atomic staging name is unique and ordinary runtime resources finish with the required owner', async () => {
  const f = fixture(), destination = '/owned/runtime-command.json';
  const prepareOwner = async (file: string) => { f.files.get(file)!.owner = 'dev'; };
  await writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: 'first', atomic: true, prepareOwner });
  await writeRemoteRuntimeFile({ sftp: f.sftp, file: destination, bytes: 'second', atomic: true, prepareOwner });
  const staged = f.calls.filter(call => call.action === 'write').map(call => call.path);
  assert.equal(new Set(staged).size, 2);
  const resource = '/owned/turn.mcp.json';
  await writeRemoteRuntimeFile({ sftp: f.sftp, file: resource, bytes: 'config', atomic: false, prepareOwner });
  assert.deepEqual(f.files.get(resource), { bytes: 'config', owner: 'dev', mode: 0o600 });
});

test('turn batching writes every file before one owner operation and publishes only after preparation',async()=>{
  const f=fixture(),destination='/owned/inbox.json',files=[{file:'/owned/token',bytes:'secret'},{file:'/owned/bridge',bytes:'bridge'},{file:'/owned/mcp',bytes:'mcp'}];
  let ownerCalls=0,prepared=false,published=false;
  f.setObserver(()=>{assert.equal(prepared,true);assert.equal(published,true);for(const file of [...files,{file:destination}])assert.equal(f.files.get(file.file)?.owner,'dev');});
  await writeRemoteRuntimeBatch({sftp:f.sftp,files,command:{file:destination,bytes:'command'},prepareOwner:async paths=>{
    ownerCalls++;assert.equal(paths.length,4);assert.equal(f.calls.filter(c=>c.action==='write').length,4);
    assert.equal(f.calls.some(c=>c.action==='rename'),false);
    for(const filename of paths){assert.equal(f.files.get(filename)?.mode,0o600);f.files.get(filename)!.owner='dev';}
  },onPrepared:()=>{prepared=true;},beforePublish:()=>{published=true;}});
  assert.equal(ownerCalls,1);assert.equal(f.files.get(destination)?.bytes,'command');
});

test('batch owner failure never publishes; lost rename acknowledgement preserves the command without replay',async()=>{
  for(const failOwner of [true,false]){
    const f=fixture(),file='/owned/inbox.json';let dispatched=0;
    if(!failOwner)f.failRename(Object.assign(new Error('connection lost'),{code:'ECONNRESET'}),true);
    await assert.rejects(writeRemoteRuntimeBatch({sftp:f.sftp,files:[{file:'/owned/token',bytes:'secret'}],command:{file,bytes:'command'},
      prepareOwner:async()=>{if(failOwner)throw Object.assign(new Error('owner failed'),{code:'EACCES'});},beforePublish:()=>{dispatched++;}}),
      {code:failOwner?'RUNTIME_FILE_PREPARATION_FAILED':'RUNTIME_FILE_PUBLICATION_UNCONFIRMED'});
    assert.equal(dispatched,failOwner?0:1);
    assert.equal(f.calls.filter(c=>c.action==='rename').length,failOwner?0:1);
    assert.equal(f.files.get(file)?.bytes,failOwner?undefined:'command');
    assert.ok([...f.files.keys()].every(name=>!name.endsWith('.tmp')));
  }
});

test('a fresh leased inbox omits deletion but retains private staging, ownership and the uncertain publication boundary',async()=>{
  for(const loseReceipt of [false,true]){
    const f=fixture(),file='/owned/fresh-inbox.json';let dispatches=0;
    f.setObserver(()=>assert.equal(f.files.get(file)?.owner,'dev'));
    if(loseReceipt)f.failRename(Object.assign(new Error('lost acknowledgement'),{code:'ECONNRESET'}),true);
    const publish=writeRemoteRuntimeBatch({sftp:f.sftp,files:[],command:{file,bytes:'single-input'},replaceExisting:false,
      prepareOwner:async names=>{for(const name of names){assert.equal(f.files.get(name)?.mode,0o600);f.files.get(name)!.owner='dev';}},
      beforePublish:()=>{dispatches++;}});
    if(loseReceipt)await assert.rejects(publish,{code:'RUNTIME_FILE_PUBLICATION_UNCONFIRMED'});else await publish;
    assert.equal(dispatches,1);assert.equal(f.files.get(file)?.bytes,'single-input');
    assert.equal(f.calls.filter(c=>c.action==='unlink'&&c.path===file).length,0);
    assert.equal(f.calls.filter(c=>c.action==='rename').length,1,'an uncertain acknowledgement never causes replay');
  }
});

test('a combined commit replaces owner, unlink and rename round trips after every file is staged',async()=>{
  const f=fixture(),destination='/owned/inbox.json';
  const resources=[{file:'/owned/token',bytes:'secret'},{file:'/owned/bridge',bytes:'bridge'},{file:'/owned/mcp',bytes:'mcp'}];
  f.files.set(destination,{bytes:'previous',owner:'dev',mode:0o600});
  let prepared=false,dispatched=false,commits=0;
  await writeRemoteRuntimeBatch({sftp:f.sftp,files:resources,command:{file:destination,bytes:'current'},
    prepareOwner:async()=>assert.fail('combined commit replaces the separate owner request'),
    onPrepared:()=>{prepared=true;},beforePublish:()=>{dispatched=true;},
    commit:async(paths,temporary,inbox)=>{
      commits++;assert.equal(prepared,true);assert.equal(dispatched,true);
      assert.equal(inbox,destination);assert.match(temporary,/inbox\.json\.[a-f0-9-]{36}\.tmp$/);
      assert.deepEqual(paths,[...resources.map(resource=>resource.file),temporary]);
      assert.equal(f.calls.filter(call=>call.action==='write').length,4);
      assert.equal(f.files.get(destination)?.bytes,'previous');
      for(const filename of paths){assert.equal(f.files.get(filename)?.mode,0o600);f.files.get(filename)!.owner='dev';}
      f.files.set(inbox,f.files.get(temporary)!);f.files.delete(temporary);
    }});
  assert.equal(commits,1);assert.equal(f.files.get(destination)?.bytes,'current');
  assert.equal(f.calls.some(call=>call.action==='unlink'||call.action==='rename'),false,
    'single remote commit requires no extra SFTP unlink/rename');
  assert.ok([...f.files.values()].every(file=>file.owner==='dev'&&file.mode===0o600));
});

test('combined commit failures remain uncertain without retrying or deleting a consumed inbox',async()=>{
  for(const applied of [false,true]){
    const f=fixture(),destination='/owned/inbox.json';let commits=0,dispatches=0;
    f.files.set(destination,{bytes:'previous',owner:'dev',mode:0o600});
    f.files.set('/owned/unrelated.tmp',{bytes:'keep',owner:'other',mode:0o600});
    await assert.rejects(writeRemoteRuntimeBatch({sftp:f.sftp,files:[{file:'/owned/token',bytes:'secret'}],
      command:{file:destination,bytes:'current'},prepareOwner:async()=>assert.fail('separate owner request'),
      beforePublish:()=>{dispatches++;},commit:async(paths,temporary,inbox)=>{
        commits++;assert.equal(dispatches,1);
        if(applied){for(const filename of paths)f.files.get(filename)!.owner='dev';f.files.set(inbox,f.files.get(temporary)!);f.files.delete(temporary);}
        throw Object.assign(new Error('private exec failure'),{code:applied?'ECONNRESET':'EACCES'});
      }}),(error:unknown)=>{
        assert.ok(error instanceof RemoteRuntimeFileError);
        assert.equal(error.phase,'publish');assert.equal(error.publication_started,true);
        assert.equal(error.code,'RUNTIME_FILE_PUBLICATION_UNCONFIRMED');
        assert.doesNotMatch(error.message,/private/);return true;
      });
    assert.equal(commits,1);assert.equal(dispatches,1);
    assert.equal(f.files.get(destination)?.bytes,applied?'current':'previous');
    assert.equal(f.files.get('/owned/unrelated.tmp')?.bytes,'keep');
    assert.equal(f.calls.filter(call=>call.action==='unlink'&&call.path===destination).length,0);
    assert.ok([...f.files.keys()].filter(name=>name!=='/owned/unrelated.tmp').every(name=>!name.endsWith('.tmp')));
  }
});

test('combined commits are never issued when staging or pre-publication cancellation fails',async()=>{
  for(const failure of ['write','prepared','dispatch'] as const){
    const f=fixture(),destination='/owned/inbox.json';let commits=0,dispatches=0;
    f.files.set(destination,{bytes:'previous',owner:'dev',mode:0o600});
    if(failure==='write')f.failWrite(Object.assign(new Error('write failed'),{code:'ENOSPC'}));
    const cancelled=()=>{throw Object.assign(new Error('cancelled'),{code:'CANCELLED'});};
    await assert.rejects(writeRemoteRuntimeBatch({sftp:f.sftp,files:[],command:{file:destination,bytes:'current'},
      prepareOwner:async()=>assert.fail('separate owner request'),onPrepared:()=>{if(failure==='prepared')cancelled();},
      beforePublish:()=>{dispatches++;if(failure==='dispatch')cancelled();},commit:async()=>{commits++;}}),
      {code:'RUNTIME_FILE_PREPARATION_FAILED'});
    assert.equal(commits,0);assert.equal(dispatches,failure==='dispatch'?1:0);
    assert.equal(f.files.get(destination)?.bytes,'previous');
    assert.deepEqual([...f.files.keys()],[destination]);
  }
});

test('an exclusive batch collision does not clean a foreign staging path or enter combined commit',async()=>{
  const f=fixture();let commits=0;
  f.failWrite(Object.assign(new Error('collision'),{code:'EEXIST'}),{existing:true});
  await assert.rejects(writeRemoteRuntimeBatch({sftp:f.sftp,files:[],command:{file:'/owned/inbox.json',bytes:'current'},
    prepareOwner:async()=>assert.fail('separate owner request'),commit:async()=>{commits++;}}),
    {code:'RUNTIME_FILE_PREPARATION_FAILED'});
  assert.equal(commits,0);assert.equal(f.files.size,1);
  assert.equal([...f.files.values()][0].owner,'other-owner');
  assert.equal(f.calls.some(call=>call.action==='unlink'||call.action==='rename'),false);
});
