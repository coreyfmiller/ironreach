import * as THREE from 'three';

import { isPassableAt, sampleGradient, sampleHeight, type Heightfield } from '@sim/heightfield';
import { mulberry32 } from '@sim/rng';
import type { Vec2 } from '@sim/vec2';

/**
 * Environment scatter: boulders, rocks and scrub.
 *
 * The largest remaining reason the game looked unfinished, and it has nothing
 * to do with lighting or materials. An empty field is an empty field however
 * well it is lit. Real ground has *stuff* on it, and the eye reads density of
 * incidental detail as production value far more readily than it reads shader
 * quality.
 *
 * Several hundred props, all instanced, cost four draw calls and transform how
 * populated the world looks. They are also what gives a low-relief map a sense
 * of scale: with gentle terrain there is nothing to judge distance against until
 * objects of known size are strewn across it.
 *
 * Everything is placed deterministically from the map seed, on passable ground,
 * clear of bases and ore. Props are decoration only and the simulation knows
 * nothing about them, so they can never block a unit or a building.
 */

const MAX_PER_KIND = 900;

export interface Scatter {
  readonly group: THREE.Group;
  /** Prop materials, exposed so the fog of war can hook into them. */
  readonly materials: THREE.Material[];
  dispose: () => void;
}

/** Irregular low-poly boulder. Flat shaded, so every facet catches light. */
const boulderGeometry = (detail: number, seed: number): THREE.BufferGeometry => {
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  const rng = mulberry32(seed);
  const position = geometry.attributes.position as THREE.BufferAttribute;

  // Push each vertex in or out a little, so no two boulders share a silhouette
  // and none of them read as a sphere.
  for (let i = 0; i < position.count; i++) {
    const scale = 0.68 + rng() * 0.52;
    position.setXYZ(
      i,
      position.getX(i) * scale,
      position.getY(i) * scale * 0.72,
      position.getZ(i) * scale,
    );
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
};

/** Spiky low shrub, built from a few crossed cones. */
const scrubGeometry = (): THREE.BufferGeometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const vertex = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const cone = new THREE.ConeGeometry(0.34, 1.1 + (i % 2) * 0.4, 4);
    matrix.compose(
      new THREE.Vector3(Math.cos(angle) * 0.3, 0.5, Math.sin(angle) * 0.3),
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(Math.cos(angle) * 0.4, angle, Math.sin(angle) * 0.4),
      ),
      new THREE.Vector3(1, 1, 1),
    );
    normalMatrix.getNormalMatrix(matrix);

    const source = cone.toNonIndexed();
    const pos = source.attributes.position as THREE.BufferAttribute;
    const nrm = source.attributes.normal as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      vertex.fromBufferAttribute(pos, v).applyMatrix4(matrix);
      positions.push(vertex.x, vertex.y, vertex.z);
      normal.fromBufferAttribute(nrm, v).applyMatrix3(normalMatrix).normalize();
      normals.push(normal.x, normal.y, normal.z);
    }
    source.dispose();
    cone.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.computeBoundingSphere();
  return geometry;
};

interface ScatterKind {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  count: number;
  minScale: number;
  maxScale: number;
  /** Bias toward steeper ground, where loose rock naturally collects. */
  slopeAffinity: number;
  /** Sink into the ground slightly, so nothing looks placed on top of it. */
  sink: number;
  tints: THREE.Color[];
}

export const createScatter = (
  scene: THREE.Scene,
  field: Heightfield,
  seed: number,
  keepClearOf: readonly Vec2[],
): Scatter => {
  const rng = mulberry32(seed * 104729 + 7);
  const group = new THREE.Group();
  group.name = 'scatter';

  const rockMaterial = new THREE.MeshStandardMaterial({
    roughness: 0.92,
    metalness: 0.04,
    flatShading: true,
    envMapIntensity: 0.55,
  });
  const scrubMaterial = new THREE.MeshStandardMaterial({
    roughness: 1,
    metalness: 0,
    flatShading: true,
    envMapIntensity: 0.3,
  });

  const kinds: ScatterKind[] = [
    {
      // Large landmark boulders. Few, big, and the main thing giving scale.
      geometry: boulderGeometry(1, 11),
      material: rockMaterial,
      count: 170,
      minScale: 1.6,
      maxScale: 3.4,
      slopeAffinity: 0.5,
      sink: 0.35,
      tints: [
        new THREE.Color(0x6d6760),
        new THREE.Color(0x5d574f),
        new THREE.Color(0x7a7268),
      ],
    },
    {
      // Mid rocks, the workhorse of the set.
      geometry: boulderGeometry(0, 23),
      material: rockMaterial,
      count: 520,
      minScale: 0.5,
      maxScale: 1.4,
      slopeAffinity: 0.65,
      sink: 0.2,
      tints: [
        new THREE.Color(0x6a635b),
        new THREE.Color(0x766d62),
        new THREE.Color(0x585249),
      ],
    },
    {
      // Small stones and debris, scattered widely to break up bare ground.
      geometry: boulderGeometry(0, 31),
      material: rockMaterial,
      count: 760,
      minScale: 0.22,
      maxScale: 0.5,
      slopeAffinity: 0.3,
      sink: 0.1,
      tints: [new THREE.Color(0x716a61), new THREE.Color(0x635c54)],
    },
    {
      // Dry scrub, which adds the only organic shape in the scene.
      geometry: scrubGeometry(),
      material: scrubMaterial,
      count: 620,
      minScale: 0.55,
      maxScale: 1.25,
      slopeAffinity: -0.35,
      sink: 0.25,
      tints: [
        new THREE.Color(0x5c6137),
        new THREE.Color(0x6e6b3c),
        new THREE.Color(0x4b5130),
      ],
    },
  ];

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler();

  const half = field.size / 2 - 4;
  const clearance = 16;

  for (const kind of kinds) {
    const mesh = new THREE.InstancedMesh(
      kind.geometry,
      kind.material,
      Math.min(kind.count, MAX_PER_KIND),
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    let placed = 0;
    let attempts = 0;
    const limit = kind.count * 14;

    while (placed < kind.count && attempts < limit) {
      attempts++;
      const x = (rng() * 2 - 1) * half;
      const z = (rng() * 2 - 1) * half;

      if (!isPassableAt(field, x, z)) continue;

      // Keep bases and ore clear, so nothing is visually buried or looks like
      // it is blocking ground that units will drive straight through.
      let tooClose = false;
      for (const spot of keepClearOf) {
        if (Math.hypot(spot.x - x, spot.z - z) < clearance) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      // Slope affinity: loose rock gathers on slopes, scrub prefers the flats.
      const gradient = sampleGradient(field, x, z);
      const slopeBias = 0.5 + kind.slopeAffinity * (gradient * 4 - 0.5);
      if (rng() > Math.max(0.08, Math.min(1, slopeBias))) continue;

      const size = kind.minScale + rng() * (kind.maxScale - kind.minScale);
      position.set(x, sampleHeight(field, x, z) - kind.sink * size, z);
      euler.set(
        (rng() - 0.5) * 0.35,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.35,
      );
      quaternion.setFromEuler(euler);
      // Non-uniform scale, so even identical geometry reads as varied.
      scale.set(size, size * (0.75 + rng() * 0.5), size);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(placed, matrix);

      const tint = kind.tints[Math.floor(rng() * kind.tints.length)];
      if (tint !== undefined) mesh.setColorAt(placed, tint);
      placed++;
    }

    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
  }

  scene.add(group);

  return {
    group,
    materials: [rockMaterial, scrubMaterial],
    dispose: () => {
      scene.remove(group);
      for (const kind of kinds) {
        kind.geometry.dispose();
        kind.material.dispose();
      }
      for (const child of group.children) {
        if (child instanceof THREE.InstancedMesh) child.dispose();
      }
    },
  };
};
