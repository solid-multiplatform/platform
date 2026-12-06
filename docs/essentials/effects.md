# Effects

Effects are props that become a shader on the backend node: rounded corners,
borders, shadows and gradients. You set them in JSX or in a style object.

Not every backend draws every effect. Check the [feature matrix](/features.md)
for the target you care about.

## Border, radius and shadow

`borderRadius`, `border` and `shadow` combine into one shader.

```tsx
const card = {
  width: 400,
  height: 240,
  color: 0x253040ff,
  borderRadius: 30,
  border: { width: 10, color: 0x000000ff },
  shadow: { color: 0x00000080, x: 0, y: 8, blur: 24, spread: 0 },
} as const;

<view style={card} />;
```

- `borderRadius`: one number, or an array with one radius per corner.
  `rounded` is an alias.
- `border`: `{ width, color, gap, align }`. `width` is a number or
  `[top, right, bottom, left]`. `align` is `'inside'`, `'outside'` or
  `'center'`.
- `borderTop`, `borderRight`, `borderBottom`, `borderLeft`: a border on one
  side, `{ width, color }`.
- `shadow`: `{ color, x, y, blur, spread }`.

You can pass the same props together through `effects`:

```tsx
<view
  width={400}
  height={240}
  color={0x253040ff}
  effects={{
    rounded: 30,
    border: { w: 4, color: 0xffffffff },
  }}
/>
```

`effects` reads `rounded`, `borderRadius`, `border`, the four side borders and
`shadow`. With a `linearGradient` or `radialGradient` in it, the node takes the
gradient and its `borderRadius` or `rounded`, and the rest is not drawn. Inside
`effects` the border thickness is typed as `w`; the standalone `border` prop
takes `width`.

## Gradients

`linearGradient` and `radialGradient` are props of their own. Each one sets the
node's shader, so a gradient replaces a border or shadow on the same node. Put
the gradient on a child if you need both.

A gradient keeps the node's corner radius. `borderRadius` (or `rounded`) on the
same node masks the gradient, and the node's own colour or image under it, to
the rounded box. It does not matter which of the two is written first, or
whether they are props or in a `style`; an array of radii rounds each corner on
its own.

```tsx
<view
  width={300}
  height={300}
  borderRadius={[24, 24, 0, 0]}
  linearGradient={{ colors: [0x2b3a67ff, 0x0d1220ff], angle: 0 }}
/>
```

The WebGL and Canvas 2D backends both draw it this way
(`packages/platform/tests/webgl/gradient-radius.test.tsx` reads the pixels of
each). The Roku backend takes the same radius; it was not run on a device for
this.

On the WebGL backend a gradient draws at most 9 colours, or 8 on a node with a
corner radius: a fragment shader is only promised 16 uniform vectors. Colours
past that are not drawn, and the renderer logs a warning once.

```tsx
import { deg2Rad } from '@solid-multiplatform/platform';

<view
  width={300}
  height={300}
  linearGradient={{
    angle: deg2Rad(225),
    stops: [0.1, 0.5],
    colors: [0xff0000ff, 0x00000000],
  }}
/>;
```

```tsx
<view
  width={300}
  height={300}
  radialGradient={{
    pivot: [0.5, 0.5],
    w: 300,
    h: 300,
    stops: [0.1, 0.5],
    colors: [0xff0000ff, 0x00000000],
  }}
/>
```

Use as many stops and colors as you like.

For a simple two-color fade you do not need a shader. Use the corner and edge
colors: `colorTop`, `colorBottom`, `colorLeft`, `colorRight`, `colorTl`,
`colorTr`, `colorBl`, `colorBr`.

## A shader by name

`shader` takes a shader the backend made, or a `[type, props]` pair.

```tsx
<view width={300} height={100} shader={['rounded', { radius: 6 }]} />
```

The built-in types are `rounded`, `shadow`, `roundedWithBorder`,
`roundedWithShadow`, `roundedWithBorderWithShadow`, `holePunch`,
`linearGradient` and `radialGradient`. Their prop types are exported from
`@solid-multiplatform/platform/shaders`.

## Cutting through the scene

A `cutout` node erases the scene inside its box. Everything painted before it, by its ancestors and by earlier siblings, is taken away there, and what is behind the canvas shows through. Nodes painted after it are drawn over the cut as usual. This is how a video surface under the scene is seen through a screen that has an opaque background. `holePunch` cannot do it: it only empties its own node.

```tsx
<view color="#101418ff" width={1920} height={1080}>
  <view
    x={160}
    y={90}
    width={1280}
    height={720}
    color="#ffffffff"
    shader={['cutout', { radius: 24 }]}
  />
</view>
```

- The node needs a `color` with alpha; nothing of the colour is drawn. The cut is as strong as the node is opaque, so fading the node's `alpha` opens it gradually.
- `radius` is a number, or four for the corners.
- WebGL and Canvas 2D include `cutout` in `renderer.capabilities.effects` once it is registered. The video surface registers it on demand. To use it on your own nodes, import `Cutout` from `@solid-multiplatform/renderer/shaders` (WebGL) or `@solid-multiplatform/renderer/canvas/shaders` (Canvas 2D) and register it with `renderer.registerShaderType('cutout', Cutout)` on WebGL or `renderer.stage.shManager.registerShaderType('cutout', Cutout)` on Canvas 2D.
- The DOM and Roku renderers omit `cutout` from their declared effects. Keep the scene transparent over a video surface on these backends.

## Turning shaders off

Build with the `SOLIDTV_DISABLE_SHADERS` define set to `true` to drop effect
handling. `SOLIDTV_DISABLE_SHADERS` is a legacy name and will be renamed
before 1.0.
