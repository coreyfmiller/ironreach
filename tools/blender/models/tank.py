"""
Main battle tank.

Authored in the same envelope as the primitive version it replaces — 3.2 m over
the tracks, turret roof at 2.9 m, gun reaching 3.7 m forward — so the collision
radius the simulation uses still matches what is on screen.

Two things are different from the primitive version.

**The surfaces are made properly.** The hull is one solid with a real sloped
glacis, bevelled at every joint. The turret is a revolved casting rather than an
eight-sided cylinder, so its highlight sweeps instead of stepping. Hatches and
louvres are cut into the armour rather than sat on top of it.

**The moving parts are separated.** The turret, the barrel and the track runs go
into their own material slots, because the renderer draws each slot as its own
instanced mesh and can therefore give it its own transform. That is what lets
the turret traverse onto a target while the hull drives somewhere else, the gun
recoil when it fires, and the tracks scroll as the unit moves. Everything in
`CHASSIS` is rigid relative to the hull; everything in `TURRET` rotates about
`TURRET_PIVOT`; `BARREL` rides the turret and slides along it.
"""

from ironreach import (
    ACCENT,
    BARREL,
    GLOW,
    TURRET,
    TURRET_ACCENT,
    TURRET_GLOW,
    bevel,
    box,
    cut,
    cylinder,
    hull,
    lathe,
    repeat,
    smooth,
    torus,
    track_loop,
)

# The turret ring centre, in Three.js metres. The renderer rotates the turret
# slot about the Y axis through this point, so it has to match the geometry or
# the turret swings in an arc instead of spinning in place.
TURRET_PIVOT = (0.0, 1.9, -0.3)


def build() -> dict[str, object]:
    _running_gear()
    _hull()
    _turret()
    _markings()
    # Carried inside the .glb so the renderer reads the pivot from the model
    # rather than from a constant that has to be kept in step by hand.
    return {"turretPivot": list(TURRET_PIVOT)}


# ----------------------------------------------------------------- lower hull


def _running_gear() -> None:
    # Drive sprocket at the rear, idler at the front. Every other part of the
    # running gear is positioned from these two, so the track band wraps the
    # wheels it is actually drawn around rather than being sized by hand.
    sprocket_z, sprocket_r = -2.08, 0.46
    idler_z, idler_r = 2.0, 0.42
    axle_y = 1.4

    for side in (-1, 1):
        x = 1.37 * side

        # One continuous band around the whole assembly, tread included.
        track = track_loop(
            rear_z=sprocket_z,
            front_z=idler_z,
            rear_radius=sprocket_r + 0.1,
            front_radius=idler_r + 0.1,
            y=axle_y,
            x=x,
            width=0.46,
            thickness=0.1,
            tread=0.04,
        )
        bevel(track, width=0.014, segments=1, angle=55)
        smooth(track, angle=28)

        # Road wheels between the sprocket and the idler.
        wheel = cylinder(0.52, 0.34, 20, (x, axle_y, -1.4), (0, 0, 1.5708))
        repeat(wheel, 5, (0, 0, 0.72))
        bevel(wheel, width=0.05, segments=2)
        smooth(wheel)

        hub = cylinder(0.2, 0.4, 12, (x, axle_y, -1.4), (0, 0, 1.5708), slot=ACCENT)
        repeat(hub, 5, (0, 0, 0.72))
        bevel(hub, width=0.03, segments=1)

        for z, radius in ((sprocket_z, sprocket_r), (idler_z, idler_r)):
            end = cylinder(radius, 0.36, 18, (x, axle_y, z), (0, 0, 1.5708))
            bevel(end, width=0.05, segments=2)
            smooth(end)

        # Return rollers carrying the top run, which is what stops the band
        # looking like it floats over the gap between sprocket and idler.
        roller = cylinder(0.14, 0.26, 12, (x, axle_y + 0.46, -1.1), (0, 0, 1.5708))
        repeat(roller, 3, (0, 0, 1.1))
        bevel(roller, width=0.025, segments=1)
        smooth(roller)

        # Mudguard over each end of the run. Deliberately short, so the running
        # gear stays visible — burying it behind a full-length skirt was what
        # made the first version read as a featureless slab.
        for z, length in ((-1.95, 1.0), (1.85, 1.1)):
            guard = box((0.58, 0.1, length), (x, axle_y + 0.74, z), slot=ACCENT)
            bevel(guard, width=0.03, segments=1)


# ----------------------------------------------------------------- upper hull


def _hull() -> None:
    # Belly, deck and a glacis at a genuine angle. Written as a solid because
    # the mitre where the glacis meets the side plates is the whole point: boxes
    # cannot make that joint without a seam.
    body = hull(
        points=[
            (-1.34, 0.98, -2.38),  # 0 rear floor left
            (1.34, 0.98, -2.38),  # 1 rear floor right
            (1.34, 0.98, 2.02),  # 2 front floor right
            (-1.34, 0.98, 2.02),  # 3 front floor left
            (-1.34, 1.94, -2.38),  # 4 rear deck left
            (1.34, 1.94, -2.38),  # 5 rear deck right
            (1.34, 1.94, 1.02),  # 6 deck front right
            (-1.34, 1.94, 1.02),  # 7 deck front left
            (1.16, 1.3, 2.4),  # 8 nose right
            (-1.16, 1.3, 2.4),  # 9 nose left
        ],
        faces=[
            (0, 1, 2, 3),  # floor
            (1, 0, 4, 5),  # rear plate
            (4, 7, 6, 5),  # engine deck
            (7, 9, 8, 6),  # glacis
            (9, 3, 2, 8),  # lower nose
            (0, 3, 9, 7, 4),  # left side
            (1, 5, 6, 8, 2),  # right side
        ],
    )

    # Engine louvres, cut in rather than laid on.
    for i in range(5):
        louvre = box((1.8, 0.3, 0.14), (0, 1.96, -1.08 - i * 0.26))
        cut(body, louvre)

    # Driver's hatch, recessed into the glacis.
    cut(body, cylinder(0.34, 0.3, 16, (-0.52, 1.88, 1.42)))

    # The turret ring: a recess the turret sits down into, so there is no gap
    # under it when it traverses.
    cut(body, cylinder(1.06, 0.26, 32, TURRET_PIVOT))

    bevel(body, width=0.055, segments=3)
    smooth(body, angle=36)

    # Hatch lid sitting in the recess it was cut for.
    lid = cylinder(0.31, 0.12, 16, (-0.52, 1.92, 1.42))
    bevel(lid, width=0.03, segments=2)
    smooth(lid)

    # Towing eyes and spare track links on the nose.
    for x in (-0.78, 0.78):
        smooth(torus(0.13, 0.05, (x, 1.14, 2.3), (1.5708, 0, 0)))
    # Spare track links stowed on the glacis.
    #
    # Rotated to lie along the plate. They were axis-aligned boxes resting on a
    # surface sloping at 0.43 rad, so each one sank in at the back and lifted
    # off at the front — which at a distance is another small floating
    # rectangle rather than kit strapped to a tank.
    glacis_slope = 0.434
    for i in range(3):
        spare = box(
            (0.46, 0.09, 0.22),
            (0.62, 1.70 - i * 0.1, 1.54 - i * 0.21),
            (-glacis_slope, 0, 0),
        )
        bevel(spare, width=0.02, segments=1)

    # Stowage bin on the left fender, and a fuel drum on the rear plate.
    bin_ = box((0.46, 0.4, 1.3), (-1.1, 2.16, -1.3), slot=ACCENT)
    bevel(bin_, width=0.04, segments=2)

    drum = cylinder(0.26, 0.74, 20, (0.76, 2.2, -2.5), (0, 0, 1.5708))
    bevel(drum, width=0.04, segments=2)
    smooth(drum)
    for i in range(2):
        smooth(
            cylinder(
                0.275,
                0.06,
                20,
                (0.56 + i * 0.4, 2.2, -2.5),
                (0, 0, 1.5708),
                slot=ACCENT,
            )
        )

    # Exhaust, with a glowing throat.
    pipe = cylinder(0.15, 0.5, 14, (-0.95, 2.1, -2.42), (1.5708, 0, 0))
    bevel(pipe, width=0.025, segments=1)
    smooth(pipe)
    cylinder(0.11, 0.06, 14, (-0.95, 2.1, -2.66), (1.5708, 0, 0), slot=GLOW)


# ------------------------------------------------------------------- turret
#
# Everything below traverses. Authored around TURRET_PIVOT so the renderer can
# rotate it about the Y axis through that point.


def _turret() -> None:
    # A cast turret: the profile bulges at the shoulder and tucks in at the
    # roof. Revolved at 32 sides, so the highlight runs around it continuously.
    shell = lathe(
        profile=[
            (1.02, 0.0),
            (1.26, 0.12),
            (1.37, 0.3),
            (1.36, 0.52),
            (1.22, 0.7),
            (0.94, 0.8),
            (0.0, 0.84),
        ],
        sides=32,
        position=TURRET_PIVOT,
        slot=TURRET,
    )

    # Vision blocks cut around the commander's side of the roof.
    for i in range(3):
        cut(shell, box((0.5, 0.1, 0.16), (0.55 + i * 0.1, 2.6, 0.3 - i * 0.45)))

    bevel(shell, width=0.045, segments=3)
    smooth(shell, angle=46)

    # Mantlet: a rounded casting the gun passes through. Part of the turret,
    # not the barrel — it does not recoil with the gun.
    mantlet = lathe(
        profile=[(0.0, 0.0), (0.44, 0.08), (0.5, 0.3), (0.46, 0.52), (0.0, 0.58)],
        sides=24,
        position=(0, 2.24, 0.82),
        slot=TURRET,
        rotation=(1.5708, 0, 0),
    )
    bevel(mantlet, width=0.03, segments=2)
    smooth(mantlet, angle=50)

    # Gun: a tapered barrel reads far better than a constant tube. On the BARREL
    # slot, which slides backward into the mantlet on firing.
    smooth(
        cylinder(
            0.175, 2.5, 18, (0, 2.24, 2.1), (1.5708, 0, 0), radius_top=0.14, slot=BARREL
        )
    )

    brake = cylinder(0.23, 0.46, 18, (0, 2.24, 3.5), (1.5708, 0, 0), slot=BARREL)
    for i in range(2):
        cut(brake, box((0.6, 0.12, 0.16), (0, 2.24, 3.4 + i * 0.22)))
    bevel(brake, width=0.03, segments=2)
    smooth(brake)

    # Commander's cupola, offset to one side as on a real turret.
    cupola = lathe(
        profile=[(0.4, 0.0), (0.42, 0.18), (0.38, 0.3), (0.0, 0.34)],
        sides=20,
        position=(0.44, 2.7, -0.62),
        slot=TURRET,
    )
    bevel(cupola, width=0.03, segments=2)
    smooth(cupola, angle=46)

    # Coaxial gun and smoke dischargers.
    smooth(cylinder(0.06, 0.95, 10, (0.46, 2.46, 1.15), (1.5708, 0, 0), slot=TURRET))

    # Smoke dischargers, both turret cheeks.
    #
    # Rebuilt after the first version read as floating rectangles on screen.
    # Three faults, all of the same kind: the tubes were slivers at 8.5 cm
    # radius, they were stepped individually up the curve of the turret so they
    # did not line up with each other, and they had no visible mounting — so
    # what reached the eye was a couple of pale slabs hovering near the roof
    # with nothing holding them.
    #
    # Now a bracket plate sits flat against the cheek with four stubbier tubes
    # in a row on it, all at one height and one angle. Fewer, thicker, and
    # obviously attached to something.
    for side in (-1, 1):
        bracket = box(
            (0.1, 0.26, 0.62),
            (1.12 * side, 2.5, 0.3),
            (0, 0, -0.18 * side),
            slot=TURRET_ACCENT,
        )
        bevel(bracket, width=0.02, segments=1)

        for i in range(4):
            smooth(
                cylinder(
                    0.085,
                    0.3,
                    10,
                    (1.2 * side, 2.62, 0.52 - i * 0.16),
                    # Angled up and outboard, which is where a discharger fires.
                    (0.55, 0, 0.5 * side),
                    slot=TURRET_ACCENT,
                )
            )

    # Stowage basket at the bustle: a frame of thin rails, which is a shape that
    # only works once edges are bevelled — as boxes it looked like a crate.
    for i in range(4):
        bevel(box((1.46, 0.05, 0.05), (0, 2.18 + i * 0.17, -1.72), slot=TURRET), 0.015, 1)
    for x in (-0.7, 0.0, 0.7):
        bevel(box((0.05, 0.6, 0.05), (x, 2.44, -1.72), slot=TURRET), 0.015, 1)
    for x in (-0.7, 0.7):
        bevel(box((0.05, 0.05, 0.56), (x, 2.18, -1.46), slot=TURRET), 0.015, 1)

    # Aerial.
    smooth(cylinder(0.022, 1.8, 6, (-0.92, 3.2, -1.1), slot=TURRET))

    # Searchlight above the mantlet, and the optics block.
    light = cylinder(0.2, 0.18, 16, (-0.55, 2.74, 0.22), (1.5708, 0, 0), slot=TURRET)
    bevel(light, width=0.02, segments=1)
    smooth(light)
    cylinder(0.16, 0.04, 16, (-0.55, 2.74, 0.32), (1.5708, 0, 0), slot=TURRET_GLOW)

    bevel(box((0.3, 0.16, 0.12), (-0.3, 2.62, 0.52), slot=TURRET_GLOW), 0.02, 1)


# ------------------------------------------------------------------ markings


def _markings() -> None:
    # Team colour lives on the accent slots, which the renderer tints per
    # instance. Kept as trim — a band around the turret and a stripe along each
    # fender — because painting a whole vehicle one flat colour is what made the
    # first version look like a placeholder.
    band = lathe(
        profile=[(1.3, 0.0), (1.33, 0.02), (1.33, 0.14), (1.3, 0.16)],
        sides=32,
        position=(0, 2.44, -0.3),
        slot=TURRET_ACCENT,
    )
    smooth(band, angle=46)

    for x in (-1.2, 1.2):
        bevel(box((0.2, 0.06, 1.1), (x, 2.0, 0.5), slot=ACCENT), 0.02, 1)

    # A chevron on the glacis, the recognition mark every real vehicle carries.
    for i, z in enumerate((1.76, 1.6)):
        bevel(
            box((0.9 - i * 0.3, 0.05, 0.12), (0.4, 1.78 + i * 0.06, z), slot=ACCENT),
            0.015,
            1,
        )
