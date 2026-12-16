import * as THREE from 'three';

import { MAP_SIZE } from '@sim/constants';
import { EXPLORED, UNEXPLORED, type VisionGrid } from '@sim/vision';

/**
 * Drawing the fog of war.
 *
 * The visibility grid is uploaded as a one-channel texture and sampled by the
 * ground materials, which darken themselves accordingly. Doing it in the shader
 * rather than as an overlay plane matters on terrain with relief: a flat black
 * quad hovering above hills either clips through the high ground or floats
 * above the low ground, and there is no height that avoids both.
 *
 * The texture is filtered linearly, so the fog boundary is a soft gradient
 * rather than a staircase of 4 m squares. That single setting is most of the
 * difference between fog that looks deliberate and fog that looks like a bug.
 */

/**
 * How dark remembered-but-unwatched ground goes.
 *
 * Raised from 0.42. Ground you have scouted should read as *yours but
 * unwatched* — you know the terrain, you do not know what is standing on it.
 * At 0.42 it read as half-off instead, which made two thirds of a scouted map
 * look broken rather than unobserved.
 */
const EXPLORED_DIM = 0.66;

/**
 * How dark never-seen ground goes.
 *
 * Raised from 0.07, which was effectively black. With a starting base seeing
 * roughly 60 m of a 680 m map, that meant about 85% of every frame was an
 * unlit void: no amount of work on terrain, models or lighting shows through
 * ground that is being multiplied by 0.07. Fog should hide *information*, not
 * the game.
 */
const UNEXPLORED_DIM = 0.3;

export interface FogView {
  readonly texture: THREE.DataTexture;
  /** Hook a ground material up to the fog. Call once per material. */
  attach: (material: THREE.Material) => void;
  /** Push the latest visibility into the texture. */
  update: (grid: VisionGrid) => void;
  dispose: () => void;
}

export const createFogView = (grid: VisionGrid): FogView => {
  const size = grid.resolution;
  const data = new Uint8Array(size * size);
  const texture = new THREE.DataTexture(
    data,
    size,
    size,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  /** Materials fog has hooked, with the hook each already had. */
  const attached: Array<{
    material: THREE.Material;
    previous: THREE.Material['onBeforeCompile'];
  }> = [];

  /**
   * Inject fog sampling into a standard material.
   *
   * `onBeforeCompile` is the supported way to extend Three's built-in materials
   * without reimplementing physically based shading from scratch. The world
   * position is already available to the fragment stage, so the fog lookup is
   * two lines: map XZ into texture space, multiply the lit colour.
   */
  const attach = (material: THREE.Material): void => {
    // Compose with whatever the material already installed.
    //
    // Assigning over `onBeforeCompile` silently discards any earlier hook, and
    // the terrain installs one of its own to blend ground materials. Overwriting
    // it reverted the ground to flat vertex colours with no error anywhere —
    // the shader still compiled, it just stopped doing half its job.
    const existing = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      existing?.call(material, shader, renderer);
      shader.uniforms.fogMap = { value: texture };
      shader.uniforms.fogMapSize = { value: MAP_SIZE };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vFogWorldPos;`,
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vFogWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D fogMap;
           uniform float fogMapSize;
           varying vec3 vFogWorldPos;`,
        )
        .replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
           vec2 fogUv = (vFogWorldPos.xz / fogMapSize) + 0.5;
           float seen = texture2D(fogMap, clamp(fogUv, 0.0, 1.0)).r;
           gl_FragColor.rgb *= seen;`,
        );
    };
    material.needsUpdate = true;
    attached.push({ material, previous: existing });
  };

  const update = (source: VisionGrid): void => {
    const state = source.state;
    for (let i = 0; i < data.length; i++) {
      const s = state[i] ?? UNEXPLORED;
      data[i] =
        s === UNEXPLORED
          ? Math.round(UNEXPLORED_DIM * 255)
          : s === EXPLORED
            ? Math.round(EXPLORED_DIM * 255)
            : 255;
    }
    texture.needsUpdate = true;
  };

  return {
    texture,
    attach,
    update,
    dispose: () => {
      texture.dispose();
      for (const { material, previous } of attached) {
        // Put back what was there rather than clearing it, or tearing down the
        // fog would also strip the terrain's ground blending.
        material.onBeforeCompile = previous;
        material.needsUpdate = true;
      }
      attached.length = 0;
    },
  };
};
