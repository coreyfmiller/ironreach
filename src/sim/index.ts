/**
 * Simulation layer. Pure TypeScript, deliberately free of any Three.js or DOM
 * import so it can be unit tested in Node and, later, run inside a worker or
 * on a server for lockstep multiplayer.
 */

export * from './ai';
export * from './avoidance';
export * from './combat';
export * from './commands';
export * from './constants';
export * from './events';
export * from './flowfield';
export * from './harvester';
export * from './heightfield';
export * from './navigation';
export * from './production';
export * from './queries';
export * from './combatUnit';
export * from './rng';
export * from './types';
export * from './vec2';
export * from './world';
