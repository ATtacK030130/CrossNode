import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { build } from 'esbuild';
import { mergeStepEvents } from '../packages/workbench/src/lib-step-events.ts';
import { buildSteps, resultStatus, type Step, type StepEvent } from '../packages/workbench/src/lib-steps.ts';
import { toolReceiptImages } from '../packages/workbench/src/lib-media-tools.ts';
import {
  applyClaudeStreamUsage,
  captureClaudeLiveStreamUsage,
  clearClaudeLiveStreamUsage,
  extractClaudeTurnTokens,
  getClaudeLiveStreamUsage,
  getClaudeLiveUsageTick,
  notifyClaudeLiveStreamUsage,
  subscribeClaudeLiveStreamUsage,
  type ClaudeStreamUsageEntry,
  type ClaudeTurnTokens,
} from '../packages/workbench/src/lib-claude-spinner.ts';
import type { LiveDeltaChunk } from '../packages/workbench/src/ui-swarm-member-chat.tsx';

async function loadSwarmChatDeltaHelper(): Promise<{
  appendLiveDeltaChunk: (
    prev: readonly LiveDeltaChunk[],
    next: LiveDeltaChunk,
    baseSeq: number,
  ) => LiveDeltaChunk[];
}> {
  const src = path.resolve('packages/workbench/src/ui-swarm-member-chat.tsx').replaceAll('\\', '/');
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'ts',
      contents: `
        export { appendLiveDeltaChunk } from ${JSON.stringify(src)};
      `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    logLevel: 'silent',
    loader: {
      '.css': 'empty',
      '.svg': 'empty',
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.mp4': 'empty',
    },
  });
  const mod = { exports: {} } as { exports: unknown };
  new Function('require', 'module', 'exports', result.outputFiles[0]!.text)(
    createRequire(import.meta.url),
    mod,
    mod.exports,
  );
  return mod.exports as {
    appendLiveDeltaChunk: (
      prev: readonly LiveDeltaChunk[],
      next: LiveDeltaChunk,
      baseSeq: number,
    ) => LiveDeltaChunk[];
  };
}

function referenceMergeStepEvents(previous: StepEvent[] | null, fresh: StepEvent[]): StepEvent[] {
  const known = new Map((previous ?? []).map((event) => [event.sequence, event]));
  let changed = !previous;
  for (const event of fresh) {
    if (!known.has(event.sequence)) changed = true;
    known.set(event.sequence, event);
  }
  return changed ? [...known.values()].sort((a, b) => a.sequence - b.sequence) : previous!;
}

function isRec(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRec(value: unknown): Record<string, any> | null {
  return isRec(value) ? value : null;
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function referenceExtractClaudeTurnTokens(
  events: readonly StepEvent[],
  liveByMessage?: ReadonlyMap<string, ClaudeStreamUsageEntry>,
): ClaudeTurnTokens {
  const STREAM_FALLBACK_KEY = '__stream__';
  const byMessage = new Map<string, ClaudeStreamUsageEntry>();
  if (liveByMessage) {
    for (const [id, entry] of liveByMessage) {
      byMessage.set(id, { ...entry });
    }
  }
  let latestInput = 0;
  let resultOutput = 0;
  let resultInput = 0;
  const currentMessageId = { current: null as string | null };

  const readCounts = (usage: unknown) => {
    const rec = asRec(usage);
    if (!rec) return null;
    const input =
      finiteCount(rec.input_tokens) +
      finiteCount(rec.cache_read_input_tokens) +
      finiteCount(rec.cache_creation_input_tokens);
    const output = finiteCount(rec.output_tokens);
    if (input === 0 && output === 0) return null;
    return { inputTokens: input, outputTokens: output };
  };

  for (const event of events) {
    const payload = asRec(event.payload);
    const native = asRec(payload?.native);
    if (!native) continue;
    if (native.type === 'system' && native.subtype === 'thinking_tokens') {
      applyClaudeStreamUsage(event.payload, currentMessageId, byMessage);
      continue;
    }
    if (native.type === 'assistant') {
      const message = asRec(native.message);
      const id = typeof message?.id === 'string' && message.id ? message.id : `seq:${event.sequence}`;
      const counts = readCounts(message?.usage);
      const hasStopReason =
        typeof message?.stop_reason === 'string' && message.stop_reason.length > 0;
      if (hasStopReason) currentMessageId.current = null;
      else if (typeof message?.id === 'string' && message.id) currentMessageId.current = message.id;
      if (counts) {
        const hadExplicit = byMessage.has(id);
        let prev = byMessage.get(id);
        if (!hadExplicit && byMessage.has(STREAM_FALLBACK_KEY)) {
          prev = byMessage.get(STREAM_FALLBACK_KEY);
          byMessage.delete(STREAM_FALLBACK_KEY);
        }
        const prevReported = prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0;
        const authoritativeOutput = Math.max(prevReported, counts.outputTokens);
        const nextOutput =
          hasStopReason && counts.outputTokens > 0
            ? authoritativeOutput
            : Math.max(prev?.outputTokens ?? 0, authoritativeOutput);
        byMessage.set(id, {
          inputTokens: Math.max(prev?.inputTokens ?? 0, counts.inputTokens),
          outputTokens: nextOutput,
          reportedOutputTokens: authoritativeOutput,
          deltaChars: prev?.deltaChars ?? 0,
          thinkingEstimatedTokens: prev?.thinkingEstimatedTokens ?? 0,
        });
        if (counts.inputTokens > 0) latestInput = counts.inputTokens;
      }
    } else if (native.type === 'result') {
      const counts = readCounts(native.usage);
      if (counts) {
        resultInput = Math.max(resultInput, counts.inputTokens);
        resultOutput = Math.max(resultOutput, counts.outputTokens);
      }
    }
  }

  let sumOutput = 0;
  for (const entry of byMessage.values()) {
    sumOutput += entry.outputTokens;
    if (entry.inputTokens > 0) latestInput = Math.max(latestInput, entry.inputTokens);
  }
  return {
    inputTokens: Math.max(latestInput, resultInput),
    outputTokens: Math.max(sumOutput, resultOutput),
    rounds: Math.max(1, byMessage.size),
  };
}

function makeImageReceiptProjection(paths: string[], suffix: string) {
  const reqId = randomUUID();
  return {
    source: 'host_tool_receipt',
    version: 1,
    request_id: reqId,
    receipt_id: `receipt/${reqId}`,
    images: paths.map((p, idx) => ({
      path: p,
      artifact: {
        id: `artifact_${suffix}_${idx}`,
        sha256: 'a'.repeat(64),
        mime_type: 'image/png',
        bytes: 1024 + idx,
      },
    })),
  };
}

test('mergeStepEvents empty/null history fast path preserves exact array and item reference semantics', () => {
  const makeBatch = (seqs: number[]): StepEvent[] =>
    seqs.map((sequence, index) => ({
      sequence,
      kind: 'native.event',
      payload: { marker: index },
    }));

  // 1. previous === null && fresh === [] -> returns a brand-new [] (never returns frozen fresh)
  const emptyFresh = Object.freeze([] as StepEvent[]) as unknown as StepEvent[];
  const fromNullEmpty = mergeStepEvents(null, emptyFresh);
  assert.deepEqual(fromNullEmpty, []);
  assert.notStrictEqual(fromNullEmpty, emptyFresh);
  assert.equal(Object.isFrozen(fromNullEmpty), false);

  // 2. previous !== null && fresh === [] -> returns exact previous reference
  const emptyPrev: StepEvent[] = [];
  assert.strictEqual(mergeStepEvents(emptyPrev, emptyFresh), emptyPrev);

  // 3. Ordered fresh batch with null or empty previous -> fast path slices without Map/sort
  for (const prev of [null, [] as StepEvent[]]) {
    const ordered = Object.freeze(makeBatch([2, 7, 19, 42, 108])) as unknown as StepEvent[];
    const merged = mergeStepEvents(prev, ordered);
    const expected = referenceMergeStepEvents(prev, ordered);
    assert.notStrictEqual(merged, ordered);
    if (prev) assert.notStrictEqual(merged, prev);
    assert.equal(merged.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.strictEqual(merged[i], expected[i]);
      assert.strictEqual(merged[i], ordered[i]);
    }
  }

  // 4. Unordered, duplicate, negative, or non-safe-integer sequences fall back to exact reference behavior
  for (const prev of [null, [] as StepEvent[]]) {
    for (const seqs of [
      [5, 2, 9],
      [1, 3, 3, 8],
      [4, 4],
      [-5, -1, 0, 7],
    ]) {
      const fresh = makeBatch(seqs);
      const actual = mergeStepEvents(prev, fresh);
      const expected = referenceMergeStepEvents(prev, fresh);
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < expected.length; i++) {
        assert.strictEqual(actual[i], expected[i]);
      }
    }
  }
});

test('buildSteps caches historical Myers diff stats via WeakMap for Edit/MultiEdit/Write and Codex fileChange', () => {
  let editReads = 0;
  let writeReads = 0;
  let multiEditReads = 0;

  const editInput: Record<string, unknown> = {
    file_path: 'src/alpha.ts',
  };
  Object.defineProperty(editInput, 'old_string', {
    enumerable: true,
    get() {
      editReads++;
      return 'const a = 1;\nconst b = 2;\n';
    },
  });
  Object.defineProperty(editInput, 'new_string', {
    enumerable: true,
    get() {
      return 'const a = 1;\nconst b = 20;\nconst c = 30;\n';
    },
  });

  const writeInput: Record<string, unknown> = {
    file_path: 'src/beta.ts',
  };
  Object.defineProperty(writeInput, 'content', {
    enumerable: true,
    get() {
      writeReads++;
      return 'line 1\nline 2\nline 3\n';
    },
  });

  const multiEditInput: Record<string, unknown> = {
    path: 'src/gamma.ts',
  };
  Object.defineProperty(multiEditInput, 'old_string', {
    enumerable: true,
    get() {
      multiEditReads++;
      return 'old line 1\nold line 2\n';
    },
  });
  Object.defineProperty(multiEditInput, 'new_string', {
    enumerable: true,
    get() {
      return 'new line 1\n';
    },
  });

  const claudeEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'e1', name: 'Edit', input: editInput },
              { type: 'tool_use', id: 'w1', name: 'Write', input: writeInput },
              { type: 'tool_use', id: 'm1', name: 'MultiEdit', input: multiEditInput },
            ],
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'native.event',
      payload: {
        native: {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'e1', content: 'ok' },
              { type: 'tool_result', tool_use_id: 'w1', content: 'ok' },
              { type: 'tool_result', tool_use_id: 'm1', content: 'ok' },
            ],
          },
        },
      },
    },
  ];

  const firstClaude = buildSteps('claude', claudeEvents, false);
  assert.deepEqual(firstClaude[0]?.stats, { additions: 2, deletions: 1, files: 1 });
  assert.deepEqual(firstClaude[1]?.stats, { additions: 3, deletions: 0, files: 1 });
  assert.deepEqual(firstClaude[2]?.stats, { additions: 1, deletions: 2, files: 1 });
  const initialEditReads = editReads;
  const initialWriteReads = writeReads;
  const initialMultiReads = multiEditReads;
  assert.ok(initialEditReads >= 1 && initialWriteReads >= 1 && initialMultiReads >= 1);

  // Simulate 25 incremental arrivals rebuilding steps; historical diff inputs must not be re-read
  let rolling = claudeEvents;
  for (let i = 0; i < 25; i++) {
    rolling = rolling.concat({
      sequence: 10 + i,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: `r_${i}`, name: 'Read', input: { file_path: `f_${i}.ts` } }],
          },
        },
      },
    });
    const rebuilt = buildSteps('claude', rolling, false);
    assert.deepEqual(rebuilt[0]?.stats, { additions: 2, deletions: 1, files: 1 });
    assert.deepEqual(rebuilt[1]?.stats, { additions: 3, deletions: 0, files: 1 });
    assert.deepEqual(rebuilt[2]?.stats, { additions: 1, deletions: 2, files: 1 });
  }
  assert.equal(editReads, initialEditReads);
  assert.equal(writeReads, initialWriteReads);
  assert.equal(multiEditReads, initialMultiReads);

  // Codex fileChange WeakMap cache test
  let codexDiffReads = 0;
  const changeObj: Record<string, unknown> = {
    path: 'packages/app.ts',
    kind: { type: 'modify' },
  };
  Object.defineProperty(changeObj, 'diff', {
    enumerable: true,
    get() {
      codexDiffReads++;
      return '@@ -1,2 +1,3 @@\n const x = 1;\n-const y = 2;\n+const y = 20;\n+const z = 30;\n';
    },
  });

  const codexEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          method: 'item/completed',
          params: {
            threadId: 'th1',
            turnId: 'tu1',
            item: {
              id: 'fc_1',
              type: 'fileChange',
              status: 'completed',
              changes: [changeObj],
            },
          },
        },
      },
    },
  ];

  const firstCodex = buildSteps('codex', codexEvents, true);
  assert.deepEqual(firstCodex[0]?.stats, { additions: 2, deletions: 1, files: 1 });
  // normalizedChanges reads `typeof c.diff` + `c.diff` (2 reads per buildSteps);
  // cachedFileChangeStats reads `c.diff` once on the first buildSteps (total 3), then 0 times on all subsequent rebuilds!
  assert.equal(codexDiffReads, 3);

  for (let i = 0; i < 20; i++) {
    const rebuilt = buildSteps(
      'codex',
      codexEvents.concat({
        sequence: 2 + i,
        kind: 'native.event',
        payload: {
          native: {
            method: 'item/completed',
            params: {
              threadId: 'th1',
              turnId: 'tu1',
              item: { id: `rs_${i}`, type: 'reasoning', summary: `thought ${i}` },
            },
          },
        },
      }),
      true,
    );
    assert.deepEqual(rebuilt[0]?.stats, { additions: 2, deletions: 1, files: 1 });
  }
  // 3 initial + 20 * 2 (normalizedChanges only, 0 from cachedFileChangeStats) = 43 (vs 63 without WeakMap cache)
  assert.equal(codexDiffReads, 3 + 20 * 2);
});

test('applyHostReceipt indexed matching preserves 100% parity across operation_id, idempotency_key, poll folding, images_read, ACP updates, and out-of-order receipts', () => {
  // 1. Out-of-order commands_exec + commands_status + commands_output polling fold + concurrent poll ambiguity guard
  const pollEvents: StepEvent[] = [
    // Early receipt persisted before assistant tool_use
    {
      sequence: 1,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_exec',
        input: { idempotency_key: 'cmd_k1' },
        result: { data: { id: 'op_100', status: 'running' } },
      },
    },
    {
      sequence: 2,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'call_cmd_1',
                name: 'mcp__crossnode__commands_exec',
                input: { executable: 'node', args: ['-v'], idempotency_key: 'cmd_k1' },
              },
            ],
          },
        },
      },
    },
    // First status poll -> still running with partial stdout
    {
      sequence: 3,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'call_poll_1',
                name: 'mcp__crossnode__commands_status',
                input: { operation_id: 'op_100' },
              },
            ],
          },
        },
      },
    },
    {
      sequence: 4,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_status',
        input: { operation_id: 'op_100' },
        result: { data: { id: 'op_100', status: 'running', result: { stdout: 'v24.0.0\n' } } },
      },
    },
    // Output poll + terminal status poll
    {
      sequence: 5,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'call_out_1',
                name: 'mcp__crossnode__commands_output',
                input: { operation_id: 'op_100', stdout_offset: 0 },
              },
              {
                type: 'tool_use',
                id: 'call_poll_2',
                name: 'mcp__crossnode__commands_status',
                input: { operation_id: 'op_100' },
              },
            ],
          },
        },
      },
    },
    {
      sequence: 6,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_output',
        input: { operation_id: 'op_100' },
        result: { data: { operation_id: 'op_100', status: 'succeeded', stdout: 'v24.0.0\ndone\n', stderr: '' } },
      },
    },
    {
      sequence: 7,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_status',
        input: { operation_id: 'op_100' },
        result: {
          data: {
            id: 'op_100',
            status: 'succeeded',
            result: { exit_code: 0, stdout: 'v24.0.0\ndone\n', stderr: '' },
          },
        },
      },
    },
  ];
  const foldedPoll = buildSteps('claude', pollEvents, true);
  assert.equal(foldedPoll.length, 1);
  assert.equal(foldedPoll[0]?.status, 'ok');
  assert.equal(foldedPoll[0]?.operationId, 'op_100');
  assert.equal(foldedPoll[0]?.detail, 'Exit code 0');
  assert.match(foldedPoll[0]?.output ?? '', /v24\.0\.0\ndone/);
  assert.deepEqual(foldedPoll[0]?.initialResult, { data: { id: 'op_100', status: 'running' } });

  // 2. Ambiguous concurrent polls (pendingPolls.length > 1) must NOT guess an arbitrary poll step
  const ambiguousPolls: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'p1', name: 'mcp__crossnode__commands_output', input: { operation_id: 'op_dup' } },
              { type: 'tool_use', id: 'p2', name: 'mcp__crossnode__commands_output', input: { operation_id: 'op_dup' } },
            ],
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_output',
        input: { operation_id: 'op_dup' },
        result: { data: { operation_id: 'op_dup', status: 'succeeded', stdout: 'chunk' } },
      },
    },
  ];
  const unresolvedDupPolls = buildSteps('claude', ambiguousPolls, true);
  assert.equal(unresolvedDupPolls.length, 2);
  assert.equal(unresolvedDupPolls[0]?.status, 'incomplete');
  assert.equal(unresolvedDupPolls[1]?.status, 'incomplete');

  // 3a. images_read: early receipt persisted before native tool_use + tool_result replays onto settled step preserving crop
  const imgPaths = ['shots/a.png', 'shots/b.png'];
  const crop = { x: 4, y: 8, width: 120, height: 80 };
  const projEarly = makeImageReceiptProjection(imgPaths, 'early');
  const earlyImageEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'host.tool_result',
      payload: {
        tool: 'images_read',
        input: { paths: imgPaths, crop },
        result: { data: {} },
        projection: projEarly,
      },
    },
    {
      sequence: 2,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'img_call_early',
                name: 'mcp__crossnode__images_read',
                input: { paths: imgPaths, crop, toolSummary: 'Read early pair' },
              },
            ],
          },
        },
      },
    },
    {
      sequence: 3,
      kind: 'native.event',
      payload: {
        native: {
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'img_call_early', content: '{"data":{}}' }],
          },
        },
      },
    },
  ];
  const earlyImgSteps = buildSteps('claude', earlyImageEvents, true);
  assert.equal(earlyImgSteps.length, 1);
  assert.deepEqual(
    earlyImgSteps[0]?.images?.map((item) => ({ id: item.artifact?.id, crop: item.crop })),
    [
      { id: 'artifact_early_0', crop },
      { id: 'artifact_early_1', crop },
    ],
  );

  // 3b. images_read: two consecutive identical calls with late host.tool_result receipts attach in exact FIFO step order
  const projFirst = makeImageReceiptProjection(imgPaths, 'first');
  const projSecond = makeImageReceiptProjection(imgPaths, 'second');
  const lateImageEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'img_call_1',
                name: 'mcp__crossnode__images_read',
                input: { paths: imgPaths, crop, toolSummary: 'Read first pair' },
              },
            ],
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'native.event',
      payload: {
        native: {
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'img_call_1', content: '{"data":{}}' }],
          },
        },
      },
    },
    {
      sequence: 3,
      kind: 'host.tool_result',
      payload: {
        tool: 'images_read',
        input: { paths: imgPaths, crop },
        result: { data: {} },
        projection: projFirst,
      },
    },
    {
      sequence: 4,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'img_call_2',
                name: 'mcp__crossnode__images_read',
                input: { paths: imgPaths, crop, toolSummary: 'Read second pair' },
              },
            ],
          },
        },
      },
    },
    {
      sequence: 5,
      kind: 'native.event',
      payload: {
        native: {
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'img_call_2', content: '{"data":{}}' }],
          },
        },
      },
    },
    {
      sequence: 6,
      kind: 'host.tool_result',
      payload: {
        tool: 'images_read',
        input: { paths: imgPaths, crop },
        result: { data: {} },
        projection: projSecond,
      },
    },
  ];
  const imgSteps = buildSteps('claude', lateImageEvents, true);
  assert.equal(imgSteps.length, 2);
  assert.deepEqual(
    imgSteps[0]?.images?.map((item) => ({ id: item.artifact?.id, crop: item.crop })),
    [
      { id: 'artifact_first_0', crop },
      { id: 'artifact_first_1', crop },
    ],
  );
  assert.deepEqual(
    imgSteps[1]?.images?.map((item) => ({ id: item.artifact?.id, crop: item.crop })),
    [
      { id: 'artifact_second_0', crop },
      { id: 'artifact_second_1', crop },
    ],
  );

  // 4. ACP streaming tool_call -> tool_call_update mutating rawInput/idempotency_key -> host.tool_result
  const acpEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'host.tool_result',
      payload: {
        tool: 'changes_apply',
        input: { idempotency_key: 'acp_edit_1', files: [{ path: 'src/main.ts' }] },
        result: {
          data: {
            id: 'op_acp_1',
            status: 'succeeded',
            result: { files: [{ path: 'src/main.ts', additions: 7, deletions: 3 }] },
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 's_acp',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_1',
              name: 'mcp_crossnode_changes_apply',
              status: 'in_progress',
              rawInput: {},
            },
          },
        },
      },
    },
    {
      sequence: 3,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 's_acp',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc_1',
              name: 'mcp_crossnode_changes_apply',
              status: 'completed',
              rawInput: {
                idempotency_key: 'acp_edit_1',
                files: [{ path: 'src/main.ts', content: 'updated' }],
              },
            },
          },
        },
      },
    },
  ];
  const acpSteps = buildSteps('antigravity', acpEvents, true);
  assert.equal(acpSteps.length, 1);
  assert.equal(acpSteps[0]?.status, 'ok');
  assert.equal(acpSteps[0]?.operationId, 'op_acp_1');
  assert.deepEqual(acpSteps[0]?.stats, { additions: 7, deletions: 3, files: 1 });

  // 5. Differential oracle against exact unindexed full-table scan (steps.filter + steps.find)
  const runFullScanReceiptOracle = (events: StepEvent[]) => {
    type MiniStep = {
      id: string;
      toolName?: string;
      input?: unknown;
      result?: unknown;
      status: string;
      operationId?: string;
      images?: Array<{ path: string; crop?: Record<string, number>; artifact?: { id: string } }>;
    };
    const steps: MiniStep[] = [];
    const byCall = new Map<string, MiniStep>();
    const appliedImg = new Set<string>();
    const replay: Array<{ tool: string; input: unknown; result: unknown; projection?: unknown }> = [];
    const strVal = (v: unknown) => (typeof v === 'string' ? v : '');
    const inputKey = (v: unknown): string => {
      if (Array.isArray(v)) return '[' + v.map(inputKey).join(',') + ']';
      if (!isRec(v)) return JSON.stringify(v ?? null);
      return (
        '{' +
        Object.keys(v)
          .filter((k) => v[k] !== undefined)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + inputKey(v[k]))
          .join(',') +
        '}'
      );
    };
    const idOf = (v: unknown, k: string) => (isRec(v) ? strVal(v[k]) : '');
    const opData = (r: unknown) => {
      const rec = asRec(r);
      return rec ? (asRec(rec.data) ?? rec) : undefined;
    };
    const applyReceipt = (tool: string, input: unknown, result: unknown, projection?: unknown) => {
      const normalized = tool.replace(/^mcp__crossnode__/, '').replace(/^crossnode_/, '');
      const imgReceipt = tool === 'images_read' ? toolReceiptImages(projection) : undefined;
      if (imgReceipt && appliedImg.has(imgReceipt.receiptId)) return true;
      const opId = idOf(input, 'operation_id');
      const idemKey = idOf(input, 'idempotency_key');
      const matchesInput = (step: MiniStep) => {
        if (!isRec(input) || !isRec(step.input)) return inputKey(step.input) === inputKey(input);
        const ci = step.input;
        return Object.entries(input).every(([k, val]) => {
          const actual =
            k === 'files' && Array.isArray(ci.files)
              ? ci.files.map((f: unknown) => ({ path: isRec(f) ? f.path : undefined }))
              : ci[k];
          return inputKey(actual) === inputKey(val);
        });
      };
      const attachImg = (step: MiniStep) => {
        if (!imgReceipt || appliedImg.has(imgReceipt.receiptId) || step.status !== 'ok') return;
        const crop0 = step.images?.[0]?.crop;
        const shared =
          crop0 && step.images?.every((it) => inputKey(it.crop) === inputKey(crop0))
            ? crop0
            : undefined;
        step.images = imgReceipt.images.map((it) => (shared ? { ...it, crop: shared } : it));
        appliedImg.add(imgReceipt.receiptId);
      };
      const receiptOpId = strVal(opData(result)?.id);
      // Original unindexed O(S) steps.filter scan
      const candidates = steps.filter((step) => {
        if (opId)
          return (
            step.operationId === opId ||
            (step.toolName === normalized && idOf(step.input, 'operation_id') === opId)
          );
        if (step.toolName !== normalized) return false;
        if (idemKey) {
          if (step.result !== undefined) return false;
          if (receiptOpId && step.operationId && step.operationId !== receiptOpId) return false;
          return idOf(step.input, 'idempotency_key') === idemKey;
        }
        if (step.result !== undefined) return false;
        return matchesInput(step);
      });
      const pendingPolls = opId
        ? candidates.filter(
            (step) =>
              step.result === undefined &&
              step.toolName === normalized &&
              idOf(step.input, 'operation_id') === opId,
          )
        : [];
      if (pendingPolls.length > 1) return true;
      const candidate = opId
        ? pendingPolls[0] ??
          candidates.find((s) => s.operationId === opId && s.result === undefined) ??
          candidates.find((s) => s.operationId === opId) ??
          candidates[0]
        : candidates.length === 1
          ? candidates[0]
          : normalized === 'images_read' && imgReceipt
            ? candidates.find((s) => !s.images?.some((img) => Boolean(img.artifact)))
            : undefined;
      if (!candidate) {
        if (normalized === 'images_read' && imgReceipt) {
          const settled = steps.find(
            (s) =>
              s.toolName === normalized &&
              s.status === 'ok' &&
              !s.images?.some((img) => Boolean(img.artifact)) &&
              matchesInput(s),
          );
          if (settled) {
            attachImg(settled);
            return true;
          }
        }
        return false;
      }
      const rs = resultStatus(result, false);
      candidate.status = rs.status;
      candidate.operationId = rs.operationId;
      candidate.result = result;
      attachImg(candidate);
      return true;
    };

    for (const ev of events) {
      const p = asRec(ev.payload) ?? {};
      if (ev.kind === 'host.tool_result') {
        if (!applyReceipt(strVal(p.tool), p.input, p.result, p.projection)) {
          replay.push({ tool: strVal(p.tool), input: p.input, result: p.result, projection: p.projection });
        }
        continue;
      }
      const native = asRec(p.native) ?? {};
      const content = Array.isArray(native.message?.content) ? native.message.content : [];
      if (native.type === 'assistant') {
        for (const block of content) {
          if (!asRec(block) || block.type !== 'tool_use') continue;
          const toolName = strVal(block.name).replace(/^mcp__crossnode__/, '').replace(/^crossnode_/, '');
          const step: MiniStep = {
            id: strVal(block.id),
            toolName,
            input: block.input,
            status: 'incomplete',
            ...(toolName === 'images_read' && Array.isArray(block.input?.paths)
              ? { images: block.input.paths.map((pt: string) => ({ path: pt })) }
              : {}),
          };
          byCall.set(step.id, step);
          steps.push(step);
        }
      } else if (native.type === 'user') {
        for (const block of content) {
          if (!asRec(block) || block.type !== 'tool_result') continue;
          const step = byCall.get(strVal(block.tool_use_id));
          if (step) {
            const parsed = JSON.parse(strVal(block.content));
            const rs = resultStatus(parsed, block.is_error === true);
            step.status = rs.status;
            step.operationId = rs.operationId;
            step.result = parsed;
          }
        }
      }
    }
    for (const r of replay) applyReceipt(r.tool, r.input, r.result, r.projection);
    return steps.map((s) => ({
      id: s.id,
      status: s.status,
      operationId: s.operationId,
      artifactIds: s.images?.map((img) => img.artifact?.id ?? null) ?? null,
    }));
  };

  // Seeded pseudo-random generator mixing keyless reads, idempotency writes, images_read, and shuffled receipts
  let seed = 0x5eed1234;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let trial = 0; trial < 25; trial++) {
    const calls: StepEvent[] = [];
    const receipts: StepEvent[] = [];
    const nativeResults: StepEvent[] = [];
    for (let i = 0; i < 24; i++) {
      const mode = nextRand() % 4;
      const callId = `fuzz_${trial}_${i}`;
      if (mode === 0) {
        const p = `file_${i % 6}.ts`;
        calls.push({
          sequence: 0,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', id: callId, name: 'mcp__crossnode__files_read', input: { paths: [p], idx: i } }],
              },
            },
          },
        });
        if (nextRand() % 3 !== 0) {
          receipts.push({
            sequence: 0,
            kind: 'host.tool_result',
            payload: { tool: 'files_read', input: { paths: [p], idx: i }, result: { data: { status: 'succeeded' } } },
          });
        }
      } else if (mode === 1) {
        const idem = `idem_${trial}_${i % 8}`;
        const opId = `op_${trial}_${i}`;
        calls.push({
          sequence: 0,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', id: callId, name: 'mcp__crossnode__changes_apply', input: { idempotency_key: idem, files: [{ path: 'a.ts', content: '1' }] } }],
              },
            },
          },
        });
        receipts.push({
          sequence: 0,
          kind: 'host.tool_result',
          payload: { tool: 'changes_apply', input: { idempotency_key: idem, files: [{ path: 'a.ts' }] }, result: { data: { id: opId, status: 'succeeded' } } },
        });
      } else if (mode === 2) {
        const imgP = [`img_${i % 3}.png`];
        calls.push({
          sequence: 0,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', id: callId, name: 'mcp__crossnode__images_read', input: { paths: imgP } }],
              },
            },
          },
        });
        if (nextRand() % 2 === 0) {
          nativeResults.push({
            sequence: 0,
            kind: 'native.event',
            payload: {
              native: {
                type: 'user',
                message: { content: [{ type: 'tool_result', tool_use_id: callId, content: '{"data":{}}' }] },
              },
            },
          });
        }
        receipts.push({
          sequence: 0,
          kind: 'host.tool_result',
          payload: {
            tool: 'images_read',
            input: { paths: imgP },
            result: { data: {} },
            projection: makeImageReceiptProjection(imgP, `t${trial}_${i}`),
          },
        });
      } else {
        const opId = `op_direct_${trial}_${i}`;
        calls.push({
          sequence: 0,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', id: callId, name: 'mcp__crossnode__operations_get', input: { operation_id: opId } }],
              },
            },
          },
        });
        receipts.push({
          sequence: 0,
          kind: 'host.tool_result',
          payload: { tool: 'operations_get', input: { operation_id: opId }, result: { data: { id: opId, status: 'succeeded' } } },
        });
      }
    }
    // Deterministically interleave early receipts, calls, native results, and late receipts
    const combined: StepEvent[] = [];
    for (let i = 0; i < Math.max(calls.length, receipts.length, nativeResults.length); i++) {
      if (i < receipts.length && i % 2 === 0) combined.push(receipts[i]!);
      if (i < calls.length) combined.push(calls[i]!);
      if (i < nativeResults.length) combined.push(nativeResults[i]!);
      if (i < receipts.length && i % 2 === 1) combined.push(receipts[i]!);
    }
    combined.forEach((ev, idx) => {
      ev.sequence = idx + 1;
    });

    const actual = buildSteps('claude', combined, true).map((s) => ({
      id: s.id,
      status: s.status,
      operationId: s.operationId,
      artifactIds: s.images?.map((img) => img.artifact?.id ?? null) ?? null,
    }));
    const expected = runFullScanReceiptOracle(combined);
    assert.deepEqual(actual, expected, `Mismatch against full-scan oracle on trial ${trial}`);
  }
});

test('receiptInputKey memoizes object keys via WeakMap and 1,500 mixed steps build within tight time budget', () => {
  let nestedReads = 0;
  const nestedRange: Record<string, unknown> = { start_line: 1 };
  Object.defineProperty(nestedRange, 'end_line', {
    enumerable: true,
    get() {
      nestedReads++;
      return 80;
    },
  });
  const callInput = { paths: ['packages/a.ts'], range: nestedRange, toolSummary: 'Read file' };
  const receiptInput = { paths: ['packages/a.ts'], range: nestedRange };

  const baseEvents: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'fr_1', name: 'mcp__crossnode__files_read', input: callInput },
            ],
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'host.tool_result',
      payload: {
        tool: 'files_read',
        input: receiptInput,
        result: { data: { files: [{ path: 'packages/a.ts' }] } },
      },
    },
  ];

  assert.equal(buildSteps('claude', baseEvents, true)[0]?.status, 'ok');
  const readsAfterFirst = nestedReads;
  // First serialization checks `value[k] !== undefined` and `value[k]` once (2 property reads), then caches in WeakMap
  assert.equal(readsAfterFirst, 2);
  for (let i = 0; i < 15; i++) {
    assert.equal(buildSteps('claude', baseEvents, true)[0]?.status, 'ok');
  }
  assert.equal(nestedReads, readsAfterFirst);

  // 1,500-step stress test mixing commands_exec + polls, changes_apply, files_read, and out-of-order receipts
  const events: StepEvent[] = [];
  let seq = 1;
  // 500 blocks x 3 tool steps = 1,500 tool steps before poll folding (folds 500 status polls into 500 commands -> 1,000 visible steps)
  for (let i = 0; i < 500; i++) {
    const opId = `op_bench_${i}`;
    const cmdKey = `idem_cmd_${i}`;
    const editKey = `idem_edit_${i}`;
    const filePath = `packages/mod_${i}/index.ts`;

    if (i % 3 === 0) {
      // Out-of-order early receipt before tool_use
      events.push({
        sequence: seq++,
        kind: 'host.tool_result',
        payload: {
          tool: 'changes_apply',
          input: { idempotency_key: editKey, files: [{ path: filePath }] },
          result: {
            data: {
              id: `op_edit_${i}`,
              status: 'succeeded',
              result: { files: [{ path: filePath, additions: 3, deletions: 1 }] },
            },
          },
        },
      });
    }

    events.push({
      sequence: seq++,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: `read_${i}`,
                name: 'mcp__crossnode__files_read',
                input: { paths: [filePath], range: { start_line: 1, end_line: 50 } },
              },
              {
                type: 'tool_use',
                id: `edit_${i}`,
                name: 'mcp__crossnode__changes_apply',
                input: { idempotency_key: editKey, files: [{ path: filePath, content: 'x' }] },
              },
              {
                type: 'tool_use',
                id: `cmd_${i}`,
                name: 'mcp__crossnode__commands_exec',
                input: { executable: 'node', args: ['test.js', String(i)], idempotency_key: cmdKey },
              },
            ],
          },
        },
      },
    });

    events.push({
      sequence: seq++,
      kind: 'host.tool_result',
      payload: {
        tool: 'files_read',
        input: { paths: [filePath] },
        result: { data: { status: 'succeeded' } },
      },
    });

    if (i % 3 !== 0) {
      events.push({
        sequence: seq++,
        kind: 'host.tool_result',
        payload: {
          tool: 'changes_apply',
          input: { idempotency_key: editKey, files: [{ path: filePath }] },
          result: {
            data: {
              id: `op_edit_${i}`,
              status: 'succeeded',
              result: { files: [{ path: filePath, additions: 3, deletions: 1 }] },
            },
          },
        },
      });
    }

    events.push({
      sequence: seq++,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_exec',
        input: { idempotency_key: cmdKey },
        result: { data: { id: opId, status: 'running' } },
      },
    });

    events.push({
      sequence: seq++,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: `status_${i}`,
                name: 'mcp__crossnode__commands_status',
                input: { operation_id: opId },
              },
            ],
          },
        },
      },
    });

    events.push({
      sequence: seq++,
      kind: 'host.tool_result',
      payload: {
        tool: 'commands_status',
        input: { operation_id: opId },
        result: { data: { id: opId, status: 'succeeded', result: { exit_code: 0, stdout: `ok-${i}` } } },
      },
    });
  }

  const t0 = performance.now();
  const built = buildSteps('claude', events, true);
  const elapsedMs = performance.now() - t0;

  // 500 reads + 500 edits + 500 folded commands = 1,500 visible settled steps (from 2,000 raw tool calls)
  assert.equal(built.length, 1500);
  assert.ok(built.every((s: Step) => s.status === 'ok'));
  assert.ok(
    elapsedMs < 400,
    `Expected 1,500+ step buildSteps with host receipts to complete < 400ms, took ${elapsedMs.toFixed(1)}ms`,
  );
});

test('extractClaudeTurnTokens caches events baseline via WeakMap without re-scanning events and matches reference oracle', () => {
  let payloadReads = 0;
  const rawPayloads: unknown[] = [];

  for (let i = 0; i < 1500; i++) {
    if (i % 300 === 0) {
      const round = i / 300 + 1;
      rawPayloads.push({
        native: {
          type: 'assistant',
          message: {
            id: `msg_hist_${round}`,
            stop_reason: 'tool_use',
            usage: {
              input_tokens: 1000 + round * 250,
              cache_read_input_tokens: 4000,
              output_tokens: 120 + round * 10,
            },
          },
        },
      });
    } else if (i % 50 === 0) {
      rawPayloads.push({
        native: {
          type: 'system',
          subtype: 'thinking_tokens',
          estimated_tokens: 24,
          estimated_tokens_delta: 24,
        },
      });
    } else {
      rawPayloads.push({
        tool: 'files_read',
        input: { paths: [`file_${i}.ts`] },
        result: { data: { status: 'succeeded' } },
      });
    }
  }

  // Reference check array (plain objects) + instrumented array (counting payload property reads)
  const plainEvents: StepEvent[] = rawPayloads.map((payload, idx) => ({
    sequence: idx + 1,
    kind: idx % 3 === 0 ? 'host.tool_result' : 'native.event',
    payload,
  }));

  const trackedEvents: StepEvent[] = rawPayloads.map((payload, idx) => {
    const ev = {
      sequence: idx + 1,
      kind: idx % 3 === 0 ? 'host.tool_result' : 'native.event',
    } as StepEvent;
    Object.defineProperty(ev, 'payload', {
      enumerable: true,
      get() {
        payloadReads++;
        return payload;
      },
    });
    return ev;
  });

  // First call scans trackedEvents exactly once
  const baseTokens = extractClaudeTurnTokens(trackedEvents);
  assert.deepEqual(baseTokens, referenceExtractClaudeTurnTokens(plainEvents));
  assert.equal(payloadReads, trackedEvents.length);

  // Simulate 150 streaming 4-char deltas mutating liveMap while trackedEvents reference is unchanged
  const liveMap = new Map<string, ClaudeStreamUsageEntry>();
  const currentMsg = { current: null as string | null };
  applyClaudeStreamUsage(
    {
      native: {
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            id: 'msg_live_active',
            usage: { input_tokens: 2800, cache_read_input_tokens: 5000, output_tokens: 4 },
          },
        },
      },
    },
    currentMsg,
    liveMap,
  );

  for (let step = 0; step < 150; step++) {
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'abcd' },
          },
        },
      },
      currentMsg,
      liveMap,
    );
    const actual = extractClaudeTurnTokens(trackedEvents, liveMap);
    if (step % 25 === 0 || step === 149) {
      assert.deepEqual(actual, referenceExtractClaudeTurnTokens(plainEvents, liveMap));
    }
  }

  // Zero re-scans of trackedEvents across 150 streaming updates!
  assert.equal(payloadReads, trackedEvents.length);

  // Also verify __stream__ fallback promotion and settled assistant override against reference oracle without re-scanning
  const fallbackLive = new Map<string, ClaudeStreamUsageEntry>([
    [
      '__stream__',
      {
        inputTokens: 9999,
        outputTokens: 400,
        reportedOutputTokens: 10,
        deltaChars: 1600,
        thinkingEstimatedTokens: 0,
      },
    ],
    [
      'msg_hist_2',
      {
        inputTokens: 7000,
        outputTokens: 999, // inflated live estimate should be overridden by stop_reason: 'tool_use'
        reportedOutputTokens: 50,
        deltaChars: 3996,
      },
    ],
  ]);
  assert.deepEqual(
    extractClaudeTurnTokens(trackedEvents, fallbackLive),
    referenceExtractClaudeTurnTokens(plainEvents, fallbackLive),
  );
  assert.equal(payloadReads, trackedEvents.length);
});

test('Claude live usage per-session subscription notifies only matching session subscribers on real token changes', () => {
  const sidA = 'perf-test-claude-sid-a';
  const sidB = 'perf-test-claude-sid-b';
  clearClaudeLiveStreamUsage(sidA);
  clearClaudeLiveStreamUsage(sidB);

  let ticksA = 0;
  let ticksB = 0;
  const unsubA = subscribeClaudeLiveStreamUsage(sidA, () => {
    ticksA++;
  });
  const unsubB = subscribeClaudeLiveStreamUsage(sidB, () => {
    ticksB++;
  });

  try {
    assert.equal(getClaudeLiveUsageTick(sidA), 0);
    assert.equal(
      captureClaudeLiveStreamUsage(sidA, {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: { id: 'm_a1', usage: { input_tokens: 400, output_tokens: 1 } },
          },
        },
      }),
      true,
    );
    assert.equal(ticksA, 1);
    assert.equal(ticksB, 0);
    assert.equal(getClaudeLiveUsageTick(sidA), 1);

    // 1-char delta keeps rounded estimate at 1 -> returns false -> zero notifications
    assert.equal(
      captureClaudeLiveStreamUsage(sidA, {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'x' },
          },
        },
      }),
      false,
    );
    assert.equal(ticksA, 1);

    // Additional 7 chars -> 8 chars = 2 tokens -> returns true -> notifies sidA only
    assert.equal(
      captureClaudeLiveStreamUsage(sidA, {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: '1234567' },
          },
        },
      }),
      true,
    );
    assert.equal(ticksA, 2);
    assert.equal(ticksB, 0);

    // External provider live usage notification for sidB only wakes sidB
    notifyClaudeLiveStreamUsage(sidB);
    assert.equal(ticksA, 2);
    assert.equal(ticksB, 1);

    // Clearing sidA notifies sidA once and wipes cached map & tick
    clearClaudeLiveStreamUsage(sidA);
    assert.equal(ticksA, 3);
    assert.equal(getClaudeLiveStreamUsage(sidA), undefined);
    assert.equal(getClaudeLiveUsageTick(sidA), 0);
  } finally {
    unsubA();
    unsubB();
    clearClaudeLiveStreamUsage(sidA);
    clearClaudeLiveStreamUsage(sidB);
  }
});

test('appendLiveDeltaChunk appends monotonically ordered deltas without filter scan and handles duplicates/reordering', async () => {
  const { appendLiveDeltaChunk } = await loadSwarmChatDeltaHelper();
  let chunks: LiveDeltaChunk[] = [];

  // Empty fast path
  chunks = appendLiveDeltaChunk(chunks, { seq: 11, text: 'Hello', sep: false }, 10);
  assert.deepEqual(chunks, [{ seq: 11, text: 'Hello', sep: false }]);

  // Strictly increasing fast path must NOT invoke Array.prototype.filter
  let filterCalls = 0;
  const origFilter = chunks.filter;
  chunks.filter = function (...args: Parameters<typeof origFilter>) {
    filterCalls++;
    return origFilter.apply(this, args);
  };
  const appended = appendLiveDeltaChunk(chunks, { seq: 12, text: ' world', sep: false }, 10);
  assert.equal(filterCalls, 0);
  assert.deepEqual(appended, [
    { seq: 11, text: 'Hello', sep: false },
    { seq: 12, text: ' world', sep: false },
  ]);

  // Duplicate sequence replaces prior chunk cleanly via filter fallback
  const deduped = appendLiveDeltaChunk(appended, { seq: 12, text: ' Crossnode', sep: true }, 10);
  assert.deepEqual(deduped, [
    { seq: 11, text: 'Hello', sep: false },
    { seq: 12, text: ' Crossnode', sep: true },
  ]);

  // Out-of-order sequence + advanced baseSeq prunes <= baseSeq and sorts ascending
  const next = appendLiveDeltaChunk(
    [
      { seq: 11, text: 'stale', sep: false },
      { seq: 15, text: 'later', sep: false },
    ],
    { seq: 13, text: 'earlier', sep: false },
    11,
  );
  assert.deepEqual(next, [
    { seq: 13, text: 'earlier', sep: false },
    { seq: 15, text: 'later', sep: false },
  ]);

  // 2,500 sequential streaming delta appends stay fast
  const t0 = performance.now();
  let streamState: LiveDeltaChunk[] = [];
  for (let seq = 1; seq <= 2500; seq++) {
    streamState = appendLiveDeltaChunk(streamState, { seq, text: 'a', sep: false }, 0);
  }
  const elapsed = performance.now() - t0;
  assert.equal(streamState.length, 2500);
  assert.ok(elapsed < 150, `Expected 2,500 delta appends < 150ms, took ${elapsed.toFixed(1)}ms`);
});

test('UI wiring invariants: liveUsageTick decoupled from useStepEvents, summarizeSteps memoized with locale, Swarm drawer uses useLiveResource', () => {
  const root = path.resolve('packages/workbench/src');
  const uiSteps = fs.readFileSync(path.join(root, 'ui-steps.tsx'), 'utf8');
  const uiTimeline = fs.readFileSync(path.join(root, 'ui-turn-timeline.tsx'), 'utf8');
  const uiWork = fs.readFileSync(path.join(root, 'ui-turn-work.tsx'), 'utf8');
  const uiSwarmChat = fs.readFileSync(path.join(root, 'ui-swarm-member-chat.tsx'), 'utf8');

  // useStepEvents no longer holds setLiveUsageTick React state
  assert.doesNotMatch(uiSteps, /setLiveUsageTick/);
  // TurnTimeline subscribes directly via useClaudeLiveUsageTick
  assert.match(uiTimeline, /useClaudeLiveUsageTick\s*\(/);
  // StepGroup and TurnWork Summary memoize summarizeSteps with locale dependency
  assert.match(uiSteps, /useMemo\(\(\)\s*=>\s*\{\s*void locale;\s*return summarizeSteps\(steps\);\s*\},\s*\[steps,\s*locale\]\)/);
  assert.match(uiWork, /useMemo\(\(\)\s*=>\s*\{\s*void locale;\s*return summarizeSteps\(steps,\s*true\);\s*\},\s*\[steps,\s*locale\]\)/);
  // SwarmMemberChatDrawer uses useLiveResource for swarm.member_sessions and preserves default stepsOpen state
  assert.match(uiSwarmChat, /const sessionsRes = useLiveResource\(/);
  assert.match(uiSwarmChat, /const \[stepsOpen, setStepsOpen\] = useState\(live\);/);
});
