# Row and Column

`Row` and `Column` are flex containers that move focus between their children.
`Row` handles Left and Right. `Column` handles Up and Down. Both scroll so the
selected child stays on screen.

```tsx
import { Row } from '@solid-multiplatform/platform/primitives';

export const Rail = () => (
  <Row x={100} y={100} gap={40} scroll="auto" autofocus>
    <view width={400} height={200} color="#264653ff" />
    <view width={400} height={200} color="#2a9d8fff" />
    <view width={400} height={200} color="#e9c46aff" />
  </Row>
);
```

Both components render a `<view>` and accept every `<view>` prop. The default
style is `display: 'flex'` with `gap: 30`; `Column` also sets
`flexDirection: 'column'`. Pass `style` to change the defaults.

## Props

| Prop                                 | Type                                                                         | Description                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `selected`                           | `number`                                                                     | Index of the child that takes focus. Defaults to `0`.                               |
| `scroll`                             | `'auto' \| 'edge' \| 'always' \| 'center' \| 'bounded' \| 'none' \| 'touch'` | When the container shifts its children. See below.                                  |
| `scrollIndex`                        | `number`                                                                     | With `auto`, the child index at which scrolling starts.                             |
| `scrollStopLast`                     | `boolean`                                                                    | With `edge` or `auto`, do not scroll to remove space after the last child.          |
| `offset`                             | `number`                                                                     | Shifts the start position on the scroll axis.                                       |
| `wrap`                               | `boolean`                                                                    | Moving past the last child goes to the first, and the reverse.                      |
| `plinko`                             | `boolean`                                                                    | A sibling row takes the selected index of the row focus came from.                  |
| `onSelectedChanged`                  | `OnSelectedChanged`                                                          | Called with `(selectedIndex, container, activeChild, lastSelectedIndex)`.           |
| `onScrolled`                         | `(elm, offset, isInitial) => void`                                           | Called when the container scrolls; `isInitial` when it is at its start.             |
| `onLeft` / `onRight`                 | `KeyHandler`                                                                 | `Row` only. Runs before the built-in navigation; return `true` to stop it.          |
| `onUp` / `onDown`                    | `KeyHandler`                                                                 | `Column` only. Runs before the built-in navigation.                                 |
| `transitionLeft` / `transitionRight` | `NodeStyles['transition']`                                                   | `Row` only. Transition used when scrolling that way. Default: `motion().scroll`.    |
| `transitionUp` / `transitionDown`    | `NodeStyles['transition']`                                                   | `Column` only. Transition used when scrolling that way. Default: `motion().scroll`. |

## Scroll modes

- `auto`: scroll as soon as the selection moves.
- `edge`: scroll when the next child is no longer drawn.
- `always`: the selected child stays at the first position.
- `center`: the selected child is centered in the visible band.
- `none`: never scroll.
- `bounded`: like `always`, but the last `upCount` children do not pin.
- `touch`: pointer drag with momentum, a rubber band past either edge and,
  on a horizontal `Row`, snapping to one item plus the gap. Focus keys still
  scroll the same view. It is opt-in, binds only on a pointer-touch host and
  is never enabled on a television; TV remotes, browser TVs and the
  virtualised lists keep their focus-driven scrolling.

Every mode measures the visible band: the part of the screen that is drawn,
which is the screen cut by every clipping ancestor (a panel the list sits in),
in the list's own units when an ancestor is scaled. It is measured on each
key press, so a resized panel or window applies at the next press. PageUp and
PageDown move by the children that fit in the band; with nothing clipping,
by the list's own length.

With `auto` and `edge` the container stops scrolling once the last child ends
at the band's end, less `2 * gap` when the screen's edge ends the band (a rail
that bleeds to the edge). Both modes also finish each step by bringing the
focused child wholly into the band, so items of different sizes are not left
half visible (the tvOS rule for focus). A child's declared focus scale
(`$focus: { scale: 1.2 }`) counts, about its pivot: the reveal makes room for
the size the focus transition ends at, even past either end of the list.
`scroll: "none"` still opts out of all scrolling.

A `touch` rail needs a clipping viewport, so the content shows partial items
at its edge and the drag has a visible boundary:

```tsx
<view width={640} height={200} clipping>
  <Row gap={16} scroll="touch">
    <For each={cards}>{(card) => <Card card={card} />}</For>
  </Row>
</view>
```

A horizontal `Row scroll="touch"` nested in a vertical `Column scroll="touch"`
needs no extra code: after 10 units the gesture locks to its dominant axis,
so the rail claims horizontal drags and the page claims vertical ones. See
[Scrolling](/app-api.md#scrolling) for the engine, its constants and sources.

## Holding an arrow

The first press of an arrow scrolls with the direction's transition. While the
arrow is held, each repeat scrolls with a linear leg that lasts the time since
the previous step, at most the transition's duration, so the list moves at a
constant speed instead of starting an eased curve from rest on every repeat.
On Roku a linear leg runs natively. A spring transition stays a spring: each
repeat retargets it, and it goes on at the speed it has. `Grid` does the same,
and `applyNavigationTransition(list, transition, repeat)` applies the rule to
a list of your own before it moves.

## Focus from a pointer, Tab or code

A click, a hover on a pointer remote, Tab, a screen-history restore and
`setFocus()` select the child focus lands in, in every `Row` and `Column` on
its path, and call `onSelectedChanged` as an arrow would: the next arrow moves
on from there. `onSelectedChanged` therefore fires for those moves too, not
only for arrows. The list scrolls only as far as it takes to show the child
whole, and not at all when it is on screen. A screen-history restore puts the
list where walking there with the arrows would have left it, without a
transition.

## Skipping a child

Set `skipFocus` on a child and navigation steps over it.

## scrollToIndex

A ref to a `Row` or `Column` has `scrollToIndex(index, options)`. It selects
the child, scrolls the least distance that shows it whole, and focuses it.
Pass `{ noFocus: true }` to scroll without moving focus.

```tsx
import {
  Row,
  type NavigableElement,
} from '@solid-multiplatform/platform/primitives';

export const Rail = () => {
  let row!: NavigableElement;

  return (
    <Row
      ref={row}
      onSelectedChanged={(index) => console.log('selected', index)}
      onEnter={() => row.scrollToIndex(2)}
      autofocus
    >
      <view width={400} height={200} />
      <view width={400} height={200} />
      <view width={400} height={200} />
    </Row>
  );
};
```

See [Positioning and Layout](/flow/layout.md) for flex props and
[Focus and Key Handling](/essentials/focus.md) for how keys reach a handler.
