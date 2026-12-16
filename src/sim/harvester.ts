import {
  APPROACH,
  CREDITS_PER_ORE,
  HARVESTER,
  ORE_GRADES,
  MOVE_ARRIVE_RANGE,
} from './constants';
import { separation } from './avoidance';
import { advanceToward, findWorkableNode } from './navigation';
import { isPassableAt } from './heightfield';
import { findNearestRefinery, getEntity } from './queries';
import {
  isRefinery,
  isResourceNode,
  type Harvester,
  type ResourceNode,
  type World,
} from './types';
import {
  angleDelta,
  distance,
  heading,
  normalize,
  sub,
  type Vec2,
} from './vec2';

/**
 * Pick the cheapest reachable deposit, or go idle if none is workable.
 *
 * "Reachable" is doing real work here: a deposit ringed by cliff is invisible
 * to this, which is what stops a harvester driving at a ravine forever.
 */
const acquireNode = (world: World, harvester: Harvester): void => {
  const node = findWorkableNode(world, harvester);
  if (node === undefined) {
    harvester.targetNodeId = null;
    harvester.state = 'idle';
    return;
  }
  harvester.targetNodeId = node.id;
  harvester.state = 'seekNode';
};

/**
 * Where a given harvester should stand to work a deposit.
 *
 * A slot on a ring, picked by unit id so a fleet spreads around the ore instead
 * of converging on one coordinate. Deterministic, and stable for a given unit,
 * so a harvester returning to the same deposit goes back to the same side of it
 * rather than wandering around the circumference.
 */
/** A drop-off, as far as docking is concerned: a centre and a dock point. */
interface Depot {
  readonly pos: Vec2;
  readonly dock: Vec2;
}

/** Unit vector pointing out of a depot, from its centre through its dock. */
const dockOutward = (depot: Depot): Vec2 => {
  const dx = depot.dock.x - depot.pos.x;
  const dz = depot.dock.z - depot.pos.z;
  // Guard against a dock sitting exactly on the centre, which would otherwise
  // divide by zero and send the harvester to NaN.
  const length = Math.hypot(dx, dz) || 1;
  return { x: dx / length, z: dz / length };
};

/**
 * The heading that puts a harvester's back to the building.
 *
 * The renderer tips the hopper rearward to discharge, so the back has to face
 * the refinery or the load goes on the ground. Facing *outward* is what does
 * that: nose pointing away, tail at the dock.
 */
const dockFacing = (depot: Depot): number => heading(dockOutward(depot));

/**
 * The spot square in front of the bay that a harvester lines up on.
 *
 * Reached by driving straight to it over the apron, not by pathfinding. Routing
 * a flow field here was tried and cost every harvester its job: a point eleven
 * metres off a refinery often sits on another building or on ground the solver
 * cannot reach, so arrival never fired. Pathfinding brings the unit to within
 * `dockStandoff` of the dock; this last hop is a straight line across open
 * ground the player owns, and if anything blocks it the unit simply unloads
 * where it stands.
 */
const dockStaging = (depot: Depot): Vec2 => {
  const out = dockOutward(depot);
  return {
    x: depot.dock.x + out.x * APPROACH.dockStandoff,
    z: depot.dock.z + out.z * APPROACH.dockStandoff,
  };
};



const approachPoint = (node: ResourceNode, harvester: Harvester): Vec2 => {
  const slot = harvester.id % APPROACH.nodeSlots;
  const angle = (slot / APPROACH.nodeSlots) * Math.PI * 2;
  return {
    x: node.pos.x + Math.cos(angle) * APPROACH.nodeRingRadius,
    z: node.pos.z + Math.sin(angle) * APPROACH.nodeRingRadius,
  };
};

/** Pick the nearest friendly refinery, or stall if the player has none. */
const acquireRefinery = (world: World, harvester: Harvester): void => {
  const refinery = findNearestRefinery(world, harvester.pos, harvester.owner);
  if (refinery === undefined) {
    harvester.homeRefineryId = null;
    harvester.state = 'idle';
    return;
  }
  harvester.homeRefineryId = refinery.id;
  harvester.state = 'seekRefinery';
};

/**
 * Run the front of the order queue.
 *
 * @returns true if the order consumed this step, false if the automatic loop
 *   should also run. A move order takes the whole step; a harvest order only
 *   redirects the loop and then hands straight back to it.
 */
const executeOrder = (
  world: World,
  harvester: Harvester,
  dt: number,
  crowd: Vec2,
): boolean => {
  const order = harvester.orders[0];
  if (order === undefined) return false;

  switch (order.kind) {
    case 'move': {
      if (
        advanceToward(
          world,
          harvester,
          { x: order.x, z: order.z },
          MOVE_ARRIVE_RANGE,
          dt,
          crowd,
        )
      ) {
        harvester.orders.shift();
        // Falling out of the last move order hands the unit back to the
        // automatic loop, so a harvester told to reposition goes back to work
        // on its own rather than sitting there waiting to be told twice.
        if (harvester.orders.length === 0) harvester.state = 'idle';
      }
      return true;
    }

    case 'harvest': {
      const node = getEntity(world, order.nodeId);
      harvester.orders.shift();

      // Pointing at a node that is already stripped is not an error, it is a
      // stale click. Drop it and let the loop choose.
      if (node === undefined || !isResourceNode(node) || node.remaining <= 0) {
        return false;
      }

      harvester.targetNodeId = node.id;
      // Deliver what is already aboard before driving back out for more.
      harvester.state = harvester.carried >= harvester.capacity ? 'idle' : 'seekNode';
      return false;
    }

    // Harvesters are unarmed, which is deliberate: an economy that defends
    // itself removes the reason to build an army. An attack order is therefore
    // meaningless and gets dropped, while attack-move degrades to a plain move
    // so that selecting a mixed group and ordering it forward still sends the
    // harvesters somewhere sensible instead of jamming their queue.
    case 'attack': {
      harvester.orders.shift();
      return false;
    }

    case 'attackMove': {
      if (
        advanceToward(
          world,
          harvester,
          { x: order.x, z: order.z },
          MOVE_ARRIVE_RANGE,
          dt,
          crowd,
        )
      ) {
        harvester.orders.shift();
        if (harvester.orders.length === 0) harvester.state = 'idle';
      }
      return true;
    }
  }
};

/**
 * Advance one harvester by one fixed simulation step.
 *
 * @param neighbours Units that could crowd this one, built once per step by
 *   the caller. Passing it in keeps avoidance from rebuilding the list for
 *   every unit, which would be quadratic in allocations as well as distance
 *   checks.
 */
export const updateHarvester = (
  world: World,
  harvester: Harvester,
  dt: number,
  neighbours: readonly Harvester[] = [],
): void => {
  const crowd = separation(harvester, neighbours);

  if (executeOrder(world, harvester, dt, crowd)) return;

  switch (harvester.state) {
    case 'idle': {
      // A full harvester that went idle still owes its load to a refinery.
      if (harvester.carried > 0) acquireRefinery(world, harvester);
      else acquireNode(world, harvester);
      return;
    }

    case 'seekNode': {
      const node = getEntity(world, harvester.targetNodeId);
      // The node may have been drained by someone else while we drove over.
      if (node === undefined || !isResourceNode(node) || node.remaining <= 0) {
        acquireNode(world, harvester);
        return;
      }
      if (
        advanceToward(
          world,
          harvester,
          approachPoint(node, harvester),
          MOVE_ARRIVE_RANGE,
          dt,
          crowd,
          // Route by the deposit itself so the whole fleet shares one field.
          node.pos,
        )
      ) {
        harvester.state = 'harvesting';
      }
      return;
    }

    case 'harvesting': {
      const node = getEntity(world, harvester.targetNodeId);
      if (node === undefined || !isResourceNode(node) || node.remaining <= 0) {
        // Dry deposit. Top up at another one rather than driving home half
        // empty.
        //
        // The round trip costs the same whether the hopper is full or a tenth
        // full, so delivering a partial load is pure waste — and with ore now
        // laid out as patches of small deposits, a harvester runs a deposit dry
        // constantly. It used to head straight home each time, which on a rich
        // pocket of half the usual volume meant most trips carried almost
        // nothing.
        //
        // Falls back to delivering whatever it has when there is nothing left
        // to work, so a part-loaded harvester is never stranded holding ore it
        // cannot bank.
        if (harvester.carried >= harvester.capacity) {
          acquireRefinery(world, harvester);
          return;
        }
        const another = findWorkableNode(world, harvester);
        if (another !== undefined) {
          harvester.targetNodeId = another.id;
          harvester.state = 'seekNode';
          return;
        }
        if (harvester.carried > 0) acquireRefinery(world, harvester);
        else acquireNode(world, harvester);
        return;
      }

      // Face the deposit while working it.
      //
      // Harvesters park on a ring of eight slots around a deposit so a fleet
      // can share one patch, and they arrive pointing along whatever direction
      // the approach happened to end on — which left the scoop digging at thin
      // air off to one side. Turning to face the ore puts the boom where the
      // animation claims it is.
      //
      // Rotation only, never position, which is the same rule the dock pivot
      // follows: a unit that cannot be moved by this code cannot be stranded
      // by it.
      const toNode = angleDelta(
        harvester.rot,
        heading(sub(node.pos, harvester.pos)),
      );
      const swing = HARVESTER.turnRate * dt;
      harvester.rot +=
        Math.abs(toNode) > swing ? Math.sign(toNode) * swing : toNode;

      const room = harvester.capacity - harvester.carried;
      const drawn = Math.min(harvester.harvestRate * dt, room, node.remaining);
      harvester.carried += drawn;
      node.remaining -= drawn;
      // Bank what this ore is worth as it goes in, so a load mixed from a rich
      // pocket and a common one pays out correctly for both halves.
      harvester.cargoValue +=
        drawn * CREDITS_PER_ORE * ORE_GRADES[node.grade].value;

      if (harvester.carried >= harvester.capacity) {
        acquireRefinery(world, harvester);
      }
      return;
    }

    case 'seekRefinery': {
      const refinery = getEntity(world, harvester.homeRefineryId);
      if (refinery === undefined || !isRefinery(refinery)) {
        acquireRefinery(world, harvester);
        return;
      }
      // Unchanged from the original: pathfind to the dock, nose first.
      //
      // Three attempts at making the approach itself a reversing manoeuvre all
      // broke the harvest loop, which is the economy and therefore the game.
      // Routing to a marshalling point left harvesters unable to arrive at all;
      // pivoting wherever pathfinding dropped them backed them into the side of
      // the building; driving the last hop by hand let two phases fight over
      // the heading every tick and wedged them in place. Each version cost
      // every downstream test about income, production and army size.
      //
      // The squaring-up now happens in `reversing`, standing still at the dock,
      // where it cannot touch navigation. See the note there.
      if (
        advanceToward(
          world,
          harvester,
          refinery.dock,
          HARVESTER.dockAlign,
          dt,
          crowd,
        )
      ) {
        harvester.state = 'reversing';
      }
      return;
    }

    case 'reversing': {
      const refinery = getEntity(world, harvester.homeRefineryId);
      if (refinery === undefined || !isRefinery(refinery)) {
        acquireRefinery(world, harvester);
        return;
      }

      // Square up to the bay, standing still.
      //
      // The harvester has already pathfound to the dock nose first, exactly as
      // it always did. All that happens here is a turn on the spot until its
      // back faces the building, and only then does discharge begin — so the
      // tipping body empties into the refinery rather than onto the ground
      // behind it, which is what it used to do.
      //
      // Position is deliberately never touched in this state. Three earlier
      // attempts made the approach itself a reversing manoeuvre and each one
      // broke the harvest loop: harvesters that could not arrive, harvesters
      // reversed into the side of the building, harvesters wedged between two
      // phases arguing over the heading. A rotation that cannot move the unit
      // cannot strand it, and at this camera distance a vehicle squaring up at
      // the bay reads the same as one backing in from further out.
      const facing = dockFacing(refinery);
      const delta = angleDelta(harvester.rot, facing);
      const turn = HARVESTER.turnRate * dt;
      if (Math.abs(delta) > turn) {
        harvester.rot += Math.sign(delta) * turn;
        return;
      }
      harvester.rot = facing;
      harvester.state = 'unloading';
      return;
    }

    case 'unloading': {
      const refinery = getEntity(world, harvester.homeRefineryId);
      if (refinery === undefined || !isRefinery(refinery)) {
        acquireRefinery(world, harvester);
        return;
      }

      const moved = Math.min(harvester.unloadRate * dt, harvester.carried);
      // Pay out the banked value in proportion to how much of the load has
      // gone in, so interrupting a discharge pays for exactly what was
      // delivered and leaves the rest still aboard.
      const share = harvester.carried > 0 ? moved / harvester.carried : 0;
      const earned = harvester.cargoValue * share;
      harvester.carried -= moved;
      harvester.cargoValue = Math.max(0, harvester.cargoValue - earned);

      const player = world.players.get(harvester.owner);
      if (player !== undefined) {
        player.credits += earned;
        player.totalHarvested += moved;
      }

      // Square up to the bay over the first moment of the discharge, rather
      // than snapping. A harvester that arrived a degree or two off, or got
      // nudged by a neighbour queueing behind it, straightens out instead of
      // spending the whole dump askew.
      const square = angleDelta(harvester.rot, dockFacing(refinery));
      const allowed = HARVESTER.turnRate * dt;
      harvester.rot +=
        Math.abs(square) > allowed ? Math.sign(square) * allowed : square;

      if (harvester.carried <= 0) {
        harvester.carried = 0;
        acquireNode(world, harvester);
      }
      return;
    }
  }
};

/** Exported for the HUD and for debug overlays. */
export const harvesterLoadFraction = (harvester: Harvester): number =>
  harvester.capacity > 0 ? harvester.carried / harvester.capacity : 0;
