import { issueCommand } from './commands';
import {
  BUILD_RADIUS,
  PRODUCTION,
  STRUCTURES,
  TICK_RATE,
  VICTORY,
  type Placeable,
} from './constants';
import { powerFor } from './power';
import { checkPlacement } from './structures';
import { bestProducerFor, enqueueBuild } from './production';
import { refineries } from './queries';
import type { UnitType } from './constants';
import {
  isCombat,
  isFactory,
  isHq,
  type CombatUnit,
  type PlayerId,
  type World,
} from './types';
import type { Vec2 } from './vec2';
import { distance } from './vec2';

/**
 * A scripted opponent.
 *
 * Deliberately not clever. It issues the same commands a human does, through
 * the same queue, which is the payoff for routing player input through commands
 * in the first place: there is no separate AI code path to keep in sync, and
 * anything the AI can do a player could have done.
 *
 * The design goal is pressure, not skill. An opponent that plays well is not
 * what an early build needs; an opponent that eventually turns up at your base
 * with tanks is, because it is the only thing that makes any of the economy
 * decisions matter.
 */

export interface AiState {
  readonly player: PlayerId;
  /** Tanks held back before committing to an attack. */
  massTarget: number;
  /** Ticks until the next decision. Thinking every frame is wasted work. */
  cooldown: number;
  waveNumber: number;
}

export const createAi = (player: PlayerId): AiState => ({
  player,
  massTarget: 4,
  cooldown: 0,
  waveNumber: 0,
});

/** Decisions happen a few times a second, not every tick. */
const THINK_INTERVAL_TICKS = TICK_RATE * 2;

/**
 * Economy first, then army.
 *
 * Keeps a floor of harvesters so its income does not stall, then spends the
 * surplus on tanks. Holding a reserve before attacking matters more than the
 * exact numbers: trickling single tanks into a defended base feeds the player
 * kills and teaches them nothing.
 */
const MIN_HARVESTERS = 4;

export const updateAi = (world: World, ai: AiState): void => {
  const player = world.players.get(ai.player);
  if (player === undefined || player.defeated) return;

  if (ai.cooldown > 0) {
    ai.cooldown--;
    return;
  }
  ai.cooldown = THINK_INTERVAL_TICKS;

  const own = [...world.entities.values()].filter((e) => e.owner === ai.player);
  const harvesterCount = own.filter((e) => e.kind === 'harvester').length;
  const army = own.filter(isCombat);

  const hq = own.find(isHq);
  if (hq === undefined) return;

  /** Does this player have a finished structure of a given kind? */
  const has = (kind: Placeable): boolean =>
    own.some((e) => e.kind === kind && e.construction === null);
  /** Is one already going up? Stops the AI queueing four power plants at once. */
  const building = (kind: Placeable): boolean =>
    own.some((e) => e.kind === kind && e.construction !== null);

  // --- build order -------------------------------------------------------
  // The opponent climbs the same tree the player does, in the order that
  // actually works. Power first because nothing else is legal without it, then
  // a factory because an army is the only thing that wins, then a refinery to
  // pay for it. Anything that is already under construction is skipped, or it
  // would queue four of everything the moment it could afford them.
  const grid = powerFor(world, ai.player);

  if (!has('power') && !building('power')) {
    buildNear(world, ai.player, 'power', hq.pos);
    return;
  }

  // Barracks before Factory. It is 500 against 1,800 and it means the opponent
  // has bodies on the ground during the stretch where it is still saving for
  // vehicles — which is also the stretch where a player rushing early would
  // otherwise meet nothing at all.
  if (!has('barracks') && !building('barracks')) {
    buildNear(world, ai.player, 'barracks', hq.pos);
    return;
  }

  if (!has('factory') && !building('factory')) {
    buildNear(world, ai.player, 'factory', hq.pos);
    return;
  }

  // --- keep the lights on ----------------------------------------------
  // Checked before further expansion, because a brownout slows every build in
  // the base and silences every turret. An opponent that lets its grid sag
  // stops being a threat for reasons the player never sees.
  if ((grid.brownout || grid.supply - grid.demand < 30) && !building('power')) {
    buildNear(world, ai.player, 'power', hq.pos);
  }

  // A refinery shortens every haul from the nearest ore field, so it pays for
  // itself. Taken after the factory rather than before, because an opponent
  // with a perfect economy and no army is not an opponent.
  if (!has('refinery') && !building('refinery') && player.credits > 1800) {
    buildNear(world, ai.player, 'refinery', hq.pos);
  }

  const base = own.find(isFactory);
  if (base === undefined || base.construction !== null) return;

  // --- tech ------------------------------------------------------------
  // Artillery is gated behind a Tech Center, so the opponent makes the same
  // investment a player does. Without this it would simply never field the
  // siege half of its army mix, and the player would never have to solve it.
  const hasTech = has('techCenter');
  if (!hasTech && !building('techCenter') && player.credits > STRUCTURES.techCenter.cost + 800) {
    buildNear(world, ai.player, 'techCenter', hq.pos);
  }

  // --- production -----------------------------------------------------
  const queuedHarvesters = base.queue.filter((i) => i.kind === 'harvester').length;
  const wantsEconomy = harvesterCount + queuedHarvesters < MIN_HARVESTERS;

  if (wantsEconomy) {
    enqueueBuild(world, base.id, 'harvester');
  } else if (world.tick > VICTORY.aiGraceSeconds * TICK_RATE) {
    // Grace period before the first army, so the player gets an opening to
    // build an economy rather than being rushed on a map they cannot read yet.
    // Skip anything the tech tree has not unlocked yet, so a blocked artillery
    // order does not stall the whole queue behind it.
    const wanted = nextUnit(ai, army);
    const affordable =
      wanted === 'artillery' && !hasTech ? 'tank' : wanted;
    // Infantry come out of the Barracks, not the Factory. Routed through the
    // same dispatcher the player's HUD uses, so both obey one rule about which
    // building trains what.
    const line = bestProducerFor(world, ai.player, affordable);
    if (line !== null) enqueueBuild(world, line, affordable);
  }

  // Spend a surplus on more economy rather than sitting on credits.
  if (player.credits > PRODUCTION.harvesterCost * 3 && harvesterCount < 10) {
    enqueueBuild(world, base.id, 'harvester');
  }

  // --- aggression -----------------------------------------------------
  const idle = army.filter((unit) => unit.orders.length === 0);

  if (idle.length >= ai.massTarget) {
    const objective = playerObjective(world, ai.player);
    if (objective !== null) {
      issueCommand(world, {
        kind: 'attackMove',
        unitIds: idle.map((u) => u.id).sort((a, b) => a - b),
        x: objective.x,
        z: objective.z,
        queue: false,
      });
      ai.waveNumber++;
      // Each wave is larger than the last, so the pressure ramps instead of
      // arriving at one fixed size the player solves once and forgets.
      ai.massTarget = Math.min(4 + ai.waveNumber * 2, 14);
    }
  }

  // --- defence --------------------------------------------------------
  // Anything sitting at home turns to face a nearby intruder on its own via
  // the tank's idle behaviour, so this only handles tanks that wandered.
  for (const unit of army) {
    if (unit.orders.length > 0) continue;
    if (distance(unit.pos, base.pos) > 60) {
      issueCommand(world, {
        kind: 'attackMove',
        unitIds: [unit.id],
        x: base.pos.x,
        z: base.pos.z,
        queue: false,
      });
    }
  }
};

/**
 * Choose the next unit to build, aiming at a fixed army composition.
 *
 * Deliberately a ratio rather than a counter-pick. An opponent that reads the
 * player's army and builds the answer to it is unbeatable for the wrong reason,
 * and this early it would mostly be read as the game cheating. A mixed force
 * instead guarantees the player meets all three unit types and has to solve
 * each of them, which is the point of having a triangle at all.
 *
 * Roughly two tanks to one scout to one artillery: a line that holds, something
 * fast to punish artillery, and something to break a defended position.
 */
const TARGET_MIX: ReadonlyArray<{ type: UnitType; share: number }> = [
  // Infantry are the largest share by count and the smallest by credits: at 160
  // each, a third of the army costs under a tenth of it. That is what an
  // infantry screen is for — cheap bodies in front of the expensive things.
  { type: 'rifleman', share: 0.34, },
  { type: 'tank', share: 0.33 },
  { type: 'scout', share: 0.16 },
  { type: 'artillery', share: 0.17 },
];

const nextUnit = (ai: AiState, army: readonly CombatUnit[]): UnitType => {
  const total = army.length + 1;
  let worstType: UnitType = 'tank';
  let worstDeficit = -Infinity;

  for (const { type, share } of TARGET_MIX) {
    const have = army.filter((u) => u.unitType === type).length;
    const deficit = share - have / total;
    if (deficit > worstDeficit) {
      worstDeficit = deficit;
      worstType = type;
    }
  }

  void ai;
  return worstType;
};

/**
 * Find somewhere legal near a point and queue a building there.
 *
 * Searches outward in rings and stops at the first spot the placement rules
 * accept, which means the opponent obeys exactly the same constraints the
 * player does — build radius, slope, clearance, prerequisites and cost. It
 * cannot cheat by placing somewhere illegal, because it goes through
 * `checkPlacement` like everything else.
 */
const buildNear = (
  world: World,
  owner: PlayerId,
  what: Placeable,
  near: Vec2,
): boolean => {
  for (let radius = 12; radius < BUILD_RADIUS; radius += 4) {
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      const at = {
        x: near.x + Math.cos(angle) * radius,
        z: near.z + Math.sin(angle) * radius,
      };
      if (checkPlacement(world, owner, what, at) === 'ok') {
        issueCommand(world, { kind: 'build', owner, what, x: at.x, z: at.z });
        return true;
      }
    }
  }
  return false;
};

/** Where to send a wave: the enemy's production, which is what ends the game. */
const playerObjective = (
  world: World,
  self: PlayerId,
): { x: number; z: number } | null => {
  // Aim at the HQ: it is the loss condition, and anything defending it is on
  // the way there anyway.
  const target = [...world.entities.values()].find(
    (e) => e.kind === 'hq' && e.owner !== self && e.owner !== 0,
  );
  return target === undefined ? null : { x: target.pos.x, z: target.pos.z };
};

/** Tanks the AI currently has in the field, for HUD and tests. */
export const aiArmySize = (world: World, ai: AiState): number =>
  [...world.entities.values()].filter(
    (e): e is CombatUnit => isCombat(e) && e.owner === ai.player,
  ).length;
