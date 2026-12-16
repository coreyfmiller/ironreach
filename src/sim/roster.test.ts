import { describe, expect, it } from 'vitest';

import { armourMultiplier, canHit, isTooClose } from './combat';
import { issueCommand } from './commands';
import { ARMOUR_MULTIPLIER, TICK_RATE, UNITS, type UnitType } from './constants';
import { isCombat, type CombatUnit, type World } from './types';
import { distance, vec2 } from './vec2';
import {
  addPlayer,
  createSkirmish,
  createWorld,
  spawnCombatUnit,
  step,
  stepTimes,
} from './world';

/** Flat ground at the centre of the map, so elevation is not a variable. */
const arena = (): World => {
  const world = createWorld(1);
  addPlayer(world, 1, 100_000);
  addPlayer(world, 2, 100_000);
  return world;
};

const survivors = (world: World, owner: number): CombatUnit[] =>
  [...world.entities.values()].filter(
    (e): e is CombatUnit => isCombat(e) && e.owner === owner,
  );

/**
 * Fight two units and report who is left.
 *
 * Both sides get an attack-move at the other, which is how a player would
 * actually commit them, so closing speed and minimum range matter as much as
 * raw damage. That is the point: the counters come from range and speed.
 */
const duel = (
  a: UnitType,
  b: UnitType,
  separation = 30,
): 'a' | 'b' | 'both' | 'neither' => {
  const world = arena();
  const left = spawnCombatUnit(world, a, 1, vec2(-separation / 2, 0));
  const right = spawnCombatUnit(world, b, 2, vec2(separation / 2, 0));

  issueCommand(world, {
    kind: 'attackMove',
    unitIds: [left.id],
    x: right.pos.x,
    z: right.pos.z,
    queue: false,
  });
  issueCommand(world, {
    kind: 'attackMove',
    unitIds: [right.id],
    x: left.pos.x,
    z: left.pos.z,
    queue: false,
  });

  stepTimes(world, TICK_RATE * 90);

  const aLives = world.entities.has(left.id);
  const bLives = world.entities.has(right.id);
  if (aLives && bLives) return 'both';
  if (aLives) return 'a';
  if (bLives) return 'b';
  return 'neither';
};

describe('the roster', () => {
  it('prices and stats scale with role', () => {
    expect(UNITS.scout.speed).toBeGreaterThan(UNITS.tank.speed);
    expect(UNITS.tank.speed).toBeGreaterThan(UNITS.artillery.speed);

    expect(UNITS.artillery.range).toBeGreaterThan(UNITS.tank.range);
    expect(UNITS.tank.range).toBeGreaterThan(UNITS.scout.range);

    expect(UNITS.scout.cost).toBeLessThan(UNITS.tank.cost);
    expect(UNITS.tank.cost).toBeLessThan(UNITS.artillery.cost);
  });

  it('gives only artillery a blind spot', () => {
    expect(UNITS.scout.minRange).toBe(0);
    expect(UNITS.tank.minRange).toBe(0);
    expect(UNITS.artillery.minRange).toBeGreaterThan(UNITS.tank.range / 2);
  });

  it('applies armour multipliers as specified', () => {
    // Artillery cannot track something as fast as a scout; a scout's gun
    // scratches concrete. Both are deliberate holes.
    expect(armourMultiplier('artillery', 'light')).toBeLessThan(0.5);
    expect(armourMultiplier('artillery', 'structure')).toBeGreaterThan(1.5);
    expect(armourMultiplier('scout', 'structure')).toBeLessThan(0.5);
    expect(armourMultiplier('tank', 'heavy')).toBe(1);

    for (const attacker of Object.keys(ARMOUR_MULTIPLIER) as UnitType[]) {
      for (const value of Object.values(ARMOUR_MULTIPLIER[attacker])) {
        expect(value).toBeGreaterThan(0);
      }
    }
  });
});

describe('minimum range', () => {
  it('stops artillery firing at something in its face', () => {
    const world = arena();
    const gun = spawnCombatUnit(world, 'artillery', 1, vec2(0, 0));
    const close = vec2(4, 0);
    const far = vec2(25, 0);

    expect(isTooClose(gun.pos, close, gun.weapon)).toBe(true);
    expect(canHit(world.terrain, gun.pos, close, gun.weapon)).toBe(false);
    expect(canHit(world.terrain, gun.pos, far, gun.weapon)).toBe(true);
  });

  it('makes artillery back away from something that closed on it', () => {
    const world = arena();
    const gun = spawnCombatUnit(world, 'artillery', 1, vec2(0, 0));
    const scout = spawnCombatUnit(world, 'scout', 2, vec2(3, 0));
    const startGap = distance(gun.pos, scout.pos);

    // Pin the scout so only the artillery's own reaction is under test.
    scout.orders = [{ kind: 'move', x: 3, z: 0 }];

    stepTimes(world, TICK_RATE * 3);

    // Standing there doing nothing reads as a broken unit rather than a
    // countered one, so it should be trying to re-open the range.
    expect(distance(gun.pos, scout.pos)).toBeGreaterThan(startGap);
    expect(gun.state).toBe('withdrawing');
  });
});

describe('the counter triangle', () => {
  it('artillery beats a tank that has to cross open ground', () => {
    expect(duel('artillery', 'tank', 40)).toBe('a');
  });

  it('a scout beats artillery by closing inside its minimum range', () => {
    expect(duel('scout', 'artillery', 26)).toBe('a');
  });

  it('a tank beats a scout', () => {
    expect(duel('tank', 'scout', 20)).toBe('a');
  });

  it('closes the loop, so no unit beats everything', () => {
    // The property that actually matters. One unit that wins every matchup is
    // not a roster, it is a single unit with extra steps.
    const types: UnitType[] = ['scout', 'tank', 'artillery'];
    for (const type of types) {
      const wins = types
        .filter((other) => other !== type)
        .map((other) => duel(type, other, 30));
      expect(
        wins.every((result) => result === 'a'),
        `${type} beats everything, which collapses the triangle`,
      ).toBe(false);
    }
  }, 60_000);
});

describe('the opponent fields a mixed army', () => {
  it('builds more than one unit type', () => {
    const world = createSkirmish(1);

    const seen = new Set<UnitType>();
    for (let i = 0; i < TICK_RATE * 420; i++) {
      step(world);
      for (const unit of survivors(world, 2)) seen.add(unit.unitType);
      if (seen.size >= 3) break;
    }

    // A mix forces the player to solve all three counters rather than one.
    expect(seen.size).toBeGreaterThanOrEqual(2);
  }, 90_000);
});
