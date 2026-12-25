# Form controls and screen states

The components below are exported by `@solid-multiplatform/platform/primitives`. Use `TextField` and `SearchField` from `@solid-multiplatform/platform/app` when a field should open the host's editor for text entry, autofill or the software keyboard. [Text entry](/app-api.md#textfield-and-searchfield)

## Choices and dates

`Checkbox` reads its value from `checked` and sends the next value to `onChange`. A `Radio` row takes `selected` and `onSelect`. Use `RadioGroup` for mutually exclusive options. The group takes the current `value`, an array of labelled options, and an `onChange` callback. Each row's whole hit area is interactive: a tap focuses the row and toggles or selects it once, as Enter does. Focus is drawn as a ring only when the host shows focus, so a phone draws none after a tap.

```tsx
import { createSignal } from 'solid-js';
import { Checkbox, RadioGroup } from '@solid-multiplatform/platform/primitives';

function PlaybackPreferences() {
  const [captions, setCaptions] = createSignal(true);
  const [quality, setQuality] = createSignal('auto');
  return (
    <view width={320} height={240}>
      <Checkbox label="Captions" checked={captions} onChange={setCaptions} />
      <RadioGroup
        y={64}
        width={300}
        value={quality}
        options={[
          { value: 'auto', label: 'Automatic quality' },
          { value: 'low', label: 'Use less data' },
        ]}
        onChange={setQuality}
      />
    </view>
  );
}
```

`DatePicker` opens as a modal. Pass `visible`, a starting `value`, and `onChange(date)` to receive the committed selection. Use `onRequestClose` to withdraw it. `min` and `max` bound the selectable days, and `withTime` adds hour and minute controls. Arrow keys move through the calendar. Enter or a tap selects a day, and Done commits the working value. Its type and touch targets are the UI family's, and it fits the safe room without scaling; see [Where overlays are placed](/primitives/overlays.md#where-overlays-are-placed).

## Keep fields reachable

- `FocusGroup` takes element refs in `items`, in Tab order. An accessor can omit hidden or unmounted fields. Traversal wraps by default. Set `wrap={false}` to stop at the ends: Tab on the last field then stays there. A `TextField` with `returnKey="next"` inside it moves to the next item on submit and, when that is a field, starts editing it.
- A `Screen` keeps the focused field above the software keyboard: it moves up with the keyboard, in one animation with the keyboard's own timing, just far enough to show the field 16 units above it, and back when the keyboard goes down. A tap on the screen's empty space or `dismissKeyboard()` puts the keyboard down. See [Insets, the keyboard and safe areas](/essentials/insets.md#the-keyboard).
- `SafeArea` insets the edges in `edges` (all four by default) that no container above has applied: inside a `Screen`, which applies the safe area already, it adds nothing, and inside a `Screen` with `safeAreaEdges={['top']}` a `SafeArea` applies the other three. In padding mode its background reaches the window edges and an inner box holds the children. In margin mode the whole box sits inside the safe area.
- `KeyboardAvoidingView` supports `behavior="padding"` (the default), `"height"` and `"position"`: keep the frame and end the children's box at the keyboard, shrink the frame, or move the children up. Each makes room only for the part of the view the keyboard covers, so a view that ends above the keyboard does not change; `keyboardVerticalOffset` adds space between the content and the keyboard. `position` moves with the keyboard's animation; `padding` and `height` resize once, as the keyboard starts to move. A `Screen` already keeps the focused element above the keyboard, so a `KeyboardAvoidingView` inside one does nothing; use it outside a `Screen` or in one with `avoidKeyboard={false}`.
- `GestureAlternatives` draws visible actions for interactions such as a swipe. Each action supplies an `id`, a human-readable `label` and a `run` callback. The buttons are a column (or, with `direction="row"`, a row): the arrows move between them, and the same action can be reached with a remote, a keyboard or a tap.

## Loading, empty and error states

`ListState` renders a title and message for `status="loading"`, `"empty"` or `"error"`. Pass `actionLabel` and `onAction` to offer a recovery action, and render the actual list when items are ready. Its loading label can remain on an idle scene without scheduling frames.

`AppErrorBoundary` places a Solid error boundary around a subtree. It reports the error to the installed crash service and shows a retry action that resets the boundary. Its `onError(error, reset)` callback can record additional application context.

`createInfiniteItems(fetchPage)` returns `[items, controls]`. The fetcher receives a page number starting at zero and returns a promise for an array. Read `items()` for the accumulated results. Call `controls.setPage(p => p + 1)` when the user reaches the end of the rendered list and `controls.end()` is false. An empty page sets the end flag. Use `setItems`, `setPage` and `setEnd` when starting a different query.
