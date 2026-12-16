import type { Placeable } from './constants';
import type { Buildable, EntityId, PlayerId } from './types';
import type { Vec2 } from './vec2';

/**
 * Things that happened during a step.
 *
 * The simulation does not know that a renderer or a speaker exists, and should
 * not: it has to run headless in tests and, later, on a server. But a player
 * cannot follow a fight they are given no signal about, and polling for "did
 * anything get shot" from the outside means diffing the world every frame and
 * still missing anything that happened and resolved inside one tick.
 *
 * So the step produces a list of facts and clears it next time round. Events are
 * strictly outputs, never inputs, so nothing here can affect determinism: drop
 * the list on the floor and the simulation runs identically.
 */
export type SimEvent =
  | {
      readonly kind: 'shotFired';
      readonly from: Vec2;
      readonly to: Vec2;
      readonly owner: PlayerId;
      /** Combined elevation and armour multiplier, so a favoured shot can read differently. */
      readonly multiplier: number;
    }
  | {
      readonly kind: 'damaged';
      readonly target: EntityId;
      readonly at: Vec2;
      /** Who owns the thing that got hit, which decides whether it is an alarm. */
      readonly owner: PlayerId;
      readonly amount: number;
    }
  | {
      readonly kind: 'destroyed';
      readonly at: Vec2;
      readonly owner: PlayerId;
      readonly what: 'harvester' | 'combat' | Placeable;
    }
  | {
      readonly kind: 'produced';
      readonly at: Vec2;
      readonly owner: PlayerId;
      readonly unit: Buildable;
    };

/** Drain the queue, returning what happened. */
export const takeEvents = (events: SimEvent[]): SimEvent[] => {
  const drained = events.slice();
  events.length = 0;
  return drained;
};
