import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarizeClaudeOptimizations} from '../scripts/claude-optimization-stats.ts';

test('optimization summary counts native provider and assigned titles separately and never exposes metadata',()=>{
  const event=(value:unknown)=>({kind:'conversation.title_observation',payload_json:JSON.stringify(value)});
  const summary=summarizeClaudeOptimizations([
    event({version:1,conversation_id:'private-id',title:'Private text',outcome:'native_applied',native_lookup:'matched',native_source:'provider',native_read_ms:4,generated_task_started:false}),
    event({version:1,outcome:'native_applied',native_lookup:'matched',native_source:'user',native_read_ms:8,generated_task_started:false}),
    event({version:1,outcome:'generated_applied',native_lookup:'no_title',native_read_ms:12,generated_task_started:true}),
    event({version:1,outcome:'superseded',native_lookup:'matched',native_read_ms:16,generated_task_started:false}),
    {kind:'runtime.claude_prewarm',payload_json:JSON.stringify({stage:'reserve',reason:'preparing'})},
    {kind:'runtime.claude_prewarm',payload_json:JSON.stringify({stage:'worker',reason:'claimed'})},
    {kind:'runtime.claude_prewarm',payload_json:JSON.stringify({stage:'worker',reason:'discarded',miss_reason:'not_ready'})},
    {kind:'unrelated',payload_json:'{"secret":"private"}'},
  ]);
  assert.equal(summary.title.provider_hits,1);assert.equal(summary.title.user_title_hits,1);
  assert.equal(summary.title.provider_hit_rate,1/3);assert.equal(summary.title.fallback_tasks,1);
  assert.equal(summary.title.native_tasks_avoided,2);assert.deepEqual(summary.title.native_read_ms,{samples:4,p50:8,p95:16});
  assert.equal(summary.prewarm.reserve.preparing,1);assert.equal(summary.prewarm.worker.claimed,1);
  assert.equal(summary.prewarm.worker_misses.not_ready,1);
  assert.doesNotMatch(JSON.stringify(summary),/private-id|Private text|secret/);
  assert.equal(summarizeClaudeOptimizations([]).title.provider_hit_rate,null);
});
