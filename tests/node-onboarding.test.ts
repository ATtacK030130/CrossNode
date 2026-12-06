import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import ssh2 from 'ssh2';
import type { Connection, SFTPWrapper } from 'ssh2';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { NodeOnboarding, privateNodeSupport } from '../packages/coordinator/src/node-onboarding.ts';
import {
  knownHostFingerprints,
  knownHostRevoked,
} from '../packages/coordinator/src/ssh-host-identity.ts';
import { parseRemoteInspection } from '../packages/coordinator/src/onboarding-remote.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import { nodeChildEnvironment } from '../packages/agent-host/src/runtime-settings.ts';
import {
  downloadPortableNode,
  extractPortableNode,
} from '../packages/coordinator/src/portable-node.ts';
import { gzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import * as crypto from 'node:crypto';
import { cnsRuntimeInspectionProgram } from '../packages/coordinator/src/onboarding-cns-runtime.ts';
import { RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/runtime-bundle-files.ts';
import {cnsInstallationPath,type CnsInstallationManifest} from '../packages/coordinator/src/cns-installation-manifest.ts';

const status = ssh2.utils.sftp.STATUS_CODE;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function syntheticNode(architecture: 'x64' | 'arm64' = 'x64') {
  const bytes = Buffer.alloc(96);
  bytes.set([127, 69, 76, 70, 2, 1]);
  bytes.writeUInt16LE(architecture === 'x64' ? 62 : 183, 18);
  return bytes;
}
function nodeArchive(
  architecture: 'x64' | 'arm64',
  name = 'node-v24.22.1-linux-' + architecture + '/bin/node',
  kind = 48,
) {
  const bytes = syntheticNode(architecture),
    header = Buffer.alloc(512);
  header.write(name, 0, 'ascii');
  header.write('0000700\0', 100, 'ascii');
  header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  header.fill(32, 148, 156);
  header[156] = kind;
  header.write('ustar\0', 257, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return gzipSync(
    Buffer.concat([header, bytes, Buffer.alloc(512 - bytes.length), Buffer.alloc(1024)]),
  );
}
const files = {
  'crossnode-mcp.mjs': Buffer.from('SYNTHETIC_MCP_BUNDLE'),
  'crossnode-session.mjs': Buffer.from('SYNTHETIC_SESSION_BUNDLE'),
};
const bundle = {
  files,
  hash: hash(canonical(Object.entries(files).map(([name, bytes]) => [name, sha(bytes)]))),
};
async function until(read: () => ReturnType<NodeOnboarding['get']>, states: string[]) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const record = read();
    if (states.includes(record.state)) return record;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Onboarding did not reach expected state');
}
type Entry = { mode: number; uid: number; gid: number; data: Buffer };
async function fixture(
  t: TestContext,
  options: {
    node?: boolean;
    root_login?: boolean;
    user_accounts?:string;
    execution_user_state?: 'missing' | 'ready' | 'unsafe';
    agent?: boolean;
    legacy?: boolean;
    incomplete?: boolean;
    symlink?: boolean;
    bad_node?: boolean;
    hold_download?: boolean;
    fail_download_once?: boolean;
    direct_download?: boolean;
    hash_tool?: boolean;
    component_bytes?: number;
    on_write?: (acknowledge: () => void) => void;
    fail_runtime_readiness?: boolean;
    prepareRuntime?: NonNullable<ConstructorParameters<typeof NodeOnboarding>[2]>['prepareRuntime'];
  } = {},
) {
  const db = new DatabaseSync(':memory:'),
    nodes = new Nodes(db);
  const directories = ['/', '/home', '/home/fixture', '/home/dev', '/root', '/opt'];
  const entries = new Map<string, Entry>(
    directories.map((path) => [
      path,
      { mode: 0o040755, uid: 1000, gid: 1000, data: Buffer.alloc(0) },
    ]),
  );
  const root = '/home/fixture/.local/share/crossnode';
  let executionUserExists = options.execution_user_state === 'ready';
  let lastExecutionUser=options.root_login?'crossnode':'fixture';
  if (options.legacy || options.incomplete || options.symlink) {
    for (const d of ['/home/fixture/.local', '/home/fixture/.local/share', root])
      entries.set(d, { mode: 0o040700, uid: 1000, gid: 1000, data: Buffer.alloc(0) });
  }
  if (options.legacy)
    entries.set(root + '/crossnode-mcp.mjs', {
      mode: 0o100600,
      uid: 1000,
      gid: 1000,
      data: Buffer.from('DO_NOT_OVERWRITE_LEGACY'),
    });
  if (options.incomplete)
    entries.set(root + '/.crossnode-runtime.json', {
      mode: 0o100600,
      uid: 1000,
      gid: 1000,
      data: Buffer.from('broken partial installation'),
    });
  if (options.symlink)
    entries.set(root, { mode: 0o120777, uid: 1000, gid: 1000, data: Buffer.from('/outside') });
  const commands: string[] = [],
    connections = new Set<Connection>(),
    failures: unknown[] = [];
  let authentications = 0,
    downloads = 0,
    writes = 0,
    remoteHashes = 0,
    binaryReadBytes = 0,
    componentReadBytes = 0;
  let continueDownload: (() => void) | undefined;
  const keys = {
      private: generateKeyPairSync('rsa', { modulusLength: 2048 })
        .privateKey.export({ format: 'pem', type: 'pkcs1' })
        .toString(),
    },
    key = ssh2.utils.parseKey(keys.private);
  if (key instanceof Error) throw key;
  const keyBytes = (Array.isArray(key) ? key[0] : key).getPublicSSH();
  const fingerprint =
    'SHA256:' + createHash('sha256').update(keyBytes).digest('base64').replace(/=+$/, '');
  const manager = new NodeOnboarding(db, nodes, {
    ...(options.prepareRuntime ? { prepareRuntime: options.prepareRuntime } : {}),
    ...(options.fail_runtime_readiness?{prepareRuntime:async()=>{throw Object.assign(Error('Synthetic controller handshake rejection'),{code:'CONTROL_VERSION_MISMATCH'});}}:{}),
    bundle: async () => options.component_bytes ? {
      files: { ...files, 'crossnode-claude-fork.mjs': Buffer.alloc(options.component_bytes, 32) },
      hash: hash(canonical({ base: bundle.hash, bytes: options.component_bytes })),
    } : bundle,
    ...(options.direct_download ? {} : { download: async (architecture: 'x64' | 'arm64') => {
      downloads++;
      if (options.hold_download)
        await new Promise<void>((resolve) => {
          continueDownload = resolve;
        });
      if (options.fail_download_once && downloads === 1)
        throw Object.assign(new Error('Synthetic download interruption'), {
          code: 'NODE_DOWNLOAD_FAILED',
        });
      const bytes = Buffer.from('SYNTHETIC_PRIVATE_NODE_ARCHIVE');
      return {
        architecture,
        version: 'v24.22.1',
        filename: 'node-v24.22.1-linux-' + architecture + '.tar.gz',
        source: 'https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-' + architecture + '.tar.gz',
        sha256: sha(bytes),
        bytes,
        node_bytes: syntheticNode(architecture),
      };
    } }),
  });
  const server = new ssh2.Server({ hostKeys: [keys.private] }, (connection) => {
    connections.add(connection);
    connection.on('error', () => {});
    connection.once('close', () => connections.delete(connection));
    connection.on('authentication', (context) => {
      if (
        context.method === 'password' &&
        context.username === (options.root_login ? 'root' : 'fixture') &&
        context.password === 'SYNTHETIC_ONBOARDING_PASSWORD'
      ) {
        authentications++;
        context.accept();
      } else context.reject();
    });
    connection.on('ready', () =>
      connection.on('session', (accept) => {
        const session = accept();
        session.on('exec', (accept, reject, info) => {
          const command = info.command;
          commands.push(command);
          const stream = accept();
          const done = (text = '', exit = 0) => {
            if (text) stream.write(text);
            stream.exit(exit);
            stream.end();
          };
          if(command.includes('# crossnode-onboarding-cns-runtime')) {
            const input=JSON.parse(command.match(/const input=(\{[^\n]+?\}),names=/)![1]);
            assert.equal(command.match(/runuser -u '([^']+)'/)?.[1]??'fixture',input.user);
            assert.ok(command.includes('safe_path "$resolved_node"')&&command.indexOf('safe_path "$resolved_node"')<command.indexOf('exec "$node"'),'validate the Node before executing it');
            const pathSafe=(path:string)=>{for(let current=path;current!=='/';current=current.slice(0,current.lastIndexOf('/'))||'/'){
              const entry=entries.get(current);if(!entry||(entry.mode&0o170000)===0o120000||(entry.mode&0o022)||![0,1000].includes(entry.uid))return false;
            }return true;};
            if(!pathSafe(input.node)||!pathSafe(input.base)||input.manifest&&sha(entries.get(input.node)!.data)!==input.manifest.node_sha256){done(JSON.stringify({status:'unsafe'}));return;}
            const mockFs={
              lstatSync:(name:string)=>{const entry=entries.get(name);if(!entry)throw Error('missing');return {...entry,size:entry.data.length,
                isDirectory:()=>(entry.mode&0o170000)===0o040000,isFile:()=>(entry.mode&0o170000)===0o100000,isSymbolicLink:()=>(entry.mode&0o170000)===0o120000};},
              existsSync:(name:string)=>entries.has(name),
              readdirSync:(name:string)=>[...entries.keys()].filter(path=>path.startsWith(name+'/')&&!path.slice(name.length+1).includes('/')).map(path=>path.slice(name.length+1)),
              readFileSync:(name:string)=>{const entry=entries.get(name);if(!entry)throw Error('missing');return entry.data;},
            };
            runInNewContext(cnsRuntimeInspectionProgram(input),{Buffer,require:(name:string)=>name==='fs'?mockFs:name==='crypto'?crypto:{userInfo:()=>({username:input.user,homedir:input.home})},
              process:{platform:'linux',getuid:()=>1000,env:{HOME:input.home},version:'v24.22.1'},console:{log:done}});
          } else if(command.includes('# crossnode-execution-users')) {
            done(options.user_accounts??'uid_min\t1000\nuser\troot\t0\t/root\t/bin/bash\nuser\tdev\t1000\t/home/dev\t/bin/bash\nuser\tdaemon\t1\t/usr/sbin\t/usr/sbin/nologin\nuser\tfixture\t1001\t/home/fixture\t/bin/sh\n');
          } else if(command.includes('# crossnode-execution-user')) {
            if(options.execution_user_state==='unsafe') {done('',1);return;}
            if(command.includes('useradd --')) {
              executionUserExists=true;
              entries.set('/home/crossnode',{mode:0o040700,uid:1000,gid:1000,data:Buffer.alloc(0)});
            }
            done(executionUserExists?'CROSSNODE_USER_READY\n':'CROSSNODE_USER_MISSING\n');
          } else if(command.includes('const input=')&&command.includes('crossnode-runtime-layout')){
            const input=JSON.parse(command.match(/const input=(\{[^\n]+?\});/)![1]);
            const user=lastExecutionUser;
            assert.equal(input.user,user);assert.equal(input.directory,input.base+'/runtime-'+user);
            const existing=entries.get(input.directory);
            if(existing&&(existing.uid!==1000||existing.gid!==1000||(existing.mode&0o7777)!==0o700)){
              done(JSON.stringify({ok:false,code:'RUNTIME_LAYOUT_OWNER_MISMATCH'}));return;
            }
            if(!existing)entries.set(input.directory,{mode:0o040700,uid:1000,gid:1000,data:Buffer.alloc(0)});
            done(JSON.stringify({ok:true,directory:input.directory,user,uid:1000,gid:1000,home:'/home/'+user}));
          } else if (command.includes('latest-v24.x/SHASUMS256.txt')) {
            done(sha(nodeArchive('x64'))+'  node-v24.22.1-linux-x64.tar.gz\n');
          } else if (command.includes('curl --fail') && command.includes('.tar.gz')) done('downloaded');
          else if (command.includes('sha256sum -c')) done('verified');
          else if (command.includes('ln --') && command.includes('.node-extracted-')) {
            const bin = [...entries.keys()].find(name => name.endsWith('/node/bin') && command.includes(name));
            assert.ok(bin); const bytes=syntheticNode();
            entries.set(bin+'/node',{mode:0o100700,uid:1000,gid:1000,data:bytes});
            done(sha(bytes)+'  '+bin+'/node\n');
          } else if(command.includes('rm -f --') && command.includes('.node-download-')) done();
          else if (command.includes('uname -s')) {
            if(options.root_login) {
              const user=command.match(/runuser -u '([^']+)'/)?.[1]??'root';lastExecutionUser=user;
              done('platform\tLinux\narchitecture\tx86_64\nuser\t'+user+'\nhome\t'+(user==='root'?'/root':'/home/'+user)+'\nlibc\tglibc 2.35\nexecutable:claude\t'+(user==='root'?'/root/.local/bin/claude':'/home/'+user+'/.local/bin/claude')+'\n');return;
            }
            done(
              'platform\tLinux\narchitecture\tx86_64\nuser\tfixture\nhome\t/home/fixture\nlibc\tglibc 2.35\nexecutable:tar\t/usr/bin/tar\nexecutable:gzip\t/usr/bin/gzip\n' +
                (options.node === false ? '' : 'executable:node\t/usr/bin/node\n') +
                (options.agent === false
                  ? ''
                  : 'executable:claude\t/home/fixture/.local/bin/claude\n'),
            );
          } else if (command.includes('command -v sha256sum')) {
            if (options.hash_tool === false) { done('CROSSNODE_SHA256_UNAVAILABLE\n'); return; }
            const filename = [...entries.keys()].filter(name => command.includes(name) &&
              (entries.get(name)!.mode & 0o170000) === 0o100000).sort((a,b) => b.length-a.length)[0];
            assert.ok(filename, 'hash command names an uploaded regular file');
            remoteHashes++;
            done(sha(entries.get(filename)!.data) + '  ' + filename + '\n');
          } else if (command.includes('--version'))
            done(
              command.includes('/node/bin/node')
                ? 'v24.22.1\n'
                : options.bad_node
                  ? 'not a Node version\n'
                  : 'v24.19.0\n',
            );
          else if (command.includes('--check')) done();
          else if (command.startsWith('chown -- ')) {
            const parts = [...command.matchAll(/'([^']*)'/g)].map((m) => m[1]);
            assert.equal(parts[0], lastExecutionUser);
            const entry = entries.get(parts[1]);
            if (!entry) {
              done('', 1);
              return;
            }
            entry.uid = 1000;
            entry.mode = (entry.mode & 0o170000) | parseInt(command.match(/chmod ([0-7]+)/)![1], 8);
            done();
          } else if (command.includes('--strip-components=2')) {
            const target = [...entries.keys()].find((p) => p.endsWith('/node/bin'));
            assert.ok(target);
            assert.ok(command.includes('node-v24.22.1-linux-x64/bin/node'));
            entries.set(target + '/node', {
              mode: 0o100755,
              uid: 1000,
              gid: 1000,
              data: Buffer.from('SYNTHETIC_NODE_BINARY'),
            });
            done();
          } else if (command.includes('version:process.version'))
            done(JSON.stringify({ version: 'v24.22.1', platform: 'linux', arch: 'x64' }));
          else {
            failures.push(new Error('Unexpected onboarding command'));
            done('', 1);
          }
        });
        session.on('sftp', (accept) => {
          const sftp = accept() as unknown as SFTPWrapper;
          const handles = new Map<number, string>();
          const directoryReads = new Set<number>();
          let next = 1;
          sftp.on('OPENDIR', (req: number, path: string) => {
            if (!entries.has(path)) {
              sftp.status(req, status.NO_SUCH_FILE);
              return;
            }
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(next);
            handles.set(next++, 'dir:' + path);
            sftp.handle(req, handle);
          });
          sftp.on('READDIR', (req: number, handle: Buffer) => {
            const key = handle.readUInt32BE();
            if (directoryReads.has(key)) {
              sftp.status(req, status.EOF);
              return;
            }
            directoryReads.add(key);
            const root = handles.get(key)!.slice(4);
            const values = [...entries]
              .filter(
                ([path]) =>
                  path.startsWith(root + '/') && !path.slice(root.length + 1).includes('/'),
              )
              .map(([path, entry]) => ({
                filename: path.slice(root.length + 1),
                longname: '',
                attrs: { ...entry, size: entry.data.length, atime: 0, mtime: 0 },
              }));
            values.length ? sftp.name(req, values) : sftp.status(req, status.EOF);
          });
          sftp.on('LSTAT', (req: number, path: string) => {
            const entry = entries.get(path);
            entry
              ? sftp.attrs(req, { ...entry, size: entry.data.length, atime: 0, mtime: 0 })
              : sftp.status(req, status.NO_SUCH_FILE);
          });
          sftp.on('MKDIR', (req: number, path: string, attrs: { mode?: number }) => {
            if (entries.has(path) || !entries.has(path.slice(0, path.lastIndexOf('/')) || '/')) {
              sftp.status(req, status.FAILURE);
              return;
            }
            entries.set(path, {
              mode: 0o040000 | (attrs.mode ?? 0o700),
              uid: 1000,
              gid: 1000,
              data: Buffer.alloc(0),
            });
            sftp.status(req, status.OK);
          });
          sftp.on('OPEN', (req: number, path: string, flags: number, attrs: { mode?: number }) => {
            const write = Boolean(flags & ssh2.utils.sftp.OPEN_MODE.WRITE);
            if (write) {
              if (entries.has(path)) {
                sftp.status(req, status.FAILURE);
                return;
              }
              writes++;
              entries.set(path, {
                mode: 0o100000 | (attrs.mode ?? 0o600),
                uid: 1000,
                gid: 1000,
                data: Buffer.alloc(0),
              });
            } else if (!entries.has(path)) {
              sftp.status(req, status.NO_SUCH_FILE);
              return;
            }
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(next);
            handles.set(next++, path);
            sftp.handle(req, handle);
          });
          sftp.on('WRITE', (req: number, handle: Buffer, offset: number, data: Buffer) => {
            const entry = entries.get(handles.get(handle.readUInt32BE())!)!;
            const bytes = Buffer.alloc(Math.max(entry.data.length, offset + data.length));
            entry.data.copy(bytes);
            data.copy(bytes, offset);
            entry.data = bytes;
            if (options.on_write) options.on_write(() => sftp.status(req, status.OK));
            else sftp.status(req, status.OK);
          });
          sftp.on('FSTAT', (req: number, handle: Buffer) => {
            const entry = entries.get(handles.get(handle.readUInt32BE())!)!;
            sftp.attrs(req, { ...entry, size: entry.data.length, atime: 0, mtime: 0 });
          });
          sftp.on('READ', (req: number, handle: Buffer, offset: number, length: number) => {
            const filename = handles.get(handle.readUInt32BE())!;
            const entry = entries.get(filename)!;
            const amount = Math.max(0, Math.min(length, entry.data.length - offset));
            if (filename.endsWith('/node/bin/node')) binaryReadBytes += amount;
            if (/\/crossnode-[^/]+\.mjs$/.test(filename)) componentReadBytes += amount;
            offset >= entry.data.length
              ? sftp.status(req, status.EOF)
              : sftp.data(req, entry.data.subarray(offset, offset + length));
          });
          sftp.on('CLOSE', (req: number, handle: Buffer) => {
            handles.delete(handle.readUInt32BE());
            sftp.status(req, status.OK);
          });
          sftp.on('RENAME', (req: number, from: string, to: string) => {
            const entry = entries.get(from);
            if (!entry || entries.has(to)) {
              sftp.status(req, status.FAILURE);
              return;
            }
            entries.delete(from);
            entries.set(to, entry);
            sftp.status(req, status.OK);
          });
          sftp.on('REMOVE', (req: number, path: string) => {
            entries.delete(path);
            sftp.status(req, status.OK);
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const target = { host: '127.0.0.1', port: address.port };
  t.after(async () => {
    await manager.close();
    nodes.close();
    for (const c of connections) c.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    assert.deepEqual(failures, []);
  });
  const inspect = () => manager.identities.inspect(target);
  const start = async (extra: Record<string, unknown> = {}) => {
    const probe = await inspect();
    const record = manager.start({
      id: randomUUID(),
      host_probe_id: probe.id,
      confirmed_fingerprint: probe.fingerprint,
      confirm_host_identity: true,
      username: 'fixture',
      credentials: { password: 'SYNTHETIC_ONBOARDING_PASSWORD' },
      ...extra,
    });
    return until(() => manager.get(record.id), ['choosing_user','needs_setup', 'ready', 'failed']);
  };
  const prepare = async (record: ReturnType<NodeOnboarding['get']>) => {
    manager.prepare({
      id: record.id,
      expected_plan_hash: record.plan_hash,
      confirm_remote_changes: true,
      install_node: true,
    });
    return until(() => manager.get(record.id), ['ready', 'unknown', 'failed']);
  };
  return {
    db,
    nodes,
    manager,
    entries,
    commands,
    root,
    target,
    fingerprint,
    inspect,
    start,
    prepare,
    releaseDownload: () => continueDownload?.(),
    stats: () => ({ authentications, downloads, writes, remoteHashes, binaryReadBytes, componentReadBytes }),
  };
}

test('root login reads every account before inspection, selects dev on the same SSH connection and retains that identity through registration',async t=>{
  const f=await fixture(t,{root_login:true});
  const choosing=await f.start({username:'root',choose_execution_user:true,remember_credentials:true});
  assert.equal(choosing.state,'choosing_user');assert.equal(choosing.recommended_execution_user,'dev');
  assert.deepEqual(choosing.execution_users?.map(user=>user.username),['root','dev','daemon','fixture']);
  assert.equal(choosing.execution_users?.find(user=>user.username==='root')?.selectable,true);
  assert.equal(f.commands.some(command=>command.includes('uname -s')||command.includes('useradd --')),false);
  const auth=f.stats().authentications;
  f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.equal(planned.state,'needs_setup',planned.reason??'');assert.equal(planned.execution_user,'dev');
  assert.equal(planned.inspection?.home,'/home/dev');assert.equal(planned.configuration?.remote_claude,'/home/dev/.local/bin/claude');
  const commands=f.commands.length;f.manager.selectUser({id:choosing.id,username:'dev'});assert.equal(f.commands.length,commands);
  const ready=await f.prepare(planned);assert.equal(ready.state,'ready',ready.reason??'');
  const finished=await f.manager.finish({id:ready.id,expected_plan_hash:ready.plan_hash});
  assert.equal(finished.configuration?.username,'root');assert.equal(finished.configuration?.execution_user,'dev');
  assert.equal(f.nodes.config(finished.node_id!).execution_user,'dev');assert.equal(f.stats().authentications,auth);
  assert.equal(f.commands.some(command=>command.includes('useradd --')||command.includes('usermod')),false);
});

test('account selection can change an untouched plan and keeps explicit root available without creating a user',async t=>{
  const f=await fixture(t,{root_login:true});const choosing=await f.start({username:'root',choose_execution_user:true});
  f.manager.selectUser({id:choosing.id,username:'dev'});
  const dev=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(dev.state,'needs_setup');
  f.manager.selectUser({id:choosing.id,username:'root'});
  const root=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(root.state,'needs_setup',root.reason??'');
  assert.equal(root.execution_user,'root');assert.equal(root.inspection?.home,'/root');assert.notEqual(root.plan_hash,dev.plan_hash);
  assert.equal(root.configuration?.remote_claude,'/root/.local/bin/claude');assert.equal(f.commands.some(command=>command.includes('useradd --')),false);
  assert.throws(()=>f.manager.prepare({id:root.id,expected_plan_hash:dev.plan_hash,confirm_remote_changes:true,install_node:true}),{code:'VERSION_CONFLICT'});
});

test('only root is available: creation stays an explicit plan until prepare and no existing account is overwritten',async t=>{
  const f=await fixture(t,{root_login:true,execution_user_state:'missing',user_accounts:'uid_min\t1000\nuser\troot\t0\t/root\t/bin/bash\n'});
  const choosing=await f.start({username:'root',choose_execution_user:true});assert.equal(choosing.recommended_execution_user,'crossnode');
  assert.throws(()=>f.manager.selectUser({id:choosing.id,username:'root',create:true}),{code:'EXECUTION_USER_EXISTS'});
  f.manager.selectUser({id:choosing.id,username:'crossnode',create:true});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(planned.execution_user_setup,true);
  assert.equal(f.commands.some(command=>command.includes('useradd --')),false);
  const ready=await f.prepare(planned);assert.equal(ready.state,'ready',ready.reason??'');
  assert.equal(f.commands.filter(command=>command.includes('useradd --')).length,1);
});

test('non-root login does not invent switch authority, and cancellation expires the chosen-user connection',async t=>{
  const f=await fixture(t);const choosing=await f.start({choose_execution_user:true});
  assert.equal(choosing.state,'choosing_user');assert.equal(choosing.can_create_execution_user,false);
  assert.equal(choosing.execution_users?.find(user=>user.username==='dev')?.selectable,false);
  assert.throws(()=>f.manager.selectUser({id:choosing.id,username:'dev'}),{code:'SSH_USER_SWITCH_UNAVAILABLE'});
  assert.throws(()=>f.manager.selectUser({id:choosing.id,username:'new-user',create:true}),{code:'SCOPE_DENIED'});
  f.manager.cancel(choosing.id);assert.throws(()=>f.manager.selectUser({id:choosing.id,username:'fixture'}),{code:'ONBOARDING_EXPIRED'});
  assert.equal(f.commands.some(command=>command.includes('uname -s')),false);
});

test('removed nodes contribute only same-login same-user historical search paths',async t=>{
  const f=await fixture(t,{root_login:true});
  const old={id:'old-dev',name:'Old dev',...f.target,username:'root',execution_user:'dev',host_key_sha256:f.fingerprint,remote_root:'/home/dev/crossnode-backend-old',remote_node:'/usr/bin/node'};
  f.nodes.register(old);f.nodes.remove(old.id);
  f.nodes.register({...old,id:'old-other',execution_user:'crossnode',remote_root:'/home/crossnode/private'});f.nodes.remove('old-other');
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(planned.state,'needs_setup');
  assert.ok(planned.searched_directories?.includes(old.remote_root));assert.equal(planned.searched_directories?.includes('/home/crossnode/private'),false);
  assert.equal(f.nodes.list().length,0,'historical hints must not resurrect retired nodes');
});

function existingCns(f:Awaited<ReturnType<typeof fixture>>,remember=true){
  const root='/home/dev/.local/share/crossnode-old-dev',node=root+'/node/bin/node';
  const contents=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('previous CNS: '+name)]));
  const version=sha(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(contents).map(([name,bytes])=>[name,sha(bytes)])))));
  for(const directory of ['/home/dev/.local','/home/dev/.local/share',root,root+'/node',root+'/node/bin',root+'/runtime-bundles',root+'/runtime-bundles/'+version,root+'/runtime-dev'])
    f.entries.set(directory,{mode:0o040700,uid:1000,gid:1000,data:Buffer.alloc(0)});
  f.entries.set(node,{mode:0o100700,uid:1000,gid:1000,data:syntheticNode()});
  for(const [name,bytes] of Object.entries(contents))f.entries.set(root+'/runtime-bundles/'+version+'/'+name,{mode:0o100600,uid:1000,gid:1000,data:bytes});
  f.entries.set(root+'/runtime-dev/original-session',{mode:0o100600,uid:1000,gid:1000,data:Buffer.from('ORIGINAL_CONTEXT_DO_NOT_READ_OR_WRITE')});
  const config={id:'retired-dev',name:'Previous dev',...f.target,username:'root',execution_user:'dev',host_key_sha256:f.fingerprint,remote_root:root,remote_node:node,remote_claude:'/home/dev/.local/bin/claude'};
  if(remember){f.nodes.register(config);f.nodes.remove(config.id);}
  return {root,node,version,config};
}

function serverManifest(f:Awaited<ReturnType<typeof fixture>>,flat=false){
  const old=existingCns(f,false),root='/opt/custom-cns-preserved';
  for(const [name,entry]of [...f.entries])if(name===old.root||name.startsWith(old.root+'/')){
    f.entries.set(root+name.slice(old.root.length),entry);f.entries.delete(name);
  }
  const bundle=flat?root:root+'/runtime-bundles/'+old.version;
  if(flat)for(const name of RUNTIME_BUNDLE_FILES)f.entries.set(root+'/'+name,f.entries.get(root+'/runtime-bundles/'+old.version+'/'+name)!);
  const manifest:CnsInstallationManifest={product:'crossnode-cns',schema_version:1,state:'ready',
    installation_id:sha(Buffer.from('/home/dev\0dev\0'+root)),root,execution_user:'dev',home:'/home/dev',
    remote_node:root+'/node/bin/node',node_sha256:sha(syntheticNode()),node_version:'v24.22.1',
    runtime_directory:root+'/runtime-dev',bundle_directory:bundle,bundle_version:old.version,
    files:Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>{const bytes=f.entries.get(bundle+'/'+name)!.data;return[name,{sha256:sha(bytes),size:bytes.length}];}))};
  const file=cnsInstallationPath('/home/dev',root);
  for(const name of ['/home/dev/.local/share/crossnode-cns','/home/dev/.local/share/crossnode-cns/installations'])
    f.entries.set(name,{mode:0o040700,uid:1000,gid:1000,data:Buffer.alloc(0)});
  f.entries.set(file,{mode:0o100600,uid:1000,gid:1000,data:Buffer.from(JSON.stringify(manifest))});
  return{manifest,file,root};
}

for(const flat of [false,true])test('server manifest discovers '+(flat?'flat':'versioned')+' CNS at a custom path without local registration history',async t=>{
  const f=await fixture(t,{root_login:true,prepareRuntime:async options=>{
    assert.equal(options.configuration.remote_root,old.root);assert.equal(options.layout,'content_addressed');
  }}),old=serverManifest(f,flat);
  assert.equal(f.db.prepare('SELECT count(*) n FROM node_revisions').get()!.n,0);
  const before=[...f.entries].map(([name,e])=>[name,e.data.toString('hex'),e.mode,e.uid]);
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.equal(planned.plan?.action,'update_runtime',planned.reason??'');assert.equal(planned.plan.directory,old.root);
  assert.equal(planned.configuration?.remote_node,old.manifest.remote_node);assert.equal(planned.plan.requires_node,false);
  assert.equal(planned.installations?.[0].installation_id,old.manifest.installation_id);assert.equal(planned.remote_changes_started,false);
  const ready=await f.prepare(planned);assert.equal(ready.state,'ready',ready.reason??'');
  const registered=await f.manager.finish({id:ready.id,expected_plan_hash:ready.plan_hash});assert.equal(registered.state,'registered');
  assert.equal(f.nodes.config(registered.node_id!).remote_root,old.root);
  assert.deepEqual([...f.entries].map(([name,e])=>[name,e.data.toString('hex'),e.mode,e.uid]),before);
});

for(const fault of ['wrong_user','wrong_node_digest','changed_component','malformed']as const)test('server manifest '+fault+' cannot authorize an unverified installation',async t=>{
  const f=await fixture(t,{root_login:true}),old=serverManifest(f);
  if(fault==='wrong_user')old.manifest.execution_user='root';
  if(fault==='wrong_node_digest')old.manifest.node_sha256='0'.repeat(64);
  if(fault==='changed_component')f.entries.get(old.manifest.bundle_directory+'/'+RUNTIME_BUNDLE_FILES[0])!.data=Buffer.from('CHANGED');
  f.entries.get(old.file)!.data=Buffer.from(fault==='malformed'?'{broken':JSON.stringify(old.manifest));
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.notEqual(planned.plan?.directory,old.root);assert.equal(planned.remote_changes_started,false);assert.equal(f.stats().writes,0);
});

test('an empty server registry is not mistaken for a CNS installation',async t=>{
  const f=await fixture(t,{root_login:true});
  for(const name of ['/home/dev/.local','/home/dev/.local/share','/home/dev/.local/share/crossnode-cns','/home/dev/.local/share/crossnode-cns/installations'])
    f.entries.set(name,{mode:0o040700,uid:1000,gid:1000,data:Buffer.alloc(0)});
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.equal(planned.plan?.action,'install');assert.equal(planned.plan.directory,'/home/dev/.local/share/crossnode');
  assert.deepEqual(planned.installations,[]);
});

test('re-enrollment recognizes historical content-addressed CNS and reuses its Node and base without writing during inspection',async t=>{
  const preparations:Array<{root:string;layout?:string}>=[];
  const f=await fixture(t,{root_login:true,prepareRuntime:async options=>{
    assert.equal(options.nodes.config(options.nodeId).remote_root,options.configuration.remote_root,'CNS preparation reads the verified scratch configuration');
    preparations.push({root:options.configuration.remote_root,layout:options.layout});
  }});
  const old=existingCns(f),before=[...f.entries].map(([name,entry])=>[name,entry.data.toString('hex'),entry.mode,entry.uid]);
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.equal(planned.state,'needs_setup',planned.reason??'');assert.equal(planned.plan?.action,'update_runtime');
  assert.equal(planned.plan?.directory,old.root);assert.equal(planned.configuration?.remote_node,old.node);
  assert.equal(planned.plan?.requires_node,false);assert.equal(planned.node_version,'v24.22.1');
  assert.equal(planned.private_node_sha256,sha(syntheticNode()));assert.equal(planned.runtime_layout,'content_addressed');
  assert.deepEqual(planned.plan?.remote_changes,['prepare_existing_cns']);assert.equal(planned.installations?.[0].status,'runtime_base');
  assert.equal(planned.remote_changes_started,false);assert.equal(preparations.length,0);assert.equal(f.stats().downloads,0);
  assert.deepEqual([...f.entries].map(([name,entry])=>[name,entry.data.toString('hex'),entry.mode,entry.uid]),before);
  const ready=await f.prepare(planned);assert.equal(ready.state,'ready',ready.reason??'');
  assert.equal(ready.created_directory,undefined);assert.equal(f.stats().downloads,0);assert.equal(f.stats().writes,0);
  assert.deepEqual(preparations,[{root:old.root,layout:'content_addressed'}]);
  const registered=await f.manager.finish({id:ready.id,expected_plan_hash:ready.plan_hash});
  assert.equal(registered.state,'registered');assert.equal(f.nodes.config(registered.node_id!).remote_root,old.root);
  assert.equal(f.nodes.config(registered.node_id!).execution_user,'dev');
  assert.deepEqual([...f.entries].map(([name,entry])=>[name,entry.data.toString('hex'),entry.mode,entry.uid]),before,'preserve original bundles and native session contents');
});

test('content-addressed CNS cannot become ready without the production preparation callback',async t=>{
  const f=await fixture(t,{root_login:true});existingCns(f);
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(planned.plan?.action,'update_runtime');
  const result=await f.prepare(planned);assert.equal(result.state,'failed');assert.equal(result.reason,'CNS_PREPARATION_UNAVAILABLE');
  assert.equal(result.remote_changes_started,false);assert.equal(f.stats().writes,0);
  await assert.rejects(f.manager.finish({id:result.id,expected_plan_hash:result.plan_hash}),{code:'ONBOARDING_EXPIRED'});
});

for(const invalid of ['no_history','different_user','symlink_node','writable_parent','different_bundle_hash','symlink_bundle','wrong_bundle_owner'] as const)
test('content-addressed CNS discovery rejects '+invalid+' without preparing or changing the old base',async t=>{
  let prepared=0;const f=await fixture(t,{root_login:true,prepareRuntime:async()=>{prepared++;}});
  const old=existingCns(f,invalid!=='no_history'&&invalid!=='different_user');
  if(invalid==='different_user'){f.nodes.register({...old.config,execution_user:'crossnode'});f.nodes.remove(old.config.id);}
  if(invalid==='symlink_node')f.entries.get(old.node)!.mode=0o120777;
  if(invalid==='writable_parent')f.entries.get(old.root+'/node')!.mode=0o040777;
  const file=old.root+'/runtime-bundles/'+old.version+'/'+RUNTIME_BUNDLE_FILES[0];
  if(invalid==='different_bundle_hash')f.entries.get(file)!.data=Buffer.from('changed bytes');
  if(invalid==='symlink_bundle')f.entries.get(file)!.mode=0o120777;
  if(invalid==='wrong_bundle_owner')f.entries.get(file)!.uid=2000;
  const before=[...f.entries].map(([name,entry])=>[name,entry.data.toString('hex'),entry.mode,entry.uid]);
  const choosing=await f.start({username:'root',choose_execution_user:true});f.manager.selectUser({id:choosing.id,username:'dev'});
  const planned=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);
  assert.equal(planned.state,'needs_setup',planned.reason??'');assert.notEqual(planned.plan?.action,'update_runtime');
  assert.notEqual(planned.plan?.directory,old.root);assert.equal(planned.runtime_layout,undefined);assert.equal(prepared,0);
  if(invalid==='no_history'||invalid==='different_user')assert.equal(f.commands.some(command=>command.includes('# crossnode-onboarding-cns-runtime')),false);
  assert.deepEqual([...f.entries].map(([name,entry])=>[name,entry.data.toString('hex'),entry.mode,entry.uid]),before);
});

for(const change of ['uid','home'] as const)test('selection rechecks the chosen account '+change+' before running its executables',async t=>{
  const options={root_login:true,user_accounts:'uid_min\t1000\nuser\troot\t0\t/root\t/bin/bash\nuser\tdev\t1000\t/home/dev\t/bin/bash\n'};
  const f=await fixture(t,options),choosing=await f.start({username:'root',choose_execution_user:true});
  options.user_accounts=options.user_accounts.replace('dev\t1000\t/home/dev',change==='uid'?'dev\t0\t/home/dev':'dev\t1000\t/home/other');
  f.manager.selectUser({id:choosing.id,username:'dev'});
  const result=await until(()=>f.manager.get(choosing.id),['failed']);assert.equal(result.reason,'EXECUTION_USER_CHANGED');
  assert.equal(f.commands.some(command=>command.includes('uname -s')||command.includes('useradd --')),false);
});

test('late errors from a retired inspection channel cannot fail a newly selected execution user',async t=>{
  const f=await fixture(t,{root_login:true}),choosing=await f.start({username:'root',choose_execution_user:true});
  f.manager.selectUser({id:choosing.id,username:'dev'});
  await until(()=>f.manager.get(choosing.id),['needs_setup']);
  const old=(f.manager as any).live.get(choosing.id).sftp;
  f.manager.selectUser({id:choosing.id,username:'root'});
  old.emit('error',new Error('Late old SFTP close'));
  const current=await until(()=>f.manager.get(choosing.id),['needs_setup','failed']);assert.equal(current.state,'needs_setup');assert.equal(current.execution_user,'root');
  const live=(f.manager as any).live.get(choosing.id).sftp;assert.notEqual(live,old);
  live.emit('error',new Error('Current SFTP failed'));
  assert.equal(f.manager.get(choosing.id).state,'failed');
});

test('root registration plans a private crossnode user without root executables, then creates it only during prepare', async t=>{
  const f=await fixture(t,{root_login:true,execution_user_state:'missing',node:false});
  const planned=await f.start({username:'root'});
  assert.equal(planned.state,'needs_setup');assert.equal(planned.execution_user,'crossnode');
  assert.equal(planned.execution_user_setup,true);assert.equal(planned.remote_changes_started,false);
  assert.equal(planned.configuration?.remote_claude,undefined);
  assert.equal(planned.plan?.directory,'/home/crossnode/.local/share/crossnode');
  assert.ok(planned.plan?.remote_changes.includes('create_private_execution_user'));
  assert.equal(f.commands.some(c=>c.includes('useradd --')),false);
  const ready=await f.prepare(planned);
  assert.equal(ready.state,'ready',ready.reason??'');
  assert.equal(ready.configuration?.username,'root');assert.equal(ready.configuration?.execution_user,'crossnode');
  assert.ok(ready.configuration?.remote_node.startsWith('/home/crossnode/'));
  assert.equal(f.commands.filter(c=>c.includes('useradd --')).length,1);
  assert.equal(f.commands.some(c=>c.includes('usermod')||c.includes('.credentials.json')),false);
});

test('root registration rejects an unsafe existing execution account without changing it', async t=>{
  const f=await fixture(t,{root_login:true,execution_user_state:'unsafe'});
  const record=await f.start({username:'root'});
  assert.equal(record.state,'failed');assert.equal(record.reason,'EXECUTION_USER_UNSAFE');
  assert.equal(record.remote_changes_started,false);assert.equal(f.commands.some(c=>c.includes('useradd --')),false);
});

test('new root registration cannot explicitly select root as its Agent execution user',async t=>{
  const f=await fixture(t,{root_login:true});
  await assert.rejects(f.start({username:'root',execution_user:'root'}),{code:'EXECUTION_USER_ROOT'});
  assert.equal(f.stats().authentications,0);
});

test('re-enrolling an existing root node retains its identity instead of creating a crossnode node',async t=>{
  const f=await fixture(t,{root_login:true});
  f.nodes.register({id:'legacy-root',name:'Existing root',...f.target,username:'root',host_key_sha256:f.fingerprint,
    remote_root:'/root/old-crossnode',remote_node:'/usr/bin/node'});
  const record=await f.start({username:'root'});
  assert.equal(record.execution_user,'root');
  assert.equal(record.configuration?.execution_user,undefined);
  assert.equal(f.commands.some(c=>c.includes('# crossnode-execution-user')),false);
});

test('registered execution users are not subjected to new-account provisioning policy on re-enrollment',async t=>{
  const f=await fixture(t,{root_login:true,execution_user_state:'unsafe'});
  f.nodes.register({id:'existing-crossnode',name:'Existing user',...f.target,username:'root',execution_user:'crossnode',
    host_key_sha256:f.fingerprint,remote_root:'/home/crossnode/previous',remote_node:'/usr/bin/node'});
  const record=await f.start({username:'root'});
  assert.equal(record.state,'needs_setup');assert.equal(record.execution_user,'crossnode');
  assert.equal(f.commands.some(c=>c.includes('# crossnode-execution-user')),false);
});

test('ambiguous existing root server identities require selection instead of silently defaulting to a third account',async t=>{
  const f=await fixture(t,{root_login:true});
  for(const user of ['root','dev'])f.nodes.register({id:'existing-'+user,name:user,...f.target,username:'root',execution_user:user,
    host_key_sha256:f.fingerprint,remote_root:'/home/'+user+'/previous',remote_node:'/usr/bin/node'});
  await assert.rejects(f.start({username:'root'}),{code:'EXECUTION_USER_SELECTION_REQUIRED'});
  assert.equal(f.stats().authentications,0);
});

test('Host identity collection sends no authentication and requires first-connection confirmation', async (t) => {
  const f = await fixture(t);
  const probe = await f.inspect();
  assert.equal(probe.fingerprint, f.fingerprint);
  assert.equal(probe.authentication_attempted, false);
  assert.equal(f.stats().authentications, 0);
  assert.throws(
    () =>
      f.manager.start({
        id: 'missing-confirm',
        host_probe_id: probe.id,
        confirmed_fingerprint: probe.fingerprint,
        username: 'fixture',
        credentials: { password: 'SYNTHETIC_ONBOARDING_PASSWORD' },
      }),
    { code: 'HOST_IDENTITY_CONFIRMATION_REQUIRED' },
  );
});
test('Known-host matching supports hashed names and a nonstandard SSH port', () => {
  const raw = Buffer.from('synthetic-host-public-key'),
    target = '[example.test]:5649',
    salt = Buffer.from('salt'),
    key =
      '|1|' +
      salt.toString('base64') +
      '|' +
      createHmac('sha1', salt).update(target).digest('base64');
  assert.deepEqual(
    knownHostFingerprints(key + ' ssh-ed25519 ' + raw.toString('base64'), 'example.test', 5649),
    ['SHA256:' + createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')],
  );
  assert.deepEqual(
    knownHostFingerprints(key + ' ssh-ed25519 ' + raw.toString('base64'), 'example.test', 22),
    [],
  );
});
test('Fresh server is inspected without writes, then initialized and registered without another password', async (t) => {
  const f = await fixture(t);
  const record = await f.start();
  assert.equal(record.state, 'needs_setup');
  assert.equal(f.stats().writes, 0);
  assert.equal(f.nodes.list().length, 0);
  assert.equal(record.plan?.action, 'install');
  assert.equal(record.configuration?.remote_claude, '/home/fixture/.local/bin/claude');
  const ready = await f.prepare(record);
  assert.equal(ready.state, 'ready', JSON.stringify(ready));
  assert.equal(ready.progress?.phase, 'complete');
  assert.equal(ready.progress?.files_done, ready.progress?.files_total);
  assert.ok(f.entries.has(ready.plan!.directory + '/crossnode-mcp.mjs'));
  const saved = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(saved.state, 'registered');
  assert.equal(f.nodes.get(saved.node_id!).connected, true);
  assert.equal(f.stats().authentications, 1);
  const replay = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(replay.node_id, saved.node_id);
  assert.equal(f.nodes.list().length, 1);
  assert.equal(
    JSON.stringify(f.db.prepare('SELECT * FROM node_onboardings').all()).includes(
      'SYNTHETIC_ONBOARDING_PASSWORD',
    ),
    false,
  );
});
test('Missing Node is installed privately after confirmation and system paths are not modified', async (t) => {
  const f = await fixture(t, { node: false });
  const record = await f.start();
  assert.equal(record.plan?.requires_node, true);
  assert.equal(record.plan?.can_install_node, true);
  assert.throws(
    () =>
      f.manager.prepare({
        id: record.id,
        expected_plan_hash: record.plan_hash,
        confirm_remote_changes: true,
      }),
    { code: 'NODE_RUNTIME_REQUIRED' },
  );
  const ready = await f.prepare(record);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.configuration?.remote_node, ready.plan!.directory + '/node/bin/node');
  assert.equal(f.stats().downloads, 1);
  assert.ok(!f.entries.has('/usr/bin/node'));
  assert.ok(!f.entries.has(ready.plan!.directory + '/node-runtime.tar.gz'));
});
test('Legacy or incomplete installations are detected and preserved during side-by-side repair', async (t) => {
  for (const option of [{ legacy: true }, { incomplete: true }]) {
    const f = await fixture(t, option);
    const old = Buffer.from(
      f.entries.get(f.root + (option.legacy ? '/crossnode-mcp.mjs' : '/.crossnode-runtime.json'))!
        .data,
    );
    const record = await f.start();
    assert.equal(record.plan?.action, 'repair_side_by_side');
    assert.notEqual(record.plan?.directory, f.root);
    const ready = await f.prepare(record);
    assert.equal(ready.state, 'ready');
    assert.ok(
      f.entries
        .get(f.root + (option.legacy ? '/crossnode-mcp.mjs' : '/.crossnode-runtime.json'))!
        .data.equals(old),
    );
  }
});
test('Existing compatible runtime is reused without upload when the user does not remember installing it', async (t) => {
  const f = await fixture(t);
  const first = await f.prepare(await f.start());
  const finished = await f.manager.finish({ id: first.id, expected_plan_hash: first.plan_hash });
  const before = f.stats().writes;
  const found = await f.start();
  assert.equal(found.state, 'ready');
  assert.equal(found.plan?.action, 'reuse');
  assert.equal(f.stats().writes, before);
  const again = await f.manager.finish({ id: found.id, expected_plan_hash: found.plan_hash });
  assert.equal(again.node_id, finished.node_id);
  assert.equal(again.already_registered, true);
  assert.equal(f.nodes.list().length, 1);
});

test('reuse refuses an occupied execution directory with wrong ownership before returning ready',async t=>{
  const f=await fixture(t),ready=await f.prepare(await f.start());assert.equal(ready.state,'ready');
  f.manager.cancel(ready.id);
  const runtime=f.entries.get(ready.plan!.directory+'/runtime-fixture')!;runtime.uid=0;
  const found=await f.start();assert.equal(found.state,'failed');assert.equal(found.reason,'RUNTIME_LAYOUT_OWNER_MISMATCH');
  assert.equal(runtime.uid,0);assert.equal(f.nodes.list().length,0);
});

test('registration rechecks the execution directory and cannot register a stale ready result',async t=>{
  const f=await fixture(t),ready=await f.prepare(await f.start());assert.equal(ready.state,'ready');
  const runtime=f.entries.get(ready.plan!.directory+'/runtime-fixture')!;runtime.mode=0o040755;
  await assert.rejects(f.manager.finish({id:ready.id,expected_plan_hash:ready.plan_hash}),{code:'RUNTIME_LAYOUT_OWNER_MISMATCH'});
  assert.equal(f.nodes.list().length,0);assert.notEqual(f.manager.get(ready.id).state,'ready');assert.equal(runtime.mode,0o040755);
});

test('an optional production runtime handshake must pass before publishing an installed ready marker',async t=>{
  const f=await fixture(t,{fail_runtime_readiness:true}),record=await f.start(),result=await f.prepare(record);
  assert.equal(result.state,'unknown');assert.equal(result.reason,'CONTROL_VERSION_MISMATCH');
  assert.equal(f.entries.has(record.plan!.directory+'/.crossnode-runtime.json'),false);
  assert.equal(f.nodes.list().length,0);
});
test('Destination races and changed plans are rejected instead of overwriting files', async (t) => {
  const f = await fixture(t);
  const record = await f.start();
  assert.throws(
    () =>
      f.manager.prepare({
        id: record.id,
        expected_plan_hash: 'sha256:' + '0'.repeat(64),
        confirm_remote_changes: true,
      }),
    { code: 'VERSION_CONFLICT' },
  );
  f.entries.set(record.plan!.directory, {
    mode: 0o040700,
    uid: 1000,
    gid: 1000,
    data: Buffer.alloc(0),
  });
  const result = await f.prepare(record);
  assert.equal(result.state, 'failed');
  assert.equal(result.reason, 'REMOTE_INSTALLATION_CONFLICT');
  assert.equal(f.stats().writes, 0);
});
test('Symlink installation roots are never reused or overwritten', async (t) => {
  const f = await fixture(t, { symlink: true });
  const record = await f.start();
  assert.equal(record.installations?.find((i) => i.directory === f.root)?.status, 'unsafe');
  assert.notEqual(record.plan?.directory, f.root);
  assert.equal(f.stats().writes, 0);
});
test('Cancellation keeps the main node catalogue untouched and a reused intent does not retry authentication', async (t) => {
  const f = await fixture(t);
  const probe = await f.inspect();
  const params = {
    id: 'stable-onboarding',
    host_probe_id: probe.id,
    confirmed_fingerprint: probe.fingerprint,
    confirm_host_identity: true,
    username: 'fixture',
    credentials: { password: 'SYNTHETIC_ONBOARDING_PASSWORD' },
  };
  f.manager.start(params);
  f.manager.cancel(params.id);
  const repeated = f.manager.start(params);
  assert.equal(repeated.state, 'cancelled');
  assert.equal(f.nodes.list().length, 0);
  assert.throws(() => f.manager.start({ ...params, name: 'Changed' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
});
test('Host key changed between inspection and authentication is rejected before password authentication', async (t) => {
  const f = await fixture(t);
  const probe = await f.inspect();
  probe.fingerprint = 'SHA256:' + 'B'.repeat(43);
  const record = f.manager.start({
    id: 'wrong-pin',
    host_probe_id: probe.id,
    confirmed_fingerprint: probe.fingerprint,
    confirm_host_identity: true,
    username: 'fixture',
    credentials: { password: 'SYNTHETIC_ONBOARDING_PASSWORD' },
  });
  const result = await until(() => f.manager.get(record.id), ['failed']);
  assert.equal(result.reason, 'SSH_HOST_KEY_MISMATCH');
  assert.equal(f.stats().authentications, 0);
});
test('Private runtime setup supports only recognized Linux architectures and glibc', () => {
  const info = parseRemoteInspection(
    'platform\tLinux\narchitecture\taarch64\nuser\tdev\nhome\t/home/dev\nlibc\tglibc 2.35\nexecutable:tar\t/usr/bin/tar\nexecutable:gzip\t/usr/bin/gzip\n',
  );
  assert.equal(privateNodeSupport(info).supported, true);
  assert.equal(privateNodeSupport({ ...info, libc: 'musl' }).reason, 'UNSUPPORTED_LIBC');
  assert.equal(
    privateNodeSupport({ ...info, architecture: 'riscv64' }).reason,
    'UNSUPPORTED_PLATFORM',
  );
});
test('A node can be registered without any Agent installed; Agent launch paths stay explicitly unconfigured', () => {
  const db = new DatabaseSync(':memory:'),
    nodes = new Nodes(db);
  try {
    nodes.register({
      id: 'empty-agent-server',
      name: 'New server',
      host: 'example.test',
      username: 'dev',
      host_key_sha256: 'SHA256:' + 'A'.repeat(43),
      remote_root: '/home/dev/.local/share/crossnode',
    });
    assert.equal(nodes.get('empty-agent-server').remote_claude, '');
    assert.equal(nodes.config('empty-agent-server').remote_claude, undefined);
  } finally {
    nodes.close();
    db.close();
  }
});
test('Private Node is discoverable by child CLI wrappers without changing the native user environment', () => {
  const original = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: '/home/dev',
    ANTHROPIC_API_KEY: 'SYNTHETIC',
  };
  const env = nodeChildEnvironment(
    original,
    '/home/dev/.local/share/crossnode/node/bin/node',
    'linux',
  );
  assert.equal(env.PATH, '/home/dev/.local/share/crossnode/node/bin:/usr/local/bin:/usr/bin:/bin');
  assert.equal(original.PATH, '/usr/local/bin:/usr/bin:/bin');
  assert.equal(env.HOME, original.HOME);
});
test('Restart marks unfinished onboarding unknown and never replays remote initialization', () => {
  const db = new DatabaseSync(':memory:'),
    nodes = new Nodes(db);
  const first = new NodeOnboarding(db, nodes);
  db.prepare('INSERT INTO node_onboardings VALUES(?,?,?)').run(
    'interrupted',
    'synthetic',
    JSON.stringify({
      id: 'interrupted',
      state: 'preparing',
      remote_changes_started: true,
      reason: null,
    }),
  );
  const second = new NodeOnboarding(db, nodes);
  assert.equal(second.get('interrupted').state, 'unknown');
  assert.equal(second.get('interrupted').reason, 'COORDINATOR_RESTARTED');
  void first.close();
  void second.close();
  nodes.close();
  db.close();
});
test('Official runtime metadata pins the exact version and verifies the downloaded package', async (t) => {
  const bytes = nodeArchive('arm64'),
    requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    requests.push(String(url));
    return new Response(
      String(url).endsWith('SHASUMS256.txt')
        ? sha(bytes) + '  node-v24.22.1-linux-arm64.tar.gz\n'
        : bytes,
    );
  });
  const result = await downloadPortableNode('arm64', new AbortController().signal, undefined, { cacheDirectory: await portableTestCache(t) });
  assert.equal(result.version, 'v24.22.1');
  assert.equal(result.sha256, sha(bytes));
  assert.ok(result.node_bytes.equals(syntheticNode('arm64')));
  assert.deepEqual(requests, [
    'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt',
    'https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-arm64.tar.gz',
  ]);
});
test('Download progress counts streamed chunks and preserves unknown content length', async (t) => {
  const bytes = nodeArchive('x64');
  t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    String(url).endsWith('SHASUMS256.txt')
      ? new Response(sha(bytes) + '  node-v24.22.1-linux-x64.tar.gz\n')
      : new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 17));
              controller.enqueue(bytes.subarray(17));
              controller.close();
            },
          }),
        ),
  );
  const events: import('../packages/coordinator/src/portable-node.ts').RuntimeProgress[] = [];
  await downloadPortableNode('x64', new AbortController().signal, (event) => events.push(event), { cacheDirectory: await portableTestCache(t) });
  assert.deepEqual(
    [...new Set(events.map((e) => e.phase))],
    ['metadata', 'downloading', 'verifying_archive', 'extracting'],
  );
  const chunks = events.filter((e) => e.phase === 'downloading' && e.transferred_bytes! > 0);
  assert.deepEqual(
    chunks.map((e) => e.transferred_bytes),
    [17, bytes.length],
  );
  assert.ok(chunks.every((e) => e.total_bytes === null));
});
test('Upload progress waits for SFTP acknowledgement and cancellation cannot complete it', async (t) => {
  let acknowledge: (() => void) | undefined;
  const f = await fixture(t, {
    on_write: (ack) => {
      acknowledge = ack;
    },
  });
  const record = await f.start();
  f.manager.prepare({
    id: record.id,
    expected_plan_hash: record.plan_hash,
    confirm_remote_changes: true,
  });
  for (let attempts = 0; !acknowledge && attempts < 200; attempts++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(acknowledge, 'synthetic SFTP server received the upload');
  const waiting = f.manager.get(record.id);
  assert.equal(waiting.progress?.phase, 'uploading');
  assert.equal(waiting.progress?.transferred_bytes, 0);
  assert.equal(waiting.progress?.files_done, 0);
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(
    f.manager.get(record.id).progress?.last_progress_at,
    waiting.progress?.last_progress_at,
  );
  f.manager.cancel(record.id);
  assert.equal(f.manager.get(record.id).state, 'unknown');
  assert.equal(f.manager.get(record.id).progress?.transferred_bytes, 0);
});
test('Private Node installation does not require tar or gzip on the server', () => {
  const info = parseRemoteInspection(
    'platform\tLinux\narchitecture\tx86_64\nuser\tdev\nhome\t/home/dev\nlibc\tglibc 2.35\n',
  );
  assert.equal(privateNodeSupport(info).supported, true);
});
test('Local archive extraction rejects wrong architectures, symbolic links and unexpected paths', () => {
  for (const archive of [
    nodeArchive('x64'),
    nodeArchive('arm64', 'node-v24.22.1-linux-arm64/bin/node', 50),
    nodeArchive('arm64', '../../bin/node'),
  ])
    assert.throws(() => extractPortableNode(archive, 'v24.22.1', 'arm64'), {
      code: 'NODE_ARCHIVE_INVALID',
    });
});
test('Corrupt official runtime download is rejected before any remote upload', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (url: unknown) =>
      new Response(
        String(url).endsWith('SHASUMS256.txt')
          ? '0'.repeat(64) + '  node-v24.22.1-linux-x64.tar.gz\n'
          : Buffer.from('wrong bytes'),
      ),
  );
  await assert.rejects(downloadPortableNode('x64', new AbortController().signal, undefined, { cacheDirectory: await portableTestCache(t) }), {
    code: 'NODE_CHECKSUM_MISMATCH',
  });
});
test('A fresh server with no Agent CLI still finishes node setup without claiming model availability', async (t) => {
  const f = await fixture(t, { agent: false, node: false });
  const ready = await f.prepare(await f.start());
  assert.equal(ready.state, 'ready');
  assert.equal(ready.configuration?.remote_claude, undefined);
  const result = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(result.state, 'registered');
  assert.equal(result.agent_authentication_checked, false);
  assert.equal(f.nodes.get(result.node_id!).remote_claude, '');
});
test('Credential-save failure does not undo a registered authenticated node', async (t) => {
  const f = await fixture(t);
  f.nodes.credentialVault = {
    save: async () => {
      throw Object.assign(new Error('Synthetic vault error'), {
        code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
      });
    },
  } as unknown as NonNullable<typeof f.nodes.credentialVault>;
  const ready = await f.prepare(await f.start({ remember_credentials: true }));
  const result = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(result.state, 'registered');
  assert.equal(result.credential_save?.saved, false);
  assert.equal(f.nodes.get(result.node_id!).connected, true);
});
test('A revoked known-host key cannot be bypassed by first-connection confirmation', async (t) => {
  const raw = Buffer.from('revoked synthetic key'),
    key = 'SHA256:' + createHash('sha256').update(raw).digest('base64').replace(/=+$/, '');
  assert.equal(
    knownHostRevoked(
      '@revoked example.test ssh-ed25519 ' + raw.toString('base64'),
      'example.test',
      22,
      key,
    ),
    true,
  );
  const f = await fixture(t),
    probe = await f.inspect();
  probe.revoked = true;
  assert.throws(
    () =>
      f.manager.start({
        id: 'revoked',
        host_probe_id: probe.id,
        confirmed_fingerprint: probe.fingerprint,
        confirm_host_identity: true,
        confirm_host_key_change: true,
        username: 'fixture',
        credentials: { password: 'SYNTHETIC' },
      }),
    { code: 'SSH_HOST_KEY_REVOKED' },
  );
  assert.equal(f.stats().authentications, 0);
});
test('Unusable existing Node is treated as a missing dependency and gets an isolated runtime', async (t) => {
  const f = await fixture(t, { bad_node: true });
  const record = await f.start();
  assert.equal(record.plan?.requires_node, true);
  const result = await f.prepare(record);
  assert.equal(result.state, 'ready');
  assert.equal(f.stats().downloads, 1);
});
test('Cancelled initialization waits for a late download and cannot revive after backend shutdown', async (t) => {
  const f = await fixture(t, { node: false, hold_download: true });
  const record = await f.start();
  f.manager.prepare({
    id: record.id,
    expected_plan_hash: record.plan_hash,
    confirm_remote_changes: true,
    install_node: true,
  });
  while (!f.stats().downloads) await new Promise((r) => setImmediate(r));
  f.manager.cancel(record.id);
  let closed = false;
  const closing = f.manager.close().then(() => {
    closed = true;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(closed, false);
  f.releaseDownload();
  await closing;
  assert.equal(f.manager.get(record.id).state, 'cancelled');
  assert.equal(f.stats().writes, 0);
});
test('A failed download can retry the same reviewed plan without writing the server twice', async (t) => {
  const f = await fixture(t, { node: false, fail_download_once: true });
  const record = await f.start();
  f.manager.prepare({
    id: record.id,
    expected_plan_hash: record.plan_hash,
    confirm_remote_changes: true,
    install_node: true,
  });
  const retry = await until(() => f.manager.get(record.id), ['needs_setup', 'failed']);
  assert.equal(retry.reason, 'NODE_DOWNLOAD_FAILED');
  assert.equal(f.stats().writes, 0);
  const ready = await f.prepare(record);
  assert.equal(ready.state, 'ready');
  assert.equal(f.stats().downloads, 2);
});
test('Existing node can reuse pinned saved authentication without another password', async (t) => {
  const f = await fixture(t);
  const first = await f.prepare(await f.start());
  const registered = await f.manager.finish({ id: first.id, expected_plan_hash: first.plan_hash });
  f.nodes.credentialVault = {
    available: true,
    resolve: async (key: string) => {
      assert.equal(key, 'nodes:' + registered.node_id);
      return { password: 'SYNTHETIC_ONBOARDING_PASSWORD' };
    },
  } as unknown as NonNullable<typeof f.nodes.credentialVault>;
  const again = await f.start({ credentials: {} });
  assert.equal(again.state, 'ready');
  assert.equal(again.plan?.action, 'reuse');
  assert.equal(f.stats().authentications, 2);
});


test('complete installation survives an interrupted ready marker promotion without any upload', async t => {
 const f=await fixture(t,{node:false});
 const ready=await f.prepare(await f.start());assert.equal(ready.state,'ready');
 f.manager.cancel(ready.id);
 const marker=f.entries.get(f.root+'/.crossnode-runtime.json')!;
 f.entries.set(f.root+'/.crossnode-runtime.ready.json',marker);
 f.entries.delete(f.root+'/.crossnode-runtime.json');
 const before=f.stats();const found=await f.start();
 assert.equal(found.state,'ready');assert.equal(found.plan?.action,'reuse');assert.equal(found.plan?.directory,f.root);
 assert.equal(f.stats().writes,before.writes);assert.equal(f.stats().downloads,before.downloads);
});

test('an installing marker is reused only after bundle and private executable verification', async t => {
 const f=await fixture(t,{node:false});const ready=await f.prepare(await f.start());f.manager.cancel(ready.id);
 const entry=f.entries.get(f.root+'/.crossnode-runtime.json')!;
 entry.data=Buffer.from(JSON.stringify({...JSON.parse(entry.data.toString()),state:'installing'}));
 const before=f.stats();const found=await f.start();assert.equal(found.state,'ready');assert.equal(found.plan?.directory,f.root);
 assert.equal(f.stats().writes,before.writes);assert.equal(f.stats().downloads,before.downloads);
});

test('partial bridge recovery reuses a verified private Node and remains reusable on the next inspection', async t => {
 const f=await fixture(t,{node:false});const first=await f.prepare(await f.start());f.manager.cancel(first.id);
 f.entries.delete(f.root+'/crossnode-session.mjs');
 const second=await f.start();assert.equal(second.state,'needs_setup');assert.equal(second.plan?.requires_node,false);
 assert.equal(second.configuration?.remote_node,f.root+'/node/bin/node');
 const ready=await f.prepare(second);assert.equal(ready.state,'ready');assert.notEqual(ready.plan?.directory,f.root);
 assert.equal(f.stats().downloads,1);f.manager.cancel(ready.id);
 const found=await f.start();assert.equal(found.state,'ready');assert.equal(found.plan?.directory,ready.plan?.directory);
 assert.equal(found.configuration?.remote_node,f.root+'/node/bin/node');assert.equal(f.stats().downloads,1);
});

test('large private runtimes use server-side hashing without a binary round trip', async t => {
 const f=await fixture(t,{node:false});const ready=await f.prepare(await f.start());f.manager.cancel(ready.id);
 const binary=f.entries.get(f.root+'/node/bin/node')!;binary.data=Buffer.concat([syntheticNode(),Buffer.alloc(9*1024*1024)]);
 for (const [name,entry] of f.entries) if(name.includes('.crossnode-runtime.')&&name.endsWith('.json')) {
   const marker=JSON.parse(entry.data.toString());marker.node_sha256=sha(binary.data);entry.data=Buffer.from(JSON.stringify(marker));
 }
 const before=f.stats();const found=await f.start();assert.equal(found.state,'ready');
 assert.ok(f.stats().remoteHashes>before.remoteHashes);assert.equal(f.stats().binaryReadBytes,before.binaryReadBytes);
});

test('corrupt private runtime is not reused from an interrupted installation', async t => {
 const f=await fixture(t,{node:false});const first=await f.prepare(await f.start());f.manager.cancel(first.id);
 f.entries.get(f.root+'/node/bin/node')!.data=Buffer.from('BROKEN_BINARY');
 const found=await f.start();assert.equal(found.state,'needs_setup');assert.equal(found.plan?.requires_node,true);
 assert.notEqual(found.plan?.directory,f.root);
});


test('server-direct installation succeeds when the local machine cannot download metadata', async t => {
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const cache=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-remote-node-'));
 const envKey=process.platform==='win32'?'LOCALAPPDATA':'XDG_CACHE_HOME';
 const previous=process.env[envKey];process.env[envKey]=cache;
 t.after(async()=>{if(previous===undefined)delete process.env[envKey];else process.env[envKey]=previous;
   const actual=await fs.realpath(cache);assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));
   assert.ok(path.basename(actual).startsWith('crossnode-remote-node-'));await fs.rm(actual,{recursive:true});});
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async()=>{throw Error('Synthetic local network unavailable');};
 const f=await fixture(t,{node:false,direct_download:true});
 const progress: Array<{files_done?:number;files_total?:number;phase:string}>=[];
 const originalProgress=(f.manager as any).progress;
 (f.manager as any).progress=function(live:any,update:any){originalProgress.call(this,live,update);progress.push({...live.record.progress});};
 const first=await f.start();const ready=await f.prepare(first);
 assert.equal(ready.state,'ready',JSON.stringify(ready));
 assert.ok(f.commands.some(c=>c.includes('curl --fail')&&c.includes('.tar.gz')));
 assert.equal(f.stats().downloads,0);
 const deploying=progress.slice(progress.findIndex(p=>p.phase==='preparing_directory'));
 for(let i=0;i<deploying.length;i++){
   assert.equal(deploying[i].files_total,ready.progress?.files_total);
   assert.ok(typeof deploying[i].files_done==='number');
   if(i)assert.ok(deploying[i].files_done!>=deploying[i-1].files_done!);
 }
 assert.equal(deploying.at(-2)?.files_done,ready.progress?.files_total,'final completion must not fabricate uncounted files');
 const marker=JSON.parse(f.entries.get(f.root+'/.crossnode-runtime.json')!.data.toString());
 assert.equal(marker.node_sha256,sha(syntheticNode()));assert.equal(marker.state,'ready');
 f.manager.cancel(ready.id);const again=await f.start();assert.equal(again.state,'ready');assert.equal(again.plan?.action,'reuse');
});

test('oversized changed bridge files do not abort safe side-by-side planning', async t => {
 const f=await fixture(t,{node:false});const ready=await f.prepare(await f.start());f.manager.cancel(ready.id);
 f.entries.get(f.root+'/crossnode-mcp.mjs')!.data=Buffer.alloc(1000);
 const again=await f.start();assert.equal(again.state,'needs_setup');assert.equal(again.plan?.action,'repair_side_by_side');
 assert.equal(again.plan?.requires_node,false);
});

/** Downloads use a disposable cache, never the installed application's cache. */
async function portableTestCache(t: TestContext) {
  const fs = await import('node:fs/promises'), path = await import('node:path'), os = await import('node:os');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-onboarding-download-'));
  t.after(async () => {
    const resolved = await fs.realpath(folder);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-onboarding-download-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return folder;
}

test('two-megabyte components are hashed on the server rather than downloaded again', async t => {
 const f=await fixture(t,{node:false,component_bytes:2*1024*1024});
 const ready=await f.prepare(await f.start());assert.equal(ready.state,'ready',JSON.stringify(ready));
 assert.equal(f.stats().componentReadBytes,0);assert.ok(f.stats().remoteHashes>0);
 f.manager.cancel(ready.id);const found=await f.start();assert.equal(found.state,'ready');assert.equal(f.stats().componentReadBytes,0);
});
test('servers without checksum tools retain verified readback fallback', async t => {
 const f=await fixture(t,{node:false,hash_tool:false});const ready=await f.prepare(await f.start());
 assert.equal(ready.state,'ready',JSON.stringify(ready));assert.ok(f.stats().componentReadBytes>0);assert.ok(f.stats().binaryReadBytes>0);
});

test('onboarding lease renews only for meaningful progress, not repeated status polls', async t => {
 const f=await fixture(t,{node:false});const record=await f.start();const manager=f.manager as any;const live=manager.live.get(record.id);
 let renewals=0;const original=live.timer.refresh.bind(live.timer);live.timer.refresh=()=>{renewals++;return original();};
 const report={phase:'uploading',filename:'/owned/runtime/file',transferred_bytes:1,total_bytes:10};
 manager.progress(live,report);assert.equal(renewals,1);const first=live.record.expires_at;
 manager.progress(live,report);assert.equal(renewals,1);assert.equal(live.record.expires_at,first);
 manager.progress(live,{...report,transferred_bytes:2});assert.equal(renewals,2);
 assert.ok(Date.parse(live.record.expires_at)>Date.now()+14*60000);
});

test('CNS registration revalidates and transfers the latest receipt before normal onConnect', async t => {
  const order: string[] = [];
  let prepared = 0;
  const f = await fixture(t, { prepareRuntime: async () => {
    const generation = ++prepared;
    order.push('prepare:' + generation);
    return {
      adopt: async (id, signal) => {
        signal.throwIfAborted();
        assert.equal(f.nodes.get(id).connected, false, 'handoff precedes SSH adoption');
        order.push('adopt:' + generation);
      },
      dispose: () => { order.push('dispose:' + generation); },
    };
  } });
  const ready = await f.prepare(await f.start());
  assert.equal(ready.state, 'ready');
  assert.equal(prepared, 1);
  const writes = f.stats().writes, authentication = f.stats().authentications;
  f.nodes.onConnect = () => order.push('onConnect');
  const finished = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(finished.state, 'registered');
  assert.deepEqual(order, ['prepare:1', 'prepare:2', 'dispose:1', 'adopt:2', 'onConnect', 'dispose:2']);
  assert.equal(f.stats().writes, writes, 'final validation does not reinstall components');
  assert.equal(f.stats().authentications, authentication, 'final registration adopts the authenticated SSH client');
  await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  assert.equal(prepared, 2, 'registration replay does not repeat preparation');
  assert.equal(order.filter(value => value.startsWith('adopt:')).length, 1);
});

test('cancelling prepared onboarding releases its retained CNS receipt without adopting it', async t => {
  let disposed = 0, adopted = 0;
  const f = await fixture(t, { prepareRuntime: async () => ({
    adopt: async () => { adopted++; }, dispose: () => { disposed++; },
  }) });
  const ready = await f.prepare(await f.start());
  assert.equal(ready.state, 'ready');
  f.manager.cancel(ready.id);
  assert.equal(disposed, 1); assert.equal(adopted, 0);
  assert.equal(f.nodes.list().length, 0);
  await f.manager.close();
  assert.equal(disposed, 1, 'later close cannot dispose the same receipt twice');
});

test('failed final CNS revalidation releases the earlier receipt and never registers a node', async t => {
  let prepared = 0, disposed = 0, adopted = 0;
  const f = await fixture(t, { prepareRuntime: async () => {
    if (++prepared === 2) throw Object.assign(Error('Synthetic final handshake rejection'), { code: 'CONTROL_VERSION_MISMATCH' });
    return { adopt: async () => { adopted++; }, dispose: () => { disposed++; } };
  } });
  const ready = await f.prepare(await f.start());
  assert.equal(ready.state, 'ready');
  await assert.rejects(f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash }), { code: 'CONTROL_VERSION_MISMATCH' });
  assert.equal(disposed, 1); assert.equal(adopted, 0);
  assert.equal(f.nodes.list().length, 0);
  assert.notEqual(f.manager.get(ready.id).state, 'registered');
});

test('CNS handoff failure releases both receipts without firing normal node onConnect', async t => {
  let prepared = 0, disposed = 0, connected = 0;
  const f = await fixture(t, { prepareRuntime: async () => {
    prepared++;
    return { adopt: async () => { throw Object.assign(Error('Synthetic handoff rejection'), { code: 'NODE_CONFIG_CHANGED' }); },
      dispose: () => { disposed++; } };
  } });
  const ready = await f.prepare(await f.start());
  f.nodes.onConnect = () => { connected++; };
  await assert.rejects(f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash }), { code: 'NODE_CONFIG_CHANGED' });
  assert.equal(prepared, 2); assert.equal(disposed, 2); assert.equal(connected, 0);
  assert.equal(f.manager.get(ready.id).state, 'unknown');
  assert.equal(f.nodes.list().length, 1, 'durable registration is retained for reconciliation');
  assert.equal(f.nodes.list()[0].connected, false);
});

test('cancellation during CNS preparation disposes a late receipt instead of retaining it', async t => {
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let disposed = 0, adopted = 0;
  const f = await fixture(t, { prepareRuntime: async () => {
    entered(); await gate;
    return { adopt: async () => { adopted++; }, dispose: () => { disposed++; } };
  } });
  const record = await f.start();
  f.manager.prepare({ id: record.id, expected_plan_hash: record.plan_hash, confirm_remote_changes: true, install_node: true });
  await started;
  f.manager.cancel(record.id);
  resume();
  await f.manager.close();
  assert.equal(disposed, 1, 'receipt arriving after cancellation must be released');
  assert.equal(adopted, 0); assert.equal(f.nodes.list().length, 0);
  assert.notEqual(f.manager.get(record.id).state, 'registered');
});

test('registering an already connected node disposes temporary CNS receipts without replacing its live connection', async t => {
  let prepared = 0, adopted = 0, disposed = 0, connected = 0;
  const f = await fixture(t, { prepareRuntime: async () => {
    prepared++;
    return { adopt: async () => { adopted++; }, dispose: () => { disposed++; } };
  } });
  f.nodes.onConnect = () => { connected++; };
  const ready = await f.prepare(await f.start());
  const first = await f.manager.finish({ id: ready.id, expected_plan_hash: ready.plan_hash });
  const originalClient = f.nodes.client(first.node_id!);
  const connectedBefore = connected;
  assert.equal(adopted, 1); assert.equal(disposed, 2);
  await new Promise<void>(resolve => setImmediate(resolve));
  const channel = await f.nodes.exec(first.node_id!, '/usr/bin/node --version', { signal: AbortSignal.timeout(5000) });
  const output = await new Promise<string>((resolve, reject) => {
    let value = '';
    channel.on('data', (chunk: Buffer) => { value += chunk; });
    channel.once('error', reject);
    channel.once('close', (code: number) => code === 0 ? resolve(value) : reject(Error('Transferred SSH client closed')));
  });
  assert.match(output, /v24/);
  const found = await f.start();
  assert.equal(found.state, 'ready');
  assert.equal(found.plan?.action, 'reuse');
  const writes = f.stats().writes;
  const again = await f.manager.finish({ id: found.id, expected_plan_hash: found.plan_hash });
  assert.equal(again.node_id, first.node_id);
  assert.equal(again.already_registered, true);
  assert.equal(f.nodes.client(first.node_id!), originalClient, 'existing authenticated client must retain ownership');
  assert.equal(f.nodes.get(first.node_id!).connected, true);
  assert.equal(adopted, 1, 'temporary CNS receipt must not replace or reseed a connected controller');
  assert.equal(connected, connectedBefore, 'existing connection must not re-fire onConnect');
  assert.equal(prepared, 4, 'reuse inspection and final commit still verify CNS');
  assert.equal(disposed, 4, 'both new temporary receipts are released');
  assert.equal(f.stats().writes, writes, 're-registration does not reinstall');
});
