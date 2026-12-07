# Overlays

Import these components from `@solid-multiplatform/platform/primitives`. Give each modal overlay a visibility signal and close it from its callback. This keeps the opener mounted while focus moves into the overlay and lets the modal restore focus when it closes.

| Component     | When to use it                                 | What the caller supplies                                                                                                           |
| ------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Modal`       | A custom dialog or a panel with its own layout | `visible`, a descriptive `label` and `onRequestClose`. Set `initialFocus` to choose the first control.                             |
| `Alert`       | Confirmation before an action                  | A title, message and `onConfirm`. Give the cancel action an `onCancel` handler. Set `destructive` for a destructive confirmation.  |
| `Drawer`      | A navigation panel opening against an edge     | A label and children. `side="end"` opens from the other edge. `width` is measured in scene units.                                  |
| `Sheet`       | A bottom panel containing actions or a form    | A label and children. `height` sets the panel size. Keyboard avoidance is enabled by default.                                      |
| `Popover`     | A panel attached to another control            | An `anchor` rectangle in scene coordinates, a label and the panel content. An accessor keeps the anchor current.                   |
| `Menu`        | A list of actions or choices beside a control  | An anchor and an array of items. Each item has a label and can have an `onSelect`, `checked` or `disabled` field.                  |
| `ContextMenu` | Actions at a secondary-click location          | A `point` rectangle in scene coordinates and the same items as a menu.                                                             |
| `Tooltip`     | A short explanation on hover or focus          | An anchor, text label and visibility. Keyboard focus stays with the control it describes.                                          |
| `Toast`       | A transient result such as “Track saved”       | A message and `onDismiss`. Set `duration={0}` to control dismissal yourself. An optional action uses `actionLabel` and `onAction`. |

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
