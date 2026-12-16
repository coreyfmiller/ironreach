import { MAP_SIZE } from './constants';
import { mulberry32 } from './rng';

/**
 * The ground, as data the simulation reads.
 *
 * This is the design decision the whole project rests on. In Command & Conquer
 * the terrain is a texture: height is painted on, and the game logic never asks
 * the ground anything. So there is no reason to take the ridge, no reason to
 * hold the pass, and every engagement is the same engagement somewhere else.
 *
 * Here the heightfield is authoritative. Slope is derived from it, passability
 * is derived from slope, and movement cost is derived from both. Terrain, units
 * and later line-of-sight all read the same array, so high ground is a real
 * tactical object rather than a decorative one.
 *
 * Generation is seeded and deterministic, which keeps it testable and keeps the
 * door open for lockstep multiplayer where both clients must agree on the map.
 */

/**
 * Vertices per side. 161 vertices is 160 cells of 2.5 m across a 400 m map.
 *
 * Resolution is deliberately coarser than the old 2 m cells. Flow-field solving
 * is Dijkstra over every cell, so cost grows with the square of the grid: 2 m
 * cells on a 400 m map would be 201x201, around 40,000 cells, and nearly triple
 * the solve time for routing detail finer than a unit is wide.
 */
export const GRID = 241;

/** Metres per cell. */
export const CELL_SIZE = MAP_SIZE / (GRID - 1);

/**
 * Peak elevation either side of sea level, in metres.
 *
 * Deliberately low. Two earlier attempts went the other way — 27 m with
 * terracing, then 21 m smoothed — and both fragmented the map: steep ground
 * became impassable, impassable ground enclosed pockets, and the flow field had
 * local minima that stranded units. Three routing tests caught it both times.
 *
 * A 256 m map simply cannot carry alpine relief and stay connected. Gentle
 * relief with broad open ground is the right shape for this, and the visual
 * interest comes from scatter and materials instead of from altitude.
 */
const MAX_ELEVATION = 9;

/**
 * Passes of smoothing applied after generation.
 *
 * Terracing was tried here and removed. Quantising height into steps does carve
 * cliffs and chokepoints, but it cost far more than it bought: passable ground
 * fell from 91% to 73%, which fragmented the map into pockets the flow field
 * could not route between, and it looked like a staircase rather than
 * landscape. Three regression tests caught the routing damage immediately.
 *
 * Smooth, rolling relief with occasional genuine cliffs is both better looking
 * and better behaved. Each pass is a 3x3 average, which rounds the sharp
 * corners fractal noise leaves without flattening the landform.
 */
const SMOOTHING_PASSES = 4;

/**
 * Slope at which ground stops being driveable, as a gradient (rise over run).
 * tan(34 degrees) is a little over 0.67: comfortably climbable hills stay open,
 * cliff faces close.
 */
const MAX_DRIVEABLE_GRADIENT = Math.tan((34 * Math.PI) / 180);

/** Radius of guaranteed-flat ground at the map centre, for the starting base. */
const BASIN_RADIUS = 34;
const BASIN_FALLOFF = 46;

export interface Heightfield {
  readonly resolution: number;
  readonly cellSize: number;
  /** World extent in metres, centred on the origin. */
  readonly size: number;
  /** Elevation per vertex, row-major, `resolution * resolution` entries. */
  readonly heights: Float32Array;
  /** Gradient magnitude per vertex. Derived, never authored. */
  readonly gradient: Float32Array;
  /** 1 where a ground unit may stand. Derived from `gradient`. */
  readonly passable: Uint8Array;
}

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Cosine-smoothed interpolation, which avoids the creased look of linear. */
const smoothLerp = (a: number, b: number, t: number): number => {
  const f = t * t * (3 - 2 * t);
  return a + (b - a) * f;
};

/** Wrapping value noise over a random lattice. */
const makeNoise = (
  rng: () => number,
  period: number,
): ((u: number, v: number) => number) => {
  const lattice = new Float32Array(period * period);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng();

  const at = (ix: number, iy: number): number => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    return lattice[y * period + x] ?? 0;
  };

  return (u: number, v: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;

    const top = smoothLerp(at(x0, y0), at(x0 + 1, y0), tx);
    const bottom = smoothLerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx);
    return smoothLerp(top, bottom, ty);
  };
};

/**
 * Build a map.
 *
 * Shape, in order: fractal noise for the general landform, a ridge term that
 * sharpens a few crests into things worth standing on, and a flattened central
 * basin so the opening base has somewhere to sit.
 */
export const createHeightfield = (seed = 1): Heightfield => {
  const rng = mulberry32(seed);
  const octaves = [
    { noise: makeNoise(rng, 4), amplitude: 1 },
    { noise: makeNoise(rng, 8), amplitude: 0.48 },
    { noise: makeNoise(rng, 16), amplitude: 0.24 },
    { noise: makeNoise(rng, 32), amplitude: 0.11 },
  ];
  const ridgeNoise = makeNoise(rng, 6);
  const totalAmplitude = octaves.reduce((sum, o) => sum + o.amplitude, 0);

  const heights = new Float32Array(GRID * GRID);
  const half = MAP_SIZE / 2;

  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const u = col / (GRID - 1);
      const v = row / (GRID - 1);

      let sum = 0;
      for (const { noise, amplitude } of octaves) sum += noise(u, v) * amplitude;
      let h = sum / totalAmplitude;

      // Ridged term: fold the noise about its midpoint so crests come to a
      // line rather than a dome. This is what produces ground that reads as a
      // ridge you could hold, instead of generic lumps.
      const ridge = 1 - Math.abs(ridgeNoise(u, v) * 2 - 1);
      h = h * 0.68 + ridge * ridge * 0.32;

      // Centre the distribution, then scale to metres.
      let elevation = (h - 0.5) * 2 * MAX_ELEVATION;

      // Flatten the middle so the opening base is always buildable.
      const x = col * CELL_SIZE - half;
      const z = row * CELL_SIZE - half;
      const distanceFromCentre = Math.hypot(x, z);
      elevation *= smoothstep(
        BASIN_RADIUS,
        BASIN_RADIUS + BASIN_FALLOFF,
        distanceFromCentre,
      );

      heights[row * GRID + col] = elevation;
    }
  }

  // Smooth before deriving slope, so passability is computed from the surface
  // that actually gets rendered rather than from the noisier one underneath it.
  const smoothed = smoothHeights(heights, GRID, SMOOTHING_PASSES);
  const { gradient, passable } = deriveSlope(smoothed, GRID, CELL_SIZE);

  return {
    resolution: GRID,
    cellSize: CELL_SIZE,
    size: MAP_SIZE,
    heights: smoothed,
    gradient,
    passable,
  };
};

/**
 * Repeated 3x3 box blur.
 *
 * Fractal noise built from interpolated lattices leaves faint creases where
 * octaves meet. They are invisible on a colour ramp and very visible once the
 * surface is lit with a normal map, because every crease catches the key light.
 * Averaging rounds them off while leaving the landform intact.
 */
const smoothHeights = (
  heights: Float32Array,
  resolution: number,
  passes: number,
): Float32Array => {
  // Two buffers swapped between passes, both freshly allocated so the element
  // type stays concrete rather than widening to ArrayBufferLike.
  let source = new Float32Array(heights);
  let target = new Float32Array(heights.length);

  for (let pass = 0; pass < passes; pass++) {
    for (let row = 0; row < resolution; row++) {
      for (let col = 0; col < resolution; col++) {
        let sum = 0;
        let count = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const r = row + dr;
            const c = col + dc;
            if (r < 0 || c < 0 || r >= resolution || c >= resolution) continue;
            sum += source[r * resolution + c] ?? 0;
            count++;
          }
        }
        target[row * resolution + col] = sum / count;
      }
    }
    const swap = source;
    source = target;
    target = swap;
  }

  return source;
};

/**
 * Central-difference gradient, and the passability mask that falls out of it.
 *
 * Deriving rather than authoring is the point: edit the heights and the cliffs,
 * the buildable area and the pathfinding costs all move with them. There is no
 * second source of truth to keep in sync.
 */
const deriveSlope = (
  heights: Float32Array,
  resolution: number,
  cellSize: number,
): { gradient: Float32Array; passable: Uint8Array } => {
  const gradient = new Float32Array(resolution * resolution);
  const passable = new Uint8Array(resolution * resolution);
  const get = (col: number, row: number): number => {
    const c = Math.min(Math.max(col, 0), resolution - 1);
    const r = Math.min(Math.max(row, 0), resolution - 1);
    return heights[r * resolution + c] ?? 0;
  };

  for (let row = 0; row < resolution; row++) {
    for (let col = 0; col < resolution; col++) {
      const dx = (get(col + 1, row) - get(col - 1, row)) / (2 * cellSize);
      const dz = (get(col, row + 1) - get(col, row - 1)) / (2 * cellSize);
      const magnitude = Math.hypot(dx, dz);
      const index = row * resolution + col;
      gradient[index] = magnitude;
      passable[index] = magnitude <= MAX_DRIVEABLE_GRADIENT ? 1 : 0;
    }
  }

  return { gradient, passable };
};

// ------------------------------------------------------------------ sampling

/** Grid column for a world X, clamped to the map. */
export const columnAt = (field: Heightfield, x: number): number =>
  Math.min(
    Math.max(Math.floor((x + field.size / 2) / field.cellSize), 0),
    field.resolution - 1,
  );

/** Grid row for a world Z, clamped to the map. */
export const rowAt = (field: Heightfield, z: number): number =>
  Math.min(
    Math.max(Math.floor((z + field.size / 2) / field.cellSize), 0),
    field.resolution - 1,
  );

export const cellIndex = (field: Heightfield, col: number, row: number): number =>
  row * field.resolution + col;

/** World-space centre of a grid vertex. */
export const cellToWorld = (
  field: Heightfield,
  col: number,
  row: number,
): { x: number; z: number } => ({
  x: col * field.cellSize - field.size / 2,
  z: row * field.cellSize - field.size / 2,
});

/** Bilinearly filtered elevation, so units ride the surface smoothly. */
export const sampleHeight = (field: Heightfield, x: number, z: number): number => {
  const fx = (x + field.size / 2) / field.cellSize;
  const fz = (z + field.size / 2) / field.cellSize;
  const last = field.resolution - 1;

  const col = Math.min(Math.max(Math.floor(fx), 0), last - 1);
  const row = Math.min(Math.max(Math.floor(fz), 0), last - 1);
  const tx = Math.min(Math.max(fx - col, 0), 1);
  const tz = Math.min(Math.max(fz - row, 0), 1);

  const h = field.heights;
  const r = field.resolution;
  const h00 = h[row * r + col] ?? 0;
  const h10 = h[row * r + col + 1] ?? 0;
  const h01 = h[(row + 1) * r + col] ?? 0;
  const h11 = h[(row + 1) * r + col + 1] ?? 0;

  return (
    h00 * (1 - tx) * (1 - tz) +
    h10 * tx * (1 - tz) +
    h01 * (1 - tx) * tz +
    h11 * tx * tz
  );
};

export const sampleGradient = (
  field: Heightfield,
  x: number,
  z: number,
): number =>
  field.gradient[cellIndex(field, columnAt(field, x), rowAt(field, z))] ?? 0;

export const isPassableAt = (field: Heightfield, x: number, z: number): boolean =>
  field.passable[cellIndex(field, columnAt(field, x), rowAt(field, z))] === 1;

/** Fraction of the map a ground unit can stand on. Useful as a sanity check. */
export const passableFraction = (field: Heightfield): number => {
  let open = 0;
  for (let i = 0; i < field.passable.length; i++) {
    if (field.passable[i] === 1) open++;
  }
  return open / field.passable.length;
};

/**
 * Nearest passable, gently sloped spot to a preferred location.
 *
 * Used when placing buildings and ore: the generator proposes, the terrain
 * disposes. Searches outward in rings so the result is the closest match and
 * is independent of iteration order.
 */
export const findBuildableNear = (
  field: Heightfield,
  x: number,
  z: number,
  maxGradient = 0.22,
): { x: number; z: number } => {
  const startCol = columnAt(field, x);
  const startRow = rowAt(field, z);

  for (let radius = 0; radius < field.resolution; radius++) {
    let best: { col: number; row: number } | null = null;
    let bestGradient = Infinity;

    for (let row = startRow - radius; row <= startRow + radius; row++) {
      for (let col = startCol - radius; col <= startCol + radius; col++) {
        // Ring only: skip the interior already covered by smaller radii.
        const onRing =
          Math.abs(row - startRow) === radius || Math.abs(col - startCol) === radius;
        if (!onRing) continue;
        if (col < 0 || row < 0 || col >= field.resolution || row >= field.resolution) {
          continue;
        }

        const index = cellIndex(field, col, row);
        if (field.passable[index] !== 1) continue;
        const g = field.gradient[index] ?? Infinity;
        if (g <= maxGradient && g < bestGradient) {
          bestGradient = g;
          best = { col, row };
        }
      }
    }

    if (best !== null) return cellToWorld(field, best.col, best.row);
  }

  return { x, z };
};
