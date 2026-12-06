import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { acceptanceOwnerRpc, seedAcceptanceConversation, verifyAcceptanceConversation } from '../scripts/accept-installed-update.ts';

test('installer acceptance uses current authenticated Owner API to seed and reopen synthetic history',
  { timeout: 30000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-installer-owner-api-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const installation = path.join(directory, 'installation'), stable = path.join(directory, 'stable');
    await fs.mkdir(path.join(installation, 'runtime'), {recursive:true});
    await fs.copyFile(process.execPath, path.join(installation, 'runtime/node.exe'));
    let host = await Host.open(fixture.config);
    await host.listen();
    let server = new WorkbenchServer(host, { connectionServiceDirectory:path.join(directory,'isolated-service'), allowQuotaReads:false });
    t.after(async () => {
      await server.close(); await host.close();
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-installer-owner-api-'));
      await fs.rm(directory, {recursive:true});
    });
    let launch = await server.listen();
    let rpc = await acceptanceOwnerRpc(launch.launch_url);
    await seedAcceptanceConversation(rpc, installation, stable, fixture.config.workspace.id);
    const chat = await rpc('conversations.get', {conversation_id:'acceptance-history'});
    assert.equal(chat.title, 'Installer preserved chat');
    const profile = await rpc('agent_profiles.get', {id:'acceptance-agent'});
    assert.deepEqual(profile.executable_args, [path.join(stable + '.control', 'acceptance-agent.mjs')]);
    assert.equal(server.backend.sessions.live.size, 0);
    assert.equal(server.backend.db.prepare('SELECT COUNT(*) AS n FROM agent_sessions').get()!.n, 0);
    await server.close(); await host.close();
    const database = new DatabaseSync(path.join(fixture.config.state_dir, 'catalogue.sqlite'));
    try {
      const at = new Date().toISOString();
      database.prepare("INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'succeeded',?,?)")
        .run('acceptance-turn','acceptance-history','acceptance-turn','fixture','Synthetic saved question','Synthetic saved answer',at,at);
    } finally { database.close(); }
    host = await Host.open(fixture.config); await host.listen();
    server = new WorkbenchServer(host, { connectionServiceDirectory:path.join(directory,'isolated-service'), allowQuotaReads:false });
    launch = await server.listen(); rpc = await acceptanceOwnerRpc(launch.launch_url);
    await verifyAcceptanceConversation(rpc);
    assert.equal(server.backend.sessions.live.size, 0);
    assert.equal(server.backend.db.prepare('SELECT COUNT(*) AS n FROM agent_sessions').get()!.n, 0);
  });
