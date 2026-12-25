# Images

Give any `<view>` a `src`, a width and a height.

```tsx
<view width={200} height={200} src={imageUrl} />
```

A `<view>` with no `color` of its own is white while it has a `src` and
transparent without one, and follows `src` as it comes and goes. A `color` you
set is kept: it tints the image, and a node whose `src` you clear draws a
rectangle of that colour.

## Size

The backend scales the image to the node's width and height. If you do not know
the image's size, set `autosize`. The node then takes the texture's own
dimensions once it loads.

`autosize` does only that. It does not size a container to its children; use
flex for that. It does nothing on `<text>`.

Keep source images as small as you can. If you draw an image at 200 by 200
pixels, the file should be that size or smaller. WebGL decodes a large image at
the size it is drawn (see [Decode size](#decode-size)), but the device still
downloads and decodes every byte of the file. The other backends keep the whole
image in memory.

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
- `decodeSize`: `'box'` (the default) decodes the image at the size the node
  draws it, `'source'` at the file's own size. WebGL honours it where the
  platform can resize a decode (see [Decode size](#decode-size)).
- `fade` (milliseconds) is part of the contract, but no backend honours it yet
  (see [Capabilities](#capabilities)).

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
`placeholderSrc` image if that is ready, else its `placeholderColor`, else
nothing, until the new image loads. A tile that a list reuses for another item
therefore never shows the previous item's image.

Set `textureOptions={{ keepPrevious: true }}` to keep the old image on screen
until the new one is ready instead.

`src={null}` or `src=""` clears the image and the texture together, and the
node lets go of the image at once. Whichever of `src` and `texture` you write
last is what the node shows.

## Loading and failure

Images load asynchronously and can fail. The node can draw something else
meanwhile (see [Placeholder and fallback](#placeholder-and-fallback)); use
`onEvent` to react.

```tsx
import type { NodeProps, OnEvent } from '@solid-multiplatform/platform';

const onEvent: OnEvent = {
  loaded: (node, payload) => {
    console.log('loaded', payload?.dimensions);
  },
  failed: (node, payload) => {
    console.log('failed', payload?.error);
  },
};

function Thumbnail(props: NodeProps) {
  return (
    <view
      width={200}
      height={200}
      placeholderColor={0x202020ff}
      fallbackSrc="./images/fallback.png"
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

## Placeholder and fallback

- `placeholderSrc` (a URL) is drawn while `src` loads, once it has loaded
  itself, in place of `placeholderColor` (not over it: a `contain`
  placeholder leaves the rest of the box empty). It is fitted by its own size
  with the node's `resizeMode`, never sizes the node, and is requested before
  `src`. A
  placeholder that many nodes share is loaded once and stays while any of them
  still waits for its image.
- `fallbackSrc` (a URL) is drawn after `src` failed for good: from the frame
  after `failed` when it is in memory, else once it loads, with
  `placeholderColor` meanwhile. Without it the placeholder stays. A new `src`
  starts again from the placeholder.
- Neither reports `loaded` or `failed`; a placeholder or fallback that fails
  to load leaves the node on its `placeholderColor`.

WebGL draws both. Canvas draws `fallbackSrc` but not `placeholderSrc`. The
jsdom test backend stores both and draws neither. Roku does not read them yet;
its nodes still take their own `placeholder` and `fallback` props.

The `Image` primitive sets these props for you:

```tsx
<Image src={poster} placeholder={blur} fallback={missing} fit="cover" />
```

## Inline SVG

An SVG document in a `data:image/svg+xml` URL, percent-encoded or base64, is
drawn like a `.svg` file on WebGL and Canvas (the `Svg` primitive builds one
from a string). Desktop decodes no SVG, and Roku loads no `data:` URL.

WebGL rasterizes an SVG at the node's size times the current device pixel
ratio, and again at the larger size when a node grows by more than a quarter.
The raster keeps the SVG's aspect ratio, so `cover` and `contain` fit it as they
fit any image, and `loaded` and `autosize` report the SVG's own size (its `width`
and `height`), not the raster's. An SVG loaded by no node (`createTexture` and
`load()`), or for an `autosize` node, is rasterized at its own size times that
ratio. When `renderer.resize(w, h, dpr)` raises the ratio, an SVG drawn at a
node's size is rasterized again at the new one (a lower ratio keeps the raster).

## When an image loads

A node requests its image only while it is visible (alpha above 0) and inside
a band around the screen. On WebGL the band is `boundsMargin`. A node at alpha 0
or far off screen loads nothing until it is shown or comes near, unless its
`textureOptions` set `preload`.

An image no node wants any more stays in memory for a while. When the texture
budget needs room, the backend frees the images that were wanted least
recently. It never frees an image a node is showing.

## Memory and frame budget

These are WebGL's. Canvas and Roku have their own (see
[Capabilities](#capabilities)).

**Uploads keep the frame.** A decoded image goes to the GPU after a frame is
drawn. A frame in which something moves is busy: a renderer animation runs,
or a node was moved by a write (a finger drag writes positions every frame).
An image that arrives and sizes its node (`contain`, `autosize`) moves
nothing, so a still screen of such images fills at the idle rate.
A busy frame uploads at most `busyUploadPixels` pixels (default 262144, a
512 x 512 image). Its first upload may be twice that. A larger image waits at
most 8 busy frames, then goes up alone in its frame. A frame in which nothing
moves uploads until `textureProcessingTimeLimit` ms have passed (default 25),
but never for more than three quarters of a frame (12.5 ms at 60 Hz). So a
poster wall that scrolls under a finger gets two 256 x 384 posters a frame,
and the rest go up within a few frames once it stops.

**Decodes cannot run ahead of uploads.** Images decoded and not yet uploaded
count in `memoryInfo().memUsed` and are reported as `decodedBytes`. While they
exceed `textureMemory.decodedBacklogBytes`, no new image load starts. The
default is a quarter of the budget, at most 32 MB. Loads already decoding
still finish, so the backlog can pass the limit by up to
`imageDecodeConcurrency` images (14 by default).

### Decode size

On WebGL an image is decoded at the size it is drawn, not at the size of its
file, when the platform's `createImageBitmap` can resize (a check when the
renderer starts; `capabilities.images.decodeToSize` says whether it can). A
1000 x 1500 poster in a 200 x 300 node takes 0.29 MB of texture memory instead
of 6.6 MB. What the app sees does not change: `loaded`, `autosize`, `contain`,
the `srcX`/`srcY`/`srcWidth`/`srcHeight` crop and `SubTexture` regions are in
the file's pixels.

- **The size.** The node's width and height times the device pixel ratio (not
  its scale: a focus zoom decodes nothing again). `cover` and no `resizeMode`
  cover that box, `contain` fits in it. The scale is rounded up to a power of
  1.25, so that a small size change decodes nothing again. An image is never
  decoded larger than its file, and never larger than the GPU's
  `MAX_TEXTURE_SIZE` on either side: a 9000 x 100 strip goes up at 4096 x 46
  where that is 4096.
- **The file's size.** The decoder reads it from the PNG, JPEG, WebP or GIF
  header first and decodes once at the target size. An image whose EXIF data may
  turn it (a JPEG with orientation 5 to 8, a PNG or WebP with any EXIF), or a
  format whose header it does not read, is decoded whole and then resized, so it
  is never distorted.
- **Whole decodes.** An `autosize` node, a node with no width or no height yet,
  `decodeSize: 'source'`, a `SubTexture`'s sheet, and an image loaded by no node
  are decoded at the file's size (still within `MAX_TEXTURE_SIZE`). Give an image
  its size before it is shown: a decode never shrinks later.
- **A node that grows** past its size's step, or a higher device pixel ratio
  after `renderer.resize`, gets a larger decode in the background. The node
  draws the smaller one until the larger one is on the GPU, then switches in
  the same texture: no blank frame, no second `loaded`.
  A decode never shrinks while the image is in memory; once freed, it is
  decoded for the nodes that want it then.
- **Mipmaps.** On WebGL2 an image decoded at its file's size and drawn at less
  than half of it gets mipmaps (a third more memory), so it does not shimmer
  when it moves. A decode at the drawn size needs none. WebGL1 has no
  mipmaps for images.
- **Without resize** (`decodeToSize` false) every image is decoded at its
  file's size, and one larger than `MAX_TEXTURE_SIZE` fails with
  `reason: 'unsupported'`.

**Decoding stays off the UI thread.** Images decode in the image worker or
with the platform's `createImageBitmap`. A decode has no deadline. One that
fails fails the image (`reason: 'decode'`); it is never decoded again through
an `<img>` element, whose decode would run on the UI thread. Only a platform
with no `createImageBitmap` at all uses `<img>`.

**The budget follows the device.** `textureMemory.criticalThreshold` is the
budget (default 200 MB); past it a cleanup frees unwanted images down to
`targetThresholdLevel` of it. If the app sets no
`textureMemory.criticalThreshold`, `mountApp` sets the budget once to
`imageMemoryBudget()` from `@solid-multiplatform/platform`, when that is lower:

- When the host reports the memory the app may use (`appLimitMb`; no host
  reports it yet), 30 % of it, 20 % on a low-memory device, from 48 MiB to
  512 MiB.
- Otherwise, when it reports the device's memory (`deviceMemoryGb`), 48 MiB a
  GiB, from 64 MiB to 512 MiB, three quarters of that on a low-memory device.
- Otherwise the renderer's default stays.

Both slopes are starting points that device measurements will settle.

**Memory pressure frees memory.** When the host's memory service reports
pressure (iOS and tvOS memory warnings today; Android does not report it
yet), `mountApp` calls `trimImageMemory(level)` on a backend that implements
`trimMemory`. You can call it yourself, or the renderer's methods:

- `renderer.trimMemory('moderate')` frees every uploaded image no node wants
  now, without waiting for the grace period that holds a cleanup back for
  2 s. `'critical'` also drops the decoded images nobody waits for any more.
  Neither frees an image a node shows.
- `renderer.setImageMemoryBudget(bytes)` sets the budget and frees down to
  it. It is kept: a later `setOptions({ textureMemory })` leaves it.

## The image contract

`SceneNodeProps` and `SceneRenderer` in
`@solid-multiplatform/renderer/contracts` define images for every backend.
Rules R1 to R11 in that file are normative. The cases in
`packages/renderer/conformance/images.ts` check them on each backend whose
conformance suite has image fixtures: WebGL today. Every
member added for images is optional, and a backend says which it implements in
`renderer.capabilities.images`.

`renderer.trimMemory(level)` and `renderer.setImageMemoryBudget(bytes)` free
memory and set the texture budget on WebGL (see
[Memory and frame budget](#memory-and-frame-budget)). The contract also
declares these members. No backend implements them yet:

- `'thumbhash:<base64>'` as a `placeholderSrc`.
- `renderer.prefetchImage(src, box)` warms the cache.
- `renderer.retryImages()` loads again the images whose last failure was
  transient.

`renderer.memoryInfo()` returns the texture budget and its use. On WebGL it
also counts `pending`, the images queued, loading, decoded or waiting for a
retry, and `decodedBytes`, the decoded images waiting for upload (part of
`memUsed`). `imageStats()` from `@solid-multiplatform/platform` returns it with
`available: true`, or `{ available: false, reason }` on a backend that reports
no image memory (Canvas, jsdom). Roku reports the channel's memory, not its
textures', and counts no `pending`.

## Capabilities

`renderer.capabilities.images` has one flag for each optional part of the
contract. A flag is true only when the backend implements that part and a test
holds it to it. Today:

| Flag              | WebGL | Canvas | Roku   | DOM (jsdom) |
| ----------------- | ----- | ------ | ------ | ----------- |
| `intrinsicSize`   | true  | true   | absent | false       |
| `placeholderSrc`  | true  | false  | absent | false       |
| `fallbackSrc`     | true  | true   | absent | false       |
| `placeholderHash` | false | false  | absent | false       |
| `fade`            | false | false  | absent | false       |
| `decodeToSize`    | true¹ | false  | absent | false       |
| `cancel`          | false | false  | absent | false       |
| `prefetch`        | false | false  | absent | false       |
| `trim`            | true  | false  | absent | false       |

"Absent" means the backend has no `capabilities.images` yet: treat every flag
as false.

¹ Where the platform's `createImageBitmap` resizes: checked when the renderer
starts, so the flag is false until the first image has loaded. Chromium
resizes (tested), and so does Android TV (checked on an emulator: 48 posters of
512 x 768 at 140 x 210 took 9 MiB of textures instead of 106). The desktop host
refuses a resize today and reports false; other hosts report what the check
finds on the device.

## For host authors

Hosts load image bytes through `Platform.fetch(url, responseType, init)` in
the WebGL renderer. The host owns HTTP caching (`Cache-Control`, `ETag`
revalidation, a disk cache). A failed request rejects with an error made by
`imageError(reason, message, status)` from
`@solid-multiplatform/renderer/platform`. `init.signal` is a
`LoadSignal`: when the renderer abandons a load it calls `signal.onabort`, and
the renderer ignores whatever the request does after that.

`Platform.createImageBitmap(source, options)` decodes. To decode at the drawn
size it must honour `resizeWidth`, `resizeHeight` and `resizeQuality: 'medium'`
in its options, for a Blob and for an `ImageBitmap` source. The renderer checks
this once at startup by decoding a 2 x 2 PNG to 1 x 1. A host that cannot
resize may throw or reject when asked to: images are then decoded at their
file's size.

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

The [`Image`](../primitives/image.md) primitive from
`@solid-multiplatform/platform/primitives` maps `src`, `placeholder`,
`fallback`, `fit` and `focalPoint` onto these props.
