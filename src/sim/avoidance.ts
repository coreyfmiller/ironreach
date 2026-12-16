import { SEPARATION } from './constants';
import type { EntityId } from './types';
import type { Vec2 } from './vec2';

/** The least a thing needs to be for crowd purposes. */
export interface Crowdable {
  readonly id: EntityId;
  readonly pos: Vec2;
}

/**
 * Local avoidance.
 *
 * The flow field settles *where* units go, so they no longer fight each other
 * over the route. It says nothing about them occupying the same square metre,
 * and without this a group arriving anywhere collapses into one overlapping
 * stack. That stack is most of what makes an old RTS read as old.
 *
 * A separation force is the cheap 80% of the solution. Every unit is pushed
 * away from neighbours inside a radius, weighted by how close they are, and
 * that pressure is blended into the travel direction rather than replacing it,
 * so units still make progress while spreading out. Proper reciprocal velocity
 * obstacles handle head-on traffic better and cost considerably more; this is
 * the right trade until there is traffic worth the price.
 *
 * Determinism holds because neighbours are visited in entity id order, which is
 * stable across machines.
 */

/**
 * Push away from crowding neighbours.
 *
 * @param neighbours Every unit that could crowd this one. Built once per step
 *   by the caller; rebuilding it per unit would make this quadratic in
 *   allocations as well as comparisons.
 * @returns An unnormalised push, zero when nothing is close.
 */
export const separation = (
  unit: Crowdable,
  neighbours: readonly Crowdable[],
): Vec2 => {
  const radius = SEPARATION.radius;
  let pushX = 0;
  let pushZ = 0;

  for (const other of neighbours) {
    if (other.id === unit.id) continue;

    const dx = unit.pos.x - other.pos.x;
    const dz = unit.pos.z - other.pos.z;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq >= radius * radius) continue;

    const distance = Math.sqrt(distanceSq);
    if (distance < 1e-6) {
      // Exactly coincident, which has no meaningful direction. Nudge apart
      // along a stable axis derived from id so the pair always resolves the
      // same way instead of jittering.
      const sign = unit.id < other.id ? -1 : 1;
      pushX += sign * 0.5;
      continue;
    }

    // Linear falloff: touching units push hard, distant ones barely at all.
    const strength = (radius - distance) / radius;
    pushX += (dx / distance) * strength;
    pushZ += (dz / distance) * strength;
  }

  return { x: pushX, z: pushZ };
};

/**
 * Blend a travel direction with crowd pressure.
 *
 * Travel keeps priority. Separation is capped so a tight crowd cannot overpower
 * the route and leave units milling about instead of arriving.
 */
export const blendSeparation = (
  direction: Vec2,
  push: Vec2,
  weight: number = SEPARATION.strength,
): Vec2 => {
  if (push.x === 0 && push.z === 0) return direction;

  const magnitude = Math.hypot(push.x, push.z);
  const capped = Math.min(magnitude, 1);
  const scale = (capped / magnitude) * weight;

  const x = direction.x + push.x * scale;
  const z = direction.z + push.z * scale;
  const length = Math.hypot(x, z);
  if (length < 1e-6) return direction;

  return { x: x / length, z: z / length };
};
