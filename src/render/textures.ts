import * as THREE from 'three';

import { mulberry32 } from '@sim/rng';

/**
 * Procedurally generated textures.
 *
 * The project has no art assets and nothing to licence, so surface detail is
 * generated at load. That is a real constraint and it rules out photoscanned
 * ground, but it does not rule out the thing that actually matters: breaking up
 * flat colour. A 256-metre terrain painted in smooth vertex colours reads as a
 * clay model regardless of how good the lighting is, because there is no detail
 * at the scale the eye checks for.
 *
 * Two maps come out of here. A tiling normal map gives the ground grain under
 * direct light, and a roughness map stops every surface sharing one specular
 * response, which is what makes CG surfaces look wet and identical.
 */

/** Value noise on a lattice, smoothly interpolated. Same approach as terrain. */
const noiseField = (
  rng: () => number,
  size: number,
  period: number,
): ((x: number, y: number) => number) => {
  const lattice = new Float32Array(period * period);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng();

  const at = (ix: number, iy: number): number => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    return lattice[y * period + x] ?? 0;
  };

  const smooth = (a: number, b: number, t: number): number => {
    const f = t * t * (3 - 2 * t);
    return a + (b - a) * f;
  };

  return (px: number, py: number): number => {
    const x = (px / size) * period;
    const y = (py / size) * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;
    const top = smooth(at(x0, y0), at(x0 + 1, y0), tx);
    const bottom = smooth(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx);
    return smooth(top, bottom, ty);
  };
};

/** Fractal sum of several noise octaves, returning 0..1. */
const fbm = (
  rng: () => number,
  size: number,
  octaves: ReadonlyArray<{ period: number; amplitude: number }>,
): ((x: number, y: number) => number) => {
  const fields = octaves.map((o) => ({
    sample: noiseField(rng, size, o.period),
    amplitude: o.amplitude,
  }));
  const total = octaves.reduce((sum, o) => sum + o.amplitude, 0);
  return (x, y) => {
    let acc = 0;
    for (const f of fields) acc += f.sample(x, y) * f.amplitude;
    return acc / total;
  };
};

/**
 * Tiling normal map for ground grain.
 *
 * Derived from a height field by finite difference, which is the honest way to
 * build one: the bumps light correctly from any angle because they came from an
 * actual surface rather than from hand-painted blue.
 */
export const createGroundNormalMap = (size = 512, seed = 99): THREE.Texture => {
  const rng = mulberry32(seed);
  const height = fbm(rng, size, [
    { period: 8, amplitude: 1 },
    { period: 24, amplitude: 0.55 },
    { period: 64, amplitude: 0.3 },
    { period: 128, amplitude: 0.18 },
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');

  const image = ctx.createImageData(size, size);
  // Strength of the relief. Too high and the ground looks like crumpled foil.
  const scale = 2.6;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const left = height((x - 1 + size) % size, y);
      const right = height((x + 1) % size, y);
      const up = height(x, (y - 1 + size) % size);
      const down = height(x, (y + 1) % size);

      // Tangent-space normal from the gradient.
      const nx = (left - right) * scale;
      const ny = (up - down) * scale;
      const nz = 1;
      const length = Math.hypot(nx, ny, nz);

      const o = (y * size + x) * 4;
      image.data[o] = ((nx / length) * 0.5 + 0.5) * 255;
      image.data[o + 1] = ((ny / length) * 0.5 + 0.5) * 255;
      image.data[o + 2] = ((nz / length) * 0.5 + 0.5) * 255;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  // Normal maps are vector data, not colour: tagging them sRGB would gamma them.
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
};

export interface AlbedoOptions {
  /** Darkest and lightest colours the surface varies between, as 0xRRGGBB. */
  readonly shadow: number;
  readonly base: number;
  readonly highlight: number;
  /** Lattice period of the broad patchiness. Lower is blotchier. */
  readonly patchPeriod?: number;
  /** How much fine per-pixel grit to sprinkle on, 0..1. */
  readonly grain?: number;
  /**
   * Fraction of the surface covered by darker specks: pebbles in dirt, crevices
   * in rock, shadowed stems in grass. The single cheapest detail that stops a
   * generated texture reading as coloured fog.
   */
  readonly speckle?: number;
}

/**
 * A tiling ground albedo.
 *
 * ## Why the terrain needed this at all
 *
 * The ground had no colour texture whatsoever. It was vertex colours — a smooth
 * gradient by height — with one tiling normal map over the top. Lighting a
 * smooth gradient gives a smooth gradient, so the ground read as painted
 * plastic from any distance, and since terrain fills most of the screen in an
 * RTS that set the ceiling for the whole scene no matter how good the vehicles
 * got.
 *
 * Three of these are blended by slope and height in the terrain shader, each at
 * its own tiling scale, which is how ground gets to look like a place rather
 * than a surface.
 */
export const createTerrainAlbedo = (
  options: AlbedoOptions,
  size = 512,
  seed = 7,
): THREE.Texture => {
  const rng = mulberry32(seed);
  const patch = fbm(rng, size, [
    { period: options.patchPeriod ?? 6, amplitude: 1 },
    { period: 16, amplitude: 0.6 },
    { period: 48, amplitude: 0.35 },
    { period: 140, amplitude: 0.2 },
  ]);
  const speckField = fbm(rng, size, [
    { period: 160, amplitude: 1 },
    { period: 300, amplitude: 0.5 },
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');

  const unpack = (hex: number): [number, number, number] => [
    (hex >> 16) & 255,
    (hex >> 8) & 255,
    hex & 255,
  ];
  const shadow = unpack(options.shadow);
  const base = unpack(options.base);
  const highlight = unpack(options.highlight);
  const grain = options.grain ?? 0.07;
  const speckle = options.speckle ?? 0.18;

  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Two-stop ramp rather than one, so the midtone is the common case and
      // the extremes stay rare. A straight shadow-to-highlight lerp spends most
      // of its range on colours that barely occur in the material being faked.
      const t = patch(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (t < 0.5) {
        const k = t * 2;
        r = shadow[0] + (base[0] - shadow[0]) * k;
        g = shadow[1] + (base[1] - shadow[1]) * k;
        b = shadow[2] + (base[2] - shadow[2]) * k;
      } else {
        const k = (t - 0.5) * 2;
        r = base[0] + (highlight[0] - base[0]) * k;
        g = base[1] + (highlight[1] - base[1]) * k;
        b = base[2] + (highlight[2] - base[2]) * k;
      }

      // Darker specks where the high-frequency field peaks.
      const speck = speckField(x, y);
      if (speck > 1 - speckle) {
        const depth = 1 - (speck - (1 - speckle)) / Math.max(speckle, 1e-3) * 0.55;
        r *= depth;
        g *= depth;
        b *= depth;
      }

      // Per-pixel grit, which survives minification as a subtle break-up where
      // smooth gradients would band.
      const noise = 1 + (rng() - 0.5) * 2 * grain;
      const o = (y * size + x) * 4;
      image.data[o] = Math.max(0, Math.min(255, r * noise));
      image.data[o + 1] = Math.max(0, Math.min(255, g * noise));
      image.data[o + 2] = Math.max(0, Math.min(255, b * noise));
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 16;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return texture;
};

/**
 * Very low frequency variation, sampled over hundreds of metres.
 *
 * Tiling is given away by repetition at the tile's own scale. The fix is not a
 * bigger texture — it is a second, much slower signal multiplied over the top,
 * so the eye sees drifts of lighter and darker ground that do not line up with
 * the tile grid. One channel is enough; it modulates brightness and nudges the
 * boundary between ground types so even that is not a clean contour.
 */
export const createMacroVariation = (size = 256, seed = 4242): THREE.Texture => {
  const rng = mulberry32(seed);
  const field = fbm(rng, size, [
    { period: 3, amplitude: 1 },
    { period: 7, amplitude: 0.7 },
    { period: 17, amplitude: 0.4 },
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');

  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = Math.max(0, Math.min(255, field(x, y) * 255));
      const o = (y * size + x) * 4;
      image.data[o] = v;
      image.data[o + 1] = v;
      image.data[o + 2] = v;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
};

/**
 * Tiling roughness variation.
 *
 * Uniform roughness is the most reliable tell of a CG surface: everything
 * catches the light identically and the whole scene looks laminated. Patchy
 * roughness reads as dust, damp, and wear without any of those being modelled.
 */
export const createRoughnessMap = (size = 512, seed = 1234): THREE.Texture => {
  const rng = mulberry32(seed);
  const patch = fbm(rng, size, [
    { period: 6, amplitude: 1 },
    { period: 18, amplitude: 0.5 },
    { period: 48, amplitude: 0.25 },
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');

  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Narrow band near fully rough. Ground is never glossy; it is rough in
      // slightly different ways.
      const value = 180 + patch(x, y) * 70;
      const o = (y * size + x) * 4;
      image.data[o] = value;
      image.data[o + 1] = value;
      image.data[o + 2] = value;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
};

/**
 * Subtle metal panel detail for vehicles and buildings.
 *
 * Fine scratches catch the environment map at grazing angles, which is what
 * stops a box of painted metal reading as a box of painted nothing.
 */
export const createArmourRoughnessMap = (size = 256, seed = 77): THREE.Texture => {
  const rng = mulberry32(seed);
  const grain = fbm(rng, size, [
    { period: 32, amplitude: 1 },
    { period: 96, amplitude: 0.4 },
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');

  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = 96 + grain(x, y) * 90;
      const o = (y * size + x) * 4;
      image.data[o] = value;
      image.data[o + 1] = value;
      image.data[o + 2] = value;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
};
