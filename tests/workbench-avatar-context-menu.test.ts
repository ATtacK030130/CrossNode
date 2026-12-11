import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const src = (name: string) => readFile(new URL(`../packages/workbench/src/${name}`, import.meta.url), 'utf8');

function videoTags(source: string): string[] {
  return [...source.matchAll(/<video\b[\s\S]*?\/>/g)].map((m) => m[0]);
}

test('decorative character videos suppress the native video context menu and PiP', async () => {
  for (const file of ['ui-daily-avatar.tsx', 'ui-imported-character.tsx', 'ui-session-video-layer.tsx']) {
    const tags = videoTags(await src(file));
    assert.ok(tags.length > 0, `${file} renders a <video>`);
    for (const tag of tags) {
      assert.match(tag, /disablePictureInPicture/, `${file}: PiP disabled`);
      assert.match(tag, /onContextMenu=\{\(?event\)? => event\.preventDefault\(\)\}/, `${file}: native menu suppressed`);
    }
  }
});

test('session video layer lets callers override the default context-menu guard', async () => {
  const tag = videoTags(await src('ui-session-video-layer.tsx'))[0]!;
  assert.ok(tag.indexOf('onContextMenu') < tag.indexOf('{...props}'), 'guard precedes the prop spread');
});

test('right-clicking a Swarm member portrait opens its status popover', async () => {
  const pane = await src('ui-swarm-pane.tsx');
  const roster = pane.slice(pane.indexOf('className="swarm-roster-tile"'), pane.indexOf('className="swarm-roster-avatar"'));
  assert.match(roster, /onContextMenu=\{\(e\) => \{[\s\S]*e\.preventDefault\(\);[\s\S]*onOpenTelemetry\(member\.name, e\.currentTarget\)/);
  // Peeking must not re-focus the spotlight or otherwise rearrange the side pane.
  const handler = roster.slice(roster.indexOf('onContextMenu'));
  assert.doesNotMatch(handler, /setSelectedMemberName/);
  for (const anchor of ['className="swarm-spotlight"', 'className="swarm-member"']) {
    const start = pane.indexOf(anchor);
    assert.ok(start > 0, anchor);
    const block = pane.slice(start, start + 600);
    assert.match(block, /closest\('\.swarm-figure'\)/, `${anchor}: only the portrait is a trigger`);
    assert.match(block, /onOpenTelemetry\(/, `${anchor}: opens telemetry`);
  }
});
