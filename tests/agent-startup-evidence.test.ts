import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { resumeAcpSession } from '../packages/agent-host/src/acp-session-resume.ts';
import { sanitizeToolEvent } from '../packages/mcp-bridge/src/content.ts';
import { beginSendTiming, markSendClick, observeSendTiming } from '../packages/workbench/src/lib-send-timing.ts';

for (const [provider, normalize, start] of [
  ['codex', normalizeCodexEvent, {method:'turn/started', params:{threadId:'t',turn:{id:'a'}},crossnode:{native_started:true}}],
  ['claude', normalizeClaudeEvent, {method:'crossnode/nativeTurnStarted',params:{provider:'claude'}}],
  ['dsh', normalizeDshEvent, {method:'crossnode/promptAnchor',params:{provider:'dsh',message_id:'id',event_sequence:3}}],
] as const) test(provider + ' evidence survives normalization and records the first matching observation once', () => {
  const id = 'submission-' + provider;
  markSendClick(id,performance.now()-10);
  const timing = beginSendTiming(id);
  const observe = (native:Record<string,unknown>, buffered=false) => {
    const event = normalize(native);
    observeSendTiming({session_id:id,kind:event.kind,sequence:1,created_at:new Date().toISOString(),
      payload:sanitizeToolEvent({...event,native})},buffered);
  };
  const progress = {method:'crossnode/runtimeProgress',params:{provider,phase:'waiting_model'}};
  observe(progress);
  observe({...start,crossnode:{native_started:true,replay:true}});
  assert.equal(timing.ackSeen,undefined);
  assert.equal(timing.startedSeen,undefined);
  observe({...progress,startup_timing:{ms:{native_ack:7}}});
  assert.ok(timing.ackSeen !== undefined && timing.ackSeen >= 10);
  assert.equal(timing.startedSeen,undefined);
  observe(start,true);
  assert.ok(timing.startedSeen !== undefined && timing.startedSeen >= timing.ackSeen);
  assert.equal(timing.buffered,true);
  const first = {...timing};
  observe(start);
  assert.deepEqual(timing,first);
  assert.equal(beginSendTiming(id).clicked,undefined,'the click is consumed once');
});

test('ACP recovery never retries a transport error, a cancelled request, or an unadvertised load',async()=>{
  const params={sessionId:'s',cwd:'/work',mcpServers:[]};
  for (const reason of ['timeout','cancelled','unsupported','denied']) {
    const controller=new AbortController(), calls:string[]=[];
    const caps={sessionCapabilities:{resume:{}},loadSession:reason!=='unsupported'};
    await assert.rejects(resumeAcpSession(caps,params,async method=>{
      calls.push(method);
      if (reason==='cancelled') controller.abort();
      const code=reason==='timeout'?'ETIMEDOUT':reason==='denied'?-32000:-32601;
      throw Object.assign(new Error(reason),{code});
    },controller.signal));
    assert.deepEqual(calls,['session/resume']);
  }
});
