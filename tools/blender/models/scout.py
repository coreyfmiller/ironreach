"""
Scout car.

Fast, wheeled, lightly armed — the unit that finds things and dies to anything
that shoots back. The silhouette has to say that from across the map, so it is
built low and narrow with exposed wheels, where the tank is wide and slab-sided
with its running gear buried behind skirts.

Envelope matches the primitive version it replaces: 2.0 m over the wheels,
roughly 3.4 m long, three axles.

Wheels are on the TRACKS slot despite not being tracks. The renderer scrolls
that slot backward by distance travelled, which on a cylinder with tread cut
into it reads as rolling — the same transform serving a different mechanism.
"""

from ironreach import (
    ACCENT,
    BARREL,
    CHASSIS,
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
    smooth,
)

TURRET_PIVOT = (0.0, 1.46, -0.15)


def build() -> dict[str, object]:
    _wheels()
    _body()
    _turret()
    return {"turretPivot": list(TURRET_PIVOT)}


def _wheels() -> None:
    for z in (-1.2, 0.0, 1.2):
        for side in (-0.95, 0.95):
            # Tyre as a revolved profile with a ridged shoulder.
            #
            # Tread blocks cut around the circumference would read better, but
            # that is sixty exact booleans across six wheels and the solver is
            # both slow and occasionally wrong on geometry that self-intersects.
            # A ridged cross-section gives the same banded highlight for free.
            # Static, on the chassis.
            #
            # These were briefly on the TRACKS slot, which the renderer offsets
            # backward by distance travelled. That works for a band of track
            # links and is meaningless for a wheel: translating a rotationally
            # symmetric tyre does not roll it, it slides it out of its own
            # fender. Rolling a wheel needs a rotation about its axle, which is
            # a different transform than the one that slot applies.
            tyre = lathe(
                profile=[
                    (0.21, -0.23),
                    (0.46, -0.23),
                    (0.52, -0.17),
                    (0.52, 0.17),
                    (0.46, 0.23),
                    (0.21, 0.23),
                ],
                sides=20,
                position=(side, 0.52, z),
                rotation=(0, 0, 1.5708),
            )
            bevel(tyre, width=0.035, segments=2)
            smooth(tyre, angle=44)

            # Hub, static: a rolling hub would need its own slot and nobody
            # looks at a scout's hubs.
            hub = cylinder(0.21, 0.5, 10, (side, 0.52, z), (0, 0, 1.5708), slot=ACCENT)
            bevel(hub, width=0.03, segments=1)

            # Suspension arm back to the hull.
            bevel(box((0.3, 0.12, 0.12), (side * 0.72, 0.52, z)), 0.02, 1)


def _body() -> None:
    # A low, faceted hull. Every face is angled — this is a vehicle whose
    # protection is not being hit.
    body = hull(
        points=[
            (-0.86, 0.62, -1.72),  # 0
            (0.86, 0.62, -1.72),  # 1
            (0.86, 0.62, 1.52),  # 2
            (-0.86, 0.62, 1.52),  # 3
            (-0.74, 1.32, -1.5),  # 4
            (0.74, 1.32, -1.5),  # 5
            (0.74, 1.32, 0.74),  # 6
            (-0.74, 1.32, 0.74),  # 7
            (0.6, 0.98, 1.78),  # 8
            (-0.6, 0.98, 1.78),  # 9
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

    # Vision ports across the front, and a radiator grille on the nose.
    for i in range(3):
        cut(body, box((0.3, 0.14, 0.1), (-0.4 + i * 0.4, 1.14, 1.72)))
    for i in range(4):
        cut(body, box((0.8, 0.05, 0.1), (0, 1.04 + i * 0.08, 1.76)))

    bevel(body, width=0.045, segments=3)
    smooth(body, angle=38)

    # Fenders over each wheel station, which is most of what makes a wheeled
    # vehicle read as wheeled.
    for z in (-1.2, 0.0, 1.2):
        for side in (-1, 1):
            fender = box((0.52, 0.08, 1.24), (side * 0.95, 1.12, z), slot=ACCENT)
            bevel(fender, width=0.03, segments=1)

    # Stowage, spare wheel and a jerrycan: the clutter that makes a light
    # vehicle look used.
    spare = cylinder(0.5, 0.26, 18, (0, 1.42, -1.62), (0, 1.5708, 1.5708))
    bevel(spare, width=0.04, segments=2)
    smooth(spare)

    can = box((0.24, 0.4, 0.5), (0.62, 1.54, -1.1), slot=ACCENT)
    bevel(can, width=0.03, segments=2)

    # Headlamps.
    for x in (-0.52, 0.52):
        bevel(box((0.22, 0.18, 0.1), (x, 1.2, 1.74)), 0.02, 1)
        cylinder(0.08, 0.04, 12, (x, 1.2, 1.8), (1.5708, 0, 0), slot=GLOW)

    # Exhaust down the left flank.
    smooth(cylinder(0.07, 1.3, 10, (-0.8, 0.86, -0.4), (1.5708, 0, 0)))


def _turret() -> None:
    # A small open-topped weapon station. Faceted rather than cast, because a
    # welded box is what a light vehicle actually carries.
    shell = lathe(
        profile=[(0.5, 0.0), (0.54, 0.1), (0.52, 0.3), (0.42, 0.38)],
        sides=10,
        position=TURRET_PIVOT,
        slot=TURRET,
    )
    bevel(shell, width=0.03, segments=2)
    smooth(shell, angle=50)

    # Gun shield and autocannon.
    shield = box((0.56, 0.34, 0.08), (0, 1.66, 0.28), slot=TURRET)
    bevel(shield, width=0.025, segments=2)

    smooth(
        cylinder(
            0.065, 1.25, 12, (0, 1.64, 0.92), (1.5708, 0, 0), radius_top=0.055, slot=BARREL
        )
    )
    # Flash hider.
    smooth(cylinder(0.095, 0.2, 12, (0, 1.64, 1.56), (1.5708, 0, 0), slot=BARREL))

    # Ammunition box on the side of the mount, and a commander's sight.
    bevel(box((0.2, 0.22, 0.3), (0.42, 1.6, -0.1), slot=TURRET_ACCENT), 0.02, 1)
    bevel(box((0.14, 0.12, 0.1), (-0.26, 1.84, 0.1), slot=TURRET_GLOW), 0.02, 1)

    # Aerial whip, tall on a recon vehicle.
    smooth(cylinder(0.018, 2.2, 6, (-0.5, 2.3, -0.4), slot=TURRET))
