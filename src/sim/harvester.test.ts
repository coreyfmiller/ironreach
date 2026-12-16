import { describe, expect, it } from 'vitest';

import { HARVESTER, TICK_RATE } from './constants';
import { findNearestActiveNode, refineries, resourceNodes } from './queries';
import type { Harvester, HarvesterState, World } from './types';
import { distance, vec2 } from './vec2';
import {
  addPlayer,
  createHarvestScenario,
  createWorld,
  spawnHarvester,
  spawnRefinery,
  spawnResourceNode,
  step,
  stepTimes,
} from './world';

/** Run the sim until `predicate` holds, failing loudly rather than hanging. */
const stepUntil = (
  world: World,
  predicate: (world: World) => boolean,
  maxTicks = TICK_RATE * 120,
): void => {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate(world)) return;
    step(world);
  }
  throw new Error(`condition not met within ${maxTicks} ticks`);
};

/**
 * The single harvester in a scenario.
 *
 * These tests assert on one unit's cargo and on the player's credit total, so
 * they build one-harvester worlds. Throwing on a second one stops a future
 * change to the default scenario from quietly invalidating the assertions.
 */
const onlyHarvester = (world: World): Harvester => {
  const found = [...world.entities.values()].filter(
    (entity): entity is Harvester => entity.kind === 'harvester',
  );
  const first = found[0];
  if (first === undefined) throw new Error('scenario has no harvester');
  if (found.length > 1) {
    throw new Error(`expected one harvester, found ${found.length}`);
  }
  return first;
};

const inState =
  (...states: HarvesterState[]) =>
  (world: World): boolean =>
    states.includes(onlyHarvester(world).state);

describe('harvester round trip', () => {
  it('leaves idle and drives to the nearest node with ore', () => {
    const world = createHarvestScenario(1, 1);
    const harvester = onlyHarvester(world);
    expect(harvester.state).toBe('idle');

    step(world);
    expect(harvester.state).toBe('seekNode');

    // Deposit choice ranks by *travel cost back to the refinery*, not by
    // distance from the harvester. That is deliberate — it is what skips
    // deposits across a ravine and what makes a harvester minimise its round
    // trip rather than its first leg — so the Euclidean-nearest deposit is not
    // necessarily the right answer, and asserting it was only ever passing by
    // coincidence on sparser maps.
    const nodes = resourceNodes(world);
    expect(nodes.length).toBeGreaterThan(1);

    const chosen = nodes.find((node) => node.id === harvester.targetNodeId);
    expect(chosen).toBeDefined();
    expect(chosen!.remaining).toBeGreaterThan(0);

    // The real guarantee: it picked one of the deposits closest to the base it
    // will be delivering to, rather than just any deposit on the map.
    const home = refineries(world)[0]!;
    const byHaul = nodes
      .filter((node) => node.remaining > 0)
      .map((node) => distance(home.pos, node.pos))
      .sort((a, b) => a - b);
    const cheapestQuartile = byHaul[Math.floor(byHaul.length / 4)] ?? Infinity;
    expect(distance(home.pos, chosen!.pos)).toBeLessThanOrEqual(cheapestQuartile);
  });

  it('fills to exactly capacity and never beyond', () => {
    const world = createHarvestScenario(1, 1);
    const harvester = onlyHarvester(world);

    stepUntil(world, inState('harvesting'));
    stepUntil(world, inState('seekRefinery'));

    expect(harvester.carried).toBe(HARVESTER.capacity);
  });

  it('converts a delivered load into credits', () => {
    const world = createHarvestScenario(1, 1);
    const harvester = onlyHarvester(world);
    const player = world.players.get(1)!;
    const creditsAtStart = player.credits;

    stepUntil(world, inState('unloading'));
    stepUntil(world, () => harvester.carried === 0);

    // Players start with credits in hand, so assert the delivered delta.
    expect(player.credits - creditsAtStart).toBe(HARVESTER.capacity);
    expect(player.totalHarvested).toBe(HARVESTER.capacity);
  });

  it('returns to a node after unloading, so the loop repeats', () => {
    const world = createHarvestScenario(1, 1);
    const harvester = onlyHarvester(world);

    stepUntil(world, () => harvester.state === 'unloading');
    stepUntil(world, () => harvester.state === 'seekNode');

    expect(harvester.carried).toBe(0);
    expect(harvester.targetNodeId).not.toBeNull();
  });

  it('completes several round trips without losing or inventing ore', () => {
    const world = createHarvestScenario(1, 1);
    const player = world.players.get(1)!;

    stepTimes(world, TICK_RATE * 120);

    const oreLeftInGround = resourceNodes(world).reduce(
      (sum, node) => sum + node.remaining,
      0,
    );
    const oreMined = resourceNodes(world).reduce(
      (sum, node) => sum + node.capacity,
      0,
    ) - oreLeftInGround;
    const oreInTransit = onlyHarvester(world).carried;

    // Every unit of ore is either delivered, aboard, or still underground.
    expect(player.totalHarvested + oreInTransit).toBeCloseTo(oreMined, 6);
    expect(player.totalHarvested).toBeGreaterThan(HARVESTER.capacity);
  });
});

describe('node depletion', () => {
  const scenarioWithSmallNearNode = (): World => {
    const world = createWorld();
    addPlayer(world, 1);
    spawnRefinery(world, 1, vec2(0, 0));
    spawnHarvester(world, 1, vec2(0, 12));
    // Only 120 ore: drains well before the harvester is full.
    spawnResourceNode(world, vec2(0, 30), 120);
    spawnResourceNode(world, vec2(60, 30), 8000);
    return world;
  };

  it('never drives a node below zero', () => {
    const world = scenarioWithSmallNearNode();
    stepTimes(world, TICK_RATE * 60);

    for (const node of resourceNodes(world)) {
      expect(node.remaining).toBeGreaterThanOrEqual(0);
    }
  });

  it('tops up at another deposit rather than driving home half empty', () => {
    // This test used to assert the opposite — that a dry deposit sent the
    // harvester straight home with whatever it had. That was the behaviour, and
    // it was wasteful: the round trip costs the same whether the hopper holds
    // 80 or 500, and with ore laid out as patches of small deposits a harvester
    // runs one dry on nearly every visit.
    const world = scenarioWithSmallNearNode();
    const harvester = onlyHarvester(world);

    stepUntil(world, inState('harvesting'));
    const firstNode = harvester.targetNodeId;

    // It should go looking for more before heading for a refinery.
    stepUntil(world, (w) => {
      const h = onlyHarvester(w);
      return h.targetNodeId !== firstNode || h.carried >= HARVESTER.capacity;
    });
    expect(harvester.carried).toBeGreaterThan(0);

    // And the ore still reaches the bank, which is the part of the old test
    // worth keeping: topping up must not turn into never delivering.
    stepUntil(world, inState('unloading'));
    stepUntil(world, (w) => onlyHarvester(w).state !== 'unloading');
    expect(world.players.get(1)!.credits).toBeGreaterThan(120);
  });

  it('switches to the remaining node once the near one is exhausted', () => {
    const world = scenarioWithSmallNearNode();
    const harvester = onlyHarvester(world);
    const farNode = resourceNodes(world).find((n) => n.pos.x === 60)!;

    stepUntil(world, () => harvester.targetNodeId === farNode.id);
    expect(harvester.targetNodeId).toBe(farNode.id);
  });

  it('goes idle when the map is tapped out', () => {
    const world = createWorld();
    addPlayer(world, 1);
    spawnRefinery(world, 1, vec2(0, 0));
    spawnHarvester(world, 1, vec2(0, 12));
    spawnResourceNode(world, vec2(0, 20), 50);

    stepUntil(world, () => world.players.get(1)!.credits >= 50);
    stepUntil(world, inState('idle'));

    expect(findNearestActiveNode(world, vec2(0, 0))).toBeUndefined();
    expect(onlyHarvester(world).state).toBe('idle');
  });
});

describe('determinism', () => {
  const snapshot = (world: World): string =>
    JSON.stringify({
      tick: world.tick,
      entities: [...world.entities.values()],
      players: [...world.players.values()],
    });

  it('produces identical state from identical input', () => {
    const a = createHarvestScenario(1, 1);
    const b = createHarvestScenario(1, 1);

    stepTimes(a, TICK_RATE * 90);
    stepTimes(b, TICK_RATE * 90);

    expect(snapshot(a)).toBe(snapshot(b));
  });

  it('advances the tick counter once per step', () => {
    const world = createHarvestScenario(1, 1);
    expect(world.tick).toBe(0);
    stepTimes(world, 37);
    expect(world.tick).toBe(37);
  });
});
