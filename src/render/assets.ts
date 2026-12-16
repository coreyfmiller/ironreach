import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import type { ModelParts } from './models';

/**
 * Loads the Blender-built models and hands them to the renderer in the shape it
 * already expects.
 *
 * ## Why there is a fallback
 *
 * Every model still exists as a procedural Three.js version in `models.ts`. The
 * baked `.glb` files are build output — `pnpm run assets` regenerates them from
 * the scripts in `tools/blender/` — and a build output can be missing: a fresh
 * clone, a machine without Blender, a failed bake. When that happens the game
 * should start and look like it did last month, not throw on the first frame.
 * `bakedModel` returns `null` and the caller keeps its primitive version.
 *
 * ## Why the split by material
 *
 * The renderer draws each unit as three `InstancedMesh`es sharing one transform:
 * `chassis`, `accent` and `glow`. The accent one is tinted per instance for team
 * colour. Blender exports all three as a single joined mesh with three material
 * slots, so the job here is to cut that mesh back into three geometries by
 * material name. Doing it on import rather than exporting three files keeps the
 * authoring side simple — one object, one export — and costs a few milliseconds
 * once at startup.
 */

/**
 * `.glb` URLs, resolved by Vite at build time.
 *
 * `eager` because this map is only the URLs, not the files; the fetches still
 * happen in `preloadModels`. Missing directory resolves to an empty object,
 * which is the no-assets case the fallback handles.
 */
const urls = import.meta.glob<string>('../assets/models/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});

const loaded = new Map<string, BakedModel>();

const nameOf = (path: string): string =>
  path.split('/').pop()?.replace(/\.glb$/, '') ?? path;

/** An empty geometry, for a model that has no parts in a given slot. */
const emptyGeometry = (): THREE.BufferGeometry => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3));
  return geometry;
};

/**
 * Cut one indexed geometry into a separate geometry per material group.
 *
 * Three.js can draw a multi-material mesh directly, but not as an
 * `InstancedMesh` with a per-instance colour on only one of the materials,
 * which is what team colour needs. So the groups are split for real: each gets
 * its own compacted vertex buffer rather than a view onto the shared one, so
 * the geometries can be uploaded and disposed independently.
 */
const splitByMaterial = (
  geometry: THREE.BufferGeometry,
  materials: readonly THREE.Material[],
): Map<string, THREE.BufferGeometry> => {
  const out = new Map<string, THREE.BufferGeometry>();
  const index = geometry.getIndex();
  if (index === null) return out;

  const groups =
    geometry.groups.length > 0
      ? geometry.groups
      : [{ start: 0, count: index.count, materialIndex: 0 }];

  for (const group of groups) {
    const material = materials[group.materialIndex ?? 0];
    const name = material?.name ?? 'chassis';

    // Remap the slice's vertices into a compact range, so a slot that uses 200
    // of the mesh's 8,000 vertices uploads 200 of them.
    const remap = new Map<number, number>();
    const indices: number[] = [];
    for (let i = group.start; i < group.start + group.count; i++) {
      const original = index.getX(i);
      let mapped = remap.get(original);
      if (mapped === undefined) {
        mapped = remap.size;
        remap.set(original, mapped);
      }
      indices.push(mapped);
    }

    const part = new THREE.BufferGeometry();
    for (const [attribute, source] of Object.entries(geometry.attributes)) {
      const src = source as THREE.BufferAttribute;
      const itemSize = src.itemSize;
      const packed = new Float32Array(remap.size * itemSize);
      for (const [original, mapped] of remap) {
        for (let c = 0; c < itemSize; c++) {
          packed[mapped * itemSize + c] = src.array[original * itemSize + c] ?? 0;
        }
      }
      part.setAttribute(attribute, new THREE.BufferAttribute(packed, itemSize));
    }
    part.setIndex(indices);

    // A slot can appear in more than one group if Blender emitted the mesh in
    // pieces. Merge rather than overwrite, or parts silently vanish.
    const existing = out.get(name);
    out.set(name, existing === undefined ? part : mergeGeometries(existing, part));
  }
  return out;
};

/** Concatenate two geometries that share an attribute layout. */
const mergeGeometries = (
  a: THREE.BufferGeometry,
  b: THREE.BufferGeometry,
): THREE.BufferGeometry => {
  const merged = new THREE.BufferGeometry();
  const offset = a.attributes.position?.count ?? 0;
  for (const name of Object.keys(a.attributes)) {
    const first = a.attributes[name] as THREE.BufferAttribute;
    const second = b.attributes[name] as THREE.BufferAttribute | undefined;
    if (second === undefined) continue;
    const combined = new Float32Array(first.array.length + second.array.length);
    combined.set(first.array as Float32Array, 0);
    combined.set(second.array as Float32Array, first.array.length);
    merged.setAttribute(name, new THREE.BufferAttribute(combined, first.itemSize));
  }
  const ai = a.getIndex();
  const bi = b.getIndex();
  const indices: number[] = [];
  if (ai !== null) for (let i = 0; i < ai.count; i++) indices.push(ai.getX(i));
  if (bi !== null) for (let i = 0; i < bi.count; i++) indices.push(bi.getX(i) + offset);
  merged.setIndex(indices);
  a.dispose();
  b.dispose();
  return merged;
};

/**
 * Geometry for the parts that move independently of the hull.
 *
 * Each is drawn as its own `InstancedMesh` with its own per-unit transform,
 * which is the only way a part can be in a different place on one unit than on
 * another — instanced rendering shares one geometry across every copy. `null`
 * means the model does not have that part, which is the normal case: a scout
 * has no turret, a building has no tracks.
 */
export interface AnimatedSlots {
  /** Traverses to face the unit's target. Rotates about the model's pivot. */
  readonly turret: THREE.BufferGeometry | null;
  /** Team-coloured trim that rides the turret. */
  readonly turretAccent: THREE.BufferGeometry | null;
  /** Lights that ride the turret. */
  readonly turretGlow: THREE.BufferGeometry | null;
  /** Slides back along the turret's forward axis on firing. */
  readonly barrel: THREE.BufferGeometry | null;
  /** Track links, scrolled backward by distance travelled. */
  readonly tracks: THREE.BufferGeometry | null;
  /** Spins continuously. Radar dishes and the like. */
  readonly dish: THREE.BufferGeometry | null;
  /** Infantry limbs. Each hinges about a pivot carried in the file. */
  readonly legLeft: THREE.BufferGeometry | null;
  readonly legRight: THREE.BufferGeometry | null;
  readonly armLeft: THREE.BufferGeometry | null;
  readonly armRight: THREE.BufferGeometry | null;
}

export interface BakedModel extends ModelParts, AnimatedSlots {
  /**
   * The point the turret rotates about, in model space.
   *
   * Carried inside the `.glb` as a custom property, because the renderer needs
   * the same number the model was built around. Stating it twice — once in the
   * Blender script and once in a TypeScript table — guarantees the two drift,
   * and the symptom is a turret that swings through an arc instead of spinning
   * in place, which is subtle enough to ship unnoticed.
   */
  readonly turretPivot: readonly [number, number, number];
  /** Where the near-side leg hinges. Mirrored in X for the far leg. */
  readonly hipPivot: readonly [number, number, number];
  /** Where the near-side arm hinges. */
  readonly shoulderPivot: readonly [number, number, number];
}

const ANIMATED: readonly (keyof AnimatedSlots)[] = [
  'turret',
  'turretAccent',
  'turretGlow',
  'barrel',
  'tracks',
  'dish',
  'legLeft',
  'legRight',
  'armLeft',
  'armRight',
];

/** Pivot names carried in the `.glb` as custom properties. */
const PIVOTS = ['turretPivot', 'hipPivot', 'shoulderPivot'] as const;

/** Pull the first mesh out of a loaded glTF scene and split it into slots. */
export const partsFromGltf = (scene: THREE.Object3D): BakedModel => {
  const slots = new Map<string, THREE.BufferGeometry>();
  const pivots = new Map<string, readonly [number, number, number]>();

  scene.traverse((node) => {
    for (const name of PIVOTS) {
      const carried = node.userData?.[name];
      if (Array.isArray(carried) && carried.length === 3) {
        pivots.set(name, [
          Number(carried[0]),
          Number(carried[1]),
          Number(carried[2]),
        ]);
      }
    }
    if (!(node instanceof THREE.Mesh)) return;
    const geometry = node.geometry as THREE.BufferGeometry;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    // Bake the node's own transform in. Blender objects are joined before
    // export so this is normally identity, but a stray parent transform would
    // otherwise move the part without any obvious cause.
    const baked = geometry.clone();
    node.updateWorldMatrix(true, false);
    baked.applyMatrix4(node.matrixWorld);

    for (const [name, part] of splitByMaterial(baked, materials)) {
      const existing = slots.get(name);
      slots.set(name, existing === undefined ? part : mergeGeometries(existing, part));
    }
    baked.dispose();
  });

  for (const geometry of slots.values()) geometry.computeBoundingSphere();

  const animated = Object.fromEntries(
    ANIMATED.map((name) => [name, slots.get(name) ?? null]),
  ) as unknown as AnimatedSlots;

  return {
    chassis: slots.get('chassis') ?? emptyGeometry(),
    accent: slots.get('accent') ?? emptyGeometry(),
    glow: slots.get('glow') ?? emptyGeometry(),
    turretPivot: pivots.get('turretPivot') ?? [0, 0, 0],
    hipPivot: pivots.get('hipPivot') ?? [0, 0, 0],
    shoulderPivot: pivots.get('shoulderPivot') ?? [0, 0, 0],
    ...animated,
  };
};

/**
 * Fetch and parse every built model.
 *
 * Called once before the first match. Failures are logged and skipped rather
 * than thrown: one bad file should cost one model's detail, not the session.
 */
export const preloadModels = async (): Promise<void> => {
  const loader = new GLTFLoader();
  const entries = Object.entries(urls);

  await Promise.all(
    entries.map(async ([path, url]) => {
      const name = nameOf(path);
      try {
        const gltf = await loader.loadAsync(url);
        loaded.set(name, partsFromGltf(gltf.scene));
      } catch (error) {
        console.warn(`[assets] could not load ${name}, using procedural model`, error);
      }
    }),
  );
};

/** The baked model for `name`, or `null` if it was not built or failed to load. */
export const bakedModel = (name: string): BakedModel | null =>
  loaded.get(name) ?? null;

/** How many baked models are available. Shown at startup to make gaps obvious. */
export const bakedModelCount = (): number => loaded.size;
