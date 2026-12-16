import * as THREE from 'three';

import { BUILD_RADIUS, STRUCTURES, type Placeable } from '@sim/constants';
import { sampleHeight, type Heightfield } from '@sim/heightfield';
import type { PlacementError } from '@sim/structures';

/**
 * The placement ghost.
 *
 * Shows the footprint, the build radius it has to sit inside, and whether the
 * spot is legal. A ghost that is merely red teaches a player nothing and they
 * will keep clicking the same invalid square, so the reason is reported in text
 * alongside this by the HUD.
 */

const VALID = new THREE.Color(0x6fcf79);
const INVALID = new THREE.Color(0xe05656);

export interface PlacementGhost {
  /** Position and validity. Pass null to hide. */
  show: (
    what: Placeable,
    x: number,
    z: number,
    error: PlacementError,
  ) => void;
  hide: () => void;
  dispose: () => void;
}

export const createPlacementGhost = (
  scene: THREE.Scene,
  field: Heightfield,
): PlacementGhost => {
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  // Footprint box, drawn as a translucent solid so it reads as volume rather
  // than as a decal lying on the hillside.
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const boxMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const box = new THREE.Mesh(boxGeometry, boxMaterial);
  group.add(box);

  const edgeMaterial = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 });
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(boxGeometry),
    edgeMaterial,
  );
  group.add(edges);

  // Build radius ring, so the player can see where they are allowed to reach.
  const ringGeometry = new THREE.RingGeometry(BUILD_RADIUS - 0.6, BUILD_RADIUS, 64);
  ringGeometry.rotateX(-Math.PI / 2);
  const ringMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const radiusRing = new THREE.Mesh(ringGeometry, ringMaterial);
  group.add(radiusRing);

  const show = (
    what: Placeable,
    x: number,
    z: number,
    error: PlacementError,
  ): void => {
    const spec = STRUCTURES[what];
    const height = what === 'refinery' ? 5.5 : 4;
    const y = sampleHeight(field, x, z);

    box.scale.set(spec.halfExtent * 2, height, spec.halfExtent * 2);
    box.position.set(x, y + height / 2, z);
    edges.scale.copy(box.scale);
    edges.position.copy(box.position);
    radiusRing.position.set(x, y + 0.3, z);

    const colour = error === 'ok' ? VALID : INVALID;
    boxMaterial.color.copy(colour);
    edgeMaterial.color.copy(colour);
    ringMaterial.color.copy(colour);

    group.visible = true;
  };

  const hide = (): void => {
    group.visible = false;
  };

  const dispose = (): void => {
    scene.remove(group);
    boxGeometry.dispose();
    boxMaterial.dispose();
    edges.geometry.dispose();
    edgeMaterial.dispose();
    ringGeometry.dispose();
    ringMaterial.dispose();
  };

  return { show, hide, dispose };
};
