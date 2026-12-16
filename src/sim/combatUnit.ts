import { separation } from './avoidance';
import { acquireTarget, canHit, isTooClose, tryFire } from './combat';
import { MOVE_ARRIVE_RANGE } from './constants';
import { advanceToward } from './navigation';
import {
  isTargetable,
  type CombatUnit,
  type Entity,
  type World,
} from './types';
import { distance, heading, normalize, sub, type Vec2 } from './vec2';

/**
 * Combat unit behaviour, shared by all three unit types.
 *
 * Scouts, tanks and artillery run the same loop — acquire, close, fire — and
 * differ only in the numbers the roster hands them. Three separate state
 * machines would be three places to fix the same bug.
 *
 * It stays separate from the harvester, whose loop is genuinely a different
 * shape: a delivery cycle rather than a target cycle. Everything actually worth
 * sharing between them, which is routing, avoidance and the order queue,
 * already lives in its own module.
 */

/** Stop closing once comfortably inside reach, so units do not nose-to-nose. */
const ENGAGE_RANGE_FRACTION = 0.85;

/** How far past the minimum an artillery piece backs off before turning. */
const WITHDRAW_MARGIN = 1.35;

const liveTarget = (world: World, unit: CombatUnit): Entity | undefined => {
  if (unit.targetId === null) return undefined;
  const target = world.entities.get(unit.targetId);
  if (target === undefined || !isTargetable(target) || target.health <= 0) {
    unit.targetId = null;
    return undefined;
  }
  return target;
};

/** Turn to face without moving, so a stationary unit still tracks its target. */
const faceToward = (unit: CombatUnit, target: Vec2): void => {
  const offset = sub(target, unit.pos);
  if (offset.x !== 0 || offset.z !== 0) unit.rot = heading(normalize(offset));
};

/**
 * Back away from something that has got inside the minimum range.
 *
 * Without this an artillery piece with a scout in its face simply stands there
 * doing nothing, which reads as a broken unit rather than as a unit that has
 * been countered. Retreating to where it can shoot again is the correct play,
 * so the unit should attempt it unprompted.
 */
const withdrawFrom = (
  world: World,
  unit: CombatUnit,
  target: Entity,
  dt: number,
  crowd: Vec2,
): void => {
  unit.state = 'withdrawing';
  const away = normalize(sub(unit.pos, target.pos));
  const retreat = {
    x: target.pos.x + away.x * unit.weapon.minRange * WITHDRAW_MARGIN,
    z: target.pos.z + away.z * unit.weapon.minRange * WITHDRAW_MARGIN,
  };
  advanceToward(world, unit, retreat, MOVE_ARRIVE_RANGE, dt, crowd);
  // Keep the gun pointed at the thing chasing it.
  faceToward(unit, target.pos);
};

/**
 * Close on a target, stopping inside weapon range rather than on top of it.
 *
 * @returns true once in position to fire.
 */
const closeOn = (
  world: World,
  unit: CombatUnit,
  target: Entity,
  dt: number,
  crowd: Vec2,
): boolean => {
  if (isTooClose(unit.pos, target.pos, unit.weapon)) {
    withdrawFrom(world, unit, target, dt, crowd);
    return false;
  }
  if (canHit(world.terrain, unit.pos, target.pos, unit.weapon)) {
    faceToward(unit, target.pos);
    return true;
  }
  advanceToward(
    world,
    unit,
    target.pos,
    unit.weapon.range * ENGAGE_RANGE_FRACTION,
    dt,
    crowd,
  );
  return canHit(world.terrain, unit.pos, target.pos, unit.weapon);
};

const fireAt = (world: World, unit: CombatUnit, target: Entity, dt: number): void => {
  tryFire(world, unit.owner, unit.unitType, unit.weapon, unit.pos, target, dt);
};

/** Pick the best target: the one already engaged if still valid, else a new one. */
const chooseTarget = (world: World, unit: CombatUnit): Entity | undefined => {
  const existing = liveTarget(world, unit);
  if (
    existing !== undefined &&
    canHit(world.terrain, unit.pos, existing.pos, unit.weapon)
  ) {
    return existing;
  }
  return acquireTarget(world, unit.owner, unit.pos, unit.acquireRange);
};

/**
 * Run the front of the order queue.
 *
 * @returns true if the order consumed this step.
 */
const executeOrder = (
  world: World,
  unit: CombatUnit,
  dt: number,
  crowd: Vec2,
): boolean => {
  const order = unit.orders[0];
  if (order === undefined) return false;

  switch (order.kind) {
    case 'move': {
      // A plain move ignores everything. Used for repositioning out of a fight,
      // which is the one time a player genuinely does not want engagement.
      unit.state = 'moving';
      unit.targetId = null;
      if (
        advanceToward(world, unit, { x: order.x, z: order.z }, MOVE_ARRIVE_RANGE, dt, crowd)
      ) {
        unit.orders.shift();
        if (unit.orders.length === 0) unit.state = 'idle';
      }
      return true;
    }

    case 'attack': {
      const target = world.entities.get(order.targetId);
      if (target === undefined || !isTargetable(target) || target.health <= 0) {
        unit.orders.shift();
        return false;
      }
      unit.state = 'engaging';
      unit.targetId = target.id;
      if (closeOn(world, unit, target, dt, crowd)) fireAt(world, unit, target, dt);
      return true;
    }

    case 'attackMove': {
      unit.state = 'engaging';
      unit.advanceTo = { x: order.x, z: order.z };

      // Anything in reach outranks the march. This is the whole point of
      // attack-move: a plain move order walks a column straight past an enemy
      // without firing, which is never what the player meant.
      const target = chooseTarget(world, unit);
      if (target !== undefined) {
        unit.targetId = target.id;
        if (closeOn(world, unit, target, dt, crowd)) fireAt(world, unit, target, dt);
        return true;
      }

      unit.targetId = null;
      if (
        advanceToward(world, unit, { x: order.x, z: order.z }, MOVE_ARRIVE_RANGE, dt, crowd)
      ) {
        unit.orders.shift();
        unit.advanceTo = null;
        if (unit.orders.length === 0) unit.state = 'idle';
      }
      return true;
    }

    // Harvest orders are meaningless here. Drop rather than jam the queue.
    case 'harvest': {
      unit.orders.shift();
      return false;
    }
  }
};

/** Advance one combat unit by one fixed simulation step. */
export const updateCombatUnit = (
  world: World,
  unit: CombatUnit,
  dt: number,
  neighbours: readonly CombatUnit[] = [],
): void => {
  // Cooldown always runs, including while moving or idle. A unit that only
  // reloads when it has a target fires a free opening shot every engagement.
  if (unit.weapon.cooldownRemaining > 0) {
    unit.weapon.cooldownRemaining = Math.max(0, unit.weapon.cooldownRemaining - dt);
  }

  const crowd = separation(unit, neighbours);
  if (executeOrder(world, unit, dt, crowd)) return;

  // No orders: hold position but defend it.
  const target = chooseTarget(world, unit);
  if (target === undefined) {
    unit.targetId = null;
    unit.state = 'idle';
    return;
  }

  unit.targetId = target.id;

  // Standing units step forward to bring a target into reach, and back off if
  // something gets inside their minimum range, but will not chase across the
  // map. Holding ground is what a player expects when they said nothing.
  if (distance(unit.pos, target.pos) <= unit.acquireRange) {
    unit.state = 'engaging';
    if (closeOn(world, unit, target, dt, crowd)) fireAt(world, unit, target, dt);
  } else {
    unit.state = 'idle';
  }
};
