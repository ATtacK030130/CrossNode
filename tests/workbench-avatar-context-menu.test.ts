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

test('right-clicking anywhere on a Swarm member opens its one menu', async () => {
  const pane = await src('ui-swarm-pane.tsx');
  for (const [anchor, member] of [
    ['className="swarm-spotlight"', 'focusedMember'],
    ['className="swarm-roster-tile"', 'member'],
    ['className="swarm-member"', 'member'],
    ['className="swarm-member swarm-member-retired"', 'member, true'],
  ]) {
    const start = pane.indexOf(anchor);
    assert.ok(start > 0, anchor);
    assert.ok(pane.slice(start, start + 600).includes(`onContextMenu={(e) => memberMenu.open(e, ${member})}`), `${anchor}: opens the member menu`);
  }
  const menu = pane.slice(pane.indexOf('function useMemberMenu('), pane.indexOf('function OverviewTab('));
  assert.deepEqual([...menu.matchAll(/\{ id: '([^']+)'/g)].map((m) => m[1]), ['chat', 'status', 'model', 'messages']);
  assert.match(menu, /canSwitchModel && !retired/, 'switching the model follows the button');
  // The status popover keeps its anchor: the portrait on a card, the tile itself in the roster.
  assert.match(menu, /querySelector<HTMLElement>\('\.swarm-figure'\) \?\? card/);
  assert.match(menu, /onOpenTelemetry\(member\.name, anchor\)/);
  // The menu must not re-focus the spotlight or otherwise rearrange the side pane.
  assert.doesNotMatch(menu, /setSelectedMemberName/);
});
