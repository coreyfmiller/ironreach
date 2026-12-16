import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

/**
 * Atmosphere and image-based lighting.
 *
 * This is the single largest change available to how the game looks, and it is
 * not really about the sky. A flat background colour means every metal surface
 * reflects nothing, so physically based materials fall back to looking like
 * flat plastic no matter what roughness they are given.
 *
 * Rendering a physical sky once, convolving it into an environment map and
 * handing that to the scene gives every material something to reflect. Armour
 * picks up a cool sky tint on top and a warm bounce near the horizon, which is
 * most of the difference between "3D shapes" and "objects in a place".
 *
 * The sky is generated, never downloaded: no HDRI to licence or ship.
 */

/** Sun elevation and azimuth, in degrees. Late afternoon reads best on terrain. */
const SUN_ELEVATION = 24;
const SUN_AZIMUTH = 142;

export interface SkyRig {
  readonly mesh: THREE.Mesh;
  /** Direction toward the sun, for aiming the key light. */
  readonly sunDirection: THREE.Vector3;
  /** Colour the sun should be, given how low it sits. */
  readonly sunColour: THREE.Color;
  readonly environment: THREE.Texture;
  dispose: () => void;
}

export const createSky = (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): SkyRig => {
  const sky = new Sky();
  // Big enough to sit outside the camera's far plane at any zoom.
  sky.scale.setScalar(45000);

  // Shader uniform records are indexed types, so each lookup is nullable under
  // `noUncheckedIndexedAccess`. One checked accessor beats a scatter of
  // assertions, and it fails loudly if a uniform name ever changes upstream.
  const setUniform = (name: string, value: number): void => {
    const uniform = sky.material.uniforms[name];
    if (uniform === undefined) throw new Error(`Sky has no uniform "${name}"`);
    uniform.value = value;
  };

  // Hazy but not soupy. High turbidity buries the terrain in washed-out grey;
  // low turbidity gives a hard sci-fi blue that fights the dusty palette.
  setUniform('turbidity', 6);
  setUniform('rayleigh', 1.8);
  setUniform('mieCoefficient', 0.006);
  setUniform('mieDirectionalG', 0.82);

  const phi = THREE.MathUtils.degToRad(90 - SUN_ELEVATION);
  const theta = THREE.MathUtils.degToRad(SUN_AZIMUTH);
  const sunDirection = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);

  const sunUniform = sky.material.uniforms.sunPosition;
  if (sunUniform === undefined) throw new Error('Sky has no sunPosition uniform');
  (sunUniform.value as THREE.Vector3).copy(sunDirection);

  scene.add(sky);

  // Convolve the sky into a prefiltered radiance map. Done once: the sun does
  // not move, so there is nothing to update per frame.
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const target = pmrem.fromScene(scene as unknown as THREE.Scene, 0.04);
  scene.environment = target.texture;
  // Modest, or every surface turns into a mirror of the sky.
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  // Low sun means warm, slightly orange light. Derived from elevation so the
  // constant above is the only thing to tune.
  const warmth = THREE.MathUtils.clamp(1 - SUN_ELEVATION / 60, 0, 1);
  const sunColour = new THREE.Color().setHSL(
    0.09 - warmth * 0.025,
    0.35 + warmth * 0.3,
    0.72,
  );

  return {
    mesh: sky,
    sunDirection,
    sunColour,
    environment: target.texture,
    dispose: () => {
      scene.remove(sky);
      sky.geometry.dispose();
      sky.material.dispose();
      target.dispose();
      scene.environment = null;
    },
  };
};
