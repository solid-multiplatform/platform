# The app API

Everything an app is written with comes from one import: `@solid-multiplatform/platform/app`. It only re-exports, so a name you do not import costs nothing in the bundle. The fine-grained subpaths (`/primitives`, `/theme`, `/services` and the rest) stay available.

An app is a component, default-exported from `src/app.tsx`. There is no `mount` function, and no host, plugin or font parameter: the CLI generates each target's entry around the component.

```tsx
import { Button, Screen, Text } from '@solid-multiplatform/platform/app';

export default function App() {
  return (
    <Screen>
      <Text size="title">Hello</Text>
      <Button onPress={() => console.log('pressed')}>Press me</Button>
    </Screen>
  );
}
```

## Settings

Fonts, the design size and the theme come from the `app` section of `solid-platform.config.json`:

```json
{
  "name": "living-room",
  "targets": ["web", "tizen", "roku"],
  "app": {
    "fonts": [
      {
        "family": "Lato",
        "atlas": "Lato-Regular.msdf",
        "file": "Lato-Regular.ttf"
      }
    ],
    "designSize": { "width": 1920, "height": 1080 },
    "theme": "dark"
  }
}
```

- `fonts`: the fonts to load; the first family is the default. `atlas` names an MSDF atlas in `assets/fonts` without its extension. `file` names a font file in `targets/roku/fonts`, because Roku draws text from font files. When `fonts` is left out, every atlas in `assets/fonts` is loaded (on Roku, every font file in `targets/roku/fonts`), and the family is the file name up to its first hyphen or dot.
- `designSize`: the coordinate space of the app's TV screens. `Screen` scales it to the device on TV targets (`roku`, `tizen`, `webos`, `vizio`, `android-tv`, `apple-tv`). Phones, desktop windows and the web keep the viewport's own units.
- `theme`: `system` (the default) follows the device's light or dark appearance; `light` and `dark` fix it.
- `overscan`: the room kept clear at each edge of a TV picture, which the set may crop. `auto` (the default) is 5% of the screen per edge (96 by 54 at 1920 by 1080) on Roku, Tizen, webOS, Vizio, PS4 and Android TV, and what tvOS measures on Apple TV. A number is that fraction of the screen on every TV, `{ "top", "right", "bottom", "left" }` exact insets in the screen's units, and `0` turns the floor off. Phones, desktop windows and the web ignore it. `Screen`, `SafeArea` and the overlays keep their content inside it (`insets('overscan')`, part of the safe area).

`init` writes `designSize` and `theme`. The CLI rejects an unknown key or a wrong value and names it.

An optional `options` export of `src/app.tsx` overrides the config in code. It also takes what `startApp` takes: `keyMap`, `pointer` and `renderer`.

```tsx
import {
  defineTheme,
  type AppSettings,
} from '@solid-multiplatform/platform/app';

export const options: AppSettings = {
  theme: defineTheme({ colors: { primary: 0xe11d48ff, focus: 0xe11d48ff } }),
  keyMap: { Menu: ['m', 'ContextMenu'] },
};
```

Every target, Roku included, starts the default export through `startApp` on its host. An app written before this API, which exports `mount` (and `App` and `appOptions` for browser targets) and has no default export, keeps building: its entry is generated as before.

## Components

### Screen

The root of a screen. It fills the viewport with the theme's background, keeps its children inside the safe area, lays them out as a column and moves focus between them with up and down. The geometry is computed when the viewport changes, never per frame. The software keyboard does not change it: when the keyboard comes up, the screen moves up with it just enough to keep the focused element in view, in one animation with the keyboard's timing.

- `padding` (default: `layoutMargin()` on the left and right, none at the top and bottom): space between the safe area and the content. A `padding` you give applies to all four edges. `layoutMargin()` is the platform's horizontal margin: on iOS 16 at compact width and 20 wider, on Android, the web and desktop 16 and 24 (Material's window margins), and 0 on a TV, where the overscan floor is the margin.
- `gap` (default `theme.spacing(6)`): space between children.
- `designSize` (default: the config's, on TV targets): lay the children out in this coordinate space and scale it to the viewport.
- `fit` (default `extend`): what to do when the viewport's aspect ratio differs from the design's.
- `safeAreaEdges` (default all four): the safe-area edges the screen keeps its content clear of; children read the others from `useInsets()`.
- `avoidKeyboard` (default `true`): keep the focused element above the software keyboard.
- `dismissKeyboardOnTap` (default: on touch hosts): while the keyboard is up, a tap on the screen's empty space dismisses it.

It also takes the props of `Column`.

With a design size, the scale is the smaller of `viewport width / design width` and `viewport height / design height`:

- `fit="extend"` fills the viewport. The design space grows along the spare axis: a 1920 by 1080 design on a 4:3 screen becomes 1920 by 1440. Lay out with flex and `Spacer` and nothing is cut off.
- `fit="contain"` keeps the design size exactly and centres it. The bars are the theme's background colour.

```tsx
import { Screen, Spacer, Text } from '@solid-multiplatform/platform/app';

export function Player() {
  return (
    <Screen designSize={{ width: 1920, height: 1080 }} fit="contain">
      <Text size="headline">Now playing</Text>
      <Spacer />
      <Text muted>Press Back to leave</Text>
    </Screen>
  );
}
```

A design size suits screens of one shape. A TV layout scaled onto a phone is too small to read: leave the design size to TV targets, as the config does, or give the phone its own file (`app.mobile.tsx`).

### Text

Text in the theme's type scale and colour. `size` is `headline`, `title`, `body` (the default), `label`, or a number; `muted` draws in the secondary colour. It takes the props of `<text>`.

```tsx
<Text size="title">Settings</Text>
<Text muted>Version 1.2.0</Text>
<Text size={18} color={0xffd166ff}>Custom</Text>
```

### Button

A button drawn in the scene. Its width follows its label; its height is one line of the theme's body text plus padding. Enter on a remote or keyboard, a pointer click and a tap all call `onPress`. It shows the theme's focus, hover and pressed colours, and assistive technology reads it as a button named by its label.

```tsx
<Button onPress={() => setCount(count() + 1)}>{`Pressed ${count()} times`}</Button>
<Button onPress={save} disabled={!dirty()}>Save</Button>
```

The label is text. A disabled button is dimmed, skipped by focus and not activated.

### List

One focusable item per entry: arrow keys move focus, the list scrolls to keep the focused item in view, and `onSelect` receives the item that was activated by Enter, a click or a tap. `direction` is `column` (the default) or `row`. It takes the props of `Column` and `Row`.

```tsx
import { Button, List, Screen } from '@solid-multiplatform/platform/app';

export function Channels(props: {
  names: string[];
  onOpen: (name: string) => void;
}) {
  return (
    <Screen>
      <List direction="row" each={props.names} onSelect={props.onOpen}>
        {(name) => <Button>{name}</Button>}
      </List>
    </Screen>
  );
}
```

For thousands of items use `VirtualRow`, `VirtualColumn` or `VirtualGrid`: see [VirtualRow and VirtualColumn](/primitives/virtual.md).

### TextField and SearchField

A labelled field drawn in the scene. Activate it (OK or Enter, a tap or a click) and the host's own editor takes over: the system keyboard, IME and autofill; every change calls `onChange`. Focus alone does not start editing, so moving across a form with the D-pad, autofocus and a focus restored after a dialog or Back raise no keyboard (on Roku each would open the keyboard dialog). The exception is a keyboard host (desktop, web, a phone with a hardware keyboard): when a key such as Tab moves focus onto a field, the field edits, as an `<input>` does. Editing ends when the host's editor ends it (Done, Back, Escape), when scene focus leaves the field, or when the field is disabled. A tap on a field that is editing focuses its editor again, so a keyboard the system hid (Android's Back) comes back. There is no `Controls` wrapper and no bounds to compute — the host editor comes from the app context. `SearchField` is a `TextField` that asks for the search keyboard and defaults its placeholder to the label.

```tsx
import {
  SearchField,
  TextField,
  createSignal,
} from '@solid-multiplatform/platform/app';

export function SignIn() {
  const [name, setName] = createSignal('');
  const [code, setCode] = createSignal('');
  return (
    <>
      <TextField label="Name" value={name()} onChange={setName} autofocus />
      <TextField label="Password" password value={code()} onChange={setCode} />
      <SearchField label="Search" onSubmit={runSearch} />
    </>
  );
}
```

- `label`: drawn above the field and given to assistive technology.
- `placeholder`: shown muted while the value is empty.
- `value` and `onChange`: controlled value; leave `value` out to let the field keep its own.
- `password`: draws bullets and asks for a password keyboard.
- `numeric`: asks for a numeric keyboard (the host's one-time-code layout).
- `editOnFocus`: start editing whenever the field takes focus, however it got it: for a search screen that wants the keyboard at once.
- `width`: defaults to the width of the theme's other controls, a `Select`'s: the UI family's `metrics.menuWidth` (280 on Android and the desktop, 250 on iOS, 420 on a TV, larger with the OS text size), never wider than the window's safe width less a `gutter` on each side. The field does not grow with its value.
- `height`: at least the label's line, the value's line and the padding; a smaller one is raised to that.
- `autocapitalize` (`none`, `sentences`, `words`, `characters`) and `autocorrect`: an email, username, password, one-time-code or number field is neither capitalised nor corrected unless these say so; other fields take the platform's default.
- `returnKey`: what the keyboard's Return key says (`done`, `next`, `go`, `search`, `send`; `search` for a `SearchField`). With `next`, submitting moves to the next field of the enclosing `FocusGroup` and starts editing it, keeping the phone keyboard up; give the fields a `ref` and list them in the group's `items`.
- `blurOnSubmit`: Return ends the edit, on every host. Left unset, a browser field keeps editing, and a native single-line field closes its keyboard on Done.
- `maxLength`: the most characters the field takes.
- `multiline`, `autofocus`, `disabled`, `onSubmit`, `purpose` and `ref` are also taken.

The field never draws outside its box. The label is one line that ends in `…` when it is too long. The value (and a password's bullets) is one line clipped to the field's content box; while it is wider than the box its end stays in view, as a platform field keeps the caret in view, and a placeholder shows its start. A host editor that draws over the scene (the web input, the phone's native field) is placed on that value line, wherever the field is drawn (scaled ancestors included), and is told which part of it clipping ancestors leave visible. While it edits the field hides only its own value text; the label stays.

On a host without an editor the field still draws its label, placeholder and value; pressing Enter does nothing. The host editor is the `text` of `HostContext`, so a web build shows a real input and Roku opens its native keyboard dialog.

The web input takes the field's font size and colour, with no background, border or padding of its own; on a touch screen its text is never below 16 CSS pixels, so iOS Safari does not zoom the page. On a browser TV it is placed on the scaled, centred stage. A remote can always leave it: Up and Down (in a single-line field) and Tab end the edit and move focus on; Back, Escape and the TV keyboard's Done and Cancel end the edit and do nothing else. Text keys, modifiers, Left, Right, Home, End, Backspace, Delete, Enter and anything the IME is composing stay in the input (an Enter that commits a composition does not submit); other keys (media keys, function keys) reach the scene while the edit goes on.

On the desktop the host draws the field it edits inside the field's own value line: it scrolls, clips and hides with the field, sits under a dialog drawn over it, and nothing follows it frame by frame. It takes the field's type size, line and colour and draws the placeholder while the field is empty. A click places the caret, also the click that starts editing, and a drag selects. Editing follows the system's: Ctrl with Left, Right, Backspace or Delete (Option on macOS) moves or deletes by word, Right going to the next word's start on Windows and to the word's end on Linux and macOS; Cmd with Left or Right (macOS) goes to the line's ends and with Up or Down to the text's, as Ctrl+Home and Ctrl+End do elsewhere; Ctrl+Z (Cmd+Z) undoes a run of typing at a time and Ctrl+Y, Ctrl+Shift+Z or Cmd+Shift+Z redoes it, except in a password field, which keeps no history. Shortcuts the field does not have (Ctrl+S, Cmd+F and the like), Ctrl+Enter, and plain Up and Down in a single-line field reach the app; on a layout without Latin letters a shortcut is its physical key's (Ctrl+C copies on a Russian layout). An arrow with a modifier the field has no use for, and a modifier pressed alone, stay in the field, so focus does not move and no focus ring appears while typing. Tab moves focus on and Escape ends the edit; a press on the field's label keeps the keyboard, a press outside the field ends the edit. The field's type, colours and placeholder follow the theme while it edits. Double- and triple-click selection and Shift+click are not implemented.

### Spacer, Row and Column

`Row` and `Column` are flex containers that move focus between their children; they take `gap` and `padding`. `Spacer` takes the free space of the container it is in.

```tsx
<Row gap={16}>
  <Button onPress={back}>Back</Button>
  <Spacer />
  <Button onPress={next}>Next</Button>
</Row>
```

### Also exported

- Control flow and reactivity from Solid: `For`, `Index`, `Show`, `Switch`, `Match`, `ErrorBoundary`, `createSignal`, `createMemo`, `createEffect`, `onMount`, `onCleanup`.
- Layout and media: `Grid`, `VirtualRow`, `VirtualColumn`, `VirtualGrid`, `Image`, `Visible`. See the [primitives pages](/primitives/row_column.md).
- Overlays: `Modal`, `Sheet`, `Alert`, `Toast`, `AppErrorBoundary`.
- Routing: `HashRouter` and `KeepAliveRoute`; `Route` and `useNavigate` come from `@solidjs/router`. See [Router](/primitives/router.md).
- Back and screen state: `createScreenHistory` captures each screen's data
  and its focused element's key path, then restores both after Back or
  Forward. Add `focusKey` to containers and `itemKey` to lists; focus follows
  the card, never its index. `ScreenStack` shows its screens with the
  platform's push and pop. See [Screen history and keyed focus](/essentials/screen-history.md).

Set `swipeToDismiss` on a `Sheet` to make its header draggable. Releasing
beyond the dismissal threshold requests close after the panel moves offscreen.
The content below the header keeps its own scroll gestures.

## Scrolling

`Row` and `Column` scroll with the focus keys by default: `scroll="auto"`,
`"edge"`, `"always"`, `"center"`, `"bounded"` or `"none"`. On a pointer-touch
host — mobile, web touch, or the PS4's pointer remote — pass `scroll="touch"`
to add direct manipulation: drag, fling, rubber band and, on a horizontal
rail, snapping to one item plus the gap:

```tsx
// Before: a rail moved only with Left/Right, and hand-written pointer code.
<view width={640} height={200} clipping>
  <Row gap={16}>
    <For each={cards}>{(card) => <Card card={card} />}</For>
  </Row>
</view>

// After: the same rail also drags, flings and snaps; keys still work.
<view width={640} height={200} clipping>
  <Row gap={16} scroll="touch">
    <For each={cards}>{(card) => <Card card={card} />}</For>
  </Row>
</view>
```

A vertical `Column` scrolls continuously; a horizontal `Row` snaps to
`item + gap`. A nested horizontal `Row` inside a vertical `Column` works
without per-screen code: once a press leaves the 8-unit slop, the axis it
moved along picks the nearest scroller on that axis and stays locked for the
drag, so the rail takes horizontal drags and the page takes vertical ones.
Any drag target can declare its axis the same way (`dragAxis`; see
[Pointer](/primitives/pointer.md#drag-and-drop)). Two nested scrollers with
the same orientation are ambiguous and discouraged, as Apple's guidance
says; the innermost one wins.

Focus navigation keeps working on the same view. Moving focus reveals the
item only as far as needed, without jumping it to the start. A television — a
remote or browser TV, where focus movement is the model — ignores
`scroll="touch"` and keeps its focus-driven scrolling; the same is true of
`VirtualRow`, `VirtualColumn` and `VirtualGrid`, which need offset-driven
windowing before touch scrolling can be added. A mouse does not drag the
content; the wheel scrolls it along the scroller's axis and passes on at its
edge (see [Pointer](/primitives/pointer.md#wheel-and-page-scrolling)), and the
arrow keys keep their page/line semantics.

The engine is `createScrollEngine` in `@solid-multiplatform/platform/scroll`.
Its physics are one object, `UIKIT_PHYSICS` (a `ScrollPhysics`), which every
host uses; pass `physics` to change part of it. Each value comes from a
named source:

| Part                   | Value / rule                                                                                                                                                                                | Source                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Deceleration           | `0.998` of the velocity kept per millisecond; a fling travels `(abs(v) - 0.01) / abs(ln(0.998))`                                                                                            | `UIScrollViewDecelerationRateNormal` (UIKit `UIScrollView.h`)                                        |
| Glide into a snap slot | `0.99` of the distance left kept per millisecond                                                                                                                                            | `UIScrollViewDecelerationRateFast` (same header)                                                     |
| Rubber band            | `(1 - 1 / (x · c / d + 1)) · d` with `c = 0.55` and `d` the viewport length                                                                                                                 | Grant Paul's formula; Telegram-iOS UIKit decode (`_rubberBandContentOffsetForOffset`)                |
| Bounce                 | The overshoot contracts at `0.99` per millisecond with the carried velocity, and rests within 0.5 units                                                                                     | Telegram-iOS UIKit decode (`_getBouncingDecelerationOffset`); trace-pending                          |
| Minimum fling          | The last sample's raw 2-D speed must reach `0.25` units/ms                                                                                                                                  | Telegram-iOS UIKit decode §4; trace-pending                                                          |
| Projection floor       | `0.01` units/ms                                                                                                                                                                             | Telegram-iOS UIKit decode (`scrollViewWillEndDragging`)                                              |
| Drag velocity          | Per sample, blended `0.2 · current + 0.8 · previous`                                                                                                                                        | Telegram-iOS UIKit decode (UIPanGestureRecognizer)                                                   |
| Release velocity       | `0.75 · previous blend + 0.25 · latest`, or the latest alone when the previous is 0                                                                                                         | Telegram-iOS UIKit decode §4 and its correction                                                      |
| Stopped pointer        | No movement for over `40` ms (event time) releases at 0: a drag that stops flings nowhere                                                                                                   | AOSP `VelocityTracker` `ASSUME_POINTER_STOPPED_TIME`; Compose `AssumePointerMoveStoppedMilliseconds` |
| Dispatch-time lateness | `+16.7` ms on that rule when the host gave no event times                                                                                                                                   | One 60 Hz frame of JS lateness                                                                       |
| Maximum fling          | `8` units/ms on each axis                                                                                                                                                                   | AOSP `ViewConfiguration.MAXIMUM_FLING_VELOCITY` (8000 dp/s), as a sanity cap                         |
| Same-instant samples   | Samples under 1 ms apart merge into the next one: the movement is kept, the velocity is measured over the longer span                                                                       | One event time per input frame                                                                       |
| Catch                  | A touch on moving content stops it where it is drawn, in bounds or not, and is not a tap: no pressed state, no hold, no `onEnter`. A drag from there follows the rubber band without a jump | UIScrollView; `RecyclerView` in `SCROLL_STATE_SETTLING`                                              |
| Reduced Motion         | Flings, bounces and snap glides keep their motion; they continue the user's own gesture                                                                                                     | UIKit and Android keep scroll momentum (HIG: keep motion that tracks a gesture)                      |
| Axis                   | Horizontal or vertical, decided once the press passes the 8-unit slop by its larger displacement (ties go horizontal); the nearest scroller on that axis takes the drag for its length      | AOSP `ViewConfiguration.TOUCH_SLOP` (8 dp); `RecyclerView.onInterceptTouchEvent`                     |
| Pressed delay          | A touch on the content shows `$pressed` after `150` ms (`UIKIT_PHYSICS.pressDelayMs`), never when it becomes a drag; a quicker tap shows it for `64` ms and activates                       | UIScrollView `delaysContentTouches` (length trace-pending); AOSP `PRESSED_STATE_DURATION`            |
| Mouse                  | A mouse press does not drag the content                                                                                                                                                     | macOS, Windows and Linux content views                                                               |
| Wheel                  | Moves the content by the delta on its axis; with none, or at its edge, passes on. A wheel gesture stays with its first scroller until 1500 ms pass without an event it could use            | Firefox `mousewheel.transaction.timeout`                                                             |
| Idle                   | On `Row` and `Column`, the renderer animates flings, snaps, glides and bounces. A drag follows pointer events. A resting scroller schedules nothing                                         | Rule 5 of this repository                                                                            |

Release velocity is measured on the host's event times: `Point.time` from
the host (`PointerEvent.timeStamp` on the web, including every sample of
`getCoalescedEvents()`), carried on each `ScenePoint`. A press whose host
gives no time runs on the times the scene received its events. The same
estimator is exported as `createVelocityTracker` for other gestures.

`createScrollEngine` needs a `driver` where the host has no
`requestAnimationFrame` (Roku): an object with
`animate(offset, duration, easing, role)`, which moves your content and returns
the controller of that run, and `read()`, which says where the content is
drawn. `role` is `'gesture'` for a fling, bounce or snap glide and `'scroll'`
for a programmatic `to()`; pass it on to `animate` so Reduced Motion keeps the
gesture's motion. Without a driver the engine steps its offset on
`requestAnimationFrame`. The touch binding of `Row` and `Column` passes a
driver that calls the node's `animate`. To catch moving content, call
`engine.catch()` from the scroller's `onPointerDownCapture` and
`engine.release()` from its `onPointerUpCapture`.

Use `onPullToRefresh` on a `Column` with `scroll="touch"` to reload content.
The callback runs on release once the content stretches 64 scene units or a
quarter of the viewport height, whichever is smaller. The renderer returns the
content to the edge while the app handles the refresh.

Sources: Apple's [Scroll views](https://developer.apple.com/design/human-interface-guidelines/scroll-views)
(page-by-page only where it fits; show partial content at the edge; no
same-orientation nesting; scroll automatically only as far as needed),
[Gestures](https://developer.apple.com/design/human-interface-guidelines/gestures),
[Motion](https://developer.apple.com/design/human-interface-guidelines/motion)
(short, purposeful motion that can be cancelled) and the
[UIScrollView](https://developer.apple.com/documentation/uikit/uiscrollview)
reference (`decelerationRate`, bouncing). `src/sdk/scroll.ts` names the
source of every constant in the table above.

## Enter and exit transitions

`AnimatedNumber` from `@solid-multiplatform/platform/app` slides the old and
new text inside a fixed box when `value` changes, on the timing of the
family's `slide-up` presence (a crossfade on TV). Use `format` for a label or
formatted number. A text that is leaving finishes its exit when the value
changes again.

```tsx
<AnimatedNumber value={count()} width={160} height={36} fontSize={24} />
```

`Presence` from `@solid-multiplatform/platform/app` is a scene view that keeps
its children mounted while it exits. Pass regular view props for layout.

```tsx
<Presence when={open()} motion="slide-up" width={400} height={240}>
  <text>Connection settings</text>
</Presence>
```

`useTransition` from `@solid-multiplatform/platform/transition` animates the scene
element that receives `ref`. Render the subtree while `mounted()` is true.

```tsx
const panel = useTransition({ when: open, motion: 'slide-up' });

<Show when={panel.mounted()}>
  <view ref={panel.ref} y={120} width={400} height={240} />
</Show>;
```

`motion` names a presence kind of the host's motion family: `fade` (the
default), `scale`, `slide-up` (enters from below) or `slide-down`. The family
sets the poses and timings: on iOS SwiftUI's transitions on the `.smooth`
spring (a slide moves by the view's own height), on Android the platform's
popup and grow/fade animations, on desktop and web short eased runs, and on
TV a crossfade for every kind. `setMotion({ presence: { ... } })` replaces a
kind for the app; a `motion` object (`from`, `enter`, `to`, `exit`) replaces
parts of `fade` for one view.

A slide moves the view's render offset (`translateX`/`translateY`), never its
`x` and `y`: the view enters after layout and lands where layout puts it,
also when layout moves it mid-run. Reduced Motion lands the movement and
fades.

Content that starts visible is at rest at once. Reopening during an exit
turns the same view round from where it is, at its current speed.
`onExited` runs after the completed exit unmounts the subtree.

An app on `createScreenHistory` shows its screens in a `ScreenStack`, which
plays the platform's push, pop and replace over both screens:

```tsx
<ScreenStack history={history}>
  {(entry) => <Page path={entry.path} />}
</ScreenStack>
```

With `HashRouter`, route components can set `motion` on `Screen` or render a
`ScreenTransition` root view from `@solid-multiplatform/platform/app`. A `ScreenTransition` fades
by default and takes the same `motion` as `Presence`: it enters on the kind's
`enter` and leaves on its `exit`.

`SharedElementFlight` moves a visual copy between two boxes in its parent's
coordinate space. Mount one instance per flight in an overlay, and use
`onDone` to remove it and reveal the destination. The copy keeps its source
layout size during the flight.

```tsx
<Show when={flight()} keyed>
  {(f) => (
    <SharedElementFlight from={f.source} to={f.destination} onDone={finish}>
      <Cover width={f.source.width} height={f.source.height} />
    </SharedElementFlight>
  )}
</Show>
```

Use `LayoutTransition` when an element stays mounted and its bounds change.
Children lay out in the new box immediately. The renderer moves (by render
offset) and scales the visual content from its current position to that box,
on the family's `emphasized` timing unless `motion` gives one.

```tsx
<LayoutTransition bounds={panelBounds()}>
  <DetailsPanel />
</LayoutTransition>
```

## Hooks

- `useHost()`: `{ target, capabilities, native }`, the target's name, what the host can do, and its native root.
- `usePlugins<T>()`: the project's plugins built for this target, by name.
- `usePlugin<T>(name)`: one plugin, or `undefined` when it is not built for this target.
- `useViewport()`: the viewport's `width`, `height`, `scale` and every inset kind under `insets`, with `safeArea` and `keyboardInset` as shorthands. Reactive, and it runs again when any part changes: new code reads `windowSize()`, `insets(kind)` and `keyboard()`, which change only with their own part (see [Insets, the keyboard and safe areas](/essentials/insets.md)).
- `useDesignSize()`: the design space `Screen` scales to the viewport (the project's `app.designSize`, on TV targets), or `undefined` where screens use the viewport's units. With `useViewport().scale` it gives the device pixels a design unit covers, which an image request is sized by.
- `useMediaBase()`: where the target serves the app's `assets/media` folder, which the build stages beside the fonts: `./media` on browsers and the desktop, `file:///app/media` on Android and iOS, `pkg:/media` on Roku.
- `useBreakpoint()`: `compact`, `medium` or `expanded`, from the viewport's width. Reactive.
- `useUiFamily()`: `phone`, `tablet`, `tv` or `desktop`, the family the theme's type and control sizes are for, from the target and its input (a remote is `tv`) and, on a phone or tablet, the window's short side. Reactive. With `useBreakpoint()` it is the layout class: the family for how the interface is used, the breakpoint for how wide it is. See [Theming](/essentials/theming.md#sizes-per-ui-family).
- `useTheme()`: the current theme's tokens.
- `useColorScheme()`: an accessor of `light` or `dark`, following the device while the caller is mounted. Import `deviceColorScheme` for the raw reactive accessor, without binding the host service.
- `useLocale()`: an accessor of the app's locale.
- `useConnectivity()`: an accessor of whether the device is online; `undefined` when the host cannot tell.
- `useLifecycle()`: an accessor of whether the app is in the foreground; `undefined` when the host cannot tell.
- `useBattery()`: an accessor of `{ level, charging }`, kept current by a host that reports changes and read once on a host that only answers on request; `undefined` without a battery.

The service hooks subscribe while the calling component is mounted and unsubscribe when it goes. None of them throws on a host without the service. `useColorScheme` from `/app` returns an accessor; the export of the same name from the package root is the accessor itself. The `/app` alias for that raw accessor is `deviceColorScheme`, so the two cannot be confused.

```tsx
import {
  Screen,
  Show,
  Text,
  useConnectivity,
  useHost,
  usePlugin,
} from '@solid-multiplatform/platform/app';

export function Status() {
  const host = useHost();
  const online = useConnectivity();
  const greeting = usePlugin<{ run(): Promise<string> }>('greeting');
  return (
    <Screen>
      <Text>{`Running on ${host.target}`}</Text>
      <Show when={online() === false}>
        <Text muted>Offline</Text>
      </Show>
      <Show when={greeting}>
        <Text muted>The greeting plugin is built for this target</Text>
      </Show>
    </Screen>
  );
}
```

The layout class is the two together. A TV and a wide window show posters; a phone, and a narrow window, a list:

```tsx
import {
  Show,
  useBreakpoint,
  useUiFamily,
} from '@solid-multiplatform/platform/app';

export function Library() {
  return (
    <Show
      when={useUiFamily() === 'tv' || useBreakpoint() === 'expanded'}
      fallback={<TitleList />}
    >
      <PosterGrid />
    </Show>
  );
}
```

## Services

One-shot calls are functions. A host that lacks the service rejects the call, so ask first with `available`:

```tsx
import { Button, available, share } from '@solid-multiplatform/platform/app';

export function ShareButton(props: { url: string }) {
  return (
    <Button
      disabled={!available('share')}
      onPress={() => void share({ url: props.url })}
    >
      Share
    </Button>
  );
}
```

Exported from `/app`: `share`, `readClipboard`, `writeClipboard`, `openExternal`, `deviceInfo`, `keepAwake`, `impact`, `loadService`, and `setupI18n` with `t` for translated strings. Every other service has its own subpath: see [Services](/services.md).

## Theme

`Screen`, `Text` and `Button` read the theme of [Theming](/essentials/theming.md): colours, the 4-point `spacing` scale, the `typography` sizes, the control sizes in `metrics` and the focus colour. The sizes are those of the UI family (`useUiFamily()`) times the OS text scale: a `Button` is 44 high on iOS, 48 on Android, 32 on the desktop and the web, and 72 on a TV. `defineTheme` makes a theme from the dark one (or a base you pass) and your changes:

```tsx
import { ThemeProvider, defineTheme } from '@solid-multiplatform/platform/app';

const brand = defineTheme({
  colors: { background: 0x101014ff, primary: 0xe11d48ff, focus: 0xe11d48ff },
  typography: { title: 40 },
});
```

Export it as `options.theme` for the whole app, or wrap part of a screen in `<ThemeProvider theme={brand}>`. The `typography` you give replaces the family's sizes and is scaled by the OS text scale. A `Button` follows a theme that changes while it is on screen in its sizes and its label; its fill and its focus, hover and pressed colours are in its `style`, read when it is created.

## Target variants

One adaptive screen is the default. When a target needs a different layout, add a file with the target's or family's suffix next to the shared one: `app.roku.tsx`, `app.tv.tsx`, `app.mobile.tsx`, `app.desktop.tsx`. The CLI picks one file per module before it builds; `solid-platform explain roku app` shows which. See [Getting started](/getting-started.md#target-variants).

## What is verified where

- Components, hooks and the entry: unit tests on the DOM backend (`packages/platform/tests/app-surface.test.tsx`, `tests/app-textfield.test.tsx`, `tests/host/app-entry.test.tsx`, `tests/cli/unit/app-entry.test.mjs`).
- The starter end to end in Chromium, with a real pointer, the keyboard and the accessibility tree: the `web` build, and the `tizen` (WebGL and Canvas 2D), `webos` and `vizio` builds (`tests/cli/projects-smoke.sh`).
- The generated entry is built, and not run, for `roku` (`projects-smoke.sh`) and `android-tv` (`android-smoke.sh`).
- Not covered by an automated test: the entry on `desktop`, `android`, `ios` and `apple-tv`, and the components on any device.
