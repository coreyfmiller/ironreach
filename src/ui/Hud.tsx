import { useSyncExternalStore } from 'react';

import { STRUCTURES, type Placeable, type Upgrade } from '@sim/constants';
import type { Buildable } from '@sim/types';
import {
  getHudActions,
  getHudSnapshot,
  subscribeHud,
  type ForceComposition,
} from './hudStore';

const integer = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 0 });

const BUILD_LABEL: Record<Buildable, string> = {
  harvester: 'Harvester',
  rifleman: 'Riflemen',
  scout: 'Scout',
  tank: 'Tank',
  artillery: 'Artillery',
};

/** One line each, so a player can read the counter triangle off the panel. */
const BUILD_HINT: Record<Buildable, string> = {
  harvester: 'Mines ore',
  rifleman: 'Cheap, slow. Holds ground. Artillery shreds them',
  scout: 'Fast, fragile. Raids harvesters, kills artillery',
  tank: 'Line unit. Beats scouts, loses to artillery',
  artillery: 'Huge reach, helpless up close. Breaks tanks and bases',
};

const Panel = ({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element => (
  <div
    className={`rounded-lg border border-white/10 bg-slate-950/70 backdrop-blur-sm ${className}`}
  >
    {children}
  </div>
);

const Label = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
  <div className="text-[11px] uppercase tracking-widest text-slate-400">
    {children}
  </div>
);

/**
 * Every factory as its own row.
 *
 * Production is per building, so two factories are two things being built at
 * once. A single combined "3 queued" line hid that completely, which made a
 * second factory look like it only bought a longer wait. Showing the lines
 * separately is what tells a player whether another 1,800 credits is worth it.
 */
const ProductionLines = (): React.JSX.Element | null => {
  const { production } = useSyncExternalStore(subscribeHud, getHudSnapshot);
  if (production.factories.length === 0) return null;

  return (
    <div className="mt-2 space-y-1">
      {production.factories.map((line) => (
        <div key={line.id} className="flex items-center gap-1.5">
          <span className="w-10 shrink-0 font-mono text-[10px] text-slate-500">
            {line.kind === 'barracks' ? 'Brk' : 'Bay'}{' '}
            {production.factories
              .filter((other) => other.kind === line.kind)
              .findIndex((other) => other.id === line.id) + 1}
          </span>
          {/* One cell per queue position, filled left to right. The cell in
              progress carries the fill, so a glance gives both how many are on
              order here and how far along the current one is. */}
          <span className="flex flex-1 gap-0.5">
            {Array.from({ length: production.maxQueueLength }, (_, slot) => {
              const item = line.queued[slot];
              const active = slot === 0 && line.progress !== null;
              return (
                <span
                  key={slot}
                  title={item === undefined ? 'empty' : BUILD_LABEL[item]}
                  className={`relative h-2.5 flex-1 overflow-hidden rounded-[2px] ${
                    item === undefined ? 'bg-white/5' : 'bg-white/15'
                  }`}
                >
                  {active && (
                    <span
                      className="absolute inset-y-0 left-0 bg-emerald-400/70"
                      style={{ width: `${(line.progress ?? 0) * 100}%` }}
                    />
                  )}
                </span>
              );
            })}
          </span>
          <span className="w-12 shrink-0 text-right text-[10px] text-slate-400">
            {line.building === null ? 'idle' : BUILD_LABEL[line.building]}
          </span>
        </div>
      ))}
    </div>
  );
};

const UPGRADE_ORDER: Upgrade[] = ['plating', 'shells', 'optics'];

const UPGRADE_LABEL: Record<Upgrade, string> = {
  plating: 'Armour Plating',
  shells: 'Improved Shells',
  optics: 'Ranging Optics',
};

const UPGRADE_HINT: Record<Upgrade, string> = {
  plating: 'All your units take 20% less damage',
  shells: 'All your units deal 25% more damage',
  optics: 'All your units gain 15% range and sight',
};

/**
 * Research.
 *
 * Shown as its own section rather than beside the units, because an upgrade is
 * a different kind of purchase: it is permanent, it applies to the army already
 * in the field, and only one can run at a time. Putting it next to the unit
 * buttons would suggest it is just another thing to queue.
 */
const Research = (): React.JSX.Element | null => {
  const snapshot = useSyncExternalStore(subscribeHud, getHudSnapshot);
  const { upgrades } = snapshot;

  return (
    <>
      <div className="mt-4">
        <Label>Research</Label>
      </div>
      <div className="mt-1.5 space-y-1.5">
        {UPGRADE_ORDER.map((upgrade) => {
          const done = upgrades.done.includes(upgrade);
          const active = upgrades.active?.upgrade === upgrade;
          const lock = upgrades.locks[upgrade];
          const cost = upgrades.costs[upgrade];
          const canAfford = snapshot.credits >= cost;
          const enabled = !done && !active && lock === '' && canAfford;

          return (
            <button
              key={upgrade}
              type="button"
              onClick={() => getHudActions().research(upgrade)}
              onContextMenu={(event) => {
                event.preventDefault();
                if (active) getHudActions().cancelResearch();
              }}
              disabled={!enabled && !active}
              className={`pointer-events-auto relative w-full overflow-hidden rounded-md border px-3 py-2 text-left transition-colors ${
                done
                  ? 'border-emerald-400/30 bg-emerald-400/10'
                  : enabled || active
                    ? 'cursor-pointer border-white/15 bg-white/5 hover:bg-white/10'
                    : 'cursor-not-allowed border-white/5 bg-white/[0.02] opacity-50'
              }`}
            >
              {active && (
                <span
                  className="absolute inset-y-0 left-0 bg-sky-400/25"
                  style={{ width: `${(upgrades.active?.progress ?? 0) * 100}%` }}
                />
              )}
              <span className="relative flex items-center justify-between">
                <span className="text-xs text-slate-200">
                  {UPGRADE_LABEL[upgrade]}
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    done
                      ? 'text-emerald-300'
                      : canAfford
                        ? 'text-slate-400'
                        : 'text-rose-400'
                  }`}
                >
                  {done ? 'done' : integer.format(cost)}
                </span>
              </span>
              <span className="relative mt-0.5 block text-[10px] leading-tight text-slate-500">
                {done
                  ? UPGRADE_HINT[upgrade]
                  : active
                    ? 'Researching… right click to cancel'
                    : lock !== ''
                      ? lock
                      : UPGRADE_HINT[upgrade]}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
};

const BuildButton = ({ kind }: { kind: Buildable }): React.JSX.Element => {
  const snapshot = useSyncExternalStore(subscribeHud, getHudSnapshot);
  const { production } = snapshot;
  const cost = production.costs[kind];
  const progress = production.progressByKind[kind];
  const queued = production.queuedByKind[kind];
  const canAfford = production.credits >= cost;
  const lock = snapshot.unitLocks[kind];
  const enabled = canAfford && !production.allQueuesFull && lock === '';

  return (
    <button
      type="button"
      onClick={() => getHudActions().produce(kind)}
      onContextMenu={(event) => {
        event.preventDefault();
        // Cancels one of *these*, not whatever happened to be queued last.
        getHudActions().cancelProduction(kind);
      }}
      disabled={!enabled}
      className={`pointer-events-auto relative w-full overflow-hidden rounded-md border px-3 py-2 text-left transition-colors ${
        enabled
          ? 'cursor-pointer border-white/15 bg-white/5 hover:bg-white/10'
          : 'cursor-not-allowed border-white/5 bg-white/[0.02] opacity-50'
      }`}
    >
      {/* Progress fills the button itself, so the thing you clicked reports
          back rather than a bar somewhere else doing it for you. */}
      {progress !== null && (
        <span
          className="absolute inset-y-0 left-0 bg-emerald-400/20"
          style={{ width: `${progress * 100}%` }}
        />
      )}
      <span className="relative flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs text-slate-200">
          {BUILD_LABEL[kind]}
          {/* How many are on order across every line. Without this a player
              clicking four times has no way to tell whether all four landed. */}
          {queued > 0 && (
            <span className="rounded-sm bg-emerald-400/20 px-1 font-mono text-[10px] text-emerald-200">
              {queued}
            </span>
          )}
        </span>
        <span
          className={`font-mono text-[11px] tabular-nums ${
            canAfford ? 'text-slate-400' : 'text-rose-400'
          }`}
        >
          {integer.format(cost)}
        </span>
      </span>
      <span
        className={`relative mt-0.5 block text-[10px] leading-tight ${
          lock === '' ? 'text-slate-500' : 'text-amber-400/90'
        }`}
      >
        {lock === '' ? BUILD_HINT[kind] : lock}
      </span>
    </button>
  );
};

/** Labels and one-line hints come from the roster, so they cannot drift. */
const PLACE_ORDER: Placeable[] = [
  'power',
  'refinery',
  // Before the Factory, because it is the cheaper and earlier of the two
  // production buildings and the order on screen should suggest the opening.
  'barracks',
  'factory',
  'techCenter',
  'turret',
  'hq',
];

/** Arms the placement tool rather than queueing. Structures go where you click. */
const PlaceButton = ({ what }: { what: Placeable }): React.JSX.Element => {
  const snapshot = useSyncExternalStore(subscribeHud, getHudSnapshot);
  const cost = snapshot.structureCosts[what];
  const armed = snapshot.placing === what;
  const canAfford = snapshot.credits >= cost;
  const lock = snapshot.structureLocks[what];
  const available = canAfford && lock === '';

  return (
    <button
      type="button"
      onClick={() =>
        getHudActions().beginPlacement(armed ? null : what)
      }
      disabled={!available && !armed}
      className={`pointer-events-auto w-full rounded-md border px-3 py-2 text-left transition-colors ${
        armed
          ? 'cursor-pointer border-emerald-400/60 bg-emerald-400/15'
          : available
            ? 'cursor-pointer border-white/15 bg-white/5 hover:bg-white/10'
            : 'cursor-not-allowed border-white/5 bg-white/[0.02] opacity-50'
      }`}
    >
      <span className="flex items-center justify-between">
        <span className="text-xs text-slate-200">{STRUCTURES[what].label}</span>
        <span
          className={`font-mono text-[11px] tabular-nums ${
            canAfford ? 'text-slate-400' : 'text-rose-400'
          }`}
        >
          {integer.format(cost)}
        </span>
      </span>
      <span
        className={`mt-0.5 block text-[10px] leading-tight ${
          lock === '' ? 'text-slate-500' : 'text-amber-400/90'
        }`}
      >
        {armed
          ? 'Click the map, right click cancels'
          : lock === ''
            ? STRUCTURES[what].hint
            : lock}
      </span>
    </button>
  );
};

/** Compact army readout, so composition is visible rather than just a total. */
const Composition = ({
  force,
  tone,
  label,
}: {
  force: ForceComposition;
  tone: string;
  label: string;
}): React.JSX.Element => (
  <div className="flex items-baseline justify-between font-mono text-[11px] tabular-nums">
    <span className={tone}>{label}</span>
    <span className="text-slate-300">
      <span title="scouts">{force.scouts}s</span>
      <span className="mx-0.5 text-slate-600">/</span>
      <span title="tanks">{force.tanks}t</span>
      <span className="mx-0.5 text-slate-600">/</span>
      <span title="artillery">{force.artillery}a</span>
      <span className="ml-1.5 text-slate-500" title="harvesters">
        {force.harvesters}h
      </span>
    </span>
  </div>
);

const Outcome = (): React.JSX.Element | null => {
  const { outcome } = useSyncExternalStore(subscribeHud, getHudSnapshot);
  if (outcome === 'playing') return null;

  const text =
    outcome === 'victory'
      ? 'Victory'
      : outcome === 'defeat'
        ? 'Defeat'
        : 'Draw';
  const tone =
    outcome === 'victory'
      ? 'text-emerald-300'
      : outcome === 'defeat'
        ? 'text-rose-400'
        : 'text-slate-300';

  return (
    <div className="pointer-events-auto absolute inset-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm">
      <div className="flex flex-col items-center gap-4">
        <div className={`text-5xl font-semibold tracking-tight ${tone}`}>
          {text}
        </div>
        <div className="text-sm text-slate-400">
          {outcome === 'victory'
            ? 'Enemy production destroyed.'
            : outcome === 'defeat'
              ? 'Your refinery is gone.'
              : 'Both sides are finished.'}
        </div>
        <button
          type="button"
          onClick={() => getHudActions().restart()}
          className="mt-2 cursor-pointer rounded-md border border-white/20 bg-white/10 px-5 py-2 text-sm text-slate-100 transition-colors hover:bg-white/20"
        >
          New skirmish
        </button>
      </div>
    </div>
  );
};

export const Hud = (): React.JSX.Element => {
  const snapshot = useSyncExternalStore(subscribeHud, getHudSnapshot);
  const orePercent =
    snapshot.oreCapacity > 0
      ? (snapshot.oreRemaining / snapshot.oreCapacity) * 100
      : 0;

  return (
    <div className="pointer-events-none absolute inset-0 select-none font-sans text-slate-100">
      {/* Capped to the window and scrollable.
          
          This panel grows with the game: six structures, four units, and now a
          row per factory. On a short window — or once a few bays exist — the
          bottom of it ran off the screen with no way to reach it, so the unit
          buttons simply were not there. `pointer-events-auto` is required or
          the scroll wheel passes through to the camera zoom instead. */}
      <Panel className="pointer-events-auto absolute left-4 top-4 flex max-h-[calc(100vh-2rem)] w-60 flex-col overflow-y-auto overscroll-contain p-4">
        <Label>Credits</Label>
        <div className="mt-0.5 font-mono text-3xl tabular-nums text-emerald-300">
          {integer.format(snapshot.credits)}
        </div>
        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
          +{snapshot.income.toFixed(0)}/s
        </div>

        <div className="mt-4">
          <Label>Ore in ground</Label>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-amber-400 transition-[width] duration-300"
            style={{ width: `${orePercent}%` }}
          />
        </div>
        <div className="mt-1 font-mono text-xs tabular-nums text-slate-400">
          {integer.format(snapshot.oreRemaining)} left
        </div>

        <div className="mt-4 flex items-baseline justify-between">
          <Label>Power</Label>
          <span
            className={`font-mono text-[11px] tabular-nums ${
              snapshot.power.brownout ? 'text-rose-400' : 'text-slate-400'
            }`}
          >
            {snapshot.power.demand} / {snapshot.power.supply}
          </span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              snapshot.power.brownout ? 'bg-rose-500' : 'bg-sky-400'
            }`}
            style={{
              width: `${
                snapshot.power.supply === 0
                  ? 100
                  : Math.min(
                      100,
                      (snapshot.power.demand / snapshot.power.supply) * 100,
                    )
              }%`,
            }}
          />
        </div>
        {snapshot.power.brownout && (
          <div className="mt-1 text-[10px] leading-tight text-rose-300">
            Brownout: production crawling, turrets offline
          </div>
        )}

        <div className="mt-4 flex items-baseline justify-between">
          <Label>Units</Label>
          {!snapshot.hasFactory && (
            <span className="text-[10px] text-rose-300">needs a factory</span>
          )}
        </div>
        <div className="mt-1.5 space-y-1.5">
          <BuildButton kind="harvester" />
          <BuildButton kind="rifleman" />
          <BuildButton kind="scout" />
          <BuildButton kind="tank" />
          <BuildButton kind="artillery" />
        </div>

        <div className="mt-4">
          <Label>Structures</Label>
        </div>
        <div className="mt-1.5 space-y-1.5">
          {PLACE_ORDER.map((what) => (
            <PlaceButton key={what} what={what} />
          ))}
        </div>
        <Research />
        <ProductionLines />
        {snapshot.production.factories.length > 0 && (
          <div className="mt-1 font-mono text-[10px] text-slate-600">
            right click a button to cancel one
          </div>
        )}
      </Panel>

      <Panel className="absolute right-4 top-4 w-48 p-3">
        <Label>Forces</Label>
        <div className="mt-2 space-y-1">
          <Composition force={snapshot.own} tone="text-sky-300" label="You" />
          <Composition force={snapshot.enemy} tone="text-rose-400" label="Enemy" />
        </div>
        <div className="mt-1 font-mono text-[9px] text-slate-600">
          scout / tank / artillery
        </div>
        {snapshot.graceRemaining !== null && (
          <div className="mt-2 border-t border-white/10 pt-2 font-mono text-[10px] text-amber-400/80">
            enemy attacks in {Math.ceil(snapshot.graceRemaining)}s
          </div>
        )}
        <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-2 font-mono text-[10px] tabular-nums text-slate-500">
          <span>
            {snapshot.fps} fps · {integer.format(snapshot.tick)}
          </span>
          <span className="flex items-center gap-1">
            {/* Which button gives orders. C&C Remastered ships both schemes,
                which is good evidence players genuinely disagree. */}
            <button
              type="button"
              title={
                snapshot.controlScheme === 'classic'
                  ? 'Left-click gives orders (C&C). Right-click clears selection.'
                  : 'Right-click gives orders (StarCraft). Left-click selects.'
              }
              onClick={() => getHudActions().toggleScheme()}
              className="pointer-events-auto cursor-pointer rounded px-1.5 py-0.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-slate-200"
            >
              {snapshot.controlScheme === 'classic' ? 'L-click' : 'R-click'}
            </button>
            <button
              type="button"
              onClick={() => getHudActions().toggleMute()}
              className="pointer-events-auto cursor-pointer rounded px-1.5 py-0.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-slate-200"
            >
              {snapshot.muted ? 'unmute' : 'mute'}
            </button>
          </span>
        </div>
      </Panel>

      {/* Why the ghost is red. A ghost that is merely red teaches nothing and
          the player keeps clicking the same invalid square. */}
      {snapshot.placing !== null && snapshot.placementProblem !== '' && (
        <Panel className="absolute left-1/2 top-16 -translate-x-1/2 px-3 py-1.5">
          <span className="text-xs text-rose-300">
            {snapshot.placementProblem}
          </span>
        </Panel>
      )}

      {/* Minimap. Mounted by the game loop into this slot, because it is a
          canvas the renderer owns rather than something React should redraw. */}
      <Panel className="absolute bottom-4 right-4 p-1.5">
        <div id="minimap-slot" className="pointer-events-auto" />
      </Panel>

      {/* Under-attack banner. Clicking it jumps the camera to the fighting,
          which is the thing a player wants the instant they see the warning. */}
      {snapshot.underAttackFor !== null && snapshot.underAttackFor < 6 && (
        <button
          type="button"
          onClick={() => getHudActions().jumpToAlert()}
          className="pointer-events-auto absolute left-1/2 top-4 -translate-x-1/2 cursor-pointer rounded-md border border-rose-500/50 bg-rose-950/80 px-4 py-2 backdrop-blur-sm transition-colors hover:bg-rose-900/80"
        >
          <span className="flex items-center gap-2 text-sm font-medium text-rose-200">
            <span className="size-2 animate-pulse rounded-full bg-rose-400" />
            Under attack
            <span className="text-xs font-normal text-rose-300/70">
              click to view
            </span>
          </span>
        </button>
      )}

      {snapshot.selectedCount > 0 && (
        <Panel className="absolute bottom-20 left-1/2 -translate-x-1/2 px-4 py-2">
          <span className="font-mono text-xs tabular-nums text-emerald-300">
            {snapshot.selectedCount} selected
          </span>
          {snapshot.selectedTanks > 0 && (
            <span className="ml-3 font-mono text-[11px] text-slate-400">
              press <span className="text-slate-200">A</span> then click to
              attack-move
            </span>
          )}
        </Panel>
      )}

      {/* Centred, not bottom-left.
          
          The left column is now full height and scrollable, so anything else
          anchored to bottom-left sits on top of it. Centre is the only edge
          that stays clear of the stats column, the minimap and the force
          readout. */}
      <Panel className="absolute bottom-4 left-1/2 max-w-[46rem] -translate-x-1/2 space-y-1 px-3 py-2 font-mono text-[11px] text-slate-400">
        <div>
          <span className="text-slate-300">drag</span> select
          <span className="mx-2 text-slate-600">|</span>
          {/* Tracks the active scheme. This read "right click" regardless,
              which was simply false once left-click became the default. */}
          <span className="text-slate-300">
            {snapshot.controlScheme === 'classic' ? 'left click' : 'right click'}
          </span>{' '}
          move, mine, or attack
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">A</span> attack-move
        </div>
        <div>
          <span className="text-slate-300">WASD</span> pan
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">Q/E</span> rotate
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">wheel</span> zoom
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">X</span> stop
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">ctrl+1-9</span> set group
          <span className="mx-2 text-slate-600">|</span>
          <span className="text-slate-300">shift+1-9</span> add group
        </div>
      </Panel>

      <Outcome />
    </div>
  );
};
