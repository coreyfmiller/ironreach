import { MAP_SIZE, UNITS, STRUCTURES, VISION } from './constants';
import { isStructure, type Entity, type PlayerId, type World } from './types';

/**
 * Fog of war.
 *
 * The single largest thing missing from this as an RTS, and the real answer to
 * "the battlefield should feel bigger". Scale in metres only adds walking time;
 * what makes a map feel large is not being able to see all of it at once. A
 * fully revealed board has no scouting, no ambush, no reason to spend a cheap
 * fast unit on information, and no bluffing — every decision is made with
 * perfect knowledge, which is the opposite of strategy.
 *
 * Three states per cell, which is the standard and for good reason:
 *
 *  - **Unexplored** — never seen. Terrain hidden entirely.
 *  - **Explored** — seen once, not currently watched. Terrain and *buildings*
 *    remembered, units hidden. This is the state that makes scouting valuable:
 *    you learn where a base is, and then you stop knowing what is in it.
 *  - **Visible** — in range of something you own right now.
 *
 * Remembering structures but forgetting units is the whole design. Buildings do
 * not move, so forgetting them would be absurd; units do, so remembering them
 * would hand the player free intelligence they never earned.
 *
 * The grid is deliberately coarser than the navigation grid. Vision is read
 * every frame by the renderer and recomputed on a timer by the simulation, and
 * it does not need metre accuracy to read correctly on screen.
 */

export type VisionState = 0 | 1 | 2;
export const UNEXPLORED: VisionState = 0;
export const EXPLORED: VisionState = 1;
export const VISIBLE: VisionState = 2;

export interface VisionGrid {
  readonly resolution: number;
  readonly cellSize: number;
  /** One byte per cell: unexplored, explored or visible. */
  readonly state: Uint8Array;
}

export const createVisionGrid = (): VisionGrid => {
  const resolution = VISION.resolution;
  return {
    resolution,
    cellSize: MAP_SIZE / resolution,
    state: new Uint8Array(resolution * resolution),
  };
};

/** How far a given entity can see. */
export const visionRadiusOf = (entity: Entity): number => {
  switch (entity.kind) {
    case 'combat':
      return UNITS[entity.unitType].vision;
    case 'harvester':
      return VISION.harvesterRadius;
    case 'resourceNode':
      return 0;
    default:
      return isStructure(entity) ? STRUCTURES[entity.kind].vision : 0;
  }
};

const indexFor = (grid: VisionGrid, x: number, z: number): number => {
  const half = MAP_SIZE / 2;
  const col = Math.min(
    Math.max(Math.floor((x + half) / grid.cellSize), 0),
    grid.resolution - 1,
  );
  const row = Math.min(
    Math.max(Math.floor((z + half) / grid.cellSize), 0),
    grid.resolution - 1,
  );
  return row * grid.resolution + col;
};

/**
 * Recompute what a player can currently see.
 *
 * Anything previously visible drops to explored, then every owned entity paints
 * a disc of visibility around itself. Explored never reverts to unexplored:
 * terrain, once seen, stays known.
 */
export const updateVision = (
  world: World,
  owner: PlayerId,
  grid: VisionGrid,
): void => {
  const state = grid.state;

  // Demote last frame's visibility to memory.
  for (let i = 0; i < state.length; i++) {
    if (state[i] === VISIBLE) state[i] = EXPLORED;
  }

  const half = MAP_SIZE / 2;

  for (const entity of world.entities.values()) {
    if (entity.owner !== owner) continue;
    // A structure still going up has no crew and no sensors.
    if (isStructure(entity) && entity.construction !== null) continue;

    const radius = visionRadiusOf(entity);
    if (radius <= 0) continue;

    const cells = Math.ceil(radius / grid.cellSize);
    const centreCol = Math.floor((entity.pos.x + half) / grid.cellSize);
    const centreRow = Math.floor((entity.pos.z + half) / grid.cellSize);
    const radiusCells = radius / grid.cellSize;
    const radiusSq = radiusCells * radiusCells;

    for (let dr = -cells; dr <= cells; dr++) {
      const row = centreRow + dr;
      if (row < 0 || row >= grid.resolution) continue;
      for (let dc = -cells; dc <= cells; dc++) {
        const col = centreCol + dc;
        if (col < 0 || col >= grid.resolution) continue;
        // Circular, not square. A square vision footprint is instantly
        // readable as a bug once the fog is drawn.
        if (dc * dc + dr * dr > radiusSq) continue;
        state[row * grid.resolution + col] = VISIBLE;
      }
    }
  }
};

export const stateAt = (grid: VisionGrid, x: number, z: number): VisionState =>
  (grid.state[indexFor(grid, x, z)] ?? UNEXPLORED) as VisionState;

/** True when a position is watched right now. */
export const isVisible = (grid: VisionGrid, x: number, z: number): boolean =>
  stateAt(grid, x, z) === VISIBLE;

/** True when a position has ever been seen. */
export const isExplored = (grid: VisionGrid, x: number, z: number): boolean =>
  stateAt(grid, x, z) !== UNEXPLORED;

/**
 * Whether a given entity should be drawn for the local player.
 *
 * Own things always. Enemy units only while watched. Enemy structures once
 * explored, because a base does not move and pretending the player forgot where
 * it was would be worse than the alternative.
 */
export const canSee = (
  grid: VisionGrid,
  localPlayer: PlayerId,
  entity: Entity,
): boolean => {
  if (entity.owner === localPlayer) return true;

  const state = stateAt(grid, entity.pos.x, entity.pos.z);
  if (state === VISIBLE) return true;
  if (state === UNEXPLORED) return false;

  // Explored: remember buildings and ore, forget units.
  return isStructure(entity) || entity.kind === 'resourceNode';
};
