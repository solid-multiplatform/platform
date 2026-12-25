# useFocusManager

`useFocusManager` listens for key events, maps them to names such as `Left`
and `Enter`, and sends them along the focus path. Call it once, at the top of
your app. `startApp` already calls it for you with `options.keyMap`; call it
yourself only when you render with `createRenderer` directly.

```tsx
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';

const App = () => {
  // Defaults apply. What you pass is merged over them.
  useFocusManager({
    Back: [461, 'GoBack', 'Backspace'],
    Enter: ['Enter', 13],
  });

  return <view autofocus />;
};
```

The same functions are exported from
`@solid-multiplatform/platform/primitives`.

## Key map

You pass `{ EventName: key or keys }`. A key is a `KeyboardEvent.key` string or
a numeric `keyCode`. These are the defaults:

```js
const defaults = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Enter: 'Enter',
  ' ': 'Space',
  Tab: 'Tab',
  Backspace: 'Back', // on a remote; on a keyboard it is not mapped
  Escape: 'Escape',
};
```

`Last` has no default key.

No numeric key codes are mapped by default. A device that reports keys by
code, or reports a different `key` on key-down and key-up, needs them added.

Only `Left`, `Right`, `Up`, `Down`, `Enter` and `Last` have typed handler props
(`onLeft`, `onLeftRelease`, `onCaptureLeft`, …). Handlers for any other name,
including `Back`, `Space`, `Tab` and `Escape`, work at runtime but are not
checked by the compiler. Annotate the handler yourself:

```tsx
import type { KeyHandler } from '@solid-multiplatform/platform';

const onBack: KeyHandler = () => {
  console.log('back');
  return true;
};

export const Page = () => <view onBack={onBack} autofocus />;
```

## Event target

By default the focus manager listens on `document`. A host without a document
passes its own target as the second argument. The target needs
`addEventListener` and `removeEventListener` for `keydown` and `keyup`
(`KeyEventTarget`). Its events need `key`, `keyCode` and `repeat`
(`KeyEventLike`).

```ts
import {
  useFocusManager,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/focusManager';

declare const keyBridge: KeyEventTarget;

useFocusManager(undefined, keyBridge);
```

## Default actions

The third argument is called with a key that nothing on the focus path took,
as `(event, mappedName, up)`, for the key-down and the key-up. It returns
whether it acted, which counts as handled. `startApp` passes these:

- **Tab** and **Shift+Tab** move focus to the next or previous stop in tree
  order, around at the ends, also on a host without a pointer. A stop is an
  element a click could focus: it has `onEnter`, `onFocus` or a `$focus` style
  and is not `ariaDisabled`, hidden or `skipFocus`. An open dialog keeps Tab
  inside. A [`FocusGroup`](/primitives/forms-and-states.md) sets its own order,
  and an `onTab` that returns `true` takes the key.
- **Space** pressed and released on a button, checkbox, radio or switch presses
  Enter on it, once. An element with `onEnter` and no `role` is a button.

With Ctrl, Alt or Meta held, neither does anything: Alt+Tab and Cmd+Space are
the system's, and Ctrl+Tab may be a shortcut of yours.

Escape has none. It travels the focus path, where an open dialog, menu or
sheet closes on it, and an Escape nothing takes does nothing. Only a Back key
goes back: a remote's Back, the keyboard's own Back key, the mouse's back
button on the desktop, and Escape on a host that declares no keyboard.

## Focus path

`focusPath` is a signal with the elements that have focus, from the focused
leaf up to the root. When the active element changes:

- Elements entering the path get the `$focus` state and `onFocus` is called.
- Elements leaving the path lose the state and `onBlur` is called.
- `onFocusChanged(hasFocus, …)` is called on both.

```tsx
import { createSignal } from 'solid-js';

export const Card = () => {
  const [focused, setFocused] = createSignal(false);
  return <view onFocusChanged={setFocused} alpha={focused() ? 1 : 0.6} />;
};
```

## How a key press travels

1. The key map turns the event's `key`, or else its `keyCode`, into an event
   name. `ArrowLeft` becomes `Left`.
2. Capture phase, root to focused leaf: each element is checked for
   `onCapture<Name>`, then `onCaptureKey`.
3. Bubble phase, focused leaf to root: each element is checked for
   `on<Name>`, then `onKeyPress`, before moving to its parent.

A handler stops the press by returning `true`. Any other return value lets it
continue.

```ts
type KeyHandler = (
  this: ElementNode,
  e: KeyboardEvent,
  target: ElementNode,
  handlerElm: ElementNode,
  mappedEvent?: string,
) => boolean | void;
```

A key with no mapping still travels, but only `onCaptureKey` and `onKeyPress`
hear it.

## Key release

On key-up the same walk runs with `onCapture<Name>Release`, then
`onCaptureKeyRelease`, then `on<Name>Release`. `onKeyPress` is not called for a
release.

For press-and-hold, see [useHold](/primitives/useHold.md).

## Held keys

One press is one action, on every host. While a key is held the device sends
auto-repeat key-downs (`repeat` is `true`); the focus manager decides which
reach handlers:

- A repeat of a mapped key whose name is in `Config.repeatingKeys` (default
  `Up`, `Down`, `Left`, `Right`, `Tab`) travels like a press. Lists keep moving
  while an arrow is held.
- A repeat of any other mapped key (`Enter`, `Back`, `Space`, `Escape`, a
  media key) is consumed: no handler hears it, and it counts as handled for
  `Config.preventDefaultOnHandledKeys`. Holding OK presses a button once, and
  holding Back goes back once.
- A repeat of an unmapped key (`PageDown`, a letter) travels.
- A repeat of one of those keys that arrives less than 16 ms after the last key-down
  of that key that reached handlers (the press or a repeat) is dropped: a
  stalled thread replays the press and its queued repeats in one frame, and
  each would move focus again.

`isKeyHeld(event)` says whether the key of a press is still down: no key-up
has arrived, and either an auto-repeat has arrived (consumed ones count) or
`Config.keyUpReliable` is `true`. `isKeyHeld(event, true)` asks for an
auto-repeat. `useHold` uses it.

```ts
import { isKeyHeld } from '@solid-multiplatform/platform/primitives';

export function heldPastThreshold(event: KeyboardEvent): boolean {
  return isKeyHeld(event);
}
```

## Throttling

`Config.throttleInput` sets the minimum time in milliseconds between two key
presses for the whole app. The `throttleInput` prop does the same for one
element. Releases are never dropped.

```tsx
import { Config } from '@solid-multiplatform/platform';
import { Row } from '@solid-multiplatform/platform/primitives';

Config.throttleInput = 200;

export const Rail = () => <Row throttleInput={500} />;
```

## Options on Config

- `Config.preventDefaultOnHandledKeys` (default `false`): call
  `preventDefault()` on every key event the app consumed. A host uses this to
  learn which presses the app handled.
- `Config.inferKeyRepeat` (milliseconds, off by default): mark a key-down as a
  repeat when the same key sent a key-down less than this long ago with no
  key-up in between. Use it on devices that never set `repeat`.
- `Config.repeatingKeys` (default `['Up', 'Down', 'Left', 'Right', 'Tab']`):
  the mapped names whose repeats reach handlers. See Held keys.
- `Config.keyUpReliable` (default `true`): whether every key-down gets its
  key-up. The webOS host sets it to `false`, since LG's OK button can drop its
  key-up; a key then counts as held only once it repeats.
- `Config.keyDebug` (default `false`): log key handling in development builds.
- `Config.focusHistoryDebug` (default `0`): in development builds, record
  focus changes and print the last _n_ with `console.table` after each change.

`printFocusHistory(n)` prints the last _n_ recorded focus changes.
`getFocusHistory()` returns the recorded entries, at most 50. Both do nothing
useful in production builds, where nothing is recorded.
