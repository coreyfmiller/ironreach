import * as THREE from 'three';

import type { CombatUnit, EntityId, World } from '@sim/types';

import type { AnimatedSlots } from './assets';

/**
 * Moving parts on vehicles.
 *
 * ## What this is for
 *
 * Until now every unit was one rigid mesh. A tank drove sideways with its gun
 * pointing wherever the hull happened to point, fired without flinching, and
 * crossed the map on frozen tracks. The models were getting better and the
 * machines still read as game pieces being slid around a board.
 *
 * Four motions fix most of that, and none of them need a skeleton or an
 * animation clip:
 *
 *  - **Turret traverse.** The gun swings onto its target and stays on it while
 *    the hull drives somewhere else. This is the big one. A turret that tracks
 *    what it is shooting is the difference between a vehicle and a prop, and it
 *    also makes the tactical situation legible — you can see what is aimed at
 *    what before anyone fires.
 *  - **Recoil.** The barrel slides back into the mantlet on firing and settles
 *    out again. Gives the gun mass.
 *  - **Track scroll.** The links run backward as the unit drives, stop when it
 *    stops, and counter-rotate when it turns on the spot.
 *  - **Weight transfer.** The hull squats under acceleration and dips under
 *    braking, a degree or two. Barely visible individually, and the thing that
 *    stops a column of tanks looking like it is on rails.
 *
 * ## Why it lives in the renderer
 *
 * None of it touches the simulation. Turret angle, recoil phase and track
 * offset have no effect on whether a shot hits — that is decided by range,
 * elevation and armour in `combat.ts`, and it has to stay that way for the
 * simulation to remain deterministic and testable without a GPU.
 *
 * The consequence to be careful about: a turret that is still traversing is
 * *lying*, because the unit has already fired. Traverse is therefore quick
 * enough that the lie is under a frame or two at normal speeds, and the aim is
 * seeded from the hull heading when a unit first appears so nothing is ever
 * caught mid-swing on spawn.
 */

/** Radians per second each unit type can traverse its turret. */
const TRAVERSE: Record<string, number> = {
  // A scout's weapon is pintle-mounted and whips around.
  scout: 4.2,
  // Fast enough to be on target before the shot, slow enough to see.
  tank: 2.4,
  // A heavy howitzer. Slow, which is part of why it wants an escort.
  artillery: 1.1,
};

/** How long the gun stays displaced after firing, in seconds. */
const RECOIL_SECONDS = 0.42;

/** How far the barrel travels back, in metres, per unit type. */
const RECOIL_THROW: Record<string, number> = {
  scout: 0.1,
  tank: 0.34,
  artillery: 0.62,
};

/** Spacing of one track link, in metres. Must match the Blender array step. */
const LINK_SPACING = 0.215;

/**
 * Metres covered by one pace.
 *
 * The walk cycle is a function of distance, not time, so this sets how fast the
 * legs appear to move. Measured off the model: a 1.74 m figure takes roughly a
 * 0.78 m pace. Setting it too long makes a soldier moonwalk; too short and he
 * scurries.
 */
const PACE_LENGTH = 0.78;

/** How far the legs swing at full walk, radians. About 24 degrees each way. */
const LEG_AMPLITUDE = 0.42;

/** Arms swing less than legs, and the rifle arm less still. */
const ARM_AMPLITUDE = 0.3;

/** Vertical travel of the body across one pace, metres. */
const BOB_HEIGHT = 0.035;

/** Degrees of hull pitch at full acceleration, converted to radians. */
const MAX_PITCH = 0.055;

interface UnitAnimation {
  /** Current turret heading in world space, radians. */
  yaw: number;
  /**
   * Random phase offset for the walk cycle, radians.
   *
   * The single most important number for infantry. Forty men stepping in
   * identical lockstep reads as a chorus line and destroys the illusion
   * instantly; a per-soldier offset makes the same forty read as a crowd. Taken
   * from the entity id so it is stable for the life of the unit and identical
   * across a replay.
   */
  phase: number;
  /** How strongly the walk is playing, 0..1. Eased so stops are not abrupt. */
  gait: number;
  /** Metres travelled, accumulated. Drives the track scroll. */
  rolled: number;
  /** Last position, for deriving speed without the simulation reporting it. */
  lastX: number;
  lastZ: number;
  /** Smoothed speed, for weight transfer. */
  speed: number;
  /** Smoothed hull pitch, radians. Positive is nose-up. */
  pitch: number;
  /** Frame counter, so stale entries can be dropped. */
  seen: number;
}

export interface AnimationRig {
  /**
   * Advance one unit's moving parts and return its current pose.
   *
   * Called once per unit per frame, before the matrices are written.
   */
  poseFor: (unit: CombatUnit, world: World, dt: number) => UnitPose;
  /** Drop state for units that no longer exist. Called once per frame. */
  collect: () => void;
}

export interface UnitPose {
  /** Turret heading in world space, radians. */
  turretYaw: number;
  /** How far the barrel is displaced backward right now, metres. */
  recoil: number;
  /** How far the track links are offset backward, metres, wrapped. */
  trackOffset: number;
  /** Hull pitch from weight transfer, radians. Positive is nose-up. */
  pitch: number;
  /**
   * Near-side leg angle, radians. The far leg takes the negation.
   *
   * Driven by distance walked rather than by elapsed time, so stride length
   * matches ground speed and the feet do not skate. That single detail is the
   * difference between a man walking and a man slid along on a trolley.
   */
  legSwing: number;
  /** Near-side arm angle, radians. Counter-swings against the near leg. */
  armSwing: number;
  /** Vertical bob, metres. Peaks twice per stride, at mid-step. */
  bob: number;
}

const TAU = Math.PI * 2;

/** Shortest signed angular difference from `a` to `b`, in (-PI, PI]. */
const angleDelta = (a: number, b: number): number => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

export const createAnimationRig = (): AnimationRig => {
  const state = new Map<EntityId, UnitAnimation>();
  let frame = 0;

  const poseFor = (unit: CombatUnit, world: World, dt: number): UnitPose => {
    let anim = state.get(unit.id);
    if (anim === undefined) {
      // Seed from the hull so a newly built unit is not caught mid-traverse,
      // which would look like the turret snapping into place as it leaves the
      // factory.
      anim = {
        yaw: unit.rot,
        // Hashed from the id rather than Math.random, so the same unit walks
        // the same way every time including across a replay.
        phase: ((unit.id * 2654435761) % 1000) / 1000 * TAU,
        gait: 0,
        rolled: 0,
        lastX: unit.pos.x,
        lastZ: unit.pos.z,
        speed: 0,
        pitch: 0,
        seen: frame,
      };
      state.set(unit.id, anim);
    }
    anim.seen = frame;

    // --- how far and how fast ------------------------------------------
    const dx = unit.pos.x - anim.lastX;
    const dz = unit.pos.z - anim.lastZ;
    const moved = Math.hypot(dx, dz);
    anim.lastX = unit.pos.x;
    anim.lastZ = unit.pos.z;
    anim.rolled += moved;

    // Speed is derived here rather than read from the simulation, which stores
    // only a position. Guarding against dt of zero matters: the render loop can
    // present the same simulation state twice between steps.
    const instant = dt > 0 ? moved / dt : 0;
    anim.speed += (instant - anim.speed) * Math.min(dt * 6, 1);

    // --- turret traverse -------------------------------------------------
    let desired = anim.yaw;
    const target = unit.targetId === null ? undefined : world.entities.get(unit.targetId);
    if (target !== undefined) {
      desired = Math.atan2(target.pos.x - unit.pos.x, target.pos.z - unit.pos.z);
    } else if (moved > 1e-4) {
      // No target: stow the gun along the direction of travel. Centring on the
      // hull heading instead looks wrong while a unit is turning, because the
      // hull heading leads the actual path.
      desired = Math.atan2(dx, dz);
    } else {
      desired = unit.rot;
    }

    const rate = TRAVERSE[unit.unitType] ?? 2;
    const delta = angleDelta(anim.yaw, desired);
    const step = rate * dt;
    anim.yaw += Math.abs(delta) <= step ? delta : Math.sign(delta) * step;

    // --- recoil ------------------------------------------------------------
    // Derived from the weapon's own cooldown rather than from a fired event, so
    // it needs no plumbing and is correct after a save or a replay: a unit that
    // has just fired has a nearly full cooldown.
    const { cooldownRemaining, cooldownSeconds } = unit.weapon;
    const sinceShot = cooldownSeconds - cooldownRemaining;
    let recoil = 0;
    if (sinceShot >= 0 && sinceShot < RECOIL_SECONDS) {
      // Fully displaced at the moment of firing, then recuperating.
      //
      // The barrel really does take 40-odd milliseconds to travel, but that is
      // two frames, and ramping up across them means the first frame after the
      // shot — the one with the muzzle flash on it, the only frame anybody
      // actually looks at — shows a gun that has not moved. Starting at full
      // throw and easing out is both simpler and what the eye expects.
      const t = sinceShot / RECOIL_SECONDS;
      recoil = Math.cos(t * Math.PI * 0.5) ** 1.6;
      recoil *= RECOIL_THROW[unit.unitType] ?? 0.3;
    }

    // --- weight transfer ---------------------------------------------------
    // Pitch follows the change in speed. Accelerating squats the rear, braking
    // dips the nose. Heavily smoothed, or it reads as a vibration.
    const accel = dt > 0 ? (instant - anim.speed) / Math.max(dt, 1e-3) : 0;
    const wanted = Math.max(-1, Math.min(1, accel * 0.08)) * MAX_PITCH;
    anim.pitch += (wanted - anim.pitch) * Math.min(dt * 4, 1);

    // --- walk cycle --------------------------------------------------------
    // Phase advances with ground covered, so the pace matches the speed. Ease
    // the gait in and out rather than cutting it, or a squad halting snaps from
    // mid-stride to attention in a single frame.
    const walking = instant > 0.4 ? 1 : 0;
    anim.gait += (walking - anim.gait) * Math.min(dt * 7, 1);
    const cycle = anim.phase + (anim.rolled / PACE_LENGTH) * Math.PI;
    const swing = Math.sin(cycle) * anim.gait;

    return {
      turretYaw: anim.yaw,
      recoil,
      // Wrapped to one link, so the offset stays small no matter how far the
      // unit has driven. Without this the number grows until float precision
      // makes the tracks jitter.
      trackOffset: anim.rolled % LINK_SPACING,
      pitch: anim.pitch,
      legSwing: swing * LEG_AMPLITUDE,
      // Opposite to the near leg, which is what makes a walk read as a walk
      // rather than as a bunny hop.
      armSwing: -swing * ARM_AMPLITUDE,
      // Twice per pace: the body is highest when a leg is directly underneath.
      bob: Math.abs(Math.cos(cycle)) * BOB_HEIGHT * anim.gait,
    };
  };

  const collect = (): void => {
    // Units are removed from the simulation the frame they die, so anything not
    // touched this frame is gone. Without this the map grows for the whole
    // match.
    for (const [id, anim] of state) {
      if (anim.seen !== frame) state.delete(id);
    }
    frame++;
  };

  return { poseFor, collect };
};

/**
 * Build the instanced meshes for whichever animated parts a model has.
 *
 * Returns `null` for parts the model does not define, so a caller can treat
 * "this unit has no turret" and "this unit was never converted to the Blender
 * pipeline" the same way.
 */
export interface PartMeshes {
  turret: THREE.InstancedMesh | null;
  turretAccent: THREE.InstancedMesh | null;
  turretGlow: THREE.InstancedMesh | null;
  barrel: THREE.InstancedMesh | null;
  tracks: THREE.InstancedMesh | null;
  legLeft: THREE.InstancedMesh | null;
  legRight: THREE.InstancedMesh | null;
  armLeft: THREE.InstancedMesh | null;
  armRight: THREE.InstancedMesh | null;
  all: THREE.InstancedMesh[];
  /**
   * Which entity each instance belongs to, parallel to the meshes' indices.
   *
   * Needed because the turret is a separate mesh from the hull, and the picker
   * raycasts meshes. Without this the turret is not clickable, and from an RTS
   * camera looking down at a tank the turret is most of what there is to click.
   */
  instances: EntityId[];
  count: number;
}

export const createPartMeshes = (
  scene: THREE.Scene,
  slots: AnimatedSlots,
  max: number,
  materials: {
    chassis: THREE.Material;
    accent: THREE.Material;
    glow: THREE.Material;
  },
): PartMeshes => {
  const all: THREE.InstancedMesh[] = [];

  const make = (
    geometry: THREE.BufferGeometry | null,
    material: THREE.Material,
    shadows: boolean,
  ): THREE.InstancedMesh | null => {
    if (geometry === null || geometry.attributes.position?.count === 0) return null;
    const mesh = new THREE.InstancedMesh(geometry, material, max);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    all.push(mesh);
    return mesh;
  };

  return {
    turret: make(slots.turret, materials.chassis, true),
    turretAccent: make(slots.turretAccent, materials.accent, true),
    turretGlow: make(slots.turretGlow, materials.glow, false),
    barrel: make(slots.barrel, materials.chassis, true),
    tracks: make(slots.tracks, materials.chassis, true),
    legLeft: make(slots.legLeft, materials.chassis, true),
    legRight: make(slots.legRight, materials.chassis, true),
    armLeft: make(slots.armLeft, materials.chassis, true),
    armRight: make(slots.armRight, materials.chassis, true),
    all,
    instances: [],
    count: 0,
  };
};
