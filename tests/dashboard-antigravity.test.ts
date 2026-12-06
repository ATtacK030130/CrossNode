import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AntigravityDashboardCollector,
  antigravityContextSnapshot,
  estimateAntigravityPayloadTokens,
  estimateAntigravityTextTokens,
} from '../packages/agent-host/src/dashboard-antigravity.ts';
import { dashboardUpdateSchema } from '../packages/contracts/src/dashboard.ts';
import { joinSpeedSamples } from '../packages/coordinator/src/dashboard.ts';

test('usage_update maps to a reported context reading; invalid sizes are not a window', () => {
  assert.deepEqual(antigravityContextSnapshot({ sessionUpdate: 'usage_update', used: 0, size: 1048576 }),
    { used_tokens: 0, window_tokens: 1048576, used_percent: 0, quality: 'reported' });
  assert.deepEqual(antigravityContextSnapshot({ sessionUpdate: 'usage_update', used: 'x', size: 0 }),
    { used_tokens: null, window_tokens: null, used_percent: null, quality: 'unavailable', reason: 'not_reported' });
  assert.equal(antigravityContextSnapshot({ sessionUpdate: 'agent_message_chunk' }), undefined);
});

test('speed counts streamed intervals only, excluding the wait before output and tool time', () => {
  let now = 0; const updates: any[] = [];
  const c = new AntigravityDashboardCollector(u => updates.push(dashboardUpdateSchema.parse(u)), () => 'gemini-4-hydrogen', () => now);
  c.beginTurn('s1');
  now = 5000; c.observe({ sessionUpdate: 'agent_thought_chunk' });
  now = 6000; c.observe({ sessionUpdate: 'agent_message_chunk' });
  now = 7000; c.observe({ sessionUpdate: 'tool_call', toolCallId: 't' });   // 2000 ms
  now = 20000; c.observe({ sessionUpdate: 'agent_message_chunk' });
  now = 21000; c.finishTurn({ stopReason: 'end_turn', usage: { outputTokens: 600 } }); // +1000 ms
  const speed = updates.at(-1).speed;
  assert.equal(speed.duration_ms, 3000);
  assert.equal(speed.tokens_per_second, 200);
  assert.equal(speed.samples.length, 1);
  assert.equal(updates.at(-1).model, 'gemini-4-hydrogen');
  assert.deepEqual(
    updates.map(u => u.speed?.phase),
    ['streaming', 'idle', 'streaming', 'complete'],
  );
});

test('multi-step turns resume streaming phase after tools, deduplicate parallel tool calls, and keep long streaming fresh', () => {
  let now = 0; const updates: any[] = [];
  const c = new AntigravityDashboardCollector(u => updates.push(dashboardUpdateSchema.parse(u)), () => 'gemini-4-neon', () => now);
  c.beginTurn('s2');
  // Tool call immediately after beginTurn without preceding text still enters idle once.
  now = 1000; c.observe({ sessionUpdate: 'tool_call', toolCallId: 't0' });
  now = 1100; c.observe({ sessionUpdate: 'tool_call', toolCallId: 't1' });
  // Model resumes thinking -> transitions back to streaming, with bounded keepalive over long thinking.
  now = 5000; c.observe({ sessionUpdate: 'agent_thought_chunk' });
  now = 9000; c.observe({ sessionUpdate: 'agent_thought_chunk' });
  now = 15500; c.observe({ sessionUpdate: 'agent_thought_chunk' });
  now = 20000; c.observe({ sessionUpdate: 'tool_call', toolCallId: 't2' }); // +15000 ms
  now = 20100; c.observe({ sessionUpdate: 'tool_call', toolCallId: 't3' }); // duplicate idle suppressed
  now = 35000; c.observe({ sessionUpdate: 'agent_message_chunk' });
  now = 40000; c.finishTurn({ stopReason: 'end_turn', usage: { outputTokens: 2000 } }); // +5000 ms
  assert.deepEqual(
    updates.map(u => u.speed?.phase),
    ['streaming', 'idle', 'streaming', 'streaming', 'idle', 'streaming', 'complete'],
  );
  const speed = updates.at(-1).speed;
  assert.equal(speed.duration_ms, 20000);
  assert.equal(speed.tokens_per_second, 100);
});

test('missing usage, cancellation and duplicates never invent a speed or repeat context', () => {
  let now = 0; const updates: any[] = [];
  const c = new AntigravityDashboardCollector(u => updates.push(u), () => undefined, () => now);
  c.beginTurn('s1'); now = 10; c.observe({ sessionUpdate: 'agent_message_chunk' }); now = 50;
  c.finishTurn({ stopReason: 'end_turn' });
  assert.equal(updates.at(-1).speed.quality, 'unavailable');
  c.beginTurn('s1'); c.abortTurn();
  assert.equal(updates.at(-1).speed.phase, 'idle');
  const before = updates.length;
  c.observe({ sessionUpdate: 'usage_update', used: 5, size: 10 });
  c.observe({ sessionUpdate: 'usage_update', used: 5, size: 10 });
  assert.equal(updates.length, before + 1);
  c.close(); c.observe({ sessionUpdate: 'usage_update', used: 6, size: 10 });
  assert.equal(updates.length, before + 1);
});

test('wall-clock jumps do not distort generation duration or tok/s when monotonic clock advances steadily', () => {
  let wall = Date.parse('2026-11-22T02:00:00.000Z');
  let mono = 100;
  const updates: any[] = [];
  const c = new AntigravityDashboardCollector(
    u => updates.push(dashboardUpdateSchema.parse(u)),
    () => 'gemini-4-neon',
    () => wall,
    () => mono,
  );
  c.beginTurn('s-mono');
  mono = 500; wall += 500;
  c.observe({ sessionUpdate: 'agent_thought_chunk' });
  // Simulate NTP clock stepping backward by 60s mid-stream, then jumping forward by 10m.
  wall -= 60_000;
  mono = 1500;
  c.observe({ sessionUpdate: 'agent_message_chunk' });
  wall += 600_000;
  mono = 2500;
  c.finishTurn({ stopReason: 'end_turn', usage: { outputTokens: 400 } });
  const last = updates.at(-1);
  assert.equal(last.speed.duration_ms, 2000);
  assert.equal(last.speed.tokens_per_second, 200);
  assert.equal(last.observed_at, new Date(wall).toISOString());
});

test('mid-turn chunks and tool calls emit live estimated speed and recalibrate in place at turn end', () => {
  let now = 10_000;
  const updates: any[] = [];
  const c = new AntigravityDashboardCollector(
    u => updates.push(dashboardUpdateSchema.parse(u)),
    () => 'gemini-4-neon',
    () => now,
  );
  const text400 = 'a'.repeat(400); // ~120 est tokens
  const secretText = 'SECRET_PAYLOAD_SHOULD_NEVER_LEAK ' + 'x'.repeat(200);

  c.beginTurn('s-live');
  // Step 1: stream thought chunks over 2s, then emit two parallel tool calls.
  now = 11_000;
  c.observe({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: text400 } });
  now = 11_500;
  c.observe({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: text400 } });
  const firstLive = updates.at(-1);
  assert.equal(firstLive.speed.phase, 'streaming');
  assert.equal(firstLive.speed.quality, 'estimated');
  assert.ok(firstLive.speed.tokens_per_second > 0);
  assert.equal(firstLive.speed.samples.length, 1);
  const step1At = firstLive.speed.samples[0].at;

  // Continued streaming updates the same sample in place without duplicating points.
  now = 13_100;
  c.observe({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: text400 } });
  const secondLive = updates.at(-1);
  assert.equal(secondLive.speed.samples.length, 1);
  assert.equal(secondLive.speed.samples[0].at, step1At);
  assert.ok(secondLive.speed.output_tokens > firstLive.speed.output_tokens);

  // Tool call closes step 1; parallel sibling and repeated tool_call_update fold into step 1.
  now = 14_000;
  c.observe({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-1',
    name: 'edit_file',
    rawInput: { path: 'demo.ts', content: secretText },
  });
  now = 14_020;
  c.observe({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-2',
    name: 'read_file',
    rawInput: { path: 'other.ts' },
  });
  // Repeated tool_call_update with identical payload must not double count.
  const beforeDup = updates.at(-1).speed.output_tokens;
  c.observe({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc-1',
    status: 'in_progress',
    rawInput: { path: 'demo.ts', content: secretText },
  });
  assert.equal(updates.at(-1).speed.output_tokens, beforeDup);
  assert.equal(updates.at(-1).speed.samples.length, 1);
  assert.equal(updates.at(-1).speed.samples[0].at, step1At);

  // Both tools finish -> Step 2 streams final answer over 2s.
  now = 18_000;
  c.observe({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' });
  c.observe({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'completed' });
  now = 19_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text400 } });
  now = 20_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text400 } });
  const step2Live = updates.at(-1);
  assert.equal(step2Live.speed.phase, 'streaming');
  assert.equal(step2Live.speed.samples.length, 2);
  const step2At = step2Live.speed.samples[1].at;
  assert.notEqual(step2At, step1At);

  // End of turn with official PromptResponse.usage recalibrates both samples in place.
  const preFinishSamples = step2Live.speed.samples;
  now = 21_000;
  c.finishTurn({
    stopReason: 'end_turn',
    usage: { inputTokens: 5000, outputTokens: 1000, thoughtTokens: 600, totalTokens: 6000 },
  });
  const done = updates.at(-1);
  assert.equal(done.speed.phase, 'complete');
  assert.equal(done.speed.quality, 'estimated');
  assert.equal(done.speed.output_tokens, 1000);
  assert.equal(done.speed.duration_ms, 5000); // 3000ms step 1 + 2000ms step 2
  assert.equal(done.speed.tokens_per_second, 200);
  assert.equal(done.speed.samples.length, 2);
  assert.deepEqual(done.speed.samples.map((s: any) => s.at), [step1At, step2At]);
  // Calibrated per-step outputs sum closely to official 1000 tokens.
  const calibratedSum = done.speed.samples.reduce((sum: number, s: any) => sum + s.output_tokens, 0);
  assert.ok(Math.abs(calibratedSum - 1000) <= 2, `expected sum near 1000, got ${calibratedSum}`);
  // Coordinator joinSpeedSamples replaces provisional samples cleanly without duplicating points.
  const joined = joinSpeedSamples(preFinishSamples, done.speed.samples)!;
  assert.equal(joined.length, 2);
  assert.deepEqual(joined.map(s => s.at), [step1At, step2At]);
  assert.deepEqual(joined.map(s => s.output_tokens), done.speed.samples.map((s: any) => s.output_tokens));
  // Privacy: raw chunk/payload text never leaks into emitted telemetry.
  assert.equal(JSON.stringify(updates).includes('SECRET_PAYLOAD_SHOULD_NEVER_LEAK'), false);
});

test('pure tool-call turns, cancelled turns with usage, and post-stream tail stalls stay accurate', () => {
  let now = 0;
  const updates: any[] = [];
  const c = new AntigravityDashboardCollector(
    u => updates.push(dashboardUpdateSchema.parse(u)),
    () => 'gemini-4-neon',
    () => now,
  );

  // 1. Pure tool-call turn with large write_file payload (no text/thought chunks) still records speed.
  c.beginTurn('s-tool');
  now = 2000;
  c.observe({
    sessionUpdate: 'tool_call',
    toolCallId: 'w1',
    name: 'write_file',
    rawInput: { path: 'big.ts', content: 'export const line = 1;\n'.repeat(40) },
  });
  const midTool = updates.at(-1);
  assert.equal(midTool.speed.phase, 'idle');
  assert.equal(midTool.speed.quality, 'estimated');
  assert.ok(midTool.speed.tokens_per_second > 0);
  assert.equal(midTool.speed.samples.length, 1);
  now = 2500;
  c.finishTurn({ stopReason: 'end_turn', usage: { outputTokens: 320, inputTokens: 100, totalTokens: 420 } });
  const toolDone = updates.at(-1);
  assert.equal(toolDone.speed.output_tokens, 320);
  assert.equal(toolDone.speed.duration_ms, 2000);
  assert.equal(toolDone.speed.tokens_per_second, 160);

  // 2. Cancelled turn carrying official usage keeps both calibrated speed and usage entry.
  now = 5000;
  c.beginTurn('s-tool');
  now = 6000;
  c.observe({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考过程'.repeat(40) } });
  now = 7000;
  c.observe({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '继续思考'.repeat(40) } });
  now = 8000;
  c.abortTurn({ stopReason: 'cancelled', usage: { inputTokens: 500, outputTokens: 400, totalTokens: 900 } });
  const cancelledOfficial = updates.at(-1);
  assert.equal(cancelledOfficial.speed.phase, 'idle');
  assert.equal(cancelledOfficial.speed.quality, 'estimated');
  assert.equal(cancelledOfficial.speed.output_tokens, 400);
  assert.equal(cancelledOfficial.usage?.entries?.[0]?.output_tokens, 400);

  // 3. Cancelled turn without usage retains partial estimated speed without fabricating usage ledger entries.
  now = 10_000;
  c.beginTurn('s-tool');
  now = 11_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello world '.repeat(30) } });
  now = 12_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'more output '.repeat(30) } });
  now = 12_500;
  c.abortTurn({ stopReason: 'cancelled' });
  const cancelledPartial = updates.at(-1);
  assert.equal(cancelledPartial.speed.phase, 'idle');
  assert.equal(cancelledPartial.speed.quality, 'estimated');
  assert.ok(cancelledPartial.speed.tokens_per_second > 0);
  assert.equal(cancelledPartial.usage, undefined);

  // 4. Multi-chunk turn with a long post-stream stall caps tail wait at lastChunk.
  now = 20_000;
  c.beginTurn('s-tool');
  now = 21_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chunk one '.repeat(20) } });
  now = 23_000;
  c.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chunk two '.repeat(20) } });
  now = 33_000; // 10s silence before PromptResponse arrives
  c.finishTurn({ stopReason: 'end_turn', usage: { outputTokens: 400, inputTokens: 100, totalTokens: 500 } });
  const capped = updates.at(-1);
  assert.equal(capped.speed.duration_ms, 2000);
  assert.equal(capped.speed.tokens_per_second, 200);

  // Token estimators stay finite and bounded for mixed CJK/ASCII/nested payloads.
  assert.ok(estimateAntigravityTextTokens('中文测试 hello world') > 5);
  assert.ok(estimateAntigravityPayloadTokens({ nested: ['a'.repeat(500), 42, true] }) > 100);
});
