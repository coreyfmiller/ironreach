import * as THREE from 'three';

import { GRID, type Heightfield } from '@sim/heightfield';

import {
  createGroundNormalMap,
  createMacroVariation,
  createRoughnessMap,
  createTerrainAlbedo,
} from './textures';

/**
 * Terrain mesh built from the simulation's heightfield.
 *
 * The renderer does not own the ground, it reads it. There is one heightfield,
 * the simulation generates it, and this draws whatever is in it. Any other
 * arrangement ends with the picture and the pathfinding disagreeing about where
 * the cliff is, which is the kind of bug that eats a week.
 *
 * Surface colour is derived from the same gradient array that decides
 * passability, so steep ground reads as rock because it *is* impassable, not
 * because someone painted it that way. Terrain you can't drive on should be
 * obvious at a glance; Command & Conquer got that right and it's worth keeping.
 */

/**
 * Palette.
 *
 * Deliberately desaturated and earthy. Saturated greens read as a golf course
 * and fight the dust of everything else, and they make the team colours — which
 * carry actual information — harder to pick out.
 */
const LOWLAND = new THREE.Color(0x4f5c3c);
const HIGHLAND = new THREE.Color(0x7d7455);
const ROCK = new THREE.Color(0x5b534a);
const CLIFF = new THREE.Color(0x3c3630);
/** Dry, bleached tint on the very highest ground. */
const PEAK = new THREE.Color(0x9a9178);

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
};

export interface Terrain {
  mesh: THREE.Mesh;
  /** Ground materials, exposed so the fog of war can hook into them. */
  materials: THREE.Material[];
  /** Land continuing past the playable edge. See `createApron`. */
  apron: THREE.Mesh;
  dispose: () => void;
}

/**
 * Ground extending well past the playable area.
 *
 * The playable terrain is a finite square, and at any useful zoom the camera
 * sees past its edge to the sky behind. That read on screen as a bright white
 * haze creeping in from the corners — it looked like fog and was reported as
 * fog, but it was the horizon showing through a hole in the floor.
 *
 * A large, flat, slightly darker plane sitting just below the terrain's mean
 * height closes the hole. It is not walkable and the simulation knows nothing
 * about it; it exists so the world has a horizon instead of an edge.
 */
const createApron = (field: Heightfield): THREE.Mesh => {
  let total = 0;
  for (const h of field.heights) total += h;
  const meanHeight = total / field.heights.length;

  const geometry = new THREE.PlaneGeometry(field.size * 6, field.size * 6, 1, 1);
  geometry.rotateX(-Math.PI / 2);

  const material = new THREE.MeshStandardMaterial({
    // Darker and flatter than the playable ground, so the boundary reads as
    // distance rather than as a seam.
    color: 0x3f4733,
    roughness: 1,
    metalness: 0,
    envMapIntensity: 0.25,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'apron';
  mesh.position.y = meanHeight - 1.2;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  // Drawn first, so the playable terrain always wins any depth argument at the
  // seam.
  mesh.renderOrder = -1;
  return mesh;
};

export const createTerrain = (field: Heightfield): Terrain => {
  const segments = GRID - 1;
  const geometry = new THREE.PlaneGeometry(
    field.size,
    field.size,
    segments,
    segments,
  );
  geometry.rotateX(-Math.PI / 2);

  // After the rotation, plane vertex i maps exactly onto heightfield index i:
  // both are row-major, both start at the negative corner, both step by one
  // cell. That is why the grid resolutions are kept identical.
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(position.count * 3);
  const scratch = new THREE.Color();

  for (let i = 0; i < position.count; i++) {
    const height = field.heights[i] ?? 0;
    const gradient = field.gradient[i] ?? 0;
    position.setY(i, height);

    // Colour bands retuned for the map's actual relief, which is roughly plus
    // or minus 5 m after flattening. The previous thresholds were set for 27 m
    // terrain and barely fired at all on this, which is part of why the ground
    // read as one flat wash of green.
    const elevation = smoothstep(-4.5, 4.5, height);
    scratch.copy(LOWLAND).lerp(HIGHLAND, elevation);
    scratch.lerp(PEAK, smoothstep(3.5, 7, height) * 0.8);

    // Rock takes over as the slope steepens, so the eye can read a rise as a
    // rise. The thresholds are low because gentle terrain has gentle gradients.
    const rockiness = smoothstep(0.12, 0.34, gradient);
    scratch.lerp(ROCK, rockiness);
    if (field.passable[i] !== 1) {
      scratch.lerp(CLIFF, 0.55);
    }

    // Per-vertex tint variation. Without it the colour ramp produces visible
    // bands across a long slope, because the eye is very good at spotting a
    // smooth gradient in nature and deciding it is artificial.
    const jitter = 0.94 + ((i * 2654435761) % 1000) / 1000 * 0.12;
    scratch.multiplyScalar(jitter);

    colors[i * 3] = scratch.r;
    colors[i * 3 + 1] = scratch.g;
    colors[i * 3 + 2] = scratch.b;
  }

  position.needsUpdate = true;
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  // Surface detail. The mesh resolution is 2 m per vertex, so anything finer
  // than that — grain, grit, the texture of rock — has to come from a normal
  // map or the ground reads as a smooth clay model however good the lighting
  // is. Generated rather than downloaded; see `textures.ts`.
  const normalMap = createGroundNormalMap(512);
  const roughnessMap = createRoughnessMap(512);

  // Tiled far more densely than the terrain mesh. Repeating every 8 m keeps the
  // grain at a believable physical size instead of smeared across a hillside.
  const detailRepeat = field.size / 8;
  normalMap.repeat.set(detailRepeat, detailRepeat);
  roughnessMap.repeat.set(detailRepeat * 0.5, detailRepeat * 0.5);

  // Three ground materials, blended per pixel by slope and height.
  //
  // Grass on flat low ground, dirt on the transitions, rock wherever the
  // surface tips over. The weights come from the surface itself rather than
  // from a painted splat map, so they stay correct on any generated map.
  const grassMap = createTerrainAlbedo(
    { shadow: 0x2f3a1d, base: 0x4a5a2b, highlight: 0x6e7c3d, patchPeriod: 5 },
    512,
    11,
  );
  const dirtMap = createTerrainAlbedo(
    {
      shadow: 0x3b2f22,
      base: 0x5a4733,
      highlight: 0x7d6549,
      patchPeriod: 7,
      speckle: 0.26,
    },
    512,
    23,
  );
  const rockMap = createTerrainAlbedo(
    {
      shadow: 0x33332f,
      base: 0x55554f,
      highlight: 0x78786f,
      patchPeriod: 4,
      speckle: 0.3,
      grain: 0.1,
    },
    512,
    37,
  );
  const macroMap = createMacroVariation(256);

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap,
    // Restrained. Strong tangent-space normals on near-horizontal ground
    // produce a shimmering crosshatch at a distance.
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap,
    roughness: 1,
    metalness: 0.02,
    // Smooth normals read as landform; flat shading would show the triangles.
    flatShading: false,
    // Picks up the sky, which is what gives shadowed ground its blue cast
    // instead of flat grey.
    envMapIntensity: 0.4,
  });

  /**
   * Blend the ground materials in the shader.
   *
   * `onBeforeCompile` extends Three's physically based shader rather than
   * replacing it, so shadows, image-based lighting and tone mapping all keep
   * working. The weights are computed from world position and world normal,
   * which the vertex stage has to forward because the standard shader only
   * keeps a view-space normal.
   *
   * Two things fight tiling. Each layer is sampled twice at scales that are not
   * multiples of one another and mixed, and a very low frequency variation map
   * modulates brightness over about 140 m. Without the second of those, the
   * ground reads as wallpaper the moment the camera pulls back.
   */
  material.onBeforeCompile = (shader) => {
    shader.uniforms.splatGrass = { value: grassMap };
    shader.uniforms.splatDirt = { value: dirtMap };
    shader.uniforms.splatRock = { value: rockMap };
    shader.uniforms.splatMacro = { value: macroMap };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vSplatPos;
         varying vec3 vSplatNormal;`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
         vSplatNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vSplatPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D splatGrass;
         uniform sampler2D splatDirt;
         uniform sampler2D splatRock;
         uniform sampler2D splatMacro;
         varying vec3 vSplatPos;
         varying vec3 vSplatNormal;
         // Carried from the albedo stage to the roughness stage, which runs
         // later in the same function.
         float gRockWeight;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         {
           vec2 uvNear = vSplatPos.xz / 6.0;
           vec2 uvFar = vSplatPos.xz / 23.0;
           float macro = texture2D(splatMacro, vSplatPos.xz / 140.0).r;

           vec3 grass = mix(
             texture2D(splatGrass, uvNear).rgb,
             texture2D(splatGrass, uvFar).rgb, 0.45);
           vec3 dirt = mix(
             texture2D(splatDirt, uvNear * 1.37).rgb,
             texture2D(splatDirt, uvFar * 0.8).rgb, 0.45);
           vec3 rock = mix(
             texture2D(splatRock, uvNear * 0.61).rgb,
             texture2D(splatRock, uvFar * 1.2).rgb, 0.4);

           // Slope drives rock. The thresholds are low because this terrain is
           // deliberately gentle; on a 9 m relief a 0.3 gradient is a cliff.
           float slope = 1.0 - clamp(vSplatNormal.y, 0.0, 1.0);
           gRockWeight = smoothstep(0.08, 0.26, slope);

           // Dirt collects on the higher flats and wherever the macro field
           // says so, which keeps the grass line from being a clean contour.
           float dirtWeight = (1.0 - gRockWeight) *
             smoothstep(-1.5, 3.0, vSplatPos.y + (macro - 0.5) * 4.0);
           float grassWeight = max(1.0 - gRockWeight - dirtWeight, 0.0);

           vec3 ground = grass * grassWeight + dirt * dirtWeight + rock * gRockWeight;
           ground *= 0.84 + macro * 0.32;

           // The vertex colours still carry the elevation banding. Kept as a
           // gentle tint rather than the colour itself, so the textures lead.
           diffuseColor.rgb = ground * mix(vec3(1.0), diffuseColor.rgb * 1.55, 0.4);
         }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         // Exposed rock is a touch less rough than loose ground, which gives
         // ridgelines a faint sheen under the low sun and separates them from
         // the fields either side.
         roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.78, gRockWeight);`,
      );
  };

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  // Hills casting into valleys is most of what sells the relief.
  mesh.castShadow = true;

  const apron = createApron(field);

  return {
    mesh,
    materials: [material, apron.material as THREE.Material],
    apron,
    dispose: () => {
      geometry.dispose();
      material.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      grassMap.dispose();
      dirtMap.dispose();
      rockMap.dispose();
      macroMap.dispose();
      apron.geometry.dispose();
      (apron.material as THREE.Material).dispose();
    },
  };
};
