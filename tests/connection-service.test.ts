import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, createHash, randomUUID } from 'node:crypto';
import { createServer as tcpServer, createConnection } from 'node:net';
import { spawn, fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ssh2 from 'ssh2';
import type { Connection } from 'ssh2';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { connectionSchema } from '../packages/connection-service/src/contracts.ts';
import { ConnectionCatalogue, hostBinding } from '../packages/connection-service/src/catalogue.ts';
import { ConnectionRuntime } from '../packages/connection-service/src/runtime.ts';
import type { ConnectionTransport } from '../packages/connection-service/src/runtime.ts';
import type { RuntimeStatus } from '../packages/connection-service/src/contracts.ts';
import {
  ServiceControl,
  serviceDirectory,
  serviceCall,
  controlAddress,
} from '../packages/connection-service/src/control.ts';
import { remoteProbe } from '../packages/connection-service/src/remote-probe.ts';
import { SshConnectionTransport } from '../packages/connection-service/src/transport.ts';
import {ServiceSshBroker} from '../packages/connection-service/src/ssh-broker.ts';
import {requestErrorOutcome} from '../packages/contracts/src/request-outcome.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { ApplicationConnectionLease } from '../packages/connection-service/src/application.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const baseProfile = (config: string) =>
  connectionSchema.parse({
    version: 1,
    id: 'fixture',
    host_config_file: config,
    grant_id: 'p0-developer',
    lifetime: 'timed',
    node: {
      id: 'fixture-node',
      name: 'Synthetic SSH',
      host: '127.0.0.1',
      username: 'fixture',
      host_key_sha256: 'SHA256:' + 'a'.repeat(43),
      remote_root: '/test',
      remote_claude: '/bin/claude',
    },
    remote_directory: '/test/bridge',
    health_interval_ms: 1000,
    timeout_ms: 1000,
    retry_base_ms: 100,
    retry_max_ms: 200,
    max_attempts: 3,
  });

test('Owner reuses a verified saved node login for a real bridge and restores it after supervisor restart without a duplicate secret', {timeout:70000}, async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-node-login-'));
  const fixture=await createFixture(path.join(directory,'bridge'));
  const owner=await createFixture(path.join(directory,'owner'));
  const host=await Host.open(owner.config);const remote=await sshFixture(fixture,directory);
  const state=await serviceDirectory(path.join(directory,'service'));let service=await ServiceControl.open(state);
  const backend=new Backend(host,{connectionServiceDirectory:state});
  let holder:ApplicationConnectionLease|undefined;
  t.after(async()=>{await holder?.close();await service.close();await backend.close();await host.close();await remote.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-node-login-'));await fs.rm(directory,{recursive:true,force:true});});
  const profile=baseProfile(fixture.hostFile);profile.node.port=remote.sshPort;profile.node.host_key_sha256=remote.fingerprint;profile.timeout_ms=15000;profile.lifetime='application';
  backend.nodes.register({...profile.node,id:'saved-server'});
  await backend.nodes.connect('saved-server',{password:'test-memory-password'},undefined,{remember_credentials:true});
  backend.nodes.disconnect('saved-server');
  await serviceCall(state,'connections.register',profile);
  holder=await new ApplicationConnectionLease(state,()=>backend.connectionAuthentication.restore()).open();
  const call=async(method:string,params:any)=>((await backend.invoke({api_version:'1',request_id:randomUUID(),method,params})) as any).data;
  const status=await call('connections.credentials.status',{id:'fixture'});
  assert.equal(status.source,'node_saved');assert.equal(status.reusable,true);assert.equal(JSON.stringify(status).includes('test-memory-password'),false);
  await call('connections.start',{id:'fixture'});
  const until=async()=>{const end=Date.now()+25000;while(Date.now()<end){const s=await serviceCall(state,'connections.get',{id:'fixture'});if(s.available)return s;await delay(100);}throw new Error('Reusable bridge did not become ready');};
  await until();await holder.close();holder=undefined;await service.close();service=await ServiceControl.open(state);
  assert.equal((await serviceCall(state,'connections.get',{id:'fixture'})).status.reason,'APPLICATION_REQUIRED');
  holder=await new ApplicationConnectionLease(state,()=>backend.connectionAuthentication.restore()).open();
  const restored=await until();assert.equal(restored.status.health.mcp,true);
  const files=await fs.readdir(path.join(state,'ssh-credentials')).catch(()=>[]);assert.equal(files.length,0);
  assert.equal((await backend.nodes.credentialStatus('saved-server')).saved,true);
});

test('Application lifetime keeps a real SSH/MCP bridge alive beyond original expiry and closes it on exit or lost heartbeat', {timeout:100000}, async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-app-bridge-'));
  const fixture=await createFixture(path.join(directory,'fixture'));
  fixture.config.grants[0].expires_at=new Date(Date.now()-1000).toISOString();
  await fs.writeFile(fixture.hostFile,JSON.stringify(fixture.config));
  const remote=await sshFixture(fixture,directory);
  const state=await serviceDirectory(path.join(directory,'service'));
  let service=await ServiceControl.open(state);
  let holder:ApplicationConnectionLease|undefined;
  t.after(async()=>{await holder?.close();await service.close();await remote.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-app-bridge-'));await fs.rm(directory,{recursive:true,force:true});});
  const profile=baseProfile(fixture.hostFile);delete profile.lifetime;
  profile.node.port=remote.sshPort;profile.node.host_key_sha256=remote.fingerprint;profile.timeout_ms=15000;
  await serviceCall(state,'connections.register',profile);
  const waiting=await serviceCall(state,'connections.start',{id:'fixture',credentials:{password:'test-memory-password'}});
  assert.equal(waiting.status.reason,'APPLICATION_REQUIRED');assert.equal(remote.probes,0);
  const until=async(predicate:(s:any)=>boolean,timeout=25000)=>{
    const end=Date.now()+timeout;while(Date.now()<end){const s=await serviceCall(state,'connections.get',{id:'fixture'});if(predicate(s))return s;await delay(100);}throw new Error('Application bridge did not reach expected state');
  };
  holder=await new ApplicationConnectionLease(state).open();
  const ready=await until(s=>s.available);
  assert.equal(ready.effective_expires_at,null);assert.equal(ready.status.expiry_warning,false);
  assert.ok(Date.parse(ready.expires_at)>Date.now()+30*60000);assert.ok(remote.probes>0);
  await holder.close();holder=undefined;
  const stopped=await until(s=>!s.worker_alive);assert.equal(stopped.available,false);assert.equal(stopped.status.reason,'APPLICATION_CLOSED');
  holder=await new ApplicationConnectionLease(state).open();await until(s=>s.available);
  await holder.close();holder=undefined;
  const lost=randomUUID();await serviceCall(state,'application.attach',{id:lost});await until(s=>s.available);
  await until(s=>!s.worker_alive&&s.status.reason==='APPLICATION_CLOSED',45000);
  await assert.rejects(serviceCall(state,'application.heartbeat',{id:lost}),{code:'NOT_FOUND'});
  await service.close();service=await ServiceControl.open(state);
  const recovered=await serviceCall(state,'connections.get',{id:'fixture'});
  assert.equal(recovered.available,false);assert.equal(recovered.worker_alive,false);assert.equal(recovered.status.reason,'APPLICATION_REQUIRED');
});

test('Connection loop retries transient failures but never replays operations or retries authentication/identity failures', async () => {
  let connections = 0,
    probes = 0,
    closed = false;
  const statuses: RuntimeStatus[] = [];
  const health = { host: true, ssh: true, tunnel: true, mcp: true, grant: true };
  const transport: ConnectionTransport = {
    connect: async () => {
      connections++;
      if (connections === 1) throw new CrossnodeError('SSH_TIMEOUT', 'synthetic secret omitted');
    },
    probe: async () => {
      probes++;
      return health;
    },
    disconnect: async () => {},
    close: async () => {
      closed = true;
    },
    grantState: () => ({
      expires_at: new Date(Date.now() + 60000).toISOString(),
      revoked: false,
      unresolved: 1,
    }),
  };
  let runtime: ConnectionRuntime;
  runtime = new ConnectionRuntime(
    baseProfile(path.join(root, 'host.json')),
    transport,
    (status) => {
      statuses.push(status);
      if (status.state === 'degraded') runtime.stop();
    },
    async (_ms, signal) => {
      signal.throwIfAborted();
    },
  );
  await runtime.run();
  assert.equal(connections, 2);
  assert.equal(probes, 1);
  assert.equal(closed, true);
  assert.ok(statuses.some((s) => s.state === 'backoff' && s.attempt === 1));
  assert.ok(statuses.some((s) => s.state === 'degraded' && s.reason === 'OPERATIONS_UNRESOLVED'));
  assert.equal(JSON.stringify(statuses).includes('synthetic secret'), false);
  for (const [code, state] of [
    ['SSH_AUTH_FAILED', 'auth_required'],
    ['SSH_HOST_KEY_MISMATCH', 'blocked'],
    ['GRANT_EXPIRED', 'expired'],
  ] as const) {
    let count = 0;
    const denied = new ConnectionRuntime(
      baseProfile(path.join(root, 'host.json')),
      {
        ...transport,
        connect: async () => {
          count++;
          throw new CrossnodeError(code, 'private');
        },
      },
      () => {},
      async () => {},
    );
    await denied.run();
    assert.equal(count, 1);
    assert.equal(denied.status.state, state);
  }
});

test('Catalogue persists desired state, bounded audit, binding and idempotent explicit renewal', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-catalogue-'));
  const filename = path.join(dir, 'connections.sqlite');
  let catalogue = new ConnectionCatalogue(filename);
  try {
    const profile = baseProfile(path.join(dir, 'host.json'));
    catalogue.register(profile, 'binding', new Date(Date.now() + 60000).toISOString());
    catalogue.desired('fixture', 'running');
    catalogue.bindPort('fixture', 32100);
    assert.throws(() => catalogue.bindPort('fixture', 32101), { code: 'REMOTE_BINDING_CHANGED' });
    const until = new Date(Date.now() + 120000).toISOString();
    const first = catalogue.renew('fixture', 1, until, 'renew-1');
    assert.deepEqual(catalogue.renew('fixture', 1, until, 'renew-1'), first);
    assert.throws(() => catalogue.renew('fixture', 1, until, 'renew-2'), {
      code: 'VERSION_CONFLICT',
    });
    assert.throws(
      () => catalogue.renew('fixture', 2, new Date(Date.now() + 90000000).toISOString(), 'renew-3'),
      { code: 'INVALID_REQUEST' },
    );
    catalogue.close();
    catalogue = new ConnectionCatalogue(filename);
    assert.equal(catalogue.get('fixture').desired, 'running');
    assert.equal(catalogue.get('fixture').revision, 2);
    assert.equal(catalogue.events().events.filter((e) => e.kind === 'grant.renewed').length, 1);
    const a = { grants: [{ expires_at: 'old', modes: ['read'] }] };
    assert.equal(hostBinding(a), hostBinding({ grants: [{ expires_at: 'new', modes: ['read'] }] }));
    assert.equal(
      hostBinding(a),
      hostBinding({ grants: [{ expires_at: 'new', modes: ['read'], visual_origins: [] }] }),
    );
    assert.notEqual(
      hostBinding(a),
      hostBinding({
        grants: [
          { expires_at: 'new', modes: ['read'], visual_origins: ['https://belay.coldsmirk.com'] },
        ],
      }),
    );
    assert.notEqual(
      hostBinding(a),
      hostBinding({ grants: [{ expires_at: 'old', modes: ['read', 'edit'] }] }),
    );
  } finally {
    catalogue.close();
    assert.equal(await fs.realpath(dir), path.resolve(dir));
    assert.ok(path.basename(dir).startsWith('crossnode-catalogue-'));
    await fs.rm(dir, { recursive: true });
  }
});

async function sshFixture(fixture: Awaited<ReturnType<typeof createFixture>>, directory: string,additional:Awaited<ReturnType<typeof createFixture>>[]=[]) {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1' })
    .toString();
  const parsed = ssh2.utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  const fingerprint =
    'SHA256:' +
    createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
  const privateKeyFile = path.join(directory, 'ssh-fixture-key');
  await fs.writeFile(privateKeyFile, key, { mode: 0o600 });
  const clients = new Set<Connection>();
  const forwards = new Set<ReturnType<typeof tcpServer>>();
  const sockets = new Set<ReturnType<typeof createConnection>>();
  const files: Record<string, Buffer> = {};
  const bridges=new Map<string,{port:number;localBridge:string}>();
  for(const [i,item] of [fixture,...additional].entries()){
  const reservation = tcpServer();
  await new Promise<void>((r) => reservation.listen(0, '127.0.0.1', r));
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>((r) => reservation.close(() => r()));
  const remoteDirectory = i===0?'/test/bridge':'/test/bridge-'+i;
  const bridge = {
    endpoint: 'http://127.0.0.1:' + port,
    token_file: remoteDirectory + '/capability.token',
  };
  const localBridge = path.join(directory, 'probe-bridge-'+i+'.json');
  await fs.writeFile(
    localBridge,
    JSON.stringify({ endpoint: bridge.endpoint, token_file: item.tokenFile }),
  );
  files[remoteDirectory+'/bridge.json']=Buffer.from(JSON.stringify(bridge));
  files[remoteDirectory+'/capability.token']=Buffer.from(item.token);
  bridges.set(remoteDirectory,{port,localBridge});
  }
  const port=bridges.get('/test/bridge')!.port;
  let probeCount = 0;
  let sftpChannels = 0;
  let totalClients=0;
  const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
    totalClients++;
    clients.add(client);
    client.on('error', () => {});
    const owned = new Set<ReturnType<typeof tcpServer>>();
    client.on('close', () => {
      clients.delete(client);
      for (const forward of owned) {
        forward.close();
        forwards.delete(forward);
      }
    });
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'test-memory-password') {
        ctx.accept();
        return;
      }
      if (
        ctx.method === 'publickey' &&
        ctx.key.data.equals(parsed.getPublicSSH()) &&
        (!ctx.signature || parsed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo))
      ) {
        ctx.accept();
        return;
      }
      ctx.reject();
    });
    client.on('request', (accept, reject, name, info) => {
      if (name === 'cancel-tcpip-forward') {
        for (const forward of owned) if((forward.address() as any)?.port===info.bindPort){forward.close();owned.delete(forward);forwards.delete(forward);}
        accept?.();
        return;
      }
      if (name !== 'tcpip-forward' || info.bindAddr !== '127.0.0.1' || ![...bridges.values()].some(b=>b.port===info.bindPort)) {
        reject?.();
        return;
      }
      const forward = tcpServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
        client.forwardOut(
          '127.0.0.1',
          info.bindPort,
          '127.0.0.1',
          socket.remotePort ?? 10000,
          (error, channel) => {
            if (error) {
              socket.destroy();
              return;
            }
            socket.pipe(channel).pipe(socket);
            channel.on('error', () => socket.destroy());
            socket.on('close', () => channel.destroy());
            channel.on('close', () => socket.destroy());
          },
        );
      });
      forward.once('error', () => reject?.());
      forward.listen(info.bindPort, '127.0.0.1', () => {
        forwards.add(forward);
        owned.add(forward);
        accept?.(info.bindPort);
      });
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('sftp', (acceptSftp) => {
        sftpChannels++;
        const sftp = acceptSftp(),
          handles = new Map<number, Buffer>();
        let next = 0;
        sftp.on('OPEN', (requestId, filename) => {
          const file = files[filename];
          if (!file) {
            sftp.status(requestId, 2);
            return;
          }
          const n = ++next,
            handle = Buffer.alloc(4);
          handle.writeUInt32BE(n);
          handles.set(n, file);
          sftp.handle(requestId, handle);
        });
        sftp.on('FSTAT', (requestId, handle) => {
          const file = handles.get(handle.readUInt32BE());
          file
            ? sftp.attrs(requestId, {
                mode: 0o100600,
                size: file.length,
                uid: 1,
                gid: 1,
                atime: 0,
                mtime: 0,
              })
            : sftp.status(requestId, 2);
        });
        sftp.on('READ', (requestId, handle, offset, length) => {
          const file = handles.get(handle.readUInt32BE());
          if (!file) sftp.status(requestId, 2);
          else if (offset >= file.length) sftp.status(requestId, 1);
          else sftp.data(requestId, file.subarray(offset, offset + length));
        });
        sftp.on('CLOSE', (requestId, handle) => {
          handles.delete(handle.readUInt32BE());
          sftp.status(requestId, 0);
        });
      });
      session.on('exec', (acceptExec, reject, info) => {
        const bridge=[...bridges].find(([remoteDirectory])=>info.command.includes(remoteDirectory+'/crossnode-mcp.mjs'))?.[1];
        if (
          !info.command.includes('crossnode-health') ||
          !bridge
        ) {
          reject?.();
          return;
        }
        probeCount++;
        const stream = acceptExec();
        // A real MCP subprocess talks through the real SSH reverse tunnel to Host.
        // Only the simulated Linux exec filesystem paths are substituted here.
        const child = spawn(
          process.execPath,
          ['-e', remoteProbe, path.join(root, 'dist/remote/crossnode-mcp.mjs'), bridge.localBridge],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        child.stdout.pipe(stream, { end: false });
        child.stderr.resume();
        child.on('error', () => {
          stream.exit(2);
          stream.end();
        });
        child.on('close', (code) => {
          stream.exit(code ?? 2);
          stream.end();
        });
        stream.on('close', () => child.kill());
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const sshPort = (server.address() as { port: number }).port;
  return {
    privateKeyFile,
    port,
    sshPort,
    fingerprint,
    get clients(){return clients.size;},
    get totalClients(){return totalClients;},
    get sftpChannels(){return sftpChannels;},
    get probes() {
      return probeCount;
    },
    drop: () => {
      for (const c of clients) c.end();
      for (const s of sockets) s.destroy();
    },
    close: async () => {
      for (const c of clients) c.end();
      for (const s of sockets) s.destroy();
      for (const f of forwards) f.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test('Server node owns both bridge channels: disconnect cascades, survives service restart, and explicit reconnect restores only its children',{timeout:90000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-parent-node-'));
  const a=await createFixture(path.join(directory,'a')),b=await createFixture(path.join(directory,'b')),owner=await createFixture(path.join(directory,'owner'));
  const remote=await sshFixture(a,directory,[b]);const state=await serviceDirectory(path.join(directory,'service'));let service=await ServiceControl.open(state);
  const host=await Host.open(owner.config),backend=new Backend(host,{connectionServiceDirectory:state});
  t.after(async()=>{await backend.close();await host.close();await service.close();await remote.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-parent-node-'));await fs.rm(directory,{recursive:true,force:true});});
  const call=async(method:string,params:any={})=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const base=baseProfile(a.hostFile);base.node.port=remote.sshPort;base.node.host_key_sha256=remote.fingerprint;base.timeout_ms=15000;
  backend.nodes.register({...base.node,id:'parent-server'});
  const other=backend.nodes.register({...base.node,id:'unrelated-server',host_key_sha256:'SHA256:'+'c'.repeat(43)});
  await serviceCall(state,'service.nodes.register',{node:backend.nodes.config('parent-server'),stopped:false});
  for(const [i,fixture] of [a,b].entries()){
    const profile={...base,id:'child-'+i,host_config_file:fixture.hostFile,remote_directory:i===0?'/test/bridge':'/test/bridge-'+i};
    await serviceCall(state,'connections.register',profile);await serviceCall(state,'connections.start',{id:profile.id,credentials:{password:'test-memory-password'}});
  }
  const until=async(predicate:(rows:any[])=>boolean)=>{for(let n=0;n<250;n++){const rows=await serviceCall(state,'connections.list');if(predicate(rows))return rows;await delay(100);}throw new Error('Parent-node bridge lifecycle timeout');};
  await until(rows=>rows.every(row=>row.available));
  assert.equal(backend.nodes.live.has('parent-server'),false);
  const list=await call('nodes.list');assert.equal(list.find((n:any)=>n.id==='parent-server').connected,true);assert.equal(list.find((n:any)=>n.id==='parent-server').lifecycle.bridge_connected,true);
  assert.equal(list.find((n:any)=>n.id===other.id).connected,false);
  await call('nodes.disconnect',{node_id:'parent-server'});
  const stopped=await until(rows=>rows.every(row=>!row.worker_alive));assert.ok(stopped.every((row:any)=>!row.available&&row.status.reason==='NODE_STOPPED'&&row.parent_enabled===false));
  assert.equal((await call('nodes.list')).find((n:any)=>n.id==='parent-server').lifecycle.state,'stopped');
  await assert.rejects(call('nodes.ensure',{node_id:'parent-server'}),{code:'NODE_STOPPED'});
  await assert.rejects(call('connections.retry',{id:'child-0',credentials:{password:'test-memory-password'}}),{code:'NODE_STOPPED'});
  await service.close();await call('nodes.disconnect',{node_id:'parent-server'});service=await ServiceControl.open(state);
  assert.ok((await serviceCall(state,'connections.list')).every((row:any)=>!row.available&&!row.worker_alive&&row.status.reason==='NODE_STOPPED'));
  const retry=await serviceCall(state,'connections.retry',{id:'child-0',credentials:{password:'test-memory-password'}});assert.equal(retry.parent_enabled,false);assert.equal(retry.available,false);
  await call('nodes.connect',{node_id:'parent-server',credentials:{password:'test-memory-password'},remember_credentials:true});
  const restored=await until(rows=>rows.every(row=>row.available));assert.ok(restored.every((row:any)=>row.parent_node_id==='parent-server'));
  assert.equal((await call('nodes.list')).find((n:any)=>n.id==='parent-server').connected,true);
  assert.equal(backend.nodes.poolStatus(other.id).manually_stopped,false);
  await call('connections.stop',{id:'child-0'});await until(rows=>!rows[0].worker_alive&&rows[1].available);
  assert.equal((await call('nodes.list')).find((n:any)=>n.id==='parent-server').connected,true);
  await assert.rejects(call('nodes.remove',{node_id:'parent-server'}),{code:'BUSY'});
});

test('Two real bridge workers share one server pool and stopping one preserves the other Host and grant',{timeout:60000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shared-pool-'));
  const a=await createFixture(path.join(directory,'a')),b=await createFixture(path.join(directory,'b'));
  const remote=await sshFixture(a,directory,[b]);const state=await serviceDirectory(path.join(directory,'service')),service=await ServiceControl.open(state);
  t.after(async()=>{await service.close();await remote.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-shared-pool-'));await fs.rm(directory,{recursive:true,force:true});});
  for(const [i,fixture] of [a,b].entries()){
    const profile=baseProfile(fixture.hostFile);profile.id='pool-'+i;profile.node.port=remote.sshPort;profile.node.host_key_sha256=remote.fingerprint;profile.remote_directory=i===0?'/test/bridge':'/test/bridge-'+i;profile.timeout_ms=15000;
    await serviceCall(state,'connections.register',profile);
    await serviceCall(state,'connections.start',{id:profile.id,credentials:{password:'test-memory-password'}});
  }
  const until=async(predicate:(rows:any[])=>boolean)=>{const end=Date.now()+30000;while(Date.now()<end){const rows=await serviceCall(state,'connections.list');if(predicate(rows))return rows;await delay(100);}throw new Error('Pooled bridges did not reach expected state');};
  const ready=await until(rows=>rows.every(r=>r.available));assert.notEqual(ready[0].worker_pid,ready[1].worker_pid);
  const pools=await serviceCall(state,'service.pools');assert.equal(pools.length,1);assert.deepEqual(pools[0].bridge_leases.sort(),['pool-0','pool-1']);assert.ok(remote.clients<=2);assert.ok(remote.totalClients<=2);
  const retired = {server_id:pools[0].node_id,expected_revision:0,policy:{...pools[0].policy,max_connections:2}};
  await assert.rejects(serviceCall(state,'service.pool.configure',retired),error=>{
    assert.equal((error as any).code,'UPGRADE_REQUIRED');
    assert.equal(requestErrorOutcome(error),'rejected');
    return true;
  });
  // Pool tuning was retired. The supported transition still advances the
  // policy revision and rejects stale intent without releasing either borrower.
  const nodes=service.manager.transportPools.nodes;
  const updated=nodes.clearLegacyPoolLimits(pools[0].node_id,0);
  assert.equal(updated.revision,1);
  assert.throws(()=>nodes.clearLegacyPoolLimits(pools[0].node_id,0),error=>{
    assert.equal((error as any).code,'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error),'rejected');
    return true;
  });
  assert.deepEqual((await serviceCall(state,'service.pools'))[0].bridge_leases.sort(),['pool-0','pool-1']);
  await serviceCall(state,'connections.stop',{id:'pool-0'});const remaining=await until(rows=>!rows[0].worker_alive&&rows[1].available);
  assert.equal(remaining[1].status.health.mcp,true);assert.ok(remote.clients>=1);
  const after=await serviceCall(state,'service.pools');assert.deepEqual(after[0].bridge_leases,['pool-1']);
  await serviceCall(state,'connections.stop',{id:'pool-1'});await until(rows=>rows.every(r=>!r.worker_alive));
  const end=Date.now()+5000;while(remote.clients&&Date.now()<end)await delay(50);assert.equal(remote.clients,0);
});

test('Cancelling one shared handshake preserves another borrower and manual node stop blocks automatic revival',{timeout:30000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-pool-handshake-')),fixture=await createFixture(path.join(directory,'fixture'));
  const remote=await sshFixture(fixture,directory),broker=new ServiceSshBroker(directory);
  t.after(async()=>{await broker.close();await remote.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-pool-handshake-'));await fs.rm(directory,{recursive:true,force:true});});
  const profile=baseProfile(fixture.hostFile);profile.node.port=remote.sshPort;profile.node.host_key_sha256=remote.fingerprint;
  const a=broker.request('a',profile,{password:'test-memory-password'},'connect',{},()=>{});
  const b=broker.request('b',profile,{password:'test-memory-password'},'connect',{},()=>{});
  const cancelled=assert.rejects(a,{code:'CANCELLED'});await broker.release('a');await cancelled;await b;
  assert.equal(remote.totalClients,1);assert.deepEqual(broker.status()[0].bridge_leases,['b']);
  const key=broker.status()[0].node_id;broker.nodes.disconnect(key,true);await assert.rejects(broker.nodes.ensureConnected(key),{code:'NODE_STOPPED'});
  await broker.nodes.connect(key,{password:'test-memory-password'});assert.equal(broker.nodes.poolStatus(key).manually_stopped,false);
  broker.nodes.disconnect(key,true);
  assert.equal(broker.nodes.db.prepare('SELECT manually_stopped FROM node_connection_intent WHERE node_id=?').get(key)?.manually_stopped,1);
});

test(
  'Managed service owns Host, probes real MCP over SSH, reconnects, restarts crashed worker, renews and stops without replay',
  { timeout: 80000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const server = await sshFixture(fixture, directory);
    const state = await serviceDirectory(path.join(directory, 'service'));
    const service = await ServiceControl.open(state);
    t.after(async () => {
      await service.close();
      await server.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.ok(path.basename(directory).startsWith('crossnode-service-'));
      await fs.rm(directory, { recursive: true });
    });
    const profile = baseProfile(fixture.hostFile);
    profile.node.port = server.sshPort;
    profile.node.host_key_sha256 = server.fingerprint;
    profile.timeout_ms = 15000;
    await serviceCall(state, 'connections.register', profile);
    await serviceCall(state, 'connections.start', {
      id: 'fixture',
      credentials: { password: 'test-memory-password' },
    });
    async function until(predicate: (value: any) => boolean) {
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        const status = await serviceCall(state, 'connections.get', { id: 'fixture' });
        if (predicate(status)) return status;
        await delay(100);
      }
      const last = await serviceCall(state, 'connections.get', { id: 'fixture' });
      throw new Error('Service state timeout: ' + JSON.stringify(last.status));
    }
    const ready = await until((s) => s.available);
    assert.deepEqual(ready.status.health, {
      host: true,
      ssh: true,
      tunnel: true,
      mcp: true,
      grant: true,
    });
    assert.ok(server.probes > 0);
    assert.equal(server.sftpChannels, 1, 'initial bridge metadata uses one SFTP channel');
    await assert.rejects(ServiceControl.open(state), { code: 'BUSY' });
    const bridge = new BridgeClient({
      endpoint: 'http://127.0.0.1:' + server.port,
      token_file: fixture.tokenFile,
    });
    const edit = (await bridge.call('changes_apply', {
      idempotency_key: 'once-only',
      files: [{ path: 'service.txt', expected_hash: null, content: 'exactly once' }],
    })) as any;
    assert.equal(edit.data.status, 'succeeded');
    const lookup = await serviceCall(state, 'connections.lookup', {
      id: 'fixture',
      idempotency_key: 'once-only',
    });
    assert.equal(lookup.operation.id, edit.data.id);
    assert.equal(lookup.replay_allowed, false);
    const beforeProbe = server.probes;
    server.drop();
    await until((s) => s.available && server.probes > beforeProbe);
    const pid = ready.worker_pid;
    process.kill(pid);
    const recovered = await until((s) => s.available && s.worker_pid !== pid);
    assert.equal(await fs.readFile(path.join(fixture.root, 'service.txt'), 'utf8'), 'exactly once');
    const same = await serviceCall(state, 'connections.lookup', {
      id: 'fixture',
      idempotency_key: 'once-only',
    });
    assert.equal(same.operation.id, edit.data.id);
    const untilDate = new Date(Date.now() + 5 * 3600000).toISOString();
    const renewed = await serviceCall(state, 'connections.renew', {
      id: 'fixture',
      expected_revision: 1,
      expires_at: untilDate,
      request_id: 'lease-1',
    });
    assert.equal(renewed.runtime_applied, true);
    assert.equal((await serviceCall(state, 'connections.get', { id: 'fixture' })).revision, 2);
    const events = await serviceCall(state, 'connections.events', {});
    assert.ok(
      events.events.some((e: any) => e.kind === 'worker.exited' && e.details.intentional === false),
    );
    assert.equal(JSON.stringify(events).includes('test-memory-password'), false);
    const bytes = await fs.readFile(path.join(state, 'connections.sqlite'));
    assert.equal(bytes.includes(Buffer.from('test-memory-password')), false);
    await serviceCall(state, 'connections.stop', { id: 'fixture' });
    assert.equal((await serviceCall(state, 'connections.get', { id: 'fixture' })).available, false);
    assert.equal(
      (
        await serviceCall(state, 'connections.lookup', {
          id: 'fixture',
          idempotency_key: 'missing',
        })
      ).found,
      false,
    );
    assert.equal(recovered.status.unresolved_operations, 0);
  },
);

test('Direct transport reads fixed metadata on one SFTP channel and confirms the real MCP workspace', { timeout: 25000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-direct-metadata-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const server = await sshFixture(fixture, directory);
  const profile = baseProfile(fixture.hostFile);
  profile.node.port = server.sshPort;
  profile.node.host_key_sha256 = server.fingerprint;
  profile.timeout_ms = 15000;
  const transport = new SshConnectionTransport(profile, { password: 'test-memory-password' },
    hostBinding(fixture.config), fixture.config.grants[0].expires_at, () => {});
  t.after(async () => {
    await transport.close(); await server.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-direct-metadata-'));
    await fs.rm(directory, { recursive: true });
  });
  const started = performance.now();
  await transport.open();
  await transport.connect(new AbortController().signal);
  assert.equal(server.sftpChannels, 1);
  assert.deepEqual(await transport.probe(new AbortController().signal), {
    host: true, ssh: true, tunnel: true, mcp: true, grant: true,
  });
  t.diagnostic('Synthetic local SSH cold transport+MCP duration_ms=' + Math.round(performance.now() - started));
});

test(
  'Local service control rejects missing auth and startup without password remains auth_required',
  { timeout: 20000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-auth-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const state = await serviceDirectory(path.join(directory, 'service'));
    let service = await ServiceControl.open(state);
    t.after(async () => {
      await service.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.ok(path.basename(directory).startsWith('crossnode-service-auth-'));
      await fs.rm(directory, { recursive: true });
    });
    await serviceCall(state, 'connections.register', baseProfile(fixture.hostFile));
    const result = await serviceCall(state, 'connections.start', { id: 'fixture' });
    assert.equal(result.status.state, 'auth_required');
    assert.equal(result.worker_pid, null);
    const response = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(controlAddress(state));
      let text = '';
      socket.on('error', reject);
      socket.on('connect', () =>
        socket.write(
          JSON.stringify({ token: 'invalid', method: 'service.stop', params: {} }) + '\n',
        ),
      );
      socket.on('data', (b) => (text += b));
      socket.on('end', () => resolve(text));
    });
    assert.equal(JSON.parse(response).error.code, 'AUTH_REQUIRED');
    assert.equal((await serviceCall(state, 'service.status')).status, 'running');
    await service.close();
    service = await ServiceControl.open(state);
    const recovered = await serviceCall(state, 'connections.get', { id: 'fixture' });
    assert.equal(recovered.status.state, 'auth_required');
    assert.equal(recovered.desired, 'running');
    assert.equal(recovered.worker_alive, false);
    assert.equal(recovered.available, false);
  },
);

test(
  'Private-key connection recovers supervisor restart; restart never replays uncertain operations; revocation is permanent',
  { timeout: 60000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-key-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const server = await sshFixture(fixture, directory);
    const state = await serviceDirectory(path.join(directory, 'service'));
    let service = await ServiceControl.open(state);
    t.after(async () => {
      await service.close();
      await server.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.ok(path.basename(directory).startsWith('crossnode-service-key-'));
      await fs.rm(directory, { recursive: true });
    });
    const profile = baseProfile(fixture.hostFile);
    profile.node.port = server.sshPort;
    profile.node.host_key_sha256 = server.fingerprint;
    profile.node.private_key_file = server.privateKeyFile;
    profile.timeout_ms = 15000;
    profile.coordination_lock_file = path.join(directory, 'project-binding.lock');
    const host = await Host.open(fixture.config);
    const uncertain = host.store.create('p0-developer', 'changes_apply', 'uncertain-no-replay', {
      files: [{ path: 'never-write.txt', expected_hash: null, content: 'must not be replayed' }],
    }).operation;
    await host.close();
    await serviceCall(state, 'connections.register', profile);
    await serviceCall(state, 'connections.start', { id: 'fixture' });
    async function until(predicate: (value: any) => boolean) {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const s = await serviceCall(state, 'connections.get', { id: 'fixture' });
        if (predicate(s)) return s;
        await delay(100);
      }
      throw new Error(
        'Connection state timeout: ' +
          JSON.stringify((await serviceCall(state, 'connections.get', { id: 'fixture' })).status),
      );
    }
    const ready = await until((s) => s.available);
    assert.equal(ready.status.state, 'degraded');
    assert.equal(ready.status.unresolved_operations, 1);
    const lookup = await serviceCall(state, 'connections.lookup', {
      id: 'fixture',
      idempotency_key: 'uncertain-no-replay',
    });
    assert.equal(lookup.operation.id, uncertain.id);
    assert.equal(lookup.operation.status, 'unknown');
    assert.equal(lookup.requires_reconciliation, true);
    await assert.rejects(fs.access(path.join(fixture.root, 'never-write.txt')));
    await service.close();
    await assert.rejects(fs.access(profile.coordination_lock_file));
    service = await ServiceControl.open(state);
    const restored = await until((s) => s.available);
    assert.notEqual(restored.worker_pid, ready.worker_pid);
    assert.ok(
      (await serviceCall(state, 'connections.events', {})).events.some(
        (e: any) => e.kind === 'supervisor.recovered',
      ),
    );
    const revoked = await serviceCall(state, 'connections.revoke', { id: 'fixture' });
    assert.equal(revoked.status.state, 'revoked');
    assert.equal(revoked.worker_alive, false);
    await assert.rejects(
      serviceCall(state, 'connections.renew', {
        id: 'fixture',
        expected_revision: 1,
        expires_at: new Date(Date.now() + 5 * 3600000).toISOString(),
        request_id: 'denied-renew',
      }),
      { code: 'GRANT_REVOKED' },
    );
    await serviceCall(state, 'connections.start', { id: 'fixture' });
    const denied = await until((s) => !s.worker_alive && s.status?.reason === 'GRANT_REVOKED');
    assert.equal(denied.available, false);
  },
);

test(
  'DPAPI-saved SSH password restores the managed connection after supervisor restart and forgetting requires authentication again',
  { skip: process.platform !== 'win32', timeout: 120000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-saved-password-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const server = await sshFixture(fixture, directory);
    const state = await serviceDirectory(path.join(directory, 'service'));
    let service = await ServiceControl.open(state);
    t.after(async () => {
      await service.close();
      await server.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-service-saved-password-'));
      await fs.rm(directory, { recursive: true });
    });
    const profile = baseProfile(fixture.hostFile);
    profile.node.port = server.sshPort;
    profile.node.host_key_sha256 = server.fingerprint;
    profile.timeout_ms = 15000;
    profile.coordination_lock_file = path.join(directory, 'saved-password-project-binding.lock');
    await serviceCall(state, 'connections.register', profile);
    const initial = await serviceCall(state, 'connections.credentials.status', { id: 'fixture' });
    assert.equal(initial.available, true);
    assert.equal(initial.saved, false);
    assert.equal(
      profile.node.private_key_file,
      undefined,
      'Password recovery must not use a private key fallback',
    );
    await serviceCall(state, 'connections.start', {
      id: 'fixture',
      credentials: { password: 'test-memory-password' },
      remember_credentials: true,
    });
    async function until(predicate: (value: any) => boolean) {
      const deadline = Date.now() + 40000;
      while (Date.now() < deadline) {
        const current = await serviceCall(state, 'connections.get', { id: 'fixture' });
        if (predicate(current)) return current;
        await delay(100);
      }
      const last = await serviceCall(state, 'connections.get', { id: 'fixture' });
      throw new Error(
        'Saved-password connection state timeout: ' +
          JSON.stringify({
            state: last.status?.state,
            reason: last.status?.reason,
            credential_save: last.credential_save,
          }),
      );
    }
    const ready = await until((s) => s.available && s.credential_save?.state === 'saved');
    const saved = await serviceCall(state, 'connections.credentials.status', { id: 'fixture' });
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.fields, ['password']);
    assert.equal(JSON.stringify(saved).includes('test-memory-password'), false);
    const vaultDirectory = path.join(state, 'ssh-credentials');
    const encryptedFiles = await fs.readdir(vaultDirectory);
    assert.equal(encryptedFiles.length, 1);
    const encrypted = await fs.readFile(path.join(vaultDirectory, encryptedFiles[0]));
    assert.equal(encrypted.includes(Buffer.from('test-memory-password')), false);
    assert.equal(
      encrypted.includes(Buffer.from(Buffer.from('test-memory-password').toString('base64'))),
      false,
    );

    await service.close();
    service = await ServiceControl.open(state);
    // No start/retry call and no password after restart: recover must unlock DPAPI itself.
    const restored = await until((s) => s.available);
    assert.notEqual(restored.worker_pid, ready.worker_pid);
    assert.deepEqual(restored.status.health, {
      host: true,
      ssh: true,
      tunnel: true,
      mcp: true,
      grant: true,
    });
    assert.equal(
      (await serviceCall(state, 'connections.credentials.status', { id: 'fixture' })).saved,
      true,
    );
    assert.equal(
      await fs.readFile(path.join(vaultDirectory, encryptedFiles[0]), 'utf8'),
      encrypted.toString('utf8'),
    );
    const events = (await serviceCall(state, 'connections.events', {})).events;
    assert.ok(events.some((event: { kind: string }) => event.kind === 'credentials.saved'));
    assert.ok(events.some((event: { kind: string }) => event.kind === 'supervisor.recovered'));
    assert.equal(JSON.stringify(events).includes('test-memory-password'), false);

    const forgotten = await serviceCall(state, 'connections.credentials.forget', { id: 'fixture' });
    assert.equal(forgotten.forgotten, true);
    assert.equal(
      (await serviceCall(state, 'connections.credentials.status', { id: 'fixture' })).saved,
      false,
    );
    await serviceCall(state, 'connections.stop', { id: 'fixture' });
    const denied = await serviceCall(state, 'connections.start', { id: 'fixture' });
    assert.equal(denied.status?.state, 'auth_required');
    assert.equal(denied.worker_alive, false);
    await service.close();
    service = await ServiceControl.open(state);
    const stillDenied = await serviceCall(state, 'connections.get', { id: 'fixture' });
    assert.equal(stillDenied.status?.state, 'auth_required');
    assert.equal(stillDenied.available, false);
    assert.equal(stillDenied.worker_alive, false);
  },
);

test('Expiry terminates the transport and retry budget stops repeated outages', async () => {
  let expires = Date.now() + 1000,
    connects = 0,
    disconnected = 0,
    closed = 0;
  const transport: ConnectionTransport = {
    connect: async () => {
      connects++;
    },
    probe: async () => ({ host: true, ssh: true, tunnel: true, mcp: true, grant: true }),
    disconnect: async () => {
      disconnected++;
    },
    close: async () => {
      closed++;
    },
    grantState: () => ({
      expires_at: new Date(expires).toISOString(),
      revoked: false,
      unresolved: 0,
    }),
  };
  const runtime = new ConnectionRuntime(
    baseProfile(path.join(root, 'host.json')),
    transport,
    () => {},
    async () => {
      expires = Date.now() - 1;
    },
  );
  await runtime.run();
  assert.equal(runtime.status.state, 'expired');
  assert.equal(closed, 1);
  assert.equal(disconnected, 1);
  assert.equal(connects, 1);
  let attempts = 0;
  const retry = new ConnectionRuntime(
    baseProfile(path.join(root, 'host.json')),
    {
      ...transport,
      grantState: () => ({
        expires_at: new Date(Date.now() + 60000).toISOString(),
        revoked: false,
        unresolved: 0,
      }),
      connect: async () => {
        attempts++;
        throw new CrossnodeError('SSH_TIMEOUT', 'private');
      },
    },
    () => {},
    async () => {},
  );
  await retry.run();
  assert.equal(attempts, 3);
  assert.equal(retry.status.state, 'blocked');
  assert.equal(retry.status.attempt, 3);
});

test('Agent operation lookup is grant-scoped and returns no other session data', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-lookup-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.ok(path.basename(directory).startsWith('crossnode-lookup-'));
    await fs.rm(directory, { recursive: true });
  });
  const op = host.store.create('p0-developer', 'changes_apply', 'lost-response', {}).operation;
  host.store.finish(op.id, 'succeeded', { files: [] });
  host.store.create('another-grant', 'commands_start', 'other-secret-key', {});
  const call = async (key: string) =>
    (
      (await host.invoke(fixture.token, {
        protocol_version: '0.1',
        tool: 'operations_lookup',
        arguments: { idempotency_key: key },
      })) as any
    ).data;
  assert.equal((await call('lost-response')).operation.id, op.id);
  assert.deepEqual((await call('other-secret-key')).operation, null);
  assert.equal((await call('other-secret-key')).found, false);
});

test(
  'Abrupt supervisor death closes the orphan worker; a new supervisor restores a key-based connection',
  { timeout: 60000 },
  async (t) => {
    let phase = 'prepare';
    t.after(() => t.diagnostic('last phase: ' + phase));
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-supervisor-crash-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const remote = await sshFixture(fixture, directory);
    const state = await serviceDirectory(path.join(directory, 'service'));
    let supervisor: ChildProcess | undefined;
    let oldWorker: number | undefined;
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    t.after(async () => {
      if (supervisor && supervisor.exitCode === null && !supervisor.killed) {
        try {
          await serviceCall(state, 'service.stop');
        } catch {
          supervisor.kill();
        }
        await new Promise<void>((r) => {
          if (supervisor!.exitCode !== null || supervisor!.signalCode !== null) r();
          else supervisor!.once('exit', () => r());
        });
      }
      if (oldWorker && isAlive(oldWorker)) process.kill(oldWorker);
      await remote.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.ok(path.basename(directory).startsWith('crossnode-supervisor-crash-'));
      await fs.rm(directory, { recursive: true });
    });
    const launch = async () => {
      const child = fork(
        path.join(root, 'scripts/connection-service.ts'),
        ['run', '--state-dir', state],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
      );
      supervisor = child;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Supervisor startup timed out')), 15000);
        child.once('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.once('exit', () => {
          clearTimeout(timer);
          reject(new Error('Supervisor exited before ready'));
        });
        child.once('message', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      child.disconnect();
      return child;
    };
    const untilReady = async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const value = await serviceCall(state, 'connections.get', { id: 'fixture' });
        if (value.available) return value;
        await delay(100);
      }
      throw new Error('Connection did not recover');
    };
    phase = 'first launch';
    await launch();
    const profile = baseProfile(fixture.hostFile);
    profile.node.port = remote.sshPort;
    profile.node.host_key_sha256 = remote.fingerprint;
    profile.node.private_key_file = remote.privateKeyFile;
    profile.timeout_ms = 15000;
    await serviceCall(state, 'connections.register', profile);
    await serviceCall(state, 'connections.start', { id: 'fixture' });
    phase = 'first health';
    const first = await untilReady();
    oldWorker = first.worker_pid;
    phase = 'kill supervisor';
    const exited = new Promise<void>((resolve) => supervisor!.once('exit', () => resolve()));
    supervisor!.kill();
    await exited;
    phase = 'orphan exit';
    const orphanDeadline = Date.now() + 12000;
    while (isAlive(oldWorker!) && Date.now() < orphanDeadline) await delay(100);
    assert.equal(
      isAlive(oldWorker!),
      false,
      'worker must close its Host/tunnel after supervisor IPC loss',
    );
    phase = 'second launch';
    await launch();
    phase = 'second health';
    const restored = await untilReady();
    assert.notEqual(restored.worker_pid, oldWorker);
    assert.equal(restored.status.health.mcp, true);
    await serviceCall(state, 'connections.stop', { id: 'fixture' });
    phase = 'cleanup';
  },
);
