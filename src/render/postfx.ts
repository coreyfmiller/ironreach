import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js';

/**
 * Post-processing.
 *
 * The largest visual multiplier per line of code in the whole renderer, and the
 * passes are doing specific jobs rather than being piled on for their own sake:
 *
 * **Ambient occlusion** is the important one. Without contact darkening every
 * object reads as hovering a few centimetres above the ground, which is exactly
 * how the game looked. Ground-truth AO is used rather than plain SSAO because
 * it handles the shallow creases of a heightfield without the halo artefacts
 * SSAO leaves around silhouettes.
 *
 * **Bloom** exists for the tracers and explosions. Those are emissive and were
 * previously just bright lines; a glow is what sells them as light rather than
 * as paint. Thresholded high so terrain and armour do not smear.
 *
 * **SMAA** because enabling MSAA on the renderer stops working the moment
 * rendering goes through a composer, and jagged silhouettes against a bright
 * sky are the most visible aliasing there is.
 *
 * **Vignette** last, very gently, to stop the eye drifting to the corners.
 */

export interface PostFx {
  readonly composer: EffectComposer;
  render: (dt: number) => void;
  setSize: (width: number, height: number) => void;
  /** Turn the expensive passes off, for a slow machine. */
  setQuality: (high: boolean) => void;
  dispose: () => void;
}

export const createPostFx = (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): PostFx => {
  const composer = new EffectComposer(renderer);
  composer.setSize(width, height);
  composer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const gtao = new GTAOPass(scene, camera, width, height);
  // Radius is in world units. The map is hundreds of metres across but the
  // features that need grounding — a tank on a hillside, a building footprint —
  // are a couple of metres, so the radius is tuned to those, not to the map.
  gtao.updateGtaoMaterial({
    radius: 1.6,
    distanceExponent: 1.2,
    thickness: 1.4,
    scale: 1.1,
    samples: 16,
  });
  gtao.blendIntensity = 0.85;
  composer.addPass(gtao);

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    0.38, // strength
    0.45, // radius
    0.9, // threshold: only genuinely bright things glow
  );
  composer.addPass(bloom);

  const vignette = new ShaderPass(VignetteShader);
  const setVignette = (name: string, value: number): void => {
    const uniform = vignette.uniforms[name];
    if (uniform !== undefined) uniform.value = value;
  };
  setVignette('offset', 1.08);
  setVignette('darkness', 1.15);
  composer.addPass(vignette);

  const smaa = new SMAAPass();
  composer.addPass(smaa);

  // Converts from linear working space to sRGB and applies tone mapping. Has
  // to be last, and the renderer's own tone mapping must stay out of the way.
  const output = new OutputPass();
  composer.addPass(output);

  let highQuality = true;

  const setQuality = (high: boolean): void => {
    highQuality = high;
    gtao.enabled = high;
    bloom.enabled = high;
    smaa.enabled = high;
  };

  return {
    composer,
    render: (dt: number) => composer.render(dt),
    setSize: (w: number, h: number) => {
      composer.setSize(w, h);
      gtao.setSize(w, h);
      bloom.setSize(w, h);
      void highQuality;
    },
    setQuality,
    dispose: () => {
      gtao.dispose();
      bloom.dispose();
      smaa.dispose();
      vignette.dispose?.();
      output.dispose?.();
      composer.dispose();
    },
  };
};
