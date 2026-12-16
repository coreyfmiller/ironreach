import type { Placeable } from '@sim/constants';
import type { Upgrade } from '@sim/constants';
import type { Buildable, Outcome } from '@sim/types';

/**
 * Minimal external store bridging the game loop to React.
 *
 * The loop pushes a snapshot a few times a second rather than every frame.
 * Re-rendering the HUD at 144 Hz would cost more than drawing the world.
 */

/** One production line. Every factory is its own, running at the same time. */
export interface FactoryReadout {
  id: number;
  /** Which building this line belongs to, so the label can say so. */
  kind: 'factory' | 'barracks';
  /** Fraction complete for the item in hand, or null when idle. */
  progress: number | null;
  /** What this line is building now. */
  building: Buildable | null;
  /** Everything queued here, in order, including the item in progress. */
  queued: Buildable[];
}

export interface ProductionReadout {
  /**
   * Every factory, so several lines running at once are visible as several
   * lines. A single aggregate readout made two factories indistinguishable from
   * one, which is exactly the information a player needs to decide whether
   * another factory is worth 1,800 credits.
   */
  factories: FactoryReadout[];
  /** Total queued of each kind across every line. Drives the button badges. */
  queuedByKind: Record<Buildable, number>;
  /**
   * Progress of the nearest-to-finished item of each kind.
   *
   * The button fill answers "how long until I get one of these", which with
   * parallel lines is the soonest of them rather than any particular factory's.
   */
  progressByKind: Record<Buildable, number | null>;
  /** True when every line is full, which is the only time queueing is refused. */
  allQueuesFull: boolean;
  maxQueueLength: number;
  costs: Record<Buildable, number>;
  credits: number;
}

/** Army composition, which is the thing a counter triangle makes worth reading. */
export interface ForceComposition {
  harvesters: number;
  scouts: number;
  tanks: number;
  artillery: number;
}

export interface HudSnapshot {
  tick: number;
  fps: number;
  /** Seconds since the player's own units were last hit, or null if never. */
  underAttackFor: number | null;
  muted: boolean;
  /** Which mouse button issues orders. */
  controlScheme: 'classic' | 'modern';
  /** Research state: what is done, what is running, and why each is locked. */
  upgrades: {
    done: Upgrade[];
    /** The upgrade being researched and how far along, or null. */
    active: { upgrade: Upgrade; progress: number } | null;
    costs: Record<Upgrade, number>;
    locks: Record<Upgrade, string>;
  };
  /** Whether the expensive post-processing passes are on. */
  highQuality: boolean;
  credits: number;
  /** Ore per second, averaged over a short window. */
  income: number;
  oreRemaining: number;
  oreCapacity: number;
  selectedCount: number;
  selectedTanks: number;
  production: ProductionReadout;
  own: ForceComposition;
  enemy: ForceComposition;
  outcome: Outcome;
  /** Structure currently being placed, and why it cannot go where the cursor is. */
  placing: Placeable | null;
  placementProblem: string;
  structureCosts: Record<Placeable, number>;
  /** Grid state. A brownout slows production and silences turrets. */
  power: { supply: number; demand: number; brownout: boolean };
  /** No factory means no units can be queued at all. */
  hasFactory: boolean;
  /** Why each buildable is unavailable, or empty when it is available. */
  unitLocks: Record<Buildable, string>;
  structureLocks: Record<Placeable, string>;
  /** Seconds until the opponent stops being peaceful. Null once it has begun. */
  graceRemaining: number | null;
}

const EMPTY: HudSnapshot = {
  tick: 0,
  fps: 0,
  underAttackFor: null,
  muted: false,
  controlScheme: 'classic',
  upgrades: {
    done: [],
    active: null,
    costs: { plating: 0, shells: 0, optics: 0 },
    locks: { plating: '', shells: '', optics: '' },
  },
  highQuality: true,
  credits: 0,
  income: 0,
  oreRemaining: 0,
  oreCapacity: 0,
  selectedCount: 0,
  selectedTanks: 0,
  production: {
    factories: [],
    queuedByKind: { harvester: 0, rifleman: 0, scout: 0, tank: 0, artillery: 0 },
    progressByKind: { harvester: null, rifleman: null, scout: null, tank: null, artillery: null },
    allQueuesFull: false,
    maxQueueLength: 0,
    costs: { harvester: 0, rifleman: 0, scout: 0, tank: 0, artillery: 0 },
    credits: 0,
  },
  own: { harvesters: 0, scouts: 0, tanks: 0, artillery: 0 },
  enemy: { harvesters: 0, scouts: 0, tanks: 0, artillery: 0 },
  outcome: 'playing',
  graceRemaining: null,
  placing: null,
  placementProblem: '',
  structureCosts: { hq: 0, power: 0, refinery: 0, barracks: 0, factory: 0, techCenter: 0, turret: 0 },
  power: { supply: 0, demand: 0, brownout: false },
  hasFactory: false,
  unitLocks: { harvester: '', rifleman: '', scout: '', tank: '', artillery: '' },
  structureLocks: {
    hq: '',
    power: '',
    refinery: '',
    barracks: '',
    factory: '',
    techCenter: '',
    turret: '',
  },
};

let current: HudSnapshot = EMPTY;
const listeners = new Set<() => void>();

export const getHudSnapshot = (): HudSnapshot => current;

export const setHudSnapshot = (next: HudSnapshot): void => {
  current = next;
  for (const listener of listeners) listener();
};

export const subscribeHud = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Things the HUD can do.
 *
 * The HUD never touches the world. It calls these, they queue commands, and the
 * simulation applies them on the next tick like any other input.
 */
export interface HudActions {
  produce: (kind: Buildable) => void;
  /** Cancel the newest queued item of this kind, on whichever line holds it. */
  cancelProduction: (kind?: Buildable) => void;
  /** Swap between left-click and right-click giving orders. */
  toggleScheme: () => void;
  /** Start researching an upgrade, or right-click to cancel the current one. */
  research: (upgrade: Upgrade) => void;
  cancelResearch: () => void;
  restart: () => void;
  toggleMute: () => void;
  toggleQuality: () => void;
  /** Arm or cancel the structure placement tool. */
  beginPlacement: (what: Placeable | null) => void;
  /** Jump the camera to the most recent attack on the player. */
  jumpToAlert: () => void;
}

let actions: HudActions = {
  produce: () => {},
  cancelProduction: () => {},

  restart: () => {},
  toggleMute: () => {},
  toggleQuality: () => {},
  toggleScheme: () => {},
  research: () => {},
  cancelResearch: () => {},
  beginPlacement: () => {},
  jumpToAlert: () => {},
};

export const setHudActions = (next: HudActions): void => {
  actions = next;
};

export const getHudActions = (): HudActions => actions;
