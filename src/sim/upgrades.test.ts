import { describe, expect, it } from 'vitest';

import { TICK_RATE, UPGRADES, UPGRADE_EFFECT } from './constants';
import { armourMultiplier, tryFire } from './combat';
import { placeStructure } from './structures';
import {
  beginResearch,
  cancelResearch,
  damageMultiplier,
  damageTakenMultiplier,
  rangeMultiplier,
  researchProgress,
} from './upgrades';
import type { CombatUnit, World } from './types';
import { vec2 } from './vec2';
import { createSkirmish, step } from './world';

/**
 * Research.
 *
 * The behaviour worth pinning down is not the arithmetic of a multiplier, it is
 * the two rules that give upgrades their shape: only one at a time, and effects
 * reach units that already exist. Both are easy to break later by "optimising"
 * the lookup into the spawn path.
 */

const withTech = (credits = 50_000): { world: World; player: number } => {
  const world = createSkirmish(1);
  const player = 1;
  const hq = [...world.entities.values()].find(
    (e) => e.kind === 'hq' && e.owner === player,
  )!;
  placeStructure(world, 'techCenter', player, vec2(hq.pos.x + 24, hq.pos.z), true);
  world.players.get(player)!.credits = credits;
  return { world, player };
};

const finish = (world: World, seconds: number): void => {
  for (let i = 0; i < seconds * TICK_RATE; i++) step(world);
};

describe('starting a research', () => {
  it('refuses without a Tech Center', () => {
    const world = createSkirmish(1);
    world.players.get(1)!.credits = 50_000;
    expect(beginResearch(world, 1, 'plating')).toBe('missingTech');
  });

  it('refuses while the Tech Center is still going up', () => {
    const world = createSkirmish(1);
    const hq = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 1,
    )!;
    // `false` leaves it under construction.
    placeStructure(world, 'techCenter', 1, vec2(hq.pos.x + 24, hq.pos.z), false);
    world.players.get(1)!.credits = 50_000;
    expect(beginResearch(world, 1, 'plating')).toBe('missingTech');
  });

  it('refuses what cannot be afforded', () => {
    const { world, player } = withTech(100);
    expect(beginResearch(world, player, 'plating')).toBe('cannotAfford');
  });

  it('takes the cost up front and refunds it in full on cancel', () => {
    const { world, player } = withTech();
    const before = world.players.get(player)!.credits;

    expect(beginResearch(world, player, 'plating')).toBe('ok');
    expect(world.players.get(player)!.credits).toBe(before - UPGRADES.plating.cost);

    cancelResearch(world, player);
    expect(world.players.get(player)!.credits).toBe(before);
    expect(world.players.get(player)!.research).toBeNull();
  });

  it('allows only one at a time', () => {
    const { world, player } = withTech();
    expect(beginResearch(world, player, 'plating')).toBe('ok');
    // The whole point: taking plating now means not taking shells now. Letting
    // all three run turns a bank into a shopping list rather than a choice.
    expect(beginResearch(world, player, 'shells')).toBe('alreadyBusy');
  });

  it('refuses one already researched', () => {
    const { world, player } = withTech();
    beginResearch(world, player, 'optics');
    finish(world, UPGRADES.optics.researchSeconds + 1);
    expect(world.players.get(player)!.upgrades.has('optics')).toBe(true);
    expect(beginResearch(world, player, 'optics')).toBe('alreadyResearched');
  });
});

describe('research in progress', () => {
  it('completes after its stated time and reports progress on the way', () => {
    const { world, player } = withTech();
    beginResearch(world, player, 'optics');

    expect(researchProgress(world, player)).toBeCloseTo(0, 2);
    finish(world, UPGRADES.optics.researchSeconds / 2);
    const halfway = researchProgress(world, player);
    expect(halfway).toBeGreaterThan(0.3);
    expect(halfway).toBeLessThan(0.7);

    finish(world, UPGRADES.optics.researchSeconds / 2 + 1);
    expect(researchProgress(world, player)).toBeNull();
    expect(world.players.get(player)!.upgrades.has('optics')).toBe(true);
  });

  it('stalls rather than cancels when the Tech Center is destroyed', () => {
    const { world, player } = withTech();
    beginResearch(world, player, 'plating');
    finish(world, 10);
    const stalledAt = researchProgress(world, player)!;

    const tech = [...world.entities.values()].find(
      (e) => e.kind === 'techCenter' && e.owner === player,
    )!;
    tech.health = -1;
    finish(world, 20);

    // Losing the building costs time, not the whole investment. A total loss
    // on something that takes forty seconds would be far too swingy.
    expect(researchProgress(world, player)).toBeCloseTo(stalledAt, 2);
    expect(world.players.get(player)!.upgrades.has('plating')).toBe(false);
  });
});

describe('what an upgrade actually does', () => {
  it('reaches units that already existed', () => {
    const { world, player } = withTech();
    const existing = [...world.entities.values()].filter(
      (e): e is CombatUnit => e.kind === 'combat' && e.owner === player,
    );
    expect(existing.length).toBeGreaterThan(0);

    expect(damageMultiplier(world, player)).toBe(1);
    beginResearch(world, player, 'shells');
    finish(world, UPGRADES.shells.researchSeconds + 1);

    // The multiplier is read at the point of use, so a unit built before the
    // research benefits from it. Baking stats in at spawn would not do this,
    // and it is the behaviour players expect.
    expect(damageMultiplier(world, player)).toBe(UPGRADE_EFFECT.shellsDamageDealt);
  });

  it('makes a real difference to a shot', () => {
    const { world, player } = withTech();
    const units = [...world.entities.values()].filter(
      (e): e is CombatUnit => e.kind === 'combat',
    );
    const attacker = units.find((u) => u.owner === player)!;
    const victim = units.find((u) => u.owner !== player)!;

    // Put them next to each other so range and elevation are not the variable.
    victim.pos = vec2(attacker.pos.x + 4, attacker.pos.z);
    victim.health = 100_000;

    const fire = (): number => {
      const before = victim.health;
      attacker.weapon.cooldownRemaining = 0;
      tryFire(
        world,
        attacker.owner,
        attacker.unitType,
        attacker.weapon,
        attacker.pos,
        victim,
        0,
      );
      return before - victim.health;
    };

    const plain = fire();
    expect(plain).toBeGreaterThan(0);

    // Granted directly rather than by stepping the world for forty-five
    // seconds. The completion path is covered above; what this one is actually
    // checking is that `tryFire` consults the upgrade at all, and running the
    // whole simulation in between only adds ways for the measurement to drift.
    world.players.get(player)!.upgrades.add('shells');
    const upgraded = fire();

    expect(upgraded).toBeGreaterThan(plain);
    expect(upgraded / plain).toBeCloseTo(UPGRADE_EFFECT.shellsDamageDealt, 1);
  });

  it('reduces incoming damage for the side that took plating', () => {
    const { world, player } = withTech();
    expect(damageTakenMultiplier(world, player)).toBe(1);
    beginResearch(world, player, 'plating');
    finish(world, UPGRADES.plating.researchSeconds + 1);
    expect(damageTakenMultiplier(world, player)).toBe(
      UPGRADE_EFFECT.platingDamageTaken,
    );
    // Only for that player. An upgrade that armoured both sides would be a
    // very expensive way to change nothing.
    expect(damageTakenMultiplier(world, 2)).toBe(1);
  });

  it('extends range only for the side that took optics', () => {
    const { world, player } = withTech();
    beginResearch(world, player, 'optics');
    finish(world, UPGRADES.optics.researchSeconds + 1);
    expect(rangeMultiplier(world, player)).toBe(UPGRADE_EFFECT.opticsRange);
    expect(rangeMultiplier(world, 2)).toBe(1);
  });

  it('leaves the armour table alone', () => {
    // Upgrades scale damage; they do not rewrite the counter triangle. If a
    // single upgrade let artillery stop being weak to scouts, the whole shape
    // of the game would change rather than its numbers.
    const { world, player } = withTech();
    const before = armourMultiplier('artillery', 'light');
    beginResearch(world, player, 'shells');
    finish(world, UPGRADES.shells.researchSeconds + 1);
    expect(armourMultiplier('artillery', 'light')).toBe(before);
  });
});

describe('determinism', () => {
  it('produces identical worlds from identical research', () => {
    const run = (): string => {
      const { world, player } = withTech();
      beginResearch(world, player, 'shells');
      finish(world, 60);
      return JSON.stringify({
        tick: world.tick,
        upgrades: [...world.players.get(player)!.upgrades].sort(),
        credits: Math.round(world.players.get(player)!.credits),
      });
    };
    expect(run()).toBe(run());
  }, 30_000);
});
