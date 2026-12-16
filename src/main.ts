import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';

import { issueCommand } from '@sim/commands';
import {
  MAX_TICKS_PER_FRAME,
  PRODUCTION,
  TICK_RATE,
  TICK_SECONDS,
  UPGRADES,
  VICTORY,
  type Upgrade,
} from '@sim/constants';
import {
  BUILD_SPECS,
  bestProducerFor,
  buildProgress,
  buildingNow,
  missingRequirements,
  producerHolding,
} from '@sim/production';
import { refineries } from '@sim/queries';
import {
  missingResearchRequirements,
  researchProgress,
} from '@sim/upgrades';
import { powerFor } from '@sim/power';
import {
  isHarvester,
  isCombat,
  isProducer,
  type Buildable,
  type EntityId,
  type World,
} from '@sim/types';
import { createSkirmish, step } from '@sim/world';
import { canSee, createVisionGrid } from '@sim/vision';
import { placementMessage, type PlacementError } from '@sim/structures';
import { STRUCTURES, type Placeable } from '@sim/constants';
import { isFactory, isHq } from '@sim/types';

import { preloadModels } from '@render/assets';
import { createCameraRig, type CameraRig } from '@render/cameraRig';
import { createEffects, type Effects } from '@render/effects';
import { createFogView, type FogView } from '@render/fog';
import { createEntityView, type EntityView } from '@render/entities';
import { createMinimap, viewFootprint, type Minimap } from '@render/minimap';
import { createPicker } from '@render/picking';
import { createPlacementGhost, type PlacementGhost } from '@render/placement';
import { createPostFx } from '@render/postfx';
import { createStage } from '@render/renderer';
import { createScatter, type Scatter } from '@render/scatter';
import { createSelectionView, type SelectionView } from '@render/selection';
import { createTerrain, type Terrain } from '@render/terrain';

import {
  createControls,
  type Controls,
  type ControlScheme,
} from '@input/controls';

import { createSfx } from '@audio/sfx';

import { Hud } from '@ui/Hud';
import {
  setHudActions,
  setHudSnapshot,
  type FactoryReadout,
} from '@ui/hudStore';

import './styles.css';

const viewport = document.getElementById('viewport');
const hudMount = document.getElementById('hud');
if (viewport === null || hudMount === null) {
  throw new Error('index.html is missing #viewport or #hud');
}

const LOCAL_PLAYER = 1;

const stage = createStage(viewport);

/**
 * Post-processing chain. Everything is drawn through this rather than straight
 * to the canvas, which is where ambient occlusion, bloom and anti-aliasing come
 * from.
 */
const postFx = createPostFx(
  stage.renderer,
  stage.scene,
  stage.camera,
  viewport.clientWidth,
  viewport.clientHeight,
);
window.addEventListener('resize', () => {
  postFx.setSize(viewport.clientWidth, viewport.clientHeight);
});
const sfx = createSfx();
const hudRoot: Root = createRoot(hudMount);
hudRoot.render(createElement(Hud));

// Browsers will not start audio outside a user gesture, so the first click
// anywhere unlocks it. Harmless to call repeatedly.
const unlockAudio = (): void => sfx.unlock();
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);

/**
 * Everything tied to one match.
 *
 * Bundled so starting a new skirmish is a teardown and a rebuild rather than a
 * page reload. Terrain, flow fields and meshes are all per-map, so none of it
 * can be shared between matches.
 */
interface Match {
  world: World;
  terrain: Terrain;
  entityView: EntityView;
  selectionView: SelectionView;
  effects: Effects;
  minimap: Minimap;
  ghost: PlacementGhost;
  scatter: Scatter;
  fog: FogView;
  rig: CameraRig;
  controls: Controls;
  selected: ReadonlySet<EntityId>;
  /** Where the player was last attacked, for the banner's jump button. */
  lastAlertAt: { x: number; z: number } | null;
  lastAlertTick: number | null;
}

let match: Match;
let seed = 1;

/** Current placement tool and why it cannot be used here, for the HUD. */
let placingWhat: Placeable | null = null;
let placementError: PlacementError = 'ok';

/** Ambient occlusion, bloom and anti-aliasing. Off is a lot cheaper. */
let highQuality = true;

/**
 * Which mouse button issues orders. Survives a restart.
 *
 * Defaults to the Command & Conquer scheme: left-click an enemy to attack it,
 * left-click the ground to move, right-click to clear the selection.
 */
let controlScheme: ControlScheme = 'classic';

const startMatch = (nextSeed: number): void => {
  const world = createSkirmish(nextSeed);

  const terrain = createTerrain(world.terrain);
  stage.scene.add(terrain.mesh);

  const entityView = createEntityView(stage.scene, world.terrain, stage.camera);
  const selectionView = createSelectionView(stage.scene, world.terrain, entityView);
  const effects = createEffects(stage.scene, world.terrain);
  const ghost = createPlacementGhost(stage.scene, world.terrain);

  // Props are kept clear of anything the player interacts with.
  const keepClear = [...world.entities.values()]
    .filter((e) => e.kind === 'refinery' || e.kind === 'resourceNode')
    .map((e) => ({ x: e.pos.x, z: e.pos.z }));
  const scatter = createScatter(stage.scene, world.terrain, nextSeed, keepClear);

  // Fog of war. The ground materials sample a visibility texture, so terrain
  // and props dim together rather than having a quad laid over them.
  const visionGrid = world.vision.get(LOCAL_PLAYER);
  const fog = createFogView(visionGrid ?? createVisionGrid());
  for (const material of [...terrain.materials, ...scatter.materials]) {
    fog.attach(material);
  }
  const rig = createCameraRig(stage.camera, stage.renderer.domElement);

  const minimap = createMinimap(world.terrain, (x, z) => rig.focus(x, z));
  const slot = document.getElementById('minimap-slot');
  slot?.appendChild(minimap.element);

  const picker = createPicker(
    stage.camera,
    stage.renderer.domElement,
    terrain.mesh,
    entityView,
    world.terrain,
  );

  const home = refineries(world).find((r) => r.owner === LOCAL_PLAYER);
  rig.focus(home?.pos.x ?? 0, home?.pos.z ?? 0);

  const controls = createControls({
    domElement: stage.renderer.domElement,
    overlay: hudMount,
    world,
    picker,
    localPlayer: LOCAL_PLAYER,
    scheme: controlScheme,
    onOrderIssued: (x, z, hostile) => selectionView.ping(x, z, hostile),
    onSelectionChanged: (next) => {
      match.selected = next;
      pushHud();
    },
    onPlacementChanged: (ghost, error) => {
      if (ghost === null) {
        match.ghost.hide();
        placementError = 'ok';
        placingWhat = null;
      } else {
        match.ghost.show(ghost.what, ghost.x, ghost.z, error);
        placementError = error;
        placingWhat = ghost.what;
      }
    },
  });

  match = {
    world,
    terrain,
    entityView,
    selectionView,
    effects,
    minimap,
    ghost,
    scatter,
    fog,
    rig,
    controls,
    selected: new Set(),
    lastAlertAt: null,
    lastAlertTick: null,
  };
};

const endMatch = (): void => {
  match.controls.dispose();
  match.rig.dispose();
  match.minimap.dispose();
  match.ghost.dispose();
  match.scatter.dispose();
  match.fog.dispose();
  match.effects.dispose();
  match.selectionView.dispose();
  match.entityView.dispose();
  stage.scene.remove(match.terrain.mesh, match.terrain.apron);
  match.terrain.dispose();
};

/** The player's vehicle factory. Units are queued here, not at the refinery. */
const homeFactory = (): EntityId | null => {
  for (const entity of match.world.entities.values()) {
    if (isFactory(entity) && entity.owner === LOCAL_PLAYER && entity.construction === null) {
      return entity.id;
    }
  }
  return null;
};

setHudActions({
  produce: (kind: Buildable) => {
    // Goes to whichever line finishes soonest, so a second factory is a second
    // thing being built at the same time rather than a longer single queue.
    const buildingId = bestProducerFor(match.world, LOCAL_PLAYER, kind);
    if (buildingId === null) return;
    issueCommand(match.world, { kind: 'produce', buildingId, item: kind });
  },
  cancelProduction: (kind?: Buildable) => {
    const buildingId =
      kind === undefined
        ? homeFactory()
        : producerHolding(match.world, LOCAL_PLAYER, kind);
    if (buildingId === null) return;
    issueCommand(match.world, {
      kind: 'cancelProduction',
      buildingId,
      // Spread rather than passing undefined: exactOptionalPropertyTypes draws
      // a distinction between an absent key and one set to undefined.
      ...(kind === undefined ? {} : { item: kind }),
    });
  },
  restart: () => {
    endMatch();
    seed += 1;
    startMatch(seed);
    incomeMarkHarvested = 0;
    incomeMarkTime = performance.now();
    income = 0;
    pushHud();
  },
  toggleMute: () => {
    sfx.setMuted(!sfx.muted);
    pushHud();
  },
  toggleQuality: () => {
    highQuality = !highQuality;
    postFx.setQuality(highQuality);
    pushHud();
  },
  toggleScheme: () => {
    // Remembered across matches, because a control preference is about the
    // person and not the game being played.
    controlScheme = match.controls.toggleScheme();
    pushHud();
  },
  research: (upgrade: Upgrade) => {
    issueCommand(match.world, { kind: 'research', owner: LOCAL_PLAYER, upgrade });
  },
  cancelResearch: () => {
    issueCommand(match.world, { kind: 'cancelResearch', owner: LOCAL_PLAYER });
  },
  beginPlacement: (what: Placeable | null) => {
    match.controls.beginPlacement(what);
    placingWhat = what;
    if (what === null) match.ghost.hide();
    pushHud();
  },
  jumpToAlert: () => {
    if (match.lastAlertAt !== null) {
      match.rig.focus(match.lastAlertAt.x, match.lastAlertAt.z);
    }
  },
});

/**
 * Load the baked models before the first match builds its instanced meshes.
 *
 * Top-level await, which Vite compiles to an async module. The alternative was
 * swapping geometry in once it arrived, which means every `InstancedMesh` has
 * to survive having its geometry replaced mid-flight. Waiting a few hundred
 * milliseconds at startup is the cheaper correctness story, and the loop below
 * does not begin until this resolves.
 *
 * It never rejects: a model that fails to load falls back to the procedural
 * version, so the worst case is a plainer-looking tank.
 */
await preloadModels();

startMatch(seed);

/**
 * Fixed-timestep loop.
 *
 * The simulation always advances in whole 50 ms steps; rendering happens as
 * often as the display allows and interpolates between the last two steps.
 * Decoupling the two keeps behaviour identical on a 60 Hz laptop and a 144 Hz
 * monitor, and it is the precondition for lockstep multiplayer.
 */
let accumulator = 0;
let lastFrame = performance.now();

let framesThisSecond = 0;
let fpsWindowStart = lastFrame;
let fps = 0;
let lastHudPush = 0;

/** Rolling window for the income readout, so it reads steadily. */
let incomeMarkHarvested = 0;
let incomeMarkTime = performance.now();
let income = 0;

const footprint: THREE.Vector3[] = [];

/**
 * Why a unit cannot be queued right now, or empty if it can.
 *
 * The build tree is only half a feature if the interface shows a greyed-out
 * button and nothing else. A player needs to know *which* building unlocks the
 * thing they just tried to buy, or the tree is something to be discovered by
 * trial and error rather than planned around.
 */
function lockReason(kind: Buildable): string {
  const missing = missingRequirements(match.world, LOCAL_PLAYER, kind);
  if (missing.length === 0) return '';
  return `Needs ${missing.map((m) => STRUCTURES[m].label).join(' + ')}`;
}

/** Why an upgrade cannot be started right now, or empty if it can. */
function researchLock(upgrade: Upgrade): string {
  const player = match.world.players.get(LOCAL_PLAYER);
  if (player?.upgrades.has(upgrade)) return 'Researched';
  const missing = missingResearchRequirements(match.world, LOCAL_PLAYER, upgrade);
  if (missing.length > 0) {
    return `Needs ${missing.map((m) => STRUCTURES[m].label).join(' + ')}`;
  }
  // Only one at a time, so say which one is in the way rather than greying the
  // button out with no explanation.
  if (player?.research != null && player.research.upgrade !== upgrade) {
    return `Researching ${UPGRADES[player.research.upgrade].label}`;
  }
  return '';
}

/** Why a structure cannot be placed right now, or empty if it can. */
function structureLock(what: Placeable): string {
  const hasHq = [...match.world.entities.values()].some(
    (e) => e.kind === 'hq' && e.owner === LOCAL_PLAYER && e.construction === null,
  );
  if (!hasHq) return 'No HQ';

  const missing = STRUCTURES[what].requires.filter(
    (required) =>
      ![...match.world.entities.values()].some(
        (e) =>
          e.kind === required &&
          e.owner === LOCAL_PLAYER &&
          e.construction === null,
      ),
  );
  if (missing.length > 0) {
    return `Needs ${missing.map((m) => STRUCTURES[m].label).join(' + ')}`;
  }
  return '';
}

function pushHud(): void {
  const { world, selected } = match;
  const player = world.players.get(LOCAL_PLAYER);
  let factory: ReturnType<typeof isFactory> extends true ? never : undefined | import('@sim/types').Factory;
  for (const entity of world.entities.values()) {
    if (isFactory(entity) && entity.owner === LOCAL_PLAYER && entity.construction === null) {
      factory = entity;
      break;
    }
  }
  const grid = powerFor(world, LOCAL_PLAYER);

  let oreRemaining = 0;
  let oreCapacity = 0;
  const own = { harvesters: 0, scouts: 0, tanks: 0, artillery: 0 };
  const enemy = { harvesters: 0, scouts: 0, tanks: 0, artillery: 0 };

  for (const entity of world.entities.values()) {
    if (entity.kind === 'resourceNode') {
      oreRemaining += entity.remaining;
      oreCapacity += entity.capacity;
      continue;
    }
    const side = entity.owner === LOCAL_PLAYER ? own : enemy;
    if (isHarvester(entity)) side.harvesters++;
    else if (isCombat(entity)) {
      if (entity.unitType === 'scout') side.scouts++;
      else if (entity.unitType === 'tank') side.tanks++;
      else side.artillery++;
    }
  }

  let selectedTanks = 0;
  for (const id of selected) {
    const entity = world.entities.get(id);
    if (entity !== undefined && isCombat(entity)) selectedTanks++;
  }

  const harvested = player?.totalHarvested ?? 0;
  const now = performance.now();
  if (now - incomeMarkTime >= 2000) {
    income = ((harvested - incomeMarkHarvested) * 1000) / (now - incomeMarkTime);
    incomeMarkHarvested = harvested;
    incomeMarkTime = now;
  }

  const graceTicks = VICTORY.aiGraceSeconds * TICK_RATE;
  const credits = Math.floor(player?.credits ?? 0);

  // One readout per factory, so parallel lines show as parallel lines.
  const lines: FactoryReadout[] = [];
  const queuedByKind: Record<Buildable, number> = {
    harvester: 0,
    rifleman: 0,
    scout: 0,
    tank: 0,
    artillery: 0,
  };
  const progressByKind: Record<Buildable, number | null> = {
    harvester: null,
    rifleman: null,
    scout: null,
    tank: null,
    artillery: null,
  };
  for (const entity of world.entities.values()) {
    // Barracks as well as factories: both have queues and both run at the same
    // time, so both are production lines as far as the player is concerned.
    if (!isProducer(entity) || entity.owner !== LOCAL_PLAYER) continue;
    if (entity.construction !== null) continue;
    const building = buildingNow(entity);
    const progress = buildProgress(entity);
    lines.push({
      id: entity.id,
      kind: entity.kind,
      progress,
      building,
      queued: entity.queue.map((item) => item.kind),
    });
    for (const item of entity.queue) queuedByKind[item.kind]++;
    // The button fill should answer "how soon do I get one of these", which
    // across several lines is whichever is furthest along.
    if (building !== null && progress !== null) {
      const known = progressByKind[building];
      if (known === null || progress > known) progressByKind[building] = progress;
    }
  }
  lines.sort((a, b) => a.id - b.id);

  setHudSnapshot({
    tick: world.tick,
    fps,
    underAttackFor:
      match.lastAlertTick === null
        ? null
        : (world.tick - match.lastAlertTick) / TICK_RATE,
    muted: sfx.muted,
    controlScheme,
    upgrades: {
      done: [...(player?.upgrades ?? [])],
      active:
        player?.research == null
          ? null
          : {
              upgrade: player.research.upgrade,
              progress: researchProgress(world, LOCAL_PLAYER) ?? 0,
            },
      costs: {
        plating: UPGRADES.plating.cost,
        shells: UPGRADES.shells.cost,
        optics: UPGRADES.optics.cost,
      },
      locks: {
        plating: researchLock('plating'),
        shells: researchLock('shells'),
        optics: researchLock('optics'),
      },
    },
    highQuality,
    credits,
    income,
    oreRemaining,
    oreCapacity,
    selectedCount: selected.size,
    selectedTanks,
    production: {
      factories: lines,
      queuedByKind,
      progressByKind,
      // Queueing is only refused once every line is full, so the button stays
      // live while any factory can still take the order.
      allQueuesFull:
        lines.length > 0 &&
        lines.every((line) => line.queued.length >= PRODUCTION.maxQueueLength),
      maxQueueLength: PRODUCTION.maxQueueLength,
      costs: {
        harvester: BUILD_SPECS.harvester.cost,
        rifleman: BUILD_SPECS.rifleman.cost,
        scout: BUILD_SPECS.scout.cost,
        tank: BUILD_SPECS.tank.cost,
        artillery: BUILD_SPECS.artillery.cost,
      },
      credits,
    },
    own,
    enemy,
    outcome: world.outcome,
    graceRemaining:
      world.tick >= graceTicks ? null : (graceTicks - world.tick) / TICK_RATE,
    placing: placingWhat,
    placementProblem:
      placingWhat === null ? '' : placementMessage[placementError],
    structureCosts: {
      hq: STRUCTURES.hq.cost,
      power: STRUCTURES.power.cost,
      refinery: STRUCTURES.refinery.cost,
      barracks: STRUCTURES.barracks.cost,
      factory: STRUCTURES.factory.cost,
      techCenter: STRUCTURES.techCenter.cost,
      turret: STRUCTURES.turret.cost,
    },
    power: { supply: grid.supply, demand: grid.demand, brownout: grid.brownout },
    unitLocks: {
      harvester: lockReason('harvester'),
      rifleman: lockReason('rifleman'),
      scout: lockReason('scout'),
      tank: lockReason('tank'),
      artillery: lockReason('artillery'),
    },
    structureLocks: {
      hq: structureLock('hq'),
      power: structureLock('power'),
      refinery: structureLock('refinery'),
      barracks: structureLock('barracks'),
      factory: structureLock('factory'),
      techCenter: structureLock('techCenter'),
      turret: structureLock('turret'),
    },
    hasFactory: factory !== undefined,
  });
}

const frame = (now: number): void => {
  requestAnimationFrame(frame);

  // Clamping stops a backgrounded tab from trying to replay minutes of ticks.
  const elapsed = Math.min((now - lastFrame) / 1000, 0.25);
  lastFrame = now;
  accumulator += elapsed;

  const { world, entityView, selectionView, effects, minimap, rig, controls } =
    match;

  // A finished match stops simulating but keeps rendering, so the final state
  // stays on screen under the result rather than freezing mid-frame.
  const running = world.outcome === 'playing';

  let steps = 0;
  while (accumulator >= TICK_SECONDS && steps < MAX_TICKS_PER_FRAME) {
    if (running) {
      entityView.captureBeforeStep(world);
      step(world);

      // Presentation reads the step's events, never the other way round.
      effects.consume(world.events);
      sfx.consume(world.events, LOCAL_PLAYER);

      for (const event of world.events) {
        if (event.kind === 'damaged' && event.owner === LOCAL_PLAYER) {
          minimap.alert(event.at.x, event.at.z);
          match.lastAlertAt = { x: event.at.x, z: event.at.z };
          match.lastAlertTick = world.tick;
        }
      }
    }
    accumulator -= TICK_SECONDS;
    steps++;
  }
  if (steps === MAX_TICKS_PER_FRAME) accumulator = 0;

  const alpha = running ? accumulator / TICK_SECONDS : 1;
  controls.setFrameAlpha(alpha);

  controls.updatePlacement();
  rig.update(elapsed);
  const vision = world.vision.get(LOCAL_PLAYER);
  if (vision !== undefined) match.fog.update(vision);
  entityView.sync(world, alpha, vision, LOCAL_PLAYER, elapsed);
  selectionView.sync(world, match.selected, alpha, elapsed);
  // Dust at every working scoop. Cosmetic only; the simulation neither knows
  // nor cares.
  for (const entity of world.entities.values()) {
    if (entity.kind !== 'harvester' || entity.state !== 'harvesting') continue;
    if (vision !== undefined && !canSee(vision, LOCAL_PLAYER, entity)) continue;
    const ahead = 2.6;
    effects.dust(
      entity.pos.x + Math.sin(entity.rot) * ahead,
      entity.pos.z + Math.cos(entity.rot) * ahead,
      elapsed,
    );
  }

  effects.update(elapsed);

  // Keep the sun's shadow frustum centred on wherever the player is looking.
  // The sun keeps its real direction, from the sky, and only the shadow
  // frustum follows the camera. Moving the light itself would make shadows
  // swing as the player pans, which is the kind of wrongness you feel before
  // you can name it.
  stage.sun.position
    .copy(stage.sky.sunDirection)
    .multiplyScalar(160)
    .add(rig.target);
  stage.sun.target.position.copy(rig.target);
  stage.sun.target.updateMatrixWorld();

  postFx.render(elapsed);

  viewFootprint(stage.camera, world.terrain, rig.target, footprint);
  minimap.draw(world, LOCAL_PLAYER, match.selected, footprint, elapsed, vision);

  framesThisSecond++;
  if (now - fpsWindowStart >= 1000) {
    fps = Math.round((framesThisSecond * 1000) / (now - fpsWindowStart));
    framesThisSecond = 0;
    fpsWindowStart = now;
  }
  if (now - lastHudPush >= 100) {
    lastHudPush = now;
    pushHud();
  }
};

requestAnimationFrame(frame);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('pointerdown', unlockAudio);
    window.removeEventListener('keydown', unlockAudio);
    endMatch();
    sfx.dispose();
    postFx.dispose();
    stage.dispose();
  });
}
