import {
  ARMOUR_MULTIPLIER,
  ELEVATION,
  type Armour,
  type UnitType,
} from './constants';
import { sampleHeight, type Heightfield } from './heightfield';
import {
  isArmed,
  isTargetable,
  type Entity,
  type EntityId,
  type PlayerId,
  type Weapon,
  type World,
} from './types';
import { distance, type Vec2 } from './vec2';
import { damageMultiplier, damageTakenMultiplier } from './upgrades';

/**
 * Shooting, and the elevation rules that make terrain matter.
 *
 * Until now high ground cost a unit speed and bought it nothing, which left the
 * whole reason for building this in 3D unpaid. This is the payment.
 */

/**
 * How much the ground under the attacker favours it, from -1 to +1.
 *
 * +1 is a full height advantage, -1 is firing up at someone who has it.
 * Continuous, because this terrain is continuous: Age of Empires can apply a
 * flat 25% at any elevation gap because its levels are discrete steps, but here
 * a 30 cm kerb and a 10 m ridge would otherwise be the same thing.
 */
export const elevationAdvantage = (
  terrain: Heightfield,
  from: Vec2,
  to: Vec2,
): number => {
  const rise = sampleHeight(terrain, from.x, from.z) - sampleHeight(terrain, to.x, to.z);
  const ratio = rise / ELEVATION.fullEffectHeight;
  return Math.max(-1, Math.min(1, ratio));
};

/**
 * Damage multiplier for firing from one spot at another.
 *
 * Full high ground deals 1.25x, full low ground 0.75x, so a ridge is worth a
 * 1.67x swing in a straight fight. That is the Age of Empires ratio, chosen
 * because it is deterministic and legible. Brood War's alternative, a coin flip
 * on every shot, is both unplayable in lockstep and the single most resented
 * mechanic in that game.
 */
export const elevationDamageMultiplier = (
  terrain: Heightfield,
  from: Vec2,
  to: Vec2,
): number => 1 + elevationAdvantage(terrain, from, to) * ELEVATION.maxDamageBonus;

/**
 * Weapon reach from one spot at another.
 *
 * Not borrowed from any of the games studied. Shooting further downhill than up
 * is simply true, and it hands the player on the ridge the thing they actually
 * want, which is the first shot. Damage bonuses only matter once a fight has
 * started; reach decides whether it starts on your terms.
 */
export const effectiveRange = (
  terrain: Heightfield,
  from: Vec2,
  to: Vec2,
  baseRange: number,
): number =>
  baseRange *
  (1 + elevationAdvantage(terrain, from, to) * ELEVATION.maxRangeBonus);

/**
 * True when a shot can currently be landed.
 *
 * Minimum range is what makes artillery a unit rather than a strictly better
 * tank. Enormous reach has to come with a hole, or the counter triangle
 * collapses back into "bring the one with the biggest number".
 */
export const canHit = (
  terrain: Heightfield,
  from: Vec2,
  to: Vec2,
  weapon: Weapon,
): boolean => {
  const gap = distance(from, to);
  if (gap < weapon.minRange) return false;
  return gap <= effectiveRange(terrain, from, to, weapon.range);
};

/** True when a target has got inside the weapon's blind spot. */
export const isTooClose = (from: Vec2, to: Vec2, weapon: Weapon): boolean =>
  weapon.minRange > 0 && distance(from, to) < weapon.minRange;

/**
 * Damage multiplier for a unit type firing at a given armour class.
 *
 * Small and physical rather than an abstract chart: a shell on a three-second
 * reload cannot track a scout, and a scout's gun scratches concrete.
 */
export const armourMultiplier = (
  attacker: UnitType,
  armour: Armour,
): number => ARMOUR_MULTIPLIER[attacker][armour];

const isEnemyOf = (owner: PlayerId) => (entity: Entity): boolean =>
  isTargetable(entity) && entity.owner !== owner && entity.owner !== 0;

/**
 * Choose what to shoot.
 *
 * Threats first, then anything else. Plain nearest-enemy targeting makes units
 * grind a harvester down while a tank shoots them in the back, which reads as
 * the unit being stupid rather than as a targeting policy. Within each group it
 * is nearest first, ties broken on the lower id to stay deterministic.
 */
export const acquireTarget = (
  world: World,
  owner: PlayerId,
  from: Vec2,
  range: number,
): Entity | undefined => {
  const isEnemy = isEnemyOf(owner);

  let bestThreat: Entity | undefined;
  let bestThreatDist = Infinity;
  let bestOther: Entity | undefined;
  let bestOtherDist = Infinity;

  for (const entity of world.entities.values()) {
    if (!isEnemy(entity)) continue;
    if (entity.health <= 0) continue;

    const gap = distance(from, entity.pos);
    if (gap > effectiveRange(world.terrain, from, entity.pos, range)) continue;

    if (isArmed(entity)) {
      if (
        gap < bestThreatDist ||
        (gap === bestThreatDist && bestThreat !== undefined && entity.id < bestThreat.id)
      ) {
        bestThreat = entity;
        bestThreatDist = gap;
      }
    } else if (
      gap < bestOtherDist ||
      (gap === bestOtherDist && bestOther !== undefined && entity.id < bestOther.id)
    ) {
      bestOther = entity;
      bestOtherDist = gap;
    }
  }

  return bestThreat ?? bestOther;
};

/** Apply damage. Health is allowed to go negative; the sweep handles removal. */
export const applyDamage = (target: Entity, amount: number): void => {
  target.health -= amount;
};

/**
 * Fire if loaded and in range.
 *
 * @returns true if a shot was taken this step.
 */
export const tryFire = (
  world: World,
  owner: PlayerId,
  attackerType: UnitType,
  weapon: Weapon,
  from: Vec2,
  target: Entity,
  dt: number,
): boolean => {
  if (weapon.cooldownRemaining > 0) {
    weapon.cooldownRemaining = Math.max(0, weapon.cooldownRemaining - dt);
    return false;
  }
  if (!canHit(world.terrain, from, target.pos, weapon)) return false;

  const elevation = elevationDamageMultiplier(world.terrain, from, target.pos);
  const armour = armourMultiplier(attackerType, target.armour);
  // Research, read at the point of use rather than baked into the unit when it
  // spawned, so an upgrade applies to everything already in the field.
  const research =
    damageMultiplier(world, owner) * damageTakenMultiplier(world, target.owner);
  const multiplier = elevation * armour * research;
  applyDamage(target, weapon.damage * multiplier);
  weapon.cooldownRemaining = weapon.cooldownSeconds;

  world.events.push({
    kind: 'shotFired',
    from: { x: from.x, z: from.z },
    to: { x: target.pos.x, z: target.pos.z },
    owner,
    multiplier,
  });
  world.events.push({
    kind: 'damaged',
    target: target.id,
    at: { x: target.pos.x, z: target.pos.z },
    owner: target.owner,
    amount: weapon.damage * multiplier,
  });

  return true;
};

/**
 * Remove everything that has been destroyed, and clear references to it.
 *
 * Done as one sweep at the end of a step rather than inline, so that every unit
 * in a tick sees the same world. Killing an entity mid-iteration means the
 * units updated before the kill and the units updated after it disagree about
 * what exists, which is exactly the sort of order dependence that breaks
 * determinism.
 */
export const removeDestroyed = (world: World): EntityId[] => {
  const dead: EntityId[] = [];
  for (const entity of world.entities.values()) {
    if (entity.kind === 'resourceNode') continue;
    if (entity.health <= 0) {
      dead.push(entity.id);
      world.events.push({
        kind: 'destroyed',
        at: { x: entity.pos.x, z: entity.pos.z },
        owner: entity.owner,
        what: entity.kind,
      });
    }
  }
  if (dead.length === 0) return dead;

  for (const id of dead) world.entities.delete(id);

  // Scrub dangling references so nothing keeps aiming at a wreck.
  for (const entity of world.entities.values()) {
    if (entity.kind === 'combat') {
      if (entity.targetId !== null && !world.entities.has(entity.targetId)) {
        entity.targetId = null;
      }
      entity.orders = entity.orders.filter(
        (order) => order.kind !== 'attack' || world.entities.has(order.targetId),
      );
    } else if (entity.kind === 'harvester') {
      if (
        entity.homeRefineryId !== null &&
        !world.entities.has(entity.homeRefineryId)
      ) {
        entity.homeRefineryId = null;
      }
    }
  }

  return dead;
};
