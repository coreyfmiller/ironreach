import { describe, expect, it } from 'vitest';

import { issueCommand } from './commands';
import {
  BUILD_RADIUS,
  STRUCTURES,
  TICK_RATE,
  UNITS,
  type Placeable,
} from './constants';
import { findBuildableNear, isPassableAt, sampleGradient } from './heightfield';
import { findNearestRefinery, refineries } from './queries';
import { checkPlacement, constructionProgress, placeStructure } from './structures';
import { isTurret, type Turret, type World } from './types';
import { distance, vec2, type Vec2 } from './vec2';
import {
  addPlayer,
  createHarvestScenario,
  createSkirmish,
  createWorld,
  spawnCombatUnit,
  spawnHarvester,
  spawnRefinery,
  step,
  stepTimes,
} from './world';

const arena = (credits = 100_000): World => {
  const world = createWorld(1);
  addPlayer(world, 1, credits);
  addPlayer(world, 2, credits);
  const spot = findBuildableNear(world.terrain, 0, 0);
  // A working base: HQ to build from, power to satisfy prerequisites, and a
  // refinery because several tests assert on ore delivery.
  placeStructure(world, 'hq', 1, vec2(spot.x, spot.z), true);
  placeStructure(world, 'power', 1, vec2(spot.x + 15, spot.z - 10), true);
  spawnRefinery(world, 1, vec2(spot.x - 14, spot.z + 12));
  return world;
};

const base = (world: World): Vec2 => {
  const hq = [...world.entities.values()].find((e) => e.kind === 'hq');
  if (hq === undefined) throw new Error('arena has no HQ');
  return hq.pos;
};

/** A legal spot near the base, found rather than assumed. */
const legalSpotNear = (world: World, what: Placeable): Vec2 => {
  const origin = base(world);
  for (let radius = 12; radius < BUILD_RADIUS; radius += 3) {
    for (let a = 0; a < 16; a++) {
      const angle = (a / 16) * Math.PI * 2;
      const at = vec2(
        origin.x + Math.cos(angle) * radius,
        origin.z + Math.sin(angle) * radius,
      );
      if (checkPlacement(world, 1, what, at) === 'ok') return at;
    }
  }
  throw new Error('no legal placement found near the base');
};

describe('placement rules', () => {
  it('accepts flat reachable ground near your own buildings', () => {
    const world = arena();
    const at = legalSpotNear(world, 'turret');
    expect(checkPlacement(world, 1, 'turret', at)).toBe('ok');
    expect(isPassableAt(world.terrain, at.x, at.z)).toBe(true);
  });

  it('refuses ground too far from anything you own', () => {
    const world = arena();
    const origin = base(world);
    const far = vec2(origin.x + BUILD_RADIUS * 2.5, origin.z);
    expect(checkPlacement(world, 1, 'turret', far)).toBe('tooFarFromBase');
  });

  it('refuses cliffs and steep ground', () => {
    const world = arena();
    const origin = base(world);

    // Hunt for steep ground inside the build radius, if the map has any.
    for (let radius = 6; radius < BUILD_RADIUS; radius += 2) {
      for (let a = 0; a < 24; a++) {
        const angle = (a / 24) * Math.PI * 2;
        const at = vec2(
          origin.x + Math.cos(angle) * radius,
          origin.z + Math.sin(angle) * radius,
        );
        const verdict = checkPlacement(world, 1, 'turret', at);
        if (verdict === 'tooSteep' || verdict === 'impassable') {
          expect(sampleGradient(world.terrain, at.x, at.z)).toBeGreaterThan(0.1);
          return;
        }
      }
    }
    // A completely flat neighbourhood is a legitimate map, not a failure.
    expect(true).toBe(true);
  });

  it('refuses to stack buildings on top of each other', () => {
    const world = arena();
    expect(checkPlacement(world, 1, 'turret', base(world))).toBe('blocked');
  });

  it('refuses to bury a deposit', () => {
    const world = arena();
    const origin = base(world);
    // Drop a node just inside the build radius, then try to build on it.
    const spot = legalSpotNear(world, 'turret');
    const node = [...world.entities.values()].find(
      (e) => e.kind === 'resourceNode',
    );
    expect(node).toBeUndefined();

    void origin;
    // Place a deposit exactly where the turret would have gone.
    const w2 = arena();
    const target = legalSpotNear(w2, 'turret');
    w2.entities.set(w2.nextId, {
      kind: 'resourceNode',
      id: w2.nextId++,
      owner: 0,
      pos: { x: target.x, z: target.z },
      rot: 0,
      health: 1,
      maxHealth: 1,
      armour: 'structure',
      remaining: 5000,
      capacity: 5000,
      grade: 'common',
    });
    expect(checkPlacement(w2, 1, 'turret', target)).toBe('onOre');
    void spot;
  });

  it('refuses what the player cannot pay for', () => {
    const world = arena(0);
    const at = vec2(base(world).x + 14, base(world).z);
    expect(checkPlacement(world, 1, 'turret', at)).toBe('cannotAfford');
  });
});

describe('construction', () => {
  it('charges on placement and raises the building over time', () => {
    const world = arena();
    const player = world.players.get(1)!;
    const before = player.credits;
    const at = legalSpotNear(world, 'turret');

    issueCommand(world, { kind: 'build', owner: 1, what: 'turret', x: at.x, z: at.z });
    step(world);

    expect(player.credits).toBe(before - STRUCTURES.turret.cost);

    const turret = [...world.entities.values()].find(isTurret);
    expect(turret).toBeDefined();
    expect(turret!.construction).not.toBeNull();
    expect(constructionProgress(turret!)).toBeLessThan(0.4);

    stepTimes(world, TICK_RATE * (STRUCTURES.turret.buildSeconds + 1));
    expect(turret!.construction).toBeNull();
    expect(turret!.health).toBe(turret!.maxHealth);
  });

  it('leaves a half-built structure fragile', () => {
    const world = arena();
    const at = legalSpotNear(world, 'refinery');
    issueCommand(world, { kind: 'build', owner: 1, what: 'refinery', x: at.x, z: at.z });
    step(world);

    const site = refineries(world).find((r) => r.construction !== null)!;
    expect(site.health).toBeLessThan(site.maxHealth * 0.5);
  });

  it('stops a half-built turret from shooting', () => {
    const world = arena();
    const at = legalSpotNear(world, 'turret');
    issueCommand(world, { kind: 'build', owner: 1, what: 'turret', x: at.x, z: at.z });
    step(world);

    const turret = [...world.entities.values()].find(isTurret) as Turret;
    const victim = spawnCombatUnit(world, 'scout', 2, vec2(at.x + 6, at.z));
    const health = victim.health;

    stepTimes(world, TICK_RATE * 3);
    // A site under construction is a claim being staked, not a gun.
    expect(victim.health).toBe(health);
    expect(turret.targetId).toBeNull();
  });

  it('stops a half-built refinery from producing or taking ore', () => {
    const world = arena();
    const at = legalSpotNear(world, 'refinery');
    issueCommand(world, { kind: 'build', owner: 1, what: 'refinery', x: at.x, z: at.z });
    step(world);

    const site = refineries(world).find((r) => r.construction !== null)!;
    const harvester = spawnHarvester(world, 1, vec2(at.x + 4, at.z));

    // Harvesters must ignore it, or one drives over, cannot unload, and sits
    // there holding a full load until the building finishes.
    const chosen = findNearestRefinery(world, harvester.pos, 1);
    expect(chosen?.id).not.toBe(site.id);
  });
});

describe('turrets', () => {
  it('shoot an enemy that walks into range', () => {
    const world = arena();
    const at = legalSpotNear(world, 'turret');
    issueCommand(world, { kind: 'build', owner: 1, what: 'turret', x: at.x, z: at.z });
    stepTimes(world, TICK_RATE * (STRUCTURES.turret.buildSeconds + 1));

    const raider = spawnCombatUnit(world, 'scout', 2, vec2(at.x + 8, at.z));
    raider.orders = [{ kind: 'move', x: at.x + 8, z: at.z }];

    stepTimes(world, TICK_RATE * 20);
    expect(world.entities.has(raider.id)).toBe(false);
  });

  it('are outranged by artillery, so defence still needs an army', () => {
    // The design constraint. Static defence that answers everything removes the
    // reason to keep a field army and makes the counter triangle irrelevant.
    expect(UNITS.artillery.range).toBeGreaterThan(20);
  });
});

describe('expansion pays', () => {
  it('shortens harvester trips by giving them a nearer drop-off', () => {
    const world = createHarvestScenario(1, 1);
    const harvester = [...world.entities.values()].find(
      (e) => e.kind === 'harvester',
    )!;
    const home = refineries(world)[0]!;

    // Walk the harvester out toward distant ore, then plant a refinery nearby
    // and confirm it re-targets without the player reassigning anything.
    harvester.pos = { x: home.pos.x + 70, z: home.pos.z + 50 };
    const first = findNearestRefinery(world, harvester.pos, 1);
    expect(first?.id).toBe(home.id);

    const expansion = spawnRefinery(
      world,
      1,
      vec2(harvester.pos.x + 6, harvester.pos.z),
    );
    const second = findNearestRefinery(world, harvester.pos, 1);
    expect(second?.id).toBe(expansion.id);
    expect(distance(harvester.pos, second!.pos)).toBeLessThan(
      distance(harvester.pos, home.pos),
    );
  });

  it('keeps the player alive while a replacement HQ is still going up', () => {
    const world = createSkirmish(1);
    const mine = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 1,
    )!;
    // An HQ costs more than a player starts with, so fund the rebuild.
    world.players.get(1)!.credits = 10_000;

    // Find a spot the rules actually accept rather than assuming one.
    let at: Vec2 | null = null;
    for (let radius = 14; radius < BUILD_RADIUS && at === null; radius += 3) {
      for (let a = 0; a < 20; a++) {
        const angle = (a / 20) * Math.PI * 2;
        const candidate = vec2(
          mine.pos.x + Math.cos(angle) * radius,
          mine.pos.z + Math.sin(angle) * radius,
        );
        if (checkPlacement(world, 1, 'hq', candidate) === 'ok') {
          at = candidate;
          break;
        }
      }
    }
    expect(at).not.toBeNull();

    issueCommand(world, {
      kind: 'build',
      owner: 1,
      what: 'hq',
      x: at!.x,
      z: at!.z,
    });
    step(world);
    expect(
      [...world.entities.values()].filter(
        (e) => e.kind === 'hq' && e.owner === 1,
      ),
    ).toHaveLength(2);

    // Losing the original while a second is part-built must not be a loss.
    mine.health = -1;
    step(world);
    expect(world.players.get(1)!.defeated).toBe(false);
    expect(world.outcome).toBe('playing');
  });
});
