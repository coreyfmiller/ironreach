import * as THREE from 'three';

import { MAP_SIZE } from '@sim/constants';

/**
 * Classic RTS camera: a ground-plane focus point viewed from a fixed pitch.
 *
 * Yaw is adjustable, which is the one thing a 2D sprite RTS cannot do. Being
 * able to swing the camera around a ridge is a good chunk of why this is worth
 * building in 3D at all.
 *
 * Controls
 *   W A S D / arrows   pan
 *   Q E                rotate
 *   wheel              zoom
 *   middle drag        pan
 *
 * Right-drag used to pan too, but right-click is the order button in every RTS
 * worth copying, so the camera gives it up. This still suppresses the browser
 * context menu, which the input layer then acts on.
 */

const PITCH = THREE.MathUtils.degToRad(52);
const MIN_DISTANCE = 26;
const MAX_DISTANCE = 420;
const PAN_SPEED = 90; // ground units per second at mid zoom
const ROTATE_SPEED = 1.5; // radians per second
const ZOOM_STEP = 0.0016;
const DAMPING = 12; // higher is snappier

export interface CameraRig {
  update: (dt: number) => void;
  focus: (x: number, z: number) => void;
  dispose: () => void;
  readonly target: THREE.Vector3;
}

export const createCameraRig = (
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
): CameraRig => {
  const target = new THREE.Vector3(0, 0, 0);
  const desiredTarget = new THREE.Vector3(0, 0, 0);
  let yaw = 0;
  let desiredYaw = 0;
  let distance = 130;
  let desiredDistance = 130;

  const pressed = new Set<string>();
  const offset = new THREE.Vector3();

  const onKeyDown = (event: KeyboardEvent): void => {
    pressed.add(event.code);
  };
  const onKeyUp = (event: KeyboardEvent): void => {
    pressed.delete(event.code);
  };
  const onBlur = (): void => {
    pressed.clear();
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    desiredDistance = THREE.MathUtils.clamp(
      desiredDistance * (1 + event.deltaY * ZOOM_STEP),
      MIN_DISTANCE,
      MAX_DISTANCE,
    );
  };

  let dragging = false;
  const onPointerDown = (event: PointerEvent): void => {
    // Middle button only. Right-drag used to pan, but right-click is the order
    // button in every RTS worth copying, so the camera gives it up.
    if (event.button !== 1) return;
    dragging = true;
    domElement.setPointerCapture(event.pointerId);
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    if (domElement.hasPointerCapture(event.pointerId)) {
      domElement.releasePointerCapture(event.pointerId);
    }
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    // Scale drag with zoom so the ground tracks the cursor at any altitude.
    const metresPerPixel = (distance * 0.0022) + 0.01;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    const dx = -event.movementX * metresPerPixel;
    const dz = -event.movementY * metresPerPixel;
    desiredTarget.x += dx * cos - dz * sin;
    desiredTarget.z += dx * sin + dz * cos;
  };
  const onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('contextmenu', onContextMenu);

  const update = (dt: number): void => {
    const held = (...codes: string[]): boolean => codes.some((c) => pressed.has(c));

    let forward = 0;
    let strafe = 0;
    if (held('KeyW', 'ArrowUp')) forward += 1;
    if (held('KeyS', 'ArrowDown')) forward -= 1;
    if (held('KeyD', 'ArrowRight')) strafe += 1;
    if (held('KeyA', 'ArrowLeft')) strafe -= 1;
    if (held('KeyQ')) desiredYaw -= ROTATE_SPEED * dt;
    if (held('KeyE')) desiredYaw += ROTATE_SPEED * dt;

    if (forward !== 0 || strafe !== 0) {
      // Pan faster when zoomed out, so crossing the map takes similar effort.
      const speed = PAN_SPEED * (distance / 130) * dt;
      const length = Math.hypot(forward, strafe);
      const nf = (forward / length) * speed;
      const ns = (strafe / length) * speed;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      desiredTarget.x += ns * cos + nf * sin;
      desiredTarget.z += ns * sin - nf * cos;
    }

    const bound = MAP_SIZE / 2;
    desiredTarget.x = THREE.MathUtils.clamp(desiredTarget.x, -bound, bound);
    desiredTarget.z = THREE.MathUtils.clamp(desiredTarget.z, -bound, bound);

    // Exponential smoothing, framerate independent.
    const t = 1 - Math.exp(-DAMPING * dt);
    target.lerp(desiredTarget, t);
    yaw += (desiredYaw - yaw) * t;
    distance += (desiredDistance - distance) * t;

    const horizontal = Math.cos(PITCH) * distance;
    offset.set(
      Math.sin(yaw) * horizontal,
      Math.sin(PITCH) * distance,
      Math.cos(yaw) * horizontal,
    );
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
  };

  const focus = (x: number, z: number): void => {
    desiredTarget.set(x, 0, z);
    target.set(x, 0, z);
  };

  const dispose = (): void => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    domElement.removeEventListener('wheel', onWheel);
    domElement.removeEventListener('pointerdown', onPointerDown);
    domElement.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    domElement.removeEventListener('contextmenu', onContextMenu);
    pressed.clear();
  };

  return { update, focus, dispose, target };
};
