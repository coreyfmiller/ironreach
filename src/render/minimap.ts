import * as THREE from 'three';

import { sampleHeight, type Heightfield } from '@sim/heightfield';
import type { EntityId, PlayerId, World } from '@sim/types';
import { EXPLORED, UNEXPLORED, canSee, type VisionGrid } from '@sim/vision';

/**
 * The minimap.
 *
 * The single largest thing missing from the game before this. Without one, an
 * attack on the far side of the map announces itself as your income quietly
 * dropping, which reads as the game being broken rather than as you being
 * outplayed. A player has to be able to see the whole board.
 *
 * Drawn with 2D canvas rather than in the 3D scene. The terrain shading is
 * rasterised once at map load, because height and passability never change, and
 * each frame only redraws that bitmap plus the moving parts.
 */

const SIZE = 196;

/** Structures drawn as squares on the minimap. */
const STRUCTURE_KINDS: ReadonlySet<string> = new Set([
  'hq',
  'power',
  'refinery',
  'barracks',
  'factory',
  'techCenter',
  'turret',
]);

/** Red flash marking recent damage, in seconds. */
const ALERT_LIFETIME = 4;

export interface MinimapAlert {
  x: number;
  z: number;
  age: number;
}

export interface Minimap {
  readonly element: HTMLCanvasElement;
  /** Redraw. `viewCorners` are the ground points at the screen's four corners. */
  draw: (
    world: World,
    localPlayer: PlayerId,
    selected: ReadonlySet<EntityId>,
    viewCorners: readonly THREE.Vector3[],
    dt: number,
    vision: VisionGrid | undefined,
  ) => void;
  /** Flash a point, for incoming damage. */
  alert: (x: number, z: number) => void;
  dispose: () => void;
}

export const createMinimap = (
  field: Heightfield,
  onJumpTo: (x: number, z: number) => void,
): Minimap => {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio, 2);
  canvas.width = SIZE * dpr;
  canvas.height = SIZE * dpr;
  canvas.style.cssText = [
    `width:${SIZE}px`,
    `height:${SIZE}px`,
    'display:block',
    'cursor:pointer',
    'border-radius:4px',
  ].join(';');

  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2D canvas context unavailable');
  ctx.scale(dpr, dpr);

  // --- terrain, rasterised once --------------------------------------
  const terrainLayer = document.createElement('canvas');
  terrainLayer.width = field.resolution;
  terrainLayer.height = field.resolution;
  const terrainCtx = terrainLayer.getContext('2d');
  if (terrainCtx === null) throw new Error('2D canvas context unavailable');

  {
    const image = terrainCtx.createImageData(field.resolution, field.resolution);
    let min = Infinity;
    let max = -Infinity;
    for (const h of field.heights) {
      if (h < min) min = h;
      if (h > max) max = h;
    }
    const span = Math.max(max - min, 1e-6);

    for (let i = 0; i < field.heights.length; i++) {
      const height = field.heights[i] ?? 0;
      const t = (height - min) / span;
      const passable = field.passable[i] === 1;

      // Same reading as the 3D view: green low ground, pale high ground, and
      // cliffs distinctly darker so the shape of the map is legible at a glance.
      let r = 74 + t * 60;
      let g = 93 + t * 30;
      let b = 58 + t * 30;
      if (!passable) {
        r *= 0.5;
        g *= 0.5;
        b *= 0.52;
      }

      const o = i * 4;
      image.data[o] = r;
      image.data[o + 1] = g;
      image.data[o + 2] = b;
      image.data[o + 3] = 255;
    }
    terrainCtx.putImageData(image, 0, 0);
  }

  // --- coordinate mapping --------------------------------------------
  const half = field.size / 2;
  const toCanvasX = (x: number): number => ((x + half) / field.size) * SIZE;
  const toCanvasY = (z: number): number => ((z + half) / field.size) * SIZE;
  const toWorld = (px: number, py: number): { x: number; z: number } => ({
    x: (px / SIZE) * field.size - half,
    z: (py / SIZE) * field.size - half,
  });

  const alerts: MinimapAlert[] = [];

  const alert = (x: number, z: number): void => {
    // Collapse alerts that are close together, so one skirmish is one marker
    // rather than forty overlapping rings.
    const existing = alerts.find(
      (a) => Math.hypot(a.x - x, a.z - z) < 18,
    );
    if (existing !== undefined) {
      existing.age = 0;
      return;
    }
    if (alerts.length > 8) alerts.shift();
    alerts.push({ x, z, age: 0 });
  };

  // --- interaction -----------------------------------------------------
  let dragging = false;
  const jumpFromEvent = (event: PointerEvent): void => {
    const bounds = canvas.getBoundingClientRect();
    const px = Math.max(0, Math.min(event.clientX - bounds.left, SIZE));
    const py = Math.max(0, Math.min(event.clientY - bounds.top, SIZE));
    const world = toWorld(px, py);
    onJumpTo(world.x, world.z);
  };

  const onPointerDown = (event: PointerEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    canvas.setPointerCapture(event.pointerId);
    jumpFromEvent(event);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    jumpFromEvent(event);
  };
  const onPointerUp = (event: PointerEvent): void => {
    dragging = false;
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  };
  // Swallow clicks so dragging the minimap never also box-selects the world.
  const swallow = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('contextmenu', swallow);
  canvas.addEventListener('dblclick', swallow);

  const TEAM: Record<PlayerId, string> = {
    1: '#6fc4f5',
    2: '#ff6b66',
  };

  const draw = (
    world: World,
    localPlayer: PlayerId,
    selected: ReadonlySet<EntityId>,
    viewCorners: readonly THREE.Vector3[],
    dt: number,
    vision: VisionGrid | undefined,
  ): void => {
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(terrainLayer, 0, 0, SIZE, SIZE);

    // --- ore -----------------------------------------------------------
    for (const entity of world.entities.values()) {
      if (vision !== undefined && !canSee(vision, localPlayer, entity)) continue;
      if (entity.kind !== 'resourceNode' || entity.remaining <= 0) continue;
      ctx.fillStyle = '#e3b64e';
      ctx.beginPath();
      ctx.arc(toCanvasX(entity.pos.x), toCanvasY(entity.pos.z), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- buildings, then units, so units sit on top --------------------
    for (const entity of world.entities.values()) {
      if (vision !== undefined && !canSee(vision, localPlayer, entity)) continue;
      if (!STRUCTURE_KINDS.has(entity.kind)) continue;
      const size = entity.kind === 'hq' ? 4.2 : entity.kind === 'turret' ? 2.2 : 3.4;
      ctx.fillStyle = TEAM[entity.owner] ?? '#aaa';
      ctx.fillRect(toCanvasX(entity.pos.x) - size, toCanvasY(entity.pos.z) - size, size * 2, size * 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(toCanvasX(entity.pos.x) - size, toCanvasY(entity.pos.z) - size, size * 2, size * 2);
    }

    for (const entity of world.entities.values()) {
      if (vision !== undefined && !canSee(vision, localPlayer, entity)) continue;
      if (entity.kind !== 'harvester' && entity.kind !== 'combat') continue;
      const x = toCanvasX(entity.pos.x);
      const y = toCanvasY(entity.pos.z);
      // Tanks read larger than harvesters, so army movement is distinguishable
      // from economy movement without squinting.
      const radius = entity.kind === 'combat' ? 2.4 : 1.7;

      if (selected.has(entity.id)) {
        ctx.strokeStyle = '#7bf59c';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, radius + 1.6, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = TEAM[entity.owner] ?? '#aaa';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- alerts ---------------------------------------------------------
    for (let i = alerts.length - 1; i >= 0; i--) {
      const a = alerts[i];
      if (a === undefined) continue;
      a.age += dt;
      if (a.age >= ALERT_LIFETIME) {
        alerts.splice(i, 1);
        continue;
      }
      // Pulse rather than fade: a steady ring is easy to stop noticing.
      const pulse = 0.5 + 0.5 * Math.sin(a.age * 9);
      const fade = 1 - a.age / ALERT_LIFETIME;
      ctx.strokeStyle = `rgba(255, 90, 80, ${(0.35 + pulse * 0.55) * fade})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(
        toCanvasX(a.x),
        toCanvasY(a.z),
        5 + pulse * 5,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }

    // --- fog of war ------------------------------------------------------
    // Painted over the terrain and under the camera outline, so unexplored
    // ground reads as genuinely unknown rather than as merely dark terrain.
    if (vision !== undefined) {
      const cell = SIZE / vision.resolution;
      for (let row = 0; row < vision.resolution; row++) {
        for (let col = 0; col < vision.resolution; col++) {
          const s = vision.state[row * vision.resolution + col] ?? UNEXPLORED;
          if (s === 2) continue;
          ctx.fillStyle =
            s === EXPLORED ? 'rgba(6,10,14,0.5)' : 'rgba(4,6,9,0.93)';
          // Half-pixel overdraw, or seams show between cells.
          ctx.fillRect(col * cell, row * cell, cell + 0.6, cell + 0.6);
        }
      }
    }

    // --- camera footprint -------------------------------------------------
    if (viewCorners.length === 4) {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      viewCorners.forEach((corner, index) => {
        const x = toCanvasX(corner.x);
        const y = toCanvasY(corner.z);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.stroke();
    }
  };

  const dispose = (): void => {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('contextmenu', swallow);
    canvas.removeEventListener('dblclick', swallow);
    canvas.remove();
  };

  return { element: canvas, draw, alert, dispose };
};

/**
 * Where the screen's four corners land on the ground.
 *
 * Unprojects the corners and intersects each ray with a horizontal plane at
 * roughly the height the camera is looking at. An approximation, because the
 * ground is not flat, but it tracks the real view closely enough that the
 * rectangle on the minimap matches what is on screen.
 */
export const viewFootprint = (
  camera: THREE.PerspectiveCamera,
  field: Heightfield,
  lookingAt: THREE.Vector3,
  out: THREE.Vector3[],
): THREE.Vector3[] => {
  const planeHeight = sampleHeight(field, lookingAt.x, lookingAt.z);
  const corners: Array<[number, number]> = [
    [-1, 1],
    [1, 1],
    [1, -1],
    [-1, -1],
  ];

  out.length = 0;
  for (const [nx, ny] of corners) {
    const point = new THREE.Vector3(nx, ny, 0.5).unproject(camera);
    const direction = point.sub(camera.position).normalize();

    // Ray pointing away from the ground: clamp to the map edge rather than
    // producing a wild intersection behind the camera.
    if (Math.abs(direction.y) < 1e-4) {
      out.push(new THREE.Vector3(lookingAt.x, planeHeight, lookingAt.z));
      continue;
    }

    const t = (planeHeight - camera.position.y) / direction.y;
    const hit =
      t > 0
        ? camera.position.clone().addScaledVector(direction, t)
        : new THREE.Vector3(lookingAt.x, planeHeight, lookingAt.z);

    const limit = field.size;
    hit.x = Math.max(-limit, Math.min(limit, hit.x));
    hit.z = Math.max(-limit, Math.min(limit, hit.z));
    out.push(hit);
  }

  return out;
};
