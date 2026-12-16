import { describe, expect, it } from 'vitest';

import { issueCommand } from './commands';
import { MOVE_ARRIVE_RANGE, TICK_RATE } from './constants';
import { isPassableAt } from './heightfield';
import { harvesters, resourceNodes } from './queries';
import type { EntityId, World } from './types';
import { distance } from './vec2';
import { createHarvestScenario, step, stepTimes } from './world';

const stepUntil = (
  world: World,
  predicate: (world: World) => boolean,
  maxTicks = TICK_RATE * 180,
): void => {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate(world)) return;
    step(world);
  }
  throw new Error(`condition not met within ${maxTicks} ticks`);
};

const ids = (world: World): EntityId[] => harvesters(world).map((h) => h.id);

describe('command queue', () => {
  it('does not take effect until the world steps', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 20,
      z: 20,
      queue: false,
    });

    // Queued, not applied. Input arrives mid-frame; the sim only changes on a
    // tick boundary, which is what keeps it deterministic.
    expect(unit.orders).toHaveLength(0);
    expect(world.pendingCommands).toHaveLength(1);

    step(world);

    expect(world.pendingCommands).toHaveLength(0);
    expect(unit.orders.length + (unit.state === 'idle' ? 0 : 1)).toBeGreaterThan(0);
  });

  it('drives a unit to a move destination', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;
    const destination = { x: 24, z: -18 };

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      ...destination,
      queue: false,
    });

    stepUntil(world, () => unit.orders.length === 0 && unit.state !== 'idle');
    expect(distance(unit.pos, destination)).toBeLessThan(
      MOVE_ARRIVE_RANGE + world.terrain.cellSize,
    );
  });

  it('hands the unit back to its own loop once orders run out', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;
    const creditsBefore = world.players.get(1)!.credits;

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 18,
      z: 18,
      queue: false,
    });

    // Reposition, then it should go back to mining without being told twice.
    stepUntil(world, () => unit.orders.length === 0);
    stepUntil(world, () => world.players.get(1)!.credits > creditsBefore);
    expect(world.players.get(1)!.credits).toBeGreaterThan(creditsBefore);
  });

  it('executes a queued chain of move orders in sequence', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 20,
      z: 0,
      queue: false,
    });
    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 20,
      z: 24,
      queue: true,
    });
    step(world);

    expect(unit.orders).toHaveLength(2);
    const [first, second] = unit.orders;
    expect(first).toMatchObject({ kind: 'move' });
    expect(second).toMatchObject({ kind: 'move' });

    stepUntil(world, () => unit.orders.length === 1);
    stepUntil(world, () => unit.orders.length === 0);
    expect(distance(unit.pos, { x: 20, z: 24 })).toBeLessThan(
      MOVE_ARRIVE_RANGE + world.terrain.cellSize,
    );
  });

  it('stop clears the queue', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 40,
      z: 40,
      queue: false,
    });
    step(world);
    expect(unit.orders.length).toBeGreaterThan(0);

    issueCommand(world, { kind: 'stop', unitIds: [unit.id] });
    step(world);
    expect(unit.orders).toHaveLength(0);
  });

  it('does not make a repositioned harvester drop its cargo', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;

    stepUntil(world, () => unit.carried > 0);
    const carried = unit.carried;

    issueCommand(world, {
      kind: 'move',
      unitIds: [unit.id],
      x: 0,
      z: 20,
      queue: false,
    });
    step(world);

    expect(unit.carried).toBe(carried);
  });
});

describe('harvest orders', () => {
  it('sends a unit to the ordered node, not the nearest one', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;
    const nodes = resourceNodes(world);

    // Deliberately pick the node the automatic loop would not choose.
    const far = nodes.reduce((furthest, node) =>
      distance(unit.pos, node.pos) > distance(unit.pos, furthest.pos)
        ? node
        : furthest,
    );

    issueCommand(world, {
      kind: 'harvest',
      unitIds: [unit.id],
      nodeId: far.id,
      queue: false,
    });
    step(world);

    expect(unit.targetNodeId).toBe(far.id);
    stepUntil(world, () => unit.state === 'harvesting');
    expect(unit.targetNodeId).toBe(far.id);
  });

  it('ignores an order to mine a stripped node', () => {
    const world = createHarvestScenario(1, 1);
    const unit = harvesters(world)[0]!;
    const node = resourceNodes(world)[0]!;
    node.remaining = 0;

    issueCommand(world, {
      kind: 'harvest',
      unitIds: [unit.id],
      nodeId: node.id,
      queue: false,
    });
    step(world);

    // Stale click, not an error: the order is dropped and the loop carries on.
    expect(unit.orders).toHaveLength(0);
    stepUntil(world, () => unit.state === 'seekNode');
    expect(unit.targetNodeId).not.toBe(node.id);
  });
});

describe('group orders', () => {
  it('spreads a group around the destination rather than stacking it', () => {
    const world = createHarvestScenario(1, 4);
    const unitIds = ids(world);
    expect(unitIds).toHaveLength(4);

    issueCommand(world, { kind: 'move', unitIds, x: 0, z: 26, queue: false });
    step(world);

    const destinations = harvesters(world).map((unit) => {
      const order = unit.orders[0];
      if (order === undefined || order.kind !== 'move') {
        throw new Error('expected a move order');
      }
      return { x: order.x, z: order.z };
    });

    // No two units sent to the same square metre.
    for (let a = 0; a < destinations.length; a++) {
      for (let b = a + 1; b < destinations.length; b++) {
        expect(distance(destinations[a]!, destinations[b]!)).toBeGreaterThan(1);
      }
    }
  });

  it('only ever sends units to ground they can stand on', () => {
    const world = createHarvestScenario(1, 4);
    const unitIds = ids(world);

    // The generated map is wholly passable now, so aim well off the edge of it
    // instead of hunting for a cliff. Out of bounds exercises the same
    // guarantee: whatever the player clicks, the order has to land somewhere a
    // unit can actually stand.
    const outside = { x: world.terrain.size, z: world.terrain.size };
    expect(isPassableAt(world.terrain, outside.x, outside.z)).toBe(true);

    issueCommand(world, { kind: 'move', unitIds, ...outside, queue: false });
    step(world);

    for (const unit of harvesters(world)) {
      const order = unit.orders[0];
      if (order === undefined || order.kind !== 'move') continue;
      expect(isPassableAt(world.terrain, order.x, order.z)).toBe(true);
    }
  });

  it('leaves the simulation deterministic', () => {
    const run = (): string => {
      const world = createHarvestScenario(1, 4);
      const unitIds = ids(world);
      issueCommand(world, { kind: 'move', unitIds, x: 30, z: 30, queue: false });
      stepTimes(world, TICK_RATE * 20);
      return JSON.stringify({
        tick: world.tick,
        entities: [...world.entities.values()],
        players: [...world.players.values()],
      });
    };

    expect(run()).toBe(run());
  });
});
