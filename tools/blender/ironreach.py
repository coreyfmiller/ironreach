"""
Shared helpers for authoring Ironreach models in Blender.

## Why Blender at all

The models used to be kitbashed from Three.js primitives: boxes, cylinders and
cones merged into one geometry. That has a hard ceiling. A `BoxGeometry` has
perfectly sharp 90-degree edges, and a sharp edge catches no light, so a hull
built from boxes reads as flat no matter how many boxes you add. The previous
`chamferBox` helper existed purely to work around this, and it could only bevel
an extruded outline, never an arbitrary joint between two parts.

Blender has the tools that actually solve it: a Bevel modifier that rounds every
edge by angle, Subdivision Surface for genuinely curved panels, Booleans for cut
hatches and grilles, and weighted normals so flat panels stay flat while their
edges still catch a highlight. That last one is most of the difference between
"a lot of boxes" and "a machine".

## The rules this pipeline keeps

Three things about the existing renderer must survive, because they are what
make 200 units cost about as much as one:

1. **Three material slots per model**, named `chassis`, `accent` and `glow`.
   The importer splits the exported mesh back into three geometries so the
   renderer can keep tinting `accent` per instance for team colour.
2. **No armatures, no animation, no object hierarchy.** Everything is applied
   and joined into one mesh per slot, because `InstancedMesh` draws exactly one
   geometry.
3. **Three.js coordinates.** Models are authored with the same numbers as the
   old `models.ts`, so footprints still match the collision radii the
   simulation uses. See `v3`.

## Coordinate conversion

Blender is Z-up; Three.js is Y-up. The glTF exporter converts on the way out,
mapping Blender `(x, y, z)` to glTF `(x, z, -y)`. `v3` applies the inverse, so a
coordinate written here is the coordinate the unit has on screen and the numbers
can be copied straight out of the old model definitions.
"""

from __future__ import annotations

import math
import os
import sys
from typing import Iterable, Sequence

import bmesh
import bpy
import mathutils

Vec = tuple[float, float, float]

CHASSIS = "chassis"
ACCENT = "accent"
GLOW = "glow"

# Parts that move independently of the hull.
#
# Each of these becomes its own `InstancedMesh` with its own per-unit transform,
# which is the only way a part can move on one unit and not another: instanced
# rendering shares one geometry across every copy, so anything animated has to
# be a separate draw. The cost is one extra draw call per part type for the
# whole army, which is nothing next to what it buys.
#
#   turret  — traverses to face what the unit is shooting at
#   barrel  — recoils along the turret's forward axis when the gun fires
#   tracks  — scrolls backward as the unit drives
#   dish    — spins continuously on structures that have a radar
#
# `turretAccent` and `turretGlow` exist because a traversing turret still needs
# team colour and lights, and those ride the turret's transform rather than the
# hull's.
TURRET = "turret"
TURRET_ACCENT = "turretAccent"
TURRET_GLOW = "turretGlow"
BARREL = "barrel"
TRACKS = "tracks"
DISH = "dish"

# Infantry limbs.
#
# Men need a walk cycle, and skinned animation is not available here: three.js
# cannot instance a SkinnedMesh, so a bone-rigged soldier costs one draw call
# and one animation mixer each, which does not survive the unit counts an RTS
# needs. Rigid parts swinging about a pivot do survive it, and at the twenty to
# forty pixels a soldier occupies on screen what the eye reads is the phase
# relationship between the limbs, not vertex deformation.
#
# Two legs and two arms, each rotating about its own hinge, with the far side
# driven in antiphase to the near side by the renderer.
LEG_LEFT = "legLeft"
LEG_RIGHT = "legRight"
ARM_LEFT = "armLeft"
ARM_RIGHT = "armRight"

SLOTS = (
    CHASSIS,
    ACCENT,
    GLOW,
    TURRET,
    TURRET_ACCENT,
    TURRET_GLOW,
    BARREL,
    TRACKS,
    DISH,
    LEG_LEFT,
    LEG_RIGHT,
    ARM_LEFT,
    ARM_RIGHT,
)


# ----------------------------------------------------------------- coordinates


def v3(x: float, y: float, z: float) -> Vec:
    """Three.js `(x, y, z)` as the Blender coordinate that exports back to it."""
    return (x, -z, y)


def euler(x: float, y: float, z: float) -> Vec:
    """Three.js Euler XYZ as the equivalent Blender rotation.

    Same axis swap as `v3`. Y and Z trade places and Y negates, which for the
    axis-aligned rotations these models use is exact.
    """
    return (x, -z, y)


# ----------------------------------------------------------------- scene setup


def reset() -> None:
    """Empty the file. Blender's background mode still starts with a cube."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for block in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.objects,
        bpy.data.images,
    ):
        for item in list(block):
            block.remove(item)


def material(slot: str) -> bpy.types.Material:
    """Fetch or create the named slot material.

    These carry no shading of their own. Colour, roughness and emission all
    come from the Three.js materials in `entities.ts`, because team colour has
    to be set per instance at runtime and a baked colour cannot do that. The
    material exists only as a label the importer can split on.
    """
    existing = bpy.data.materials.get(slot)
    if existing is not None:
        return existing
    mat = bpy.data.materials.new(slot)
    mat.use_nodes = True
    return mat


# ----------------------------------------------------------------- primitives


def _finish(ob: bpy.types.Object, slot: str, location: Vec, rotation: Vec) -> bpy.types.Object:
    ob.location = location
    ob.rotation_euler = rotation
    ob.data.materials.append(material(slot))
    return ob


def box(
    size: Vec,
    position: Vec = (0, 0, 0),
    rotation: Vec = (0, 0, 0),
    slot: str = CHASSIS,
) -> bpy.types.Object:
    """An axis-aligned box. `size` is full width/height/depth, Three.js order."""
    bpy.ops.mesh.primitive_cube_add(size=1)
    ob = bpy.context.active_object
    sx, sy, sz = size
    ob.scale = v3(sx, sy, sz)
    ob.scale = (abs(ob.scale[0]), abs(ob.scale[1]), abs(ob.scale[2]))
    _finish(ob, slot, v3(*position), euler(*rotation))
    _apply_scale(ob)
    return ob


def cylinder(
    radius: float,
    height: float,
    sides: int = 24,
    position: Vec = (0, 0, 0),
    rotation: Vec = (0, 0, 0),
    slot: str = CHASSIS,
    radius_top: float | None = None,
) -> bpy.types.Object:
    """A cylinder standing on the Three.js Y axis, matching `CylinderGeometry`."""
    if radius_top is not None and abs(radius_top - radius) > 1e-6:
        bpy.ops.mesh.primitive_cone_add(
            vertices=sides, radius1=radius, radius2=radius_top, depth=height
        )
    else:
        bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=radius, depth=height)
    ob = bpy.context.active_object
    return _finish(ob, slot, v3(*position), euler(*rotation))


def sphere(
    radius: float,
    position: Vec = (0, 0, 0),
    subdivisions: int = 3,
    slot: str = CHASSIS,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions, radius=radius)
    return _finish(bpy.context.active_object, slot, v3(*position), (0, 0, 0))


def torus(
    radius: float,
    thickness: float,
    position: Vec = (0, 0, 0),
    rotation: Vec = (0, 0, 0),
    slot: str = CHASSIS,
    major: int = 16,
    minor: int = 8,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_torus_add(
        major_radius=radius,
        minor_radius=thickness,
        major_segments=major,
        minor_segments=minor,
    )
    return _finish(bpy.context.active_object, slot, v3(*position), euler(*rotation))


def hull(
    points: Sequence[Vec],
    faces: Sequence[Sequence[int]],
    slot: str = CHASSIS,
) -> bpy.types.Object:
    """A mesh built from explicit vertices and faces.

    This is how sloped armour gets made. A glacis plate at a real angle, with
    the side plates meeting it at a proper mitre, cannot be assembled out of
    axis-aligned boxes — the joint always shows. Give the silhouette directly
    and let Bevel round the joints afterwards.
    """
    mesh = bpy.data.meshes.new("hull")
    mesh.from_pydata([v3(*p) for p in points], [], [list(f) for f in faces])
    mesh.update()
    ob = bpy.data.objects.new("hull", mesh)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.data.materials.append(material(slot))
    recalculate_normals(ob)
    return ob


def recalculate_normals(ob: bpy.types.Object) -> None:
    """Point every face outward.

    Hand-written face lists get winding wrong somewhere, every time, and an
    inward-facing polygon is invisible under backface culling — so the model
    arrives with a hole in it rather than with an obvious error.
    """
    _activate(ob)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")


def track_loop(
    rear_z: float,
    front_z: float,
    rear_radius: float,
    front_radius: float,
    y: float,
    x: float,
    width: float,
    thickness: float = 0.1,
    tread: float = 0.04,
    segments: int = 72,
    slot: str = CHASSIS,
) -> bpy.types.Object:
    """A continuous track: one closed band wrapped around the running gear.

    ## Why this replaces arrayed links

    The first version built tracks as a row of separate link boxes stepped along
    the hull by an array modifier. On screen that came out as a comb of loose
    rungs hanging off both ends of the tank, because the array ran 6.02 m of
    links along a 4.72 m track run and nothing tied the count to the length.
    Worse, the failure mode was invisible to every check: the triangles were all
    present, the footprint was plausible, and the model only looked wrong once
    somebody pointed a camera at it.

    A single closed band cannot come apart that way. It is generated from the
    wheel positions themselves — the same numbers that place the sprocket and
    idler — so the geometry is correct by construction rather than by a count
    that has to be kept in step by hand.

    ## Shape

    Swept around a stadium path in side view: an arc over the drive sprocket, a
    straight top run, an arc over the idler, a straight ground run. The outer
    face steps in and out every few stations, which gives tread blocks that are
    part of the band instead of parts sitting on it.

    Static. A band like this cannot be animated by sliding it — that would drag
    the whole track off the hull, which is the same class of mistake as the
    rungs. Animating it properly means scrolling a texture along its length, and
    that waits until these models have UVs.
    """
    # Stadium centreline in the (z, y) plane, counter-clockwise.
    path: list[tuple[float, float]] = []
    arc_steps = max(segments // 4, 6)
    run_steps = max(segments // 4, 6)

    for i in range(arc_steps + 1):  # front arc, bottom to top
        a = -math.pi / 2 + (i / arc_steps) * math.pi
        path.append(
            (front_z + math.cos(a) * front_radius, y + math.sin(a) * front_radius)
        )
    for i in range(1, run_steps):  # top run, forward to rear
        t = i / run_steps
        path.append(
            (
                front_z + (rear_z - front_z) * t,
                y + front_radius + (rear_radius - front_radius) * t,
            )
        )
    for i in range(arc_steps + 1):  # rear arc, top to bottom
        a = math.pi / 2 + (i / arc_steps) * math.pi
        path.append(
            (rear_z + math.cos(a) * rear_radius, y + math.sin(a) * rear_radius)
        )
    for i in range(1, run_steps):  # ground run, rear to front
        t = i / run_steps
        path.append(
            (
                rear_z + (front_z - rear_z) * t,
                y - rear_radius + (front_radius - rear_radius) * t,
            )
        )

    count = len(path)
    centre_z = sum(p[0] for p in path) / count
    centre_y = sum(p[1] for p in path) / count

    mesh = bpy.data.meshes.new("track")
    bm = bmesh.new()
    half = width * 0.5
    stations: list[tuple[bmesh.types.BMVert, ...]] = []

    for i, (pz, py) in enumerate(path):
        # Outward normal from the neighbours' tangent. The path is convex, so
        # the sign can be settled against the direction from the centroid.
        prev_z, prev_y = path[(i - 1) % count]
        next_z, next_y = path[(i + 1) % count]
        tz, ty = next_z - prev_z, next_y - prev_y
        length = math.hypot(tz, ty) or 1.0
        nz, ny = ty / length, -tz / length
        if nz * (pz - centre_z) + ny * (py - centre_y) < 0:
            nz, ny = -nz, -ny

        # Tread blocks: two stations proud, two flush, which at this segment
        # count lands near a 0.3 m pitch.
        lift = tread if (i // 2) % 2 == 0 else 0.0
        oz, oy = pz + nz * (thickness * 0.5 + lift), py + ny * (thickness * 0.5 + lift)
        iz, iy = pz - nz * thickness * 0.5, py - ny * thickness * 0.5

        stations.append(
            (
                bm.verts.new(v3(x - half, oy, oz)),
                bm.verts.new(v3(x + half, oy, oz)),
                bm.verts.new(v3(x + half, iy, iz)),
                bm.verts.new(v3(x - half, iy, iz)),
            )
        )

    for i in range(count):
        a = stations[i]
        b = stations[(i + 1) % count]
        for c in range(4):
            d = (c + 1) % 4
            try:
                bm.faces.new((a[c], a[d], b[d], b[c]))
            except ValueError:
                pass

    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = bpy.data.objects.new("track", mesh)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.data.materials.append(material(slot))
    recalculate_normals(ob)
    return ob


def lathe(
    profile: Sequence[tuple[float, float]],
    sides: int = 24,
    position: Vec = (0, 0, 0),
    slot: str = CHASSIS,
    rotation: Vec = (0, 0, 0),
) -> bpy.types.Object:
    """Revolve a 2-D profile of `(radius, height)` pairs around the Y axis.

    Domes, nozzles, tank cupolas and radar dishes are all one of these, and a
    revolve gives a genuinely round surface where a low-sided cylinder gives
    a faceted one.
    """
    mesh = bpy.data.meshes.new("lathe")
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    for radius, height in profile:
        ring = []
        for i in range(sides):
            a = (i / sides) * math.tau
            ring.append(
                bm.verts.new(v3(math.cos(a) * radius, height, math.sin(a) * radius))
            )
        rings.append(ring)
    for lower, upper in zip(rings, rings[1:]):
        for i in range(sides):
            j = (i + 1) % sides
            try:
                bm.faces.new((lower[i], lower[j], upper[j], upper[i]))
            except ValueError:
                pass  # degenerate ring, e.g. a profile that closes to a point
    # Cap both ends when the profile does not already close to zero radius.
    for ring, reverse in ((rings[0], True), (rings[-1], False)):
        verts = list(reversed(ring)) if reverse else list(ring)
        try:
            bm.faces.new(verts)
        except ValueError:
            pass
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = bpy.data.objects.new("lathe", mesh)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.location = v3(*position)
    ob.rotation_euler = euler(*rotation)
    ob.data.materials.append(material(slot))
    recalculate_normals(ob)
    return ob


# ----------------------------------------------------------------- operations


def _apply_scale(ob: bpy.types.Object) -> None:
    """Bake object scale into the mesh.

    Bevel works in world units, so a bevelled box with a non-uniform object
    scale gets a different bevel width on each axis — which looks like a
    modelling mistake rather than a deliberate chamfer.
    """
    _activate(ob)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)


def _activate(ob: bpy.types.Object) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def bevel(ob: bpy.types.Object, width: float = 0.03, segments: int = 2, angle: float = 40.0) -> None:
    """Round every edge sharper than `angle`.

    The single highest-value operation in this file. A bevelled edge is two or
    three degrees of surface turning over a couple of centimetres, which under
    a low sun produces a bright line along every panel edge. That highlight is
    what the eye reads as "machined metal" instead of "untextured polygon".
    """
    m = ob.modifiers.new("bevel", "BEVEL")
    m.width = width
    m.segments = segments
    m.limit_method = "ANGLE"
    m.angle_limit = math.radians(angle)
    m.harden_normals = segments > 1
    m.miter_outer = "MITER_ARC"


def subdivide(ob: bpy.types.Object, levels: int = 2) -> None:
    """Subdivision surface, for panels that are meant to be curved."""
    m = ob.modifiers.new("subsurf", "SUBSURF")
    m.levels = levels
    m.render_levels = levels


def cut(ob: bpy.types.Object, tool: bpy.types.Object, operation: str = "DIFFERENCE") -> None:
    """Boolean `tool` out of `ob`, then discard the tool.

    Hatches, exhaust grilles, vision slits and recessed panel lines are all
    subtractions. Faking them with a box laid on the surface leaves a seam that
    catches the light wrongly; cutting them means the bevel runs into the recess
    the way it would on a real weldment.
    """
    m = ob.modifiers.new("cut", "BOOLEAN")
    m.object = tool
    m.operation = operation
    m.solver = "EXACT"
    tool.hide_viewport = True
    tool.hide_render = True


def smooth(ob: bpy.types.Object, angle: float = 32.0) -> None:
    """Shade smooth, but keep edges sharper than `angle` crisp.

    Hard-surface shading in one line: curved panels get a continuous highlight,
    while the corners of a hull plate stay a corner.
    """
    _activate(ob)
    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    except (AttributeError, TypeError):
        bpy.ops.object.shade_smooth()
    m = ob.modifiers.new("weighted", "WEIGHTED_NORMAL")
    m.keep_sharp = True


def mirror_x(ob: bpy.types.Object) -> None:
    """Mirror across the centreline, so only one side needs authoring."""
    m = ob.modifiers.new("mirror", "MIRROR")
    m.use_axis = (True, False, False)
    m.use_mirror_merge = True


def repeat(
    ob: bpy.types.Object, count: int, offset: Vec
) -> None:
    """Array `ob` `count` times, stepping by a Three.js-space `offset`.

    Road wheels, track links, deck louvres and cooling fins. One object with an
    array modifier instead of eleven copies, which keeps the script readable and
    the evaluated mesh identical.
    """
    m = ob.modifiers.new("array", "ARRAY")
    m.count = count
    m.use_relative_offset = False
    m.use_constant_offset = True
    m.constant_offset_displace = v3(*offset)


# ----------------------------------------------------------------- output


def _evaluated_copy(ob: bpy.types.Object) -> bpy.types.Object:
    """Apply every modifier by replacing the object with its evaluated mesh.

    Checks the result before returning it. A Boolean fed a non-manifold solid
    can emit vertices astronomically far out, and catching it here names the
    object that did it — after the join, every part is one mesh and all the
    error can say is that something, somewhere, is wrong.
    """
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(
        ob.evaluated_get(depsgraph), preserve_all_data_layers=True, depsgraph=depsgraph
    )
    mesh.transform(ob.matrix_world)

    far = max((abs(c) for v in mesh.vertices for c in v.co), default=0.0)
    if not math.isfinite(far) or far > 200.0:
        modifiers = ",".join(m.type for m in ob.modifiers) or "none"
        raise RuntimeError(
            f"'{ob.name}' evaluated to garbage: furthest vertex {far:.1f} m out "
            f"(modifiers: {modifiers}). A Boolean on a non-manifold or "
            f"tangentially-touching solid is the usual cause."
        )

    baked = bpy.data.objects.new(ob.name + "_baked", mesh)
    bpy.context.collection.objects.link(baked)
    return baked


def export(
    path: str,
    triangulate: bool = True,
    extras: dict[str, object] | None = None,
    ground: float = 0.0,
) -> dict[str, int]:
    """Flatten every visible object into one mesh and write a `.glb`.

    Returns a triangle count per material slot, which the build script prints so
    a model that silently exported empty is obvious from the log rather than
    from the screen.
    """
    bpy.ops.object.select_all(action="DESELECT")
    sources = [
        ob
        for ob in bpy.context.scene.objects
        if ob.type == "MESH" and not ob.hide_render
    ]
    if not sources:
        raise RuntimeError("nothing to export")

    baked = [_evaluated_copy(ob) for ob in sources]
    for ob in sources:
        bpy.data.objects.remove(ob, do_unlink=True)

    bpy.ops.object.select_all(action="DESELECT")
    for ob in baked:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = baked[0]
    if len(baked) > 1:
        bpy.ops.object.join()
    joined = bpy.context.active_object

    # Weld coincident vertices. Kitbashed parts overlap heavily and the
    # duplicates cost memory in a mesh that gets uploaded once and drawn
    # thousands of times.
    _activate(joined)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=0.0004)
    if triangulate:
        bpy.ops.mesh.quads_convert_to_tris(quad_method="BEAUTY")
    bpy.ops.object.mode_set(mode="OBJECT")

    counts: dict[str, int] = {}
    for index, slot in enumerate(joined.data.materials):
        name = slot.name if slot is not None else "none"
        counts[name] = sum(
            1 for poly in joined.data.polygons if poly.material_index == index
        )

    # Refuse to write nonsense.
    #
    # A non-manifold solid fed to the Boolean modifier can emit vertices
    # astronomically far from the origin — one build produced a model 10^24
    # metres wide and still reported success, because nothing was checking. A
    # unit is a handful of metres across, so anything past this bound is a
    # modelling fault, and failing here turns it into a build error instead of
    # an army that vanishes because its bounding sphere swallowed the map.
    far = max(
        (abs(c) for v in joined.data.vertices for c in v.co),
        default=0.0,
    )
    if not math.isfinite(far) or far > 200.0:
        raise RuntimeError(
            f"geometry is out of bounds: furthest vertex is {far:.1f} m from the "
            "origin. Usually a non-manifold solid passed to a Boolean — check "
            "for duplicated or wrongly wound faces in any hull() call."
        )

    # Drop the model onto the ground plane.
    #
    # The renderer places a unit at `y = terrainHeight` with no offset, so the
    # contract is that a model's lowest point sits at y = 0. Nothing enforced
    # that, and the first model built here came out 0.81 m too high: on screen
    # the tank would have hovered, and the shadow would have given it away only
    # to someone looking at it. Measuring and correcting at export means the
    # contract holds for every model without anyone having to hold the
    # convention in their head while authoring.
    zs_blender = [v.co.z for v in joined.data.vertices]
    drop = ground - min(zs_blender)
    if abs(drop) > 1e-6:
        joined.data.transform(mathutils.Matrix.Translation((0, 0, drop)))
        joined.data.update()
        # Anything expressed in model space moves with it, or a turret that was
        # correct before the shift starts rotating about a point in mid-air.
        for key, value in list((extras or {}).items()):
            if key.endswith("Pivot") and isinstance(value, (list, tuple)):
                extras[key] = [value[0], value[1] + drop, value[2]]
        log(f"   dropped {drop:+.3f} m to sit on the ground plane")

    # Report the footprint in Three.js axes. The simulation assigns each unit a
    # collision radius and never consults the model, so a model exported at the
    # wrong scale looks perfectly fine on its own and wrong beside everything
    # else. Printing it makes that a log line instead of a screenshot.
    xs = [v.co.x for v in joined.data.vertices]
    ys = [v.co.z for v in joined.data.vertices]
    zs = [-v.co.y for v in joined.data.vertices]
    log(
        "   size w={:.2f} h={:.2f} d={:.2f}  ground={:.2f}  forward={:.2f}".format(
            max(xs) - min(xs),
            max(ys) - min(ys),
            max(zs) - min(zs),
            min(ys),
            max(zs),
        )
    )

    # Travel pivots and the like ride along inside the file as custom
    # properties, which glTF carries as `extras` and Three.js surfaces as
    # `userData`. The alternative was a matching table of constants in the
    # TypeScript, and a turret pivot that exists in two languages is a turret
    # pivot that will disagree with itself the first time a model is retouched.
    for key, value in (extras or {}).items():
        joined[key] = value

    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_tangents=False,
        export_texcoords=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_skins=False,
        export_extras=True,
        use_selection=False,
    )
    return counts


def log(message: str) -> None:
    """Print on a tagged line so the Node runner can filter Blender's noise."""
    print(f"[ironreach] {message}")
    sys.stdout.flush()
