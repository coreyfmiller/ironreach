import { RESOURCE_NODE, type Placeable } from '@sim/constants';
import { checkPlacement, type PlacementError } from '@sim/structures';
import { issueCommand } from '@sim/commands';
import { resourceNodes } from '@sim/queries';
import {
  isCommandable,
  isTargetable,
  type EntityId,
  type PlayerId,
  type World,
} from '@sim/types';
import { distance } from '@sim/vec2';

import type { Picker } from '@render/picking';

/**
 * Mouse and keyboard to commands.
 *
 * Selection lives here rather than in the simulation, because who you have
 * highlighted is a property of a person looking at a screen, not of the game
 * world. Two players watching the same replay select different things. Orders
 * are the opposite: they are world-changing, so they go through the command
 * queue and nothing here touches an entity directly.
 */

/** Pixels of movement before a click becomes a marquee drag. */
const DRAG_THRESHOLD = 5;

/** Extra slack around an ore node, so clicking near it still means "mine it". */
const NODE_CLICK_SLACK = 4;

/**
 * Which button gives orders.
 *
 * `classic` is the Command & Conquer scheme: left-click an enemy to attack it,
 * left-click the ground to move, left-click your own unit to select it instead.
 * `modern` is the StarCraft scheme, where left selects and right commands.
 *
 * Both exist because C&C Remastered ships both, which is good evidence that
 * players genuinely disagree rather than one being correct. Classic is the
 * default here because it is what this game's reference points at.
 *
 * In classic mode right-click still clears the selection, as it does in C&C.
 */
export type ControlScheme = 'classic' | 'modern';

export interface Controls {
  readonly selected: ReadonlySet<EntityId>;
  /** Which button issues orders. */
  scheme: ControlScheme;
  toggleScheme: () => ControlScheme;
  /** Called by the game loop so picking matches the interpolated frame. */
  setFrameAlpha: (alpha: number) => void;
  /** Enter structure placement mode. Pass null to cancel. */
  beginPlacement: (what: Placeable | null) => void;
  /** Called each frame so the ghost can follow the cursor. */
  updatePlacement: () => void;
  dispose: () => void;
}

export interface ControlsOptions {
  domElement: HTMLElement;
  overlay: HTMLElement;
  world: World;
  picker: Picker;
  localPlayer: PlayerId;
  /** `hostile` marks an attack order, so the confirmation can be coloured. */
  onOrderIssued: (x: number, z: number, hostile?: boolean) => void;
  onSelectionChanged: (selected: ReadonlySet<EntityId>) => void;
  /** Ghost position and verdict, or null when not placing. */
  onPlacementChanged: (
    ghost: { what: Placeable; x: number; z: number } | null,
    error: PlacementError,
  ) => void;
  /** Defaults to `classic`: left-click gives orders, as in Command & Conquer. */
  scheme?: ControlScheme;
}

export const createControls = ({
  domElement,
  overlay,
  world,
  picker,
  localPlayer,
  onOrderIssued,
  onSelectionChanged,
  onPlacementChanged,
  scheme: initialScheme = 'classic',
}: ControlsOptions): Controls => {
  const selected = new Set<EntityId>();
  const groups = new Map<number, EntityId[]>();
  let scheme: ControlScheme = initialScheme;
  let alpha = 0;
  let attackMovePending = false;
  let placing: Placeable | null = null;
  let cursorX = 0;
  let cursorY = 0;

  const setCursor = (value: string): void => {
    domElement.style.cursor = value;
  };

  const setPlacement = (what: Placeable | null): void => {
    placing = what;
    setCursor(what === null ? 'default' : 'copy');
    if (what === null) onPlacementChanged(null, 'ok');
  };

  const marquee = document.createElement('div');
  marquee.style.cssText = [
    'position:fixed',
    'border:1px solid rgba(123,245,156,0.9)',
    'background:rgba(123,245,156,0.12)',
    'pointer-events:none',
    'display:none',
    'z-index:10',
  ].join(';');
  overlay.appendChild(marquee);

  let dragging = false;
  let startX = 0;
  let startY = 0;

  const publish = (): void => {
    onSelectionChanged(selected);
  };

  const replaceSelection = (ids: readonly EntityId[], additive: boolean): void => {
    if (!additive) selected.clear();
    for (const id of ids) selected.add(id);
    publish();
  };

  /** Drop units that have died or been removed since they were selected. */
  const pruneSelection = (): void => {
    let changed = false;
    for (const id of selected) {
      const entity = world.entities.get(id);
      if (entity === undefined || !isCommandable(entity)) {
        selected.delete(id);
        changed = true;
      }
    }
    if (changed) publish();
  };

  // ------------------------------------------------------------- selecting

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    // Placement swallows the click entirely, so laying a building never also
    // starts a box-select behind it.
    if (placing !== null) return;
    dragging = true;
    startX = event.clientX;
    startY = event.clientY;
  };

  const onPointerMove = (event: PointerEvent): void => {
    cursorX = event.clientX;
    cursorY = event.clientY;
    if (!dragging) return;
    const dx = Math.abs(event.clientX - startX);
    const dy = Math.abs(event.clientY - startY);
    if (dx < DRAG_THRESHOLD && dy < DRAG_THRESHOLD) return;

    marquee.style.display = 'block';
    marquee.style.left = `${Math.min(startX, event.clientX)}px`;
    marquee.style.top = `${Math.min(startY, event.clientY)}px`;
    marquee.style.width = `${dx}px`;
    marquee.style.height = `${dy}px`;
  };

  const onPointerUp = (event: PointerEvent): void => {
    // --- placing a building -------------------------------------------
    if (placing !== null && event.button === 0) {
      const ground = picker.groundAt(event.clientX, event.clientY);
      if (ground !== null) {
        const verdict = checkPlacement(world, localPlayer, placing, ground);
        if (verdict === 'ok') {
          issueCommand(world, {
            kind: 'build',
            owner: localPlayer,
            what: placing,
            x: ground.x,
            z: ground.z,
          });
          onOrderIssued(ground.x, ground.z);
          // Shift keeps the tool armed, for laying a line of turrets.
          if (!event.shiftKey) setPlacement(null);
        }
      }
      return;
    }

    if (event.button !== 0 || !dragging) return;
    dragging = false;
    marquee.style.display = 'none';

    const additive = event.shiftKey;
    const dx = Math.abs(event.clientX - startX);
    const dy = Math.abs(event.clientY - startY);

    // Attack-move: press A, then click where the army should advance to. The
    // StarCraft convention, and the right one. A plain move walks a column past
    // an enemy without firing, which is never what anyone meant, but binding
    // right-click to attack-move would remove the ability to retreat.
    if (attackMovePending) {
      attackMovePending = false;
      setCursor('default');
      const ground = picker.groundAt(event.clientX, event.clientY);
      if (ground !== null && selected.size > 0) {
        issueCommand(world, {
          kind: 'attackMove',
          unitIds: [...selected].sort((a, b) => a - b),
          x: ground.x,
          z: ground.z,
          queue: event.shiftKey,
        });
        onOrderIssued(ground.x, ground.z, true);
      }
      return;
    }

    if (dx < DRAG_THRESHOLD && dy < DRAG_THRESHOLD) {
      // Only ever resolve to something that can take an order.
      //
      // This used to accept any owned entity, so clicking near a factory
      // selected the factory — owned, but not commandable — which wiped the
      // player's actual selection and was then silently dropped by the pruner
      // half a second later. Newly built vehicles park at the factory, so it
      // fired precisely when a player went to collect them.
      const own = picker.unitAt(event.clientX, event.clientY, (id) => {
        const entity = world.entities.get(id);
        return (
          entity !== undefined &&
          isCommandable(entity) &&
          entity.owner === localPlayer
        );
      });

      if (own !== null) {
        replaceSelection([own], additive);
        return;
      }

      // Nothing of ours under the cursor. In classic mode this is where an
      // order goes: at an enemy, at ore, or at open ground.
      if (scheme === 'classic' && issueOrderAt(event.clientX, event.clientY, additive)) {
        return;
      }

      // A click on our own building is not a selection and not an order. Hold
      // the selection rather than clearing it, so clipping the factory while
      // grabbing the units beside it costs nothing.
      const anything = picker.targetAt(event.clientX, event.clientY);
      if (anything !== null) {
        const entity = world.entities.get(anything);
        if (entity !== undefined && entity.owner === localPlayer) return;
      }

      // Empty ground clears, unless the player is adding to a group.
      if (!additive) replaceSelection([], false);
      return;
    }

    const ids = picker.unitsInRect(
      world,
      {
        left: Math.min(startX, event.clientX),
        top: Math.min(startY, event.clientY),
        right: Math.max(startX, event.clientX),
        bottom: Math.max(startY, event.clientY),
      },
      localPlayer,
      alpha,
    );
    replaceSelection(ids, additive);
  };

  /** Double-click selects every owned unit currently on screen. */
  const onDoubleClick = (event: MouseEvent): void => {
    const bounds = domElement.getBoundingClientRect();
    const ids = picker.unitsInRect(
      world,
      {
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
      },
      localPlayer,
      alpha,
    );
    replaceSelection(ids, event.shiftKey);
  };

  // -------------------------------------------------------------- ordering

  /**
   * Issue whatever order the thing under the cursor implies.
   *
   * Shared by both control schemes, so left-click in classic mode and
   * right-click in modern mode cannot drift apart in what they understand.
   * Returns false when the click meant nothing, which lets the caller fall
   * through to selection.
   */
  const issueOrderAt = (
    clientX: number,
    clientY: number,
    queue: boolean,
  ): boolean => {
    if (selected.size === 0) return false;
    const unitIds = [...selected].sort((a, b) => a - b);

    // Something hostile is an attack order. Checked first, because a player
    // aiming at an enemy tank means that tank and not the dirt under it. Uses
    // `targetAt` rather than `unitAt`: attacking the enemy base means clicking
    // buildings, which are deliberately not selectable.
    const hitId = picker.targetAt(clientX, clientY);
    if (hitId !== null) {
      const hit = world.entities.get(hitId);
      if (hit !== undefined && isTargetable(hit) && hit.owner !== localPlayer) {
        issueCommand(world, { kind: 'attack', unitIds, targetId: hit.id, queue });
        onOrderIssued(hit.pos.x, hit.pos.z, true);
        return true;
      }
    }

    const ground = picker.groundAt(clientX, clientY);
    if (ground === null) return false;

    // Clicking on or near ore means "mine that", not "stand there". Forgiving
    // by design: the ore is the thing the player is aiming at, not a coordinate.
    const node = resourceNodes(world)
      .filter((candidate) => candidate.remaining > 0)
      .find(
        (candidate) =>
          distance(ground, candidate.pos) <=
          RESOURCE_NODE.radius + NODE_CLICK_SLACK,
      );

    if (node !== undefined) {
      issueCommand(world, { kind: 'harvest', unitIds, nodeId: node.id, queue });
      onOrderIssued(node.pos.x, node.pos.z);
      return true;
    }

    issueCommand(world, {
      kind: 'move',
      unitIds,
      x: ground.x,
      z: ground.z,
      queue,
    });
    onOrderIssued(ground.x, ground.z);
    return true;
  };

  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();

    // Right-click cancels placement, which is where every player's hand goes
    // first to back out of a mode.
    if (placing !== null) {
      setPlacement(null);
      return;
    }
    if (attackMovePending) {
      attackMovePending = false;
      setCursor('default');
      return;
    }

    // Classic: right-click clears the selection, as in C&C. Modern: it orders.
    if (scheme === 'classic') {
      replaceSelection([], false);
      return;
    }
    issueOrderAt(event.clientX, event.clientY, event.shiftKey);
  };

  // -------------------------------------------------------------- keyboard

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape') {
      attackMovePending = false;
      if (placing !== null) {
        setPlacement(null);
        return;
      }
      setCursor('default');
      replaceSelection([], false);
      return;
    }

    if (event.code === 'KeyA' && !event.ctrlKey && selected.size > 0) {
      attackMovePending = true;
      setCursor('crosshair');
      event.preventDefault();
      return;
    }

    // Stop is X, not the conventional S.
    //
    // S is what StarCraft and C&C use, but those games move the camera with
    // arrows and edge scroll. This camera rotates, which makes WASD plus QE the
    // right binding for it, and that claims S. Two handlers both acting on one
    // key would stop the squad and pan the camera at the same time, so the
    // less-used function moves rather than fighting over it.
    if (event.code === 'KeyX' && !event.ctrlKey) {
      if (selected.size === 0) return;
      issueCommand(world, {
        kind: 'stop',
        unitIds: [...selected].sort((a, b) => a - b),
      });
      event.preventDefault();
      return;
    }

    const digit = /^Digit([1-9])$/.exec(event.code);
    if (digit !== null) {
      const slot = Number(digit[1]);

      if (event.ctrlKey) {
        // Ctrl assigns the current selection to the slot, replacing it.
        groups.set(slot, [...selected].sort((a, b) => a - b));
        event.preventDefault();
        return;
      }

      const group = groups.get(slot);
      if (group !== undefined) {
        // Drop anything that has died since the group was set.
        //
        // Groups were never pruned, so recalling one after losses re-added dead
        // ids to the selection, which the pruner then stripped a moment later.
        // A group therefore decayed invisibly and the count on screen jumped
        // around for no reason the player could see.
        const alive = group.filter((id) => {
          const entity = world.entities.get(id);
          return entity !== undefined && isCommandable(entity);
        });
        if (alive.length !== group.length) groups.set(slot, alive);

        // Shift adds the group to what is already selected, which is the only
        // way to command two groups as one force. Without it a player could
        // keep nine groups and drive exactly one of them at a time.
        replaceSelection(alive, event.shiftKey);
      }
      event.preventDefault();
      return;
    }

    // Add the current selection to a group without disturbing what is in it.
    // Shift+Ctrl+digit in most RTS; here Alt+digit, because the browser claims
    // several Ctrl+Shift combinations for its own shortcuts.
    const altDigit = /^Numpad([1-9])$/.exec(event.code);
    if (altDigit !== null || (event.altKey && digit !== null)) {
      const slot = Number(altDigit?.[1] ?? digit?.[1]);
      const existing = groups.get(slot) ?? [];
      const merged = new Set(existing);
      for (const id of selected) merged.add(id);
      groups.set(slot, [...merged].sort((a, b) => a - b));
      event.preventDefault();
    }
  };

  domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('dblclick', onDoubleClick);
  domElement.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);

  const pruneTimer = window.setInterval(pruneSelection, 500);

  const dispose = (): void => {
    domElement.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    domElement.removeEventListener('dblclick', onDoubleClick);
    domElement.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown);
    window.clearInterval(pruneTimer);
    marquee.remove();
    selected.clear();
  };

  return {
    selected,
    get scheme() {
      return scheme;
    },
    set scheme(next: ControlScheme) {
      scheme = next;
    },
    toggleScheme: () => {
      scheme = scheme === 'classic' ? 'modern' : 'classic';
      return scheme;
    },
    setFrameAlpha: (next: number) => {
      alpha = next;
    },
    beginPlacement: setPlacement,
    updatePlacement: () => {
      if (placing === null) return;
      const ground = picker.groundAt(cursorX, cursorY);
      if (ground === null) {
        onPlacementChanged(null, 'impassable');
        return;
      }
      onPlacementChanged(
        { what: placing, x: ground.x, z: ground.z },
        checkPlacement(world, localPlayer, placing, ground),
      );
    },
    dispose,
  };
};
