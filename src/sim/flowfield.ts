import {
  cellIndex,
  cellToWorld,
  columnAt,
  rowAt,
  type Heightfield,
} from './heightfield';
import type { Vec2 } from './vec2';

/**
 * Flow-field pathfinding.
 *
 * The usual RTS approach is a path per unit, which is what makes Command &
 * Conquer units behave the way they do: fifty units each solve the same search,
 * each gets a slightly different answer, and they fight each other for the same
 * ground. Cost also scales with unit count, so late-game armies are exactly
 * when the pathfinder has least budget to think.
 *
 * A flow field inverts it. Solve once, backwards, from the destination across
 * the whole map, and store a direction per cell. Every unit heading to that
 * destination then samples the same field, costs one lookup per step, and
 * agrees with its neighbours about the route by construction. Two hundred units
 * cost the same as one.
 *
 * Because cost is weighted by terrain gradient, units also prefer the pass to
 * the climb without anyone scripting that behaviour.
 */

export interface FlowField {
  readonly resolution: number;
  readonly targetIndex: number;
  /**
   * Accumulated travel cost to the target. Infinity where unreachable.
   *
   * Deliberately 64-bit. This was a `Float32Array`, which silently broke the
   * entire pathfinder: heap entries are ordinary JavaScript numbers at 64-bit
   * precision, and writing one into a 32-bit array rounds it. The staleness
   * check then compared the unrounded value against its own rounded copy,
   * decided the entry was out of date, and skipped the cell. On a 161x161 grid
   * that left 93 cells of 25,921 with a finite cost, so units could route
   * roughly twenty metres and no further.
   *
   * The giveaway was a solve time of 0.4 ms for a grid that should take tens of
   * milliseconds. Fast is not always good news.
   */
  readonly cost: Float64Array;
  /** Unit direction toward the target, split into components per cell. */
  readonly flowX: Float32Array;
  readonly flowZ: Float32Array;
}

/**
 * How much a slope is avoided. At 2.6, a hillside costs roughly two and a half
 * times flat ground per metre of gradient, which is enough for units to round a
 * hill rather than crest it, but not so much that they refuse to climb at all.
 */
const SLOPE_WEIGHT = 2.6;

const SQRT2 = Math.SQRT2;

/** 8-connected neighbourhood, orthogonals first so diagonals can check them. */
const NEIGHBOURS: ReadonlyArray<{ dc: number; dr: number; length: number }> = [
  { dc: 1, dr: 0, length: 1 },
  { dc: -1, dr: 0, length: 1 },
  { dc: 0, dr: 1, length: 1 },
  { dc: 0, dr: -1, length: 1 },
  { dc: 1, dr: 1, length: SQRT2 },
  { dc: 1, dr: -1, length: SQRT2 },
  { dc: -1, dr: 1, length: SQRT2 },
  { dc: -1, dr: -1, length: SQRT2 },
];

/**
 * Binary min-heap over (cost, index).
 *
 * Ties break on the lower cell index rather than on insertion order, because a
 * heap is not stable and the simulation has to produce the same field on every
 * machine for lockstep to hold.
 */
class CostHeap {
  private readonly costs: number[] = [];
  private readonly indices: number[] = [];

  get size(): number {
    return this.costs.length;
  }

  private before(a: number, b: number): boolean {
    const costA = this.costs[a] as number;
    const costB = this.costs[b] as number;
    if (costA !== costB) return costA < costB;
    return (this.indices[a] as number) < (this.indices[b] as number);
  }

  private swap(a: number, b: number): void {
    const c = this.costs[a] as number;
    const i = this.indices[a] as number;
    this.costs[a] = this.costs[b] as number;
    this.indices[a] = this.indices[b] as number;
    this.costs[b] = c;
    this.indices[b] = i;
  }

  push(cost: number, index: number): void {
    this.costs.push(cost);
    this.indices.push(index);
    let child = this.costs.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!this.before(child, parent)) break;
      this.swap(child, parent);
      child = parent;
    }
  }

  pop(): { cost: number; index: number } {
    const cost = this.costs[0] as number;
    const index = this.indices[0] as number;
    const lastCost = this.costs.pop() as number;
    const lastIndex = this.indices.pop() as number;

    if (this.costs.length > 0) {
      this.costs[0] = lastCost;
      this.indices[0] = lastIndex;
      let parent = 0;
      for (;;) {
        const left = parent * 2 + 1;
        const right = left + 1;
        let smallest = parent;
        if (left < this.costs.length && this.before(left, smallest)) smallest = left;
        if (right < this.costs.length && this.before(right, smallest)) smallest = right;
        if (smallest === parent) break;
        this.swap(parent, smallest);
        parent = smallest;
      }
    }

    return { cost, index };
  }
}

/**
 * Solve the field for one destination.
 *
 * Dijkstra outward from the target, so the resulting cost surface descends
 * toward it from everywhere reachable. Flow directions are then the steepest
 * descent of that surface.
 */
export const createFlowField = (
  field: Heightfield,
  targetX: number,
  targetZ: number,
): FlowField => {
  const resolution = field.resolution;
  const cellCount = resolution * resolution;
  const cost = new Float64Array(cellCount).fill(Infinity);
  const flowX = new Float32Array(cellCount);
  const flowZ = new Float32Array(cellCount);

  const targetCol = columnAt(field, targetX);
  const targetRow = rowAt(field, targetZ);
  const targetIndex = cellIndex(field, targetCol, targetRow);

  const heap = new CostHeap();
  cost[targetIndex] = 0;
  heap.push(0, targetIndex);

  while (heap.size > 0) {
    const { cost: poppedCost, index } = heap.pop();
    // Stale heap entry, already improved on since it was pushed.
    if (poppedCost > (cost[index] as number)) continue;

    const col = index % resolution;
    const row = (index - col) / resolution;

    for (const { dc, dr, length } of NEIGHBOURS) {
      const nc = col + dc;
      const nr = row + dr;
      if (nc < 0 || nr < 0 || nc >= resolution || nr >= resolution) continue;

      const nIndex = nr * resolution + nc;
      if (field.passable[nIndex] !== 1) continue;

      // Refuse to cut a diagonal between two blocked orthogonals, which would
      // otherwise let units slip through the corner of a cliff.
      if (dc !== 0 && dr !== 0) {
        if (field.passable[row * resolution + nc] !== 1) continue;
        if (field.passable[nr * resolution + col] !== 1) continue;
      }

      const slope =
        ((field.gradient[index] as number) + (field.gradient[nIndex] as number)) / 2;
      const stepCost = length * field.cellSize * (1 + slope * SLOPE_WEIGHT);
      const candidate = poppedCost + stepCost;

      if (candidate < (cost[nIndex] as number)) {
        cost[nIndex] = candidate;
        heap.push(candidate, nIndex);
      }
    }
  }

  // Steepest descent of the cost surface gives the direction to travel.
  for (let row = 0; row < resolution; row++) {
    for (let col = 0; col < resolution; col++) {
      const index = row * resolution + col;
      if (!Number.isFinite(cost[index] as number)) continue;

      let bestCost = cost[index] as number;
      let bestDc = 0;
      let bestDr = 0;

      for (const { dc, dr } of NEIGHBOURS) {
        const nc = col + dc;
        const nr = row + dr;
        if (nc < 0 || nr < 0 || nc >= resolution || nr >= resolution) continue;
        const nIndex = nr * resolution + nc;
        const nCost = cost[nIndex] as number;
        if (nCost < bestCost) {
          bestCost = nCost;
          bestDc = dc;
          bestDr = dr;
        }
      }

      if (bestDc !== 0 || bestDr !== 0) {
        const inverseLength = 1 / Math.hypot(bestDc, bestDr);
        flowX[index] = bestDc * inverseLength;
        flowZ[index] = bestDr * inverseLength;
      }
    }
  }

  return { resolution, targetIndex, cost, flowX, flowZ };
};

/**
 * Direction to travel from a world position, bilinearly filtered.
 *
 * Sampling the raw cell would snap units to eight directions and make movement
 * look like it was drawn on graph paper. Blending the four surrounding cells
 * costs little and is the difference between a unit that glides around a hill
 * and one that staircases around it.
 *
 * Returns a zero vector where the target is unreachable, which callers treat as
 * "no route" rather than "stand still".
 */
export const sampleFlow = (
  flow: FlowField,
  field: Heightfield,
  x: number,
  z: number,
): Vec2 => {
  const fx = (x + field.size / 2) / field.cellSize - 0.5;
  const fz = (z + field.size / 2) / field.cellSize - 0.5;
  const last = field.resolution - 1;

  const col = Math.min(Math.max(Math.floor(fx), 0), last - 1);
  const row = Math.min(Math.max(Math.floor(fz), 0), last - 1);
  const tx = Math.min(Math.max(fx - col, 0), 1);
  const tz = Math.min(Math.max(fz - row, 0), 1);

  const r = field.resolution;
  let sumX = 0;
  let sumZ = 0;

  const corners: ReadonlyArray<[number, number]> = [
    [col, row],
    [col + 1, row],
    [col, row + 1],
    [col + 1, row + 1],
  ];
  const weights = [
    (1 - tx) * (1 - tz),
    tx * (1 - tz),
    (1 - tx) * tz,
    tx * tz,
  ];

  for (let i = 0; i < 4; i++) {
    const corner = corners[i] as [number, number];
    const weight = weights[i] as number;
    const index = (corner[1] as number) * r + (corner[0] as number);
    sumX += (flow.flowX[index] as number) * weight;
    sumZ += (flow.flowZ[index] as number) * weight;
  }

  const magnitude = Math.hypot(sumX, sumZ);
  if (magnitude >= 1e-6) return { x: sumX / magnitude, z: sumZ / magnitude };

  // Blending four directions can cancel to nothing at a saddle in the cost
  // field, where neighbouring cells point in opposing directions. Returning
  // zero there reads to the caller as "no route" and strands a unit on ground
  // it could perfectly well walk off, so fall back to the unfiltered direction
  // of the cell actually being stood on.
  const index = cellIndex(field, columnAt(field, x), rowAt(field, z));
  const rawX = flow.flowX[index] ?? 0;
  const rawZ = flow.flowZ[index] ?? 0;
  const rawMagnitude = Math.hypot(rawX, rawZ);
  if (rawMagnitude < 1e-6) return { x: 0, z: 0 };
  return { x: rawX / rawMagnitude, z: rawZ / rawMagnitude };
};

/** True when a route to this field's target exists from the given position. */
export const isReachable = (
  flow: FlowField,
  field: Heightfield,
  x: number,
  z: number,
): boolean => {
  const index = cellIndex(field, columnAt(field, x), rowAt(field, z));
  return Number.isFinite(flow.cost[index] as number);
};

/** Travel cost from a position to this field's target. Infinity if cut off. */
export const travelCost = (
  flow: FlowField,
  field: Heightfield,
  x: number,
  z: number,
): number => {
  const index = cellIndex(field, columnAt(field, x), rowAt(field, z));
  return flow.cost[index] ?? Infinity;
};

/**
 * Nearest spot to a preferred location that units can actually work at.
 *
 * Three conditions, and all three earned their place:
 *
 *  - **Passable**, or nothing can stand there.
 *  - **Reachable**, because passable is not the same thing. This terrain
 *    generator produces level pockets ringed by cliff, and anything placed in
 *    one is invisible to the rest of the map.
 *  - **Gently sloped**, because a cell can be passable and reachable while
 *    every approach to it is cliff. A deposit on a knife-edge at gradient 0.65,
 *    just under the 0.67 driveable limit, reads as reachable and still cannot
 *    be mined: harvesters crowd six metres away and never close the gap.
 *
 * Dropping the third check is what turned one bug into another, so it is not
 * optional. Searching outward in rings keeps the answer close to what was asked
 * for.
 */
export const findReachableNear = (
  flow: FlowField,
  field: Heightfield,
  x: number,
  z: number,
  maxGradient = 0.25,
): { x: number; z: number } | null => {
  const startCol = columnAt(field, x);
  const startRow = rowAt(field, z);

  for (let radius = 0; radius < field.resolution; radius++) {
    for (let row = startRow - radius; row <= startRow + radius; row++) {
      for (let col = startCol - radius; col <= startCol + radius; col++) {
        const onRing =
          Math.abs(row - startRow) === radius || Math.abs(col - startCol) === radius;
        if (!onRing) continue;
        if (col < 0 || row < 0 || col >= field.resolution || row >= field.resolution) {
          continue;
        }

        const index = row * field.resolution + col;
        if (field.passable[index] !== 1) continue;
        if (!Number.isFinite(flow.cost[index] as number)) continue;
        if ((field.gradient[index] ?? Infinity) > maxGradient) continue;

        return cellToWorld(field, col, row);
      }
    }
  }

  return null;
};
