import * as THREE from 'three';

import { sampleHeight, type Heightfield } from '@sim/heightfield';
import { isCombat, isCommandable, type EntityId, type World } from '@sim/types';

import type { EntityView } from './entities';

/**
 * Selection rings and order feedback.
 *
 * Two pieces of feedback that look cosmetic and are not. A ring says "the game
 * heard you select this", and a ping at the destination says "the game heard
 * the order". Without them a player who clicks and sees nothing move for half a
 * second assumes the input was dropped, and starts clicking again.
 */

const MAX_RINGS = 512;
const MAX_PINGS = 12;
/** Distinct enemies the selection can be shooting at, drawn at once. */
const MAX_TARGETS = 64;

const FRIENDLY_PING = new THREE.Color(0xffd98a);
const HOSTILE_PING = new THREE.Color(0xff5a52);

/** Seconds a destination ping stays on screen. */
const PING_LIFETIME = 0.5;
const PING_START_RADIUS = 1.2;
const PING_END_RADIUS = 3.4;

/** Clearance above the surface, to keep rings out of the terrain polygons. */
const GROUND_OFFSET = 0.35;

export interface SelectionView {
  /** Draw rings under the given units. */
  sync: (
    world: World,
    selected: ReadonlySet<EntityId>,
    alpha: number,
    dt: number,
  ) => void;
  /** Flash a marker where an order was issued. Red for attacks, amber for moves. */
  ping: (x: number, z: number, hostile?: boolean) => void;
  dispose: () => void;
}

export const createSelectionView = (
  scene: THREE.Scene,
  field: Heightfield,
  entityView: EntityView,
): SelectionView => {
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);

  const ringGeometry = new THREE.RingGeometry(1.5, 1.95, 28);
  ringGeometry.rotateX(-Math.PI / 2);
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: 0x7bf59c,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const rings = new THREE.InstancedMesh(ringGeometry, ringMaterial, MAX_RINGS);
  rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rings.frustumCulled = false;
  rings.renderOrder = 2;
  rings.count = 0;
  scene.add(rings);

  const pingGeometry = new THREE.RingGeometry(0.82, 1, 24);
  pingGeometry.rotateX(-Math.PI / 2);
  const pingMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd98a,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const pings = new THREE.InstancedMesh(pingGeometry, pingMaterial, MAX_PINGS);
  pings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pings.frustumCulled = false;
  pings.renderOrder = 2;
  pings.count = 0;
  scene.add(pings);

  // Target markers. A separate mesh from the selection rings because it needs
  // its own colour and its own pulse, and instanced meshes share a material.
  const targetGeometry = new THREE.RingGeometry(1.5, 1.95, 4);
  targetGeometry.rotateX(-Math.PI / 2);
  targetGeometry.rotateY(Math.PI / 4);
  const targetMaterial = new THREE.MeshBasicMaterial({
    color: 0xff5a52,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const targets = new THREE.InstancedMesh(targetGeometry, targetMaterial, MAX_TARGETS);
  targets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  targets.frustumCulled = false;
  targets.renderOrder = 2;
  targets.count = 0;
  scene.add(targets);
  const targetScale = new THREE.Vector3(1, 1, 1);
  let targetPulse = 0;

  const activePings: Array<{
    x: number;
    z: number;
    age: number;
    hostile: boolean;
  }> = [];

  const ping = (x: number, z: number, hostile = false): void => {
    if (activePings.length >= MAX_PINGS) activePings.shift();
    activePings.push({ x, z, age: 0, hostile });
  };

  const sync = (
    world: World,
    selected: ReadonlySet<EntityId>,
    alpha: number,
    dt: number,
  ): void => {
    let ringCount = 0;
    let targetCount = 0;
    const marked = new Set<EntityId>();

    for (const entity of world.entities.values()) {
      if (ringCount >= MAX_RINGS) break;
      // Every selected unit gets a ring, not only harvesters.
      //
      // This read `isHarvester` for a long time, which meant a selected tank
      // showed no ring whatsoever. Selecting an army and seeing nothing change
      // is indistinguishable from the click having been dropped.
      if (!isCommandable(entity) || !selected.has(entity.id)) continue;

      const at = entityView.smoothedPosition(entity.id, entity.pos, alpha);
      position.set(at.x, sampleHeight(field, at.x, at.z) + GROUND_OFFSET, at.z);
      matrix.compose(position, quaternion, scale);
      rings.setMatrixAt(ringCount, matrix);
      ringCount++;

      // Mark whatever this unit is shooting at.
      //
      // Right-clicking an enemy has always issued an attack order, but nothing
      // on screen confirmed which enemy received it, so the order was
      // indistinguishable from a misclick onto the ground behind the target.
      if (!isCombat(entity) || entity.targetId === null) continue;
      if (marked.has(entity.targetId) || targetCount >= MAX_TARGETS) continue;
      const target = world.entities.get(entity.targetId);
      if (target === undefined) continue;
      marked.add(entity.targetId);

      const hit = entityView.smoothedPosition(target.id, target.pos, alpha);
      position.set(
        hit.x,
        sampleHeight(field, hit.x, hit.z) + GROUND_OFFSET,
        hit.z,
      );
      targetScale.setScalar(1);
      matrix.compose(position, quaternion, targetScale);
      targets.setMatrixAt(targetCount, matrix);
      targetCount++;
    }
    rings.count = ringCount;
    rings.instanceMatrix.needsUpdate = true;
    targets.count = targetCount;
    targets.instanceMatrix.needsUpdate = true;
    // Pulse, so a target marker is distinguishable from a selection ring even
    // in a still frame.
    targetPulse = (targetPulse + dt) % 1;
    targetMaterial.opacity = 0.5 + 0.35 * Math.sin(targetPulse * Math.PI * 2);

    // Pings expand and shrink away. Scaling to nothing reads as a fade and
    // avoids per-instance opacity, which instanced materials do not support.
    let pingCount = 0;
    for (let i = activePings.length - 1; i >= 0; i--) {
      const entry = activePings[i];
      if (entry === undefined) continue;
      entry.age += dt;
      if (entry.age >= PING_LIFETIME) {
        activePings.splice(i, 1);
        continue;
      }

      const t = entry.age / PING_LIFETIME;
      const radius = PING_START_RADIUS + (PING_END_RADIUS - PING_START_RADIUS) * t;
      const thickness = 1 - t;

      position.set(
        entry.x,
        sampleHeight(field, entry.x, entry.z) + GROUND_OFFSET,
        entry.z,
      );
      scale.set(radius, 1, radius);
      matrix.compose(position, quaternion, scale);
      pings.setMatrixAt(pingCount, matrix);
      // Attack orders ping red, move orders amber. The confirmation then says
      // which order was understood, not merely that something was heard.
      pings.setColorAt(pingCount, entry.hostile ? HOSTILE_PING : FRIENDLY_PING);
      pingMaterial.opacity = 0.9 * thickness;
      pingCount++;
    }
    scale.set(1, 1, 1);
    pings.count = pingCount;
    pings.instanceMatrix.needsUpdate = true;
    if (pings.instanceColor !== null) pings.instanceColor.needsUpdate = true;
  };

  const dispose = (): void => {
    scene.remove(rings, pings, targets);
    rings.dispose();
    pings.dispose();
    targets.dispose();
    ringGeometry.dispose();
    pingGeometry.dispose();
    targetGeometry.dispose();
    ringMaterial.dispose();
    pingMaterial.dispose();
    targetMaterial.dispose();
  };

  return { sync, ping, dispose };
};
