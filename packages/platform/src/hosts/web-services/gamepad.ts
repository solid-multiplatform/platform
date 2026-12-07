import type {
  GamepadSnapshot,
  GamepadEventHandlers,
} from '../../sdk/gamepad.js';

const gamepads = (): readonly Gamepad[] => {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
  return Array.from(navigator.getGamepads()).filter(
    (pad): pad is Gamepad => pad !== null,
  );
};

/**
 * Snapshot every connected gamepad. Call this from the app's own input loop or
 * an event handler; it does not start a frame timer, so TV scenes stay idle.
 */
export function readGamepads(): GamepadSnapshot[] {
  return gamepads().map((pad) => ({
    index: pad.index,
    id: pad.id,
    mapping: pad.mapping,
    axes: [...pad.axes],
    buttons: pad.buttons.map((button) => ({
      pressed: button.pressed,
      value: button.value,
    })),
  }));
}

/**
 * Subscribe to gamepad connect/disconnect. Pair with `readGamepads` and
 * `gamepadEdges` inside the existing input loop; no polling is scheduled here.
 */
export function bindGamepadEvents(
  handlers: GamepadEventHandlers,
  target: EventTarget | undefined = typeof window === 'undefined'
    ? undefined
    : window,
): () => void {
  const connect = (event: Event) => {
    const pad = (event as GamepadEvent).gamepad;
    if (!pad) return;
    handlers.onConnect?.({
      index: pad.index,
      id: pad.id,
      mapping: pad.mapping,
      axes: [...pad.axes],
      buttons: pad.buttons.map((button) => ({
        pressed: button.pressed,
        value: button.value,
      })),
    });
  };
  const disconnect = (event: Event) => {
    const pad = (event as GamepadEvent).gamepad;
    if (!pad) return;
    handlers.onDisconnect?.({
      index: pad.index,
      id: pad.id,
      mapping: pad.mapping,
      axes: [],
      buttons: [],
    });
  };
  target?.addEventListener('gamepadconnected', connect);
  target?.addEventListener('gamepaddisconnected', disconnect);
  return () => {
    target?.removeEventListener('gamepadconnected', connect);
    target?.removeEventListener('gamepaddisconnected', disconnect);
  };
}
