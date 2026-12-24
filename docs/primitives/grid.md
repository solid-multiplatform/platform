# Grid

`Grid` places items in cells of one size and moves focus in four directions.
Its columns fit its width. It renders every item. For long lists use
[VirtualGrid](/primitives/virtualgrid.md).

```tsx
import {
  Grid,
  type GridItemProps,
} from '@solid-multiplatform/platform/primitives';

const items = ['One', 'Two', 'Three', 'Four', 'Five'];

const Cell = (props: GridItemProps<string>) => (
  <view
    x={props.x}
    y={props.y}
    width={props.width}
    height={props.height}
    style={{
      color: '#264653ff',
      border: { width: 0, color: '#ffffffff' },
      $focus: { border: { width: 4, color: '#ffffffff' } },
    }}
    onEnter={() => console.log('open', props.item)}
  >
    <text>{props.item}</text>
  </view>
);

export const Example = () => (
  <Grid
    items={items}
    minItemWidth={160}
    itemAspectRatio={4 / 3}
    itemOffset={16}
    looping
    onSelectedChanged={(index) => console.log('selected', index)}
    autofocus
  >
    {Cell}
  </Grid>
);
```

The grid does not use flex. It passes `x`, `y`, `width` and `height` to each
item, and the item must apply them. A cell that a pointer can tap has an
`onEnter` or a `$focus` style; draw its focus with `$focus` (or the theme's
`focusRing`) so that a phone draws no ring after a tap.

## Columns

The grid's width is its `width`, or its parent's width when it is rendered
without one. Pass `width` for a grid whose width changes, such as one that
fills a phone screen across a rotation.

With no `columns`, the grid fits as many columns as the width holds without
a cell getting narrower than `minItemWidth`:

```text
columns   = max(1, floor((width + itemOffset) / (minItemWidth + itemOffset)))
itemWidth = floor((width - itemOffset * (columns - 1)) / columns)
```

At 390 wide with `minItemWidth={160}` and `itemOffset={16}` that is two
columns of 187; at 1920 it is eleven columns of 160. This is SwiftUI's
`GridItem(.adaptive(minimum:))` and Compose's `GridCells.Adaptive`.

An explicit `columns` wins, and the cells share the width among them unless
`itemWidth` is also given. An `itemWidth` with no `columns` keeps that width
and fits as many cells as the width holds. A cell is `itemHeight` high, or
its width over `itemAspectRatio` (square by default).

The grid does not clip what lies past its height yet.

## Props

`Grid` accepts every `<view>` prop except `children`, plus:

- `items` (`readonly T[]`): the items to render.
- `children` (`(props: GridItemProps<T>) => JSX.Element`): renders one item.
- `minItemWidth` (`number`, default `itemWidth`, or `300`): the narrowest a
  cell may be when the grid picks its columns.
- `columns` (`number`): cells per row. Defaults to as many as fit.
- `itemWidth` (`number`): cell width. Defaults to the width shared out among
  the columns.
- `itemHeight` (`number`): cell height. Defaults to the cell width over
  `itemAspectRatio`.
- `itemAspectRatio` (`number`, default `1`): cell width over cell height.
- `itemOffset` (`number`, default `0`): gap between cells.
- `looping` (`boolean`): navigation wraps at the edges.
- `scroll` (`'auto' | 'none'`): `none` keeps the grid in place when the focused
  row changes.
- `selected` (`number`): the cell focus is on, or goes to when it enters the
  grid. The grid follows changes to it; focus moves only if the grid has it.
- `onSelectedChanged` (`(index, grid, elm) => void`): called when focus
  enters the grid, and when it moves to another cell by a key, `selected`,
  `scrollToIndex`, a tap, a hover, Tab or `setFocus()` on a cell.

`GridItemProps<T>` has `item`, `index`, `x`, `y`, `width` and `height`.

A ref has `scrollToIndex(index, { noFocus })`, which focuses the grid and the
item at that index. With `noFocus` it only moves the cursor and scrolls.

A tap on a cell focuses it and activates it once (its `onEnter`), as on any
other control. The grid's `selected` follows, so the next arrow moves from
the tapped cell. A tap, a hover, Tab and `setFocus()` do not scroll the grid:
the cell stays under the finger. A screen-history restore scrolls the
restored cell's row to the top, as the arrows would have.
