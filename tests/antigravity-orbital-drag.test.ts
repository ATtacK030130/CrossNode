import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOrbitalDrag,
  projectOrbitalPoint,
} from '../packages/workbench/src/lib-antigravity-orbital.ts';

const baseFrame = { cx: 160, cy: 120, R: 80 };

test('orbital vertical drag rotates front-facing points in the pointer direction', () => {
  const start = { spin: 0, tiltBy: 0 };
  const frontPoints: Array<[number, number, number]> = [
    [0, -0.8, 0],
    [0, 0, 0.8],
    [0.2, -0.5, 0.4],
  ];

  const draggedDown = applyOrbitalDrag(start, 0, 25);
  const draggedUp = applyOrbitalDrag(start, 0, -25);

  assert.equal(draggedDown.spin, 0);
  assert.equal(draggedUp.spin, 0);
  assert.ok(draggedDown.tiltBy < start.tiltBy);
  assert.ok(draggedUp.tiltBy > start.tiltBy);

  for (const [x, y, z] of frontPoints) {
    const before = projectOrbitalPoint(x, y, z, { ...baseFrame, ...start });
    const down = projectOrbitalPoint(x, y, z, { ...baseFrame, ...draggedDown });
    const up = projectOrbitalPoint(x, y, z, { ...baseFrame, ...draggedUp });

    assert.ok(before.toward > 0, 'test point should face the viewer');
    assert.ok(down.toward > 0);
    assert.ok(up.toward > 0);
    assert.ok(
      down.y > before.y,
      `dragging down (dy > 0) should increase screen y for front point [${x}, ${y}, ${z}]`,
    );
    assert.ok(
      up.y < before.y,
      `dragging up (dy < 0) should decrease screen y for front point [${x}, ${y}, ${z}]`,
    );
  }
});

test('orbital horizontal drag keeps front-edge points moving right on positive dx', () => {
  const start = { spin: 0, tiltBy: 0 };
  const frontEdge: [number, number, number] = [0, -0.8, 0];

  const draggedRight = applyOrbitalDrag(start, 25, 0);
  const draggedLeft = applyOrbitalDrag(start, -25, 0);

  assert.equal(draggedRight.tiltBy, 0);
  assert.equal(draggedLeft.tiltBy, 0);

  const before = projectOrbitalPoint(...frontEdge, { ...baseFrame, ...start });
  const right = projectOrbitalPoint(...frontEdge, { ...baseFrame, ...draggedRight });
  const left = projectOrbitalPoint(...frontEdge, { ...baseFrame, ...draggedLeft });

  assert.ok(before.toward > 0);
  assert.ok(right.x > before.x, 'dragging right (dx > 0) should increase screen x on front edge');
  assert.ok(left.x < before.x, 'dragging left (dx < 0) should decrease screen x on front edge');
});

test('orbital drag clamps tiltBy to [-0.75, 0.55]', () => {
  const farDown = applyOrbitalDrag({ spin: 0, tiltBy: 0 }, 0, 500);
  assert.equal(farDown.tiltBy, -0.75);

  const farUp = applyOrbitalDrag({ spin: 0, tiltBy: 0 }, 0, -500);
  assert.equal(farUp.tiltBy, 0.55);

  // Sequential drags remain clamped at both bounds.
  const stepDown = applyOrbitalDrag({ spin: 0, tiltBy: -0.7 }, 0, 20);
  assert.equal(stepDown.tiltBy, -0.75);

  const stepUp = applyOrbitalDrag({ spin: 0, tiltBy: 0.5 }, 0, -20);
  assert.equal(stepUp.tiltBy, 0.55);
});
