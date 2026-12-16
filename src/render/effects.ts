import * as THREE from 'three';

import { sampleHeight, type Heightfield } from '@sim/heightfield';
import type { SimEvent } from '@sim/events';

/**
 * Tracers, explosions, smoke and dust.
 *
 * ## The bug this replaces
 *
 * The previous version drew every particle with a solid, normally-blended
 * material and "faded" it by multiplying its colour toward black. That fades
 * nothing. A black sphere is just as opaque as a bright one, so every explosion
 * and every puff of dust ended as a **large black ball** sitting in the scene —
 * which is exactly what it looked like.
 *
 * Fire, flash and debris are now **additively blended**. Additive blending adds
 * light to what is behind it, so black contributes nothing at all: fading a
 * colour to black on an additive material genuinely fades it out. That one
 * change is the whole fix, and it is why the same material cannot also do smoke.
 *
 * ## Why an explosion needs layers
 *
 * One expanding sphere reads as a bubble. A real blast is several things on
 * different clocks, and copying that structure is most of what makes it
 * convincing:
 *
 *  - a **flash**, very brief and very bright, gone in a tenth of a second
 *  - a **fireball**, slower, expanding and cooling from white through orange
 *  - **debris**, thrown outward on ballistic arcs under gravity
 *  - **smoke**, the slowest layer, rising and swelling after the fire has gone
 *  - a **shockwave ring** flat on the ground, which sells the scale
 *
 * Smoke is the one layer that cannot be additive — adding grey light to a scene
 * makes fog, not smoke. It uses a normally-blended dark material and shrinks to
 * nothing instead of darkening, so it dissipates rather than turning into
 * another black ball.
 */

const MAX_TRACERS = 256;
const MAX_GLOW = 512;
const MAX_SMOKE = 256;
const MAX_RINGS = 32;

/** Tracers are brief. Long ones read as lasers rather than shellfire. */
const TRACER_LIFETIME = 0.1;

interface Tracer {
  from: THREE.Vector3;
  to: THREE.Vector3;
  age: number;
  colour: THREE.Color;
}

/** An additive particle: fire, flash, debris, spark. */
interface Glow {
  at: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  lifetime: number;
  startRadius: number;
  endRadius: number;
  /** Colour at birth. Lerped toward `endColour` and dimmed as it ages. */
  colour: THREE.Color;
  endColour: THREE.Color;
  /** Metres per second squared. Debris falls; fire rises slightly. */
  gravity: number;
}

/** A normally-blended smoke puff. Shrinks away rather than darkening. */
interface Smoke {
  at: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  lifetime: number;
  startRadius: number;
  peakRadius: number;
  spin: number;
}

interface Ring {
  at: THREE.Vector3;
  age: number;
  lifetime: number;
  endRadius: number;
}

export interface Effects {
  consume: (events: readonly SimEvent[]) => void;
  /** Kick up dust at a working scoop. Rate limited internally. */
  dust: (x: number, z: number, dt: number) => void;
  update: (dt: number) => void;
  dispose: () => void;
}

const UP = new THREE.Vector3(0, 1, 0);

const WHITE_HOT = new THREE.Color(0xfff6dc);
const FLAME = new THREE.Color(0xff9a3c);
const EMBER = new THREE.Color(0x842000);

export const createEffects = (
  scene: THREE.Scene,
  field: Heightfield,
): Effects => {
  // --- tracers ---------------------------------------------------------
  const tracerPositions = new Float32Array(MAX_TRACERS * 2 * 3);
  const tracerColours = new Float32Array(MAX_TRACERS * 2 * 3);
  const tracerGeometry = new THREE.BufferGeometry();
  tracerGeometry.setAttribute(
    'position',
    new THREE.BufferAttribute(tracerPositions, 3),
  );
  tracerGeometry.setAttribute('color', new THREE.BufferAttribute(tracerColours, 3));
  const tracerMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const tracerLines = new THREE.LineSegments(tracerGeometry, tracerMaterial);
  tracerLines.frustumCulled = false;
  tracerLines.renderOrder = 3;
  scene.add(tracerLines);

  // --- additive glow ---------------------------------------------------
  // Low-poly spheres. At the sizes these reach, extra tessellation is invisible
  // and the facets help the fireball read as turbulent rather than as a bubble.
  const glowGeometry = new THREE.IcosahedronGeometry(1, 1);
  const glowMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    // Must not be tone mapped, or the brightest frames get crushed back into
    // range and the flash loses its punch.
    toneMapped: false,
  });
  const glowMesh = new THREE.InstancedMesh(glowGeometry, glowMaterial, MAX_GLOW);
  glowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glowMesh.frustumCulled = false;
  glowMesh.renderOrder = 4;
  glowMesh.count = 0;
  scene.add(glowMesh);

  // --- smoke -------------------------------------------------------------
  const smokeGeometry = new THREE.IcosahedronGeometry(1, 1);
  const smokeMaterial = new THREE.MeshStandardMaterial({
    color: 0x2b2824,
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    flatShading: true,
  });
  const smokeMesh = new THREE.InstancedMesh(smokeGeometry, smokeMaterial, MAX_SMOKE);
  smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  smokeMesh.frustumCulled = false;
  smokeMesh.renderOrder = 3;
  smokeMesh.count = 0;
  scene.add(smokeMesh);

  // --- shockwave rings ---------------------------------------------------
  const ringGeometry = new THREE.RingGeometry(0.82, 1, 32);
  ringGeometry.rotateX(-Math.PI / 2);
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd9a0,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const ringMesh = new THREE.InstancedMesh(ringGeometry, ringMaterial, MAX_RINGS);
  ringMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  ringMesh.frustumCulled = false;
  ringMesh.renderOrder = 2;
  ringMesh.count = 0;
  scene.add(ringMesh);

  const tracers: Tracer[] = [];
  const glows: Glow[] = [];
  const smokes: Smoke[] = [];
  const rings: Ring[] = [];

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const tint = new THREE.Color();

  const groundAt = (x: number, z: number, lift: number): number =>
    sampleHeight(field, x, z) + lift;

  const addGlow = (g: Glow): void => {
    if (glows.length >= MAX_GLOW) glows.shift();
    glows.push(g);
  };
  const addSmoke = (s: Smoke): void => {
    if (smokes.length >= MAX_SMOKE) smokes.shift();
    smokes.push(s);
  };

  /**
   * A layered blast.
   *
   * `scale` drives every layer together, so a harvester and a refinery share
   * one shape of explosion at different magnitudes rather than needing separate
   * hand-tuned effects.
   */
  const explode = (x: number, y: number, z: number, size: number): void => {
    // Flash: the first two frames, and the only part that is pure white.
    addGlow({
      at: new THREE.Vector3(x, y, z),
      velocity: new THREE.Vector3(),
      age: 0,
      lifetime: 0.11,
      startRadius: size * 0.9,
      endRadius: size * 2.6,
      colour: WHITE_HOT.clone(),
      endColour: FLAME.clone(),
      gravity: 0,
    });

    // Fireball: the body of the explosion, cooling as it expands.
    addGlow({
      at: new THREE.Vector3(x, y, z),
      velocity: new THREE.Vector3(0, size * 0.7, 0),
      age: 0,
      lifetime: 0.42,
      startRadius: size * 0.7,
      endRadius: size * 2.1,
      colour: FLAME.clone(),
      endColour: EMBER.clone(),
      gravity: 1.5,
    });

    // Debris: thrown out on ballistic arcs. The thing that most reads as an
    // explosion having force rather than merely having brightness.
    const shards = Math.round(5 + size * 2.5);
    for (let i = 0; i < shards; i++) {
      const a = (i / shards) * Math.PI * 2 + Math.random() * 0.5;
      const speed = size * (2.6 + Math.random() * 2.4);
      addGlow({
        at: new THREE.Vector3(x, y, z),
        velocity: new THREE.Vector3(
          Math.cos(a) * speed,
          size * (2.4 + Math.random() * 2.2),
          Math.sin(a) * speed,
        ),
        age: 0,
        lifetime: 0.45 + Math.random() * 0.35,
        startRadius: size * 0.16,
        endRadius: size * 0.05,
        colour: WHITE_HOT.clone(),
        endColour: EMBER.clone(),
        gravity: -16,
      });
    }

    // Smoke: outlives the fire, which is what leaves a wreck looking wrecked.
    const puffs = Math.round(2 + size);
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * Math.PI * 2 + 0.6;
      addSmoke({
        at: new THREE.Vector3(
          x + Math.cos(a) * size * 0.4,
          y + size * 0.2,
          z + Math.sin(a) * size * 0.4,
        ),
        velocity: new THREE.Vector3(
          Math.cos(a) * size * 0.5,
          size * (1.1 + Math.random() * 0.6),
          Math.sin(a) * size * 0.5,
        ),
        age: 0,
        lifetime: 1.1 + Math.random() * 0.8 + size * 0.1,
        startRadius: size * 0.4,
        peakRadius: size * (1.1 + Math.random() * 0.5),
        spin: (Math.random() - 0.5) * 2,
      });
    }

    // Ground shockwave.
    if (rings.length < MAX_RINGS) {
      rings.push({
        at: new THREE.Vector3(x, groundAt(x, z, 0.35), z),
        age: 0,
        lifetime: 0.38,
        endRadius: size * 3.4,
      });
    }
  };

  const consume = (events: readonly SimEvent[]): void => {
    for (const event of events) {
      switch (event.kind) {
        case 'shotFired': {
          if (tracers.length >= MAX_TRACERS) tracers.shift();
          // A favoured shot from high ground renders hotter, so the elevation
          // rule has a visible tell rather than living only in the arithmetic.
          const hot = event.multiplier > 1.05;
          tracers.push({
            from: new THREE.Vector3(
              event.from.x,
              groundAt(event.from.x, event.from.z, 1.9),
              event.from.z,
            ),
            to: new THREE.Vector3(
              event.to.x,
              groundAt(event.to.x, event.to.z, 1.4),
              event.to.z,
            ),
            age: 0,
            colour: new THREE.Color(hot ? 0xfff0b0 : 0xffb257),
          });

          // Muzzle flash at the firing end.
          addGlow({
            at: new THREE.Vector3(
              event.from.x,
              groundAt(event.from.x, event.from.z, 1.9),
              event.from.z,
            ),
            velocity: new THREE.Vector3(),
            age: 0,
            lifetime: 0.07,
            startRadius: 0.5,
            endRadius: 0.1,
            colour: WHITE_HOT.clone(),
            endColour: FLAME.clone(),
            gravity: 0,
          });
          break;
        }

        case 'damaged': {
          // Impact: a small spark burst, not a fireball.
          addGlow({
            at: new THREE.Vector3(
              event.at.x,
              groundAt(event.at.x, event.at.z, 1.4),
              event.at.z,
            ),
            velocity: new THREE.Vector3(),
            age: 0,
            lifetime: 0.16,
            startRadius: 0.5,
            endRadius: 1.1,
            colour: WHITE_HOT.clone(),
            endColour: FLAME.clone(),
            gravity: 0,
          });
          for (let i = 0; i < 3; i++) {
            const a = Math.random() * Math.PI * 2;
            addGlow({
              at: new THREE.Vector3(
                event.at.x,
                groundAt(event.at.x, event.at.z, 1.4),
                event.at.z,
              ),
              velocity: new THREE.Vector3(
                Math.cos(a) * 4,
                3 + Math.random() * 3,
                Math.sin(a) * 4,
              ),
              age: 0,
              lifetime: 0.3,
              startRadius: 0.12,
              endRadius: 0.03,
              colour: WHITE_HOT.clone(),
              endColour: EMBER.clone(),
              gravity: -18,
            });
          }
          break;
        }

        case 'destroyed': {
          const big = event.what !== 'harvester' && event.what !== 'combat';
          const size = big ? 3.4 : 1.5;
          explode(
            event.at.x,
            groundAt(event.at.x, event.at.z, big ? 2.2 : 1.2),
            event.at.z,
            size,
          );
          break;
        }

        case 'produced':
          break;
      }
    }
  };

  /**
   * Dust at a digging scoop.
   *
   * Budgeted, or a dozen harvesters working at once would swamp the pool that
   * gunfire needs. Deliberately a smoke puff rather than a glow: thrown earth
   * is not luminous, and adding light at the scoop looked like a small fire.
   */
  let dustBudget = 0;
  const dust = (x: number, z: number, dt: number): void => {
    dustBudget += dt;
    if (dustBudget < 0.1) return;
    dustBudget = 0;

    addSmoke({
      at: new THREE.Vector3(x, groundAt(x, z, 0.35), z),
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 0.8,
        0.9 + Math.random() * 0.5,
        (Math.random() - 0.5) * 0.8,
      ),
      age: 0,
      lifetime: 0.7,
      startRadius: 0.22,
      peakRadius: 0.75,
      spin: (Math.random() - 0.5) * 2,
    });
  };

  const update = (dt: number): void => {
    // --- tracers -----------------------------------------------------
    let vertex = 0;
    for (let i = tracers.length - 1; i >= 0; i--) {
      const tracer = tracers[i];
      if (tracer === undefined) continue;
      tracer.age += dt;
      if (tracer.age >= TRACER_LIFETIME) {
        tracers.splice(i, 1);
        continue;
      }
      if (vertex >= MAX_TRACERS * 2) continue;

      const fade = 1 - tracer.age / TRACER_LIFETIME;
      for (const point of [tracer.from, tracer.to]) {
        tracerPositions[vertex * 3] = point.x;
        tracerPositions[vertex * 3 + 1] = point.y;
        tracerPositions[vertex * 3 + 2] = point.z;
        tracerColours[vertex * 3] = tracer.colour.r * fade;
        tracerColours[vertex * 3 + 1] = tracer.colour.g * fade;
        tracerColours[vertex * 3 + 2] = tracer.colour.b * fade;
        vertex++;
      }
    }
    tracerGeometry.setDrawRange(0, vertex);
    (tracerGeometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (tracerGeometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    // --- additive glow ------------------------------------------------
    let glowCount = 0;
    for (let i = glows.length - 1; i >= 0; i--) {
      const g = glows[i];
      if (g === undefined) continue;
      g.age += dt;
      if (g.age >= g.lifetime) {
        glows.splice(i, 1);
        continue;
      }
      if (glowCount >= MAX_GLOW) continue;

      g.velocity.y += g.gravity * dt;
      g.at.addScaledVector(g.velocity, dt);

      const t = g.age / g.lifetime;
      const radius = g.startRadius + (g.endRadius - g.startRadius) * t;
      position.copy(g.at);
      scale.setScalar(Math.max(radius, 0.001));
      matrix.compose(position, quaternion, scale);
      glowMesh.setMatrixAt(glowCount, matrix);

      // Cool from the birth colour toward the end colour, then dim to nothing.
      // On an additive material, dimming to black *is* fading out — which is
      // the whole reason this material is additive.
      tint.copy(g.colour).lerp(g.endColour, t).multiplyScalar(1 - t * t);
      glowMesh.setColorAt(glowCount, tint);
      glowCount++;
    }
    glowMesh.count = glowCount;
    glowMesh.instanceMatrix.needsUpdate = true;
    if (glowMesh.instanceColor !== null) glowMesh.instanceColor.needsUpdate = true;

    // --- smoke -----------------------------------------------------------
    let smokeCount = 0;
    for (let i = smokes.length - 1; i >= 0; i--) {
      const s = smokes[i];
      if (s === undefined) continue;
      s.age += dt;
      if (s.age >= s.lifetime) {
        smokes.splice(i, 1);
        continue;
      }
      if (smokeCount >= MAX_SMOKE) continue;

      // Drag, so puffs slow as they rise instead of shooting off.
      s.velocity.multiplyScalar(1 - Math.min(dt * 1.6, 0.9));
      s.at.addScaledVector(s.velocity, dt);

      const t = s.age / s.lifetime;
      // Swell, then shrink away. Shrinking is how this fades, because darkening
      // a solid material is what produced the black balls in the first place.
      const swell = Math.sin(Math.min(t * 1.35, 1) * Math.PI);
      const radius = s.startRadius + (s.peakRadius - s.startRadius) * swell;

      position.copy(s.at);
      quaternion.setFromAxisAngle(UP, s.spin * s.age * 2);
      scale.setScalar(Math.max(radius, 0.001));
      matrix.compose(position, quaternion, scale);
      smokeMesh.setMatrixAt(smokeCount, matrix);
      smokeCount++;
    }
    quaternion.identity();
    smokeMesh.count = smokeCount;
    smokeMesh.instanceMatrix.needsUpdate = true;

    // --- rings -------------------------------------------------------------
    let ringCount = 0;
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      if (r === undefined) continue;
      r.age += dt;
      if (r.age >= r.lifetime) {
        rings.splice(i, 1);
        continue;
      }
      if (ringCount >= MAX_RINGS) continue;

      const t = r.age / r.lifetime;
      const radius = r.endRadius * t;
      position.copy(r.at);
      scale.set(radius, 1, radius);
      matrix.compose(position, quaternion, scale);
      ringMesh.setMatrixAt(ringCount, matrix);
      ringCount++;
    }
    ringMesh.count = ringCount;
    ringMesh.instanceMatrix.needsUpdate = true;
    // One global fade is fine here: rings are rare and short enough that
    // several overlapping at different ages is not a case worth solving.
    ringMaterial.opacity = rings.length > 0 ? 0.55 : 0;
  };

  const dispose = (): void => {
    scene.remove(tracerLines, glowMesh, smokeMesh, ringMesh);
    tracerGeometry.dispose();
    tracerMaterial.dispose();
    glowMesh.dispose();
    glowGeometry.dispose();
    glowMaterial.dispose();
    smokeMesh.dispose();
    smokeGeometry.dispose();
    smokeMaterial.dispose();
    ringMesh.dispose();
    ringGeometry.dispose();
    ringMaterial.dispose();
    tracers.length = 0;
    glows.length = 0;
    smokes.length = 0;
    rings.length = 0;
  };

  return { consume, dust, update, dispose };
};
