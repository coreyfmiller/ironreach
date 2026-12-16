import { describe, expect, it } from 'vitest';

import { createFlowField } from './flowfield';
import { createHeightfield, findBuildableNear } from './heightfield';
import { TICK_RATE } from './constants';
import { createHarvestScenario, spawnHarvester, stepTimes } from './world';
import { vec2 } from './vec2';

/**
 * Budgets, not benchmarks.
 *
 * Flow-field solving happens on the main thread the first time a destination is
 * requested, so it has to fit inside a frame or the game visibly hitches when a
 * harvester is dispatched. These thresholds are loose enough not to fail on a
 * busy CI box and tight enough to catch an algorithmic regression.
 */

describe('performance budgets', () => {
  it('generates a map quickly enough to do it at load time', () => {
    const start = performance.now();
    createHeightfield(1);
    expect(performance.now() - start).toBeLessThan(250);
  });

  it('solves a flow field inside a frame budget', () => {
    const field = createHeightfield(1);
    const target = findBuildableNear(field, 0, 0);

    // Warm up, so the first run's JIT cost is not what gets measured.
    createFlowField(field, target.x, target.z);

    const start = performance.now();
    createFlowField(field, target.x, target.z);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(60);
  });

  it('steps a hundred harvesters faster than real time', () => {
    const world = createHarvestScenario();
    for (let i = 0; i < 99; i++) {
      spawnHarvester(world, 1, vec2(-10 + (i % 10) * 2.2, 8 + Math.floor(i / 10) * 2.2));
    }

    // Prime the field cache so this measures stepping, not solving.
    stepTimes(world, 4);

    const seconds = 10;
    const start = performance.now();
    stepTimes(world, TICK_RATE * seconds);
    const elapsed = performance.now() - start;

    // 100 units simulating 10 seconds of game time must take well under 10
    // seconds of wall clock. Flow fields are shared, so this should be a long
    // way inside budget.
    expect(elapsed).toBeLessThan(seconds * 1000 * 0.25);
  });
});
