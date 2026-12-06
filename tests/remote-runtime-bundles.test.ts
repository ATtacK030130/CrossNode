import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Duplex } from 'node:stream';
import { EventEmitter } from 'node:events';
import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';
import vm from 'node:vm';
import * as requirePath from 'node:path';
import { RemoteRuntimeBundles, RUNTIME_BUNDLE_FILES, type RuntimeBundleProgress } from '../packages/coordinator/src/remote-runtime-bundles.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { linuxBundleStagingCleanupScript } from '../packages/coordinator/src/remote-bundle-directories.ts';
import {fixedAdminDirectoryScript} from '../packages/coordinator/src/fixed-admin-directory.ts';

// Decode the fixed shellQuote/asUser command envelope, never execute a shell.
function shellWords(input: string) {
  const words: string[] = []; let value = '', quote = '', started = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) { if (c === quote) quote = ''; else value += c; }
    else if (c === "'" || c === '"') { quote = c; started = true; }
    else if (c === '\\') { value += input[++i]; started = true; }
    else if (/\s/.test(c)) { if (started) { words.push(value); value = ''; started = false; } }
    else { value += c; started = true; }
  }
  assert.equal(quote, ''); if (started) words.push(value); return words;
}
type Entry = { mode: number; data: Buffer;gid?:number };
function fixture(options: { race?: boolean; corruptUpload?: boolean; cancel?: AbortController; pauseUpload?: boolean; windows?: boolean; deniedAcl?: string; denyOwnership?: boolean; onOwnership?: () => void } = {}) {
  const root = options.windows ? 'C:/Users/Test 用户/crossnode' : '/owned/crossnode';
  const entries = new Map<string, Entry>(['/', '/owned', root].map(p => [p, { mode: 0o40700, data: Buffer.alloc(0) }]));
  const commands: string[] = [], archives: Buffer[] = [], uploads: string[] = [];
  const ownership: string[][] = [];
  let bundleRenames = 0, copied = 0, raced = false, closedSftp = 0;
  let releaseUpload: (() => void) | undefined;
  const error = (code: string) => Object.assign(new Error(code), { code });
  const get = (p: string) => { const entry = entries.get(p); if (!entry) throw error('ENOENT'); return entry; };
  const stats = (p: string) => {
    const e = get(p); return { mode: e.mode, size: e.data.length, uid:1000, gid:e.gid??1000, nlink:1,
      isFile: () => (e.mode & 0o170000) === 0o100000, isDirectory: () => (e.mode & 0o170000) === 0o040000,
      isSymbolicLink: () => (e.mode & 0o170000) === 0o120000 };
  };
  const move = (from: string, to: string, keep = false) => {
    for (const [p, entry] of [...entries]) if (p === from || p.startsWith(from + '/')) {
      entries.set(to + p.slice(from.length), { ...entry, data: Buffer.from(entry.data) }); if (!keep) entries.delete(p);
    }
  };
  const fakeFs = {
    constants: { COPYFILE_EXCL: 1 }, lstatSync: stats, realpathSync:(p:string)=>requirePath.posix.normalize(p),existsSync: (p: string) => entries.has(p),
    mkdirSync(p: string, opts: { mode: number }) {
      if (entries.has(p)) throw error('EEXIST');
      assert.ok(entries.has(requirePath.posix.dirname(p)), 'directories are created parent first');
      entries.set(p, { mode: 0o40000 | opts.mode, data: Buffer.alloc(0) });
    },
    readFileSync: (p: string) => Buffer.from(get(p).data),
    chmodSync: (p: string, mode: number) => { const e = get(p); e.mode = (e.mode & 0o170000) | mode; },
    copyFileSync(from: string, to: string) {
      if (entries.has(to)) throw error('EEXIST'); const e = get(from);
      entries.set(to, { ...e, data: Buffer.from(e.data) }); copied++;
    },
    writeFileSync(p: string, bytes: Buffer, opts: { mode: number; flag: string }) {
      assert.equal(opts.flag, 'wx'); if (entries.has(p)) throw error('EEXIST');
      entries.set(p, { mode: 0o100000 | opts.mode, data: Buffer.from(bytes) });
    },
    unlinkSync(p: string) { get(p); entries.delete(p); },
    rmdirSync(p: string) {
      get(p); if ([...entries.keys()].some(name => name.startsWith(p + '/'))) throw error('ENOTEMPTY'); entries.delete(p);
    },
    renameSync(from: string, to: string) {
      get(from);
      if (from.includes('/.staging-')) {
        bundleRenames++;
        if (options.race && !raced) { raced = true; move(from, to, true); throw error('EEXIST'); }
        if (entries.has(to)) throw error('ENOTEMPTY');
      }
      move(from, to);
    },
  };
  const config = { id: 'n', name: 'node', host: 'example', port: 22, username: 'root', execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: root, remote_node: '/usr/bin/node', private_key_file: null };
  if (options.windows) Object.assign(config, { remote_platform: 'windows', execution_user: undefined, remote_node: 'C:/Program Files/nodejs/node.exe' });
  const sftpFactory = () => Object.assign(new EventEmitter(), {
    lstat(p: string, cb: any) { queueMicrotask(() => { try { cb(null, stats(p)); } catch { cb({ code: 2 }); } }); },
    mkdir(p: string, a: any, cb: any) {
      if (entries.has(p)) { queueMicrotask(() => cb({ code: 4 })); return; }
      entries.set(p, { mode: 0o40000 | a.mode, data: Buffer.alloc(0) }); queueMicrotask(() => cb(null));
    },
    open(p: string, flag: string, a: any, cb: any) {
      assert.equal(flag, 'wx'); assert.equal(entries.has(p), false); uploads.push(p);
      assert.equal(a.mode,options.windows?0o600:0o644,'only the compressed public-source archive is readable by the execution user inside its private staging directory');
      entries.set(p, { mode: 0o100000 | a.mode, data: Buffer.alloc(0) }); queueMicrotask(() => cb(null, Buffer.from(p)));
    },
    fstat(h: Buffer, cb: any) { queueMicrotask(() => cb(null, stats(h.toString()))); },
    write(h: Buffer, b: Buffer, o: number, l: number, pos: number, cb: any) {
      const e = get(h.toString()), next = Buffer.alloc(Math.max(e.data.length, pos + l));
      e.data.copy(next); b.copy(next, pos, o, o + l); e.data = next;
      const done = () => { options.cancel?.abort(); cb(null); };
      if (options.pauseUpload) releaseUpload = done; else queueMicrotask(done);
    },
    close(h: Buffer, cb: any) {
      const e = get(h.toString()); archives.push(Buffer.from(e.data));
      if (options.corruptUpload) e.data = Buffer.from(e.data).fill(0);
      queueMicrotask(() => cb(null));
    },
    unlink(p: string, cb: any) { entries.delete(p); queueMicrotask(() => cb(null)); },
    rmdir(p: string, cb: any) { entries.delete(p); queueMicrotask(() => cb(null)); }, end() {closedSftp++;},
  });
  const nodes = {
    config: () => config, sftp: async () => sftpFactory(), client: () => ({ exec(command: string, cb: any) {
      commands.push(command);
      const stdinChunks: Buffer[] = [];
      const stream = new Duplex({
        read() {},
        write(chunk: Buffer, _enc, done) { stdinChunks.push(Buffer.from(chunk)); done(); },
      }) as any;
      stream.stderr = new PassThrough(); stream.close = () => {}; cb(null, stream);
      queueMicrotask(() => {
        try {
          if (!command.startsWith('chown ')) {
            let source: string, preparation: string | undefined;
            if (options.windows) {
              assert.ok(command.length < 8000, 'the encoded command fits a Windows cmd.exe command line');
              const match = /^powershell\.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(command);
              assert.ok(match, 'expected encoded PowerShell command');
              const decoded = Buffer.from(match[1], 'base64').toString('utf16le');
              assert.ok(decoded.includes("C:/Program Files/nodejs/node.exe"), 'expected remote_node');
              assert.ok(decoded.includes("'-e'") && decoded.includes("createHash(''sha256'')"), 'expected framed stdin bootstrap');
              assert.ok(decoded.includes('$LASTEXITCODE'), 'expected LASTEXITCODE propagation');
              const packet = Buffer.concat(stdinChunks);
              const expectedLen = /const len=(\d+),dig=''([a-f0-9]{64})''/.exec(decoded);
              assert.ok(expectedLen, 'expected length and SHA-256 framing metadata');
              assert.equal(packet.length, Number(expectedLen[1]), 'framed stdin length must match header');
              assert.equal(crypto.createHash('sha256').update(packet).digest('hex'), expectedLen[2], 'framed stdin digest must match header');
              const newline = packet.indexOf(10);
              assert.ok(newline > 0, 'framed stdin must carry newline-delimited JSON args');
              assert.deepEqual(JSON.parse(packet.subarray(0, newline).toString('utf8')), ['-']);
              source = packet.subarray(newline + 1).toString('utf8');
            } else {
              const outer = shellWords(command);
              if (outer[0] === '/bin/sh') {
                assert.equal(outer[1],'-c');assert.equal(outer[2],fixedAdminDirectoryScript);assert.equal(outer[4],fixedAdminDirectoryScript);
                assert.deepEqual(outer.slice(5,9),[root,'runtime-bundles','root','dev']);
                options.onOwnership?.();if(options.denyOwnership)throw error('EPERM');
                for(const [file,value] of entries)if(root.startsWith(file+'/')&&(value.mode&0o170000)===0o120000)throw error('EPERM');
                const parent=root+'/runtime-bundles';
                if(!entries.has(parent)){fakeFs.mkdirSync(parent,{mode:0o700});ownership.push([parent]);}
                const stat=stats(parent);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o7777)!==0o700)throw error('EPERM');
                assert.equal(outer.length,9,'administrator preparation runs independently of all configured Node programs');
                stream.emit('close',0);return;
              }
              const scripts:string[]=[];
              for(let i=1;i<outer.length-2;i++)if(outer[i]==='/bin/sh'&&outer[i+1]==='-c'){
                assert.deepEqual(outer.slice(i-4,i),['runuser','-u','dev','--']);
                const inner=shellWords(outer[i+2]);assert.deepEqual(inner.slice(0,2),['/usr/bin/node','-e']);scripts.push(inner[2]);
              }
              assert.ok(scripts.length===1||scripts.length===2);source=scripts.at(-1)!;if(scripts.length===2)preparation=scripts[0];
            }
            const context = {
              Buffer, process: { platform: options.windows?'win32':'linux', getuid:()=>1000,getgid:()=>1000, env: { SystemRoot: 'C:/Windows' } },
              require: (name: string) => name === 'fs' ? fakeFs : name === 'crypto' ? crypto : name === 'zlib' ? zlib : name === 'path' ? (options.windows ? requirePath : requirePath.posix) : name === 'child_process' ? { execFileSync: (exe: string, args: string[], opts: {stdio:string}) => {
                assert.equal(exe, 'chown'); assert.equal(opts.stdio, 'ignore');
                ownership.push(Array.from(args));
                options.onOwnership?.();
                if (options.denyOwnership) throw error('EPERM');
              }, spawnSync: (_exe: string, args: string[]) => {
                const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
                const encoded = /FromBase64String\('([^']+)'\)/.exec(script)?.[1];
                const raw = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : '';
                const denied = options.deniedAcl?.replaceAll('\\', '/').toLowerCase();
                if (raw.startsWith('[')) {
                  const targets = JSON.parse(raw) as string[];
                  const bits = targets.map(t => t.replaceAll('\\', '/').toLowerCase() === denied ? '0' : '1');
                  return { status: 0, stdout: bits.join(',') + '\n' };
                }
                return { status: raw.replaceAll('\\', '/').toLowerCase() === denied ? 1 : 0, stdout: '' };
              } } : assert.fail(name),
              console: { log: (value: string) => stream.emit('data', Buffer.from(value + '\n')) },
            };
            if (preparation) vm.runInNewContext(preparation, context, { timeout: 1000 });
            vm.runInNewContext(source, {...context}, { timeout: 1000 });
          }
          stream.emit('close', 0);
        } catch (e) { stream.stderr.emit('data', Buffer.from(String(e))); stream.emit('close', 1); }
      });
    } }),
  } as unknown as Nodes;
  const files = Object.fromEntries(RUNTIME_BUNDLE_FILES.map(n => [n, Buffer.from(('// ' + n + '\nconst reusable = "component";\n').repeat(100))]));
  const request = { nodes, files, nodeId: 'n', projectId: 'p', signal: new AbortController().signal };
  return { request, root, entries, commands, archives, uploads, ownership, files, bundleRenames: () => bundleRenames, copied: () => copied, closedSftp: () => closedSftp,
    releaseUpload: () => { assert.ok(releaseUpload); releaseUpload(); } };
}
const sha = (value: Buffer) => crypto.createHash('sha256').update(value).digest('hex');

test('first preparation compresses one archive, verifies actual remote scripts and publishes private files', async () => {
  const f = fixture(), progress: RuntimeBundleProgress[] = [];
  const r = await new RemoteRuntimeBundles().ensure({ ...f.request, onProgress: p => progress.push(p) });
  assert.equal(r.reused, false); assert.equal(f.uploads.length, 1); assert.equal(f.bundleRenames(), 1);
  const original = Buffer.concat(Object.keys(f.files).sort().map(n => f.files[n]));
  assert.deepEqual(zlib.brotliDecompressSync(f.archives[0]), original);
  assert.ok(f.archives[0].length < original.length / 4);
  assert.equal(f.entries.get(r.directory)!.mode & 0o777, 0o700);
  for (const [name, bytes] of Object.entries(f.files)) {
    assert.deepEqual(f.entries.get(r.directory + '/' + name)!.data, bytes);
    assert.equal(f.entries.get(r.directory + '/' + name)!.mode & 0o777, 0o600);
    assert.deepEqual(f.entries.get(f.root + '/runtime-bundles/.files/' + sha(bytes))!.data, bytes);
  }
  assert.deepEqual([...new Set(progress.map(p => p.stage))], ['checking', 'uploading', 'verifying']);
  assert.equal(progress.at(-1)!.transferred_bytes, f.archives[0].length);
  assert.ok(f.commands.filter(c => !c.startsWith('chown ')).every(c => c.includes('runuser')));
  assert.equal(f.commands.length, 4, 'cold installation uses verify, shared fixed administrator preparation, user preparation/seed, and publish; no privileged archive chown');
  assert.equal(f.ownership.length, 1, 'directory ownership is one bounded server-side operation');
});

test('Windows bundle upload publishes complete verified files and reuses them without chown', async () => {
  const f = fixture({ windows: true });
  const first = await new RemoteRuntimeBundles().ensure(f.request);
  assert.equal(first.reused, false);
  assert.equal(f.uploads.length, 1);
  for (const [name, bytes] of Object.entries(f.files)) assert.deepEqual(f.entries.get(first.directory + '/' + name)?.data, bytes);
  const second = await new RemoteRuntimeBundles().ensure(f.request);
  assert.deepEqual(second, { directory: first.directory, reused: true });
  assert.equal(f.uploads.length, 1);
  assert.ok(f.commands.every(command => command.startsWith('powershell.exe ')));
});

test('Windows bundle fails closed before upload when root ACL is not private', async () => {
  const f = fixture({ windows: true, deniedAcl: 'C:/Users/Test 用户/crossnode' });
  await assert.rejects(new RemoteRuntimeBundles().ensure(f.request), { code: 'REMOTE_STEP_FAILED' });
  assert.equal(f.uploads.length, 0);
  assert.equal(f.bundleRenames(), 0);
});

test('Windows bundle refuses an unsafe cache parent before uploading content', async () => {
  const f = fixture({ windows: true, deniedAcl: 'C:/Users/Test 用户/crossnode/runtime-bundles' });
  await assert.rejects(new RemoteRuntimeBundles().ensure(f.request), { code: 'REMOTE_STEP_FAILED' });
  assert.equal(f.uploads.length, 0);
  assert.equal(f.bundleRenames(), 0);
});

test('different cold bundles can concurrently create the shared cache and publish verified code', async () => {
  const f = fixture();
  const single = {'crossnode-session.mjs':Buffer.from('// single runner'), 'crossnode-mcp.mjs':f.files['crossnode-mcp.mjs']};
  const [persistent, oneShot] = await Promise.all([
    new RemoteRuntimeBundles().ensure(f.request),
    new RemoteRuntimeBundles().ensure({...f.request,files:single}),
  ]);
  assert.notEqual(persistent.directory,oneShot.directory);
  for (const [name,bytes] of Object.entries(f.files)) assert.deepEqual(f.entries.get(persistent.directory+'/'+name)!.data,bytes);
  for (const [name,bytes] of Object.entries(single)) assert.deepEqual(f.entries.get(oneShot.directory+'/'+name)!.data,bytes);
  assert.equal(f.ownership.length, 1,'the shared parent is prepared once, never re-owned for another upload');
  assert.deepEqual(f.ownership,[[f.root+'/runtime-bundles']]);
  assert.equal(f.commands.filter(command=>shellWords(command)[0]==='/bin/sh').length,1,'different bundle preparations join one administrator operation');
});

test('Linux preparation rejects symbolic-link ancestors and ownership failure before seeding or upload', async () => {
  for (const denied of ['symlink', 'owner'] as const) {
    const f = fixture({denyOwnership:denied==='owner'});
    if (denied === 'symlink') f.entries.set(f.root+'/runtime-bundles', {mode:0o120777,data:Buffer.from('/foreign')});
    await assert.rejects(new RemoteRuntimeBundles().ensure(f.request), {code:'REMOTE_STEP_FAILED'});
    assert.equal(f.uploads.length,0);
    assert.equal(f.copied(),0);
    assert.equal(f.bundleRenames(),0);
  }
});

for (const failPreparation of [false,true]) test('Linux metadata preparation overlaps the upload handshake and accounts for its late resource: '+failPreparation, async () => {
  const deferred = () => {let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return{promise,resolve};};
  const entered = deferred(), opened = deferred();
  const f = fixture({denyOwnership:failPreparation,onOwnership:()=>entered.resolve()});
  const original = f.request.nodes.sftp.bind(f.request.nodes);
  f.request.nodes.sftp = async (...args: Parameters<Nodes['sftp']>) => {await opened.promise;return original(...args);};
  let finished = false;
  const pending = new RemoteRuntimeBundles().ensure(f.request);
  const checked = failPreparation ? assert.rejects(pending,{code:'REMOTE_STEP_FAILED'}) : pending;
  void pending.then(()=>{finished=true;},()=>{finished=true;});
  await entered.promise;
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(finished,false,'failed preparation also waits for the independent SFTP acquisition');
  assert.equal(f.uploads.length,0);
  opened.resolve();await checked;
  assert.equal(f.closedSftp(),1,'the acquired channel is closed on both success and failure');
  assert.equal(f.bundleRenames(),failPreparation?0:1);
});

test('a failed parallel SFTP acquisition removes only its confirmed idle staging and preserves the original error', async () => {
  const f = fixture();
  for (const name of RUNTIME_BUNDLE_FILES.slice(0,2)) f.entries.set(f.root+'/'+name,{mode:0o100600,data:Buffer.from(f.files[name])});
  const shared=f.root+'/runtime-bundles/.files';
  const failure=Object.assign(new Error('Synthetic upload handshake failed'),{code:'SSH_CHANNEL_FAILED'});
  let opens=0;f.request.nodes.sftp=async()=>{opens++;throw failure;};
  await assert.rejects(new RemoteRuntimeBundles().ensure(f.request),error=>error===failure);
  assert.equal(opens,1,'cleanup does not reopen the failed SFTP channel');
  assert.equal(f.copied(),2,'seed actually wrote files before the parallel failure settled');
  assert.equal([...f.entries.keys()].some(name=>name.includes('/.staging-')),false);
  assert.equal(f.entries.has(shared),true);
  for(const name of RUNTIME_BUNDLE_FILES.slice(0,2))assert.deepEqual(f.entries.get(f.root+'/'+name)?.data,f.files[name]);
  assert.equal(f.uploads.length,0);assert.equal(f.bundleRenames(),0);
});

test('staging cleanup rejects links, changed ownership and hardlinks before deleting any file', () => {
  const stage='/owned/runtime-bundles/.staging-1234-abcd',names=['crossnode-mcp.mjs','crossnode-session.mjs'];
  for(const risk of ['ancestor-link','stage-link','owner','file-link','hardlink']) {
    const deleted:string[]=[];
    const fs={lstatSync:(p:string)=>{
      const file=names.some(name=>p===stage+'/'+name);
      const link=(risk==='ancestor-link'&&p==='/owned/runtime-bundles')||(risk==='stage-link'&&p===stage)||(risk==='file-link'&&p===stage+'/'+names[1]);
      return{mode:file?0o100600:0o40700,uid:risk==='owner'&&p===stage?2000:1000,nlink:risk==='hardlink'&&file?2:1,
        isDirectory:()=>!file&&!link,isFile:()=>file&&!link,isSymbolicLink:()=>link};
    },unlinkSync:(p:string)=>deleted.push(p),rmdirSync:(p:string)=>deleted.push(p)};
    assert.throws(()=>vm.runInNewContext(linuxBundleStagingCleanupScript(stage,names),{
      require:(n:string)=>n==='fs'?fs:requirePath.posix,process:{getuid:()=>1000},
    }),/Unsafe staging cleanup/);
    assert.deepEqual(deleted,[],risk);
  }
});

test('private legacy cache directories retain UID-owned group-zero metadata while preparing a new bundle',async()=>{
  const f=fixture(),parent=f.root+'/runtime-bundles',assets=parent+'/.files';
  f.entries.set(parent,{mode:0o40700,gid:0,data:Buffer.alloc(0)});f.entries.set(assets,{mode:0o40700,gid:0,data:Buffer.alloc(0)});
  const result=await new RemoteRuntimeBundles().ensure(f.request);assert.equal(result.reused,false);
  for(const directory of [parent,assets]){assert.equal(f.entries.get(directory)!.gid,0);assert.equal(f.entries.get(directory)!.mode,0o40700);}
  assert.equal(f.ownership.length,0,'preparing a new staging directory never re-owns existing private parents');
});

test('same bundle after restart performs one integrity check and no upload', async () => {
  const f = fixture(), first = await new RemoteRuntimeBundles().ensure(f.request), before = f.commands.length;
  const next = await new RemoteRuntimeBundles().ensure(f.request);
  assert.deepEqual(next, { directory: first.directory, reused: true });
  assert.equal(f.commands.length - before, 1); assert.equal(f.uploads.length, 1);
  assert.match(f.commands.at(-1)!, /lstatSync/); assert.match(f.commands.at(-1)!, /sha256/);
});

test('an authenticated controller verifies every new preparation without opening another SSH command',async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles(),first=await cache.ensure(f.request);
  const before=f.commands.length;let checks=0;
  const verifyAvailable=async(request:{roots:string[];hashes:Record<string,string>;sizes:Record<string,number>})=>{
    checks++;assert.ok(request.roots.includes(first.directory));
    for(const [name,bytes] of Object.entries(f.files)){
      assert.equal(request.hashes[name],sha(bytes));assert.equal(request.sizes[name],bytes.length);
    }
    return{directory:first.directory};
  };
  for(let i=0;i<2;i++)assert.deepEqual(await cache.ensure({...f.request,verifyAvailable}),{directory:first.directory,reused:true});
  assert.equal(checks,2,'integrity is freshly checked, not bypassed by a time-based cache');
  assert.equal(f.commands.length,before);assert.equal(f.uploads.length,1);
});

test('a definitive controller cache miss repairs directly without a second SSH locate check',async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles(),first=await cache.ensure(f.request);
  f.entries.get(first.directory+'/crossnode-mcp.mjs')!.data=Buffer.from('damaged');
  const before=f.commands.length;let checks=0;
  const repaired=await cache.ensure({...f.request,verifyAvailable:async request=>({directory:++checks===1?null:request.roots[0]})});
  assert.match(repaired.directory,/-repair-/);assert.equal(f.uploads.length,1);
  assert.equal(checks,2,'repair is independently checked at the same strength before use');
  assert.ok(f.commands.slice(before).every(command=>!command.includes('let directory=null;for(const root of roots)')));
  assert.deepEqual(f.entries.get(repaired.directory+'/crossnode-mcp.mjs')!.data,f.files['crossnode-mcp.mjs']);
});

test('a stronger controller ownership rejection cannot be overridden by the legacy finalizer matching the same bytes',async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles(),first=await cache.ensure(f.request);
  // A foreign owner can leave otherwise identical executable bytes. The old
  // finalizer only checks mode/hash, so its match cannot overrule this miss.
  let checks=0;
  const repaired=await cache.ensure({...f.request,verifyAvailable:async request=>({directory:++checks===1?null:request.roots[0]})});
  assert.notEqual(repaired.directory,first.directory);assert.match(repaired.directory,/-repair-/);
  assert.equal(repaired.reused,false);assert.equal(f.uploads.length,1);
  for(const [name,bytes] of Object.entries(f.files)){
    assert.deepEqual(f.entries.get(first.directory+'/'+name)!.data,bytes,'the rejected directory is preserved for existing workers');
    assert.deepEqual(f.entries.get(repaired.directory+'/'+name)!.data,bytes);
  }
});

for(const unavailable of [false,true])test('a definitive controller rejection cannot downgrade after repair: '+(unavailable?'connection lost':'unsafe ancestor remains'),async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles();await cache.ensure(f.request);let checks=0;
  await assert.rejects(cache.ensure({...f.request,verifyAvailable:async()=>++checks>1&&unavailable?undefined:{directory:null}}),/could not be confirmed by the authenticated controller/);
  assert.equal(checks,2);assert.equal(f.uploads.length,1);
});

test('an unavailable controller preserves normal verification and an out-of-scope reply is rejected',async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles(),first=await cache.ensure(f.request);
  const before=f.commands.length;
  assert.deepEqual(await cache.ensure({...f.request,verifyAvailable:async()=>undefined}),{directory:first.directory,reused:true});
  assert.equal(f.commands.length,before+1);
  await assert.rejects(cache.ensure({...f.request,verifyAvailable:async()=>({directory:'/unrelated/code'})}),/Invalid remote runtime verification directory/);
  assert.equal(f.commands.length,before+1,'a bad controller reply is not accepted or masked by another verifier');
});

test('shared component verification survives cancellation of just one new conversation',async()=>{
  const f=fixture(),cache=new RemoteRuntimeBundles(),first=await cache.ensure(f.request);
  let release!:(value:{directory:string})=>void;let calls=0;
  const verifyAvailable=async()=>{calls++;return new Promise<{directory:string}>(resolve=>release=resolve);};
  const abort=new AbortController();
  const cancelled=assert.rejects(cache.ensure({...f.request,signal:abort.signal,verifyAvailable}));
  const other=cache.ensure({...f.request,verifyAvailable});
  await Promise.resolve();abort.abort();release({directory:first.directory});
  await cancelled;assert.deepEqual(await other,{directory:first.directory,reused:true});assert.equal(calls,1);
});

test('legacy three-component cache remains reusable and upgrades upload only added controller and metadata files', async () => {
  const f = fixture(), control = 'crossnode-control-service.mjs';
  const added = [control, 'crossnode-claude-metadata.mjs'];
  const legacyFiles = Object.fromEntries(Object.entries(f.files).filter(([name]) => !added.includes(name)));
  assert.equal(Object.keys(legacyFiles).length, 3);
  const legacy = await new RemoteRuntimeBundles().ensure({ ...f.request, files: legacyFiles });
  assert.deepEqual(await new RemoteRuntimeBundles().ensure({ ...f.request, files: legacyFiles }), { directory: legacy.directory, reused: true });
  const progress: RuntimeBundleProgress[] = [];
  const updated = await new RemoteRuntimeBundles().ensure({ ...f.request, onProgress: value => progress.push(value) });
  assert.notEqual(updated.directory, legacy.directory);
  assert.deepEqual(zlib.brotliDecompressSync(f.archives[1]), Buffer.concat(added.sort().map(name=>f.files[name])));
  assert.equal(progress.at(-1)!.reused_files, 3);
  assert.equal(f.entries.has(legacy.directory + '/' + control), false, 'updating never adds control code to an old published directory');
  assert.equal(f.entries.has(legacy.directory + '/crossnode-claude-metadata.mjs'), false);
  for (const [name, bytes] of Object.entries(legacyFiles)) assert.deepEqual(f.entries.get(legacy.directory + '/' + name)!.data, bytes);
});

test('an incomplete new component set is not silently treated as a legacy bundle', async () => {
  const f = fixture();
  const incomplete = Object.fromEntries(Object.entries(f.files).filter(([name]) => name !== 'crossnode-claude-fork.mjs'));
  await assert.rejects(new RemoteRuntimeBundles().ensure({ ...f.request, files: incomplete }), /Unexpected runtime bundle files/);
  assert.equal(f.commands.length, 0);
  assert.equal(f.uploads.length, 0);
});

test('one changed file uploads only its compressed bytes and reuses the other files across restart', async () => {
  const f = fixture(); await new RemoteRuntimeBundles().ensure(f.request);
  const changed = Buffer.from('changed runtime implementation\n'.repeat(200));
  const progress: RuntimeBundleProgress[] = [];
  const r = await new RemoteRuntimeBundles().ensure({ ...f.request, files: { ...f.files, 'crossnode-mcp.mjs': changed }, onProgress: p => progress.push(p) });
  assert.equal(r.reused, false); assert.equal(f.uploads.length, 2);
  assert.deepEqual(zlib.brotliDecompressSync(f.archives[1]), changed);
  assert.equal(progress.at(-1)!.reused_files, RUNTIME_BUNDLE_FILES.length - 1);
  for (const name of RUNTIME_BUNDLE_FILES) assert.deepEqual(f.entries.get(r.directory + '/' + name)!.data, name === 'crossnode-mcp.mjs' ? changed : f.files[name]);
});

test('original onboarding files seed matching files without an existing content cache', async () => {
  const f = fixture();
  for (const name of RUNTIME_BUNDLE_FILES.slice(0, 2)) f.entries.set(f.root + '/' + name, { mode: 0o100600, data: f.files[name] });
  const progress: RuntimeBundleProgress[] = [];
  await new RemoteRuntimeBundles().ensure({ ...f.request, onProgress: p => progress.push(p) });
  assert.deepEqual(zlib.brotliDecompressSync(f.archives[0]), Buffer.concat(RUNTIME_BUNDLE_FILES.slice(2).toSorted().map(name => f.files[name])));
  assert.equal(progress.at(-1)!.reused_files, 2);
});

test('damaged bundle is repaired from verified content without any new upload', async () => {
  const f = fixture(), cache = new RemoteRuntimeBundles(), first = await cache.ensure(f.request);
  const name = RUNTIME_BUNDLE_FILES[0]; f.entries.get(first.directory + '/' + name)!.data = Buffer.from('corrupt');
  const next = await cache.ensure(f.request);
  assert.match(next.directory, /-repair-/); assert.equal(f.uploads.length, 1);
  assert.deepEqual(f.entries.get(next.directory + '/' + name)!.data, f.files[name]);
  assert.deepEqual(f.entries.get(first.directory + '/' + name)!.data, Buffer.from('corrupt'), 'published history is never overwritten');
});

test('damaged or symlink content cache never runs; a newly verified copy atomically repairs it', async () => {
  for (const mode of [0o100600, 0o120777]) {
    const f = fixture(); await new RemoteRuntimeBundles().ensure(f.request);
    const name = RUNTIME_BUNDLE_FILES[0], blob = f.root + '/runtime-bundles/.files/' + sha(f.files[name]);
    f.entries.set(blob, { mode, data: Buffer.from('corrupt') });
    const changed = Buffer.from('new bridge');
    await new RemoteRuntimeBundles().ensure({ ...f.request, files: { ...f.files, 'crossnode-mcp.mjs': changed } });
    assert.deepEqual(zlib.brotliDecompressSync(f.archives[1]), Buffer.concat(Object.keys(f.files).sort().filter(n => n === name || n === 'crossnode-mcp.mjs').map(n => n === name ? f.files[n] : changed)));
    assert.deepEqual(f.entries.get(blob)!.data, f.files[name]); assert.equal(f.entries.get(blob)!.mode, 0o100600);
  }
});

test('corrupt compressed transport cannot publish a partial or unchecked bundle', async () => {
  const f = fixture({ corruptUpload: true });
  await assert.rejects(new RemoteRuntimeBundles().ensure(f.request), { code: 'REMOTE_STEP_FAILED' });
  assert.equal(f.bundleRenames(), 0);
  assert.equal([...f.entries.keys()].some(p => p.includes('.staging-')), false);
  assert.equal([...f.entries.keys()].some(p => /\.files\/[a-f0-9]{64}$/.test(p)), false);
});

test('a racing publisher is verified and reused without overwriting published code', async () => {
  const f = fixture({ race: true }); const result = await new RemoteRuntimeBundles().ensure(f.request);
  assert.equal(result.reused, true); assert.equal(f.bundleRenames(), 1);
  assert.equal([...f.entries.keys()].some(p => p.includes('.staging-')), false);
});

test('cancellation during upload never publishes code', async () => {
  const abort = new AbortController(), f = fixture({ cancel: abort });
  await assert.rejects(new RemoteRuntimeBundles().ensure({ ...f.request, signal: abort.signal }));
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(f.bundleRenames(), 0);
});

test('shared transfer gives late subscribers current progress and cancellation detaches only that listener', async () => {
  const f = fixture({ pauseUpload: true }), cache = new RemoteRuntimeBundles(), abort = new AbortController();
  const one: RuntimeBundleProgress[] = [], two: RuntimeBundleProgress[] = [];
  const first = cache.ensure({ ...f.request, signal: abort.signal, onProgress: p => one.push(p) });
  const rejected = assert.rejects(first);
  while (!f.uploads.length) await new Promise(resolve => setTimeout(resolve, 1));
  const second = cache.ensure({ ...f.request, onProgress: p => two.push(p) });
  assert.equal(two[0].stage, 'uploading'); assert.equal(two[0].transferred_bytes, 0);
  abort.abort(); const count = one.length; f.releaseUpload();
  await rejected; assert.equal((await second).reused, false); assert.equal(one.length, count);
  assert.equal(two.at(-1)!.stage, 'verifying'); assert.equal(f.uploads.length, 1);
});

test('single runners share verified per-file cache while invalid filenames fail before any remote command', async () => {
  const f = fixture();
  for (const runner of ['crossnode-session.mjs', 'crossnode-codex-session.mjs', 'crossnode-dsh-session.mjs']) {
    const files = { [runner]: Buffer.from(runner), 'crossnode-mcp.mjs': f.files['crossnode-mcp.mjs'] };
    const first = await new RemoteRuntimeBundles().ensure({ ...f.request, files });
    const again = await new RemoteRuntimeBundles().ensure({ ...f.request, files });
    assert.equal(first.reused, false); assert.deepEqual(again, { ...first, reused: true });
    if (runner !== 'crossnode-session.mjs') assert.deepEqual(zlib.brotliDecompressSync(f.archives.at(-1)!), Buffer.from(runner));
  }
  const commands = f.commands.length;
  await assert.rejects(new RemoteRuntimeBundles().ensure({ ...f.request, files: { '../escape': Buffer.from('bad') } }));
  assert.equal(f.commands.length, commands);
});
