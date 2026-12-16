import {
  UPGRADES,
  UPGRADE_EFFECT,
  type Placeable,
  type Upgrade,
} from './constants';
import { isStructure, type PlayerId, type World } from './types';

/**
 * Research.
 *
 * ## What this adds to the game
 *
 * Before this, a player's credits had exactly one destination after the
 * opening: more units. Every mid-game decision was therefore the same decision,
 * and an army was worth precisely its replacement cost — which makes retreating
 * irrational, because a damaged tank you pull out is worth no more than the
 * fresh one you would otherwise build.
 *
 * Upgrades change that arithmetic. A force standing behind two completed
 * upgrades is worth more than the sum of its build costs, so withdrawing it is
 * now a sensible thing to do, and the Tech Center stops being a 2,200 credit
 * key that unlocks one unit and then idles.
 *
 * ## Why the effects are read rather than written
 *
 * Research applies to units already in the field. The multipliers are looked up
 * at the point of use — when damage is dealt, when range is checked — instead of
 * being baked into each unit as it spawns. Retrofitting would mean walking the
 * entity list and mutating stats, which is more code and silently wrong for
 * anything holding the old numbers.
 *
 * The cost is one map lookup per shot, against a `Set` of at most three
 * entries. That is nothing next to the pathfinding in the same tick.
 */

export type ResearchRejection =
  | 'ok'
  | 'alreadyResearched'
  | 'alreadyBusy'
  | 'missingTech'
  | 'cannotAfford';

/** Structures this upgrade needs standing and finished. */
export const researchRequirementsFor = (
  upgrade: Upgrade,
): readonly Placeable[] => UPGRADES[upgrade].requires;

/** Which of an upgrade's requirements the player does not yet have. */
export const missingResearchRequirements = (
  world: World,
  owner: PlayerId,
  upgrade: Upgrade,
): Placeable[] => {
  const missing: Placeable[] = [];
  for (const required of researchRequirementsFor(upgrade)) {
    const have = [...world.entities.values()].some(
      (entity) =>
        isStructure(entity) &&
        entity.owner === owner &&
        entity.kind === required &&
        entity.construction === null,
    );
    if (!have) missing.push(required);
  }
  return missing;
};

/**
 * Begin researching an upgrade.
 *
 * One at a time per player, deliberately. Letting all three run at once would
 * turn a bank into a shopping list rather than a choice, and the whole point is
 * that taking plating now means not taking shells now.
 */
export const beginResearch = (
  world: World,
  owner: PlayerId,
  upgrade: Upgrade,
): ResearchRejection => {
  const player = world.players.get(owner);
  if (player === undefined) return 'missingTech';
  if (player.upgrades.has(upgrade)) return 'alreadyResearched';
  if (player.research !== null) return 'alreadyBusy';
  if (missingResearchRequirements(world, owner, upgrade).length > 0) {
    return 'missingTech';
  }

  const spec = UPGRADES[upgrade];
  if (player.credits < spec.cost) return 'cannotAfford';

  // Charged up front, matching how production works. Cancelling refunds in
  // full, so the cost is legible rather than partially sunk.
  player.credits -= spec.cost;
  player.research = {
    upgrade,
    remaining: spec.researchSeconds,
    totalSeconds: spec.researchSeconds,
  };
  return 'ok';
};

/** Abandon the current research and refund it. */
export const cancelResearch = (world: World, owner: PlayerId): void => {
  const player = world.players.get(owner);
  if (player === undefined || player.research === null) return;
  player.credits += UPGRADES[player.research.upgrade].cost;
  player.research = null;
};

/**
 * Advance research by one tick.
 *
 * Needs a standing Tech Center throughout, not merely at the start. Losing the
 * building mid-research stalls it rather than cancelling it, so a raid costs the
 * player time instead of their whole investment — a total loss there would be
 * far too swingy for something that takes forty seconds.
 */
export const updateResearch = (
  world: World,
  owner: PlayerId,
  dt: number,
): void => {
  const player = world.players.get(owner);
  if (player === undefined || player.research === null) return;
  if (missingResearchRequirements(world, owner, player.research.upgrade).length > 0) {
    return;
  }

  player.research.remaining -= dt;
  if (player.research.remaining <= 0) {
    player.upgrades.add(player.research.upgrade);
    player.research = null;
  }
};

/** Fraction complete, or null when nothing is being researched. */
export const researchProgress = (
  world: World,
  owner: PlayerId,
): number | null => {
  const research = world.players.get(owner)?.research;
  if (research === undefined || research === null) return null;
  return 1 - research.remaining / research.totalSeconds;
};

const has = (world: World, owner: PlayerId, upgrade: Upgrade): boolean =>
  world.players.get(owner)?.upgrades.has(upgrade) ?? false;

/** Outgoing damage multiplier for a player's units. */
export const damageMultiplier = (world: World, owner: PlayerId): number =>
  has(world, owner, 'shells') ? UPGRADE_EFFECT.shellsDamageDealt : 1;

/** Incoming damage multiplier for a player's units and buildings. */
export const damageTakenMultiplier = (world: World, owner: PlayerId): number =>
  has(world, owner, 'plating') ? UPGRADE_EFFECT.platingDamageTaken : 1;

/** Weapon range and vision multiplier for a player's units. */
export const rangeMultiplier = (world: World, owner: PlayerId): number =>
  has(world, owner, 'optics') ? UPGRADE_EFFECT.opticsRange : 1;
