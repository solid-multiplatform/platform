export interface GamepadButtonState {
  pressed: boolean;
  value: number;
}

export interface GamepadSnapshot {
  index: number;
  id: string;
  mapping: string;
  axes: number[];
  buttons: readonly GamepadButtonState[];
}

export interface GamepadEdges {
  /** Button indexes that went down since the previous snapshot. */
  pressed: number[];
  /** Button indexes that went up since the previous snapshot. */
  released: number[];
}

/** Button transitions between two snapshots for event-style handling. */
export function gamepadEdges(
  previous: GamepadSnapshot | undefined,
  next: GamepadSnapshot,
): GamepadEdges {
  const pressed: number[] = [];
  const released: number[] = [];
  next.buttons.forEach((button, index) => {
    const was = previous?.buttons[index]?.pressed ?? false;
    if (button.pressed && !was) pressed.push(index);
    if (!button.pressed && was) released.push(index);
  });
  return { pressed, released };
}

export interface GamepadEventHandlers {
  onConnect?(gamepad: GamepadSnapshot): void;
  onDisconnect?(gamepad: GamepadSnapshot): void;
}

export {
  bindGamepadEvents,
  readGamepads,
} from '../hosts/web-services/gamepad.js';
