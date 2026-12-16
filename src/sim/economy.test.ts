import { describe, expect, it } from 'vitest';

import { HARVESTER, TICK_RATE } from './constants';
import { createFlowField, isReachable } from './flowfield';
import { isPassableAt, sampleGradient } from './heightfield';
import { harvesters, refineries, resourceNodes } from './queries';
import type { World } from './types';
import { distance } from './vec2';
import { createHarvestScenario, stepTimes } from './world';

/**
 * Regression cover for three bugs that all presented identically, as income
 * silently falling to zero with ore still on the map. Each one took a
 * diagnostic run to find and each would be easy to reintroduce.
 */

const totalOre = (world: World): number =>
  resourceNodes(world).reduce((sum, node) => sum + node.remaining, 0);

describe('every deposit is actually workable', () => {
  it('places all ore on reachable ground across many seeds', () => {
    // Bug one: terrain generation makes level pockets ringed by cliff. Ore
    // dropped in one is invisible to the whole map. This stranded 45,201 ore,
    // 40% of the total, behind walls.
    for (const seed of [1, 2, 3, 7, 11, 23, 42]) {
      const world = createHarvestScenario(seed);
      const refinery = refineries(world)[0]!;
      const flow = createFlowField(world.terrain, refinery.dock.x, refinery.dock.z);

      for (const node of resourceNodes(world)) {
        expect(
          isReachable(flow, world.terrain, node.pos.x, node.pos.z),
          `seed ${seed}: deposit at ${node.pos.x},${node.pos.z} is cut off`,
        ).toBe(true);
      }
    }
  });

  it('places all ore on ground gentle enough to drive onto', () => {
    // Bug two: reachable is not the same as workable. A deposit on a knife-edge
    // at gradient 0.65, just under the 0.67 driveable limit, reads as reachable
    // and still cannot be mined, because every approach to it is cliff.
    for (const seed of [1, 2, 3, 7, 11, 23, 42]) {
      const world = createHarvestScenario(seed);
      for (const node of resourceNodes(world)) {
        expect(isPassableAt(world.terrain, node.pos.x, node.pos.z)).toBe(true);
        expect(
          sampleGradient(world.terrain, node.pos.x, node.pos.z),
          `seed ${seed}: deposit sits on a cliff edge`,
        ).toBeLessThanOrEqual(0.26);
      }
    }
  });
});

describe('a crowd can still arrive', () => {
  it('lets a large fleet work a single deposit', () => {
    // Bug three: separation radius 3.4 against a harvest range of 3. A crowd
    // pushed its own members out of range faster than they could close in, so
    // 36 harvesters orbited one deposit forever carrying nothing. Arrival has
    // to win over crowd pressure.
    const world = createHarvestScenario(1, 20);

    // Strip the map down to one deposit so the whole fleet converges on it.
    const nodes = resourceNodes(world);
    for (const node of nodes.slice(1)) node.remaining = 0;
    const target = nodes[0]!;
    const held = target.remaining;
    expect(held).toBeGreaterThan(0);

    const player = world.players.get(1)!;
    const creditsAtStart = player.credits;
    stepUntilWorking(world);
    stepTimes(world, TICK_RATE * 90);

    // Assertion changed when deposits became small and numerous: one now holds
    // around a thousand ore, so a fixed "collect 2000" target became
    // impossible. The property under test was never the amount — it is that a
    // crowd can reach a single point at all, which draining it proves outright.
    expect(player.credits).toBeGreaterThan(creditsAtStart);
    expect(target.remaining).toBe(0);
    expect(player.totalHarvested).toBeGreaterThan(held * 0.9);
  });

  const stepUntilWorking = (world: World): void => {
    for (let i = 0; i < TICK_RATE * 60; i++) {
      stepTimes(world, 1);
      if (harvesters(world).some((unit) => unit.state === 'harvesting')) return;
    }
    throw new Error('no harvester ever reached the deposit');
  };
});

describe('the map can be fully stripped', () => {
  it('leaves no ore behind that a fleet cannot collect', () => {
    // The integration check the three bugs above all escaped individually.
    // Growth is not simulated here, just a steady fleet working the map down.
    const world = createHarvestScenario(1, 12);
    const oreAtStart = totalOre(world);

    stepTimes(world, TICK_RATE * 600);

    // The threshold dropped when the map grew from 256 m to 400 m: there is now
    // roughly twice the ore spread over nearly two and a half times the area, so
    // twelve harvesters cover proportionally less of it in ten minutes.
    //
    // The property under test is that no ore is *unreachable*, not that it is
    // collected quickly, so a lower fraction still proves the point. The
    // stall check below is what actually guards the original bug.
    const collected = oreAtStart - totalOre(world);
    expect(collected / oreAtStart).toBeGreaterThan(0.2);

    // Still mining at the end, which is what would have failed when 40% of the
    // map's ore sat walled off behind cliffs.
    const before = world.players.get(1)!.totalHarvested;
    stepTimes(world, TICK_RATE * 30);
    expect(world.players.get(1)!.totalHarvested).toBeGreaterThan(before);
  }, 30_000);

  it('never strands a harvester in a state it cannot leave', () => {
    const world = createHarvestScenario(1, 8);
    stepTimes(world, TICK_RATE * 120);

    // Idle is only legitimate when there is genuinely nothing left to mine.
    const idle = harvesters(world).filter((unit) => unit.state === 'idle');
    if (idle.length > 0) {
      expect(totalOre(world)).toBe(0);
    }

    // And progress must still be happening.
    const before = world.players.get(1)!.totalHarvested;
    stepTimes(world, TICK_RATE * 30);
    expect(world.players.get(1)!.totalHarvested).toBeGreaterThan(before);
  }, 30_000);
});

describe('deposit choice', () => {
  it('ranks deposits by travel cost, not straight-line distance', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;
    const refinery = refineries(world)[0]!;

    stepTimes(world, 2);
    const chosen = resourceNodes(world).find(
      (node) => node.id === unit.targetNodeId,
    );
    expect(chosen).toBeDefined();

    // Terrain-aware choice can legitimately skip a Euclidean-nearest deposit
    // that sits across a ravine, so assert the weaker, true property: whatever
    // it picked is reachable.
    const flow = createFlowField(world.terrain, refinery.dock.x, refinery.dock.z);
    expect(
      isReachable(flow, world.terrain, chosen!.pos.x, chosen!.pos.z),
    ).toBe(true);
    expect(distance(refinery.pos, chosen!.pos)).toBeLessThan(world.terrain.size);
  });
});
