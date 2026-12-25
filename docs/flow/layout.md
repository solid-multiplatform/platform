# Layout

Nodes are absolutely positioned unless their parent has `display: 'flex'`.

## Position and size

- `x`, `y`: position in pixels, relative to the parent. Negative values are
  allowed. Default `0`.
- `width`, `height`: size in pixels.
- `right`: distance from the parent's right edge. Sets `mountX` to 1.
- `bottom`: distance from the parent's bottom edge. Sets `mountY` to 1.
- `center`, `centerX`, `centerY`: center the node in its parent.

A `<view>` without a width or height takes the parent's size minus its own `x`
or `y`. Set both on anything you draw, or it may cover more than you expect.

A `<text>` needs no size. Its size is known once the text has loaded.

## Flex

Set `display: 'flex'` on a container to lay its children out in a row or a
column. There is one flex engine, in `packages/platform/src/core/flexLayout.ts`.

```tsx
const row = {
  display: 'flex',
  justifyContent: 'flexStart',
  width: 1760,
  height: 300,
  gap: 26,
  y: 400,
} as const;

<view style={row}>
  <text>TV Shows</text>
  <text>Movies</text>
  <text>Sports</text>
  <text>News</text>
</view>;
```

A flex container with text children waits for each text to load, then lays out
again with the measured sizes.

### Container props

- `display`: `'flex'` or `'block'`. Use `'block'` to turn flex off on `Row` and
  `Column`.
- `flexDirection`: `'row'` (default), `'column'`, `'row-reverse'` or
  `'column-reverse'`.
- `direction`: `'ltr'` (default) or `'rtl'`.
- `justifyContent`: `'flexStart'`, `'flexEnd'`, `'center'`, `'spaceBetween'`,
  `'spaceAround'` or `'spaceEvenly'`.
- `alignItems`: `'flexStart'`, `'flexEnd'` or `'center'`. The container needs a
  size on the cross axis.
- `flexWrap`: `'nowrap'`, `'wrap'` or `'wrap-reverse'`.
- `gap`, `rowGap`, `columnGap`: space between items.
- `padding`: a number, or an array of two, three or four numbers in CSS order
  (`[top, right, bottom, left]`).
- `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`: override one
  side.
- `flexBoundary`: `'contain'` or `'fixed'`. With `'contain'` the container
  takes the size of its children on the main axis. With `'fixed'` it keeps its
  own size.
- `flexCrossBoundary`: `'fixed'` keeps the cross-axis size. The default is to
  contain.

### Where children start

On the main axis the container always places its children, from its padded
edge: a child's own `x` in a row (or `y` in a column) is replaced.

On the cross axis it depends on the container:

- With `alignItems`, or `alignSelf` on the child, the child is placed inside
  the padded box.
- Without them, a container padded on the side its children start from
  (`paddingTop` in a row, `paddingLeft` in a column) places every child at
  that padded edge, as `alignItems: 'flexStart'` would. A `y` written on a
  child of such a row, or an `x` on a child of such a column, is replaced.
  As with `alignItems`, the container needs a size on the cross axis.
- Without them and without that padding, the child keeps the cross-axis
  position it was given. This is what the `y={19}` in the flex grow example
  below relies on.

To offset one child inside a padded container, give it a margin
(`marginTop`, `marginLeft`): margins are added to the padded edge. To take a
child out of the layout altogether, set `flexItem={false}`.

```tsx
<view display="flex" height={300} padding={10}>
  {/* y is 10: the padded edge. An authored y would be replaced. */}
  <view width={50} height={50} />
  {/* y is 40: the padded edge plus the margin. */}
  <view width={50} height={50} marginTop={30} />
  {/* y is 40: not a flex item, so it keeps its own position. */}
  <view width={50} height={50} y={40} flexItem={false} />
</view>
```

### Item props

- `flexGrow`: share of the free space this item takes.
- `flexShrink`: how much the item shrinks when the container overflows.
  Default `0`.
- `flexBasis`: the item's size before free space is shared out. A number or a
  string.
- `flexOrder`: position among the items.
- `flexItem`: set to `false` to leave the child out of flex layout. It is then
  positioned by its own `x` and `y`.
- `alignSelf`: `'flexStart'`, `'flexEnd'` or `'center'`. Overrides the
  container's `alignItems` for this item.
- `margin`: a number or an array in CSS order.
- `marginTop`, `marginRight`, `marginBottom`, `marginLeft`.
- `minWidth`, `maxWidth`, `minHeight`, `maxHeight`.

### Flex grow

Use `flexGrow` when one item has an unknown size and another should take the
rest.

```tsx
<view width={600} display="flex" gap={20} height={42} y={100} x={150}>
  <text fontSize={42}>Flex Grow</text>
  <view flexGrow={1} height={4} y={19} color={0xff3000ff} />
</view>
```

![Flex grow](../images/flexGrow.png)

Several items can grow. The free space is divided in proportion to each
`flexGrow`.

```tsx
<view width={600} display="flex" gap={20} height={42} y={100} x={150}>
  <text fontSize={42}>Flex Grow</text>
  <view flexGrow={1} height={4} y={19} color={0xff3000ff} />
  <view flexGrow={3} height={4} y={19} color={0xff30ffff} />
  <view flexGrow={1} height={4} y={19} color={0x003c0fff} />
</view>
```

![Flex grow with several items](../images/flexGrow-multiple.png)

## When layout runs

Layout runs when a flex container is rendered, when a child is added or
removed, when a text child loads, and when you write a layout prop. It runs in
a microtask after the change, not on a timer. Nothing is scheduled while the
scene is idle.

A layout prop is one that changes where flex puts things: a size (`width`,
`height`, `minWidth`, `minHeight`, `maxWidth`, `maxHeight`, `aspectRatio`), an
item prop (`margin*`, `flexGrow`, `flexShrink`, `flexBasis`, `flexOrder`,
`flexItem`, `alignSelf`), or a container prop (`display`, `flexDirection`,
`flexWrap`, `justifyContent`, `alignItems`, `gap`, `rowGap`, `columnGap`,
`padding*`, `direction`, `flexBoundary`). Writing one, from JSX, a signal or a
state style such as `$focus`, lays the container out again; several writes in
one update give one layout. Writing the value a prop already has does nothing.
Paint props (`color`, `alpha`, `scale`, `rotation`, `zIndex`) and `x`/`y`
never run layout. To make a focused item look bigger without moving its
siblings, use `scale`, not `width`.

Until that microtask, a child's `x`, `y`, `width` and `height` read the last
layout. `layoutRect(node)` runs the pending layout first, so code that needs
the new geometry at once (keyboard avoidance, a menu anchored to a field)
reads it there.

A prop in a transition or an `animate()` run reads the value it is heading to,
not the value on screen this frame. Layout and focus navigation use that value.

- `onLayout`: called on a node after its layout ran, with the node as `this`
  and as the argument. Use it to position something from the computed sizes.
  Its return value is ignored. An `onLayout` that writes a layout prop lays the
  node out again; if it never settles, layout stops after 8 rounds and warns in
  development.
- `updateLayout()`: lays the node out at once. You rarely need it: write the
  prop and layout follows.
- `updateLayoutOn`: a prop, now optional. Layout runs again whenever its value
  changes. Keep it only for a change layout cannot see.

```tsx
<view display="flex" gap={20} updateLayoutOn={items().length}>
  <For each={items()}>{(item) => <Tile item={item} />}</For>
</view>
```

## Row and Column

`Row` and `Column` are flex containers that also move focus between their
children. See [Row and Column](/primitives/row_column.md).
