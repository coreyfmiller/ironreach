import { describe, expect, it } from 'vitest';

import { PRODUCTION } from './constants';
import {
  bestProducerFor,
  cancelBuild,
  enqueueBuild,
  producerHolding,
  queuedSeconds,
} from './production';
import { placeStructure } from './structures';
import { isFactory, type Factory, type World } from './types';
import { createSkirmish, step } from './world';
import { vec2 } from './vec2';

/**
 * Parallel production.
 *
 * Each factory has always had its own queue, and nothing used that: the HUD
 * queued at whichever factory it found first, so five factories behaved like
 * one with a longer wait. These cover the dispatch that spreads orders across
 * the lines, because "am I actually building two tanks at once" is exactly the
 * sort of thing that looks right on screen while being wrong.
 */

const factoriesOf = (world: World, owner: number): Factory[] =>
  [...world.entities.values()].filter(
    (e): e is Factory => isFactory(e) && e.owner === owner,
  );

/** Give a player working factories and enough money to fill them. */
const withFactories = (count: number): { world: World; player: number } => {
  const world = createSkirmish(1);
  const player = 1;
  const hq = [...world.entities.values()].find(
    (e) => e.kind === 'hq' && e.owner === player,
  )!;
  for (let i = 0; i < count; i++) {
    placeStructure(
      world,
      'factory',
      player,
      vec2(hq.pos.x + 22 + i * 14, hq.pos.z - 18),
      true,
    );
  }
  world.players.get(player)!.credits = 100_000;
  return { world, player };
};

describe('dispatching an order to a factory', () => {
  it('returns nothing when the player has no finished factory', () => {
    const world = createSkirmish(1);
    // The opening deliberately ships no factory at all.
    expect(bestProducerFor(world, 1, 'tank')).toBeNull();
  });

  it('spreads successive orders across idle lines', () => {
    const { world, player } = withFactories(3);
    const lines = factoriesOf(world, player);
    expect(lines).toHaveLength(3);

    // Three tanks ordered into three factories should be three tanks being
    // built at once, not a queue of three on one line.
    for (let i = 0; i < 3; i++) {
      const id = bestProducerFor(world, player, 'tank');
      expect(id).not.toBeNull();
      expect(enqueueBuild(world, id!, 'tank')).toBe('ok');
    }

    for (const line of factoriesOf(world, player)) {
      expect(line.queue).toHaveLength(1);
    }
  });

  it('prefers the line that will finish soonest, not the emptiest', () => {
    const { world, player } = withFactories(2);
    const [first, second] = factoriesOf(world, player);

    // One harvester (18 s) against one tank (11 s). Both lines have work, so an
    // "is it empty" test would pick arbitrarily; the shorter wait is the tank.
    expect(enqueueBuild(world, first!.id, 'harvester')).toBe('ok');
    expect(enqueueBuild(world, second!.id, 'tank')).toBe('ok');
    expect(queuedSeconds(first!)).toBeGreaterThan(queuedSeconds(second!));

    expect(bestProducerFor(world, player, 'tank')).toBe(second!.id);
  });

  it('skips a line whose queue is full', () => {
    const { world, player } = withFactories(2);
    const [first, second] = factoriesOf(world, player);

    for (let i = 0; i < PRODUCTION.maxQueueLength; i++) {
      expect(enqueueBuild(world, first!.id, 'tank')).toBe('ok');
    }
    expect(enqueueBuild(world, first!.id, 'tank')).toBe('queueFull');

    // Full line is out of the running even though the other has work banked.
    expect(enqueueBuild(world, second!.id, 'harvester')).toBe('ok');
    expect(bestProducerFor(world, player, 'tank')).toBe(second!.id);
  });

  it('skips a factory still under construction', () => {
    const { world, player } = withFactories(1);
    const line = factoriesOf(world, player)[0]!;
    line.construction = { remaining: 10, totalSeconds: 10 };

    expect(bestProducerFor(world, player, 'tank')).toBeNull();
  });

  it('refuses work the player has no tech for', () => {
    const { world, player } = withFactories(1);
    // Artillery needs a Tech Center, which this player does not have. The order
    // must be refused rather than parked in a queue that can never start it.
    expect(bestProducerFor(world, player, 'artillery')).toBeNull();
    expect(bestProducerFor(world, player, 'tank')).not.toBeNull();
  });

  it('is deterministic across identical worlds', () => {
    const a = withFactories(3);
    const b = withFactories(3);
    const pick = (s: { world: World; player: number }): number[] => {
      const chosen: number[] = [];
      for (let i = 0; i < 6; i++) {
        const id = bestProducerFor(s.world, s.player, 'tank')!;
        enqueueBuild(s.world, id, 'tank');
        chosen.push(id);
      }
      return chosen;
    };
    // Replays and lockstep multiplayer both depend on this choice being a
    // function of world state alone.
    expect(pick(a)).toEqual(pick(b));
  });
});

describe('cancelling a specific item', () => {
  it('removes the newest of that kind, not whatever was queued last', () => {
    const { world, player } = withFactories(1);
    const line = factoriesOf(world, player)[0]!;

    enqueueBuild(world, line.id, 'tank');
    enqueueBuild(world, line.id, 'harvester');
    cancelBuild(world, line.id, 'tank');

    // Right-clicking the tank button must not cancel a harvester queued after
    // it, which is what a plain "pop the last item" did.
    expect(line.queue.map((item) => item.kind)).toEqual(['harvester']);
  });

  it('refunds the full cost', () => {
    const { world, player } = withFactories(1);
    const line = factoriesOf(world, player)[0]!;
    const before = world.players.get(player)!.credits;

    enqueueBuild(world, line.id, 'tank');
    expect(world.players.get(player)!.credits).toBeLessThan(before);
    cancelBuild(world, line.id, 'tank');
    expect(world.players.get(player)!.credits).toBe(before);
  });

  it('does nothing when that kind is not queued', () => {
    const { world, player } = withFactories(1);
    const line = factoriesOf(world, player)[0]!;
    enqueueBuild(world, line.id, 'tank');
    const credits = world.players.get(player)!.credits;

    cancelBuild(world, line.id, 'artillery');
    expect(line.queue).toHaveLength(1);
    expect(world.players.get(player)!.credits).toBe(credits);
  });

  it('finds the line holding the newest order of a kind', () => {
    const { world, player } = withFactories(2);
    const [first, second] = factoriesOf(world, player);

    enqueueBuild(world, first!.id, 'tank');
    enqueueBuild(world, second!.id, 'tank');
    enqueueBuild(world, second!.id, 'tank');

    // Two on the second line, so that is where the most recent click landed.
    expect(producerHolding(world, player, 'tank')).toBe(second!.id);
    expect(producerHolding(world, player, 'artillery')).toBeNull();
  });
});

describe('parallel lines actually run in parallel', () => {
  it('delivers more units per minute with more factories', () => {
    const count = (world: World, owner: number): number =>
      [...world.entities.values()].filter(
        (e) => e.kind === 'combat' && e.owner === owner,
      ).length;

    const run = (factories: number): number => {
      const { world, player } = withFactories(factories);
      const before = count(world, player);
      // Keep every line fed for a minute.
      for (let tick = 0; tick < 60 * 20; tick++) {
        const id = bestProducerFor(world, player, 'tank');
        if (id !== null) enqueueBuild(world, id, 'tank');
        step(world);
      }
      return count(world, player) - before;
    };

    const one = run(1);
    const three = run(3);
    // The whole point of buying a second factory. Not a strict 3x, because the
    // multi-factory speedup is capped and shared, but clearly more.
    expect(one).toBeGreaterThan(0);
    expect(three).toBeGreaterThan(one);
  }, 30_000);
});
