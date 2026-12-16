import * as THREE from 'three';

/**
 * Unit and building geometry.
 *
 * Every model splits into three meshes sharing one transform:
 *
 *  - **chassis**, neutral industrial metal
 *  - **accent**, the owner's colour
 *  - **glow**, emissive glass and lamps
 *
 * The chassis/accent split is the single biggest reason this stopped looking
 * like placeholder art. Painting a whole object in team colour gives a solid
 * blue box and a solid red box, which reads as programmer art however well lit,
 * because nothing real is one flat colour. A small saturated accent against
 * neutral metal also pops harder than a large saturated mass against terrain.
 *
 * The glow slot exists because the renderer has a bloom pass with a high
 * threshold. Emissive windows and headlamps are the only things in the scene
 * bright enough to trigger it, and a handful of glowing pixels does more for
 * perceived fidelity than any amount of extra polygons.
 *
 * Two rules do most of the work in here:
 *
 * 1. **Chamfer everything.** A raw `BoxGeometry` has perfectly sharp edges,
 *    which never occur on real machinery and read as untextured CG instantly.
 *    A chamfer catches a highlight along every edge, which is most of what
 *    separates "a box" from "a fabricated steel part".
 * 2. **Add parts that do a job.** Hatches, vents, tool stowage, handrails,
 *    aerials. Detail that implies function reads as design; detail scattered for
 *    its own sake reads as noise.
 */

export interface ModelParts {
  readonly chassis: THREE.BufferGeometry;
  readonly accent: THREE.BufferGeometry;
  readonly glow: THREE.BufferGeometry;
}

interface Part {
  geometry: THREE.BufferGeometry;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
}

// ------------------------------------------------------------------ helpers

/**
 * A box with chamfered edges.
 *
 * Built by extruding a rounded rectangle, which bevels the outline and both
 * caps in one go. Costs roughly ten times the vertices of a `BoxGeometry` and
 * is worth every one of them: geometry is shared across all instances, so the
 * cost is paid once per model rather than once per unit.
 */
const chamferBox = (
  width: number,
  height: number,
  depth: number,
  chamfer = 0.07,
): THREE.BufferGeometry => {
  const c = Math.min(chamfer, width / 3, height / 3, depth / 3);
  const w = Math.max(width - c * 2, 0.01);
  const h = Math.max(height - c * 2, 0.01);

  const shape = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.min(c * 1.6, hw * 0.9, hh * 0.9);
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - c * 2, 0.01),
    bevelEnabled: true,
    bevelThickness: c,
    bevelSize: c,
    bevelSegments: 1,
    curveSegments: 2,
    steps: 1,
  });
  geometry.center();
  return geometry;
};

/** Merge parts into one geometry, baking each part's transform. */
const merge = (parts: Part[]): THREE.BufferGeometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const vertex = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (const part of parts) {
    const source =
      part.geometry.index === null ? part.geometry : part.geometry.toNonIndexed();

    matrix.compose(
      new THREE.Vector3(...(part.position ?? [0, 0, 0])),
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(...(part.rotation ?? [0, 0, 0])),
      ),
      new THREE.Vector3(...(part.scale ?? [1, 1, 1])),
    );
    normalMatrix.getNormalMatrix(matrix);

    const pos = source.attributes.position as THREE.BufferAttribute;
    const nrm = source.attributes.normal as THREE.BufferAttribute;

    for (let i = 0; i < pos.count; i++) {
      vertex.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      positions.push(vertex.x, vertex.y, vertex.z);
      normal.fromBufferAttribute(nrm, i).applyMatrix3(normalMatrix).normalize();
      normals.push(normal.x, normal.y, normal.z);
    }

    if (source !== part.geometry) source.dispose();
    part.geometry.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.computeBoundingSphere();
  return geometry;
};

const cylinder = (
  radius: number,
  height: number,
  segments = 10,
  taper = radius,
): THREE.BufferGeometry =>
  new THREE.CylinderGeometry(taper, radius, height, segments);

/** Track unit: side plate, tread links, sprockets and return rollers. */
const trackAssembly = (
  length: number,
  width: number,
  height: number,
  gauge: number,
  links: number,
): Part[] => {
  const parts: Part[] = [];

  for (const side of [-gauge, gauge]) {
    // Side plate.
    parts.push({
      geometry: chamferBox(width, height, length, 0.09),
      position: [side, height / 2, 0],
    });
    // Drive sprocket and idler, one at each end.
    for (const z of [-length / 2 + 0.25, length / 2 - 0.25]) {
      parts.push({
        geometry: cylinder(height * 0.52, width * 1.08, 10),
        position: [side, height / 2, z],
        rotation: [0, 0, Math.PI / 2],
      });
    }
    // Return rollers along the top run.
    for (let i = 0; i < 3; i++) {
      const z = -length * 0.28 + (length * 0.56 * i) / 2;
      parts.push({
        geometry: cylinder(height * 0.17, width * 0.7, 6),
        position: [side, height * 0.92, z],
        rotation: [0, 0, Math.PI / 2],
      });
    }
    // Tread links. The repeated notches along the bottom edge are what makes a
    // track read as a track rather than as a dark box.
    for (let i = 0; i < links; i++) {
      const z = -length / 2 + 0.3 + ((length - 0.6) / (links - 1)) * i;
      parts.push({
        geometry: new THREE.BoxGeometry(width * 1.12, height * 0.2, length / links * 0.55),
        position: [side, height * 0.12, z],
      });
    }
  }

  return parts;
};

/** Road wheels between the sprockets. */
const roadWheels = (
  count: number,
  radius: number,
  span: number,
  gauge: number,
  y: number,
): Part[] => {
  const parts: Part[] = [];
  for (let i = 0; i < count; i++) {
    const z = -span / 2 + (span / (count - 1)) * i;
    for (const side of [-gauge, gauge]) {
      parts.push({
        geometry: cylinder(radius, 0.42, 10),
        position: [side, y, z],
        rotation: [0, 0, Math.PI / 2],
      });
      // Hub cap, so wheels are not featureless discs.
      parts.push({
        geometry: cylinder(radius * 0.38, 0.5, 6),
        position: [side, y, z],
        rotation: [0, 0, Math.PI / 2],
      });
    }
  }
  return parts;
};

/** Handrail: two stanchions and a top rail. Pure "this is a real machine". */
const handrail = (
  length: number,
  height: number,
  at: [number, number, number],
  alongZ = true,
): Part[] => {
  const [x, y, z] = at;
  const rail: Part = {
    geometry: alongZ
      ? new THREE.BoxGeometry(0.07, 0.07, length)
      : new THREE.BoxGeometry(length, 0.07, 0.07),
    position: [x, y + height, z],
  };

  const stanchions: Array<[number, number, number]> = alongZ
    ? [
        [x, y + height / 2, z - length / 2 + 0.06],
        [x, y + height / 2, z + length / 2 - 0.06],
      ]
    : [
        [x - length / 2 + 0.06, y + height / 2, z],
        [x + length / 2 - 0.06, y + height / 2, z],
      ];

  return [
    rail,
    ...stanchions.map((position): Part => ({
      geometry: new THREE.BoxGeometry(0.07, height, 0.07),
      position,
    })),
  ];
};

/** Smoke grenade launchers or similar clustered tubes. */
const tubeCluster = (
  count: number,
  at: [number, number, number],
  spread: number,
): Part[] => {
  const parts: Part[] = [];
  for (let i = 0; i < count; i++) {
    parts.push({
      geometry: cylinder(0.08, 0.42, 6),
      position: [at[0] + (i - (count - 1) / 2) * spread, at[1], at[2]],
      rotation: [-0.5, 0, 0],
    });
  }
  return parts;
};

const EMPTY = (): THREE.BufferGeometry => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
  return geometry;
};

// ---------------------------------------------------------------- harvester

/**
 * Harvester: a mining truck. Heavy toothed scoop, hopper, set-back cab.
 *
 * The scoop and hopper are what make its job legible without a label, which
 * matters because it is the only unit in the game that does not fight.
 */
/**
 * Harvester, with its working parts split out so they can be animated.
 *
 * Instanced rendering shares one geometry across every copy of a unit, so a
 * part cannot be moved for one harvester and not another — unless it is its own
 * instanced mesh with its own per-instance transform. The boom and the ore load
 * are therefore separate meshes that ride the body's matrix with an extra local
 * transform applied on top.
 *
 * `BOOM_PIVOT` is where the arms hinge on the body. Geometry for the boom is
 * authored in body space, so rotating it about this point is what produces a
 * digging stroke rather than a part sliding through the hull.
 */
export const BOOM_PIVOT: readonly [number, number, number] = [0, 1.5, 1.1];

/**
 * Where the ore heap rests on the hopper floor.
 *
 * The heap is authored full-size around (0, 1.72, -0.3) and scaled down by how
 * much the unit is carrying. Scaling about the mesh origin instead would drag
 * the whole pile down into the hull, so the load transform scales about this
 * point: the centre of the heap's footprint, at its base. A small load then
 * sits on the hopper floor and grows upward out of it.
 */
export const LOAD_ANCHOR: readonly [number, number, number] = [0, 1.35, -0.3];

export interface HarvesterModel extends ModelParts {
  /** Boom arms and scoop. Hinges about `BOOM_PIVOT`. */
  readonly boom: THREE.BufferGeometry;
  /** Ore heaped in the hopper. Scaled by how full the unit is. */
  readonly load: THREE.BufferGeometry;
}

export const harvesterModel = (): HarvesterModel => ({
  chassis: merge([
    ...trackAssembly(4.6, 0.95, 1, 1.3, 9),
    ...roadWheels(4, 0.5, 3.2, 1.3, 0.5),
    // Hopper, stepped so it is not one slab. Open-topped, so the ore inside
    // shows: a player should be able to read a full harvester at a glance.
    ...[-1.19, 1.19].map((x) => ({
      geometry: chamferBox(0.14, 1.5, 3.1, 0.06),
      position: [x, 1.75, -0.3] as [number, number, number],
    })),
    ...[-1.85, 1.25].map((z) => ({
      geometry: chamferBox(2.5, 1.5, 0.14, 0.06),
      position: [0, 1.75, -0.3 + z] as [number, number, number],
    })),
    { geometry: chamferBox(2.5, 0.22, 3.1, 0.07), position: [0, 1.1, -0.3] },
    // Hopper ribs.
    ...[-0.9, 0, 0.9].map((z) => ({
      geometry: new THREE.BoxGeometry(2.58, 0.12, 0.16),
      position: [0, 1.75, -0.3 + z] as [number, number, number],
    })),
    // Cab shell, with the windows cut in as separate glow parts.
    { geometry: chamferBox(1.75, 1.05, 1.3, 0.09), position: [0, 2.35, 1.15] },
    { geometry: chamferBox(1.85, 0.12, 1.4, 0.05), position: [0, 2.95, 1.15] },
    // Exhaust stack with a rain cap.
    { geometry: cylinder(0.15, 1.2, 8), position: [-1, 3.1, -1.4] },
    { geometry: cylinder(0.22, 0.12, 8), position: [-1, 3.74, -1.4] },
    ...handrail(2.4, 0.4, [0, 2.9, -0.3], true),
  ]),

  boom: merge([
    // Arms, reaching forward and down from the hinge.
    ...[-1, 1].map((side) => ({
      geometry: chamferBox(0.2, 0.2, 1.9, 0.04),
      position: [side * 1.1, 1.35, 1.75] as [number, number, number],
      rotation: [0.34, 0, 0] as [number, number, number],
    })),
    // Hydraulic rams above the arms.
    ...[-1, 1].map((side) => ({
      geometry: cylinder(0.09, 1.3, 6),
      position: [side * 0.82, 1.72, 1.6] as [number, number, number],
      rotation: [1.15, 0, 0] as [number, number, number],
    })),
    // Scoop: back plate, cheeks and a row of digging teeth.
    {
      geometry: chamferBox(2.95, 0.32, 1.6, 0.06),
      position: [0, 0.92, 2.45],
      rotation: [-0.44, 0, 0],
    },
    ...[-1.4, 1.4].map((x) => ({
      geometry: chamferBox(0.22, 0.95, 1.5, 0.05),
      position: [x, 1.08, 2.35] as [number, number, number],
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      geometry: new THREE.ConeGeometry(0.1, 0.38, 4),
      position: [-1.15 + i * 0.46, 0.68, 3.05] as [number, number, number],
      rotation: [1.25, 0, 0] as [number, number, number],
    })),
  ]),

  // Heaped ore. Authored at full size and scaled down by the carried fraction,
  // so the pile visibly grows as the unit works.
  load: merge([
    ...Array.from({ length: 7 }, (_, i) => {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const r = i === 0 ? 0 : 0.62;
      return {
        geometry: new THREE.IcosahedronGeometry(i === 0 ? 0.52 : 0.38, 0),
        position: [Math.cos(a) * r, 1.72, -0.3 + Math.sin(a) * r * 1.5] as [
          number,
          number,
          number,
        ],
        rotation: [a, a * 0.7, 0] as [number, number, number],
        scale: [1, 0.72, 1] as [number, number, number],
      };
    }),
  ]),
  accent: merge([
    { geometry: chamferBox(1.82, 0.34, 1.37, 0.05), position: [0, 1.82, 1.15] },
    { geometry: chamferBox(2.56, 0.34, 1.3, 0.05), position: [0, 1.3, -0.3] },
    // Hazard flash on the scoop back.
    { geometry: chamferBox(2.4, 0.2, 0.18, 0.04), position: [0, 1.22, 2.1] },
  ]),
  glow: merge([
    // Cab glazing: front and both sides.
    { geometry: new THREE.BoxGeometry(1.42, 0.52, 0.06), position: [0, 2.45, 1.82] },
    ...[-0.9, 0.9].map((x) => ({
      geometry: new THREE.BoxGeometry(0.06, 0.48, 0.9),
      position: [x, 2.45, 1.15] as [number, number, number],
    })),
    // Work lamps and a roof beacon.
    ...[-0.6, 0.6].map((x) => ({
      geometry: cylinder(0.12, 0.08, 8),
      position: [x, 1.95, 1.84] as [number, number, number],
      rotation: [Math.PI / 2, 0, 0] as [number, number, number],
    })),
    { geometry: cylinder(0.11, 0.18, 6), position: [0.62, 3.08, 1.15] },
  ]),
});

// -------------------------------------------------------------------- scout

/**
 * Scout: a light wheeled car. Low, wedge-nosed, obviously fast.
 *
 * A player has to tell at a glance that this is the thing that gets somewhere
 * quickly and dies when shot, so the silhouette is kept thin and the detail is
 * all "civilian vehicle with a gun bolted on".
 */
export const scoutModel = (): ModelParts => ({
  chassis: merge([
    // Wheels, larger than scale so it reads as an off-roader.
    ...Array.from({ length: 3 }, (_, i) => i).flatMap((i) => {
      const z = -1.2 + i * 1.2;
      return [-0.95, 0.95].flatMap((side) => [
        {
          geometry: cylinder(0.52, 0.48, 12),
          position: [side, 0.52, z] as [number, number, number],
          rotation: [0, 0, Math.PI / 2] as [number, number, number],
        },
        {
          geometry: cylinder(0.2, 0.56, 6),
          position: [side, 0.52, z] as [number, number, number],
          rotation: [0, 0, Math.PI / 2] as [number, number, number],
        },
      ]);
    }),
    // Chassis rails and wedge hull.
    { geometry: chamferBox(1.75, 0.34, 3.2, 0.07), position: [0, 0.8, 0] },
    { geometry: chamferBox(1.7, 0.52, 2.1, 0.09), position: [0, 1.15, -0.3] },
    {
      geometry: chamferBox(1.5, 0.42, 1.25, 0.08),
      position: [0, 1.12, 1.25],
      rotation: [0.32, 0, 0],
    },
    // Bull bar and bumper.
    { geometry: chamferBox(1.6, 0.14, 0.14, 0.04), position: [0, 0.9, 1.95] },
    ...[-0.6, 0.6].map((x) => ({
      geometry: new THREE.BoxGeometry(0.1, 0.46, 0.1),
      position: [x, 1.12, 1.95] as [number, number, number],
    })),
    // Open turret ring with a light autocannon.
    { geometry: cylinder(0.52, 0.34, 10, 0.46), position: [0, 1.55, -0.4] },
    { geometry: chamferBox(0.42, 0.34, 0.5, 0.05), position: [0, 1.76, -0.3] },
    { geometry: cylinder(0.075, 1.7, 8), position: [0, 1.78, 0.5], rotation: [Math.PI / 2, 0, 0] },
    { geometry: cylinder(0.11, 0.2, 8), position: [0, 1.78, 1.32], rotation: [Math.PI / 2, 0, 0] },
    // Roll cage.
    ...[-0.62, 0.62].flatMap((x) => [
      { geometry: new THREE.BoxGeometry(0.1, 0.72, 0.1), position: [x, 1.72, -1.25] as [number, number, number] },
    ]),
    { geometry: new THREE.BoxGeometry(1.34, 0.1, 0.1), position: [0, 2.07, -1.25] },
    // Spare wheel on the tail.
    {
      geometry: new THREE.TorusGeometry(0.36, 0.14, 6, 12),
      position: [0, 1.25, -1.72],
      rotation: [0, 0, 0],
    },
    // Whip aerial.
    { geometry: cylinder(0.03, 1.5, 4), position: [-0.72, 2.1, -1] },
  ]),
  accent: merge([
    { geometry: chamferBox(1.78, 0.2, 2, 0.04), position: [0, 0.98, -0.3] },
    { geometry: chamferBox(0.8, 0.16, 0.16, 0.03), position: [0, 1.3, 1.88] },
    { geometry: cylinder(0.55, 0.12, 10), position: [0, 1.74, -0.4] },
  ]),
  glow: merge([
    // Windscreen and headlamps.
    {
      geometry: new THREE.BoxGeometry(1.3, 0.38, 0.05),
      position: [0, 1.28, 1.63],
      rotation: [0.32, 0, 0],
    },
    ...[-0.55, 0.55].map((x) => ({
      geometry: cylinder(0.13, 0.07, 8),
      position: [x, 1.0, 1.99] as [number, number, number],
      rotation: [Math.PI / 2, 0, 0] as [number, number, number],
    })),
  ]),
});

// --------------------------------------------------------------------- tank

/**
 * Tank: the line unit. Broad tracks, sloped glacis, cupola, stowage.
 *
 * The most detailed model in the set, because it is the one a player looks at
 * most and the one most often sitting still under the camera.
 */
export const tankModel = (): ModelParts => ({
  chassis: merge([
    ...trackAssembly(4.8, 1.08, 1.15, 1.4, 11),
    ...roadWheels(5, 0.54, 3.4, 1.4, 0.56),
    // Hull: belly, sloped glacis, engine deck.
    { geometry: chamferBox(2.7, 0.9, 3.9, 0.12), position: [0, 1.4, -0.1] },
    {
      geometry: chamferBox(2.7, 0.78, 1.45, 0.1),
      position: [0, 1.46, 1.9],
      rotation: [-0.58, 0, 0],
    },
    // Engine deck louvres.
    ...Array.from({ length: 4 }, (_, i) => ({
      geometry: new THREE.BoxGeometry(1.7, 0.1, 0.17),
      position: [0, 1.88, -1.1 - i * 0.3] as [number, number, number],
    })),
    // Turret: octagonal with a chamfered roof plate.
    { geometry: cylinder(1.32, 0.9, 8, 1.16), position: [0, 2.28, -0.25] },
    { geometry: chamferBox(2.1, 0.14, 2.1, 0.07), position: [0, 2.78, -0.25] },
    // Mantlet and main gun, thicker at the breech.
    { geometry: chamferBox(0.8, 0.62, 0.65, 0.1), position: [0, 2.26, 0.9] },
    { geometry: cylinder(0.21, 1.1, 10), position: [0, 2.26, 1.55], rotation: [Math.PI / 2, 0, 0] },
    { geometry: cylinder(0.16, 2.1, 10), position: [0, 2.26, 2.6], rotation: [Math.PI / 2, 0, 0] },
    // Muzzle brake.
    { geometry: cylinder(0.24, 0.42, 10), position: [0, 2.26, 3.72], rotation: [Math.PI / 2, 0, 0] },
    // Commander's cupola and hatch.
    { geometry: cylinder(0.38, 0.34, 10), position: [0.42, 2.94, -0.6] },
    { geometry: cylinder(0.34, 0.1, 10), position: [0.42, 3.14, -0.72], rotation: [0.42, 0, 0] },
    // Coaxial machine gun.
    { geometry: cylinder(0.06, 0.9, 6), position: [0.45, 2.52, 1.2], rotation: [Math.PI / 2, 0, 0] },
    // Turret stowage basket.
    { geometry: chamferBox(1.5, 0.5, 0.7, 0.06), position: [0, 2.36, -1.45] },
    ...Array.from({ length: 3 }, (_, i) => ({
      geometry: new THREE.BoxGeometry(1.52, 0.06, 0.06),
      position: [0, 2.18 + i * 0.18, -1.78] as [number, number, number],
    })),
    // Smoke dischargers, both turret cheeks.
    ...tubeCluster(3, [-1.05, 2.5, 0.25], 0.22),
    ...tubeCluster(3, [1.05, 2.5, 0.25], 0.22),
    // Aerial and towing eyes.
    { geometry: cylinder(0.035, 1.7, 4), position: [-0.95, 3.2, -1.1] },
    ...[-0.8, 0.8].map((x) => ({
      geometry: new THREE.TorusGeometry(0.12, 0.05, 5, 8),
      position: [x, 1.1, 2.42] as [number, number, number],
      rotation: [Math.PI / 2, 0, 0] as [number, number, number],
    })),
  ]),
  accent: merge([
    // Turret band, side skirts and a roof panel.
    { geometry: cylinder(1.35, 0.24, 8), position: [0, 2.66, -0.25] },
    ...[-1.37, 1.37].map((x) => ({
      geometry: chamferBox(0.14, 0.42, 3.2, 0.04),
      position: [x, 1.72, -0.1] as [number, number, number],
    })),
    { geometry: chamferBox(0.9, 0.1, 1.1, 0.04), position: [-0.5, 2.86, -0.3] },
  ]),
  glow: merge([
    // Driver's periscopes and headlamps.
    ...[-0.5, 0.5].map((x) => ({
      geometry: new THREE.BoxGeometry(0.3, 0.1, 0.06),
      position: [x, 1.84, 2.42] as [number, number, number],
      rotation: [-0.58, 0, 0] as [number, number, number],
    })),
    ...[-1.05, 1.05].map((x) => ({
      geometry: cylinder(0.14, 0.08, 8),
      position: [x, 1.42, 2.48] as [number, number, number],
      rotation: [Math.PI / 2, 0, 0] as [number, number, number],
    })),
    // Gunner's sight on the turret cheek.
    { geometry: new THREE.BoxGeometry(0.22, 0.16, 0.06), position: [-0.5, 2.46, 1.14] },
  ]),
});

// ---------------------------------------------------------------- artillery

/**
 * Artillery: a self-propelled gun with an exaggerated barrel.
 *
 * The barrel length is deliberately out of proportion. Reach is this unit's
 * entire identity and the only reason to accept how slow and fragile it is, so
 * it has to be readable from across the map rather than discovered in a panel.
 */
export const artilleryModel = (): ModelParts => ({
  chassis: merge([
    ...trackAssembly(5, 1.02, 1.05, 1.34, 11),
    ...roadWheels(5, 0.48, 3.6, 1.34, 0.5),
    { geometry: chamferBox(2.55, 0.95, 4.2, 0.11), position: [0, 1.32, -0.2] },
    // Crew compartment with a sloped shield.
    { geometry: chamferBox(2.2, 0.85, 1.9, 0.1), position: [0, 2.1, -1.1] },
    {
      geometry: chamferBox(2.25, 0.1, 1.3, 0.05),
      position: [0, 2.56, -0.5],
      rotation: [-0.3, 0, 0],
    },
    // Trunnion and cradle.
    { geometry: chamferBox(1.5, 0.8, 1.4, 0.09), position: [0, 2.2, -0.2] },
    { geometry: cylinder(0.46, 1.7, 10), position: [0, 2.55, -0.1], rotation: [0, 0, Math.PI / 2] },
    // Recoil cylinders flanking the barrel.
    ...[-0.4, 0.4].map((x) => ({
      geometry: cylinder(0.14, 2.3, 8),
      position: [x, 2.95, 1.1] as [number, number, number],
      rotation: [Math.PI / 2 - 0.09, 0, 0] as [number, number, number],
    })),
    // Breech, barrel, muzzle brake.
    { geometry: chamferBox(0.72, 0.72, 0.9, 0.08), position: [0, 2.72, 0.2] },
    { geometry: cylinder(0.22, 2.2, 12), position: [0, 2.86, 1.6], rotation: [Math.PI / 2 - 0.09, 0, 0] },
    { geometry: cylinder(0.175, 2.6, 12), position: [0, 3.08, 3.9], rotation: [Math.PI / 2 - 0.09, 0, 0] },
    { geometry: cylinder(0.3, 0.6, 12), position: [0, 3.26, 5.3], rotation: [Math.PI / 2 - 0.09, 0, 0] },
    ...[0, 1].map((i) => ({
      geometry: new THREE.TorusGeometry(0.26, 0.05, 5, 12),
      position: [0, 3.14 + i * 0.04, 4.4 + i * 0.5] as [number, number, number],
      rotation: [0.09, 0, 0] as [number, number, number],
    })),
    // Recoil spades, dug in at the rear.
    ...[-1.05, 1.05].map((x) => ({
      geometry: chamferBox(0.42, 0.9, 1.5, 0.06),
      position: [x, 0.6, -2.6] as [number, number, number],
      rotation: [0.52, 0, 0] as [number, number, number],
    })),
    // Hydraulic rams driving the spades.
    ...[-1.05, 1.05].map((x) => ({
      geometry: cylinder(0.1, 1.1, 6),
      position: [x, 1.25, -2.1] as [number, number, number],
      rotation: [0.9, 0, 0] as [number, number, number],
    })),
    ...handrail(1.7, 0.42, [0, 2.56, -1.9], false),
  ]),
  accent: merge([
    { geometry: chamferBox(2.58, 0.3, 2.4, 0.05), position: [0, 1.06, -0.4] },
    { geometry: chamferBox(2.24, 0.24, 0.5, 0.05), position: [0, 2.46, -1.9] },
    ...[-1.36, 1.36].map((x) => ({
      geometry: chamferBox(0.12, 0.36, 3, 0.04),
      position: [x, 1.6, -0.2] as [number, number, number],
    })),
  ]),
  glow: merge([
    // Gun layer's optic and a pair of deck lamps.
    { geometry: new THREE.BoxGeometry(0.26, 0.2, 0.07), position: [-0.6, 2.6, -0.1] },
    ...[-0.8, 0.8].map((x) => ({
      geometry: cylinder(0.12, 0.07, 8),
      position: [x, 1.45, 1.92] as [number, number, number],
      rotation: [Math.PI / 2, 0, 0] as [number, number, number],
    })),
  ]),
});

// ----------------------------------------------------------------- refinery

/**
 * Refinery: the production building.
 *
 * Built upward and asymmetrically. A slab the size of its footprint reads as a
 * crate; a silo, a flare stack and a catwalk give it a silhouette recognisable
 * from across the map at any camera angle, which matters because this is the
 * building you lose the game by losing.
 */
/**
 * The refinery's loading bay shutter, as its own geometry.
 *
 * Split out of the building so it can be drawn with its own transform and slid
 * upward as a harvester backs in. It was previously merged into the accent
 * geometry, which meant it was welded shut: a harvester reversed into a solid
 * door, which looked less like docking than like parking against a wall.
 *
 * Authored with its base at y = 0 so raising it is a plain Y translation, and
 * sized to the opening in the front face.
 */
export const refineryDoorModel = (halfExtent: number): THREE.BufferGeometry => {
  const w = halfExtent * 2;
  return merge([
    { geometry: chamferBox(w * 0.42, 1.5, 0.16, 0.05), position: [0, 0.75, 0] },
    // Ribs across the shutter, so the travel is legible as it lifts.
    ...Array.from({ length: 3 }, (_, i) => ({
      geometry: chamferBox(w * 0.4, 0.09, 0.2, 0.03),
      position: [0, 0.35 + i * 0.4, 0] as [number, number, number],
    })),
  ]);
};

/** Where that shutter sits, relative to the building centre. */
export const refineryDoorAnchor = (
  halfExtent: number,
): [number, number, number] => [0, 0.85, halfExtent * 2 * 0.41];

/** How far the shutter travels when fully open, in metres. */
export const REFINERY_DOOR_LIFT = 1.55;

export const refineryModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      // Plinth and main block.
      { geometry: chamferBox(w + 0.7, 0.8, w + 0.7, 0.1), position: [0, 0.4, 0] },
      { geometry: chamferBox(w, 3.3, w * 0.8, 0.14), position: [0, 2.3, 0] },
      // Stepped upper block and roof plant.
      { geometry: chamferBox(w * 0.62, 1.6, w * 0.56, 0.1), position: [-w * 0.14, 4.7, 0] },
      { geometry: chamferBox(w * 0.3, 0.5, w * 0.3, 0.06), position: [-w * 0.14, 5.7, 0] },
      // Ore silo with reinforcing rings and a conical cap.
      { geometry: cylinder(1.55, 4.6, 14), position: [w * 0.27, 4.1, w * 0.08] },
      ...[2.6, 4, 5.4].map((y) => ({
        geometry: new THREE.TorusGeometry(1.6, 0.1, 6, 16),
        position: [w * 0.27, y, w * 0.08] as [number, number, number],
        rotation: [Math.PI / 2, 0, 0] as [number, number, number],
      })),
      { geometry: new THREE.ConeGeometry(1.68, 1.1, 14), position: [w * 0.27, 6.9, w * 0.08] },
      // Flare stack.
      { geometry: cylinder(0.34, 3.4, 8, 0.26), position: [-w * 0.33, 6.2, -w * 0.28] },
      { geometry: cylinder(0.44, 0.22, 8), position: [-w * 0.33, 7.95, -w * 0.28] },
      // Pipework from silo into the main block.
      ...[0, 1].map((i) => ({
        geometry: cylinder(0.16, w * 0.5, 8),
        position: [w * 0.05, 3.3 + i * 0.5, w * 0.08] as [number, number, number],
        rotation: [0, 0, Math.PI / 2] as [number, number, number],
      })),
      // Intake ramp on the dock side, hinting where harvesters go.
      {
        geometry: chamferBox(w * 0.55, 0.28, 2.6, 0.06),
        position: [0, 0.68, w * 0.47],
        rotation: [0.17, 0, 0],
      },
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.22, 0.7, 2.4, 0.05),
        position: [side * w * 0.3, 0.9, w * 0.47] as [number, number, number],
      })),
      // Catwalk and ladder.
      ...handrail(w * 0.72, 0.5, [0, 4.05, -w * 0.38], false),
      ...Array.from({ length: 6 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.5, 0.05, 0.05),
        position: [-w * 0.42, 0.9 + i * 0.5, w * 0.2] as [number, number, number],
      })),
      // Roof vents.
      ...[-0.5, 0.5].map((x) => ({
        geometry: cylinder(0.28, 0.4, 8),
        position: [x * w * 0.2, 4.2, w * 0.28] as [number, number, number],
      })),
      // Frame around the loading bay: two jambs and a lintel, standing proud of
      // the wall. A lit panel on a flat face looks painted on; an edge around
      // it gives the opening a thickness and somewhere for the shutter to sit.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.2, 1.7, 0.34, 0.05),
        position: [side * w * 0.21, 1.6, w * 0.42] as [number, number, number],
      })),
      {
        geometry: chamferBox(w * 0.5, 0.24, 0.38, 0.05),
        position: [0, 2.5, w * 0.42],
      },
      // Sill, which also hides where the shutter bottoms out.
      {
        geometry: chamferBox(w * 0.46, 0.16, 0.42, 0.04),
        position: [0, 0.82, w * 0.43],
      },
    ]),
    accent: merge([
      { geometry: chamferBox(w + 0.14, 0.46, w * 0.81, 0.06), position: [0, 3.55, 0] },
      { geometry: cylinder(1.6, 0.44, 14), position: [w * 0.27, 5.9, w * 0.08] },
    ]),
    glow: merge([
      // The loading bay itself, lit from inside.
      //
      // Without this the shutter lifted to reveal unbroken wall, so an open
      // door read as a slab hovering in front of a solid face. There is no
      // boolean to cut a hole with here — the block is one merged box — so the
      // opening is a lit panel sitting flush with the wall, which from any
      // angle the camera actually reaches reads as a way in. The light also
      // does useful work at night and tells the player which face to drive at.
      {
        geometry: new THREE.BoxGeometry(w * 0.38, 1.4, 0.06),
        position: [0, 1.58, w * 0.4],
      },
      // Control room glazing, a strip of windows, and a hazard lamp.
      { geometry: new THREE.BoxGeometry(w * 0.5, 0.5, 0.07), position: [-w * 0.14, 4.8, w * 0.29] },
      ...Array.from({ length: 4 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.5, 0.32, 0.07),
        position: [-w * 0.3 + i * (w * 0.2), 2.6, w * 0.41] as [number, number, number],
      })),
      { geometry: cylinder(0.14, 0.2, 6), position: [w * 0.27, 7.6, w * 0.08] },
    ]),
  };
};

// ------------------------------------------------------------------- turret

/**
 * Turret: static defence. Squat base, armoured head, twin barrels.
 *
 * Deliberately reads as equipment rather than architecture, so a player can tell
 * at a glance which of their buildings is the one that matters.
 */
export const turretModel = (): ModelParts => ({
  chassis: merge([
    // Anchored base plate with bolt heads.
    { geometry: cylinder(2.5, 0.5, 12, 2.6), position: [0, 0.25, 0] },
    ...Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return {
        geometry: cylinder(0.12, 0.16, 6),
        position: [Math.cos(a) * 2.15, 0.55, Math.sin(a) * 2.15] as [number, number, number],
      };
    }),
    // Pedestal and rotating ring.
    { geometry: cylinder(1.5, 0.9, 12, 1.9), position: [0, 0.9, 0] },
    { geometry: cylinder(1.28, 0.4, 12), position: [0, 1.5, 0] },
    // Armoured head with a sloped front.
    { geometry: chamferBox(2, 1.25, 2.2, 0.12), position: [0, 2.25, -0.1] },
    {
      geometry: chamferBox(1.6, 0.5, 0.9, 0.08),
      position: [0, 2.6, 0.95],
      rotation: [-0.32, 0, 0],
    },
    // Twin barrels with jackets and flash hiders.
    ...[-0.36, 0.36].flatMap((x) => [
      {
        geometry: cylinder(0.15, 1.1, 8),
        position: [x, 2.18, 1.15] as [number, number, number],
        rotation: [Math.PI / 2, 0, 0] as [number, number, number],
      },
      {
        geometry: cylinder(0.1, 1.5, 8),
        position: [x, 2.18, 2.3] as [number, number, number],
        rotation: [Math.PI / 2, 0, 0] as [number, number, number],
      },
      {
        geometry: cylinder(0.16, 0.26, 8),
        position: [x, 2.18, 3.05] as [number, number, number],
        rotation: [Math.PI / 2, 0, 0] as [number, number, number],
      },
    ]),
    // Ammunition box and a sensor mast.
    { geometry: chamferBox(0.8, 0.7, 1.1, 0.07), position: [-1.25, 2.2, -0.6] },
    { geometry: cylinder(0.07, 1.1, 6), position: [0.85, 3.2, -0.7] },
  ]),
  accent: merge([
    { geometry: cylinder(2.54, 0.22, 12), position: [0, 0.56, 0] },
    { geometry: cylinder(1.32, 0.28, 12), position: [0, 1.74, 0] },
    { geometry: chamferBox(2.04, 0.26, 1.2, 0.05), position: [0, 2.82, -0.25] },
  ]),
  glow: merge([
    // Targeting sensor and a status lamp.
    { geometry: new THREE.BoxGeometry(0.44, 0.22, 0.07), position: [0, 2.52, 1.2] },
    { geometry: cylinder(0.1, 0.16, 6), position: [0.85, 3.82, -0.7] },
  ]),
});

// ----------------------------------------------------------------------- hq

/**
 * Headquarters. The tallest thing a player owns, and deliberately so.
 *
 * It is the loss condition, so it has to be findable instantly on a crowded
 * map. A radar dish and a mast give it a silhouette nothing else in the set
 * shares, which beats making it merely bigger.
 */
export const hqModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      { geometry: chamferBox(w + 0.8, 0.9, w + 0.8, 0.12), position: [0, 0.45, 0] },
      { geometry: chamferBox(w, 3.6, w * 0.85, 0.16), position: [0, 2.6, 0] },
      { geometry: chamferBox(w * 0.7, 2.2, w * 0.6, 0.12), position: [0, 5.3, -w * 0.08] },
      // Radar mast and dish.
      { geometry: cylinder(0.22, 2.6, 8), position: [w * 0.22, 7.5, w * 0.2] },
      {
        geometry: new THREE.SphereGeometry(1.25, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
        position: [w * 0.22, 8.8, w * 0.2],
        rotation: [-0.6, 0, 0],
      },
      { geometry: cylinder(0.09, 0.9, 6), position: [w * 0.22, 8.6, w * 0.2 + 0.6], rotation: [-0.6, 0, 0] },
      // Comms aerial.
      { geometry: cylinder(0.08, 3.2, 6), position: [-w * 0.3, 8, -w * 0.25] },
      // Corner buttresses, which stop the block reading as a crate.
      ...[-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) => ({
          geometry: chamferBox(0.6, 3.6, 0.6, 0.08),
          position: [sx * w * 0.47, 2.6, sz * w * 0.4] as [number, number, number],
        })),
      ),
      ...handrail(w * 0.8, 0.5, [0, 4.5, w * 0.36], false),
    ]),
    accent: merge([
      { geometry: chamferBox(w + 0.2, 0.5, w * 0.86, 0.06), position: [0, 4.1, 0] },
      { geometry: chamferBox(w * 0.72, 0.3, w * 0.62, 0.06), position: [0, 6.5, -w * 0.08] },
    ]),
    glow: merge([
      ...Array.from({ length: 5 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.46, 0.4, 0.07),
        position: [-w * 0.34 + i * (w * 0.17), 2.9, w * 0.43] as [number, number, number],
      })),
      { geometry: new THREE.BoxGeometry(w * 0.5, 0.45, 0.07), position: [0, 5.5, w * 0.23] },
      { geometry: cylinder(0.12, 0.2, 6), position: [-w * 0.3, 9.7, -w * 0.25] },
    ]),
  };
};

// -------------------------------------------------------------- power plant

/**
 * Power plant. Cooling towers and a turbine hall.
 *
 * Reads as infrastructure rather than as a weapon, which is the point: a player
 * should recognise instantly that this is the soft thing in the base, and so
 * should an attacker.
 */
export const powerModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      { geometry: chamferBox(w + 0.5, 0.7, w + 0.5, 0.1), position: [0, 0.35, 0] },
      // Turbine hall with a barrel roof.
      { geometry: chamferBox(w * 0.95, 2.2, w * 0.6, 0.14), position: [0, 1.7, w * 0.16] },
      {
        geometry: cylinder(w * 0.3, w * 0.92, 12),
        position: [0, 2.9, w * 0.16],
        rotation: [0, 0, Math.PI / 2],
      },
      // Two cooling towers, hyperboloid-ish via stacked tapers.
      ...[-1, 1].map((side) => ({
        geometry: new THREE.CylinderGeometry(1.15, 0.8, 3.4, 14),
        position: [side * w * 0.26, 1.7, -w * 0.3] as [number, number, number],
      })),
      ...[-1, 1].map((side) => ({
        geometry: new THREE.CylinderGeometry(1.35, 1.15, 1.1, 14),
        position: [side * w * 0.26, 3.95, -w * 0.3] as [number, number, number],
      })),
      // Transformer bank and insulators.
      { geometry: chamferBox(1.5, 1.1, 1, 0.07), position: [w * 0.42, 0.95, w * 0.42] },
      ...[-0.35, 0, 0.35].map((dx) => ({
        geometry: cylinder(0.12, 0.7, 6),
        position: [w * 0.42 + dx, 1.8, w * 0.42] as [number, number, number],
      })),
      // Conduit running to the hall.
      { geometry: cylinder(0.14, w * 0.5, 6), position: [w * 0.2, 1.5, w * 0.42], rotation: [0, 0, Math.PI / 2] },
    ]),
    accent: merge([
      { geometry: chamferBox(w * 0.97, 0.36, w * 0.61, 0.05), position: [0, 2.5, w * 0.16] },
      ...[-1, 1].map((side) => ({
        geometry: cylinder(1.38, 0.26, 14),
        position: [side * w * 0.26, 4.3, -w * 0.3] as [number, number, number],
      })),
    ]),
    glow: merge([
      ...Array.from({ length: 3 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.42, 0.34, 0.07),
        position: [-w * 0.24 + i * (w * 0.24), 1.8, w * 0.47] as [number, number, number],
      })),
      // Aircraft warning lamps on the towers.
      ...[-1, 1].map((side) => ({
        geometry: cylinder(0.11, 0.16, 6),
        position: [side * w * 0.26, 4.65, -w * 0.3] as [number, number, number],
      })),
    ]),
  };
};

// ------------------------------------------------------------------ factory

/**
 * Factory. A shed with a roller door and a gantry crane.
 *
 * The open door facing the rally point is the tell: it is where vehicles come
 * from, and a player should be able to read that without being told.
 */
/**
 * Barracks.
 *
 * Kept procedural like the other six structures rather than built in Blender.
 * One hand-modelled building standing among six primitive ones looks worse than
 * seven consistent ones, and converting the whole set is its own job.
 *
 * Reads as accommodation rather than industry: a long low block with a pitched
 * roof, bunk windows down the side, a muster yard out front and a flagpole. The
 * silhouette has to be distinguishable from the Factory at a glance, so this is
 * deliberately low and wide where the Factory is tall and square.
 */
export const barracksModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      // Foundation slab.
      { geometry: chamferBox(w + 0.5, 0.6, w + 0.5, 0.09), position: [0, 0.3, 0] },
      // Two accommodation blocks with a gap between them.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(w * 0.92, 2.1, w * 0.4, 0.12),
        position: [0, 1.6, side * w * 0.27] as [number, number, number],
      })),
      // Pitched roofs, one per block. Two shallow slabs rather than a prism,
      // because a prism needs a custom geometry and this reads the same.
      ...[-1, 1].flatMap((side) =>
        [-1, 1].map((slope) => ({
          geometry: chamferBox(w * 0.95, 0.18, w * 0.23, 0.05),
          position: [0, 2.95, side * w * 0.27 + slope * w * 0.1] as [
            number,
            number,
            number,
          ],
          rotation: [slope * 0.38, 0, 0] as [number, number, number],
        })),
      ),
      // Ridge caps.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(w * 0.96, 0.14, 0.22, 0.05),
        position: [0, 3.18, side * w * 0.27] as [number, number, number],
      })),
      // Covered walkway joining the two blocks.
      { geometry: chamferBox(w * 0.3, 0.14, w * 0.22, 0.04), position: [0, 2.5, 0] },
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.16, 2.2, 0.16, 0.04),
        position: [side * w * 0.13, 1.4, 0] as [number, number, number],
      })),
      // Chimney flues, one per block.
      ...[-1, 1].map((side) => ({
        geometry: cylinder(0.17, 1.1, 8),
        position: [w * 0.3, 3.4, side * w * 0.27] as [number, number, number],
      })),
      // Muster yard: a hard standing out front where the men form up.
      { geometry: chamferBox(w * 0.85, 0.16, 2.2, 0.04), position: [0, 0.5, w * 0.62] },
      // Flagpole at the corner of the yard.
      { geometry: cylinder(0.07, 4.2, 6), position: [-w * 0.36, 2.6, w * 0.6] },
      // Sandbag revetment along the front, which says "defended position".
      ...Array.from({ length: 5 }, (_, i) => ({
        geometry: cylinder(0.26, 0.9, 7),
        position: [-w * 0.34 + i * (w * 0.17), 0.72, w * 0.72] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, Math.PI / 2] as [number, number, number],
      })),
    ]),
    accent: merge([
      // Band around each block at eaves height.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(w * 0.94, 0.3, w * 0.42, 0.05),
        position: [0, 2.62, side * w * 0.27] as [number, number, number],
      })),
      // Door surrounds facing the yard.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(1.0, 1.5, 0.16, 0.04),
        position: [side * w * 0.22, 1.35, w * 0.47] as [number, number, number],
      })),
      // Flag.
      {
        geometry: chamferBox(0.08, 0.7, 1.1, 0.03),
        position: [-w * 0.36, 4.2, w * 0.6 + 0.55],
      },
    ]),
    glow: merge([
      // Bunk windows down both long sides. The detail that makes it read as
      // somewhere people live rather than a shed.
      ...[-1, 1].flatMap((side) =>
        Array.from({ length: 4 }, (_, i) => ({
          geometry: chamferBox(0.1, 0.5, 0.62, 0.02),
          position: [w * 0.47, 1.75, side * w * 0.27 - w * 0.13 + i * (w * 0.09)] as [
            number,
            number,
            number,
          ],
        })),
      ),
      // Lit doorways.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.72, 1.25, 0.1, 0.02),
        position: [side * w * 0.22, 1.25, w * 0.48] as [number, number, number],
      })),
    ]),
  };
};

export const factoryModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      { geometry: chamferBox(w + 0.6, 0.8, w + 0.6, 0.1), position: [0, 0.4, 0] },
      // Main shed.
      { geometry: chamferBox(w, 3, w * 0.9, 0.14), position: [0, 2.1, 0] },
      // Saw-tooth roof, which is unmistakably industrial.
      ...Array.from({ length: 3 }, (_, i) => ({
        geometry: chamferBox(w * 0.98, 0.7, w * 0.26, 0.07),
        position: [0, 3.9, -w * 0.3 + i * (w * 0.3)] as [number, number, number],
        rotation: [0.42, 0, 0] as [number, number, number],
      })),
      // Gantry crane across the roof.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.22, 1.2, w * 0.9, 0.05),
        position: [side * w * 0.46, 4.3, 0] as [number, number, number],
      })),
      { geometry: chamferBox(w * 0.98, 0.25, 0.5, 0.05), position: [0, 4.85, w * 0.1] },
      { geometry: chamferBox(0.7, 0.7, 0.7, 0.07), position: [w * 0.12, 4.5, w * 0.1] },
      // Door frame on the exit side.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.45, 2.6, 0.5, 0.06),
        position: [w * 0.5, 1.9, side * w * 0.3] as [number, number, number],
      })),
      // Exhaust fans on the back wall.
      ...[-1, 1].map((side) => ({
        geometry: cylinder(0.55, 0.3, 10),
        position: [-w * 0.51, 2.4, side * w * 0.22] as [number, number, number],
        rotation: [0, 0, Math.PI / 2] as [number, number, number],
      })),
      // Vehicle apron outside the door.
      {
        geometry: chamferBox(2.6, 0.2, w * 0.6, 0.05),
        position: [w * 0.62, 0.5, 0],
      },
    ]),
    accent: merge([
      { geometry: chamferBox(w + 0.12, 0.44, w * 0.91, 0.06), position: [0, 3.2, 0] },
      // Hazard stripes flanking the door.
      ...[-1, 1].map((side) => ({
        geometry: chamferBox(0.5, 2.3, 0.2, 0.04),
        position: [w * 0.51, 1.9, side * w * 0.3] as [number, number, number],
      })),
    ]),
    glow: merge([
      // Lit interior through the open door, plus clerestory windows.
      { geometry: new THREE.BoxGeometry(0.08, 2, w * 0.5), position: [w * 0.49, 1.7, 0] },
      ...Array.from({ length: 4 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.4, 0.3, 0.07),
        position: [-w * 0.3 + i * (w * 0.2), 3, w * 0.46] as [number, number, number],
      })),
      { geometry: cylinder(0.1, 0.16, 6), position: [w * 0.12, 4.95, w * 0.1] },
    ]),
  };
};

// -------------------------------------------------------------- tech center

/**
 * Tech Center: a research block with a dish array and lit lab windows.
 *
 * Reads as the least military building in the base on purpose. It produces
 * nothing and defends nothing, so it should look like the odd one out � the
 * thing a player chose to spend on rather than something they had to have.
 */
export const techCenterModel = (halfExtent: number): ModelParts => {
  const w = halfExtent * 2;
  return {
    chassis: merge([
      { geometry: chamferBox(w + 0.5, 0.7, w + 0.5, 0.1), position: [0, 0.35, 0] },
      { geometry: chamferBox(w * 0.9, 2.6, w * 0.9, 0.14), position: [0, 1.9, 0] },
      // Cylindrical research drum on top.
      { geometry: cylinder(w * 0.34, 1.8, 14), position: [0, 4, 0] },
      { geometry: new THREE.SphereGeometry(w * 0.34, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), position: [0, 4.9, 0] },
      // Dish array on an arm.
      { geometry: cylinder(0.16, 1.6, 6), position: [w * 0.42, 3.6, w * 0.3] },
      {
        geometry: new THREE.SphereGeometry(0.85, 12, 7, 0, Math.PI * 2, 0, Math.PI / 2),
        position: [w * 0.42, 4.5, w * 0.3],
        rotation: [-0.75, 0, 0],
      },
      // Coolant tanks against the back wall.
      ...[-1, 1].map((side) => ({
        geometry: cylinder(0.42, 1.8, 10),
        position: [side * w * 0.3, 1.6, -w * 0.52] as [number, number, number],
      })),
      ...handrail(w * 0.7, 0.45, [0, 3.3, w * 0.4], false),
    ]),
    accent: merge([
      { geometry: chamferBox(w * 0.92, 0.4, w * 0.92, 0.06), position: [0, 2.9, 0] },
      { geometry: cylinder(w * 0.36, 0.26, 14), position: [0, 4.75, 0] },
    ]),
    glow: merge([
      ...Array.from({ length: 4 }, (_, i) => ({
        geometry: new THREE.BoxGeometry(0.5, 0.5, 0.07),
        position: [-w * 0.28 + i * (w * 0.19), 2, w * 0.46] as [number, number, number],
      })),
      { geometry: cylinder(w * 0.2, 0.18, 12), position: [0, 5.1, 0] },
    ]),
  };
};

// ---------------------------------------------------------------------- ore

/**
 * Ore: a cluster of crystal shards rather than one lump.
 *
 * A single prism reads as a game token. Tilted, unequal shards read as
 * something grown in the ground, and because they differ in height the cluster
 * still looks like a cluster when it shrinks on depletion.
 */
export interface OreModel {
  /** Dark host rock the crystals grew out of. */
  readonly rock: THREE.BufferGeometry;
  /** The crystals themselves: faceted, gem-like, lightly emissive. */
  readonly crystal: THREE.BufferGeometry;
  /** A bright inner core, the only part hot enough to bloom. */
  readonly core: THREE.BufferGeometry;
}

/**
 * One crystal: a hexagonal prism with a pyramidal cap.
 *
 * This is the actual habit of quartz and most natural crystals, and it is why
 * it reads as a mineral rather than as a game pickup. A cone — which is what
 * this used to be — reads as a spike; a prism with a terminated point reads as
 * something that grew.
 */
const crystalShard = (
  radius: number,
  shaft: number,
  cap: number,
): THREE.BufferGeometry =>
  merge([
    {
      geometry: new THREE.CylinderGeometry(radius, radius * 1.08, shaft, 6),
      position: [0, shaft / 2, 0],
    },
    {
      geometry: new THREE.ConeGeometry(radius, cap, 6),
      position: [0, shaft + cap / 2, 0],
    },
  ]);

/**
 * Ore: a crystal formation breaking out of a rock outcrop.
 *
 * Split into three materials so each part can be lit as what it is. The rock is
 * dull and dark, the crystals are glassy and saturated, and a small core sits
 * bright enough to trip the bloom threshold. A single-material lump cannot do
 * any of that, and ore is the thing a player's eye goes to most on the map
 * because it is what the whole economy is about — it deserves the budget.
 */
export const oreModel = (radius: number): OreModel => {
  const rock: Part[] = [];
  const crystal: Part[] = [];
  const core: Part[] = [];

  // --- host rock: a low, broken outcrop -------------------------------
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + 0.3;
    const d = radius * (0.55 + (i % 3) * 0.22);
    rock.push({
      geometry: new THREE.IcosahedronGeometry(radius * (0.26 + (i % 4) * 0.07), 0),
      position: [Math.cos(a) * d, radius * 0.1, Math.sin(a) * d],
      rotation: [a * 0.4, a, a * 0.25],
      scale: [1, 0.5 + (i % 3) * 0.16, 1],
    });
  }
  // A central mound the big shards rise from.
  rock.push({
    geometry: new THREE.IcosahedronGeometry(radius * 0.52, 0),
    position: [0, radius * 0.05, 0],
    scale: [1, 0.46, 1],
  });

  // --- crystals: one hero shard, a ring of mid shards, small infill ----
  const shards: Array<{ angle: number; dist: number; h: number; r: number; tilt: number }> = [
    { angle: 0, dist: 0, h: 1.55, r: 0.3, tilt: 0.04 },
    { angle: 0.5, dist: 0.42, h: 1.15, r: 0.22, tilt: 0.2 },
    { angle: 1.5, dist: 0.5, h: 1.3, r: 0.25, tilt: 0.17 },
    { angle: 2.5, dist: 0.46, h: 0.95, r: 0.2, tilt: 0.24 },
    { angle: 3.5, dist: 0.52, h: 1.2, r: 0.23, tilt: 0.19 },
    { angle: 4.4, dist: 0.44, h: 0.85, r: 0.18, tilt: 0.26 },
    { angle: 5.3, dist: 0.5, h: 1.05, r: 0.21, tilt: 0.21 },
    { angle: 0.9, dist: 0.78, h: 0.6, r: 0.14, tilt: 0.38 },
    { angle: 2.1, dist: 0.82, h: 0.52, r: 0.13, tilt: 0.42 },
    { angle: 3.2, dist: 0.75, h: 0.66, r: 0.15, tilt: 0.35 },
    { angle: 4.8, dist: 0.8, h: 0.48, r: 0.12, tilt: 0.44 },
    { angle: 5.9, dist: 0.72, h: 0.58, r: 0.14, tilt: 0.36 },
  ];

  for (const s of shards) {
    const x = Math.cos(s.angle) * s.dist * radius;
    const z = Math.sin(s.angle) * s.dist * radius;
    const shaft = s.h * radius * 0.62;
    const cap = s.h * radius * 0.34;
    crystal.push({
      geometry: crystalShard(s.r * radius, shaft, cap),
      position: [x, radius * 0.1, z],
      // Shards lean away from the centre, which is how a real cluster grows.
      rotation: [Math.sin(s.angle) * s.tilt, s.angle, -Math.cos(s.angle) * s.tilt],
    });
  }

  // --- core: small bright shards nested at the centre ------------------
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.7;
    crystal.push({
      geometry: crystalShard(radius * 0.1, radius * 0.3, radius * 0.18),
      position: [Math.cos(a) * radius * 0.2, radius * 0.16, Math.sin(a) * radius * 0.2],
      rotation: [Math.sin(a) * 0.3, a, -Math.cos(a) * 0.3],
    });
  }
  core.push({
    geometry: new THREE.OctahedronGeometry(radius * 0.26, 0),
    position: [0, radius * 0.62, 0],
    scale: [1, 1.5, 1],
  });

  return {
    rock: merge(rock),
    crystal: merge(crystal),
    core: merge(core),
  };
};

export { EMPTY as emptyGeometry };
