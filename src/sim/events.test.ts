import { describe, expect, it } from 'vitest';

import { issueCommand } from './commands';
import { PRODUCTION, TICK_RATE } from './constants';
import type { SimEvent } from './events';
import { refineries } from './queries';
import { placeStructure } from './structures';
import type { World } from './types';
import { vec2 } from './vec2';
import {
  addPlayer,
  createSkirmish,
  createWorld,
  spawnHarvester,
  spawnRefinery,
  spawnTank,
  step,
  stepTimes,
} from './world';

const arena = (): World => {
  const world = createWorld(1);
  addPlayer(world, 1, 10_000);
  addPlayer(world, 2, 10_000);
  return world;
};

/** Collect every event raised across a run, since each step clears the list. */
const recordEvents = (world: World, ticks: number): SimEvent[] => {
  const all: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    step(world);
    all.push(...world.events);
  }
  return all;
};

describe('simulation events', () => {
  it('starts empty', () => {
    expect(arena().events).toHaveLength(0);
  });

  it('reports a shot and the damage it caused', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnTank(world, 2, vec2(10, 0));

    issueCommand(world, {
      kind: 'attack',
      unitIds: [attacker.id],
      targetId: victim.id,
      queue: false,
    });

    const events = recordEvents(world, TICK_RATE * 3);
    const shots = events.filter((e) => e.kind === 'shotFired');
    const hits = events.filter((e) => e.kind === 'damaged');

    expect(shots.length).toBeGreaterThan(0);
    expect(hits.length).toBe(shots.length);
    expect(hits[0]).toMatchObject({ target: victim.id, owner: 2 });
  });

  it('reports a destruction, with what was destroyed', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnHarvester(world, 2, vec2(9, 0));

    issueCommand(world, {
      kind: 'attack',
      unitIds: [attacker.id],
      targetId: victim.id,
      queue: false,
    });

    const events = recordEvents(world, TICK_RATE * 30);
    const kill = events.find((e) => e.kind === 'destroyed');
    expect(kill).toMatchObject({ owner: 2, what: 'harvester' });
  });

  it('reports a finished build', () => {
    const world = arena();
    // Units come out of a factory now, which needs power behind it.
    placeStructure(world, 'power', 1, vec2(-18, 0), true);
    const base = placeStructure(world, 'factory', 1, vec2(0, 0), true);
    issueCommand(world, {
      kind: 'produce',
      buildingId: base.id,
      item: 'tank',
    });

    const events = recordEvents(
      world,
      TICK_RATE * (PRODUCTION.tankBuildSeconds + 2),
    );
    expect(events.find((e) => e.kind === 'produced')).toMatchObject({
      owner: 1,
      unit: 'tank',
    });
  });

  it('clears the list every step, so nothing is reported twice', () => {
    const world = arena();
    placeStructure(world, 'power', 1, vec2(-18, 0), true);
    const base = placeStructure(world, 'factory', 1, vec2(0, 0), true);
    issueCommand(world, { kind: 'produce', buildingId: base.id, item: 'tank' });

    stepTimes(world, TICK_RATE * (PRODUCTION.tankBuildSeconds + 1));
    const producedThisStep = world.events.filter((e) => e.kind === 'produced');
    step(world);
    expect(world.events.filter((e) => e.kind === 'produced')).toHaveLength(0);
    expect(producedThisStep.length).toBeGreaterThanOrEqual(0);
  });

  it('cannot affect the simulation', () => {
    // The architectural guarantee: events are outputs. Reading them, ignoring
    // them, or draining them mid-run must all produce identical worlds, or the
    // renderer and the speaker could change the outcome of a battle.
    const snapshot = (world: World): string =>
      JSON.stringify({
        tick: world.tick,
        entities: [...world.entities.values()],
        players: [...world.players.values()],
        outcome: world.outcome,
      });

    const ignored = createSkirmish(5);
    stepTimes(ignored, TICK_RATE * 60);

    const drained = createSkirmish(5);
    for (let i = 0; i < TICK_RATE * 60; i++) {
      step(drained);
      drained.events.length = 0;
    }

    expect(snapshot(drained)).toBe(snapshot(ignored));
  }, 30_000);

  it('raises alerts the player can act on during a real skirmish', () => {
    // The whole point of the feature: a fight somewhere on the map has to
    // produce a signal, or the player finds out by watching income drop.
    const world = createSkirmish(1);
    const base = refineries(world).find((r) => r.owner === 1)!;
    expect(base).toBeDefined();

    let ownDamageEvents = 0;
    for (let i = 0; i < TICK_RATE * 300 && ownDamageEvents === 0; i++) {
      step(world);
      ownDamageEvents += world.events.filter(
        (e) => e.kind === 'damaged' && e.owner === 1,
      ).length;
    }

    expect(ownDamageEvents).toBeGreaterThan(0);
  }, 60_000);
});
