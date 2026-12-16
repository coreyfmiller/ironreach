import { STRUCTURES } from './constants';
import { isStructure, type PlayerId, type World } from './types';

/**
 * The power grid.
 *
 * Each player has one number: supply minus demand. Structures under
 * construction neither draw nor supply, so a half-built power plant does not
 * rescue a brownout and a half-built factory does not cause one.
 *
 * This is the mechanic that turns a list of buildings into a base. Every
 * structure has a running cost, so expanding means expanding supply first, and
 * a power plant becomes the cheapest thing an attacker can kill to shut down
 * defences and slow production across the whole map at once.
 */

export interface PowerState {
  supply: number;
  demand: number;
  /** True when demand outstrips supply. */
  brownout: boolean;
}

export const powerFor = (world: World, owner: PlayerId): PowerState => {
  let supply = 0;
  let demand = 0;

  for (const entity of world.entities.values()) {
    if (!isStructure(entity)) continue;
    if (entity.owner !== owner) continue;
    // Sites under construction are inert in both directions.
    if (entity.construction !== null) continue;

    const draw = STRUCTURES[entity.kind].power;
    if (draw < 0) supply -= draw;
    else demand += draw;
  }

  return { supply, demand, brownout: demand > supply };
};

/** Fraction of normal output, 0..1. Cheap shorthand for the HUD and the AI. */
export const powerRatio = (state: PowerState): number =>
  state.demand === 0 ? 1 : Math.min(1, state.supply / state.demand);
