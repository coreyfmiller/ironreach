import { findBuildableNear, isPassableAt, type Heightfield } from './heightfield';
import { checkPlacement, placeStructure } from './structures';
import { cancelBuild, enqueueBuild } from './production';
import { beginResearch, cancelResearch } from './upgrades';
import { STRUCTURES } from './constants';
import {
  isCommandable,
  type Command,
  type EntityId,
  type Order,
  type World,
} from './types';

/**
 * The command pipeline.
 *
 * Input queues commands; the simulation drains them at a tick boundary and
 * turns them into orders on units. Nothing outside this file is allowed to
 * write an order, which is what keeps the sim deterministic and keeps the door
 * open for lockstep networking, replays and an AI that speaks the same language
 * as a human player.
 */

/** Queue a command for the next step. */
export const issueCommand = (world: World, command: Command): void => {
  world.pendingCommands.push(command);
};

/**
 * Spread a group around a destination instead of stacking it on one point.
 *
 * Ordering twelve units to a single coordinate and having all twelve fight for
 * that exact square metre is one of the uglier things about the older games.
 * A ring layout costs almost nothing and immediately reads as a squad moving
 * rather than a pile converging.
 *
 * Rings grow by circumference, so density stays roughly constant as the group
 * gets bigger.
 */
const formationOffset = (
  index: number,
  spacing: number,
): { x: number; z: number } => {
  if (index === 0) return { x: 0, z: 0 };

  // Walk outward: ring 1 holds 6 slots, ring 2 holds 12, and so on.
  let ring = 1;
  let firstSlotOfRing = 1;
  for (;;) {
    const slotsInRing = ring * 6;
    if (index < firstSlotOfRing + slotsInRing) break;
    firstSlotOfRing += slotsInRing;
    ring++;
  }

  const slotsInRing = ring * 6;
  const slot = index - firstSlotOfRing;
  const angle = (slot / slotsInRing) * Math.PI * 2;
  const radius = ring * spacing;

  return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
};

/**
 * Nudge a destination onto ground a unit can actually stand on.
 *
 * Players click cliffs. Rather than refusing the order, which reads as the game
 * ignoring you, take the nearest reachable ground to where they pointed.
 */
const reachableDestination = (
  terrain: Heightfield,
  x: number,
  z: number,
): { x: number; z: number } => {
  if (isPassableAt(terrain, x, z)) return { x, z };
  return findBuildableNear(terrain, x, z, Infinity);
};

const assignOrder = (
  world: World,
  unitId: EntityId,
  order: Order,
  queue: boolean,
): void => {
  const unit = world.entities.get(unitId);
  if (unit === undefined || !isCommandable(unit)) return;

  if (queue) {
    unit.orders.push(order);
    return;
  }

  // A fresh order replaces the queue and interrupts whatever the automatic
  // loop was doing, but a loaded harvester keeps its cargo: dumping ore on
  // the ground because the player asked the unit to reposition would be a
  // nasty surprise.
  unit.orders = [order];
  unit.state = 'idle';
  if (unit.kind === 'combat') unit.targetId = null;
};

/**
 * Apply every queued command, then clear the queue.
 *
 * Commands are applied in the order they were queued. A networked build would
 * sort by (tick, playerId, sequence) before this point so that every client
 * applies an identical stream.
 */
export const applyCommands = (world: World): void => {
  if (world.pendingCommands.length === 0) return;

  for (const command of world.pendingCommands) {
    switch (command.kind) {
      case 'move': {
        const spacing = 3.2;
        command.unitIds.forEach((unitId, index) => {
          const offset = formationOffset(index, spacing);
          const spot = reachableDestination(
            world.terrain,
            command.x + offset.x,
            command.z + offset.z,
          );
          assignOrder(
            world,
            unitId,
            { kind: 'move', x: spot.x, z: spot.z },
            command.queue,
          );
        });
        break;
      }

      case 'harvest': {
        for (const unitId of command.unitIds) {
          assignOrder(
            world,
            unitId,
            { kind: 'harvest', nodeId: command.nodeId },
            command.queue,
          );
        }
        break;
      }

      case 'stop': {
        for (const unitId of command.unitIds) {
          const unit = world.entities.get(unitId);
          if (unit === undefined || !isCommandable(unit)) continue;
          unit.orders = [];
          unit.state = 'idle';
          if (unit.kind === 'combat') {
            unit.targetId = null;
            unit.advanceTo = null;
          }
        }
        break;
      }

      case 'attack': {
        for (const unitId of command.unitIds) {
          assignOrder(
            world,
            unitId,
            { kind: 'attack', targetId: command.targetId },
            command.queue,
          );
        }
        break;
      }

      case 'attackMove': {
        const spacing = 3.2;
        command.unitIds.forEach((unitId, index) => {
          const offset = formationOffset(index, spacing);
          const spot = reachableDestination(
            world.terrain,
            command.x + offset.x,
            command.z + offset.z,
          );
          assignOrder(
            world,
            unitId,
            { kind: 'attackMove', x: spot.x, z: spot.z },
            command.queue,
          );
        });
        break;
      }

      case 'produce': {
        enqueueBuild(world, command.buildingId, command.item);
        break;
      }

      case 'cancelProduction': {
        cancelBuild(world, command.buildingId, command.item);
        break;
      }

      case 'research': {
        beginResearch(world, command.owner, command.upgrade);
        break;
      }

      case 'cancelResearch': {
        cancelResearch(world, command.owner);
        break;
      }

      case 'setRally': {
        // Factories and refineries both have a rally point; only the factory
        // actually produces, but a refinery still directs its free harvester.
        const building = world.entities.get(command.buildingId);
        if (
          building === undefined ||
          (building.kind !== 'factory' && building.kind !== 'refinery')
        ) {
          break;
        }
        const spot = reachableDestination(world.terrain, command.x, command.z);
        building.rally = { x: spot.x, z: spot.z };
        break;
      }

      case 'build': {
        // Validity is re-checked here rather than trusted from the click. The
        // world has moved on by a tick, credits may have been spent elsewhere,
        // and in a networked build the sender is not to be believed anyway.
        const at = { x: command.x, z: command.z };
        if (checkPlacement(world, command.owner, command.what, at) !== 'ok') break;

        const player = world.players.get(command.owner);
        if (player === undefined) break;
        player.credits -= STRUCTURES[command.what].cost;
        placeStructure(world, command.what, command.owner, at);
        break;
      }


    }
  }

  world.pendingCommands.length = 0;
};
