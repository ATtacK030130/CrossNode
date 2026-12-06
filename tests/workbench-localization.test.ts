import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import { setLocale, t as tr, liveMessages } from '../packages/workbench/src/lib-i18n.ts';
import { errorHint, sessionStatus } from '../packages/workbench/src/lib-labels.ts';

test('locale preference persists across database restart and validates supported languages', async t => {
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-locale-'));const file=path.join(base,'preferences.sqlite');
 t.after(async()=>{const resolved=await fs.realpath(base);assert.ok(path.basename(resolved).startsWith('crossnode-locale-'));assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));await fs.rm(resolved,{recursive:true});});
 let db=new DatabaseSync(file);let prefs=new WorkbenchPreferences(db);
 assert.deepEqual(prefs.get(),{locale:'zh-CN',last_route:null,notify_mode:'background',notify_approvals:true});prefs.set('en');db.close();
 db=new DatabaseSync(file);prefs=new WorkbenchPreferences(db);assert.deepEqual(prefs.get(),{locale:'en',last_route:null,notify_mode:'background',notify_approvals:true});prefs.set('zh-CN');db.close();
 assert.equal(procedures['system.preferences.set'].safeParse({locale:'fr'}).success,false);
 assert.equal(procedures['system.preferences.set'].safeParse({locale:'en',model:'changed'}).success,false);
});

test('lazy app labels and placeholders switch both ways without translating interpolation values',()=>{
 const items=liveMessages(()=>[{label:tr('设置','Settings')}]);
 assert.equal(Array.isArray(items),true);
 setLocale('zh-CN');assert.equal(items.map(x=>x.label).join(','),'设置');assert.equal(sessionStatus.running[0],'运行中');
 setLocale('en');assert.equal(items.map(x=>x.label).join(','),'Settings');assert.equal(sessionStatus.running[0],'Running');assert.match(errorHint.NOT_FOUND,/not found/);
 assert.equal(JSON.stringify(items),'[{"label":"Settings"}]');
 assert.deepEqual(Object.keys(items),['0']);
 assert.equal(tr('名称：{name}','Name: {name}',{name:'设置 $& <xml>'}),'Name: 设置 $& <xml>');
 setLocale('zh-CN');assert.equal(sessionStatus.running[0],'运行中');
});

test('legacy title preferences are ignored and cannot be enabled through the API', () => {
 const db=new DatabaseSync(':memory:');
 try {
  const prefs=new WorkbenchPreferences(db);
  db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?)').run('smart_titles','1');
  assert.equal('smart_titles' in prefs.get(),false);
  assert.equal(procedures['system.preferences.set'].safeParse({smart_titles:true}).success,false);
  const route={project_id:'project-a',view:'sessions' as const,item:'chat-a'};
  assert.deepEqual(prefs.set('en',route,'always',false),{
   locale:'en',last_route:route,notify_mode:'always',notify_approvals:false,
  });
  assert.equal(db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('smart_titles')?.value,'1');
 } finally { db.close(); }
});
