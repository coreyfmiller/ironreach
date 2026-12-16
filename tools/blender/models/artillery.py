"""
Self-propelled artillery.

The counter to massed tanks and the thing that cannot defend itself: range 32 m
against the tank's 16, but a minimum range of 11 and a crawl of 4.5 m/s. The
model has to communicate "siege engine, not a tank" at a glance, so the gun is
absurdly long, the superstructure is a tall boxy casemate rather than a low
turret, and there are spades at the back that only make sense on something that
stops to shoot.

Envelope matches the primitive version: 5 m of running gear, hull 2.55 m wide,
roughly 4.2 m long.

The recoil throw is the largest of any unit at 0.62 m, which on a barrel this
long is the single most satisfying motion in the game.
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

TURRET_PIVOT = (0.0, 1.95, -0.45)


def build() -> dict[str, object]:
    _running_gear()
    _hull()
    _casemate()
    return {"turretPivot": list(TURRET_PIVOT)}


def _running_gear() -> None:
    sprocket_z, sprocket_r = -2.22, 0.44
    idler_z, idler_r = 2.12, 0.4
    axle_y = 1.32

    for side in (-1, 1):
        x = 1.34 * side

        # One continuous band, same as the tank. Slightly narrower and with a
        # finer tread, because this hull is longer and a coarse pitch over that
        # length starts to read as a conveyor belt.
        track = track_loop(
            rear_z=sprocket_z,
            front_z=idler_z,
            rear_radius=sprocket_r + 0.1,
            front_radius=idler_r + 0.1,
            y=axle_y,
            x=x,
            width=0.44,
            thickness=0.095,
            tread=0.035,
            segments=84,
        )
        bevel(track, width=0.012, segments=1, angle=55)
        smooth(track, angle=28)

        wheel = cylinder(0.48, 0.32, 18, (x, axle_y, -1.55), (0, 0, 1.5708))
        repeat(wheel, 6, (0, 0, 0.62))
        bevel(wheel, width=0.045, segments=2)
        smooth(wheel)

        hub = cylinder(0.18, 0.38, 10, (x, axle_y, -1.55), (0, 0, 1.5708), slot=ACCENT)
        repeat(hub, 6, (0, 0, 0.62))
        bevel(hub, width=0.025, segments=1)

        for z, radius in ((sprocket_z, sprocket_r), (idler_z, idler_r)):
            end = cylinder(radius, 0.34, 16, (x, axle_y, z), (0, 0, 1.5708))
            bevel(end, width=0.045, segments=2)
            smooth(end)

        roller = cylinder(0.13, 0.24, 12, (x, axle_y + 0.44, -1.3), (0, 0, 1.5708))
        repeat(roller, 4, (0, 0, 1.0))
        bevel(roller, width=0.022, segments=1)
        smooth(roller)

        for z, length in ((-2.0, 1.1), (1.95, 1.0)):
            guard = box((0.56, 0.09, length), (x, axle_y + 0.7, z), slot=ACCENT)
            bevel(guard, width=0.028, segments=1)

        # Recoil spade, folded up against the rear plate. The detail that says
        # this machine stops to shoot.
        spade = box((0.5, 1.0, 0.14), (x * 0.75, 1.5, -2.72), (0.34, 0, 0), slot=ACCENT)
        bevel(spade, width=0.035, segments=2)
        bevel(box((0.1, 0.72, 0.1), (x * 0.75, 1.3, -2.5), (0.6, 0, 0)), 0.02, 1)


def _hull() -> None:
    body = hull(
        points=[
            (-1.27, 0.9, -2.5),
            (1.27, 0.9, -2.5),
            (1.27, 0.9, 1.9),
            (-1.27, 0.9, 1.9),
            (-1.27, 1.86, -2.5),
            (1.27, 1.86, -2.5),
            (1.27, 1.86, 1.1),
            (-1.27, 1.86, 1.1),
            (1.1, 1.26, 2.26),
            (-1.1, 1.26, 2.26),
        ],
        faces=[
            (0, 1, 2, 3),
            (1, 0, 4, 5),
            (4, 7, 6, 5),
            (7, 9, 8, 6),
            (9, 3, 2, 8),
            (0, 3, 9, 7, 4),
            (1, 5, 6, 8, 2),
        ],
    )

    # Engine intakes on the front deck, since the engine is forward on an SPG
    # to leave the back end free for the fighting compartment.
    for i in range(6):
        cut(body, box((1.5, 0.26, 0.1), (0, 1.88, 1.46 - i * 0.14)))
    cut(body, cylinder(1.0, 0.24, 32, TURRET_PIVOT))

    bevel(body, width=0.05, segments=3)
    smooth(body, angle=36)

    # Stowage along both fenders, and lifting eyes.
    for side in (-1, 1):
        for i in range(2):
            bin_ = box((0.34, 0.36, 0.9), (side * 1.42, 2.04, -0.6 - i * 1.0), slot=ACCENT)
            bevel(bin_, width=0.03, segments=2)
        smooth(torus(0.12, 0.045, (side * 0.9, 2.0, 2.1), (1.5708, 0, 0)))

    # Exhaust stacks either side of the nose, with hot throats.
    for side in (-1, 1):
        pipe = cylinder(0.13, 0.62, 12, (side * 0.95, 2.1, 1.5))
        bevel(pipe, width=0.025, segments=1)
        smooth(pipe)
        cylinder(0.1, 0.05, 12, (side * 0.95, 2.4, 1.5), slot=GLOW)


def _casemate() -> None:
    # A tall welded fighting compartment, sloped on every face. Boxy on purpose:
    # the silhouette must not be mistaken for the tank's rounded casting at the
    # distance an RTS is played at.
    shell = hull(
        points=[
            (-1.15, 1.9, -1.72),
            (1.15, 1.9, -1.72),
            (1.15, 1.9, 1.05),
            (-1.15, 1.9, 1.05),
            (-0.94, 2.92, -1.5),
            (0.94, 2.92, -1.5),
            (0.82, 2.72, 0.72),
            (-0.82, 2.72, 0.72),
        ],
        # Six faces, each listed once. An earlier version repeated two of them,
        # which made the solid non-manifold; the Boolean modifier then produced
        # vertices 10^24 metres out and the build still called it a success.
        faces=[
            (3, 2, 1, 0),  # floor
            (1, 0, 4, 5),  # rear
            (4, 7, 6, 5),  # roof
            (0, 3, 7, 4),  # left
            (2, 1, 5, 6),  # right
            (3, 2, 6, 7),  # front
        ],
        slot=TURRET,
    )

    # Crew hatches cut into the roof, and a vision block each side.
    for x in (-0.44, 0.44):
        cut(shell, cylinder(0.3, 0.3, 14, (x, 2.86, -0.95)))
    for side in (-1, 1):
        cut(shell, box((0.1, 0.16, 0.42), (side * 1.1, 2.4, -0.2)))

    bevel(shell, width=0.05, segments=3)
    smooth(shell, angle=34)

    # Hatch lids.
    for x in (-0.44, 0.44):
        lid = cylinder(0.28, 0.1, 14, (x, 2.9, -0.95), slot=TURRET)
        bevel(lid, width=0.025, segments=2)
        smooth(lid)

    # Trunnion: the massive bearing the gun pivots in, and the mantlet around
    # where it passes through the front plate.
    trunnion = cylinder(0.46, 1.6, 14, (0, 2.44, 0.4), (0, 0, 1.5708), slot=TURRET)
    bevel(trunnion, width=0.04, segments=2)
    smooth(trunnion)

    mantlet = lathe(
        profile=[(0.0, 0.0), (0.5, 0.1), (0.58, 0.34), (0.52, 0.6), (0.0, 0.66)],
        sides=24,
        position=(0, 2.44, 0.76),
        slot=TURRET,
        rotation=(1.5708, 0, 0),
    )
    bevel(mantlet, width=0.035, segments=2)
    smooth(mantlet, angle=50)

    # The gun. Very long, slightly tapered, with a pepperpot brake — the whole
    # reason this unit exists and the thing the eye should land on first.
    smooth(
        cylinder(
            0.2, 3.9, 20, (0, 2.44, 2.8), (1.5708, 0, 0), radius_top=0.155, slot=BARREL
        )
    )

    brake = cylinder(0.27, 0.78, 20, (0, 2.44, 4.95), (1.5708, 0, 0), slot=BARREL)
    # Pepperpot ports through both flanks.
    #
    # Originally this also cut vertical ports at the same stations. The two sets
    # crossed on the gun's axis, which severed the brake into loose pieces and
    # sent the Boolean solver to 8.5 x 10^19 metres. Parallel cuts that never
    # intersect each other are the version that survives the solver, and at the
    # distance this is seen from the top ports were never visible anyway.
    for i in range(3):
        cut(brake, box((0.72, 0.12, 0.11), (0, 2.44, 4.74 + i * 0.2)))
    bevel(brake, width=0.028, segments=2)
    smooth(brake)

    # Fume extractor partway along, which is the detail that reads as a modern
    # gun rather than a wartime one.
    extractor = lathe(
        profile=[(0.2, -0.3), (0.3, -0.22), (0.3, 0.22), (0.2, 0.3)],
        sides=20,
        position=(0, 2.44, 2.4),
        slot=BARREL,
        rotation=(1.5708, 0, 0),
    )
    bevel(extractor, width=0.03, segments=2)
    smooth(extractor, angle=46)

    # Recuperator cylinders flanking the barrel, on the turret rather than the
    # barrel: these are what the gun recoils *into*.
    for x in (-0.34, 0.34):
        cyl = cylinder(0.11, 1.5, 12, (x, 2.72, 1.1), (1.5708, 0, 0), slot=TURRET)
        bevel(cyl, width=0.02, segments=1)
        smooth(cyl)

    # Team-coloured band around the casemate, and a roof light.
    for side in (-1, 1):
        bevel(box((0.1, 0.2, 2.2), (side * 1.07, 2.2, -0.4), slot=TURRET_ACCENT), 0.025, 1)
    bevel(box((0.6, 0.12, 0.16), (0, 2.78, -1.5), slot=TURRET_ACCENT), 0.02, 1)

    cylinder(0.12, 0.1, 12, (-0.6, 2.96, -0.3), slot=TURRET_GLOW)

    # Aerials, a pair, because artillery is talking to a spotter.
    for x in (-0.78, 0.78):
        smooth(cylinder(0.02, 2.0, 6, (x, 3.8, -1.3), slot=TURRET))
