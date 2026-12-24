# Images

Give any `<view>` a `src`, a width and a height.

```tsx
<view width={200} height={200} src={imageUrl} />
```

A node with a `src` that you set later must also have a visible `color`. A
`<view>` without a `src` at creation is transparent, so set
`color={0xffffffff}` when the image arrives.

## Size

The backend scales the image to the node's width and height. If you do not know
the image's size, set `autosize`. The node then takes the texture's own
dimensions once it loads.

`autosize` does only that. It does not size a container to its children; use
flex for that. It does nothing on `<text>`.

Keep source images as small as you can. If you draw an image at 200 by 200
pixels, the file should be that size or smaller. Large textures cost memory and
upload time on TVs.

## `textureOptions`

- `preload` (`boolean`): load the texture while the node is at alpha 0 or far
  outside the screen.
- `preventCleanup` (`boolean`): never free the texture while unused.
- `flipX`, `flipY` (`boolean`): flip the image.
- `resizeMode`: how the image fits the node. Without it the image stretches.
  - `{ type: 'cover' }` scales and crops to fill. Optional `clipX` and `clipY`
    (0 to 1) set the crop origin.
  - `{ type: 'contain' }` scales to fit without cropping.
- `keepPrevious` (`boolean`): on a `src` change, keep drawing the old image
  until the new one is ready. See [Changing `src`](#changing-src).
- `decodeSize` (`'box'` or `'source'`) and `fade` (milliseconds) are part of
  the contract, but no backend honours them yet (see
  [Capabilities](#capabilities)).

```tsx
<view
  src={props.image}
  width={300}
  height={200}
  textureOptions={{ resizeMode: { type: 'contain' } }}
/>
```

## Changing `src`

When `src` changes, the node shows the new image at once. If the new image is
already in memory, it is drawn in the same frame. Otherwise the node draws its
`placeholderColor` until the new image loads, or nothing when there is no
placeholder colour. A tile that a list reuses for another item therefore never
shows the previous item's image.

Set `textureOptions={{ keepPrevious: true }}` to keep the old image on screen
until the new one is ready instead.

`src={null}` or `src=""` clears the image and the texture together, and the
node lets go of the image at once. Whichever of `src` and `texture` you write
last is what the node shows.

## Loading and failure

Images load asynchronously and can fail. Use `onEvent` to react.

```tsx
import type { ElementNode, NodeProps } from '@solid-multiplatform/platform';

const fallback = './images/fallback.png';

const onEvent = {
  loaded: (node: ElementNode) => {
    node.color = 0xffffffff;
  },
  failed: (node: ElementNode) => {
    node.src = fallback;
  },
};

function Thumbnail(props: NodeProps) {
  return (
    <view
      width={200}
      height={200}
      // Placeholder color while the image loads.
      color={0xff573366}
      {...props}
      onEvent={onEvent}
    />
  );
}
```

`loaded` receives `{ type: 'texture', dimensions: { w, h } }`: the image's
size in source pixels, after the `srcX`, `srcY`, `srcWidth` and `srcHeight`
crop. It fires once for each `src` you set, for an image of any size, 1 pixel
included, and also when the image was already in memory. A `src` you replace
before it loads never reports. An image freed while the node was off screen
and loaded again when it comes back does not report a second time. A colour
texture reports nothing.

`failed` receives `{ type: 'texture', error }`. It fires once for each `src`
you set, and only when the backend has given up, after its retries. If the
image loads later after all, `loaded` follows. `error.reason` says why:

| `reason`        | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| `'http'`        | The server answered with a status other than 2xx. `error.status` has it. |
| `'network'`     | No response.                                                             |
| `'timeout'`     | The request took too long.                                               |
| `'decode'`      | The bytes are not an image the device can decode.                        |
| `'unsupported'` | A format, size or URL scheme the backend cannot load.                    |

A texture from `createTexture` emits `loaded` with `{ w, h }`, `failed` with
the error itself, once and only when final, and `freed`.

WebGL follows the rules above, from [Changing `src`](#changing-src) on, and
its tests hold it to them. The other backends are not held to them yet:
Canvas gives no `reason` and can report a `src` replaced in the same task;
Roku sends `{ type: 'image', dimensions: { width, height } }` and no
`reason`; the jsdom test backend gives no `reason`.

## When an image loads

A node requests its image only while it is visible (alpha above 0) and inside
a band around the screen. On WebGL the band is `boundsMargin`. A node at alpha 0
or far off screen loads nothing until it is shown or comes near, unless its
`textureOptions` set `preload`.

An image no node wants any more stays in memory for a while. When the texture
budget needs room, the backend frees the images that were wanted least
recently. It never frees an image a node is showing.

## The image contract

`SceneNodeProps` and `SceneRenderer` in
`@solid-multiplatform/renderer/contracts` define images for every backend.
Rules R1 to R11 in that file are normative. The cases in
`packages/renderer/conformance/images.ts` check them on each backend whose
conformance suite has image fixtures: WebGL today. Every
member added for images is optional, and a backend says which it implements in
`renderer.capabilities.images`.

The contract also declares these members. No backend implements them yet:

- `placeholderSrc` (a URL or `'thumbhash:<base64>'`) is drawn while `src`
  loads.
- `fallbackSrc` is drawn after `src` fails for good.
- `renderer.prefetchImage(src, box)` warms the cache.
- `renderer.trimMemory(level)` and `renderer.setImageMemoryBudget(bytes)` free
  memory and set the texture budget.
- `renderer.retryImages()` loads again the images whose last failure was
  transient.

`renderer.memoryInfo()` returns the texture budget and its use. On WebGL it
also counts `pending`: the images queued, loading, decoded or waiting for a
retry.

## Capabilities

`renderer.capabilities.images` has one flag for each optional part of the
contract. A flag is true only when the backend implements that part and a test
holds it to it. Today:

| Flag              | WebGL | Canvas | Roku   | DOM (jsdom) |
| ----------------- | ----- | ------ | ------ | ----------- |
| `intrinsicSize`   | true  | absent | absent | false       |
| `placeholderSrc`  | false | absent | absent | false       |
| `fallbackSrc`     | false | absent | absent | false       |
| `placeholderHash` | false | absent | absent | false       |
| `fade`            | false | absent | absent | false       |
| `decodeToSize`    | false | absent | absent | false       |
| `cancel`          | false | absent | absent | false       |
| `prefetch`        | false | absent | absent | false       |
| `trim`            | false | absent | absent | false       |

"Absent" means the backend has no `capabilities.images` yet: treat every flag
as false.

## For host authors

Hosts load image bytes through `Platform.fetch(url, responseType, init)` in
the WebGL renderer. The host owns HTTP caching (`Cache-Control`, `ETag`
revalidation, a disk cache). A failed request rejects with an error made by
`imageError(reason, message, status)` from
`@solid-multiplatform/renderer/platform`. `init.signal` is a
`LoadSignal`: when the renderer abandons a load it calls `signal.onabort`, and
the renderer ignores whatever the request does after that.

## Tinting

`color` multiplies the image. Use the edge colors for a fade.

```tsx
<view
  width={200}
  height={200}
  src={imageUrl}
  colorTop={0xffffffff}
  colorBottom={0x000000ff}
/>
```

## Related

The `Image` primitive from `@solid-multiplatform/platform/primitives` wraps
these patterns.
