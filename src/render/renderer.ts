import * as THREE from 'three';

import { createSky, type SkyRig } from './sky';

/**
 * Renderer, scene and lighting.
 *
 * Three lights, each doing a specific job, which is the whole trick to making
 * a generated scene look deliberate rather than lit by accident:
 *
 * **Key**, a warm low sun, casts the shadows. Everything about the relief of
 * the terrain is legible because of this one.
 *
 * **Sky fill**, cool and from above, keeps shadowed faces readable. Without it
 * shadows go to near-black and the ambient occlusion pass has nothing to darken.
 *
 * **Bounce**, a dim warm light from below and behind the sun, fakes the light
 * coming back off the ground. It is the difference between a model sitting on
 * terrain and a model pasted over it.
 *
 * Tone mapping is handled by the post-processing output pass, not here, or it
 * would be applied twice.
 */
export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  sky: SkyRig;
  dispose: () => void;
}

export const createStage = (mount: HTMLElement): Stage => {
  const renderer = new THREE.WebGLRenderer({
    // Anti-aliasing comes from SMAA in the composer; MSAA here does nothing
    // once rendering goes through render targets.
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(mount.clientWidth, mount.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // Tone mapping MUST be set here even though the OutputPass applies it, because
  // OutputPass reads the setting off the renderer. Leaving this as NoToneMapping
  // means nothing maps the physical sky's HDR values — which run far above 1.0 —
  // down to displayable range, so the sky clips to white, the environment map
  // convolved from it is white, and every surface in the scene gets bleached by
  // white ambient light. The result looks like dense fog and is not fog at all.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  mount.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    45,
    mount.clientWidth / mount.clientHeight,
    0.5,
    4000,
  );

  const sky = createSky(renderer, scene);

  // No scene fog. Even a very light exponential haze flattened the battlefield
  // into a grey sheet at this map size, and it was the first thing that looked
  // wrong on screen. Distance now reads from scale and shadow instead.

  // --- key light -------------------------------------------------------
  const sun = new THREE.DirectionalLight(sky.sunColour, 3.1);
  sun.position.copy(sky.sunDirection).multiplyScalar(140);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  // Tight frustum around the playable area. Widening it coarsens the shadow
  // texels until they shimmer as the camera moves.
  sun.shadow.camera.left = -200;
  sun.shadow.camera.right = 200;
  sun.shadow.camera.top = 200;
  sun.shadow.camera.bottom = -200;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 620;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(sun);
  scene.add(sun.target);

  // --- sky fill --------------------------------------------------------
  const fill = new THREE.HemisphereLight(0x9fc4e8, 0x4a4236, 0.85);
  scene.add(fill);

  // --- ground bounce ---------------------------------------------------
  const bounce = new THREE.DirectionalLight(0xffd9a8, 0.5);
  bounce.position
    .copy(sky.sunDirection)
    .multiplyScalar(-90)
    .setY(-24);
  scene.add(bounce);

  const onResize = (): void => {
    const width = mount.clientWidth;
    const height = mount.clientHeight;
    if (width === 0 || height === 0) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  };
  window.addEventListener('resize', onResize);

  const dispose = (): void => {
    window.removeEventListener('resize', onResize);
    sky.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  };

  return { renderer, scene, camera, sun, sky, dispose };
};
