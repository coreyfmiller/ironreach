import { describe, expect, it } from 'vitest';

import {
  acquireTarget,
  canHit,
  effectiveRange,
  elevationAdvantage,
  elevationDamageMultiplier,
  removeDestroyed,
} from './combat';
import { issueCommand } from './commands';
import { ELEVATION, TANK, TICK_RATE } from './constants';
import { sampleHeight } from './heightfield';
import { refineries } from './queries';
import { isCombat, type CombatUnit, type World } from './types';
import { distance, vec2 } from './vec2';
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

/** Two players, nothing else, so a fight can be set up precisely. */
const arena = (seed = 1): World => {
  const world = createWorld(seed);
  addPlayer(world, 1);
  addPlayer(world, 2);
  return world;
};

const tanksOf = (world: World, owner: number): CombatUnit[] =>
  [...world.entities.values()].filter(
    (e): e is CombatUnit => isCombat(e) && e.owner === owner,
  );

describe('elevation', () => {
  it('is neutral on level ground', () => {
    const world = arena();
    const a = vec2(0, 0);
    const b = vec2(6, 0);
    // Centre of the map is the flattened basin, so these are near enough level.
    const advantage = elevationAdvantage(world.terrain, a, b);
    expect(Math.abs(advantage)).toBeLessThan(0.35);
  });

  it('is symmetric: what one side gains the other loses', () => {
    const world = arena();
    const high = vec2(-70, 70);
    const low = vec2(0, 0);
    expect(elevationAdvantage(world.terrain, high, low)).toBeCloseTo(
      -elevationAdvantage(world.terrain, low, high),
      9,
    );
  });

  it('caps at the Age of Empires ratio of 1.25 to 0.75', () => {
    const world = arena();
    // Synthetic positions are not needed: clamp the advantage directly, since
    // the multiplier is a pure function of it.
    const terrain = world.terrain;
    const sample = (a: ReturnType<typeof vec2>, b: ReturnType<typeof vec2>) =>
      elevationDamageMultiplier(terrain, a, b);

    for (let x = -120; x <= 120; x += 17) {
      for (let z = -120; z <= 120; z += 23) {
        const m = sample(vec2(x, z), vec2(-x, -z));
        expect(m).toBeGreaterThanOrEqual(1 - ELEVATION.maxDamageBonus - 1e-9);
        expect(m).toBeLessThanOrEqual(1 + ELEVATION.maxDamageBonus + 1e-9);
      }
    }
  });

  it('gives the higher unit more damage and more reach', () => {
    const world = arena();

    // Find a genuine height difference rather than assuming one. The search
    // span and the threshold are both modest because the map was deliberately
    // flattened: relief now tops out around 11 m across 400 m, so a 2 m rise
    // over 20 m is a real ridge here rather than a bump.
    let high = vec2(0, 0);
    let low = vec2(0, 0);
    let bestRise = 0;
    for (let x = -180; x <= 180; x += 6) {
      for (let z = -180; z <= 180; z += 6) {
        const a = vec2(x, z);
        const b = vec2(x + 20, z);
        const rise =
          sampleHeight(world.terrain, a.x, a.z) - sampleHeight(world.terrain, b.x, b.z);
        if (rise > bestRise) {
          bestRise = rise;
          high = a;
          low = b;
        }
      }
    }
    expect(bestRise).toBeGreaterThan(1.5);

    expect(elevationDamageMultiplier(world.terrain, high, low)).toBeGreaterThan(1);
    expect(elevationDamageMultiplier(world.terrain, low, high)).toBeLessThan(1);
    expect(effectiveRange(world.terrain, high, low, 16)).toBeGreaterThan(
      effectiveRange(world.terrain, low, high, 16),
    );
  });
});

describe('target selection', () => {
  it('ignores friendly units and neutral ore', () => {
    const world = arena();
    spawnTank(world, 1, vec2(0, 0));
    spawnHarvester(world, 1, vec2(4, 0));
    expect(acquireTarget(world, 1, vec2(0, 0), 40)).toBeUndefined();
  });

  it('finds an enemy in range and ignores one out of range', () => {
    const world = arena();
    const near = spawnHarvester(world, 2, vec2(10, 0));
    expect(acquireTarget(world, 1, vec2(0, 0), 20)?.id).toBe(near.id);
    expect(acquireTarget(world, 1, vec2(0, 0), 5)).toBeUndefined();
  });

  it('shoots the thing that shoots back first', () => {
    const world = arena();
    // Harvester closer, tank further. Plain nearest-target logic grinds the
    // harvester while the tank fires freely, which reads as the unit being
    // stupid rather than as a policy.
    spawnHarvester(world, 2, vec2(5, 0));
    const threat = spawnTank(world, 2, vec2(14, 0));

    expect(acquireTarget(world, 1, vec2(0, 0), 30)?.id).toBe(threat.id);
  });
});

describe('firing', () => {
  it('destroys a harvester and removes it', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnHarvester(world, 2, vec2(10, 0));

    issueCommand(world, {
      kind: 'attack',
      unitIds: [attacker.id],
      targetId: victim.id,
      queue: false,
    });

    stepTimes(world, TICK_RATE * 30);
    expect(world.entities.has(victim.id)).toBe(false);
  });

  it('respects the reload timer', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnTank(world, 2, vec2(10, 0));
    const startHealth = victim.health;

    issueCommand(world, {
      kind: 'attack',
      unitIds: [attacker.id],
      targetId: victim.id,
      queue: false,
    });

    // One shot's worth of time: at most two hits can have landed.
    stepTimes(world, Math.round(TICK_RATE * TANK.cooldownSeconds) + 1);
    const lost = startHealth - victim.health;
    expect(lost).toBeGreaterThan(0);
    expect(lost).toBeLessThanOrEqual(TANK.damage * 2 * 1.3);
  });

  it('clears references to a destroyed target', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnHarvester(world, 2, vec2(8, 0));
    attacker.targetId = victim.id;
    victim.health = 1;

    removeDestroyed(world);
    expect(world.entities.has(victim.id)).toBe(true);

    victim.health = -1;
    removeDestroyed(world);
    expect(world.entities.has(victim.id)).toBe(false);
    expect(attacker.targetId).toBeNull();
  });

  it('does not let a wreck keep an attack order alive', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(0, 0));
    const victim = spawnHarvester(world, 2, vec2(8, 0));
    attacker.orders = [{ kind: 'attack', targetId: victim.id }];

    victim.health = -1;
    removeDestroyed(world);
    expect(attacker.orders).toHaveLength(0);
  });
});

describe('attack-move', () => {
  it('engages something met on the way instead of walking past it', () => {
    const world = arena();
    const attacker = spawnTank(world, 1, vec2(-40, 0));
    // Sitting well off the direct line but inside acquisition range of it.
    const bystander = spawnHarvester(world, 2, vec2(-10, 8));

    issueCommand(world, {
      kind: 'attackMove',
      unitIds: [attacker.id],
      x: 40,
      z: 0,
      queue: false,
    });

    stepTimes(world, TICK_RATE * 40);
    expect(world.entities.has(bystander.id)).toBe(false);
  });

  it('a plain move order walks past without firing', () => {
    const world = arena();
    const mover = spawnTank(world, 1, vec2(-40, 0));
    const bystander = spawnHarvester(world, 2, vec2(-10, 8));
    const startHealth = bystander.health;

    issueCommand(world, {
      kind: 'move',
      unitIds: [mover.id],
      x: 40,
      z: 0,
      queue: false,
    });

    stepTimes(world, TICK_RATE * 20);
    // Retreating without fighting has to stay possible, which is the whole
    // reason move and attack-move are different orders.
    expect(bystander.health).toBe(startHealth);
  });
});

describe('skirmish', () => {
  it('sets up two bases with matching forces', () => {
    // The opening is deliberately lean: an HQ, a Refinery, one harvester and
    // one tank each. No factory, so neither side can produce anything until it
    // has built power and a factory itself.
    const world = createSkirmish(1);
    expect(world.players.size).toBe(2);
    expect(refineries(world)).toHaveLength(2);
    expect(
      [...world.entities.values()].filter((e) => e.kind === 'factory'),
    ).toHaveLength(0);
    for (const owner of [1, 2]) {
      expect(tanksOf(world, owner)).toHaveLength(1);
      expect(
        [...world.entities.values()].filter(
          (e) => e.kind === 'harvester' && e.owner === owner,
        ),
      ).toHaveLength(1);
    }
    expect(world.outcome).toBe('playing');
  });

  it('puts the two bases far apart', () => {
    const world = createSkirmish(1);
    const hqs = [...world.entities.values()].filter((e) => e.kind === 'hq');
    const [a, b] = hqs;
    expect(distance(a!.pos, b!.pos)).toBeGreaterThan(100);
  });

  it('declares defeat when the player loses their HQ', () => {
    // The loss condition moved from the refinery to the HQ when production was
    // split out. Losing a refinery is now an economic blow rather than the end
    // of the game, which is the entire point of having more than one building.
    const world = createSkirmish(1);
    const mine = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 1,
    )!;
    mine.health = -1;

    step(world);
    expect(world.players.get(1)!.defeated).toBe(true);
    expect(world.outcome).toBe('defeat');
  });

  it('declares victory when the opponent loses theirs', () => {
    const world = createSkirmish(1);
    const theirs = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 2,
    )!;
    theirs.health = -1;

    step(world);
    expect(world.outcome).toBe('victory');
  });

  it('stays deterministic with an AI and a war running', () => {
    const run = (): string => {
      const world = createSkirmish(3);
      stepTimes(world, TICK_RATE * 60);
      return JSON.stringify({
        tick: world.tick,
        outcome: world.outcome,
        entities: [...world.entities.values()],
        players: [...world.players.values()],
      });
    };
    expect(run()).toBe(run());
  }, 30_000);
});

describe('the opponent', () => {
  it('builds an economy before an army', () => {
    // Both sides now open with one harvester and no factory, so the ordering
    // this asserts is a real decision the opponent makes rather than something
    // handed to it at setup. Counted at two points, because the claim is about
    // order: economy first, army second — not about either count alone.
    const world = createSkirmish(1);
    const countOf = (kind: string): number =>
      [...world.entities.values()].filter(
        (e) => e.kind === kind && e.owner === 2,
      ).length;

    stepTimes(world, TICK_RATE * 120);
    // Two harvesters rather than three, because the opening now buys a 500
    // credit Barracks before the Factory. That is deliberate: it means the
    // opponent has bodies on the ground during the stretch where it is still
    // saving for vehicles, instead of meeting an early rush with nothing.
    expect(countOf('harvester')).toBeGreaterThanOrEqual(2);
    expect(countOf('barracks')).toBeGreaterThanOrEqual(1);
    // Still only the tank it started with: nothing has been spent on an army.
    expect(countOf('combat')).toBeLessThanOrEqual(2);

    stepTimes(world, TICK_RATE * 120);
    // Economy first, then a real force rather than a token one.
    expect(countOf('harvester')).toBeGreaterThanOrEqual(4);
    expect(countOf('combat')).toBeGreaterThanOrEqual(6);
  }, 30_000);

  it('trains infantry as well as vehicles', () => {
    // Riflemen come out of a Barracks, which is a different queue from the
    // Factory. The first version of this shipped with the Barracks classified
    // as an inert structure, so it finished, accepted five orders, and then
    // never advanced its queue: the opponent sat on a growing pile of credits
    // with a one-tank army for the whole match.
    const world = createSkirmish(1);
    stepTimes(world, TICK_RATE * 240);

    const infantry = [...world.entities.values()].filter(
      (e) => e.kind === 'combat' && e.owner === 2 && e.unitType === 'rifleman',
    );
    expect(infantry.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('eventually attacks', () => {
    const world = createSkirmish(1);
    const playerBase = refineries(world).find((r) => r.owner === 1)!;

    // Pressure is the design goal, not skill. If the opponent never turns up,
    // none of the player's economy decisions mean anything.
    let closest = Infinity;
    for (let i = 0; i < TICK_RATE * 300; i++) {
      step(world);
      for (const tank of tanksOf(world, 2)) {
        closest = Math.min(closest, distance(tank.pos, playerBase.pos));
      }
      if (closest < 40) break;
    }
    expect(closest).toBeLessThan(40);
  }, 60_000);
});
