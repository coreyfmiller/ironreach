import { describe, expect, it } from 'vitest';

import { CREDITS_PER_ORE, ORE_GRADES, TICK_RATE } from './constants';
import { updateHarvester } from './harvester';
import type { Harvester, Refinery, ResourceNode, World } from './types';
import { angleDelta, vec2 } from './vec2';
import { createSkirmish, spawnResourceNode, step } from './world';

/**
 * Ore grades.
 *
 * The thing worth guarding is that value follows the *load* rather than the
 * deposit a harvester happened to finish at. A harvester tops up at a second
 * deposit whenever the first runs dry, and the two can be different grades, so
 * any scheme that multiplies at the refinery quietly mispays every mixed load.
 */

const nodesOf = (world: World): ResourceNode[] =>
  [...world.entities.values()].filter(
    (e): e is ResourceNode => e.kind === 'resourceNode',
  );

const harvesterOf = (world: World, owner: number): Harvester =>
  [...world.entities.values()].find(
    (e): e is Harvester => e.kind === 'harvester' && e.owner === owner,
  )!;

describe('generation', () => {
  it('produces both grades on a normal map', () => {
    const world = createSkirmish(1);
    const nodes = nodesOf(world);
    expect(nodes.length).toBeGreaterThan(20);

    const rich = nodes.filter((n) => n.grade === 'rich');
    const common = nodes.filter((n) => n.grade === 'common');
    expect(rich.length).toBeGreaterThan(0);
    expect(common.length).toBeGreaterThan(rich.length);
  });

  it('places the same pockets for the same seed', () => {
    // Both sides get a mirrored map and a replay has to find rich ore where it
    // was, so the roll comes from the map's own seeded generator.
    const signature = (seed: number): string =>
      nodesOf(createSkirmish(seed))
        .map((n) => `${Math.round(n.pos.x)},${Math.round(n.pos.z)},${n.grade}`)
        .sort()
        .join('|');
    expect(signature(7)).toBe(signature(7));
    expect(signature(7)).not.toBe(signature(8));
  });

  it('gives rich pockets less ore than common deposits', () => {
    const world = createSkirmish(3);
    const nodes = nodesOf(world);
    const avg = (grade: string): number => {
      const of = nodes.filter((n) => n.grade === grade);
      return of.reduce((sum, n) => sum + n.capacity, 0) / Math.max(of.length, 1);
    };
    // Worth more per unit *and* lasting as long would make rich ore simply the
    // best place to mine forever. Running dry fast is what makes it a place you
    // contest and then leave.
    expect(avg('rich')).toBeLessThan(avg('common'));
  });
});

describe('what a load is worth', () => {
  /** Mine a node to a given load and return the credits that banked. */
  const mineAndSell = (grade: 'common' | 'rich'): number => {
    const world = createSkirmish(1);
    const player = world.players.get(1)!;
    const harvester = harvesterOf(world, 1);

    // Clear the map's own ore so the harvester cannot wander to another patch.
    for (const node of nodesOf(world)) world.entities.delete(node.id);
    const node = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 6, harvester.pos.z),
      400,
      grade,
    );

    harvester.state = 'harvesting';
    harvester.targetNodeId = node.id;
    harvester.carried = 0;
    harvester.cargoValue = 0;

    const before = player.credits;
    for (let i = 0; i < TICK_RATE * 180; i++) {
      step(world);
      if (harvester.carried === 0 && player.credits > before) break;
    }
    return player.credits - before;
  };

  it('pays more for a rich load than a common one', () => {
    const common = mineAndSell('common');
    const rich = mineAndSell('rich');
    expect(common).toBeGreaterThan(0);
    expect(rich).toBeGreaterThan(common);
  }, 60_000);

  it('banks value as ore is dug, not when it is sold', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    for (const node of nodesOf(world)) world.entities.delete(node.id);
    const node = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 4, harvester.pos.z),
      500,
      'rich',
    );

    harvester.state = 'harvesting';
    harvester.targetNodeId = node.id;
    harvester.carried = 0;
    harvester.cargoValue = 0;

    updateHarvester(world, harvester, 1, [harvester]);
    expect(harvester.carried).toBeGreaterThan(0);
    // The multiplier is applied at the face, so the cargo is already worth more
    // than its tonnage before it ever reaches a refinery.
    expect(harvester.cargoValue).toBeCloseTo(
      harvester.carried * CREDITS_PER_ORE * ORE_GRADES.rich.value,
      4,
    );
  });

  it('pays a mixed load correctly for both halves', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    for (const node of nodesOf(world)) world.entities.delete(node.id);

    // Half a load of common, then half of rich. This is the case that any
    // "multiply at the refinery" scheme gets wrong.
    const common = spawnResourceNode(world, vec2(harvester.pos.x + 4, harvester.pos.z), 50, 'common');
    harvester.state = 'harvesting';
    harvester.targetNodeId = common.id;
    harvester.carried = 0;
    harvester.cargoValue = 0;
    while (common.remaining > 0) updateHarvester(world, harvester, 0.5, [harvester]);

    const afterCommon = harvester.cargoValue;
    const tonnesCommon = harvester.carried;
    expect(afterCommon).toBeCloseTo(tonnesCommon * ORE_GRADES.common.value, 3);

    const rich = spawnResourceNode(world, vec2(harvester.pos.x + 4, harvester.pos.z), 50, 'rich');
    harvester.state = 'harvesting';
    harvester.targetNodeId = rich.id;
    const tonnesBefore = harvester.carried;
    updateHarvester(world, harvester, 1, [harvester]);
    const added = harvester.carried - tonnesBefore;

    expect(added).toBeGreaterThan(0);
    expect(harvester.cargoValue).toBeCloseTo(
      afterCommon + added * ORE_GRADES.rich.value,
      3,
    );
  });
});

describe('filling the hopper', () => {
  it('moves to another deposit instead of driving home half empty', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    for (const node of nodesOf(world)) world.entities.delete(node.id);

    // A deposit holding a fraction of a load, and a full one further out. The
    // round trip costs the same either way, so delivering the small one alone
    // is pure waste — and with ore laid out as patches of small deposits this
    // happens constantly.
    const small = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 8, harvester.pos.z + 4),
      80,
    );
    const big = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 26, harvester.pos.z - 10),
      900,
    );

    harvester.carried = 0;
    harvester.cargoValue = 0;
    harvester.state = 'seekNode';
    harvester.targetNodeId = small.id;

    let visitedBig = false;
    for (let i = 0; i < TICK_RATE * 240; i++) {
      step(world);
      if (harvester.targetNodeId === big.id) visitedBig = true;
      if ((harvester.state as string) === 'unloading') break;
    }

    expect(small.remaining).toBe(0);
    // It must have gone on to the second deposit rather than heading home with
    // 80 of a 500 capacity aboard.
    expect(visitedBig).toBe(true);
    expect(harvester.carried).toBeGreaterThan(80);
  }, 60_000);

  it('still delivers a part load when nothing is left to work', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    for (const node of nodesOf(world)) world.entities.delete(node.id);
    const only = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 8, harvester.pos.z + 4),
      120,
    );

    harvester.carried = 0;
    harvester.cargoValue = 0;
    harvester.state = 'seekNode';
    harvester.targetNodeId = only.id;

    const before = world.players.get(1)!.credits;
    for (let i = 0; i < TICK_RATE * 240; i++) {
      step(world);
      if (world.players.get(1)!.credits > before) break;
    }

    // Topping up must not become "never deliver". With the map stripped there
    // is nowhere else to go, so the part load has to be banked rather than
    // driven around forever.
    expect(world.players.get(1)!.credits).toBeGreaterThan(before);
  }, 60_000);
});

describe('working a deposit', () => {
  it('turns to face the ore rather than digging off to one side', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    for (const node of nodesOf(world)) world.entities.delete(node.id);
    const node = spawnResourceNode(
      world,
      vec2(harvester.pos.x + 12, harvester.pos.z + 9),
      600,
    );

    harvester.carried = 0;
    harvester.cargoValue = 0;
    harvester.state = 'seekNode';
    harvester.targetNodeId = node.id;

    for (let i = 0; i < TICK_RATE * 90; i++) {
      step(world);
      if ((harvester.state as string) === 'harvesting') break;
    }
    expect(harvester.state).toBe('harvesting');

    // Measure while it is still at the face.
    //
    // A full load is 500 ore at 250 a second, so the harvester works a deposit
    // for only two seconds before driving off. Waiting three seconds and then
    // reading the heading measured a vehicle already on its way to the refinery
    // and facing the refinery, which is correct behaviour reported as failure.
    let best = -1;
    for (let i = 0; i < TICK_RATE * 2; i++) {
      step(world);
      if ((harvester.state as string) !== 'harvesting') break;
      const bearing = Math.atan2(
        node.pos.x - harvester.pos.x,
        node.pos.z - harvester.pos.z,
      );
      best = Math.max(best, Math.cos(harvester.rot - bearing));
    }

    // Harvesters park on one of eight slots around a deposit so a fleet can
    // share a patch, and they used to arrive pointing wherever the approach
    // ended — so the digging animation played into empty ground beside the ore.
    expect(best).toBeGreaterThan(0.9);
  }, 60_000);
});

describe('backing into the dock', () => {
  it('ends up facing away from the refinery while unloading', () => {
    const world = createSkirmish(1);
    const harvester = harvesterOf(world, 1);
    const refinery = [...world.entities.values()].find(
      (e): e is Refinery => e.kind === 'refinery' && e.owner === 1,
    )!;

    harvester.carried = harvester.capacity;
    harvester.cargoValue = harvester.capacity;
    harvester.state = 'seekRefinery';
    harvester.homeRefineryId = refinery.id;

    let sawReversing = false;
    let worstTurn = 0;
    let previousRot = harvester.rot;
    for (let i = 0; i < TICK_RATE * 120; i++) {
      step(world);
      const state: string = harvester.state;
      // Measure the sharpest single-tick turn *during the dock manoeuvre only*.
      //
      // Measuring the whole trip instead caught something else entirely:
      // `advanceToward` assigns a mover's heading from its travel direction, so
      // every unit in the game snaps round by up to 180 degrees on the tick it
      // starts moving. That is long-standing navigation behaviour shared by
      // tanks and harvesters alike, and folding it into this assertion made a
      // 1.6 radian reading look like the pivot was broken when the pivot was
      // fine.
      if (state === 'reversing') {
        if (sawReversing) {
          worstTurn = Math.max(
            worstTurn,
            Math.abs(angleDelta(previousRot, harvester.rot)),
          );
        }
        sawReversing = true;
      }
      previousRot = harvester.rot;
      if (state === 'unloading') break;
    }

    expect(harvester.state).toBe('unloading');

    // No frame may snap the vehicle round.
    //
    // The first version assigned the reversed heading outright, so one tick
    // contained a full 180 degree flip and the manoeuvre read as the harvester
    // being spun on the spot by hand. A tick is 50 ms, so a 2.2 rad/s turn is
    // 0.11 rad; anything far above that is a snap rather than a turn.
    expect(worstTurn).toBeLessThan(0.35);
    // It must have gone through the reversing leg rather than driving straight
    // in nose first.
    expect(sawReversing).toBe(true);

    // The renderer tips the hopper rearward, so the back has to point at the
    // building or the load lands on the ground behind it — which is exactly
    // what it used to do.
    // Measure against whatever depot it actually docked at, not the one the
    // test nominated. The HQ accepts ore as well, so `acquireRefinery` is free
    // to send a harvester there instead — and comparing against the refinery's
    // dock when it docked at the HQ reports a large sideways error that has
    // nothing to do with alignment. That cost an hour chasing the wrong number.
    const depot = world.entities.get(harvester.homeRefineryId!) as {
      pos: { x: number; z: number };
      dock: { x: number; z: number };
    };
    expect(depot).toBeDefined();

    const outward = Math.atan2(
      depot.dock.x - depot.pos.x,
      depot.dock.z - depot.pos.z,
    );
    expect(Math.cos(harvester.rot - outward)).toBeGreaterThan(0.85);

    // And squarely in front of the bay, not merely near it.
    //
    // Checking only the heading missed the fault the player actually saw: a
    // harvester stopping four metres to one side of the door, turning round on
    // the spot, and tipping onto the apron beside the building. Facing was
    // right and position was wrong.
    const out = {
      x: Math.sin(outward),
      z: Math.cos(outward),
    };
    const offsetX = harvester.pos.x - depot.dock.x;
    const offsetZ = harvester.pos.z - depot.dock.z;
    // Component of the offset across the dock axis, which is the one that puts
    // the vehicle beside the door rather than short of it.
    const sideways = Math.abs(offsetX * out.z - offsetZ * out.x);
    expect(sideways).toBeLessThan(1.5);
  }, 60_000);
});
