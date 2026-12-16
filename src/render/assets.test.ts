import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';

import { partsFromGltf } from './assets';

/**
 * Checks the Blender output actually arrives in the shape the renderer needs.
 *
 * This exists because the rest of the graphics work cannot be tested: nothing
 * in CI can look at a picture. The import path, though, is ordinary data
 * handling — a `.glb` goes in, three geometries come out — and all the ways it
 * has broken so far are checkable. Chiefly: a material renamed in Blender
 * silently empties a slot, and the unit loses its team colour or its lights
 * with no error anywhere.
 */

const MODELS = resolve(__dirname, '../assets/models');

const parse = async (name: string): Promise<THREE.Group> => {
  const buffer = readFileSync(resolve(MODELS, `${name}.glb`));
  const loader = new GLTFLoader();
  const array = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
  return await new Promise((ok, fail) => {
    loader.parse(array, '', (gltf) => ok(gltf.scene), fail);
  });
};

const triangles = (geometry: THREE.BufferGeometry): number => {
  const index = geometry.getIndex();
  return index === null ? geometry.attributes.position!.count / 3 : index.count / 3;
};

const built = existsSync(resolve(MODELS, 'tank.glb'));

/** Every converted vehicle, with the envelope the simulation assumes for it. */
const VEHICLES = [
  { name: 'tank', minTris: 8000, width: [2, 4], depth: [4, 9], height: 4.5 },
  { name: 'scout', minTris: 2000, width: [1.5, 3], depth: [2.5, 5], height: 4.0 },
  { name: 'artillery', minTris: 8000, width: [2, 4], depth: [6, 10], height: 5.0 },
] as const;

describe.runIf(built)('every converted vehicle', () => {
  it.each(VEHICLES)('$name has all its animated parts', async (vehicle) => {
    const parts = await parse(vehicle.name).then(partsFromGltf);

    // A missing slot is silent: the unit simply draws without a turret, or
    // without team colour, and nothing anywhere throws.
    expect(parts.turret, 'turret').not.toBeNull();
    expect(parts.barrel, 'barrel').not.toBeNull();
    expect(triangles(parts.chassis)).toBeGreaterThan(300);

    // No vehicle currently fills the `tracks` slot. Tracks are one continuous
    // band generated from the wheel positions, which cannot be animated by
    // sliding it along the hull — that would drag the whole band off the
    // vehicle. The slot stays wired for link-geometry tracks later.
    expect(parts.tracks, 'tracks').toBeNull();
  });

  it.each(VEHICLES)('$name sits on the ground plane', async (vehicle) => {
    const parts = await parse(vehicle.name).then(partsFromGltf);

    // The renderer draws a unit at `y = terrainHeight` with no offset, so the
    // lowest point has to be y = 0. The first model built here came out 0.81 m
    // high and would have hovered over the terrain — obvious in a screenshot,
    // invisible to every other check. The export measures and corrects it now.
    let lowest = Infinity;
    for (const part of [parts.chassis, parts.accent, parts.tracks]) {
      if (part === null || triangles(part) === 0) continue;
      part.computeBoundingBox();
      lowest = Math.min(lowest, part.boundingBox!.min.y);
    }
    expect(lowest).toBeCloseTo(0, 2);
  });

  it.each(VEHICLES)('$name keeps the footprint the simulation expects', async (v) => {
    const parts = await parse(v.name).then(partsFromGltf);
    const box = new THREE.Box3();
    for (const part of [parts.chassis, parts.accent, parts.turret, parts.barrel]) {
      if (part === null || triangles(part) === 0) continue;
      part.computeBoundingBox();
      box.union(part.boundingBox!);
    }

    // A model exported at the wrong scale looks fine on its own and wrong
    // beside everything else, because the sim never consults the model.
    expect(box.max.x - box.min.x).toBeGreaterThan(v.width[0]);
    expect(box.max.x - box.min.x).toBeLessThan(v.width[1]);
    expect(box.max.z - box.min.z).toBeGreaterThan(v.depth[0]);
    expect(box.max.z - box.min.z).toBeLessThan(v.depth[1]);
    expect(box.max.y).toBeLessThan(v.height);
  });

  it.each(VEHICLES)('$name is free of runaway geometry', async (vehicle) => {
    const parts = await parse(vehicle.name).then(partsFromGltf);

    // A Boolean on a non-manifold solid once put the artillery's muzzle brake
    // 8.5 x 10^19 metres from the origin, and the build reported success. The
    // Blender side now refuses to export that; this is the belt to its braces,
    // because a single stray vertex inflates the bounding sphere and the whole
    // army culls as one object.
    for (const part of [parts.chassis, parts.turret, parts.barrel, parts.tracks]) {
      if (part === null) continue;
      const position = part.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        expect(Math.abs(position.getX(i))).toBeLessThan(200);
        expect(Math.abs(position.getY(i))).toBeLessThan(200);
        expect(Math.abs(position.getZ(i))).toBeLessThan(200);
      }
    }
  });

  it.each(VEHICLES)('$name carries a turret pivot inside the file', async (vehicle) => {
    const parts = await parse(vehicle.name).then(partsFromGltf);

    // The pivot is authored in model space and the export shifts the model down
    // onto the ground plane. Were the pivot not shifted with it, the turret
    // would rotate about a point in mid-air — a wobble rather than a spin, and
    // subtle enough to ship.
    const [pivotX, pivotY] = parts.turretPivot;
    parts.turret!.computeBoundingBox();
    const turretBox = parts.turret!.boundingBox!;
    expect(pivotY).toBeGreaterThan(turretBox.min.y - 0.6);
    expect(pivotY).toBeLessThan(turretBox.max.y);
    // Centred, so the turret spins rather than swinging through an arc.
    expect(pivotX).toBeCloseTo(0, 2);
  });
});

describe.runIf(built)('baked models', () => {
  it('splits the tank into all three material slots', async () => {
    const parts = await parse('tank').then(partsFromGltf);

    // Every slot has to be populated. An empty accent slot means no team
    // colour; an empty glow slot means no lights. Neither throws on its own.
    expect(triangles(parts.chassis)).toBeGreaterThan(1000);
    expect(triangles(parts.accent)).toBeGreaterThan(100);
    expect(triangles(parts.glow)).toBeGreaterThan(10);
  });

  it('is denser than the primitive model it replaces', async () => {
    const parts = await parse('tank').then(partsFromGltf);
    const total =
      triangles(parts.chassis) + triangles(parts.accent) + triangles(parts.glow);

    // The whole reason for the Blender pipeline. If a change to the build
    // script quietly drops the bevels, the count collapses and this catches it.
    expect(total).toBeGreaterThan(8000);
  });

  it('exports vertex normals, without which nothing is shaded', async () => {
    const parts = await parse('tank').then(partsFromGltf);
    const normals = parts.chassis.getAttribute('normal');
    expect(normals).toBeDefined();
    expect(normals!.count).toBe(parts.chassis.getAttribute('position')!.count);

    // Unit length, or the lighting comes out dim and blotchy.
    for (let i = 0; i < Math.min(normals!.count, 200); i++) {
      const length = Math.hypot(normals!.getX(i), normals!.getY(i), normals!.getZ(i));
      expect(length).toBeCloseTo(1, 2);
    }
  });
});
