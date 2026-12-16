import { describe, expect, it } from 'vitest';

import { createSkirmish, step } from '@sim/world';
import type { CombatUnit, World } from '@sim/types';

import { createAnimationRig } from './animation';

/**
 * Turret traverse, recoil and track scroll are arithmetic, so they can be
 * tested even though nothing here can look at a picture.
 *
 * What these guard is the honesty of the animation rather than its looks. A
 * turret that keeps turning past its target, or one that takes four seconds to
 * come round while the unit is already firing, is lying about what the
 * simulation decided — and that is the one way cosmetic code can mislead a
 * player about the game state.
 */

const unitsOf = (world: World): CombatUnit[] =>
  [...world.entities.values()].filter((e): e is CombatUnit => e.kind === 'combat');

describe('turret traverse', () => {
  it('settles exactly on the bearing to the target and stops', () => {
    const world = createSkirmish(1);
    const [shooter, victim] = unitsOf(world);
    shooter!.targetId = victim!.id;

    const rig = createAnimationRig();
    let pose = rig.poseFor(shooter!, world, 1 / 60);
    for (let i = 0; i < 600; i++) {
      pose = rig.poseFor(shooter!, world, 1 / 60);
      rig.collect();
    }

    const bearing = Math.atan2(
      victim!.pos.x - shooter!.pos.x,
      victim!.pos.z - shooter!.pos.z,
    );
    // Must land on the bearing, not oscillate around it. A traverse that
    // overshoots and corrects reads as a nervous twitch on every unit at once.
    expect(Math.sin(pose.turretYaw - bearing)).toBeCloseTo(0, 5);
    expect(Math.cos(pose.turretYaw - bearing)).toBeCloseTo(1, 5);
  });

  it('takes the short way round rather than the long way', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    // Seed the turret pointing one way, then ask for a bearing just across the
    // wrap point. Turning the long way is a full extra rotation on screen.
    unit.rot = 3.0;
    rig.poseFor(unit, world, 1 / 60);
    unit.rot = -3.0;

    const first = rig.poseFor(unit, world, 1 / 60).turretYaw;
    // One frame of a 2.4 rad/s traverse is 0.04 rad. Going the short way means
    // increasing past PI; going the long way means decreasing toward zero.
    expect(first).toBeGreaterThan(3.0);
  });

  it('does not slew faster than the unit type allows', () => {
    const world = createSkirmish(1);
    const artillery = unitsOf(world)[0]!;
    const rig = createAnimationRig();
    rig.poseFor(artillery, world, 1 / 60);

    // Demand a 180-degree turn and check one frame of progress is bounded.
    artillery.rot += Math.PI;
    const before = rig.poseFor(artillery, world, 0).turretYaw;
    const after = rig.poseFor(artillery, world, 0.1).turretYaw;
    expect(Math.abs(after - before)).toBeLessThanOrEqual(4.2 * 0.1 + 1e-6);
  });
});

describe('recoil', () => {
  it('is zero on a gun that has not fired and positive just after firing', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    unit.weapon.cooldownRemaining = 0;
    expect(rig.poseFor(unit, world, 1 / 60).recoil).toBe(0);

    // A full cooldown means the shot was taken this instant.
    unit.weapon.cooldownRemaining = unit.weapon.cooldownSeconds;
    expect(rig.poseFor(unit, world, 1 / 60).recoil).toBeGreaterThan(0);
  });

  it('returns to rest before the gun can fire again', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    // A barrel still displaced when the next round goes off would stack, and
    // the gun would walk out of the mantlet over a long engagement.
    unit.weapon.cooldownRemaining = 0.001;
    expect(rig.poseFor(unit, world, 1 / 60).recoil).toBe(0);
  });
});

describe('track scroll', () => {
  it('stays within one link no matter how far the unit drives', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    for (let i = 0; i < 400; i++) {
      step(world);
      const pose = rig.poseFor(unit, world, 1 / 60);
      rig.collect();
      // Wrapped, because an unwrapped offset grows until the tracks jitter from
      // float precision and then slide off the hull entirely.
      expect(pose.trackOffset).toBeGreaterThanOrEqual(0);
      expect(pose.trackOffset).toBeLessThan(0.215);
    }
  });

  it('does not advance while the unit is stationary', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    rig.poseFor(unit, world, 1 / 60);
    const first = rig.poseFor(unit, world, 1 / 60).trackOffset;
    const second = rig.poseFor(unit, world, 1 / 60).trackOffset;
    expect(second).toBe(first);
  });
});

describe('bookkeeping', () => {
  it('forgets units that no longer exist', () => {
    const world = createSkirmish(1);
    const unit = unitsOf(world)[0]!;
    const rig = createAnimationRig();

    // Drive the turret away from its rest position, drop the unit for a frame,
    // then bring it back. State kept across the gap would show as a turret that
    // remembers an aim it should have forgotten.
    unit.targetId = unitsOf(world)[1]!.id;
    for (let i = 0; i < 30; i++) {
      rig.poseFor(unit, world, 1 / 60);
      rig.collect();
    }
    rig.collect();
    rig.collect();

    unit.targetId = null;
    const reseeded = rig.poseFor(unit, world, 1 / 60).turretYaw;
    expect(reseeded).toBeCloseTo(unit.rot, 5);
  });
});
