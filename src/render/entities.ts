import * as THREE from 'three';

import {
  REFINERY,
  RESOURCE_NODE,
  STRUCTURES,
  type Placeable,
  type UnitType,
} from '@sim/constants';
import { sampleHeight, type Heightfield } from '@sim/heightfield';
import type { CombatUnit, EntityId, PlayerId, World } from '@sim/types';
import { canSee, type VisionGrid } from '@sim/vision';
import { lerp, type Vec2 } from '@sim/vec2';

import {
  createAnimationRig,
  createPartMeshes,
  type PartMeshes,
  type UnitPose,
} from './animation';
import { bakedModel } from './assets';
import {
  artilleryModel,
  barracksModel,
  BOOM_PIVOT,
  factoryModel,
  LOAD_ANCHOR,
  refineryDoorAnchor,
  refineryDoorModel,
  REFINERY_DOOR_LIFT,
  hqModel,
  techCenterModel,
  powerModel,
  harvesterModel,
  oreModel,
  refineryModel,
  scoutModel,
  tankModel,
  turretModel,
  type ModelParts,
} from './models';
import { createArmourRoughnessMap } from './textures';

/**
 * Draws the simulation.
 *
 * The sim runs at a fixed 20 Hz while the display runs as fast as it can, so
 * every position is interpolated between the previous step and the current one.
 * Without that, movement visibly stutters at 20 Hz regardless of frame rate.
 *
 * Each object type is drawn as a **pair** of instanced meshes sharing one
 * transform: a neutral metal chassis and a team-coloured accent. See `models.ts`
 * for why that split matters more than any amount of extra lighting.
 */

const MAX_UNITS = 512;
const MAX_BUILDINGS = 64;
const MAX_NODES = 400;
const MAX_BARS = 1024;

const TEAM_COLOUR: Record<PlayerId, THREE.Color> = {
  1: new THREE.Color(0x3d9bdd),
  2: new THREE.Color(0xd94f44),
};
const NEUTRAL = new THREE.Color(0x9aa7b1);

const teamColour = (owner: PlayerId): THREE.Color =>
  TEAM_COLOUR[owner] ?? NEUTRAL;

/** State still reads through a brightness shift on the accent. */
const STATE_LIFT: Record<string, number> = {
  idle: -0.14,
  seekNode: 0,
  harvesting: 0.3,
  seekRefinery: 0.1,
  unloading: 0.34,
  moving: 0,
  engaging: 0.26,
  withdrawing: 0.1,
};

/** Chassis and accent instanced meshes that move together. */
interface InstancedPair {
  readonly chassis: THREE.InstancedMesh;
  readonly accent: THREE.InstancedMesh;
  /** Emissive lamps and glazing. Bright enough to trip the bloom threshold. */
  readonly glow: THREE.InstancedMesh;
  readonly instances: EntityId[];
  count: number;
}

export interface PickLayer {
  readonly mesh: THREE.InstancedMesh;
  readonly instances: readonly EntityId[];
}

export interface EntityView {
  captureBeforeStep: (world: World) => void;
  sync: (
    world: World,
    alpha: number,
    vision: VisionGrid | undefined,
    localPlayer: PlayerId,
    /** Seconds since the last frame. Drives turret traverse and recoil. */
    dt?: number,
  ) => void;
  /** Meshes the picker raycasts against, in priority order. */
  readonly pickLayers: readonly PickLayer[];
  smoothedPosition: (id: EntityId, current: Vec2, alpha: number) => Vec2;
  dispose: () => void;
}

export const createEntityView = (
  scene: THREE.Scene,
  field: Heightfield,
  camera: THREE.Camera,
): EntityView => {
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const tint = new THREE.Color();

  const up = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();

  // --- materials -------------------------------------------------------
  const armourDetail = createArmourRoughnessMap(256);
  armourDetail.repeat.set(2, 2);

  /** Dark industrial metal. Every chassis shares it, so it is one draw state. */
  const chassisMaterial = new THREE.MeshStandardMaterial({
    color: 0x6e7479,
    roughnessMap: armourDetail,
    roughness: 0.72,
    metalness: 0.78,
    envMapIntensity: 0.95,
  });

  /** Painted trim. Tinted per instance with the owner's colour. */
  const accentMaterial = new THREE.MeshStandardMaterial({
    roughnessMap: armourDetail,
    roughness: 0.55,
    metalness: 0.25,
    envMapIntensity: 0.7,
  });

  const buildingChassis = new THREE.MeshStandardMaterial({
    color: 0x7b7a74,
    roughnessMap: armourDetail,
    roughness: 0.88,
    metalness: 0.3,
    envMapIntensity: 0.6,
  });

  /**
   * Lamps and glazing.
   *
   * The bloom pass has a high threshold, so these are the only things in the
   * scene bright enough to trip it. A dozen glowing pixels per unit does more
   * for how finished the game looks than any amount of extra geometry, which is
   * why every model carries a few.
   */
  const glowMaterial = new THREE.MeshStandardMaterial({
    color: 0x1a1d20,
    emissive: new THREE.Color(0xffd3a0),
    // Tuned down from 2.6, which blew the refinery's window strip into a solid
    // white bar and haloed every unit lamp. Emissives only need to sit a little
    // above the bloom threshold; past that the pass clips them and the shape of
    // the light is lost.
    emissiveIntensity: 0.95,
    roughness: 0.25,
    metalness: 0,
  });

  const makePair = (
    model: ModelParts,
    max: number,
    chassisMat: THREE.Material,
  ): InstancedPair => {
    const chassis = new THREE.InstancedMesh(model.chassis, chassisMat, max);
    const accent = new THREE.InstancedMesh(model.accent, accentMaterial, max);
    const glow = new THREE.InstancedMesh(model.glow, glowMaterial, max);
    glow.castShadow = false;
    for (const mesh of [chassis, accent, glow]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      scene.add(mesh);
    }
    return { chassis, accent, glow, instances: [], count: 0 };
  };

  /**
   * Prefer the model built in Blender, fall back to the procedural one.
   *
   * `pnpm run assets` bakes the detailed versions out of `tools/blender/`. They
   * are build output, so they can be absent — on a fresh clone, or a machine
   * without Blender — and the game has to start anyway. When a baked model is
   * missing the unit simply looks like it did before the pipeline existed.
   */
  const modelFor = (name: string, procedural: () => ModelParts): ModelParts =>
    bakedModel(name) ?? procedural();

  // The harvester is still procedural: it needs two extra slots the others do
  // not have — an articulated boom and a growing ore pile, each its own
  // instanced mesh with its own per-unit transform — so it has to wait until
  // the Blender side can emit more than three material slots.
  const harvesterParts = harvesterModel();
  const harvesters = makePair(harvesterParts, MAX_UNITS, chassisMaterial);
  // Infantry have no procedural fallback: there was never a primitive rifleman,
  // so an empty model here means no body rather than a plainer one.
  const riflemen = makePair(
    bakedModel('rifleman') ?? scoutModel(),
    MAX_UNITS,
    chassisMaterial,
  );
  const scouts = makePair(modelFor('scout', scoutModel), MAX_UNITS, chassisMaterial);
  const tanks = makePair(modelFor('tank', tankModel), MAX_UNITS, chassisMaterial);
  const artillery = makePair(
    modelFor('artillery', artilleryModel),
    MAX_UNITS,
    chassisMaterial,
  );
  const refineries = makePair(
    refineryModel(REFINERY.halfExtent),
    MAX_BUILDINGS,
    buildingChassis,
  );
  const turrets = makePair(turretModel(), MAX_BUILDINGS, buildingChassis);
  const barracks = makePair(
    barracksModel(STRUCTURES.barracks.halfExtent),
    MAX_BUILDINGS,
    buildingChassis,
  );
  const hqs = makePair(hqModel(STRUCTURES.hq.halfExtent), MAX_BUILDINGS, buildingChassis);
  const plants = makePair(
    powerModel(STRUCTURES.power.halfExtent),
    MAX_BUILDINGS,
    buildingChassis,
  );
  const factories = makePair(
    factoryModel(STRUCTURES.factory.halfExtent),
    MAX_BUILDINGS,
    buildingChassis,
  );
  const techCenters = makePair(
    techCenterModel(STRUCTURES.techCenter.halfExtent),
    MAX_BUILDINGS,
    buildingChassis,
  );

  /**
   * Which mesh pair draws which unit type.
   *
   * Keyed by `UnitType` rather than `string`, so adding a unit to the roster
   * without giving it a body is a compile error. It was `string` with a
   * `?? tanks` fallback, and riflemen — added later — silently drew as tank
   * hulls with infantry limbs attached to them. Exactly the same fault as the
   * Barracks shipping with no entry in the structure table.
   */
  const combatPairs: Record<UnitType, InstancedPair> = {
    rifleman: riflemen,
    scout: scouts,
    tank: tanks,
    artillery,
  };

  /**
   * Moving parts, for the unit types whose baked model defines them.
   *
   * A unit type with no entry here draws as one rigid mesh, which is what every
   * unit did before the Blender pipeline and what a unit still does if its model
   * failed to load. The renderer therefore has to cope with a mixed army —
   * animated tanks beside rigid scouts — rather than assuming all or nothing.
   */
  const rig = createAnimationRig();
  const unitParts: Record<string, PartMeshes> = {};
  const unitPivots: Record<string, THREE.Vector3> = {};
  const unitHips: Record<string, THREE.Vector3> = {};
  const unitShoulders: Record<string, THREE.Vector3> = {};
  /** Unit types that turn their whole body to aim, having no turret. */
  const bodyAimers = new Set<string>();
  for (const [type, name] of [
    ['rifleman', 'rifleman'],
    ['scout', 'scout'],
    ['tank', 'tank'],
    ['artillery', 'artillery'],
  ] as const) {
    const baked = bakedModel(name);
    if (baked === null) continue;
    const parts = createPartMeshes(scene, baked, MAX_UNITS, {
      chassis: chassisMaterial,
      accent: accentMaterial,
      glow: glowMaterial,
    });
    if (parts.all.length === 0) continue;
    unitParts[type] = parts;
    unitPivots[type] = new THREE.Vector3(...baked.turretPivot);
    unitHips[type] = new THREE.Vector3(...baked.hipPivot);
    unitShoulders[type] = new THREE.Vector3(...baked.shoulderPivot);
    // A man has no turret ring; he turns to face what he is shooting. Detected
    // from the model rather than hard-coded, so any future turretless unit gets
    // the same treatment without another branch here.
    if (parts.turret === null) bodyAimers.add(type);
  }

  // Scratch matrices for composing the animated parts. Reused, because this
  // runs for every unit every frame and allocating here showed up in profiles.
  const partMatrix = new THREE.Matrix4();
  const pivotTo = new THREE.Matrix4();
  const pivotFrom = new THREE.Matrix4();
  /** Fallback pivot for a model that carried none. Rotates about its own base. */
  const ORIGIN = new THREE.Vector3(0, 0, 0);

  /**
   * Write one unit's moving parts.
   *
   * `body` is the hull matrix, already ground-aligned and positioned, so every
   * part inherits the terrain slope for free and only has to add its own motion
   * on top: the turret a rotation about its pivot, the barrel a slide along the
   * turret's forward axis, the tracks a shift backward along the hull.
   */
  const writeUnitParts = (
    unit: CombatUnit,
    body: THREE.Matrix4,
    pose: UnitPose,
    colour: THREE.Color,
  ): void => {
    const parts = unitParts[unit.unitType];
    if (parts === undefined) return;
    const index = parts.count;
    if (index >= MAX_UNITS) return;
    const pivot = unitPivots[unit.unitType] ?? ORIGIN;

    // The turret is given a world-space heading, but it is drawn as a child of
    // the hull, so what it needs is the difference between the two.
    pivotTo.makeTranslation(pivot.x, pivot.y, pivot.z);
    pivotFrom.makeTranslation(-pivot.x, -pivot.y, -pivot.z);
    partMatrix
      .copy(pivotTo)
      .multiply(tiltMatrix.makeRotationY(pose.turretYaw - unit.rot))
      .multiply(pivotFrom)
      .premultiply(body);

    for (const [mesh, tinted] of [
      [parts.turret, false],
      [parts.turretAccent, true],
      [parts.turretGlow, false],
    ] as const) {
      if (mesh === null) continue;
      mesh.setMatrixAt(index, partMatrix);
      if (tinted) mesh.setColorAt(index, colour);
    }

    // Barrel: the turret's pose plus a slide along its own forward axis. Local
    // Z, applied after the yaw, so the gun recoils along the barrel rather than
    // along whatever direction the hull is facing.
    if (parts.barrel !== null) {
      parts.barrel.setMatrixAt(
        index,
        partMatrix.multiply(tiltMatrix.makeTranslation(0, 0, -pose.recoil)),
      );
    }

    // Tracks: shifted backward by how far the unit has driven, wrapped to one
    // link. The array in the model runs past both ends of the hull so the shift
    // never opens a gap.
    if (parts.tracks !== null) {
      partMatrix
        .copy(tiltMatrix.makeTranslation(0, 0, -pose.trackOffset))
        .premultiply(body);
      parts.tracks.setMatrixAt(index, partMatrix);
    }

    // Limbs. Each swings about its own hinge, the far side in antiphase to the
    // near side, which is the whole walk cycle: legs opposed, arms opposed to
    // the legs on their own side.
    const hip = unitHips[unit.unitType];
    const shoulder = unitShoulders[unit.unitType];
    const limbs: Array<
      [THREE.InstancedMesh | null, THREE.Vector3 | undefined, number]
    > = [
      [parts.legLeft, hip, pose.legSwing],
      [parts.legRight, hip, -pose.legSwing],
      [parts.armLeft, shoulder, pose.armSwing],
      [parts.armRight, shoulder, -pose.armSwing * 0.45],
    ];
    for (const [mesh, pivot, angle] of limbs) {
      if (mesh === null || pivot === undefined) continue;
      pivotTo.makeTranslation(pivot.x, pivot.y, pivot.z);
      pivotFrom.makeTranslation(-pivot.x, -pivot.y, -pivot.z);
      partMatrix
        .copy(pivotTo)
        .multiply(tiltMatrix.makeRotationX(angle))
        .multiply(pivotFrom)
        .premultiply(body);
      mesh.setMatrixAt(index, partMatrix);
    }

    parts.instances[index] = unit.id;
    parts.count++;
  };
  const allPairs = [
    harvesters,
    barracks,
    scouts,
    tanks,
    artillery,
    refineries,
    turrets,
    hqs,
    plants,
    factories,
    techCenters,
  ];

  /** Which mesh pair draws which structure kind, and how tall its bar sits. */
  /**
   * Which mesh pair draws which structure kind, and how tall its bar sits.
   *
   * Keyed by `Placeable` rather than by `string`, so adding a structure to the
   * simulation without giving it a mesh is a compile error. It used to be
   * `string`: the Barracks shipped with no entry here, the draw switch hit
   * `undefined` and broke, and the building was simply invisible once planted —
   * it produced units perfectly well, you just could not see it or click it.
   */
  const structurePairs: Record<
    Placeable,
    { pair: InstancedPair; barHeight: number }
  > = {
    refinery: { pair: refineries, barHeight: 8 },
    turret: { pair: turrets, barHeight: 4.6 },
    barracks: { pair: barracks, barHeight: 5.2 },
    hq: { pair: hqs, barHeight: 10.5 },
    power: { pair: plants, barHeight: 6.5 },
    factory: { pair: factories, barHeight: 6 },
    techCenter: { pair: techCenters, barHeight: 7 },
  };

  // --- ore -----------------------------------------------------------
  // Three materials, because the three parts are physically different things.
  // One material cannot be dull rock, glassy mineral and a hot core at once,
  // and ore is where a player's eye goes most, so it earns the extra draws.
  const ore = oreModel(RESOURCE_NODE.radius);

  const oreRockMaterial = new THREE.MeshStandardMaterial({
    color: 0x4a443c,
    roughness: 0.95,
    metalness: 0.05,
    flatShading: true,
    envMapIntensity: 0.4,
  });
  const oreCrystalMaterial = new THREE.MeshStandardMaterial({
    color: 0xf0b63c,
    // Low roughness plus a high environment contribution is what makes this
    // read as mineral rather than painted plastic: the facets pick up the sky
    // and the sun at grazing angles the way a cut stone does.
    roughness: 0.12,
    metalness: 0.1,
    emissive: new THREE.Color(0x7a4a05),
    emissiveIntensity: 0.5,
    envMapIntensity: 2.2,
    flatShading: true,
  });
  const oreCoreMaterial = new THREE.MeshStandardMaterial({
    color: 0xfff0c0,
    emissive: new THREE.Color(0xffc247),
    emissiveIntensity: 1.6,
    roughness: 0.1,
    metalness: 0,
    flatShading: true,
  });

  const makeOreMesh = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    shadows: boolean,
  ): THREE.InstancedMesh => {
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_NODES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  };

  /**
   * Tints for a rich pocket, multiplied over the shared ore materials.
   *
   * Common ore is amber; these push the crystal violet and the core cyan so the
   * two bands disagree with each other. Mineral specimens read as iridescent
   * precisely because their faces do not share one hue, and a single flat
   * recolour would just look like ore belonging to a third player.
   */
  const richRockMaterial = new THREE.MeshStandardMaterial({
    color: 0x2b4ad8,
    roughness: 0.85,
    metalness: 0.12,
    emissive: new THREE.Color(0x101f6e),
    emissiveIntensity: 0.5,
    flatShading: true,
    envMapIntensity: 0.6,
  });
  const richCrystalMaterial = new THREE.MeshStandardMaterial({
    color: 0xff3a2e,
    roughness: 0.12,
    metalness: 0.1,
    emissive: new THREE.Color(0x8c1206),
    emissiveIntensity: 0.75,
    envMapIntensity: 2.2,
    flatShading: true,
  });
  const richCoreMaterial = new THREE.MeshStandardMaterial({
    color: 0x9bffa8,
    emissive: new THREE.Color(0x27e04a),
    emissiveIntensity: 2.1,
    roughness: 0.1,
    metalness: 0,
    flatShading: true,
  });

  // --- refinery doors --------------------------------------------------
  // One instanced mesh across every refinery, lifted per building according to
  // whether a harvester is coming in. Its own mesh because it is the only part
  // of a structure that moves, and `InstancedPair` has no slot for that.
  const doorGeometry = refineryDoorModel(REFINERY.halfExtent);
  const doorMesh = new THREE.InstancedMesh(
    doorGeometry,
    buildingChassis,
    MAX_BUILDINGS,
  );
  doorMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  doorMesh.castShadow = true;
  doorMesh.receiveShadow = true;
  doorMesh.frustumCulled = false;
  doorMesh.count = 0;
  scene.add(doorMesh);
  const doorAnchor = refineryDoorAnchor(REFINERY.halfExtent);
  /** How far each refinery's shutter is currently raised, 0..1. */
  const doorOpen = new Map<EntityId, number>();

  const oreRockMesh = makeOreMesh(ore.rock, oreRockMaterial, true);
  const oreCrystalMesh = makeOreMesh(ore.crystal, oreCrystalMaterial, true);
  const oreCoreMesh = makeOreMesh(ore.core, oreCoreMaterial, false);
  const oreMeshes = [oreRockMesh, oreCrystalMesh, oreCoreMesh];

  // The same three shapes again, in the rich pocket's own colours. A second set
  // of meshes rather than a tint, because a tint multiplies diffuse only: it
  // cannot turn amber into blue, and it never touches emissive at all.
  const richMeshes = [
    makeOreMesh(ore.rock, richRockMaterial, true),
    makeOreMesh(ore.crystal, richCrystalMaterial, true),
    makeOreMesh(ore.core, richCoreMaterial, false),
  ];

  // --- health bars -------------------------------------------------------
  const barGeometry = new THREE.PlaneGeometry(1, 1);
  const barMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const barMesh = new THREE.InstancedMesh(barGeometry, barMaterial, MAX_BARS);
  barMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  barMesh.frustumCulled = false;
  barMesh.renderOrder = 5;
  barMesh.count = 0;
  scene.add(barMesh);

  const previous = new Map<EntityId, Vec2>();

  const captureBeforeStep = (world: World): void => {
    for (const entity of world.entities.values()) {
      previous.set(entity.id, { x: entity.pos.x, z: entity.pos.z });
    }
  };

  const smoothed = (id: EntityId, current: Vec2, alpha: number): Vec2 => {
    const before = previous.get(id);
    return before === undefined ? current : lerp(before, current, alpha);
  };

  /**
   * Orient a vehicle to the hillside it is standing on.
   *
   * Four extra height samples per unit per frame, and it is most of what makes
   * terrain feel physical: a tank that stays spirit-level flat while climbing a
   * ridge reads as a sprite sliding over a picture of a hill.
   */
  const alignToGround = (x: number, z: number, yaw: number): void => {
    const probe = field.cellSize * 0.75;
    const dx = sampleHeight(field, x + probe, z) - sampleHeight(field, x - probe, z);
    const dz = sampleHeight(field, x, z + probe) - sampleHeight(field, x, z - probe);

    up.set(-dx, 2 * probe, -dz).normalize();
    forward.set(Math.sin(yaw), 0, Math.cos(yaw));
    right.crossVectors(up, forward).normalize();
    forward.crossVectors(right, up).normalize();
    matrix.makeBasis(right, up, forward);
  };

  // --- harvester animation ---------------------------------------------
  const boomMesh = new THREE.InstancedMesh(
    harvesterParts.boom,
    chassisMaterial,
    MAX_UNITS,
  );
  const loadMesh = new THREE.InstancedMesh(
    harvesterParts.load,
    oreCrystalMaterial,
    MAX_UNITS,
  );
  for (const mesh of [boomMesh, loadMesh]) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
  }
  let boomCount = 0;
  let loadCount = 0;

  const tiltMatrix = new THREE.Matrix4();
  const boomLocal = new THREE.Matrix4();
  const pivotOut = new THREE.Matrix4().makeTranslation(
    BOOM_PIVOT[0],
    BOOM_PIVOT[1],
    BOOM_PIVOT[2],
  );
  const pivotBack = new THREE.Matrix4().makeTranslation(
    -BOOM_PIVOT[0],
    -BOOM_PIVOT[1],
    -BOOM_PIVOT[2],
  );
  const loadAnchorOut = new THREE.Matrix4().makeTranslation(
    LOAD_ANCHOR[0],
    LOAD_ANCHOR[1],
    LOAD_ANCHOR[2],
  );
  const loadAnchorBack = new THREE.Matrix4().makeTranslation(
    -LOAD_ANCHOR[0],
    -LOAD_ANCHOR[1],
    -LOAD_ANCHOR[2],
  );

  /**
   * Per-unit animation phase.
   *
   * Offset by entity id so a row of harvesters never strokes in unison.
   * Synchronised animation is the single most mechanical-looking mistake in
   * this kind of scene, and the fix costs one multiply.
   */
  const phaseOf = (id: EntityId, now: number, rate: number): number =>
    (now * rate + id * 0.618) % 1;

  /** Digging stroke: a fast bite, then a slower lift. */
  const digAngle = (id: EntityId, now: number): number => {
    const p = phaseOf(id, now, 0.85);
    // Asymmetric easing. A symmetric sine reads as a pendulum; a quick down
    // stroke and a lazy return reads as something doing work against a load.
    return p < 0.35
      ? 0.52 * Math.sin((p / 0.35) * Math.PI * 0.5)
      : 0.52 * Math.cos(((p - 0.35) / 0.65) * Math.PI * 0.5);
  };

  /** Dump tip: rises, holds near the top, drops back. */
  const tipAngle = (id: EntityId, now: number): number => {
    const p = phaseOf(id, now, 0.5);
    if (p < 0.25) return 0.34 * (p / 0.25);
    if (p < 0.75) return 0.34;
    return 0.34 * (1 - (p - 0.75) / 0.25);
  };

  /**
   * Place the boom and the ore pile for one harvester.
   *
   * `body` is the already-composed body matrix, so both parts inherit the
   * hull's ground alignment, heading and dump tilt for free.
   */
  const writeHarvesterParts = (
    entity: { id: EntityId; state: string; carried: number; capacity: number },
    body: THREE.Matrix4,
    now: number,
  ): void => {
    if (boomCount < MAX_UNITS) {
      // Digging while at the face; parked level otherwise.
      const angle = entity.state === 'harvesting' ? digAngle(entity.id, now) : 0.08;
      boomLocal
        .copy(pivotOut)
        .multiply(tiltMatrix.makeRotationX(angle))
        .multiply(pivotBack)
        .premultiply(body);
      boomMesh.setMatrixAt(boomCount, boomLocal);
      boomCount++;
    }

    const fraction = entity.capacity > 0 ? entity.carried / entity.capacity : 0;
    if (fraction > 0.04 && loadCount < MAX_UNITS) {
      // The pile grows with the load, which turns "how full is that harvester"
      // into something readable from the camera instead of from a HUD row.
      const size = 0.45 + 0.55 * Math.cbrt(fraction);
      // Scale about the heap's own base, not the model origin, or the pile is
      // dragged down inside the hull as it shrinks.
      boomLocal
        .copy(loadAnchorOut)
        .multiply(tiltMatrix.makeScale(size, size * 0.8, size))
        .multiply(loadAnchorBack)
        .premultiply(body);
      loadMesh.setMatrixAt(loadCount, boomLocal);
      loadCount++;
    }
  };

  /** Write the current matrix and a tint into both halves of a pair. */
  const writePair = (pair: InstancedPair, id: EntityId, colour: THREE.Color): void => {
    if (pair.count >= pair.chassis.instanceMatrix.count) return;
    pair.chassis.setMatrixAt(pair.count, matrix);
    pair.accent.setMatrixAt(pair.count, matrix);
    pair.glow.setMatrixAt(pair.count, matrix);
    pair.accent.setColorAt(pair.count, colour);
    pair.instances[pair.count] = id;
    pair.count++;
  };

  const sync = (
    world: World,
    alpha: number,
    vision: VisionGrid | undefined,
    localPlayer: PlayerId,
    /** Seconds since the last frame. Drives turret traverse and recoil. */
    dt = 1 / 60,
  ): void => {
    for (const pair of allPairs) {
      pair.count = 0;
      pair.instances.length = 0;
    }
    let nodeCount = 0;
    let richCount = 0;
    let barCount = 0;
    let doorCount = 0;
    boomCount = 0;
    loadCount = 0;

    // Which refineries have a harvester backing in or discharging. Gathered up
    // front because structures are drawn before units in the same pass, so the
    // door cannot ask the harvester directly when its turn comes.
    const dockingAt = new Set<EntityId>();
    for (const entity of world.entities.values()) {
      if (entity.kind !== 'harvester') continue;
      if (entity.state !== 'reversing' && entity.state !== 'unloading') continue;
      if (entity.homeRefineryId !== null) dockingAt.add(entity.homeRefineryId);
    }
    for (const parts of Object.values(unitParts)) {
      parts.count = 0;
      parts.instances.length = 0;
    }
    // Seconds, for animation phase. Wall clock rather than tick count, so
    // strokes stay smooth between simulation steps.
    const now = performance.now() / 1000;

    const addBar = (x: number, y: number, z: number, fraction: number): void => {
      if (barCount >= MAX_BARS) return;
      const clamped = Math.max(0, Math.min(1, fraction));
      position.set(x, y, z);
      matrix.makeRotationFromQuaternion(camera.quaternion);
      matrix.setPosition(position);
      matrix.scale(new THREE.Vector3(3.2 * clamped, 0.4, 1));
      barMesh.setMatrixAt(barCount, matrix);
      tint.setHSL(clamped * 0.33, 0.85, 0.5);
      barMesh.setColorAt(barCount, tint);
      barCount++;
    };

    for (const entity of world.entities.values()) {
      // Fog of war is enforced at draw time. An enemy unit outside vision is
      // simply not submitted, which is both the cheapest way to hide it and the
      // only way that also hides its shadow and its health bar.
      if (vision !== undefined && !canSee(vision, localPlayer, entity)) continue;

      switch (entity.kind) {
        case 'harvester':
        case 'combat': {
          const pair =
            entity.kind === 'harvester'
              ? harvesters
              : combatPairs[entity.unitType] ?? tanks;

          const at = smoothed(entity.id, entity.pos, alpha);
          const y = sampleHeight(field, at.x, at.z);
          alignToGround(at.x, at.z, entity.rot);

          // Harvesters tip their whole hull back to empty the hopper. Done on
          // the body matrix rather than as a separate part, so the tracks,
          // cab and ore all tilt together as one machine.
          if (entity.kind === 'harvester' && entity.state === 'unloading') {
            const tip = tipAngle(entity.id, now);
            matrix.multiply(tiltMatrix.makeRotationX(-tip));
          }

          // Weight transfer: the hull squats under power and dips under
          // braking. Applied to the body matrix before the position is set, so
          // it pivots about the unit's own centre rather than swinging it.
          const pose =
            entity.kind === 'combat' ? rig.poseFor(entity, world, dt) : null;
          if (pose !== null && pose.pitch !== 0) {
            matrix.multiply(tiltMatrix.makeRotationX(pose.pitch));
          }
          // Turretless units turn their whole body onto the target, so the
          // aim applies to the hull rather than to a separate part.
          if (
            pose !== null &&
            entity.kind === 'combat' &&
            bodyAimers.has(entity.unitType)
          ) {
            matrix.multiply(
              tiltMatrix.makeRotationY(pose.turretYaw - entity.rot),
            );
          }
          // Walking bob lifts the whole figure, limbs included.
          matrix.setPosition(at.x, y + (pose?.bob ?? 0), at.z);

          tint.copy(teamColour(entity.owner));
          tint.offsetHSL(0, 0, STATE_LIFT[entity.state] ?? 0);
          writePair(pair, entity.id, tint);

          if (entity.kind === 'harvester') {
            writeHarvesterParts(entity, matrix, now);
          } else if (pose !== null) {
            writeUnitParts(entity, matrix, pose, tint);
          }

          if (entity.health < entity.maxHealth) {
            addBar(at.x, y + 3.6, at.z, entity.health / entity.maxHealth);
          }
          break;
        }

        case 'refinery':
        case 'turret':
        case 'hq':
        case 'power':
        case 'techCenter':
        case 'factory': {
          const entry = structurePairs[entity.kind];
          if (entry === undefined) break;
          const pair = entry.pair;
          const y = sampleHeight(field, entity.pos.x, entity.pos.z);

          // Rises out of the ground as it goes up, so a site under construction
          // reads as unfinished rather than as already working.
          const built =
            entity.construction === null
              ? 1
              : 1 -
                entity.construction.remaining / entity.construction.totalSeconds;
          const grown = 0.22 + 0.78 * built;

          position.set(entity.pos.x, y - 0.35, entity.pos.z);
          quaternion.setFromAxisAngle(yAxis, entity.rot);
          scale.set(1, grown, 1);
          matrix.compose(position, quaternion, scale);

          tint.copy(teamColour(entity.owner));
          if (entity.construction !== null) tint.multiplyScalar(0.5);
          writePair(pair, entity.id, tint);

          // The loading bay shutter, raised while a harvester is coming in.
          if (
            entity.kind === 'refinery' &&
            entity.construction === null &&
            doorCount < MAX_BUILDINGS
          ) {
            // Eased toward its target rather than snapped, so the door travels
            // instead of teleporting between shut and open.
            const wanted = dockingAt.has(entity.id) ? 1 : 0;
            const current = doorOpen.get(entity.id) ?? 0;
            const next =
              current + (wanted - current) * Math.min(dt * 3.2, 1);
            doorOpen.set(entity.id, next);

            position.set(
              entity.pos.x + doorAnchor[0],
              y + doorAnchor[1] + next * REFINERY_DOOR_LIFT,
              entity.pos.z + doorAnchor[2],
            );
            quaternion.setFromAxisAngle(yAxis, entity.rot);
            scale.set(1, 1, 1);
            matrix.compose(position, quaternion, scale);
            doorMesh.setMatrixAt(doorCount, matrix);
            doorCount++;
          }

          if (entity.health < entity.maxHealth && entity.construction === null) {
            addBar(
              entity.pos.x,
              y + entry.barHeight,
              entity.pos.z,
              entity.health / entity.maxHealth,
            );
          }
          break;
        }

        case 'resourceNode': {
          const rich = entity.grade === 'rich';
          const slot = rich ? richCount : nodeCount;
          if (slot >= MAX_NODES) break;
          const fraction =
            entity.capacity > 0 ? entity.remaining / entity.capacity : 0;
          const size = 0.3 + 0.7 * Math.cbrt(Math.max(fraction, 0));
          position.set(
            entity.pos.x,
            sampleHeight(field, entity.pos.x, entity.pos.z) - 0.25,
            entity.pos.z,
          );
          // A fixed rotation per deposit, so a field of ore does not look
          // stamped from one mould.
          quaternion.setFromAxisAngle(yAxis, entity.id * 1.7);
          scale.set(size, Math.max(size, 0.1), size);
          matrix.compose(position, quaternion, scale);
          // Written into whichever set matches the grade. Two independent
          // counters, because the two sets hold different numbers of instances
          // and sharing an index would leave gaps in both.
          for (const mesh of rich ? richMeshes : oreMeshes) {
            mesh.setMatrixAt(slot, matrix);
          }
          if (rich) richCount++;
          else nodeCount++;

          break;
        }
      }
    }

    for (const pair of allPairs) {
      pair.chassis.count = pair.count;
      pair.accent.count = pair.count;
      pair.glow.count = pair.count;
      pair.chassis.instanceMatrix.needsUpdate = true;
      pair.accent.instanceMatrix.needsUpdate = true;
      pair.glow.instanceMatrix.needsUpdate = true;
      if (pair.accent.instanceColor !== null) {
        pair.accent.instanceColor.needsUpdate = true;
      }
    }

    for (const parts of Object.values(unitParts)) {
      for (const mesh of parts.all) {
        mesh.count = parts.count;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
      }
    }
    // Forget animation state for units that died this frame, or the map grows
    // for the length of the match.
    rig.collect();

    for (const mesh of richMeshes) {
      mesh.count = richCount;
      mesh.instanceMatrix.needsUpdate = true;
    }
    for (const mesh of oreMeshes) {
      mesh.count = nodeCount;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    }
    doorMesh.count = doorCount;
    doorMesh.instanceMatrix.needsUpdate = true;
    barMesh.count = barCount;
    barMesh.instanceMatrix.needsUpdate = true;
    if (barMesh.instanceColor !== null) barMesh.instanceColor.needsUpdate = true;
  };

  const dispose = (): void => {
    for (const pair of allPairs) {
      for (const mesh of [pair.chassis, pair.accent, pair.glow]) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.dispose();
      }
    }
    for (const parts of Object.values(unitParts)) {
      for (const mesh of parts.all) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.dispose();
      }
    }
    scene.remove(doorMesh);
    doorMesh.dispose();
    doorGeometry.dispose();
    glowMaterial.dispose();
    for (const mesh of [...oreMeshes, ...richMeshes]) {
      scene.remove(mesh);
      mesh.dispose();
    }
    richRockMaterial.dispose();
    richCrystalMaterial.dispose();
    richCoreMaterial.dispose();
    for (const mesh of [boomMesh, loadMesh]) {
      scene.remove(mesh);
      mesh.dispose();
    }
    harvesterParts.boom.dispose();
    harvesterParts.load.dispose();
    scene.remove(barMesh);
    barMesh.dispose();
    ore.rock.dispose();
    ore.crystal.dispose();
    ore.core.dispose();
    barGeometry.dispose();
    chassisMaterial.dispose();
    accentMaterial.dispose();
    buildingChassis.dispose();
    oreRockMaterial.dispose();
    oreCrystalMaterial.dispose();
    oreCoreMaterial.dispose();
    barMaterial.dispose();
    armourDetail.dispose();
    previous.clear();
  };

  return {
    captureBeforeStep,
    sync,
    // Units before buildings, so a harvester parked against a refinery wall is
    // still clickable, which is exactly where harvesters live.
    pickLayers: [
      // Turrets come first and matter most. They are a separate mesh from the
      // hull so they can traverse, and the picker only raycasts what it is
      // given — so until these were listed, clicking the most visible part of a
      // tank from an overhead camera selected nothing at all.
      ...Object.values(unitParts).flatMap((parts) =>
        [parts.turret, parts.barrel]
          .filter((mesh): mesh is THREE.InstancedMesh => mesh !== null)
          .map((mesh) => ({ mesh, instances: parts.instances })),
      ),
      { mesh: scouts.chassis, instances: scouts.instances },
      { mesh: tanks.chassis, instances: tanks.instances },
      { mesh: artillery.chassis, instances: artillery.instances },
      { mesh: harvesters.chassis, instances: harvesters.instances },
      { mesh: turrets.chassis, instances: turrets.instances },
      { mesh: barracks.chassis, instances: barracks.instances },
      { mesh: plants.chassis, instances: plants.instances },
      { mesh: factories.chassis, instances: factories.instances },
      { mesh: techCenters.chassis, instances: techCenters.instances },
      { mesh: refineries.chassis, instances: refineries.instances },
      { mesh: hqs.chassis, instances: hqs.instances },
    ],
    smoothedPosition: smoothed,
    dispose,
  };
};
