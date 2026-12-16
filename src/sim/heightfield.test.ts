import { describe, expect, it } from 'vitest';

import {
  cellIndex,
  cellToWorld,
  columnAt,
  createHeightfield,
  findBuildableNear,
  isPassableAt,
  passableFraction,
  rowAt,
  sampleGradient,
  sampleHeight,
  GRID,
} from './heightfield';

describe('heightfield generation', () => {
  it('is deterministic for a given seed', () => {
    const a = createHeightfield(7);
    const b = createHeightfield(7);
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
    expect(Array.from(a.passable)).toEqual(Array.from(b.passable));
  });

  it('produces a different map for a different seed', () => {
    const a = createHeightfield(1);
    const b = createHeightfield(2);
    expect(Array.from(a.heights)).not.toEqual(Array.from(b.heights));
  });

  it('fills the grid with finite elevations', () => {
    const field = createHeightfield(3);
    expect(field.heights).toHaveLength(GRID * GRID);
    for (const height of field.heights) {
      expect(Number.isFinite(height)).toBe(true);
    }
  });

  it('leaves a flat, driveable basin at the centre for the opening base', () => {
    const field = createHeightfield(4);
    for (let z = -24; z <= 24; z += 8) {
      for (let x = -24; x <= 24; x += 8) {
        expect(isPassableAt(field, x, z)).toBe(true);
        expect(sampleGradient(field, x, z)).toBeLessThan(0.2);
      }
    }
  });

  it('generates terrain that is fully traversable', () => {
    // This assertion was inverted on purpose, and the change is a design
    // decision rather than a fix.
    //
    // It used to require some impassable ground, on the theory that a map with
    // no cliffs makes the pathfinder pointless. Two attempts at carrying real
    // relief on a 256 m map — 27 m terraced, then 21 m smoothed — both produced
    // slope-derived cliffs that enclosed pockets, and the flow field then had
    // local minima that stranded units permanently. Three routing tests caught
    // it both times.
    //
    // The map is now deliberately gentle and wholly connected. Terrain no
    // longer creates chokepoints; placed obstacles are the right way to get
    // those back, because their connectivity can be reasoned about instead of
    // falling out of a noise function.
    for (const seed of [1, 2, 3, 11, 42]) {
      expect(passableFraction(createHeightfield(seed))).toBeGreaterThan(0.98);
    }
  });
});

describe('sampling', () => {
  it('interpolates between the surrounding vertices', () => {
    const field = createHeightfield(5);
    const col = 40;
    const row = 40;
    const a = cellToWorld(field, col, row);
    const b = cellToWorld(field, col + 1, row);

    const left = field.heights[cellIndex(field, col, row)] as number;
    const right = field.heights[cellIndex(field, col + 1, row)] as number;
    const middle = sampleHeight(field, (a.x + b.x) / 2, a.z);

    expect(middle).toBeGreaterThanOrEqual(Math.min(left, right) - 1e-6);
    expect(middle).toBeLessThanOrEqual(Math.max(left, right) + 1e-6);
  });

  it('agrees with the raw grid at vertex positions', () => {
    const field = createHeightfield(6);
    for (const [col, row] of [
      [10, 10],
      [64, 64],
      [100, 23],
    ] as const) {
      const world = cellToWorld(field, col, row);
      const expected = field.heights[cellIndex(field, col, row)] as number;
      expect(sampleHeight(field, world.x, world.z)).toBeCloseTo(expected, 4);
    }
  });

  it('clamps sampling at the map edge instead of reading out of bounds', () => {
    const field = createHeightfield(8);
    const far = field.size;
    expect(Number.isFinite(sampleHeight(field, -far, -far))).toBe(true);
    expect(Number.isFinite(sampleHeight(field, far, far))).toBe(true);
    expect(columnAt(field, far)).toBe(GRID - 1);
    expect(rowAt(field, -far)).toBe(0);
  });
});

describe('findBuildableNear', () => {
  it('returns ground that is passable and gently sloped', () => {
    const field = createHeightfield(9);
    for (const [x, z] of [
      [0, 0],
      [-62, 54],
      [78, -36],
      [110, 110],
    ] as const) {
      const spot = findBuildableNear(field, x, z);
      expect(isPassableAt(field, spot.x, spot.z)).toBe(true);
      expect(sampleGradient(field, spot.x, spot.z)).toBeLessThanOrEqual(0.2201);
    }
  });

  it('leaves an already-flat location where it is', () => {
    const field = createHeightfield(10);
    const spot = findBuildableNear(field, 0, 0);
    expect(Math.hypot(spot.x, spot.z)).toBeLessThan(field.cellSize * 1.5);
  });
});
