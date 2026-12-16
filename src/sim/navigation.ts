import { blendSeparation } from './avoidance';
import { SEPARATION } from './constants';
import {
  createFlowField,
  sampleFlow,
  travelCost,
  type FlowField,
} from './flowfield';
import {
  cellIndex,
  columnAt,
  isPassableAt,
  rowAt,
  sampleGradient,
} from './heightfield';
import {
  findNearestActiveNode,
  findNearestRefinery,
  resourceNodes,
} from './queries';
import type { Harvester, ResourceNode, World } from './types';
import { distance, heading, normalize, sub, type Vec2 } from './vec2';

/**
 * Movement over terrain.
 *
 * Everything that walks the ground goes through here, so unit types stay free
 * of routing logic and there is exactly one place to change when movement
 * needs to improve.
 */

/** Anything that moves across the ground. */
export interface Mover {
  pos: Vec2;
  rot: number;
  readonly speed: number;
}

/**
 * How much a gradient slows a unit. At 1.1 a 17-degree hillside costs about a
 * quarter of top speed, which is enough that taking the long way round the
 * bottom is sometimes genuinely faster. Terrain you can feel through the
 * controls, rather than terrain you only see.
 */
const SLOPE_SPEED_PENALTY = 1.1;

/**
 * Within this many cells of the destination, steer straight at it.
 *
 * A flow field resolves to a cell, so following it the whole way would park
 * units on cell centres and make docking imprecise. The field solves the
 * interesting part, which is the route; the last few metres are a straight line.
 */
const DIRECT_STEER_CELLS = 2.5;

/**
 * Flow field for a destination, computed once and reused.
 *
 * Terrain is static, so a field stays valid for the life of the map. Keying on
 * the destination cell means every harvester heading to the same refinery
 * shares one field, which is the entire point of the technique.
 */
export const flowFieldTo = (world: World, x: number, z: number): FlowField => {
  const key = cellIndex(
    world.terrain,
    columnAt(world.terrain, x),
    rowAt(world.terrain, z),
  );

  const cached = world.flowCache.get(key);
  if (cached !== undefined) return cached;

  const field = createFlowField(world.terrain, x, z);
  world.flowCache.set(key, field);
  return field;
};

/**
 * Choose the best ore deposit for a harvester to work.
 *
 * Deliberately not "the closest one". Straight-line distance is a lie on
 * terrain with cliffs: it happily picks a deposit forty metres away across a
 * ravine over one sixty metres away along a pass, and it cannot see that a
 * deposit is cut off from the base entirely. A harvester sent to an unreachable
 * deposit drives to the edge of the gap and stalls there forever, and because
 * the automatic loop keeps re-choosing the same nearest deposit, it never
 * recovers. One such pocket silently kills a player's whole economy.
 *
 * Scoring against the flow field to the refinery fixes both problems at once.
 * Unreachable deposits score Infinity and drop out, and what is left is ranked
 * by genuine travel cost, which is also exactly the thing a harvester wants to
 * minimise: round-trip time. The field is already cached because harvesters
 * path to the refinery anyway, so this costs one array lookup per deposit.
 */
export const findWorkableNode = (
  world: World,
  harvester: Harvester,
): ResourceNode | undefined => {
  const candidates = resourceNodes(world).filter((node) => node.remaining > 0);
  if (candidates.length === 0) return undefined;

  const refinery = findNearestRefinery(world, harvester.pos, harvester.owner);
  if (refinery === undefined) {
    return findNearestActiveNode(world, harvester.pos);
  }

  const flow = flowFieldTo(world, refinery.dock.x, refinery.dock.z);

  let best: ResourceNode | undefined;
  let bestCost = Infinity;
  for (const node of candidates) {
    const cost = travelCost(flow, world.terrain, node.pos.x, node.pos.z);
    if (!Number.isFinite(cost)) continue;
    // Ties break on the lower id, to stay deterministic.
    if (cost < bestCost || (cost === bestCost && best !== undefined && node.id < best.id)) {
      bestCost = cost;
      best = node;
    }
  }

  return best;
};

/**
 * Advance one mover toward a target for one step.
 *
 * @returns true once the mover is within `arriveRange` of the target.
 */
/**
 * @param routeVia Destination used for routing, when it differs from where the
 *   unit should finally stop. Units working a ring of slots around a deposit
 *   all share the deposit's field rather than solving one field per slot:
 *   eight slots across eleven deposits is eighty-eight solves instead of
 *   eleven, which measurably stalls the simulation for no benefit, since the
 *   last few metres are steered directly anyway.
 */
export const advanceToward = (
  world: World,
  mover: Mover,
  target: Vec2,
  arriveRange: number,
  dt: number,
  crowd?: Vec2,
  routeVia?: Vec2,
): boolean => {
  const gap = distance(mover.pos, target);
  if (gap <= arriveRange) return true;

  const terrain = world.terrain;

  // Climbing costs speed, so a detour around a hill can beat going over it.
  const gradient = sampleGradient(terrain, mover.pos.x, mover.pos.z);
  const speed = mover.speed / (1 + gradient * SLOPE_SPEED_PENALTY);
  const stride = speed * dt;
  const remaining = gap - arriveRange;

  const directTo = normalize(sub(target, mover.pos));

  if (remaining <= stride) {
    // Snap exactly onto the arrival ring rather than creeping toward it. The
    // creeping version does not terminate: the last approach lands a few ULPs
    // outside the ring and the next stride rounds to zero.
    //
    // Guarded on passability, because this writes a position directly and
    // would otherwise be the one way a unit can teleport into a cliff.
    const landing = {
      x: target.x - directTo.x * arriveRange,
      z: target.z - directTo.z * arriveRange,
    };
    if (isPassableAt(terrain, landing.x, landing.z)) {
      mover.rot = heading(directTo);
      mover.pos = landing;
      return true;
    }
  }

  // Close in, or no route available, means steer straight.
  let direction = directTo;
  if (remaining > terrain.cellSize * DIRECT_STEER_CELLS) {
    const via = routeVia ?? target;
    const flow = flowFieldTo(world, via.x, via.z);
    const routed = sampleFlow(flow, terrain, mover.pos.x, mover.pos.z);
    if (routed.x !== 0 || routed.z !== 0) direction = routed;
  }

  // Crowd pressure bends the route without overriding it, and yields entirely
  // as the unit closes on its goal.
  //
  // Without that fade, separation and arrival fight and separation wins. A
  // deposit has a 3 m harvest range while units try to hold 3.4 m apart, so a
  // crowd pushes its own members out of range faster than they can close in and
  // the whole fleet orbits forever, carrying nothing. It presents as units
  // mulishly refusing a legal order, which is maddening to debug and is one of
  // the real reasons old RTS units feel broken. Arrival takes priority.
  if (crowd !== undefined) {
    const fade = Math.min(remaining / (arriveRange * 2.5), 1);
    if (fade > 0.01) {
      direction = blendSeparation(direction, crowd, SEPARATION.strength * fade);
    }
  }

  mover.rot = heading(direction);
  mover.pos = slideInto(
    world,
    mover.pos,
    direction.x * stride,
    direction.z * stride,
  );
  return false;
};

/**
 * Apply a step, refusing to enter impassable ground.
 *
 * The flow field already routes around cliffs, but bilinear filtering blends
 * directions near a boundary and can nudge a unit over the edge. Rather than
 * stopping dead, which reads as a unit stuck on nothing, drop whichever axis is
 * blocked and keep the other. The unit slides along the cliff instead of
 * jamming against it.
 */
const slideInto = (
  world: World,
  from: Vec2,
  dx: number,
  dz: number,
): Vec2 => {
  const terrain = world.terrain;

  if (isPassableAt(terrain, from.x + dx, from.z + dz)) {
    return { x: from.x + dx, z: from.z + dz };
  }
  if (isPassableAt(terrain, from.x + dx, from.z)) {
    return { x: from.x + dx, z: from.z };
  }
  if (isPassableAt(terrain, from.x, from.z + dz)) {
    return { x: from.x, z: from.z + dz };
  }
  return from;
};
