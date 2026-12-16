import { describe, expect, it } from 'vitest';

import { createFlowField, isReachable, sampleFlow } from './flowfield';
import {
  cellIndex,
  cellToWorld,
  columnAt,
  createHeightfield,
  findBuildableNear,
  rowAt,
  type Heightfield,
} from './heightfield';

/**
 * Walk the field one cell at a time and report whether it leads home.
 *
 * This is the test that matters. A flow field that looks plausible but has a
 * local minimum will strand units in a dead end forever, and that bug is close
 * to invisible by inspection.
 */
const walkToTarget = (
  field: Heightfield,
  flow: ReturnType<typeof createFlowField>,
  startX: number,
  startZ: number,
  targetX: number,
  targetZ: number,
): { arrived: boolean; steps: number } => {
  let x = startX;
  let z = startZ;
  const stride = field.cellSize * 0.5;
  const maxSteps = field.resolution * 8;

  for (let step = 0; step < maxSteps; step++) {
    if (Math.hypot(x - targetX, z - targetZ) <= field.cellSize * 2) {
      return { arrived: true, steps: step };
    }
    const direction = sampleFlow(flow, field, x, z);
    if (direction.x === 0 && direction.z === 0) {
      return { arrived: false, steps: step };
    }
    x += direction.x * stride;
    z += direction.z * stride;
  }

  return { arrived: false, steps: maxSteps };
};

describe('flow field', () => {
  it('costs nothing to stand on the target', () => {
    const field = createHeightfield(1);
    const flow = createFlowField(field, 0, 0);
    const index = cellIndex(field, columnAt(field, 0), rowAt(field, 0));
    expect(flow.cost[index]).toBe(0);
  });

  it('marks impassable ground as unreachable', () => {
    // The generated map is now deliberately gentle and wholly passable, so this
    // is checked against a field with blocked cells punched into it by hand
    // rather than against whatever the noise happened to produce. That is the
    // stronger test anyway: it asserts the rule, not the map.
    const field = createHeightfield(1);
    const blocked = new Uint8Array(field.passable);
    for (let row = 40; row < 60; row++) {
      for (let col = 40; col < 60; col++) blocked[row * field.resolution + col] = 0;
    }
    const walled: typeof field = { ...field, passable: blocked };

    const flow = createFlowField(walled, 0, 0);

    let checked = 0;
    for (let i = 0; i < blocked.length; i++) {
      if (blocked[i] === 0) {
        expect(Number.isFinite(flow.cost[i] as number)).toBe(false);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('leads every reachable cell home, with no local minima', () => {
    const field = createHeightfield(1);
    const target = findBuildableNear(field, 0, 0);
    const flow = createFlowField(field, target.x, target.z);

    let tested = 0;
    let stranded = 0;

    // Sample a coarse lattice rather than all 16k cells, to keep this quick.
    for (let row = 2; row < field.resolution - 2; row += 7) {
      for (let col = 2; col < field.resolution - 2; col += 7) {
        const index = cellIndex(field, col, row);
        if (field.passable[index] !== 1) continue;
        if (!Number.isFinite(flow.cost[index] as number)) continue;

        const start = cellToWorld(field, col, row);
        tested++;
        const result = walkToTarget(
          field,
          flow,
          start.x,
          start.z,
          target.x,
          target.z,
        );
        if (!result.arrived) stranded++;
      }
    }

    expect(tested).toBeGreaterThan(100);
    expect(stranded).toBe(0);
  });

  it('routes around cliffs rather than through them', () => {
    const field = createHeightfield(1);
    const target = findBuildableNear(field, 0, 0);
    const flow = createFlowField(field, target.x, target.z);

    // Every step of every route must stay on driveable ground.
    for (let row = 4; row < field.resolution - 4; row += 11) {
      for (let col = 4; col < field.resolution - 4; col += 11) {
        const index = cellIndex(field, col, row);
        if (field.passable[index] !== 1) continue;
        if (!Number.isFinite(flow.cost[index] as number)) continue;

        let { x, z } = cellToWorld(field, col, row);
        for (let step = 0; step < 400; step++) {
          if (Math.hypot(x - target.x, z - target.z) <= field.cellSize * 2) break;
          const direction = sampleFlow(flow, field, x, z);
          if (direction.x === 0 && direction.z === 0) break;
          x += direction.x * field.cellSize * 0.5;
          z += direction.z * field.cellSize * 0.5;

          const here = cellIndex(field, columnAt(field, x), rowAt(field, z));
          expect(field.passable[here]).toBe(1);
        }
      }
    }
  });

  it('prefers the gentler route when a detour is cheaper than a climb', () => {
    const field = createHeightfield(1);
    const target = findBuildableNear(field, 0, 0);
    const flow = createFlowField(field, target.x, target.z);

    // Slope-weighted cost must exceed plain geometric distance somewhere,
    // otherwise terrain is not influencing routing at all.
    let costlierThanStraightLine = 0;
    for (let i = 0; i < flow.cost.length; i += 13) {
      const cost = flow.cost[i] as number;
      if (!Number.isFinite(cost) || cost === 0) continue;
      const col = i % field.resolution;
      const row = (i - col) / field.resolution;
      const world = cellToWorld(field, col, row);
      const straight = Math.hypot(world.x - target.x, world.z - target.z);
      if (cost > straight * 1.05) costlierThanStraightLine++;
    }
    expect(costlierThanStraightLine).toBeGreaterThan(20);
  });

  it('is deterministic', () => {
    const field = createHeightfield(2);
    const a = createFlowField(field, 10, -10);
    const b = createFlowField(field, 10, -10);
    expect(Array.from(a.cost)).toEqual(Array.from(b.cost));
    expect(Array.from(a.flowX)).toEqual(Array.from(b.flowX));
    expect(Array.from(a.flowZ)).toEqual(Array.from(b.flowZ));
  });

  it('reports reachability for a position', () => {
    const field = createHeightfield(1);
    const target = findBuildableNear(field, 0, 0);
    const flow = createFlowField(field, target.x, target.z);
    expect(isReachable(flow, field, target.x, target.z)).toBe(true);
  });
});
