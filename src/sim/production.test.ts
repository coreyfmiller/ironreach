import { describe, expect, it } from 'vitest';

import { issueCommand } from './commands';
import { PRODUCTION, SEPARATION, STARTING_CREDITS, TICK_RATE } from './constants';
import { buildProgress, enqueueBuild } from './production';
import { harvesters, refineries, resourceNodes } from './queries';
import { placeStructure } from './structures';
import { isFactory, type Factory } from './types';
import type { World } from './types';
import { distance } from './vec2';
import { createHarvestScenario, step, stepTimes } from './world';

const theRefinery = (world: World) => {
  const found = refineries(world)[0];
  if (found === undefined) throw new Error('scenario has no refinery');
  return found;
};

/**
 * Units are produced at a factory now, not the refinery. The sandbox scenario
 * only ships a refinery, so tests add the rest of the base they need.
 */
const withFactory = (world: World): Factory => {
  const base = theRefinery(world);
  placeStructure(world, 'power', 1, { x: base.pos.x + 16, z: base.pos.z }, true);
  const factory = placeStructure(
    world,
    'factory',
    1,
    { x: base.pos.x - 16, z: base.pos.z },
    true,
  );
  if (!isFactory(factory)) throw new Error('expected a factory');
  return factory;
};

describe('production queue', () => {
  it('charges up front and queues the item', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const player = world.players.get(1)!;

    expect(enqueueBuild(world, refinery.id, 'harvester')).toBe('ok');
    expect(refinery.queue).toHaveLength(1);
    expect(player.credits).toBe(STARTING_CREDITS - PRODUCTION.harvesterCost);
  });

  it('refuses an order the player cannot afford', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const player = world.players.get(1)!;
    player.credits = PRODUCTION.harvesterCost - 1;

    expect(enqueueBuild(world, refinery.id, 'harvester')).toBe('cannotAfford');
    expect(refinery.queue).toHaveLength(0);
    expect(player.credits).toBe(PRODUCTION.harvesterCost - 1);
  });

  it('caps the queue length', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    world.players.get(1)!.credits = 1_000_000;

    for (let i = 0; i < PRODUCTION.maxQueueLength; i++) {
      expect(enqueueBuild(world, refinery.id, 'harvester')).toBe('ok');
    }
    expect(enqueueBuild(world, refinery.id, 'harvester')).toBe('queueFull');
    expect(refinery.queue).toHaveLength(PRODUCTION.maxQueueLength);
  });

  it('delivers a finished unit and spends the full build time doing it', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const before = harvesters(world).length;

    issueCommand(world, {
      kind: 'produce',
      buildingId: refinery.id,
      item: 'harvester',
    });
    step(world);
    expect(refinery.queue).toHaveLength(1);

    // One tick short of done, nothing has appeared yet.
    stepTimes(world, TICK_RATE * PRODUCTION.harvesterBuildSeconds - 2);
    expect(harvesters(world)).toHaveLength(before);

    stepTimes(world, 3);
    expect(harvesters(world)).toHaveLength(before + 1);
    expect(refinery.queue).toHaveLength(0);
  });

  it('refunds a cancelled item in full', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const player = world.players.get(1)!;
    const creditsAtStart = player.credits;

    issueCommand(world, {
      kind: 'produce',
      buildingId: refinery.id,
      item: 'harvester',
    });
    step(world);
    expect(player.credits).toBe(creditsAtStart - PRODUCTION.harvesterCost);

    // Part-built, then cancelled. The refund is whole: handing back a fraction
    // after a long wait is how you teach players never to queue anything.
    stepTimes(world, TICK_RATE * 6);
    issueCommand(world, { kind: 'cancelProduction', buildingId: refinery.id });
    step(world);

    expect(refinery.queue).toHaveLength(0);
    expect(player.credits).toBe(creditsAtStart);
  });

  it('reports progress for the item in hand', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    expect(buildProgress(refinery)).toBeNull();

    enqueueBuild(world, refinery.id, 'harvester');
    expect(buildProgress(refinery)).toBeCloseTo(0, 3);

    stepTimes(world, TICK_RATE * (PRODUCTION.harvesterBuildSeconds / 2));
    expect(buildProgress(refinery)).toBeCloseTo(0.5, 2);
  });

  it('puts a new unit on ground it can stand on, and it starts working', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const existing = new Set(harvesters(world).map((h) => h.id));

    enqueueBuild(world, refinery.id, 'harvester');
    stepTimes(world, TICK_RATE * (PRODUCTION.harvesterBuildSeconds + 1));

    const fresh = harvesters(world).find((h) => !existing.has(h.id));
    expect(fresh).toBeDefined();

    // It should join the loop on its own, not sit on the pad.
    stepTimes(world, TICK_RATE * 4);
    expect(fresh!.state).not.toBe('idle');
  });

  it('lets a rally point redirect where units appear', () => {
    const world = createHarvestScenario(1, 1);
    const refinery = withFactory(world);
    const existing = new Set(harvesters(world).map((h) => h.id));

    issueCommand(world, {
      kind: 'setRally',
      buildingId: refinery.id,
      x: 26,
      z: -14,
    });
    step(world);

    enqueueBuild(world, refinery.id, 'harvester');
    stepTimes(world, TICK_RATE * (PRODUCTION.harvesterBuildSeconds + 1));

    const fresh = harvesters(world).find((h) => !existing.has(h.id));
    expect(fresh).toBeDefined();
    expect(distance(fresh!.pos, { x: 26, z: -14 })).toBeLessThan(14);
  });
});

describe('economy shape', () => {
  it('gives the player enough ore for a real session', () => {
    const world = createHarvestScenario();
    const total = resourceNodes(world).reduce((sum, n) => sum + n.remaining, 0);

    // Three harvesters pull roughly 62 ore/second. Under 60,000 total and the
    // map strips before the economy gets interesting.
    expect(total).toBeGreaterThan(60_000);
  });

  it('puts the poorer deposits closest to home', () => {
    const world = createHarvestScenario();
    const refinery = withFactory(world);
    const nodes = resourceNodes(world)
      .map((node) => ({
        distance: distance(refinery.pos, node.pos),
        amount: node.capacity,
      }))
      .sort((a, b) => a.distance - b.distance);

    const nearest = nodes.slice(0, 2);
    const furthest = nodes.slice(-4);
    const mean = (xs: typeof nodes) =>
      xs.reduce((sum, n) => sum + n.amount, 0) / xs.length;

    // Growth needs a direction. Rich ore out in the hills is what gives the
    // player a reason to leave the opening basin.
    expect(mean(furthest)).toBeGreaterThan(mean(nearest));
  });

  it('is reproducible from a seed and varies between seeds', () => {
    const layout = (seed: number): string =>
      JSON.stringify(
        resourceNodes(createHarvestScenario(seed)).map((n) => [
          n.pos.x,
          n.pos.z,
          n.capacity,
        ]),
      );

    expect(layout(5)).toBe(layout(5));
    expect(layout(5)).not.toBe(layout(6));
  });
});

describe('local avoidance', () => {
  it('never lets units occupy the same ground', () => {
    const world = createHarvestScenario(1, 8);
    const unitIds = harvesters(world).map((h) => h.id);

    issueCommand(world, { kind: 'move', unitIds, x: 0, z: 24, queue: false });
    stepTimes(world, TICK_RATE * 25);

    // Units crossing paths legitimately pass close, so this is the test for
    // genuine interpenetration rather than for polite spacing.
    const units = harvesters(world);
    for (let a = 0; a < units.length; a++) {
      for (let b = a + 1; b < units.length; b++) {
        expect(distance(units[a]!.pos, units[b]!.pos)).toBeGreaterThan(0.9);
      }
    }
  });

  it('spreads harvesters around a deposit instead of stacking on it', () => {
    // A deposit is one point, and only four or five units fit within a few
    // metres of a point while holding station apart. Aimed at the centre they
    // either pile up or orbit forever; both have been bugs here. Units now work
    // a ring of slots around the ore.
    const world = createHarvestScenario(1, 8);

    // Harvesters spend most of a cycle in transit, so wait for a moment when
    // several are actually at the face rather than sampling a fixed tick.
    let working = harvesters(world).filter((u) => u.state === 'harvesting');
    for (let i = 0; i < TICK_RATE * 120 && working.length < 3; i++) {
      stepTimes(world, 1);
      working = harvesters(world).filter((u) => u.state === 'harvesting');
    }
    expect(working.length).toBeGreaterThanOrEqual(3);

    for (let a = 0; a < working.length; a++) {
      for (let b = a + 1; b < working.length; b++) {
        expect(
          distance(working[a]!.pos, working[b]!.pos),
          'two harvesters are standing in the same spot',
        ).toBeGreaterThan(SEPARATION.radius * 0.6);
      }
    }
  });

  it('does not stop units reaching their destination', () => {
    const world = createHarvestScenario(1, 8);
    const player = world.players.get(1)!;

    // Crowd pressure must bend routes, not cancel them. If separation wins
    // over travel the units mill about and income goes to zero.
    stepTimes(world, TICK_RATE * 90);
    expect(player.totalHarvested).toBeGreaterThan(2000);
  });
});
