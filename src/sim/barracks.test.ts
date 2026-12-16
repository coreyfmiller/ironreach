import { describe, expect, it } from 'vitest';

import { issueCommand } from './commands';
import { STRUCTURES, TICK_RATE } from './constants';
import { bestProducerFor, enqueueBuild } from './production';
import { checkPlacement, placeStructure } from './structures';
import type { Barracks, World } from './types';
import { vec2 } from './vec2';
import { createSkirmish, step } from './world';

/**
 * The Barracks, start to finish.
 *
 * Written because this building has now failed twice in ways nothing caught: it
 * shipped with no renderer entry at all, and then it was reported as placed but
 * never finishing. Both were invisible to the rest of the suite, which only
 * exercised the Factory. Anything with a construction timer and a queue needs
 * the whole path covered, not just the type definition.
 */

const barracksOf = (world: World, owner: number): Barracks[] =>
  [...world.entities.values()].filter(
    (e): e is Barracks => e.kind === 'barracks' && e.owner === owner,
  );

/**
 * A player with power standing.
 *
 * The Barracks no longer requires it, but it draws 25, and a brownout slows
 * production — so the training tests below give it power to keep build times
 * out of the measurement.
 */
const withPower = (): { world: World; player: number; at: { x: number; z: number } } => {
  const world = createSkirmish(1);
  const player = 1;
  const hq = [...world.entities.values()].find(
    (e) => e.kind === 'hq' && e.owner === player,
  )!;
  placeStructure(world, 'power', player, vec2(hq.pos.x - 20, hq.pos.z + 8), true);
  world.players.get(player)!.credits = 50_000;
  // Clear of the HQ, the starting refinery and the power plant above. Footprint
  // clearances are half-extent plus half-extent plus a metre, so a site that
  // looks roomy on paper can still come back 'blocked'.
  return { world, player, at: { x: hq.pos.x - 6, z: hq.pos.z - 26 } };
};

describe('placing a barracks', () => {
  it('can be planted from the opening, with no power plant', () => {
    // The point of the building. It was gated behind a Power Plant, which meant
    // a player trying to answer an early scout found the button simply refused
    // to plant with no visible cause — reported, twice, as the Barracks being
    // broken. It still draws power; it just does not wait for it.
    const world = createSkirmish(1);
    world.players.get(1)!.credits = 50_000;
    const hq = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 1,
    )!;
    const spot = vec2(hq.pos.x - 6, hq.pos.z - 26);

    const powerPlants = [...world.entities.values()].filter(
      (e) => e.kind === 'power' && e.owner === 1,
    );
    expect(powerPlants).toHaveLength(0);
    expect(checkPlacement(world, 1, 'barracks', spot)).toBe('ok');
  });

  it('still needs an HQ, like everything else', () => {
    const world = createSkirmish(1);
    world.players.get(1)!.credits = 50_000;
    const hq = [...world.entities.values()].find(
      (e) => e.kind === 'hq' && e.owner === 1,
    )!;
    const spot = vec2(hq.pos.x - 6, hq.pos.z - 26);
    hq.health = -1;
    for (let i = 0; i < 3; i++) step(world);
    expect(checkPlacement(world, 1, 'barracks', spot)).not.toBe('ok');
  });

  it('goes up through the build command and finishes on time', () => {
    const { world, player, at } = withPower();

    // Assert the verdict before issuing, so a failure here says *why* the site
    // was refused rather than only that nothing appeared.
    expect(checkPlacement(world, player, 'barracks', vec2(at.x, at.z))).toBe('ok');

    issueCommand(world, {
      kind: 'build',
      owner: player,
      what: 'barracks',
      x: at.x,
      z: at.z,
    });
    step(world);

    const placed = barracksOf(world, player);
    expect(placed).toHaveLength(1);
    // Starts under construction, as every structure does.
    expect(placed[0]!.construction).not.toBeNull();

    // Construction has to actually advance. The Barracks was initially sorted
    // into the renderer's and the simulation's "no behaviour" bucket, where
    // nothing ticked its queue; a variant of the same mistake would leave it
    // frozen at nought per cent forever, which is exactly how it was reported.
    const startedAt = placed[0]!.construction!.remaining;
    for (let i = 0; i < TICK_RATE * 2; i++) step(world);
    expect(placed[0]!.construction!.remaining).toBeLessThan(startedAt);

    for (let i = 0; i < TICK_RATE * (STRUCTURES.barracks.buildSeconds + 2); i++) {
      step(world);
    }
    expect(placed[0]!.construction).toBeNull();
  }, 30_000);

  it('cannot train anything until it is finished', () => {
    const { world, player, at } = withPower();
    const site = placeStructure(world, 'barracks', player, vec2(at.x, at.z), false);
    expect(site.construction).not.toBeNull();

    expect(enqueueBuild(world, site.id, 'rifleman')).toBe('noSuchBuilding');
    expect(bestProducerFor(world, player, 'rifleman')).toBeNull();
  });

  it('trains riflemen once standing, and they arrive', () => {
    const { world, player, at } = withPower();
    const barracks = placeStructure(world, 'barracks', player, vec2(at.x, at.z), true);

    const line = bestProducerFor(world, player, 'rifleman');
    expect(line).toBe(barracks.id);
    expect(enqueueBuild(world, line!, 'rifleman')).toBe('ok');
    expect((barracks as Barracks).queue).toHaveLength(1);

    const countInfantry = (): number =>
      [...world.entities.values()].filter(
        (e) => e.kind === 'combat' && e.owner === player && e.unitType === 'rifleman',
      ).length;
    expect(countInfantry()).toBe(0);

    for (let i = 0; i < TICK_RATE * 12; i++) step(world);

    // The queue must drain and produce a real unit on the map. This is the
    // assertion that would have caught the Barracks being treated as an inert
    // structure, where it accepted orders and then never advanced them.
    expect((barracks as Barracks).queue).toHaveLength(0);
    expect(countInfantry()).toBe(1);
  }, 30_000);

  it('will not build a tank, and the factory will not train infantry', () => {
    const { world, player, at } = withPower();
    const barracks = placeStructure(world, 'barracks', player, vec2(at.x, at.z), true);
    const factory = placeStructure(
      world,
      'factory',
      player,
      vec2(at.x + 20, at.z),
      true,
    );

    expect(enqueueBuild(world, barracks.id, 'tank')).toBe('noSuchBuilding');
    expect(enqueueBuild(world, factory.id, 'rifleman')).toBe('noSuchBuilding');
    expect(enqueueBuild(world, barracks.id, 'rifleman')).toBe('ok');
    expect(enqueueBuild(world, factory.id, 'tank')).toBe('ok');
  });
});
