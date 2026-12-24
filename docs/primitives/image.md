# Image

`Image` is a `<view>` with image props. The backend draws the placeholder,
the fallback and the fit (see [Images](../essentials/images.md)); `Image` only
maps its props onto the node's and keeps no state. It costs what a `<view>`
with a `src` costs.

```tsx
import { Image } from '@solid-multiplatform/platform/primitives';

export const Poster = (props: { url: string; title: string }) => (
  <Image
    src={props.url}
    placeholder="./assets/placeholder.png"
    placeholderColor="#202020ff"
    fallback="./assets/fallback.png"
    fit="cover"
    focalPoint={{ x: 0.5, y: 0 }}
    width={185}
    height={278}
    ariaLabel={props.title}
  />
);
```

## Props

`Image` accepts every `<view>` prop, plus:

- `src` (`string | null`): the image. `null`, `''` or no `src` draws the
  placeholder as the image, else a rectangle of `placeholderColor`, else
  nothing.
- `placeholder` (`string`): an image drawn while `src` loads. It is fitted by
  its own size and never sizes the node.
- `placeholderColor` (`number` or an 8-digit hex `string`): a colour drawn
  while `src` loads and no placeholder image is ready (not under one: a
  `contain` placeholder leaves the rest of the box empty), and over the whole
  node when there is neither a `src` nor a `placeholder`.
- `fallback` (`string`): an image drawn once `src` has failed for good, after
  the backend's retries.
- `fit` (`'cover' | 'contain' | 'fill'`, default `'cover'`): `cover` fills
  the node and crops, `contain` fits inside it, centred, `fill` stretches.
- `focalPoint` (`{ x, y }`, 0 to 1 from the left and from the top, default
  `{ x: 0.5, y: 0.5 }`): what `cover` keeps when it crops.
- `decodeSize` (`'box' | 'source'`): see `textureOptions.decodeSize`.
- `keepPrevious` (`boolean`): on a `src` change, keep drawing the old image
  until the new one is ready.
- `onLoad(node, { type, dimensions })` and `onError(node, { type, error })`:
  the node's `onEvent.loaded` and `onEvent.failed`. They report `src` only,
  never the placeholder or the fallback, not even a placeholder drawn as the
  image for want of a `src`. A handler in `onEvent` for the same event still
  runs, first, and hears the node's own events.

`color` tints the image (white by default). For screen readers, set
`ariaLabel`, as on any node; `Image` has no `alt` prop.

## Behavior

- When `src` changes, the node draws its placeholder image if it is ready,
  else `placeholderColor`, else nothing, until the new image is ready. With
  `keepPrevious` it keeps the old image instead.
- When `src` fails for good, `onError` runs once and the fallback replaces
  the placeholder once it has loaded. Without a fallback the placeholder
  stays.
- A new `src` after a failure starts again from the placeholder: the fallback
  belongs to the `src` that failed.
- A placeholder that many tiles share is loaded once and stays in memory
  while any tile still waits for its image.

## Backends

WebGL draws `placeholder` and `fallback`. Canvas draws `fallback` but not
`placeholder` (it shows `placeholderColor` instead). On Roku and in the jsdom
test backend the node stores both and draws neither: Roku's own
`placeholder` and `fallback` props are not wired to them yet.
`renderer.capabilities.images` says which a backend draws.
