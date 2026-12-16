import * as THREE from 'three';

import { sampleHeight, type Heightfield } from '@sim/heightfield';
import {
  isCommandable,
  type EntityId,
  type PlayerId,
  type World,
} from '@sim/types';
import type { Vec2 } from '@sim/vec2';

import type { EntityView } from './entities';

/**
 * Turning screen coordinates into things the player meant.
 *
 * Ground picking raycasts the terrain mesh, which is the only way to stay
 * honest once the ground has relief: intersecting a flat plane at y=0 would put
 * the click metres away from the hillside the player was actually pointing at,
 * and the error grows with camera angle.
 *
 * Unit picking goes through the instanced mesh and resolves `instanceId` back
 * to an entity through the per-frame mapping the renderer keeps.
 */

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Picker {
  /** World position under the cursor, or null if the ray misses the map. */
  groundAt: (clientX: number, clientY: number) => Vec2 | null;
  /**
   * Selectable unit under the cursor. Buildings are excluded.
   *
   * Selection and targeting need different answers and used to share one. A
   * click near a factory would resolve to the factory, which is owned but not
   * commandable, so it replaced the player's whole selection with something
   * that could take no orders and was then silently dropped half a second
   * later. New vehicles park at the factory, so this hit exactly when a player
   * was trying to collect them.
   */
  unitAt: (
    clientX: number,
    clientY: number,
    accept?: (id: EntityId) => boolean,
  ) => EntityId | null;
  /** Anything under the cursor, buildings included. For issuing orders at. */
  targetAt: (clientX: number, clientY: number) => EntityId | null;
  /** Owned units whose drawn position falls inside a screen rectangle. */
  unitsInRect: (
    world: World,
    rect: ScreenRect,
    owner: PlayerId,
    alpha: number,
  ) => EntityId[];
}

export const createPicker = (
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
  terrainMesh: THREE.Mesh,
  entityView: EntityView,
  field: Heightfield,
): Picker => {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const projected = new THREE.Vector3();

  const toNdc = (clientX: number, clientY: number): void => {
    const bounds = domElement.getBoundingClientRect();
    pointer.x = ((clientX - bounds.left) / bounds.width) * 2 - 1;
    pointer.y = -((clientY - bounds.top) / bounds.height) * 2 + 1;
  };

  const groundAt = (clientX: number, clientY: number): Vec2 | null => {
    toNdc(clientX, clientY);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObject(terrainMesh, false);
    const hit = hits[0];
    if (hit === undefined) return null;
    return { x: hit.point.x, z: hit.point.z };
  };

  /**
   * Whatever entity is under the cursor, nearest first.
   *
   * Searches units before buildings so that a harvester parked against a
   * refinery wall is still clickable, which is exactly where harvesters live.
   */
  const entityAt = (
    clientX: number,
    clientY: number,
    accept?: (id: EntityId) => boolean,
  ): EntityId | null => {
    toNdc(clientX, clientY);
    raycaster.setFromCamera(pointer, camera);

    for (const { mesh, instances } of entityView.pickLayers) {
      const hits = raycaster.intersectObject(mesh, false);
      for (const hit of hits) {
        if (hit.instanceId === undefined) continue;
        // Instances past the live count are stale leftovers from a bigger frame.
        if (hit.instanceId >= mesh.count) continue;
        const id = instances[hit.instanceId];
        if (id === undefined) continue;
        // Keep searching when the caller rejects this one, so a unit standing
        // in front of a building is still reachable through the building's mesh.
        if (accept !== undefined && !accept(id)) continue;
        return id;
      }
    }
    return null;
  };

  const targetAt = (clientX: number, clientY: number): EntityId | null =>
    entityAt(clientX, clientY);

  const unitsInRect = (
    world: World,
    rect: ScreenRect,
    owner: PlayerId,
    alpha: number,
  ): EntityId[] => {
    const bounds = domElement.getBoundingClientRect();
    const selected: EntityId[] = [];

    for (const entity of world.entities.values()) {
      if (!isCommandable(entity) || entity.owner !== owner) continue;

      // Project the position actually being drawn, interpolation included, so
      // the marquee agrees with what the player can see.
      const at = entityView.smoothedPosition(entity.id, entity.pos, alpha);
      projected.set(at.x, sampleHeight(field, at.x, at.z) + 1, at.z);
      projected.project(camera);

      // Behind the camera.
      if (projected.z > 1) continue;

      const screenX = bounds.left + ((projected.x + 1) / 2) * bounds.width;
      const screenY = bounds.top + ((1 - projected.y) / 2) * bounds.height;

      if (
        screenX >= rect.left &&
        screenX <= rect.right &&
        screenY >= rect.top &&
        screenY <= rect.bottom
      ) {
        selected.push(entity.id);
      }
    }

    // Stable order, so repeated selections produce identical command payloads.
    return selected.sort((a, b) => a - b);
  };

  return { groundAt, unitAt: entityAt, targetAt, unitsInRect };
};
