import { POWER, PRODUCTION, UNITS, type Placeable } from './constants';
import { findBuildableNear } from './heightfield';
import { powerFor } from './power';
import {
  isProducer,
  isStructure,
  type BuildItem,
  type Buildable,
  type EntityId,
  type PlayerId,
  type Producer,
  type World,
} from './types';

/**
 * Building things.
 *
 * This closes the economy. Until credits buy something they are a score, and a
 * score nobody spends makes the whole harvest loop decorative: a player can
 * watch the number climb but never act on it. Mining into production into more
 * mining is the first genuine feedback loop in the game.
 *
 * Cost is taken when the item is queued and refunded in full on cancel. Paying
 * progressively, as the older games did, means a cancel at 90% hands back a
 * fraction and players reasonably feel robbed. Charging up front is legible:
 * the credits left on screen are credits you can actually spend.
 */

/**
 * What each thing costs and how long it takes.
 *
 * Combat units take their numbers straight from the roster, so a unit's price
 * sits next to its stat line rather than in a second table that can drift out
 * of step with it.
 */
export const BUILD_SPECS: Record<
  Buildable,
  { cost: number; buildSeconds: number }
> = {
  harvester: {
    cost: PRODUCTION.harvesterCost,
    buildSeconds: PRODUCTION.harvesterBuildSeconds,
  },
  rifleman: {
    cost: UNITS.rifleman.cost,
    buildSeconds: UNITS.rifleman.buildSeconds,
  },
  scout: { cost: UNITS.scout.cost, buildSeconds: UNITS.scout.buildSeconds },
  tank: { cost: UNITS.tank.cost, buildSeconds: UNITS.tank.buildSeconds },
  artillery: {
    cost: UNITS.artillery.cost,
    buildSeconds: UNITS.artillery.buildSeconds,
  },
};

const newBuildItem = (kind: Buildable): BuildItem => {
  const spec = BUILD_SPECS[kind];
  return {
    kind,
    remaining: spec.buildSeconds,
    buildSeconds: spec.buildSeconds,
    cost: spec.cost,
  };
};

export type QueueRejection =
  | 'ok'
  | 'queueFull'
  | 'cannotAfford'
  | 'noSuchBuilding'
  | 'missingTech';

/** Structures a given buildable needs standing and operational. */
export const requirementsFor = (kind: Buildable): readonly Placeable[] =>
  kind === 'harvester' ? ['factory'] : UNITS[kind].requires;

/** Which of a buildable's requirements the player does not yet have. */
export const missingRequirements = (
  world: World,
  owner: number,
  kind: Buildable,
): Placeable[] => {
  const missing: Placeable[] = [];
  for (const required of requirementsFor(kind)) {
    const have = [...world.entities.values()].some(
      (entity) =>
        isStructure(entity) &&
        entity.owner === owner &&
        entity.kind === required &&
        isStructure(entity) &&
        entity.construction === null,
    );
    if (!have) missing.push(required);
  }
  return missing;
};

/**
 * Try to add an item to a building's queue.
 *
 * Returns why it failed rather than throwing, so the UI can say something
 * useful instead of the click vanishing into nothing.
 */
/**
 * Which building trains a given unit.
 *
 * Infantry come from a Barracks, everything else from a Factory. Keeping this
 * in one place means the UI, the AI and the command handler cannot disagree
 * about where an order should go.
 */
export const producerKindFor = (kind: Buildable): 'factory' | 'barracks' =>
  kind === 'rifleman' ? 'barracks' : 'factory';

export const enqueueBuild = (
  world: World,
  buildingId: EntityId,
  kind: Buildable,
): QueueRejection => {
  const building = world.entities.get(buildingId);
  if (building === undefined || !isProducer(building)) {
    return 'noSuchBuilding';
  }
  // A Barracks cannot build a tank and a Factory cannot train riflemen.
  if (building.kind !== producerKindFor(kind)) return 'noSuchBuilding';
  // A factory still going up cannot take orders.
  if (building.construction !== null) return 'noSuchBuilding';
  if (building.queue.length >= PRODUCTION.maxQueueLength) return 'queueFull';

  const player = world.players.get(building.owner);
  if (player === undefined) return 'noSuchBuilding';

  // The tech tree is enforced here, not only in the UI. A player cannot queue
  // artillery without a Tech Center, and neither can the AI, because both go
  // through this function.
  if (missingRequirements(world, building.owner, kind).length > 0) {
    return 'missingTech';
  }

  const item = newBuildItem(kind);
  if (player.credits < item.cost) return 'cannotAfford';

  player.credits -= item.cost;
  building.queue.push(item);
  return 'ok';
};

/** Cancel the most recently queued item and refund it. */
export const cancelBuild = (
  world: World,
  buildingId: EntityId,
  /** Cancel the newest item of this kind. Omit to cancel whatever is newest. */
  kind?: Buildable,
): void => {
  const building = world.entities.get(buildingId);
  if (building === undefined || !isProducer(building)) return;

  // Last in, first cancelled. Cancelling the item in progress by accident,
  // after waiting most of a build, is a worse outcome than the alternative.
  let index = building.queue.length - 1;
  if (kind !== undefined) {
    // Walk back to the newest item of this kind. A plain reverse scan rather
    // than findLastIndex, which needs a newer lib target than this project sets.
    for (index = building.queue.length - 1; index >= 0; index--) {
      if (building.queue[index]?.kind === kind) break;
    }
  }
  if (index < 0) return;
  const [removed] = building.queue.splice(index, 1);
  if (removed === undefined) return;

  const player = world.players.get(building.owner);
  if (player !== undefined) player.credits += removed.cost;
};

/** Seconds of work left in a building's queue, at nominal speed. */
export const queuedSeconds = (building: Producer): number =>
  building.queue.reduce((total, item) => total + item.remaining, 0);

/**
 * Which of a player's factories should take the next order.
 *
 * Production is per building, so a second factory is a second line that runs at
 * the same time as the first. Nothing was using that: the HUD always queued at
 * whichever factory happened to be found first, so five factories behaved
 * exactly like one with a longer wait. Spreading orders across them is what
 * makes building several worth the credits.
 *
 * Chooses the line that would finish the new item soonest, which is the shortest
 * queue rather than the emptiest building — a factory with one tank left to go
 * beats one with three harvesters even though both have work. Ties break on the
 * lowest id so the choice is deterministic and replays agree.
 */
export const bestProducerFor = (
  world: World,
  owner: PlayerId,
  kind: Buildable,
): EntityId | null => {
  let best: EntityId | null = null;
  let bestWait = Infinity;
  const wanted = producerKindFor(kind);

  for (const entity of world.entities.values()) {
    if (entity.kind !== wanted) continue;
    if (entity.owner !== owner) continue;
    if (entity.construction !== null) continue;
    if (entity.queue.length >= PRODUCTION.maxQueueLength) continue;
    // A factory that cannot build this at all is not a candidate, so the order
    // is not silently parked behind a tech requirement.
    if (missingRequirements(world, owner, kind).length > 0) continue;

    const wait = queuedSeconds(entity);
    if (wait < bestWait || (wait === bestWait && best !== null && entity.id < best)) {
      best = entity.id;
      bestWait = wait;
    }
  }
  return best;
};

/**
 * Which factory holds the newest queued item of a kind.
 *
 * Used so that cancelling undoes the order that was actually just given, rather
 * than reaching into whichever factory the UI happened to pick first.
 */
export const producerHolding = (
  world: World,
  owner: PlayerId,
  kind: Buildable,
): EntityId | null => {
  let best: EntityId | null = null;
  let longestWait = -1;
  const wanted = producerKindFor(kind);

  for (const entity of world.entities.values()) {
    if (entity.kind !== wanted || entity.owner !== owner) continue;
    if (!entity.queue.some((item) => item.kind === kind)) continue;
    // The newest order is on the line with the most work banked up, which is
    // where `bestProducerFor` would have put it last.
    const wait = queuedSeconds(entity);
    if (wait > longestWait) {
      best = entity.id;
      longestWait = wait;
    }
  }
  return best;
};

/**
 * Advance one building's queue by one step.
 *
 * `spawn` is injected rather than imported so this module does not depend on
 * entity creation, which would form a cycle with `world.ts`.
 */
export const updateProduction = (
  world: World,
  building: Producer,
  dt: number,
  spawn: (
    world: World,
    kind: Buildable,
    owner: number,
    x: number,
    z: number,
  ) => void,
): void => {
  const item = building.queue[0];
  if (item === undefined) return;

  // A short grid does not stop production, it crawls. Trading through a
  // brownout for a while and then having to fix it under pressure is a far more
  // interesting failure than a hard block.
  const grid = powerFor(world, building.owner);
  const rate = grid.brownout ? POWER.brownoutProductionRate : 1;

  item.remaining -= dt * rate * factorySpeedup(world, building.owner);
  if (item.remaining > 0) return;

  building.queue.shift();

  // Put the unit on ground it can stand on, near the rally point. A unit
  // spawned inside a cliff is unrecoverable, so this never trusts the offset.
  const spot = findBuildableNear(
    world.terrain,
    building.rally.x,
    building.rally.z,
    Infinity,
  );
  spawn(world, item.kind, building.owner, spot.x, spot.z);
};

/**
 * Production speed bonus from owning more than one factory.
 *
 * Straight out of Command & Conquer, where "the more weapons factories will be
 * built, owned and maintained, the faster vehicles will be produced". It is a
 * good mechanic because it gives a second factory a purpose beyond redundancy,
 * and it creates a genuine fork in the mid-game: spend on another factory to
 * out-produce, or on another refinery to out-earn.
 *
 * Diminishing, and capped. Linear scaling would make six factories absurd, and
 * the decision stops being interesting once the answer is always "more".
 */
export const factorySpeedup = (world: World, owner: number): number => {
  let count = 0;
  for (const entity of world.entities.values()) {
    if (
      entity.kind === 'factory' &&
      entity.owner === owner &&
      entity.construction === null
    ) {
      count++;
    }
  }
  if (count <= 1) return 1;
  return Math.min(1 + (count - 1) * 0.4, PRODUCTION.maxFactorySpeedup);
};

/** Fraction complete for the item in progress, or null when idle. */
export const buildProgress = (building: Producer): number | null => {
  const item = building.queue[0];
  if (item === undefined) return null;
  if (item.buildSeconds <= 0) return 1;
  return 1 - Math.max(item.remaining, 0) / item.buildSeconds;
};

/** What the building is working on right now, if anything. */
export const buildingNow = (building: Producer): Buildable | null =>
  building.queue[0]?.kind ?? null;
