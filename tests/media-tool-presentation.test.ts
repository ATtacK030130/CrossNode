import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeTool,
  buildSteps,
  summarizeSteps,
  type StepEvent,
} from '../packages/workbench/src/lib-steps.ts';
import { mediaToolMetadata } from '../packages/workbench/src/lib-media-tools.ts';
import { toolLabel } from '../packages/workbench/src/lib-labels.ts';
import { recordedActivity } from '../packages/workbench/src/lib-agent-activity.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  hostSessionActivity,
  nativeSessionActivity,
} from '../packages/coordinator/src/session-activity.ts';
import {
  deriveNativeRecoveryEffects,
  evaluateSessionRecovery,
} from '../packages/coordinator/src/session-recovery.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

const imageInput = { paths: ['output/review/claude-13.35.png', 'output/review/whale-25.20.png'] };
const videoInput = {
  path: 'output/promo/film.mp4',
  timestamps_ms: [0, 13350, 61001],
  max_width: 1280,
  crop: { x: 10, y: 20, width: 800, height: 600 },
};
const mediaResult = {
  data: {
    execution_node_id: 'windows-local',
    frames: [
      {
        path: 'output/promo/film.mp4',
        timestamp_ms: 13350,
        mime_type: 'image/png',
        width: 1280,
        height: 720,
        bytes: 1234,
        sha256: 'sha256:recorded-frame',
        image_base64: 'DO_NOT_DISPLAY_IMAGE_BYTES',
      },
    ],
  },
};
const event = (sequence: number, native: unknown): StepEvent => ({
  sequence,
  kind: 'native.event',
  payload: { native },
});

function nativePair(provider: string, tool: string, input: unknown, result: unknown): StepEvent[] {
  if (provider === 'claude')
    return [
      event(1, {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'media', name: 'mcp__crossnode__' + tool, input }],
        },
      }),
      event(2, {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'media',
              content: [
                { type: 'text', text: JSON.stringify(result) },
                { type: 'image', data: 'DO_NOT_DISPLAY_IMAGE_BLOCK' },
              ],
            },
          ],
        },
      }),
    ];
  if (provider === 'codex')
    return [
      event(1, {
        method: 'item/tool/call',
        params: { callId: 'media', tool: 'crossnode_' + tool, arguments: input },
      }),
      event(2, { method: 'crossnode/toolResult', params: { callId: 'media', tool, result } }),
    ];
  return [
    event(1, {
      method: 'session.event',
      params: {
        event: {
          type: 'assistant/message',
          data: {
            message: {
              content: [
                {
                  type: 'tool-call',
                  id: 'media',
                  name: 'mcp__crossnode__' + tool,
                  arguments: JSON.stringify(input),
                },
              ],
            },
          },
        },
      },
    }),
    event(2, {
      method: 'session.event',
      params: {
        event: {
          type: 'tool/call',
          data: {
            callId: 'media',
            name: 'mcp__crossnode__' + tool,
            arguments: JSON.stringify(input),
          },
        },
      },
    }),
    event(3, {
      method: 'session.event',
      params: {
        event: {
          type: 'tool/result',
          data: {
            message: {
              toolCallId: 'media',
              content: [
                { type: 'text', text: JSON.stringify(result) },
                { type: 'image', data: 'DO_NOT_DISPLAY_IMAGE_BLOCK' },
              ],
            },
          },
        },
      },
    }),
  ];
}

test('media tools retain relative paths and exact frame times under all provider name prefixes', () => {
  for (const prefix of ['', 'crossnode_', 'mcp__crossnode__']) {
    assert.deepEqual(describeTool(prefix + 'images_read', imageInput), {
      kind: 'read',
      verb: 'View images',
      target: imageInput.paths.join(', '),
      files: imageInput.paths,
    });
    assert.deepEqual(describeTool(prefix + 'video_frames', videoInput), {
      kind: 'read',
      verb: 'Extract video frames',
      target: 'output/promo/film.mp4 · 0:00.000, 0:13.350, 1:01.001',
      files: [videoInput.path],
    });
  }
  assert.equal(
    describeTool('video_frames', { path: 'clip.mp4', timestamps_ms: [-1, NaN, '13', 13350] })
      .target,
    'clip.mp4 · 0:13.350',
  );
});

test('media labels remain specific in Chinese and English without inventing new lifecycle phases', (t) => {
  t.after(() => setLocale('zh-CN'));
  assert.equal(toolLabel.images_read, '查看图片');
  assert.equal(toolLabel.video_frames, '提取视频帧');
  assert.equal(recordedActivity({ phase: 'reading', tool: 'video_frames' })?.label, '提取视频帧');
  setLocale('en');
  assert.equal(toolLabel.images_read, 'View images');
  assert.equal(toolLabel.video_frames, 'Extract video frames');
  assert.equal(recordedActivity({ phase: 'reading', tool: 'images_read' })?.label, 'View images');
  assert.equal(recordedActivity({ phase: 'reading', tool: 'images_read' })?.phase, 'reading');
});

test('Claude, Codex and DSH media calls settle as reads and preserve metadata without base64', () => {
  for (const provider of ['claude', 'codex', 'dsh']) {
    const source = nativePair(provider, 'video_frames', videoInput, mediaResult);
    const before = structuredClone(source);
    const steps = buildSteps(provider, source, true);
    assert.equal(steps.length, 1, provider);
    assert.equal(steps[0].kind, 'read');
    assert.equal(steps[0].verb, 'Extract video frames');
    assert.match(steps[0].target, /film\.mp4.*0:13\.350/);
    assert.equal(steps[0].status, 'ok');
    assert.equal(steps[0].toolName, 'video_frames');
    assert.deepEqual(steps[0].input, videoInput);
    const shown = JSON.stringify(steps);
    assert.ok(shown.includes('windows-local'));
    assert.ok(shown.includes('sha256:recorded-frame'));
    assert.ok(!shown.includes('DO_NOT_DISPLAY'));
    assert.ok(!shown.includes('image_base64'));
    assert.deepEqual(source, before, 'display projection must not alter audit or transport events');
    const summary = summarizeSteps(steps);
    assert.match(summary.text, /Read 1 file/);
    assert.ok(!summary.text.includes('command'));
    assert.equal(summary.incomplete, 0);
  }
});

test('a Host receipt before a DSH argument event still settles the correct media input', () => {
  const source = nativePair('dsh', 'video_frames', videoInput, mediaResult).slice(0, 2);
  source.unshift({
    sequence: 0,
    kind: 'host.tool_result',
    payload: { tool: 'video_frames', input: videoInput, result: mediaResult },
  });
  const steps = buildSteps('dsh', source, true);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].status, 'ok');
  assert.match(steps[0].target, /1:01\.001/);
});

test('missing image receipts and rejected media requests are not displayed as successful inspection', () => {
  const pending = buildSteps(
    'claude',
    nativePair('claude', 'images_read', imageInput, mediaResult).slice(0, 1),
    true,
  );
  assert.equal(pending[0].status, 'incomplete');
  const failure = buildSteps(
    'codex',
    nativePair('codex', 'images_read', imageInput, {
      error: { code: 'SCOPE_DENIED', message: 'Outside project' },
    }),
    true,
  );
  assert.equal(failure[0].status, 'failed');
  assert.match(failure[0].detail!, /SCOPE_DENIED/);
  const inlineError = buildSteps(
    'claude',
    nativePair('claude', 'images_read', imageInput, {
      error: { code: 'INVALID_IMAGE', message: 'Invalid data:image/png;base64,U0VDUkVU' },
    }),
    true,
  );
  assert.ok(!JSON.stringify(inlineError).includes('U0VDUkVU'));
});

test('display-only media sanitization removes image blocks and data URIs without altering other tools', () => {
  const source = {
    data: {
      frames: [
        {
          path: 'a.png',
          image_base64: 'SECRET_A',
          base64: 'SECRET_B',
          imageUrl: 'data:image/png;base64,U0VDUkVU',
        },
      ],
      content: [{ type: 'image', mimeType: 'image/png', data: 'SECRET_C' }],
      note: 'frame data:image/png;base64,U0VDUkVU',
    },
  };
  const shown = JSON.stringify(mediaToolMetadata('images_read', JSON.stringify(source)));
  assert.ok(!shown.includes('SECRET_'));
  assert.ok(!shown.includes('U0VDUkVU'));
  assert.ok(shown.includes('a.png'));
  assert.ok(shown.includes('mimeType'));
  assert.equal(
    mediaToolMetadata('files_read', source),
    source,
    'non-media source/code tools keep their existing display behavior',
  );
});

test('native and Host media activity is reading, never shell execution or an unknown phase', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const host = { store, config: { command_profiles: [] } } as unknown as Host;
  for (const tool of ['images_read', 'video_frames']) {
    const events = [
      [
        'claude',
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'mcp__crossnode__' + tool }] },
        },
      ],
      ['codex', { method: 'item/tool/call', params: { tool: 'crossnode_' + tool } }],
      [
        'dsh',
        {
          method: 'session.event',
          params: { event: { type: 'tool/call', data: { name: 'mcp__crossnode__' + tool } } },
        },
      ],
    ] as const;
    for (const [provider, native] of events) {
      assert.deepEqual(nativeSessionActivity(provider, 'native.event', native), {
        phase: 'reading',
        source: 'native',
        tool,
        command_profile: null,
      });
    }
    const op = store.create('grant-' + tool, tool, tool, {}).operation;
    store.finish(op.id, 'running', {});
    assert.deepEqual(hostSessionActivity(host, 'grant-' + tool), {
      phase: 'reading',
      source: 'host',
      tool,
      command_profile: null,
    });
  }
});

test('uncertain read-only media receipts do not create a new mutation recovery barrier', () => {
  for (const tool of ['images_read', 'video_frames']) {
    const effects = deriveNativeRecoveryEffects('claude', [
      {
        native: {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'media', name: 'mcp__crossnode__' + tool }],
          },
        },
      },
    ]);
    assert.equal(effects, 'read_only');
    assert.equal(
      evaluateSessionRecovery({
        status: 'unknown',
        provider: 'claude',
        native_session_id: 'native',
        runtime_directory: 'owned',
        interruption: 'runtime_transport_lost',
        worker: 'stopped',
        host_operations: [{ id: 'media', tool, status: 'unknown' }],
        native_effects: effects,
        pending_approval: false,
        uncertain_input: false,
      }).state,
      'resumable_interrupted',
    );
  }
});
