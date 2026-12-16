/**
 * Read-only views over the world.
 *
 * These live apart from `world.ts` so that the harvester state machine can
 * ask questions about the world without importing the module that spawns and
 * steps it. That keeps the dependency graph acyclic.
 */

import {
  isDropOff,
  isHarvester,
  isRefinery,
  isResourceNode,
  type Entity,
  type EntityId,
  type Harvester,
  type PlayerId,
  type DropOff,
  type Refinery,
  type ResourceNode,
  type World,
} from './types';
import { distanceSq, type Vec2 } from './vec2';

export const getEntity = (
  world: World,
  id: EntityId | null,
): Entity | undefined => (id === null ? undefined : world.entities.get(id));

export const harvesters = (world: World): Harvester[] =>
  [...world.entities.values()].filter(isHarvester);

export const refineries = (world: World): Refinery[] =>
  [...world.entities.values()].filter(isRefinery);

export const resourceNodes = (world: World): ResourceNode[] =>
  [...world.entities.values()].filter(isResourceNode);

/**
 * Nearest entity from a candidate list, ties broken by the lower id.
 * The tie-break is what keeps target selection deterministic, which lockstep
 * networking in a later milestone will depend on.
 */
const nearestTo = <T extends Entity>(
  from: Vec2,
  candidates: readonly T[],
): T | undefined => {
  let best: T | undefined;
  let bestDistSq = Infinity;
  for (const candidate of candidates) {
    const distSq = distanceSq(from, candidate.pos);
    if (distSq < bestDistSq) {
      best = candidate;
      bestDistSq = distSq;
    } else if (distSq === bestDistSq && best !== undefined && candidate.id < best.id) {
      best = candidate;
    }
  }
  return best;
};

export const findNearestActiveNode = (
  world: World,
  from: Vec2,
): ResourceNode | undefined =>
  nearestTo(
    from,
    resourceNodes(world).filter((node) => node.remaining > 0),
  );

/**
 * Nearest friendly refinery that can actually accept ore.
 *
 * Skipping the ones still under construction matters more than it looks: a
 * harvester that picks a half-built expansion drives all the way there, cannot
 * unload, and sits holding a full load until the building finishes. Choosing the
 * nearest *operational* one is also what makes expanding pay — a new refinery
 * near the far ore shortens every round trip from that deposit automatically,
 * with nothing for the player to re-assign.
 */
export const findNearestRefinery = (
  world: World,
  from: Vec2,
  owner: PlayerId,
): DropOff | undefined =>
  nearestTo(
    from,
    [...world.entities.values()].filter(
      (entity): entity is DropOff =>
        isDropOff(entity) &&
        entity.owner === owner &&
        entity.construction === null,
    ),
  );
