import { createAi, updateAi } from './ai';
import { removeDestroyed } from './combat';
import { applyCommands } from './commands';
import type { UnitType } from './constants';
import { createFlowField, findReachableNear } from './flowfield';
import { refineries } from './queries';
import {
  HARVESTER,
  ORE,
  ORE_GRADES,
  REFINERY,
  RESOURCE_NODE,
  RICH_ORE_SHARE,
  STARTING_CREDITS,
  UNITS,
  VISION,
  TANK,
  TICK_SECONDS,
  type OreGrade,
} from './constants';
import { updateHarvester } from './harvester';
import { updateCombatUnit } from './combatUnit';
import { createHeightfield, findBuildableNear } from './heightfield';
import { updateProduction } from './production';
import { createVisionGrid, updateVision } from './vision';
import { updateResearch } from './upgrades';
import { placeStructure, updateConstruction, updateTurret } from './structures';
import { mulberry32 } from './rng';
import {
  isHarvester,
  isFactory,
  isProducer,
  isRefinery,
  isStructure,
  isTurret,
  isCombat,
  type Buildable,
  type Harvester,
  type Player,
  type PlayerId,
  type Refinery,
  type Factory,
  type Producer,
  type ResourceNode,
  type Structure,
  type Turret,
  type CombatUnit,
  type World,
} from './types';
import { add, vec2, type Vec2 } from './vec2';

/**
 * @param seed Map seed. The same seed always produces the same terrain, on
 *   every machine, which keeps tests meaningful and leaves room for lockstep.
 */
export const createWorld = (seed = 1): World => ({
  tick: 0,
  entities: new Map(),
  players: new Map(),
  nextId: 1,
  terrain: createHeightfield(seed),
  flowCache: new Map(),
  pendingCommands: [],
  localPlayer: 1,
  ai: null,
  outcome: 'playing',
  events: [],
  vision: new Map(),
});

export const addPlayer = (world: World, id: PlayerId, credits = 0): Player => {
  const player: Player = {
    id,
    credits,
    totalHarvested: 0,
    defeated: false,
    upgrades: new Set(),
    research: null,
  };
  world.players.set(id, player);
  world.vision.set(id, createVisionGrid());
  return player;
};

export const spawnCombatUnit = (
  world: World,
  unitType: UnitType,
  owner: PlayerId,
  pos: Vec2,
): CombatUnit => {
  const spec = UNITS[unitType];
  const unit: CombatUnit = {
    kind: 'combat',
    unitType,
    id: world.nextId++,
    owner,
    pos: { ...pos },
    rot: 0,
    health: spec.maxHealth,
    maxHealth: spec.maxHealth,
    armour: spec.armour,
    state: 'idle',
    orders: [],
    weapon: {
      damage: spec.damage,
      range: spec.range,
      minRange: spec.minRange,
      cooldownSeconds: spec.cooldownSeconds,
      cooldownRemaining: 0,
    },
    targetId: null,
    advanceTo: null,
    speed: spec.speed,
    acquireRange: spec.acquireRange,
  };
  world.entities.set(unit.id, unit);
  return unit;
};

/** Kept as a convenience for the many callers that want the line unit. */
export const spawnTank = (world: World, owner: PlayerId, pos: Vec2): CombatUnit =>
  spawnCombatUnit(world, 'tank', owner, pos);

/** Build whatever a production queue finished. */
export const spawnUnit = (
  world: World,
  kind: Buildable,
  owner: PlayerId,
  pos: Vec2,
): void => {
  if (kind === 'harvester') spawnHarvester(world, owner, pos);
  else spawnCombatUnit(world, kind, owner, pos);
};

export const spawnHarvester = (
  world: World,
  owner: PlayerId,
  pos: Vec2,
): Harvester => {
  const harvester: Harvester = {
    kind: 'harvester',
    id: world.nextId++,
    owner,
    pos: { ...pos },
    rot: 0,
    health: HARVESTER.maxHealth,
    maxHealth: HARVESTER.maxHealth,
    // Soft on purpose. An economy that shrugs off a raid removes the reason to
    // defend it, and gives scouts nothing worth doing.
    armour: 'light',
    state: 'idle',
    orders: [],
    targetNodeId: null,
    homeRefineryId: null,
    cargoValue: 0,
    carried: 0,
    capacity: HARVESTER.capacity,
    harvestRate: HARVESTER.harvestRate,
    unloadRate: HARVESTER.unloadRate,
    speed: HARVESTER.speed,
  };
  world.entities.set(harvester.id, harvester);
  return harvester;
};

export const spawnRefinery = (
  world: World,
  owner: PlayerId,
  pos: Vec2,
): Refinery => {
  const refinery: Refinery = {
    kind: 'refinery',
    id: world.nextId++,
    owner,
    pos: { ...pos },
    rot: 0,
    health: REFINERY.maxHealth,
    maxHealth: REFINERY.maxHealth,
    armour: 'structure',
    dock: add(pos, REFINERY.dockOffset),
    queue: [],
    // Default rally sits clear of the dock, so fresh units do not spawn into
    // the queue of harvesters waiting to unload.
    rally: add(pos, { x: REFINERY.halfExtent + 4, z: REFINERY.dockOffset.z }),
    // Starting bases are already standing.
    construction: null,
  };
  world.entities.set(refinery.id, refinery);
  return refinery;
};

export const spawnResourceNode = (
  world: World,
  pos: Vec2,
  amount: number = RESOURCE_NODE.capacity,
  grade: OreGrade = 'common',
): ResourceNode => {
  // A rich pocket holds less. Being worth more per unit *and* lasting as long
  // would make it simply the best place to mine; running dry fast is what turns
  // it into somewhere you contest and then leave.
  const scaled = amount * ORE_GRADES[grade].capacityScale;
  const node: ResourceNode = {
    kind: 'resourceNode',
    id: world.nextId++,
    // Player 0 is reserved for unowned world entities.
    owner: 0,
    pos: { ...pos },
    rot: 0,
    health: 1,
    maxHealth: 1,
    armour: 'structure',
    grade,
    remaining: scaled,
    // Capacity is what this deposit started with, not a global constant.
    // Deposits vary in size now, and the HUD's ore bar plus every ore
    // conservation check read this as the baseline.
    capacity: scaled,
  };
  world.entities.set(node.id, node);
  return node;
};

/** Advance the simulation by exactly one fixed step. */
export const step = (world: World): void => {
  // Last step's events are stale the moment this one begins. Anything that
  // wanted them has had a frame to read them.
  world.events.length = 0;

  // Player intent lands first, so every unit sees the same world for this tick
  // regardless of when during the previous frame the click actually happened.
  applyCommands(world);

  if (world.ai !== null) updateAi(world, world.ai);

  // Built once per step and shared by every unit's avoidance check.
  const harvesterUnits: Harvester[] = [];
  const combatUnits: CombatUnit[] = [];
  const producers: Producer[] = [];
  const turrets: Turret[] = [];
  const inert: Structure[] = [];
  for (const entity of world.entities.values()) {
    if (isHarvester(entity)) harvesterUnits.push(entity);
    else if (isCombat(entity)) combatUnits.push(entity);
    // Anything with a queue, not just factories.
    //
    // This read `isFactory`, so a Barracks fell through to `inert`: it finished
    // building, accepted orders, filled its queue to the cap, and then never
    // advanced it, because nothing ever called `updateProduction` on it. The
    // symptom was an opponent that built a Barracks, queued five riflemen, and
    // then sat on a growing pile of credits with a one-tank army forever.
    else if (isProducer(entity)) producers.push(entity);
    else if (isTurret(entity)) turrets.push(entity);
    else if (isStructure(entity)) inert.push(entity);
  }

  // HQs, power plants, refineries and tech centres have no behaviour beyond
  // going up — except that a finished refinery delivers a free harvester.
  for (const structure of inert) {
    const wasBuilding = structure.construction !== null;
    updateConstruction(structure, TICK_SECONDS);

    if (wasBuilding && structure.construction === null) {
      /**
       * A Refinery arrives with a Harvester.
       *
       * Lifted directly from Command & Conquer, where "each Refinery comes with
       * a Harvester, which will automatically begin harvesting any nearby
       * Tiberium". It is a neat piece of design: expanding your drop-off network
       * and expanding your harvester fleet become the same purchase, so a
       * refinery is never a building you regret, and the opening cannot
       * deadlock on having ore you have no way to carry.
       */
      if (structure.kind === 'refinery') {
        const spot = findBuildableNear(
          world.terrain,
          structure.rally.x,
          structure.rally.z,
          Infinity,
        );
        spawnHarvester(world, structure.owner, vec2(spot.x, spot.z));
        world.events.push({
          kind: 'produced',
          at: vec2(spot.x, spot.z),
          owner: structure.owner,
          unit: 'harvester',
        });
      }
    }
  }

  for (const turret of turrets) {
    updateConstruction(turret, TICK_SECONDS);
    updateTurret(world, turret, TICK_SECONDS);
  }

  for (const building of producers) {
    updateConstruction(building, TICK_SECONDS);
    // A half-built factory cannot produce. Planting one in contested ground has
    // to be a risk taken, not a claim staked for free.
    if (building.construction !== null) continue;
    updateProduction(world, building, TICK_SECONDS, (w, kind, owner, x, z) => {
      spawnUnit(w, kind, owner, vec2(x, z));
      w.events.push({ kind: 'produced', at: vec2(x, z), owner, unit: kind });
    });
  }

  for (const unit of harvesterUnits) {
    updateHarvester(world, unit, TICK_SECONDS, harvesterUnits);
  }
  for (const turret of turrets) {
    updateConstruction(turret, TICK_SECONDS);
    updateTurret(world, turret, TICK_SECONDS);
  }

  for (const unit of combatUnits) {
    updateCombatUnit(world, unit, TICK_SECONDS, combatUnits);
  }

  // One sweep at the end, so every unit in this tick saw the same world.
  // Deleting mid-iteration means units updated before a kill and units updated
  // after it disagree about what exists, which is how determinism dies.
  removeDestroyed(world);
  resolveVictory(world);

  // Visibility is recomputed on a timer rather than every tick. Repainting
  // every entity's vision disc 20 times a second is wasted work when the fog
  // edge moves at walking pace.
  if (world.tick % VISION.updateInterval === 0) {
    for (const [owner, grid] of world.vision) updateVision(world, owner, grid);
  }

  // Research advances once per tick per player, independently of any building's
  // queue: it is the player's investment, not a structure's, which is why
  // losing the Tech Center stalls it rather than destroying it.
  for (const owner of world.players.keys()) {
    updateResearch(world, owner, TICK_SECONDS);
  }

  world.tick++;
};

/**
 * Decide whether anyone has lost.
 *
 * Losing your last refinery is defeat. It is the only building, so it is both
 * the thing that earns and the thing that builds: take it and the opponent has
 * no path back into the game, which is what a loss condition has to mean.
 */
const resolveVictory = (world: World): void => {
  if (world.outcome !== 'playing') return;

  for (const player of world.players.values()) {
    if (player.defeated) continue;
    // Losing the HQ is defeat, because without one nothing further can be
    // built. A refinery is now an economic loss rather than a total one, which
    // is the whole point of splitting the two: there is something in between
    // "fine" and "over".
    //
    // An HQ still going up counts. Being wiped out mid-rebuild is a loss; being
    // one second short of finishing a replacement is not.
    const hasHq = [...world.entities.values()].some(
      (entity) => entity.kind === 'hq' && entity.owner === player.id,
    );
    if (!hasHq) player.defeated = true;
  }

  const alive = [...world.players.values()].filter((p) => !p.defeated);
  if (alive.length <= 1) {
    const survivor = alive[0];
    world.outcome =
      survivor === undefined
        ? 'draw'
        : survivor.id === world.localPlayer
          ? 'victory'
          : 'defeat';
  }
};

/** Advance by a whole number of steps. Convenience for tests and catch-up. */
export const stepTimes = (world: World, count: number): void => {
  for (let i = 0; i < count; i++) step(world);
};

/**
 * Opening scenario: one refinery in the central basin, one harvester, and two
 * ore nodes out past the ridges.
 *
 * Placement proposes a location and the terrain disposes, snapping each
 * building to the nearest ground flat enough to sit on. Ore is deliberately
 * placed out in the hills, so the route there is a real routing problem rather
 * than a straight line, which is what the flow field is there to solve.
 */
/**
 * Economy sandbox: one player, no opponent, no war.
 *
 * Kept because most of the economy tests want a world where nothing shoots at
 * them, and because it is the right thing to load when tuning income.
 */
export const createHarvestScenario = (seed = 1, harvesterCount = 3): World => {
  const world = createWorld(seed);
  addPlayer(world, 1, STARTING_CREDITS);

  const place = (x: number, z: number): Vec2 => {
    const spot = findBuildableNear(world.terrain, x, z);
    return vec2(spot.x, spot.z);
  };

  // The economy sandbox still only needs somewhere to deliver ore.
  spawnRefinery(world, 1, place(0, 0));

  // Harvester count is a parameter so economy tests can ask for a fleet.
  for (let i = 0; i < harvesterCount; i++) {
    spawnHarvester(world, 1, place(8 + (i % 2) * 5, 12 + Math.floor(i / 2) * 5));
  }

  scatterOre(world, seed);

  return world;
};

/**
 * The actual game: two bases on opposite sides of the map, one scripted
 * opponent, and a loss condition.
 *
 * Bases go at opposite corners of the basin ring rather than the map corners,
 * so the ground between them is the ridged middle. The fight happens on terrain
 * worth fighting over, which is the entire point of having built the terrain.
 */
export const createSkirmish = (seed = 1): World => {
  const world = createWorld(seed);
  addPlayer(world, 1, STARTING_CREDITS);
  addPlayer(world, 2, STARTING_CREDITS);
  world.ai = createAi(2);

  const place = (x: number, z: number): Vec2 => {
    const spot = findBuildableNear(world.terrain, x, z);
    return vec2(spot.x, spot.z);
  };

  const spread = SKIRMISH_BASE_OFFSET;
  const home = place(-spread, -spread);
  const away = place(spread, spread);

  // Each side opens with a Construction Yard and a Refinery, and nothing else.
  //
  // This mirrors how Command & Conquer actually starts a skirmish, and the
  // reasoning behind it holds up. The Construction Yard is described in that
  // game as the thing without which "you cannot build any new structures" —
  // which is exactly the HQ rule here — and the Refinery is what makes a
  // harvester worth owning on the first second rather than the first minute.
  //
  // The tree to climb from here:
  //
  //   HQ + Refinery (given)
  //     -> Power Plant   (cheap, gates everything else)
  //        -> Factory    -> units
  //        -> Turret
  //        -> Tech Center -> artillery
  //     -> more Refineries (each arrives with a free harvester)
  for (const [owner, centre, dir] of [
    [1, home, 1],
    [2, away, -1],
  ] as const) {
    placeStructure(world, 'hq', owner, centre, true);
    placeStructure(
      world,
      'refinery',
      owner,
      place(centre.x + dir * 16, centre.z + dir * 13),
      true,
    );
  }

  // One harvester each — the one that came with the starting Refinery.
  //
  // Every harvester after this has to be earned, which makes the early economy
  // a decision rather than a formality, and makes losing this one to an early
  // scout genuinely painful. That is the point of letting scouts exist.
  spawnHarvester(world, 1, place(home.x + 20, home.z + 18));
  spawnHarvester(world, 2, place(away.x - 20, away.z - 18));

  // One tank each. Enough to chase off a scout, not enough to attack with, so
  // the grace period is for building rather than for fighting.
  spawnTank(world, 1, place(home.x + 14, home.z + 6));
  spawnTank(world, 2, place(away.x - 14, away.z - 6));

  scatterOre(world, seed);

  return world;
};

/** Distance each base sits from the map centre, along the diagonal. */
const SKIRMISH_BASE_OFFSET = 198;

/**
 * Lay out the ore.
 *
 * Thin near home, rich further out. Nodes go on a jittered ring so no two maps
 * feel laid out by a ruler, and every one is snapped to ground a harvester can
 * actually reach. The point of the gradient is to give growth a direction: the
 * opening is safe and modest, and more income means pushing out past the
 * ridges.
 */
const scatterOre = (world: World, seed: number): void => {
  // Offset the seed so ore placement does not correlate with the landform that
  // came from the same number.
  const rng = mulberry32(seed * 7919 + 13);

  const bases = refineries(world);
  const anchor = bases[0]?.dock ?? { x: 0, z: 0 };

  // Reach is measured from the refinery *dock*, because that is the point
  // harvesters actually drive to. Measuring from the building centre instead
  // puts the check a few metres from the route and can disagree with it.
  const reach = createFlowField(world.terrain, anchor.x, anchor.z);

  const placeNode = (
    x: number,
    z: number,
    amount: number,
    grade: OreGrade = 'common',
  ): void => {
    // Flat is not the same as reachable, and reachable is not the same as
    // workable. This generator produces level pockets ringed by cliff, and it
    // also produces knife edges that pass a slope check while having no
    // approach. Ore in either is ore no harvester will ever collect: unchecked,
    // that stranded 40% of the map behind walls and read as a mysterious
    // late-game income collapse.
    //
    // If nothing reachable can be found at all, the deposit is dropped rather
    // than placed somewhere useless. A missing deposit is a slightly poorer
    // map; an unreachable one is a bug that looks like a balance problem.
    const spot = findReachableNear(reach, world.terrain, x, z);
    if (spot === null) return;
    spawnResourceNode(world, vec2(spot.x, spot.z), amount, grade);
  };

  /**
   * Whether a given deposit comes out as a rich pocket.
   *
   * Drawn from the map's own seeded generator so a seed always produces the
   * same pockets in the same places — both sides get a mirrored map, and a
   * replay of that seed finds the rich ore exactly where it was.
   */
  const pickGrade = (): OreGrade => (rng() < RICH_ORE_SHARE ? 'rich' : 'common');

  /**
   * Lay one expansion site: a patch of small deposits with room beside it for
   * a refinery.
   *
   * The patch is what makes a site a *place*. Ten crystals spread over sixteen
   * metres reads as ground you occupy and defend; one large deposit reads as an
   * object you walk to. Every deposit is still individually validated, so a
   * patch straddling bad ground simply ends up with fewer crystals rather than
   * with unreachable ones.
   */
  const placeSite = (centreX: number, centreZ: number, amount: number): void => {
    for (let i = 0; i < ORE.crystalsPerSite; i++) {
      // Spiral rather than uniform scatter, so patches read as deliberate
      // formations instead of as random noise.
      const angle = i * 2.39996 + rng() * 0.5;
      const radius = ORE.siteSpread * Math.sqrt((i + 0.6) / ORE.crystalsPerSite);
      placeNode(
        centreX + Math.cos(angle) * radius,
        centreZ + Math.sin(angle) * radius,
        Math.round(amount * (0.85 + rng() * 0.3)),
        // Rolled per deposit rather than per site, so a rich pocket is a few
        // crystals inside an ordinary patch. A whole site of rich ore would be
        // a jackpot to rush; a seam within a patch is something you notice
        // while already working there.
        pickGrade(),
      );
    }
  };

  // --- naturals and thirds, one set per player ------------------------
  // Symmetry matters more than variety: an opponent with better ore than you is
  // not a challenge, it is a broken map. Sites are placed relative to each base
  // and mirrored by construction.
  for (const base of bases) {
    // The natural faces the map centre, which is the direction a player will
    // expand anyway, and keeps the opening tight.
    const toCentre = Math.atan2(-base.pos.z, -base.pos.x);
    placeSite(
      base.pos.x + Math.cos(toCentre) * ORE.naturalDistance,
      base.pos.z + Math.sin(toCentre) * ORE.naturalDistance,
      ORE.naturalAmount,
    );

    // Thirds fan out to either side of the line to the centre, so taking one
    // means committing to a flank.
    for (let i = 0; i < ORE.thirdCount; i++) {
      const spread = (i === 0 ? -1 : 1) * 0.72;
      placeSite(
        base.pos.x + Math.cos(toCentre + spread) * ORE.thirdDistance,
        base.pos.z + Math.sin(toCentre + spread) * ORE.thirdDistance,
        ORE.thirdAmount,
      );
    }
  }

  // --- contested centre ------------------------------------------------
  // The richest sites, ringed around the middle so each is reachable from
  // several directions and none of them can be comfortably held.
  const centreAngle = rng() * Math.PI * 2;
  for (let i = 0; i < ORE.contestedCount; i++) {
    const angle = centreAngle + (i / ORE.contestedCount) * Math.PI * 2;
    placeSite(
      Math.cos(angle) * ORE.contestedRadius,
      Math.sin(angle) * ORE.contestedRadius,
      ORE.contestedAmount,
    );
  }
};
