import type { AiState } from './ai';
import type {
  Armour,
  OreGrade,
  Placeable,
  UnitType,
  Upgrade,
} from './constants';
import type { SimEvent } from './events';
import type { VisionGrid } from './vision';
import type { FlowField } from './flowfield';
import type { Heightfield } from './heightfield';
import type { Vec2 } from './vec2';

export type EntityId = number;
export type PlayerId = number;

/**
 * Harvester lifecycle. This state machine is the economy: every credit in the
 * game passes through it, so it stays small and explicit.
 *
 *   idle -> seekNode -> harvesting -> seekRefinery -> unloading -> seekNode
 */
export type HarvesterState =
  | 'idle'
  | 'seekNode'
  | 'harvesting'
  /** Driving to the staging point short of the dock, nose first. */
  | 'seekRefinery'
  /**
   * Reversing from the staging point into the dock.
   *
   * A separate state because the unit is moving one way and facing the other,
   * which no other state does, and because the renderer needs to know not to
   * treat its heading as its direction of travel.
   */
  | 'reversing'
  | 'unloading';

/**
 * A standing instruction on a unit.
 *
 * An empty order queue means the unit falls back to its automatic behaviour,
 * which for a harvester is the mine-and-deliver loop. Giving an order suspends
 * that; finishing the queue resumes it. Players should be able to borrow a
 * harvester for a moment without it forgetting its job.
 */
export type Order =
  | { readonly kind: 'move'; readonly x: number; readonly z: number }
  | { readonly kind: 'harvest'; readonly nodeId: EntityId }
  | { readonly kind: 'attack'; readonly targetId: EntityId }
  /**
   * Advance to a point, engaging anything met on the way.
   *
   * The order an army is actually given. A plain move order walks a column
   * past an enemy without firing, which is never what anyone meant.
   */
  | { readonly kind: 'attackMove'; readonly x: number; readonly z: number };

/**
 * A player instruction awaiting execution.
 *
 * Input never mutates entities directly. It queues a command, and the
 * simulation drains the queue at a tick boundary. Three reasons this matters
 * more than the extra indirection costs:
 *
 *  - The sim stays deterministic, because mutation only happens on tick
 *    boundaries in a defined order.
 *  - Commands are exactly what lockstep multiplayer sends over the wire. Units
 *    and positions never travel; orders do.
 *  - Replays and an AI opponent both become producers of the same command
 *    stream a human produces, with no separate code path.
 */
export type Command =
  | {
      readonly kind: 'move';
      readonly unitIds: readonly EntityId[];
      readonly x: number;
      readonly z: number;
      readonly queue: boolean;
    }
  | {
      readonly kind: 'harvest';
      readonly unitIds: readonly EntityId[];
      readonly nodeId: EntityId;
      readonly queue: boolean;
    }
  | { readonly kind: 'stop'; readonly unitIds: readonly EntityId[] }
  | {
      readonly kind: 'attack';
      readonly unitIds: readonly EntityId[];
      readonly targetId: EntityId;
      readonly queue: boolean;
    }
  | {
      readonly kind: 'attackMove';
      readonly unitIds: readonly EntityId[];
      readonly x: number;
      readonly z: number;
      readonly queue: boolean;
    }
  | {
      readonly kind: 'produce';
      readonly buildingId: EntityId;
      readonly item: Buildable;
    }
  /** Begin researching an upgrade. One at a time per player. */
  | {
      readonly kind: 'research';
      readonly owner: PlayerId;
      readonly upgrade: Upgrade;
    }
  | {
      readonly kind: 'cancelResearch';
      readonly owner: PlayerId;
    }
  | {
      readonly kind: 'cancelProduction';
      readonly buildingId: EntityId;
      /**
       * Cancel the newest queued item of this kind rather than whatever is
       * newest overall. Set when the player right-clicks a specific build
       * button, so cancelling a tank cannot remove a harvester queued after it.
       */
      readonly item?: Buildable;
    }
  | {
      readonly kind: 'setRally';
      readonly buildingId: EntityId;
      readonly x: number;
      readonly z: number;
    }
  | {
      readonly kind: 'build';
      readonly owner: PlayerId;
      readonly what: Placeable;
      readonly x: number;
      readonly z: number;
    };

interface EntityBase {
  readonly id: EntityId;
  readonly owner: PlayerId;
  pos: Vec2;
  /** Facing, in radians. Rendering only; the sim never reads it. */
  rot: number;
  health: number;
  readonly maxHealth: number;
  /** What class of damage multiplier applies to this thing. */
  readonly armour: Armour;
}

export interface Harvester extends EntityBase {
  readonly kind: 'harvester';
  state: HarvesterState;
  /** Player instructions, executed front to back. Empty means run automatic. */
  orders: Order[];
  targetNodeId: EntityId | null;
  homeRefineryId: EntityId | null;
  /**
   * Credits the current load is worth, accumulated as it is dug.
   *
   * Tracked on the load rather than worked out at the refinery, because a
   * harvester can top up at a second deposit when the first runs dry and the
   * two can be different grades. Paying out on the grade of whatever it
   * happened to finish at would quietly over- or under-pay every mixed load.
   */
  cargoValue: number;
  /** Ore currently aboard. */
  carried: number;
  readonly capacity: number;
  readonly harvestRate: number;
  readonly unloadRate: number;
  readonly speed: number;
}

export type Buildable = 'harvester' | UnitType;

/** One item under construction. */
export interface BuildItem {
  readonly kind: Buildable;
  /** Seconds of work still to do. */
  remaining: number;
  readonly buildSeconds: number;
  /** Paid up front, refunded in full if cancelled. */
  readonly cost: number;
}

/**
 * Progress of a structure still going up.
 *
 * Null once complete. A structure under construction cannot produce or shoot
 * and has reduced health, so planting one in a contested spot is a risk rather
 * than a free claim.
 */
export interface Construction {
  remaining: number;
  readonly totalSeconds: number;
}

export interface Refinery extends EntityBase {
  readonly kind: 'refinery';
  /** Absolute world position harvesters drive to, derived at spawn time. */
  readonly dock: Vec2;
  /** Production queue, built front to back. */
  queue: BuildItem[];
  /** Where finished units are sent. Defaults to just clear of the dock. */
  rally: Vec2;
  construction: Construction | null;
}

/** Static defence. An immobile gun that acquires and fires on its own. */
export interface Turret extends EntityBase {
  readonly kind: 'turret';
  weapon: Weapon;
  targetId: EntityId | null;
  readonly acquireRange: number;
  construction: Construction | null;
}

/**
 * Headquarters. Places buildings, and losing it loses the game.
 *
 * Deliberately has no production queue of its own. Splitting "builds buildings"
 * from "builds units" is what makes a factory worth defending separately.
 */
export interface Hq extends EntityBase {
  readonly kind: 'hq';
  /**
   * Where harvesters deliver.
   *
   * The HQ accepts ore as well as building things. Without this the opening is
   * broken: a player who starts with only an HQ has harvesters and nowhere to
   * put what they dig, so their income is zero until they can afford a
   * refinery, and they cannot afford one without income.
   *
   * StarCraft solves it the same way � the Command Center is both the first
   * drop-off and the thing that builds � and it leaves the Refinery as a pure
   * expansion building, which is a cleaner role for it anyway.
   */
  readonly dock: Vec2;
  construction: Construction | null;
}

/** Anything harvesters can unload at. */
export type DropOff = Hq | Refinery;

export const isDropOff = (e: Entity): e is DropOff =>
  e.kind === 'hq' || e.kind === 'refinery';

/** Tech Center. Unlocks advanced production; has no queue of its own. */
export interface TechCenter extends EntityBase {
  readonly kind: 'techCenter';
  construction: Construction | null;
}

/** Power plant. No behaviour at all; it exists to be counted, and killed. */
export interface PowerPlant extends EntityBase {
  readonly kind: 'power';
  construction: Construction | null;
}

/** Vehicle production. Everything with wheels or tracks comes out of here. */
export interface Factory extends EntityBase {
  readonly kind: 'factory';
  queue: BuildItem[];
  rally: Vec2;
  construction: Construction | null;
}

/**
 * Infantry production.
 *
 * A separate queue from the Factory rather than a shared one, which is the
 * whole point of it being a separate building: men and vehicles are trained in
 * parallel, so defending with infantry does not cost you a tank.
 */
export interface Barracks extends EntityBase {
  readonly kind: 'barracks';
  queue: BuildItem[];
  rally: Vec2;
  construction: Construction | null;
}

export interface ResourceNode extends EntityBase {
  readonly kind: 'resourceNode';
  /** Ore left in the ground. Reaches zero and stays there. */
  remaining: number;
  readonly capacity: number;
  /** Common, or a rich pocket worth considerably more per unit. */
  readonly grade: OreGrade;
}

/** A weapon, and when it may next fire. */
export interface Weapon {
  readonly damage: number;
  readonly range: number;
  /** Cannot fire at anything closer than this. Zero for direct-fire weapons. */
  readonly minRange: number;
  readonly cooldownSeconds: number;
  cooldownRemaining: number;
}

export type CombatState = 'idle' | 'moving' | 'engaging' | 'withdrawing';

/**
 * An armed ground vehicle.
 *
 * One interface covers all three unit types, because the behaviour is identical
 * — acquire, close, fire — and only the numbers differ. The variant lives in
 * `unitType` and the numbers come from the roster table. Three separate state
 * machines would be three places to fix the same bug.
 */
export interface CombatUnit extends EntityBase {
  readonly kind: 'combat';
  readonly unitType: UnitType;
  state: CombatState;
  orders: Order[];
  weapon: Weapon;
  /** Current firing target, chosen automatically or by order. */
  targetId: EntityId | null;
  /**
   * Where an attack-move was heading, kept so the unit resumes its advance
   * after a fight instead of standing where the last enemy died.
   */
  advanceTo: Vec2 | null;
  readonly speed: number;
  readonly acquireRange: number;
}

export type Entity =
  | Harvester
  | CombatUnit
  | Hq
  | PowerPlant
  | Refinery
  | Barracks
  | Factory
  | TechCenter
  | Turret
  | ResourceNode;

/** Anything placed rather than driven. */
export type Structure =
  | Hq
  | PowerPlant
  | Refinery
  | Barracks
  | Factory
  | TechCenter
  | Turret;

/** Structures with a unit production queue. */
export type Producer = Factory | Barracks;

/** Anything that takes orders and can be selected. */
export type Commandable = Harvester | CombatUnit;

/** One upgrade part-way through research. */
export interface Research {
  readonly upgrade: Upgrade;
  /** Seconds of work still to do. */
  remaining: number;
  readonly totalSeconds: number;
}

export interface Player {
  readonly id: PlayerId;
  credits: number;
  /**
   * Upgrades already researched.
   *
   * Held on the player rather than on each unit, so research applies to units
   * already in the field. Writing the new numbers into every existing entity
   * instead would be both more code and the wrong behaviour.
   */
  upgrades: Set<Upgrade>;
  /** What is being researched now, if anything. One at a time. */
  research: Research | null;
  /** Lifetime ore delivered, useful for pacing and for tests. */
  totalHarvested: number;
  /** Set when this player's last refinery falls. */
  defeated: boolean;
}

export interface World {
  /** Monotonic simulation step count. Never derived from wall clock. */
  tick: number;
  /** Insertion-ordered with monotonic ids, which keeps iteration deterministic. */
  entities: Map<EntityId, Entity>;
  players: Map<PlayerId, Player>;
  nextId: EntityId;
  /** The ground. Authoritative for elevation, slope and passability. */
  terrain: Heightfield;
  /**
   * Flow fields by destination cell. Terrain is static, so a field stays valid
   * for the life of the map and every unit bound for the same place shares one.
   */
  flowCache: Map<number, FlowField>;
  /** Commands queued since the last step, drained at the start of the next. */
  pendingCommands: Command[];
  /** Whose side the human is on. */
  localPlayer: PlayerId;
  /** Scripted opponent, or null for a sandbox with no war. */
  ai: AiState | null;
  outcome: Outcome;
  /**
   * What happened during the last step. Outputs only: dropping these changes
   * nothing about how the simulation runs.
   */
  events: SimEvent[];
  /**
   * Fog of war, per player. Keyed by player id.
   *
   * Lives on the world rather than in the renderer because it is simulation
   * state: who can see what decides what an AI may react to, and later it is
   * what a networked client is allowed to be sent.
   */
  vision: Map<PlayerId, VisionGrid>;
}

export type Outcome = 'playing' | 'victory' | 'defeat' | 'draw';

export const isHarvester = (e: Entity): e is Harvester => e.kind === 'harvester';
export const isCombat = (e: Entity): e is CombatUnit => e.kind === 'combat';
export const isRefinery = (e: Entity): e is Refinery => e.kind === 'refinery';
export const isTurret = (e: Entity): e is Turret => e.kind === 'turret';
export const isHq = (e: Entity): e is Hq => e.kind === 'hq';
export const isFactory = (e: Entity): e is Factory => e.kind === 'factory';
export const isBarracks = (e: Entity): e is Barracks => e.kind === 'barracks';
/** Anything with a unit production queue, whatever it trains. */
export const isProducer = (e: Entity): e is Producer =>
  e.kind === 'factory' || e.kind === 'barracks';
export const isPowerPlant = (e: Entity): e is PowerPlant => e.kind === 'power';
/** Refineries that can take delivery, i.e. finished ones. */
export const isActiveRefinery = (e: Entity): e is Refinery =>
  e.kind === 'refinery' && e.construction === null;
const STRUCTURE_KINDS: ReadonlySet<string> = new Set([
  'hq',
  'power',
  'refinery',
  'barracks',
  'factory',
  'techCenter',
  'turret',
]);

export const isStructure = (e: Entity): e is Structure =>
  STRUCTURE_KINDS.has(e.kind);

/** A structure still going up cannot produce, shoot, or receive ore. */
export const isOperational = (e: Structure): boolean => e.construction === null;
export const isResourceNode = (e: Entity): e is ResourceNode =>
  e.kind === 'resourceNode';

/** Anything that takes orders and can be selected. */
export const isCommandable = (e: Entity): e is Commandable =>
  e.kind === 'harvester' || e.kind === 'combat';

/** Anything that can be shot. Ore is scenery; everything else is a target. */
export const isTargetable = (e: Entity): e is Harvester | CombatUnit | Refinery =>
  e.kind !== 'resourceNode';

/** Anything that shoots back. Used for threat-first target selection. */
export const isArmed = (e: Entity): e is CombatUnit | Turret =>
  e.kind === 'combat' || e.kind === 'turret';
