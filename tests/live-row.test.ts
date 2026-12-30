import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CrystalMotion, type CrystalState } from '../packages/workbench/src/lib-antigravity-crystal.ts';
import { MarkMotion, type MarkState } from '../packages/workbench/src/lib-claude-mark.ts';
import { CYCLE as INK_CYCLE, inkEdge, inkHome, inkPose } from '../packages/workbench/src/lib-codex-ink.ts';
import { liveLine, runningStep, stepState } from '../packages/workbench/src/lib-live-row.ts';
import { CODEX_SPINNER_VERBS, DSH_SPINNER_VERBS, GROK_SPINNER_VERBS, MINIMAX_SPINNER_VERBS, PI_SPINNER_VERBS, ZCODE_SPINNER_VERBS } from '../packages/workbench/src/lib-provider-spinner.ts';
import { buildSteps, summarizeSteps, type StepEvent } from '../packages/workbench/src/lib-steps.ts';
import { CYCLE as DIVE_CYCLE, dived, spray } from '../packages/workbench/src/lib-whale-dive.ts';
import { COUNT, DotsMotion, type DotsState } from '../packages/workbench/src/lib-zcode-dots.ts';

type Call = { name: string; input: Record<string, unknown>; done?: boolean };

function claudeSteps(calls: Call[]) {
  const events = [
    { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm1',
      content: calls.map((call, index) => ({ type: 'tool_use', id: 't' + index, name: call.name, input: call.input })) } } } },
    { sequence: 2, kind: 'native.event', payload: { native: { type: 'user', message: {
      content: calls.flatMap((call, index) => (call.done === false ? [] : [{ type: 'tool_result', tool_use_id: 't' + index, content: 'ok' }])) } } } },
  ] as unknown as StepEvent[];
  return buildSteps('claude', events, false);
}

test('the live row takes its words and its shape from the running operation first', () => {
  const steps = claudeSteps([
    { name: 'Read', input: { file_path: 'src/app.tsx' } },
    { name: 'Grep', input: { pattern: 'StepGroup', path: 'tests' }, done: false },
  ]);
  const step = runningStep(steps);
  const line = liveLine({ provider: 'claude', seed: 's', activity: { phase: 'editing' } }, step);
  assert.deepEqual({ state: line.state, verb: line.verb, target: line.target }, { state: 'read', verb: 'Searching', target: '"StepGroup" in tests' });
});

test('with nothing running it falls back to the reported phase, or to one stable verb', () => {
  assert.equal(liveLine({ provider: 'claude', seed: 's', activity: { phase: 'editing' } }).state, 'edit');
  const idle = liveLine({ provider: 'claude', seed: 's' });
  assert.equal(idle.state, 'think');
  assert.match(idle.verb, /^\S+…$/);
  assert.equal(liveLine({ provider: 'claude', seed: 's', activity: { phase: 'thinking' } }).verb, idle.verb);
});

test('compacting the context is a state of its own', () => {
  const line = liveLine({ provider: 'claude', seed: 's', activity: { phase: 'compacting_context' } });
  assert.deepEqual([line.state, line.verb], ['pack', 'Compacting context…']);
});

test('the mark packs a page into a ball without a jump, round after round', () => {
  const motion = new MarkMotion('think'), step = 1 / 60;
  motion.go('pack');
  motion.advance(0.6);
  let drops = 0;
  for (let frame = 0; frame < 60 * 12; frame++) {
    const before = motion.bodies.map(({ x, y, w }) => ({ x, y, w }));
    motion.advance(step);
    motion.bodies.forEach((body, i) => {
      const was = before[i]!;
      assert.ok([body.x, body.y, body.w, body.qx, body.qy, motion.extra.tear, motion.extra.root].every(Number.isFinite));
      if (body.w > 0.5 && was.w > 0.5) assert.ok(Math.hypot(body.x - was.x, body.y - was.y) < 2.5, `frame ${frame} jumps`);
    });
    if (motion.extra.tear > 1.5) drops++;
  }
  assert.ok(drops > 20, 'the drop has its point');
});

test('waiting for the reader outranks the operation that is still open', () => {
  const [step] = claudeSteps([{ name: 'Bash', input: { command: 'npm test' }, done: false }]);
  assert.deepEqual(liveLine({ provider: 'claude', seed: 's', activity: { phase: 'waiting_approval' } }, step), { state: 'wait', verb: 'Waiting for your approval' });
  assert.equal(liveLine({ provider: 'claude', seed: 's', activity: { phase: 'waiting_input' } }, step).verb, 'Waiting for your answer');
});

test('documents are written, code is edited, commands run and the web is searched', () => {
  const states = claudeSteps([
    { name: 'Write', input: { file_path: 'docs/a.md', content: 'x' } },
    { name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' } },
    { name: 'Bash', input: { command: 'npm test' } },
    { name: 'WebSearch', input: { query: 'x' } },
  ]).map(stepState);
  assert.deepEqual(states, ['compose', 'edit', 'run', 'search']);
});

test('the named summary leads with the changed files; the plain one is unchanged', () => {
  const steps = claudeSteps([
    { name: 'Read', input: { file_path: 'src/a.ts' } },
    { name: 'Read', input: { file_path: 'src/c.ts' } },
    { name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' } },
    { name: 'Edit', input: { file_path: 'src/b.css', old_string: 'a', new_string: 'b' } },
    { name: 'Bash', input: { command: 'npm test' } },
  ]);
  const named = summarizeSteps(steps, true), plain = summarizeSteps(steps);
  assert.equal(named.text, 'Edited a.ts and b.css, read c.ts, ran 1 command', 'a file that was then edited is not listed as read');
  assert.deepEqual(named.stats, { additions: 2, deletions: 2 });
  assert.equal(plain.text, 'Ran 1 command, read 2 files, changed 2 files');
  assert.equal(plain.stats, null);
});

test('three files are counted, and names that repeat keep their folder', () => {
  const edit = (file_path: string) => ({ name: 'Edit', input: { file_path, old_string: 'a', new_string: 'b' } });
  assert.equal(summarizeSteps(claudeSteps([edit('a.ts'), edit('b.ts'), edit('c.ts')]), true).text, 'Edited 3 files');
  assert.equal(summarizeSteps(claudeSteps([edit('x/index.ts'), edit('y/index.ts')]), true).text, 'Edited x/index.ts and y/index.ts');
});

const native = (sequence: number, value: unknown) => ({ sequence, kind: 'native.event', payload: { native: value } }) as unknown as StepEvent;
const search = { query: 'StepGroup', path: 'tests' };
const acpCall = (status: string) => native(1, { method: 'session/update', params: { sessionId: 's', update: {
  sessionUpdate: 'tool_call', toolCallId: 'a', title: 'mcp__crossnode__files_search', rawInput: search, status } } });

test('every agent names its running operation in the same words', () => {
  const running: Record<string, StepEvent> = {
    codex: native(1, { method: 'item/started', params: { threadId: 't', turnId: 'u', item: { id: 'a', type: 'dynamicToolCall', tool: 'crossnode_files_search', arguments: search, status: 'inProgress' } } }),
    dsh: native(1, { method: 'session.event', params: { event: { type: 'tool/call', data: { callId: 'a', name: 'mcp__crossnode__files_search', arguments: JSON.stringify(search) } } } }),
    // Some ACP agents report a call as pending until it is done.
    grok: acpCall('pending'), minimax: acpCall('in_progress'), pi: acpCall('in_progress'), antigravity: acpCall('in_progress'), zcode: acpCall('pending'),
  };
  for (const [provider, event] of Object.entries(running)) {
    const line = liveLine({ provider, seed: 's' }, runningStep(buildSteps(provider, [event], false)));
    assert.deepEqual([line.state, line.verb, line.target], ['read', 'Searching', '"StepGroup" in tests'], provider);
  }
});

test('a pending call stops counting once something has come after it', () => {
  const later = native(2, { method: 'session/update', params: { sessionId: 's', update: {
    sessionUpdate: 'tool_call', toolCallId: 'b', title: 'mcp__crossnode__files_list', rawInput: { path: '.' }, status: 'completed' } } });
  assert.equal(runningStep(buildSteps('grok', [acpCall('pending'), later], false)), undefined);
});

test('while it only thinks, each agent keeps its own verb', () => {
  const own: Record<string, readonly string[]> = { codex: CODEX_SPINNER_VERBS, dsh: DSH_SPINNER_VERBS, grok: GROK_SPINNER_VERBS, minimax: MINIMAX_SPINNER_VERBS, pi: PI_SPINNER_VERBS, zcode: ZCODE_SPINNER_VERBS };
  for (const [provider, verbs] of Object.entries(own)) {
    const { state, verb } = liveLine({ provider, seed: 's', activity: { phase: 'thinking' } });
    assert.equal(state, 'think');
    assert.ok(verbs.includes(verb.replace(/…$/, '')), `${provider}: ${verb}`);
  }
});

test('only the ellipsis of Claude and Antigravity waves, and never behind an operation', () => {
  const waves = (provider: string) => !!liveLine({ provider, seed: 's' }).wave;
  assert.deepEqual(['claude', 'antigravity', 'codex', 'dsh', 'grok', 'minimax', 'pi', 'zcode'].filter(waves), ['claude', 'antigravity']);
  const [step] = claudeSteps([{ name: 'Bash', input: { command: 'npm test' }, done: false }]);
  assert.equal(liveLine({ provider: 'claude', seed: 's' }, step).wave, undefined);
});

test('the crystal keeps every shard finite, near its field and whole through every change of state', () => {
  const states: CrystalState[] = ['think', 'reply', 'read', 'search', 'edit', 'run', 'compose', 'wait', 'pack'];
  const motion = new CrystalMotion('think'), count = motion.slots.length;
  const check = (what: string) => {
    assert.equal(motion.slots.length, count, what);
    for (const { cx, cy, a, s, al, cells } of motion.slots) {
      assert.ok([cx, cy, a, s, al].every(Number.isFinite) && cells.length > 0, what);
      assert.ok(cells.every((cell) => cell.c.every(Number.isFinite)), what);
      assert.ok(al < 0.02 || (Math.abs(cx - 15) < 24 && Math.abs(cy - 15) < 24), `${what} leaves the row`);
    }
  };
  for (const from of states) for (const to of states) for (const early of [0.1, 0.9]) {
    motion.go(from);
    motion.advance(early);
    motion.go(to);
    for (let frame = 0; frame < 60; frame++) {
      motion.advance(1 / 30);
      check(`${from} to ${to}`);
    }
  }
  for (const state of states) {
    motion.hold(state);
    check(`${state} held`);
    assert.equal(motion.motes.length, 0);
  }
  motion.go('gone');
  motion.advance(1);
  assert.ok(motion.slots.every((slot) => slot.al < 0.02), 'it leaves completely');
});

test('the packed crystal is solid and lies still, without a bounce, until it grows back', () => {
  const motion = new CrystalMotion('pack');
  const seats = () => motion.grains!.map(({ x, y }) => `${Math.round(y * 100) / 100}:${Math.round(x * 100) / 100}`).sort();
  motion.advance(1.2);
  const packed = seats(), rows = new Map<number, number[]>();
  assert.equal(new Set(packed).size, packed.length, 'no pixel hides another');
  for (const { x, y } of motion.grains!) rows.set(y, [...(rows.get(y) ?? []), x]);
  for (const [y, row] of rows) assert.equal(Math.max(...row) - Math.min(...row) + 1, row.length, `row ${y} has a gap`);
  for (let frame = 0; frame < 50; frame++) {
    motion.advance(1 / 60);
    assert.deepEqual(seats(), packed, `it moves in frame ${frame}`);
  }
  motion.advance(1.25);
  assert.equal(motion.grains, null, 'by the end of the round it is the whole gem again');
});

test('work that goes on mid-compaction sends every pixel of the crystal straight home', () => {
  for (const after of [0.5, 1, 1.5, 2.3, 2.8]) {
    const motion = new CrystalMotion('pack');
    motion.advance(after);
    motion.go('think');
    motion.advance(0.001);
    let before = motion.grains!, way: { x: number; y: number }[] | null = null;
    for (let frame = 0; frame < 22; frame++) {
      motion.advance(1 / 60);
      if (!motion.grains) break;
      const moved = motion.grains.map(({ x, y }, i) => ({ x: x - before[i]!.x, y: y - before[i]!.y }));
      assert.ok(motion.grains.every(({ x, y, c }) => [x, y, ...c].every(Number.isFinite)));
      way?.forEach((was, i) => assert.ok(was.x * moved[i]!.x + was.y * moved[i]!.y > -1e-6, `${after}: a pixel turns back`));
      [before, way] = [motion.grains, moved];
    }
    assert.equal(motion.grains, null, `${after}: it is whole again`);
  }
});

test('the ink of a compaction stays on its canvas, never runs dry and ends as the point it came from', () => {
  const POINT = 4.9, border = Array.from({ length: 25 }, (_, i) => i - 2).flatMap((i) => [[i, -2], [i, 22], [-2, i], [22, i]] as const);
  for (let t = 0; t < INK_CYCLE * 2.2; t += 1 / 60) {
    const pose = inkPose(t, POINT);
    assert.ok([pose.ink, pose.flat, pose.at, ...pose.blobs.flatMap(Object.values)].every(Number.isFinite) && pose.ink > 0.5 && pose.ink <= 1, `${t}`);
    assert.ok(border.every(([x, y]) => inkEdge(pose, x, y) > 1), `${t}: it is cut off`);
    let covered = 0;
    for (let y = 0; y <= 20; y++) for (let x = 0; x <= 20; x++) if (inkEdge(pose, x, y) < 0) covered++;
    assert.ok(covered > 20, `${t}: hardly any ink is left`);
    const home = inkHome(pose, 1, POINT);
    for (const [x, y] of [[10 + POINT, 10], [10, 10 - POINT], [10 - POINT, 10]] as const) assert.ok(Math.abs(inkEdge(home, x, y)) < 0.05, `${t}: it is not the point`);
  }
});

test('the whale dives and comes up without a jump, inside its canvas, and is small and solid at the bottom', () => {
  const step = 1 / 60, dots = Array.from({ length: 63 }, (_, i) => [(i % 9) / 8, Math.floor(i / 9) / 6] as const);
  // The canvas reaches 5 px beyond the 27 x 21 glyph.
  const inside = (x: number, y: number) => x > -5 && x < 32 && y > -5 && y < 26;
  let before: { x: number; y: number }[] | null = null;
  for (let t = 0; t < DIVE_CYCLE * 2.2; t += step) {
    const now = dots.map(([dx, dy]) => {
      const { x, y, cos, sin } = dived(t, dx, dy, 1), ox = (dx - 0.5) * 24.84, oy = (dy - 0.5) * 18.28;
      return { x: 13.5 + x + ox * cos - oy * sin, y: 10.5 + y + ox * sin + oy * cos };
    });
    now.forEach(({ x, y }, i) => {
      assert.ok(inside(x, y), `${t}: a dot is cut off`);
      if (before) assert.ok(Math.hypot(x - before[i]!.x, y - before[i]!.y) < 1.5, `${t}: a dot jumps`);
    });
    for (const { x, y, r, al } of spray(t)) assert.ok(r > 0 && al >= 0 && al <= 1 && (al < 0.05 || inside(x, y)), `${t}: spray`);
    before = now;
  }
  const deep = dived(2.2, 0.5, 0.5, 1);
  assert.ok(deep.size < 0.5 && deep.press > 0.95);
  const { x, y, cos, sin, size, press } = dived(2.2, 0.3, 0.3, 0);
  assert.ok(x === 0 && y === 0 && cos === 1 && sin === 0 && size === 1 && press === 0, 'at the surface nothing is moved');
});

test('the dots stay finite, in their row and never jump while they can be seen', () => {
  const states: DotsState[] = ['think', 'reply', 'read', 'search', 'edit', 'run', 'compose', 'wait'];
  const motion = new DotsMotion('think'), step = 1 / 60;
  const early = new DotsMotion('edit');
  early.advance(-0.004); // a frame may be dated just before it was asked for
  assert.equal(early.dots.length, COUNT);
  const frame = (what: string) => {
    const before = motion.dots;
    motion.advance(step);
    assert.equal(motion.dots.length, COUNT, what);
    motion.dots.forEach((d, i) => {
      const was = before[i]!;
      assert.ok([d.x, d.y, d.r, d.a, d.lit].every(Number.isFinite) && d.r > 0 && d.a >= 0 && d.a <= 1.001, what);
      if (d.a > 0.05) assert.ok(Math.abs(d.x - 10) < 12.5 && Math.abs(d.y - 10) < 12.5, `${what} leaves the row`);
      if (d.a > 0.3 && was.a > 0.3) assert.ok(Math.hypot(d.x - was.x, d.y - was.y) < 5, `${what} jumps`);
    });
  };
  for (const from of states) for (const to of states) for (const frames of [6, 24, 90]) {
    motion.go(from);
    for (let i = 0; i < frames; i++) frame(`${from} before ${to}`);
    motion.go(to);
    for (let i = 0; i < 40; i++) frame(`${from} to ${to}`);
  }
  for (const state of states) { // long enough for every pose to come round
    motion.go(state);
    for (let i = 0; i < 60 * 20; i++) frame(state);
    motion.hold(state);
    assert.ok(motion.dots.filter((d) => d.a > 0.2).length >= 12, `${state} can be seen when held`);
  }
  motion.go('gone');
  motion.advance(0.2);
  motion.advance(0.3);
  assert.ok(motion.dots.every((d) => d.a < 0.02), 'it leaves completely');
});

test('the mark stays finite and inside its row through every change of state', () => {
  const states: MarkState[] = ['think', 'read', 'search', 'edit', 'run', 'compose', 'wait', 'pack'];
  const motion = new MarkMotion('think');
  for (const from of states) for (const to of states) {
    motion.go(from);
    motion.advance(0.3);
    motion.go(to);
    for (let frame = 0; frame < 60; frame++) {
      motion.advance(1 / 60);
      for (const body of motion.bodies) {
        assert.ok([body.x, body.y, body.w, body.qx, body.qy].every(Number.isFinite), `${from} to ${to}`);
        assert.ok(Math.abs(body.x - 10) < 16 && Math.abs(body.y - 10) < 16, `${from} to ${to} leaves the row`);
      }
    }
  }
  motion.go('gone');
  motion.advance(1);
  assert.ok(motion.bodies.every((body) => Math.abs(body.w) < 0.2), 'it folds away completely');
});
