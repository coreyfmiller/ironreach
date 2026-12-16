# Ironreach

A browser RTS. Working title.

Milestone 1 is the harvest loop and nothing else: ore nodes, one harvester, one
refinery, credits ticking up. If the round trip feels good, the rest of the game
has something to hang on. If it doesn't, no amount of art fixes it.

## Running it

```powershell
pnpm install
pnpm dev        # http://localhost:5173
pnpm check      # typecheck + tests
```

| Script | Does |
|---|---|
| `pnpm dev` | Vite dev server with hot reload |
| `pnpm build` | Typecheck, then production bundle into `dist/` |
| `pnpm test` | Vitest, simulation only |
| `pnpm check` | `typecheck` then `test`, the pre-commit gate |

## Controls

| | |
|---|---|
| Left click / drag | Select, box select |
| Shift + click | Add to selection |
| Double click | Select all on screen |
| Right click | Move, mine if you click ore, attack if you click an enemy |
| `A` then click | Attack-move: advance, engaging anything met |
| Shift + right click | Queue the order |
| `X` | Stop |
| `Ctrl` + `1`–`9` / `1`–`9` | Set / recall control group |
| `WASD`, `Q`/`E`, wheel, middle-drag | Pan, rotate, zoom, drag-pan |

Attack-move is on `A` rather than right-click, following StarCraft. Binding it
to right-click would make retreating without fighting impossible, and a plain
move order that walks a column past an enemy without firing is never what
anyone meant. Both orders need to exist.

## Elevation

The reason this is in 3D. Until combat existed, high ground cost a unit speed
and bought it nothing.

Three shipped games solve this three ways, and they are genuinely different
designs:

| Game | Mechanic |
|---|---|
| StarCraft: Brood War | ~47% miss chance firing uphill |
| StarCraft II | No damage change. Pure vision: low ground cannot see high ground, so you are shot without shooting back |
| Age of Empires II | Deterministic +25% downhill, −25% uphill, flat regardless of the gap |

Ironreach follows Age of Empires. Brood War's coin flip is the most resented
mechanic in that game and random damage is poison in a deterministic simulation.
StarCraft II's model is the most interesting of the three and is the eventual
target, but it needs fog of war that does not exist yet.

One change from Age of Empires: it applies a flat 25% however many levels apart
the units are, because its elevation is discrete steps. This terrain is
continuous, so the effect scales with real height difference and caps out at
`ELEVATION.fullEffectHeight`. A kerb should not be a fortress; a ridge should.

Weapon **range** also extends downhill, which is not borrowed from any of them.
Damage bonuses only matter once a fight has started. Reach decides whether it
starts on your terms, and first shot is what a player on a ridge actually wants.

## Layout

```
src/sim/
  heightfield.ts   terrain generation, slope, passability   authoritative ground
  flowfield.ts     Dijkstra solve + per-cell directions
  navigation.ts    movement over terrain, shared by all units
  commands.ts      player intent -> unit orders
  harvester.ts     the economy state machine
  world.ts         entity spawning, fixed step
src/input/         mouse and keyboard -> commands
src/render/        terrain mesh, instancing, picking, camera  Three.js
src/ui/            HUD                                        React + Tailwind
src/main.ts        fixed-timestep game loop
```

### Commands, not mutation

Input never writes to an entity. It queues a `Command`, and `step()` drains the
queue at a tick boundary before anything moves. The indirection buys three
things:

- Determinism, because mutation happens only on tick boundaries in a defined
  order.
- Lockstep multiplayer, because commands are exactly what goes over the wire.
  Positions never travel; orders do.
- Replays and an AI opponent, because both become producers of the same command
  stream a human produces, with no second code path.

Selection is the opposite and deliberately lives *outside* the sim, in
`src/input/`. Who you have highlighted is a property of a person looking at a
screen, not of the game world.

### The one rule

**`src/sim/` imports nothing from `src/render/` or `src/ui/`, and never touches
the DOM.** Everything else follows from that:

- The economy is testable in Node with no browser and no renderer.
- A deterministic fixed-step sim is the precondition for lockstep multiplayer.
- The renderer is replaceable. If the browser stops being enough, `src/render/`
  is the only directory that gets thrown away.

That last point is why building on the web is not a one-way door.

### Fixed timestep

The simulation advances in whole 50 ms steps (20 Hz) regardless of frame rate.
Rendering runs as fast as the display allows and interpolates between the last
two steps, which is what keeps motion smooth at 20 Hz. Behaviour is identical on
a 60 Hz laptop and a 144 Hz monitor.

A backgrounded tab is capped at `MAX_TICKS_PER_FRAME` catch-up steps so it can't
try to replay minutes of simulation in one frame.

## Tuning

`src/sim/constants.ts` holds everything. Two numbers set the pace of the whole
economy: node depletion rate and harvester round-trip time. At current values a
round trip is about 212 ticks, or 10.6 seconds.

## Design position

Two things are genuinely dated about the classic RTS, and they are the same
thing.

**Terrain is wallpaper.** In Command & Conquer the ground is a texture. Height
does nothing, so there is never a reason to take the ridge, so there are no
interesting places on the map.

**Units are stupid.** They clump, wedge in chokepoints, and path around the
world to get next door.

Fixing either alone makes the game worse. Cliffs without good routing means your
harvester gets stuck on a rock; clever routing over flat ground is invisible. So
`src/sim/heightfield.ts` and `src/sim/flowfield.ts` landed together, and the
terrain is simulation data rather than decoration:

- Elevation is authored. **Slope, passability, movement cost and surface colour
  are all derived from it.** One source of truth, so the picture and the
  pathfinding cannot disagree about where the cliff is.
- Climbing costs speed, so a detour around a hill is sometimes genuinely faster.
- Steep ground renders as rock *because* it is impassable, not because someone
  painted it that way. Readability was C&C's great strength and it is worth
  keeping.

### Why flow fields

A path per unit is what produces the classic clumping: fifty units each solve the
same search, each gets a slightly different answer, then they fight for the same
ground. Cost also scales with unit count, so large armies are exactly when the
pathfinder has least budget.

A flow field inverts it. Solve once, backwards from the destination, store a
direction per cell, and every unit heading there samples the same field. Units
agree about the route by construction.

Measured on an RTX 4060 box:

| | |
|---|---|
| Map generation | 12.5 ms, once at load |
| Flow field solve | 19.8 ms for 16,641 cells, once per destination, cached |
| 200 units stepping | 0.178 ms per tick |

That last row is the point. The tick budget is 50 ms, so 200 units use about
0.4% of it. Terrain and routing cost effectively nothing at runtime.

One rough edge: a 19.8 ms solve can drop a frame the first time a new
destination is requested. Fields are cached for the life of the map so it
happens at most once per destination, but moving the solve into a worker is the
eventual fix.

## The economy

Credits buy harvesters. Until they bought something they were a score, and a
score nobody spends makes the whole harvest loop decorative.

Priced off measurement rather than instinct. One harvester yields about 20.8
ore/second on this map, so at 900 credits a new one repays itself in roughly 43
seconds. Build time is the real early gate: three harvesters earn ~62/s, so cost
alone would never bind, and the 18-second build keeps the opening
production-limited. The mid-game hands over to being money-limited as the queue
stops being the bottleneck, and that handover is where the decisions live.

Ore is thin near home and rich out in the hills, which is the cheapest way to
give a map a shape. Growth has a direction: expanding means pushing out to
ground that is harder to hold.

A greedy simulated session, queueing a harvester whenever affordable:

| t (s) | Units | Income/s | Ore left |
|---|---|---|---|
| 0 | 3 | 0 | 114,305 |
| 120 | 9 | 112 | 101,805 |
| 240 | 16 | 221 | 77,274 |
| 360 | 22 | 310 | 46,430 |
| 480 | 29 | 215 | 12,923 |
| 525 | 32 | — | exhausted |

Roughly nine minutes to strip the map solo, with no opposition.

## Three bugs worth remembering

All three presented identically, as income silently falling to zero with ore
still on the map, and `src/sim/economy.test.ts` now covers each one.

1. **Unreachable ore.** Terrain generation makes level pockets ringed by cliff.
   45,201 ore, 40% of the map, sat behind walls. Harvesters picked the nearest
   deposit by straight-line distance, drove to the edge of a ravine and stalled
   there forever, re-choosing the same deposit every tick.
2. **Workable is not reachable.** Fixing the above by checking reachability
   alone dropped the gentle-slope requirement, and deposits landed on knife
   edges at gradient 0.65, just under the 0.67 driveable limit. Reachable, and
   still unmineable, because every approach was cliff.
3. **Separation beat arrival.** Units hold 3.4 m apart while a deposit has a 3 m
   harvest range, so a crowd pushed its own members out of range faster than
   they could close in. Thirty-six harvesters orbited one deposit carrying
   nothing. Crowd pressure now fades to zero as a unit closes on its goal.

Number three is the general lesson: **any avoidance radius larger than an
arrival radius will deadlock given enough units.** It presents as units mulishly
refusing a legal order, and it is a real reason old RTS units feel broken.

## Seeing what is happening

The game was unreadable before this, which is a different failure from being
unbalanced. An attack on the far side of the map announced itself as your income
quietly dropping, and combat consisted of health bars ticking down with nothing
in between to say a shot had been fired.

Four things, all strictly downstream of the simulation:

- **Minimap**, bottom right. Terrain shaded by height with cliffs darker, ore,
  both sides' units, your selection ringed, and the camera footprint. Click or
  drag it to move the camera.
- **Attack alerts.** Damage to anything of yours pulses a red ring on the
  minimap and raises a banner. Clicking the banner jumps the camera there,
  because that is what a player wants the instant they see it.
- **Tracers and explosions.** A shot from favoured high ground renders hotter,
  so the elevation rule has a visible tell instead of only existing in the
  arithmetic.
- **Sound**, synthesised with WebAudio rather than sampled, since the project
  has no audio assets to licence. A cannon is a filtered noise burst with a low
  thump underneath; an explosion is the same thing slower with the filter swept
  down. Shots are rate limited to nine per second or forty tanks firing becomes
  white noise. Browsers block audio until a user gesture, so the first click
  unlocks it, and there is a mute toggle.

### Events, not polling

`src/sim/events.ts` is how this works without the simulation knowing a screen
exists. Each step appends facts — shot fired, damaged, destroyed, produced —
and clears them next time round.

Diffing the world from outside every frame would both cost more and still miss
anything that happened and resolved inside a single tick. Events are strictly
**outputs**: a test asserts that draining them mid-run produces a world
identical to ignoring them, so the renderer and the speaker provably cannot
change the outcome of a battle.

## The roster

One unit type makes a fight arithmetic: whoever brought more wins, and there is
no decision to make before or during it. Two make a line. Three make a triangle,
which is the smallest roster where army composition is a real question.

| | Scout | Tank | Artillery |
|---|---|---|---|
| Cost | 300 | 650 | 1150 |
| Build | 6s | 11s | 16s |
| Health | 380 | 900 | 480 |
| Speed | 14 | 7.5 | 4.5 |
| Range | 9 | 16 | 32 |
| Min range | — | — | **11** |
| Damage | 42 | 95 | 190 |
| Reload | 0.55s | 1.3s | 3s |

The counters come from **range and speed**, not from a lookup table:

- Artillery outranges a tank two to one, so it wins across open ground.
- Artillery cannot fire inside 11 m, so anything that closes wins.
- A scout is fast enough to close, and cheap enough to lose doing it.
- A tank beats a scout on raw numbers.

That ordering is readable straight off the stat line, which makes positioning
the skill rather than memorising a damage chart. Armour classes then sharpen it:
a shell on a three-second reload cannot track a scout (×0.35), and a scout's
light gun scratches concrete (×0.4), while artillery flattens buildings (×2.0).

`roster.test.ts` fights all six matchups as simulated duels and asserts the loop
closes, because **a unit that wins every matchup is not a roster, it is a single
unit with extra steps**.

Artillery also withdraws on its own when something gets inside its minimum
range. Standing still doing nothing reads as a broken unit rather than a
countered one.

The opponent builds to a fixed ratio of roughly two tanks to one scout to one
artillery, rather than counter-picking the player's army. An opponent that reads
your composition and builds the answer is unbeatable for the wrong reason, and
this early it reads as the game cheating. A fixed mix still guarantees you meet
all three and have to solve each.

## Known placeholders

These are deliberate, in rough priority order:

1. **Terrain colour is per-vertex, not textured.** Slope-blended vertex colours
   read well enough to play, but the real thing is a splatmap blending four PBR
   layers with triplanar projection so cliff faces don't stretch. That needs
   actual texture assets.
2. **No LOD on the terrain mesh.** A single 128×128 grid is fine at this map
   size and becomes a quadtree clipmap when maps get bigger.
3. **Avoidance is a separation force, not RVO.** Good enough to stop units
   stacking; head-on traffic through a narrow pass still resolves clumsily.
4. **Units are boxes.** Tinted by state, aligned to the ground slope. Real models
   are an art problem, not a code problem.
5. **One building type.** The refinery both receives ore and builds harvesters,
   which is a simplification. A separate factory is the right split once there
   are combat units worth building.
6. **No fog of war.** You can see the whole map at all times, which removes
   scouting, ambush, and StarCraft II's vision-based high-ground model. The
   largest single gap left.
7. **One combat unit, so no counters.** Tank versus tank is a numbers game with
   an elevation modifier. Rock-paper-scissors between unit types is what makes
   army composition a decision.
8. **The opponent is scripted, not clever.** It builds an economy floor, then
   tanks, then sends escalating waves at your refinery. The design goal was
   pressure rather than skill: an opponent that eventually turns up is what
   makes the player's economy decisions mean anything.
9. **No multiplayer.** Deliberately deferred, but the deterministic sim, seeded
   map generation and command queue keep the door open. A 60-second two-player
   skirmish with the AI running is covered by a determinism test.

## WebGPU

`src/render/renderer.ts` uses `THREE.WebGLRenderer`. Three ships a WebGPU
renderer under `three/webgpu`; moving to it is a change confined to that one
file, and it's what unlocks compute shaders for flow-field pathfinding.
