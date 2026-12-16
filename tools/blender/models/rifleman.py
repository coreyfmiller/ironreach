"""
Rifleman.

## Why this model exists in this shape

Infantry are the one unit here that has to *walk*, and skinned animation is off
the table: three.js cannot instance a `SkinnedMesh`, so a bone-rigged soldier
costs a draw call and an animation mixer each. At the unit counts an RTS needs
that does not survive.

So the limbs are rigid parts on their own material slots, each hinging about a
pivot, exactly as the tank's turret traverses and the harvester's boom digs.
That is a stylisation, and it is the right one: a soldier occupies twenty to
forty pixels on screen, and what reads at that size is the phase relationship
between the limbs, not how the mesh deforms at the knee.

## Proportions

Deliberately slightly heroic — 1.85 m tall with a large helmet and heavy boots.
Realistic proportions read as spindly and disappear at this camera distance,
and the silhouette is doing all the work. Scale is the whole point of adding
infantry: next to a man, the tank's 6.5 m length finally means something.

The pivots are carried inside the `.glb` so the renderer swings the limbs about
the same points they were modelled around.
"""

from ironreach import (
    ACCENT,
    ARM_LEFT,
    ARM_RIGHT,
    CHASSIS,
    GLOW,
    LEG_LEFT,
    LEG_RIGHT,
    bevel,
    box,
    cut,
    cylinder,
    lathe,
    smooth,
    sphere,
)

# Hinge points, in Three.js metres. Hips sit at the belt, shoulders at the
# deltoid, and both are offset sideways so the limbs swing in their own plane
# rather than scissoring through the body's centreline.
HIP_Y = 0.92
SHOULDER_Y = 1.44
HIP_X = 0.14
SHOULDER_X = 0.22


def build() -> dict[str, object]:
    _legs()
    _torso()
    _head()
    _arms()
    return {
        "hipPivot": [HIP_X, HIP_Y, 0.0],
        "shoulderPivot": [SHOULDER_X, SHOULDER_Y, 0.0],
    }


# ----------------------------------------------------------------------- legs


def _leg(side: int, slot: str) -> None:
    x = HIP_X * side

    # Thigh and shin as one tapered piece. A knee joint would need a second
    # hinge and a second slot for a bend nobody can see from here.
    leg = lathe(
        profile=[
            (0.105, 0.0),
            (0.115, 0.18),
            (0.095, 0.46),
            (0.08, 0.74),
            (0.075, 0.86),
        ],
        sides=10,
        position=(x, 0.06, 0.0),
        slot=slot,
    )
    bevel(leg, width=0.012, segments=1)
    smooth(leg, angle=46)

    # Boot. Chunky on purpose: it anchors the figure to the ground, and a
    # silhouette that tapers to nothing at the ankle looks like it is floating.
    boot = box((0.16, 0.12, 0.3), (x, 0.06, 0.04), slot=slot)
    bevel(boot, width=0.03, segments=2)
    smooth(boot, angle=50)

    # Gaiter at the top of the boot, in team colour.
    bevel(box((0.17, 0.07, 0.19), (x, 0.17, 0.01), slot=slot), 0.02, 1)


def _legs() -> None:
    _leg(-1, LEG_LEFT)
    _leg(1, LEG_RIGHT)


# ---------------------------------------------------------------------- torso


def _torso() -> None:
    # Chest: a rounded block, wider at the shoulders than the waist.
    chest = lathe(
        profile=[
            (0.16, 0.0),
            (0.2, 0.12),
            (0.23, 0.32),
            (0.235, 0.46),
            (0.19, 0.56),
        ],
        sides=12,
        position=(0, 0.9, 0.0),
    )
    # Flatten front-to-back, because a revolved torso is a barrel.
    chest.scale = (1.0, 1.0, 0.72)
    bevel(chest, width=0.02, segments=2)
    smooth(chest, angle=44)

    # Webbing: a belt and two shoulder straps. Small, high-contrast details like
    # these are most of what makes a figure read as a soldier rather than a
    # mannequin.
    bevel(box((0.46, 0.07, 0.36), (0, 0.95, 0), slot=ACCENT), 0.02, 1)
    for x in (-0.11, 0.11):
        bevel(box((0.07, 0.5, 0.05), (x, 1.2, 0.17), slot=ACCENT), 0.015, 1)

    # Pouches on the belt.
    for x in (-0.19, 0.0, 0.19):
        bevel(box((0.13, 0.13, 0.09), (x, 1.0, 0.2)), 0.02, 1)

    # Pack on the back, with a bedroll on top.
    pack = box((0.34, 0.38, 0.2), (0, 1.22, -0.23))
    bevel(pack, width=0.035, segments=2)
    smooth(pack, angle=48)
    roll = cylinder(0.08, 0.38, 10, (0, 1.44, -0.24), (0, 0, 1.5708))
    bevel(roll, width=0.02, segments=1)
    smooth(roll)


def _head() -> None:
    # Neck.
    smooth(cylinder(0.07, 0.1, 8, (0, 1.52, 0)))

    # Head.
    head = sphere(0.115, (0, 1.61, 0.01), subdivisions=2)
    smooth(head, angle=60)

    # Helmet: a dome with a brim, which is the single most recognisable part of
    # an infantry silhouette at distance.
    helmet = lathe(
        profile=[
            (0.0, 0.14),
            (0.08, 0.125),
            (0.125, 0.08),
            (0.145, 0.015),
            (0.16, -0.01),
            (0.155, -0.035),
        ],
        sides=14,
        position=(0, 1.6, 0.0),
    )
    bevel(helmet, width=0.012, segments=2)
    smooth(helmet, angle=52)

    # Band around the helmet, team coloured.
    band = lathe(
        profile=[(0.148, 0.0), (0.152, 0.008), (0.152, 0.03), (0.148, 0.038)],
        sides=14,
        position=(0, 1.605, 0.0),
        slot=ACCENT,
    )
    smooth(band, angle=50)


# ----------------------------------------------------------------------- arms


def _arms() -> None:
    # Left arm swings free. Tapered, with a glove at the end.
    x = -SHOULDER_X
    arm = lathe(
        profile=[(0.085, 0.0), (0.075, 0.2), (0.062, 0.42), (0.058, 0.5)],
        sides=8,
        position=(x, SHOULDER_Y - 0.5, 0.0),
        slot=ARM_LEFT,
    )
    bevel(arm, width=0.01, segments=1)
    smooth(arm, angle=46)
    smooth(sphere(0.062, (x, SHOULDER_Y - 0.52, 0.0), 1, slot=ARM_LEFT))

    # Right arm holds the rifle across the body, so the weapon rides this slot
    # and tracks whatever the arm does.
    x = SHOULDER_X
    arm = lathe(
        profile=[(0.085, 0.0), (0.075, 0.18), (0.064, 0.36), (0.06, 0.44)],
        sides=8,
        position=(x, SHOULDER_Y - 0.44, 0.08),
        slot=ARM_RIGHT,
    )
    bevel(arm, width=0.01, segments=1)
    smooth(arm, angle=46)

    # Rifle: receiver, barrel, magazine, stock. Held angled across the chest,
    # muzzle forward and slightly up, which is the universal "carrying a weapon"
    # read and keeps the barrel out of the man's own silhouette.
    body = box((0.055, 0.075, 0.52), (x - 0.05, SHOULDER_Y - 0.3, 0.26), slot=ARM_RIGHT)
    bevel(body, width=0.012, segments=1)

    barrel = cylinder(
        0.018,
        0.4,
        8,
        (x - 0.05, SHOULDER_Y - 0.26, 0.62),
        (1.5708, 0, 0),
        slot=ARM_RIGHT,
    )
    smooth(barrel)

    # Magazine, angled down and forward.
    mag = box(
        (0.038, 0.17, 0.07),
        (x - 0.05, SHOULDER_Y - 0.4, 0.2),
        (0.22, 0, 0),
        slot=ARM_RIGHT,
    )
    bevel(mag, width=0.012, segments=1)

    # Stock, back under the armpit.
    stock = box(
        (0.05, 0.09, 0.22), (x - 0.05, SHOULDER_Y - 0.33, -0.05), slot=ARM_RIGHT
    )
    bevel(stock, width=0.015, segments=1)

    # Optic, a small glowing block so a firing line has points of light in it.
    bevel(
        box((0.03, 0.035, 0.08), (x - 0.05, SHOULDER_Y - 0.24, 0.3), slot=GLOW),
        0.01,
        1,
    )
