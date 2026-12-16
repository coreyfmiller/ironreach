import { acquireTarget, tryFire } from './combat';
import {
  BUILD_MAX_GRADIENT,
  BUILD_RADIUS,
  REFINERY,
  RESOURCE_NODE,
  STRUCTURES,
  TURRET,
  type Placeable,
} from './constants';
import { isPassableAt, sampleGradient } from './heightfield';
import {
  isOperational,
  isStructure,
  type PlayerId,
  type Refinery,
  type Structure,
  type Turret,
  type World,
} from './types';
import { distance, type Vec2 } from './vec2';

/**
 * Placing and raising structures.
 *
 * Base building is what turns a map into territory. One refinery made the rich
 * ore out in the hills decorative, because a harvester could reach it but the
 * round trip ate the profit, and it made losing a single building the whole
 * game with no way to insure against it.
 */

/**
 * Create a structure, under construction.
 *
 * Lives here rather than in `world.ts` so that the command handler can place
 * buildings without importing the module that steps the world, which would
 * close a dependency cycle.
 */
export const placeStructure = (
  world: World,
  what: Placeable,
  owner: PlayerId,
  at: Vec2,
  /** Starting bases are already standing; everything placed in play is not. */
  prebuilt = false,
): Structure => {
  const spec = STRUCTURES[what];
  const construction = prebuilt
    ? null
    : { remaining: spec.buildSeconds, totalSeconds: spec.buildSeconds };

  const base = {
    id: world.nextId++,
    owner,
    pos: { x: at.x, z: at.z },
    rot: 0,
    health: prebuilt ? spec.maxHealth : spec.maxHealth * 0.25,
    maxHealth: spec.maxHealth,
    armour: 'structure' as const,
    construction,
  };

  let structure: Structure;

  switch (what) {
    case 'refinery':
      structure = {
        ...base,
        kind: 'refinery',
        dock: { x: at.x + REFINERY.dockOffset.x, z: at.z + REFINERY.dockOffset.z },
        queue: [],
        rally: { x: at.x + spec.halfExtent + 4, z: at.z + REFINERY.dockOffset.z },
      };
      break;

    case 'factory':
      structure = {
        ...base,
        kind: 'factory',
        queue: [],
        // Units roll out to the side, clear of the building footprint.
        rally: { x: at.x + spec.halfExtent + 5, z: at.z + 2 },
      };
      break;

    case 'barracks':
      structure = {
        ...base,
        kind: 'barracks',
        queue: [],
        // Men file out of the front rather than the side, so a Barracks placed
        // behind the line still delivers them facing the right way.
        rally: { x: at.x + 2, z: at.z + spec.halfExtent + 4 },
      };
      break;

    case 'turret':
      structure = {
        ...base,
        kind: 'turret',
        weapon: {
          damage: TURRET.damage,
          range: TURRET.range,
          minRange: TURRET.minRange,
          cooldownSeconds: TURRET.cooldownSeconds,
          cooldownRemaining: 0,
        },
        targetId: null,
        acquireRange: TURRET.acquireRange,
      };
      break;

    case 'hq':
      structure = {
        ...base,
        kind: 'hq',
        dock: { x: at.x + REFINERY.dockOffset.x, z: at.z + spec.halfExtent + 2 },
      };
      break;

    case 'power':
      structure = { ...base, kind: 'power' };
      break;

    case 'techCenter':
      structure = { ...base, kind: 'techCenter' };
      break;
  }

  world.entities.set(structure.id, structure);
  return structure;
};

export type PlacementError =
  | 'ok'
  | 'cannotAfford'
  | 'tooSteep'
  | 'impassable'
  | 'tooFarFromBase'
  | 'blocked'
  | 'onOre'
  | 'missingPrerequisite'
  | 'noHeadquarters';

/**
 * Whether a structure may go here, and if not, why.
 *
 * Returns a reason rather than a boolean so the cursor can say what is wrong.
 * A ghost that is simply red teaches a player nothing and they will keep
 * clicking the same invalid spot.
 */
export const checkPlacement = (
  world: World,
  owner: PlayerId,
  what: Placeable,
  at: Vec2,
): PlacementError => {
  const spec = STRUCTURES[what];

  const player = world.players.get(owner);
  if (player === undefined || player.credits < spec.cost) return 'cannotAfford';

  // An operational HQ is required to build anything at all.
  //
  // This was missing, and it made the HQ's whole stated purpose a fiction: a
  // player could lose their headquarters and carry on constructing from a
  // turret. Since losing the HQ is also the loss condition, the two rules were
  // contradicting each other.
  const hasHq = [...world.entities.values()].some(
    (entity) =>
      entity.kind === 'hq' && entity.owner === owner && entity.construction === null,
  );
  if (!hasHq) return 'noHeadquarters';

  // Range is checked before ground quality, deliberately. Telling a player the
  // hillside is too steep when they could not have built there at any gradient
  // sends them hunting for flatter ground forty metres outside their reach.
  // Report the blocking reason, not the first true one.
  //
  // Within reach of something you already hold. Building off any structure, not
  // just the HQ, is what lets a base sprawl toward an expansion — the chain is
  // the mechanic. Without a radius at all, a player drops a turret beside the
  // enemy spawn on minute one.
  let nearOwnBase = false;
  for (const entity of world.entities.values()) {
    if (!isStructure(entity)) continue;
    if (entity.owner !== owner) continue;
    if (!isOperational(entity)) continue;
    if (distance(at, entity.pos) <= BUILD_RADIUS) {
      nearOwnBase = true;
      break;
    }
  }
  if (!nearOwnBase) return 'tooFarFromBase';

  // Prerequisites. A turret with no power plant is a turret that cannot fire,
  // so the tree refuses the order rather than letting a player buy a brick.
  for (const required of spec.requires) {
    const hasIt = [...world.entities.values()].some(
      (entity) =>
        isStructure(entity) &&
        entity.owner === owner &&
        entity.kind === required &&
        isOperational(entity),
    );
    if (!hasIt) return 'missingPrerequisite';
  }

  if (!isPassableAt(world.terrain, at.x, at.z)) return 'impassable';
  if (sampleGradient(world.terrain, at.x, at.z) > BUILD_MAX_GRADIENT) {
    return 'tooSteep';
  }

  for (const entity of world.entities.values()) {
    if (isStructure(entity)) {
      // Footprints must not touch, with a metre of slack so buildings do not
      // end up flush against each other and wall harvesters in.
      const clearance =
        spec.halfExtent + STRUCTURES[entity.kind].halfExtent + 1;
      if (distance(at, entity.pos) < clearance) return 'blocked';
    } else if (entity.kind === 'resourceNode' && entity.remaining > 0) {
      // Building on ore would bury the thing you are trying to mine.
      if (distance(at, entity.pos) < spec.halfExtent + RESOURCE_NODE.radius + 1) {
        return 'onOre';
      }
    }
  }

  return 'ok';
};

/** Human-readable reason, for the placement cursor. */
export const placementMessage: Record<PlacementError, string> = {
  ok: '',
  cannotAfford: 'Not enough credits',
  tooSteep: 'Ground too steep',
  impassable: 'Cannot build on cliffs',
  tooFarFromBase: 'Too far from your buildings',
  blocked: 'Too close to another building',
  onOre: 'Would bury the ore',
  missingPrerequisite: 'Needs a Power Plant first',
  noHeadquarters: 'No HQ. Nothing can be built',
};

/**
 * Advance a structure that is still going up.
 *
 * Health ramps with progress, so a half-built expansion is genuinely fragile.
 * Planting one in contested ground should be a risk taken rather than a free
 * claim staked.
 */
export const updateConstruction = (
  structure: { construction: { remaining: number; totalSeconds: number } | null; health: number; maxHealth: number },
  dt: number,
): void => {
  const site = structure.construction;
  if (site === null) return;

  site.remaining = Math.max(0, site.remaining - dt);
  const progress = 1 - site.remaining / site.totalSeconds;
  structure.health = Math.max(
    structure.maxHealth * 0.25,
    structure.maxHealth * progress,
  );

  if (site.remaining <= 0) {
    structure.construction = null;
    structure.health = structure.maxHealth;
  }
};

/** Fraction complete, or null when finished. */
export const constructionProgress = (structure: {
  construction: { remaining: number; totalSeconds: number } | null;
}): number | null => {
  const site = structure.construction;
  if (site === null) return null;
  return 1 - site.remaining / site.totalSeconds;
};

/**
 * Advance one turret.
 *
 * Acquire and fire, nothing else. A turret has no movement, no orders and no
 * state machine worth the name, which is exactly why it is cheap to defend with
 * and exactly why it cannot replace an army: it only answers what walks into it.
 */
export const updateTurret = (world: World, turret: Turret, dt: number): void => {
  if (turret.weapon.cooldownRemaining > 0) {
    turret.weapon.cooldownRemaining = Math.max(
      0,
      turret.weapon.cooldownRemaining - dt,
    );
  }

  if (turret.construction !== null) {
    turret.targetId = null;
    return;
  }

  const existing =
    turret.targetId === null ? undefined : world.entities.get(turret.targetId);
  const stillValid =
    existing !== undefined &&
    existing.kind !== 'resourceNode' &&
    existing.health > 0 &&
    distance(turret.pos, existing.pos) <= turret.weapon.range;

  const target = stillValid
    ? existing
    : acquireTarget(world, turret.owner, turret.pos, turret.acquireRange);

  if (target === undefined) {
    turret.targetId = null;
    return;
  }

  turret.targetId = target.id;
  // Turrets fire with the tank's damage profile against armour, which keeps
  // them useful against raids without making them an answer to everything.
  tryFire(world, turret.owner, 'tank', turret.weapon, turret.pos, target, dt);
};
