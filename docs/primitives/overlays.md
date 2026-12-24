# Overlays

Import these components from `@solid-multiplatform/platform/primitives`. Give each modal overlay a visibility signal and close it from its callback. This keeps the opener mounted while focus moves into the overlay and lets the modal restore focus when it closes.

| Component     | When to use it                                 | What the caller supplies                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Modal`       | A custom dialog or a panel with its own layout | `visible`, a descriptive `label` and `onRequestClose`. Set `initialFocus` to choose the first control.                                                                                                                                                                                    |
| `Alert`       | Confirmation before an action                  | A title, message and `onConfirm`. Give the cancel action an `onCancel` handler. Set `destructive` for a destructive confirmation.                                                                                                                                                         |
| `Drawer`      | A navigation panel opening against an edge     | A label and children. It opens on the leading edge of the writing direction; `side="end"` opens from the other edge. `width` is measured in scene units.                                                                                                                                  |
| `Sheet`       | A bottom panel containing actions or a form    | A label and children. `height` sets the panel size. Keyboard avoidance is enabled by default.                                                                                                                                                                                             |
| `Popover`     | A panel attached to another control            | An `anchor` rectangle in scene coordinates, a label and the panel content. An accessor keeps the anchor current.                                                                                                                                                                          |
| `Menu`        | A list of actions or choices beside a control  | An anchor and an array of items. Each item has a label and can have an `onSelect`, `checked` or `disabled` field.                                                                                                                                                                         |
| `ContextMenu` | Actions at a secondary-click location          | A `point` rectangle in scene coordinates and the same items as a menu.                                                                                                                                                                                                                    |
| `Tooltip`     | A short explanation on hover or focus          | An anchor, text label and visibility. Keyboard focus stays with the control it describes.                                                                                                                                                                                                 |
| `Toast`       | A transient result such as “Track saved”       | A message and `onDismiss`. Set `duration={0}` to control dismissal yourself. An optional action uses `actionLabel` and `onAction`: it is a button of its own, running it ends the toast (`onAction`, then `onDismiss`), and the countdown stops while it is focused or under the pointer. |

## Confirm an action

```tsx
import { createSignal } from 'solid-js';
import { Alert } from '@solid-multiplatform/platform/primitives';
import { Button } from '@solid-multiplatform/platform/app';

function RemoveDownload(props: { remove(): void }) {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button onPress={() => setOpen(true)}>Remove download</Button>
      <Alert
        visible={open}
        title="Remove this download?"
        message="You can still stream it from your library."
        confirmLabel="Remove"
        cancelLabel="Keep"
        destructive
        onConfirm={() => {
          props.remove();
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
```

A menu's anchor and the pointer used to open a context menu must share the scene's coordinate space. A pixel offset measured on a high-density display first needs conversion into scene units. The host supplies the current display scale and safe area through the viewport. [System bars and insets](/essentials/system-bars.md)

`sceneRect(node)` gives the box a node is drawn in, after every ancestor's position, scale and pivot. Use it for an anchor: `absX` and `absY` leave out scaling, so they are wrong inside a scaled screen or a card that grows on focus. Read it when the overlay opens, not on every frame.

## Where overlays are placed

`Alert`, `Popover`, `Menu`, `Select`, `ContextMenu`, `Tooltip` and `DatePicker` place themselves in window coordinates. Each stays inside the safe room, which is the viewport less the safe area and less the software keyboard. A panel never grows past the room. A popover or tooltip moves to the other side of its anchor when that side has more room. A menu shows as many rows as fit, and the rest scroll inside the panel. On a touch or pointer device the list can be dragged. On a TV, focus scrolls it.

Their sizes come from the theme: text in `typography`, a menu row in `metrics.rowHeight`, an alert as wide as `metrics.dialogWidth`, a menu or a tooltip at most `metrics.menuWidth`. These are the UI family's sizes (a phone, a TV, a desktop window) times the OS text scale; see [Theming](/essentials/theming.md#sizes-per-ui-family). An overlay is outside the `Screen`'s design scale, so under an app `designSize` its sizes are scaled to the window, and it is as large as the screen it covers. `Tooltip` is drawn in the theme's text colour with its label in the background colour.

`DatePicker` is laid out from the room, never scaled to fit it. Its day cells divide the panel's width and are never smaller than `metrics.minTarget` (44 on iOS, 48 on Android). Its panel is as wide as the family's dialog, or as wide as seven touch-size days need. On a phone that can be the room's whole width. In a short window, such as a phone on its side or a 720-line TV, the title, the month row, the time and the actions sit beside the calendar. They form one column there: Up and Down move along it, and Left goes back to the days. The grid always keeps room for six weeks, so the actions do not move when the month changes. If the panel is still taller than the room, it clips its content, and keyboard focus scrolls the content to keep the focused control in sight. Touch dragging of an over-tall panel is not available yet.

A `Modal` you write yourself still insets its content box by the safe area unless you set `useSafeArea={false}`. Pass `useSafeArea={false}` when you position the panel in window coordinates yourself, as the framework's overlays do. Otherwise the insets are applied twice.

## Focus, taps and the focus ring

A tap on an overlay's control is the same as focusing it and pressing Enter: it focuses the control, makes it the selected item of its row or column, and runs it once. A control has no separate click handler.

The controls draw focus only with `$focus` styles, built with the theme's `focusRing`. The host's focus policy decides when they show: a phone or a web page draws no ring after a tap and draws one once a key moves focus; a TV always draws it. A menu row shows focus with the selection tint instead of a ring, as platform menus do.
