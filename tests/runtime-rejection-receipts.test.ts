import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';

test('Malformed, stale and post-acceptance worker failures cannot claim that no model was called', () => {
  for(const mode of ['legacy','wrong-id','after-acceptance','bad-cause','plain-close']) {
    const pool = new ConversationRuntimes({} as any) as any;
    const frames:any[]=[];let rejected:any,closed=0,resolved=false;
    pool.drop=async(entry:any)=>{closed++;entry.active?.reject(new Error('unconfirmed'));};
    const entry={alive:true,active:{id:'turn-a',accepted:mode==='after-acceptance',
      collect:(_:string,b:Buffer)=>frames.push(JSON.parse(b.toString())),
      resolve:()=>{resolved=true;},reject:(e:unknown)=>{rejected=e;}}};
    const receive=pool.receiver(entry);
    const failure:any={type:'crossnode.runtime.error',code:'RUNTIME_COMMAND_UNREADABLE',phase:'reading_command',model_started:false,cause_code:'EACCES'};
    if(mode==='legacy')delete failure.phase;
    if(mode==='wrong-id')failure.id='old-turn';
    if(mode==='bad-cause')failure.cause_code='secret-untrusted-text';
    if(mode==='plain-close'){failure.type='unknown-frame';}
    receive('stdout',Buffer.from(JSON.stringify(failure)+'\n'));
    assert.equal(resolved,false,mode);assert.ok(rejected,mode);assert.ok(closed,mode);
    assert.equal(frames.some(f=>f.type==='crossnode.exit'&&f.model_started===false),false,mode);
  }
});
