/**
 * Tuning values for the simulation.
 *
 * Two numbers set the whole pace of an RTS economy: how fast a node depletes
 * and how long a harvester round trip takes. Everything else is downstream of
 * those, so they live together here where they can be read side by side.
 */

/** Simulation steps per second. Fixed, never tied to frame rate. */
export const TICK_RATE = 20;

/** Seconds advanced by one simulation step. */
export const TICK_SECONDS = 1 / TICK_RATE;

/** Guard against the spiral of death when a tab is backgrounded. */
export const MAX_TICKS_PER_FRAME = 5;

export const HARVESTER = {
  /** Ground units per second. */
  speed: 9,
  /**
   * How fast a harvester can turn on the spot, radians per second.
   *
   * Used for the pivot before backing into a dock. The first version simply
   * assigned the reversed heading, which flipped the vehicle through 180
   * degrees in a single frame — and since the flow field kept steering the body
   * while the heading was held fixed, what followed looked like the harvester
   * sliding sideways into the bay. Turning at a rate makes it a manoeuvre.
   *
   * About 1.4 seconds for a half turn, which is slow enough to read as
   * deliberate and quick enough not to cost the round trip.
   */
  turnRate: 2.2,
  /** Reversing speed, as a fraction of forward speed. */
  reverseScale: 0.45,
  /**
   * How close a harvester drives to the dock point before squaring up.
   *
   * Tighter than `dockRange`, which is the distance at which unloading is
   * *allowed* rather than where the vehicle should stand. Arriving on the
   * looser figure let a harvester stop four metres to one side of the bay and
   * tip there, which put the ore beside the door instead of through it — the
   * pivot fixed which way it faced and never where it was.
   *
   * Pathfinding closes this last stretch itself, so the heading still follows
   * the direction of travel and nothing has to be moved by hand.
   */
  dockAlign: 0.8,
  /** Credits-worth of ore carried before heading home. */
  capacity: 500,
  /** Ore drawn from a node per second. */
  harvestRate: 250,
  /** Ore transferred into the refinery per second. */
  unloadRate: 500,
  /**
   * Distance at which a harvester can begin drawing from a deposit.
   *
   * Generous on purpose, because harvesters work a ring around a deposit rather
   * than its exact centre. See `APPROACH` for why.
   */
  harvestRange: 6,
  /** Distance at which a harvester can begin unloading at a refinery. */
  dockRange: 4,
  maxHealth: 600,
  /** Visual radius, also used for arrival tolerance. */
  radius: 1.4,
} as const;

export const REFINERY = {
  maxHealth: 1200,
  /** Footprint half-extent in ground units. */
  halfExtent: 4,
  /** Where harvesters queue up, relative to the building centre. */
  dockOffset: { x: 0, z: 5.5 },
} as const;

export const RESOURCE_NODE = {
  /** Ore in a fresh node. */
  capacity: 8000,
  /**
   * Small. Deposits come in fields of ten now, so an individual crystal cluster
   * is scenery within a site rather than a landmark of its own.
   */
  radius: 2.1,
} as const;

/** Credits awarded per unit of ore delivered. */
export const CREDITS_PER_ORE = 1;

/**
 * Ore grades.
 *
 * One variation beyond common ore, deliberately. Two or three grades turns the
 * map into a spreadsheet; one creates a single clear question — is that patch
 * worth the walk and the risk of working it — without anybody having to
 * memorise a table.
 *
 * `rich` pockets are rarer, smaller, and pay far more per unit. Smaller matters
 * as much as rarer: a rich patch that lasted as long as a common one would just
 * be the obvious place to mine forever. Running dry quickly makes it a thing
 * you contest and then move on from.
 */
export type OreGrade = 'common' | 'rich';

export const ORE_GRADES: Record<
  OreGrade,
  { readonly value: number; readonly capacityScale: number; readonly label: string }
> = {
  common: { value: 1, capacityScale: 1, label: 'Ore' },
  /**
   * Worth 3.4x per unit at roughly half the volume, so a pocket is worth about
   * 1.7 common deposits in total but delivers it in half the trips. The appeal
   * is tempo, not total value, which keeps it from simply being free money.
   */
  rich: { value: 3.4, capacityScale: 0.5, label: 'Rich ore' },
} as const;

/** Fraction of deposits generated as rich pockets. */
export const RICH_ORE_SHARE = 0.12;

/** How close a unit must get to a move order's destination to call it done. */
export const MOVE_ARRIVE_RANGE = 1.2;

/**
 * Production, priced off measured income rather than guessed.
 *
 * One harvester delivers about 20.8 ore per second on this map. At 900 credits
 * a new one pays for itself in roughly 43 seconds, which compounds without
 * running away.
 *
 * Build time is the real early-game gate. Three harvesters earn about 62/s, so
 * a credit cost alone would never bind: you would always be able to afford the
 * next one. An 18-second build means the opening is production-limited and the
 * mid-game becomes money-limited as the queue stops being the bottleneck. That
 * handover is where the interesting decisions live.
 */
export const PRODUCTION = {
  harvesterCost: 900,
  harvesterBuildSeconds: 18,
  /**
   * Tanks are cheaper and faster than harvesters on purpose.
   *
   * A harvester is an investment that pays back over 43 seconds; a tank is a
   * cost that never pays back at all. If the thing that defends you also costs
   * more than the thing that earns, the right play is always to skip defending,
   * and the player who ignores the war wins. Pricing the army below the economy
   * makes turtling affordable and keeps the real decision about timing rather
   * than arithmetic.
   */
  tankCost: 650,
  tankBuildSeconds: 11,
  /** Items a single building will accept. Keeps runaway queueing in check. */
  maxQueueLength: 5,
  /** Ceiling on the multi-factory production bonus. */
  maxFactorySpeedup: 2.2,
} as const;

/**
 * Starting credits.
 *
 * Sized against the opening: a Power Plant at 400 and a Factory at 1800 is
 * 2,200, so the player is a couple of hundred short and has to harvest for a
 * few seconds before the Factory can go down. Tight on purpose � the first
 * decision should cost something.
 */
export const STARTING_CREDITS = 2000;

/**
 * Ore distribution.
 *
 * Deliberately poorer close to home and richer further out. It is the cheapest
 * way to make a map have a shape: the opening is safe and thin, and growth
 * means pushing out to ground that is harder to hold. Flat, even ore
 * everywhere gives a player no reason to ever leave their basin.
 */
/**
 * Ore layout, rebuilt around **expansion sites** rather than scattered lumps.
 *
 * This is the structural lesson from how shipped RTS maps are actually built.
 * StarCraft II macro maps are described by their *base count* — sixteen bases,
 * eight a side — not by how much ore is lying around. A base is a discrete site:
 * a cluster of small deposits with room beside it for a refinery. That is what
 * makes expanding a decision about **territory** instead of a decision about
 * sending a harvester further, which is all it was here before.
 *
 * The tiers mirror the standard progression. A "natural" sits just outside the
 * main and is easy to hold. Thirds sit further out and are harder. The richest
 * ground is in the contested middle, reachable from several directions, so it
 * pays best and defends worst.
 *
 * Deposits are deliberately small and numerous. A field of crystals reads as a
 * place you occupy; one big lump reads as a pickup.
 */
export const ORE = {
  /** Deposits per site, scattered in a patch. */
  crystalsPerSite: 10,

  /** Radius of the patch a site's deposits are spread across. */
  siteSpread: 16,

  /** The natural: one site per player, close to home and easy to hold. */
  naturalDistance: 62,
  naturalAmount: 1000,

  /** Thirds: two per player, out toward the middle. */
  thirdCount: 2,
  thirdDistance: 155,
  thirdAmount: 1300,

  /**
   * Contested centre. Richest ground on the map and the hardest to keep, which
   * is the trade that gives the middle a reason to be fought over.
   */
  contestedCount: 6,
  contestedRadius: 120,
  contestedAmount: 1800,
} as const;

/**
 * Working a deposit.
 *
 * Harvesters aim at a slot on a ring around a deposit, not at its centre.
 *
 * A deposit is a single point, and only four or five units physically fit
 * within a few metres of a point while holding station apart from each other.
 * Aimed at the centre, the rest either stack on top of one another or orbit
 * forever, and both have been bugs here already. Real-time strategy games avoid
 * this by making ore a field of tiles that units spread across; a ring is the
 * same idea for a point deposit, and it costs one modulo.
 *
 * Slot count times spacing is what matters: eight slots on a 4.5 m ring puts
 * neighbours 3.4 m apart, which is exactly the separation distance units want
 * anyway, so the ring is stable instead of fighting itself.
 */
export const APPROACH = {
  nodeRingRadius: 4.5,
  nodeSlots: 8,
  /**
   * How far out a harvester lines up before reversing into a dock.
   *
   * Harvesters used to drive nose-first at the dock and then tip backwards,
   * which would empty the hopper onto the ground behind them rather than into
   * the building. They now stop this far out, turn, and reverse the rest of the
   * way, so the tip discharges into the refinery — which is both what the
   * animation implies and how a tipping body actually works.
   *
   * Far enough out that the turn is visible, close enough that the reverse does
   * not become most of the round trip.
   */
  dockStandoff: 11,
} as const;

/** Local avoidance: how far apart ground units try to stay. */
export const SEPARATION = {
  radius: 3.4,
  /** How hard units push apart, relative to their travel direction. */
  strength: 0.85,
} as const;

/**
 * The combat roster.
 *
 * One unit type makes a fight arithmetic: whoever brought more wins, and there
 * is no decision to make before or during it. Two types make a line. Three make
 * a triangle, which is the smallest roster where army composition is a real
 * question.
 *
 * The counters here come from **range and speed**, not from a lookup table:
 *
 *   Artillery outranges a tank two to one, so it wins at distance.
 *   Artillery cannot fire inside its minimum range, so anything that closes wins.
 *   A scout is fast enough to close, and cheap enough to lose doing it.
 *   A tank beats a scout on raw numbers.
 *
 * That ordering is legible from the stat line, and it makes positioning matter
 * rather than making the player memorise a damage chart. Armour classes then
 * sharpen it: artillery shells cannot track something as fast as a scout, and
 * a scout's light gun does very little to a building.
 */
export type UnitType = 'rifleman' | 'scout' | 'tank' | 'artillery';

/**
 * `infantry` is its own class rather than reusing `light`.
 *
 * Men in the open behave differently from a light vehicle under every weapon
 * that matters: a tank's main gun is wasted on them, a shell landing among them
 * is devastating, and small arms that scratch armour are lethal. Folding them
 * into `light` would have made a rifle squad into a slow cheap scout, which is
 * not a unit anybody needs.
 */
export type Armour = 'infantry' | 'light' | 'heavy' | 'structure';

export interface UnitSpec {
  /**
   * Structures that must be standing and powered before this can be queued.
   *
   * A real tech tree, not a label. Artillery needing a Tech Center on top of a
   * Factory means the siege option has to be *invested in*, which gives the
   * opening a shape: rush with what the Factory gives you, or spend 2,200 on a
   * building that produces nothing itself and arrive later with something that
   * outranges everything.
   */
  readonly requires: readonly Placeable[];
  /** Sight radius. A scout's real weapon. */
  readonly vision: number;
  readonly speed: number;
  readonly maxHealth: number;
  readonly armour: Armour;
  readonly damage: number;
  readonly range: number;
  /** Cannot fire at anything closer than this. Zero for direct-fire weapons. */
  readonly minRange: number;
  readonly cooldownSeconds: number;
  /** How far out a unit notices and engages an enemy on its own. */
  readonly acquireRange: number;
  readonly radius: number;
  readonly cost: number;
  readonly buildSeconds: number;
}

export const UNITS: Record<UnitType, UnitSpec> = {
  /**
   * Rifle squad. The cheapest thing that can hold ground.
   *
   * Exists for three reasons, in order of how much they matter:
   *
   * **Scale.** Nothing in the scene said how big a tank was. Put men next to
   * one and the tank becomes six and a half metres long. That relationship does
   * more for how the game reads than any amount of extra geometry on the hull.
   *
   * **Density.** Twenty infantry look like an army; three tanks look like a
   * patrol. A large map needs something affordable enough to fill it.
   *
   * **A different shape of counter.** Cheap, slow, and lethal to light armour
   * at close range, but artillery erases them and they cannot chase anything.
   * They are the unit you spend to *keep* a position rather than take one.
   *
   * Priced so a tank is worth roughly four riflemen, and built from a Barracks
   * rather than the Factory so defending early does not compete with the
   * vehicle line for build time.
   */
  rifleman: {
    requires: ['barracks'],
    vision: 34,
    // Slow. Infantry that keep up with armour remove the reason to build armour.
    speed: 5.2,
    maxHealth: 150,
    armour: 'infantry',
    damage: 30,
    range: 11,
    minRange: 0,
    cooldownSeconds: 0.75,
    acquireRange: 15,
    // Small enough to pack tightly, which is what makes a squad read as a squad.
    radius: 0.55,
    cost: 160,
    buildSeconds: 4,
  },

  /**
   * Fast, cheap, and disposable. Its job is to reach things that cannot run:
   * artillery, and harvesters working the far side of the map.
   */
  scout: {
    requires: ['factory'],
    // Sees far further than it shoots. Information is what a scout is for, so
    // this stays clearly ahead of the tank even after the general lift.
    vision: 60,
    speed: 14,
    maxHealth: 380,
    armour: 'light',
    damage: 42,
    range: 9,
    minRange: 0,
    cooldownSeconds: 0.55,
    acquireRange: 16,
    radius: 1.2,
    cost: 300,
    buildSeconds: 6,
  },

  /** The line unit. Beats scouts, loses to artillery, holds ground. */
  tank: {
    requires: ['factory'],
    // Lifted from 30 with the general fog pass, but kept well short of the
    // scout's 60. A line unit that sees nearly as far as the recon unit makes
    // the recon unit pointless.
    vision: 38,
    speed: 7.5,
    maxHealth: 900,
    armour: 'heavy',
    damage: 95,
    range: 16,
    minRange: 0,
    cooldownSeconds: 1.3,
    acquireRange: 22,
    radius: 1.7,
    cost: 650,
    buildSeconds: 11,
  },

  /**
   * Siege. Enormous reach and damage, helpless up close, and slow enough that
   * it has to be escorted rather than simply sent.
   */
  artillery: {
    requires: ['factory', 'techCenter'],
    // Outranges its own sight, so it needs a spotter. That dependency is the
    // main thing fog of war adds to the counter triangle, so this has to stay
    // below the 32 m gun no matter how far the general vision lift goes.
    vision: 28,
    speed: 4.5,
    maxHealth: 480,
    armour: 'heavy',
    damage: 190,
    range: 32,
    minRange: 11,
    cooldownSeconds: 3,
    acquireRange: 34,
    radius: 1.8,
    cost: 1150,
    buildSeconds: 16,
  },
};

/**
 * Damage multiplier by attacker type against target armour.
 *
 * Deliberately small and physical rather than an abstract table. A shell with a
 * three-second reload cannot track something moving at 14 m/s, so artillery is
 * nearly useless against light units and devastating against anything that has
 * to hold still. A scout's light gun scratches a building.
 */
export const ARMOUR_MULTIPLIER: Record<UnitType, Record<Armour, number>> = {
  // Rifles. Murderous against other infantry and light vehicles at close
  // range, close to useless against armour plate, and no threat to a building.
  rifleman: { infantry: 1, light: 0.9, heavy: 0.25, structure: 0.15 },
  // A scout's autocannon is designed for exactly this target.
  scout: { infantry: 1.3, light: 1, heavy: 0.65, structure: 0.4 },
  // A main gun firing a single shell at a spread-out squad mostly misses them.
  tank: { infantry: 0.5, light: 1, heavy: 1, structure: 1 },
  // A shell landing among men who cannot outrun it. The hardest counter in the
  // game, and the reason infantry are not simply the best value on the board.
  artillery: { infantry: 2.2, light: 0.35, heavy: 1.4, structure: 2 },
};

/** Kept for the handful of places that want the line unit's numbers. */
export const TANK = UNITS.tank;

/**
 * Elevation advantage.
 *
 * Three shipped games solve this three ways. Brood War gave low-ground
 * attackers a ~47% miss chance, which is the most complained-about mechanic in
 * that game and is poison in a deterministic simulation. StarCraft II dropped
 * damage effects entirely and made high ground purely about vision, which is
 * the most interesting of the three but needs fog of war. Age of Empires II
 * uses a flat, deterministic +25% downhill and -25% uphill.
 *
 * This follows Age of Empires, with one change: AoE2 applies a fixed 25%
 * however many elevation levels apart the units are, because it has discrete
 * levels. This terrain is continuous, so the effect scales with real height
 * difference and caps out. A kerb should not be a fortress; a ridge should.
 *
 * Range also extends downhill. That part is not from any of them, it is just
 * true, and it gives a player on high ground the thing they actually want:
 * first shot.
 */
export const ELEVATION = {
  /**
   * Height difference, in metres, at which the bonus reaches full strength.
   *
   * Scaled to the terrain's actual relief. The map tops out around 9 m either
   * side of level, so demanding 7 m of height difference for a full bonus would
   * mean the rule almost never fired.
   */
  fullEffectHeight: 3.5,
  /** Peak damage swing either way. 0.25 gives the AoE2 ratio of 1.25 to 0.75. */
  maxDamageBonus: 0.25,
  /** Peak weapon range swing either way, as a fraction of base range. */
  maxRangeBonus: 0.2,
} as const;

/**
 * Structures the player can place.
 *
 * Base building is what turns a map into territory. Until now there was one
 * refinery, which made the rich ore out in the hills decorative — a harvester
 * could reach it but the round trip ate the profit — and made the loss condition
 * a single point of failure with no way to insure against it.
 *
 * An expansion refinery is expensive enough that taking one is a real
 * commitment: at 1500 it is nearly two harvesters, and it has to be defended
 * somewhere you are not.
 *
 * A turret deliberately does **not** out-range artillery. Static defence that
 * answers everything removes the reason to keep a field army, and the counter
 * triangle stops mattering the moment a player can wall off and ignore it. A
 * turret stops raids; breaking a siege still needs units.
 */
export type Placeable =
  | 'hq'
  | 'power'
  | 'refinery'
  | 'barracks'
  | 'factory'
  | 'techCenter'
  | 'turret';

export interface StructureSpec {
  readonly cost: number;
  readonly buildSeconds: number;
  /** Footprint half-extent, for overlap checks and rendering. */
  readonly halfExtent: number;
  readonly maxHealth: number;
  /**
   * Power drawn when operating, or supplied when negative.
   *
   * Power is the mechanic that makes buildings a strategy rather than a
   * shopping list. Without it, every structure is a one-off purchase and the
   * only question is whether you can afford it. With it, the base has a running
   * cost, expanding means expanding your supply first, and a power plant
   * becomes the cheapest thing an enemy can kill to shut down your defences
   * and slow your production. It turns buildings into a network with a
   * weak point.
   */
  readonly power: number;
  /** Structures that must already be standing before this may be placed. */
  readonly requires: readonly Placeable[];
  readonly label: string;
  readonly hint: string;
  /** How far this structure sees through fog. */
  readonly vision: number;
}

export const STRUCTURES: Record<Placeable, StructureSpec> = {
  /**
   * Headquarters. Places every other building and is the loss condition.
   *
   * Separating "the thing that builds" from "the thing that earns" is the
   * change that makes the rest of the tree possible. Previously the refinery
   * was both, so losing it was simultaneously an economic and a total defeat,
   * and there was nothing in between.
   */
  hq: {
    cost: 2500,
    buildSeconds: 35,
    halfExtent: 4.5,
    maxHealth: 2000,
    power: 20,
    requires: [],
    vision: 62,
    label: 'HQ',
    hint: 'Builds everything. Lose it and you lose',
  },

  power: {
    cost: 400,
    buildSeconds: 14,
    halfExtent: 3,
    maxHealth: 800,
    // Negative draw: this is the supply.
    power: -100,
    requires: [],
    vision: 36,
    label: 'Power Plant',
    hint: 'Supplies 100 power. Fragile and worth guarding',
  },

  /**
   * Barracks. Trains infantry.
   *
   * Cheap and early on purpose. It is the first thing that lets a player who
   * has been scouted put bodies on the ground before a Factory is affordable,
   * which gives the opening a second branch: rush to vehicles, or hold with men
   * and expand. Needs power like everything that produces, so it is still a
   * commitment rather than a free answer.
   */
  barracks: {
    cost: 500,
    buildSeconds: 16,
    halfExtent: 3.4,
    maxHealth: 1100,
    power: 25,
    /**
     * Nothing. Deliberately the only production building with no prerequisite.
     *
     * It was gated behind a Power Plant, which contradicted the whole reason it
     * exists: this is meant to be the thing a player who has been scouted can
     * put down *immediately*, before a Factory is affordable. Gating it meant
     * the opening had one branch again, and in practice it read as the building
     * being broken — the button simply refused to plant with no obvious cause.
     *
     * It still draws 25 power, so a player who skips power entirely ends up in
     * brownout and trains infantry slowly. That is the right kind of pressure:
     * a consequence rather than a locked door.
     */
    requires: [],
    vision: 40,
    label: 'Barracks',
    hint: 'Trains infantry. Cheap, early, and holds ground',
  },

  refinery: {
    cost: 2000,
    buildSeconds: 25,
    halfExtent: 4,
    maxHealth: 1200,
    power: 30,
    requires: [],
    vision: 44,
    label: 'Refinery',
    hint: 'Ore drop-off. Arrives with a free harvester',
  },

  factory: {
    cost: 1800,
    buildSeconds: 28,
    halfExtent: 4.2,
    maxHealth: 1400,
    power: 45,
    requires: ['power'],
    vision: 44,
    label: 'Factory',
    hint: 'Builds all vehicles. The enemy will aim for this',
  },

  techCenter: {
    cost: 2200,
    buildSeconds: 30,
    halfExtent: 3.6,
    maxHealth: 1000,
    power: 60,
    requires: ['factory'],
    vision: 40,
    label: 'Tech Center',
    hint: 'Unlocks artillery. Expensive, builds nothing itself',
  },

  turret: {
    cost: 500,
    buildSeconds: 12,
    halfExtent: 2.2,
    maxHealth: 700,
    power: 25,
    requires: ['power'],
    vision: 40,
    label: 'Turret',
    hint: 'Static defence. Dead without power',
  },
};

/**
 * How badly a brownout hurts.
 *
 * Borrowed from Command & Conquer, which got this right: running short of power
 * does not stop you, it makes everything worse at once. Production crawls and
 * defences stop firing, which is a far more interesting failure than a hard
 * block because the player can trade through it for a while and then has to fix
 * it under pressure.
 */
export const POWER = {
  /** Production speed multiplier when demand exceeds supply. */
  brownoutProductionRate: 0.35,
  /** Turrets simply stop when the grid is short. */
  brownoutDisablesDefences: true,
} as const;

export const TURRET = {
  damage: 70,
  /** Shorter than artillery's 32 on purpose. See the note above. */
  range: 20,
  minRange: 0,
  cooldownSeconds: 0.9,
  acquireRange: 23,
} as const;

/**
 * How far from an existing structure you may build.
 *
 * A radius rather than unlimited placement. Without it a player drops a turret
 * next to the enemy spawn on minute one, and expansion stops being a question
 * of holding ground and becomes a question of clicking first.
 */
export const BUILD_RADIUS = 54;

/** Steepest ground a structure may be placed on. */
export const BUILD_MAX_GRADIENT = 0.18;

/**
 * Fog of war.
 *
 * Resolution is a balance: fine enough that the fog edge does not look blocky
 * at normal zoom, coarse enough to repaint every entity's vision disc several
 * times a second without noticing. 170 cells across 680 m is 4 m per cell,
 * which is a little over one unit length.
 */
export const VISION = {
  /**
   * Cells per side of the visibility grid.
   *
   * Raised from 170. At 170 across 680 m each cell is 4 m, and the linear
   * filter smooths a 4 m staircase into a visibly polygonal blob. 240 puts a
   * cell under 3 m, which is small enough that the boundary reads as a soft
   * edge rather than as a shape.
   */
  resolution: 240,
  /** How often the simulation recomputes visibility, in ticks. */
  updateInterval: 4,
  harvesterRadius: 30,
} as const;

/**
 * Researchable upgrades.
 *
 * ## Why these exist
 *
 * The Tech Center unlocked artillery and then did nothing for the rest of the
 * match, and mid-game credits had exactly one destination: more units. That
 * makes every decision after the opening the same decision. Upgrades give the
 * bank a second use and, more importantly, they change the arithmetic of
 * *keeping* an army: a veteran force with two upgrades behind it is worth more
 * than its replacement cost, so retreating becomes a real option instead of
 * always trading down.
 *
 * ## How they are shaped
 *
 * Each is a flat multiplier applied at the point of use rather than written
 * into the unit when it spawns. Retrofitting every existing unit on research
 * would mean walking the entity list and mutating stats, which quietly breaks
 * anything holding a reference to the old numbers; reading the multiplier when
 * damage is dealt means the upgrade applies to units already in the field,
 * which is also the behaviour players expect.
 *
 * Priced against a tank at 650. Each is worth roughly two to three tanks, so
 * taking one is genuinely giving up an immediate army for a lasting one.
 */
export type Upgrade = 'plating' | 'shells' | 'optics';

export interface UpgradeSpec {
  readonly cost: number;
  readonly researchSeconds: number;
  readonly requires: readonly Placeable[];
  readonly label: string;
  readonly hint: string;
}

export const UPGRADES: Record<Upgrade, UpgradeSpec> = {
  /** Armour plating. Every unit you own takes less damage. */
  plating: {
    cost: 1400,
    researchSeconds: 40,
    requires: ['techCenter'],
    label: 'Armour Plating',
    hint: 'All units take 20% less damage',
  },
  /** Better shells. Everything you own hits harder. */
  shells: {
    cost: 1600,
    researchSeconds: 45,
    requires: ['techCenter'],
    label: 'Improved Shells',
    hint: 'All units deal 25% more damage',
  },
  /**
   * Optics. Range and sight.
   *
   * The most interesting of the three, because range compounds with the counter
   * triangle rather than just scaling it: artillery that outranges by even a
   * little more becomes much harder to close on.
   */
  optics: {
    cost: 1200,
    researchSeconds: 35,
    requires: ['techCenter'],
    label: 'Ranging Optics',
    hint: 'All units gain 15% range and sight',
  },
} as const;

/** How much each upgrade multiplies the thing it affects. */
export const UPGRADE_EFFECT = {
  /** Incoming damage multiplier once plating is researched. */
  platingDamageTaken: 0.8,
  /** Outgoing damage multiplier once improved shells are researched. */
  shellsDamageDealt: 1.25,
  /** Weapon range and vision multiplier once optics are researched. */
  opticsRange: 1.15,
} as const;

/** What the player is trying to do, and what they lose by failing. */
export const VICTORY = {
  /** Seconds of grace before the opponent starts building an army. */
  aiGraceSeconds: 90,
} as const;

/**
 * Square ground plane, in metres, centred on the origin.
 *
 * Raised from 256. A 256 m map put the two bases 124 m apart, which is close
 * enough that an army crosses it in twenty seconds and there is no room for a
 * contested middle, an expansion worth taking, or a flank. Scale is most of what
 * makes a battlefield feel like one.
 *
 * Everything positional scales off this constant: ore rings, base separation,
 * camera limits and the shadow frustum. The nav grid deliberately does **not**
 * scale one-for-one — see `CELL_SIZE`.
 */
export const MAP_SIZE = 680;
