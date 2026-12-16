/** Plain 2D vector maths on the XZ ground plane. No renderer types in here. */

export interface Vec2 {
  x: number;
  z: number;
}

export const vec2 = (x: number, z: number): Vec2 => ({ x, z });

export const clone = (a: Vec2): Vec2 => ({ x: a.x, z: a.z });

export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, z: a.z + b.z });

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, z: a.z - b.z });

export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, z: a.z * s });

export const lengthSq = (a: Vec2): number => a.x * a.x + a.z * a.z;

export const length = (a: Vec2): number => Math.sqrt(lengthSq(a));

export const distanceSq = (a: Vec2, b: Vec2): number => {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
};

export const distance = (a: Vec2, b: Vec2): number => Math.sqrt(distanceSq(a, b));

export const normalize = (a: Vec2): Vec2 => {
  const len = length(a);
  return len > 1e-9 ? { x: a.x / len, z: a.z / len } : { x: 0, z: 0 };
};

/** Heading in radians, measured so that +Z is 0 and rotation runs toward +X. */
export const heading = (a: Vec2): number => Math.atan2(a.x, a.z);

/** The unit vector a heading points along. The inverse of `heading`. */
export const fromHeading = (angle: number): Vec2 => ({
  x: Math.sin(angle),
  z: Math.cos(angle),
});

/**
 * Shortest signed turn from `a` to `b`, in (-PI, PI].
 *
 * Needed wherever a heading is approached over time rather than assigned. The
 * naive `b - a` takes the long way round whenever the pair straddles the wrap
 * point, which on screen is a vehicle spinning most of a full circle to make a
 * two-degree correction.
 */
export const angleDelta = (a: number, b: number): number => {
  const tau = Math.PI * 2;
  let d = (b - a) % tau;
  if (d > Math.PI) d -= tau;
  if (d < -Math.PI) d += tau;
  return d;
};

/** Linear interpolation, used by the renderer to smooth between sim ticks. */
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  z: a.z + (b.z - a.z) * t,
});
