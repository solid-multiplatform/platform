# Video

`@solid-multiplatform/video` is the optional playback package. An app talks to one interface on every target, the **player contract**, and a different engine does the work on each: Media3 on Android, AVPlayer on iOS and tvOS, the SceneGraph `Video` node on Roku, the browser players on the web, Tizen and Vizio.

Which target plays what, and how that was checked, is in the [feature matrix](/features.md). The contract does not change that: a capability an engine does not have is reported as absent, not hidden.

This page describes the contract. The `<Video>` scene component, picture-in-picture and background audio are built on it and are not in the package yet; until they are, an engine reports `pip`, `autoPip` and `backgroundAudio` as `false`.

## Get a player

Each target has a factory for its engine. `adaptPlayer` puts the engine behind the contract:

```ts
import { adaptPlayer } from '@solid-multiplatform/video/adapt';
import { createAndroidPlayer } from '@solid-multiplatform/video/android';

const player = adaptPlayer(createAndroidPlayer(host.root));
```

The same call takes `createApplePlayer` (`/apple`), `createRokuPlayer` (`/roku`) and `createPlayer` from the package root (web, Tizen, Vizio). The engine belongs to the player from then on: use it and dispose it through the player only.

## Play something

```ts
await player.load({ src: 'https://example.com/film.m3u8', startAt: 42 });
await player.play();

const stop = player.subscribe((snapshot) => {
  console.log(snapshot.state, snapshot.position, snapshot.duration);
});

await player.pause();
await player.seek(120);
await player.dispose();
stop();
```

- `load` resolves when the source can play. It is paused, at `startAt` or at the start. Loading again releases the source before.
- Every method returns a promise. It resolves when the engine has accepted the command. The snapshot shows the result when the engine gets there, which on some engines is a moment later.
- `play` at the end of a source starts it again from the beginning.
- `stop` releases the source; the player is `idle` and can load again. `dispose` releases the engine; after it every call but `dispose` rejects.

A source is the media itself:

| Field     | Meaning                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------- |
| `src`     | The URL of a file or a manifest.                                                                    |
| `type`    | The MIME type, when the URL's extension does not say: `application/vnd.apple.mpegurl`, `video/mp4`. |
| `headers` | Request headers for the media. Needs the `headers` capability.                                      |
| `drm`     | A licence per key system: `{ widevine: { licenseUrl } }`. Needs that system in `capabilities.drm`.  |
| `startAt` | Where to start, in seconds.                                                                         |
| `live`    | A live stream.                                                                                      |

## The snapshot

`player.snapshot` is everything there is to know about the player. It is immutable: a change makes a new object, and `subscribe` calls its listener once for each new one. The listener is not called at the time of subscribing; read `player.snapshot` for the current value. In a component:

```tsx
const [snapshot, setSnapshot] = createSignal(player.snapshot);
onCleanup(player.subscribe(setSnapshot));
```

| Field                                    | Meaning                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `state`                                  | `idle`, `loading`, `playing`, `paused`, `buffering`, `ended`, `error`, `disposed`             |
| `position`, `duration`, `buffered`       | Seconds. `duration` is `null` while unknown and for a live stream.                            |
| `seekable`, `live`                       | What the loaded source allows.                                                                |
| `rate`, `volume`, `muted`                | What the app set. They are kept across sources.                                               |
| `audioTracks`, `textTracks`, `qualities` | What the source offers. Tracks the device cannot play are not listed.                         |
| `audioTrack`, `textTrack`, `quality`     | The selected ids. `textTrack` is `null` with captions off, `quality` when the engine chooses. |
| `pip`, `autoPip`, `backgroundAudio`      | Whether the video is in a picture-in-picture window, and the two settings.                    |
| `error`                                  | `{ code, message }` while `state` is `error`.                                                 |

A player that is not playing schedules nothing: no timer and no poll runs while it is loaded and paused, or idle.

## Capabilities

`player.capabilities` says what this engine can do on this device. Read it before offering a control:

```tsx
<Show when={player.capabilities.pip}>
  <Button onPress={() => player.enterPip()}>Picture in picture</Button>
</Show>
```

| Capability        | Method it gates       |
| ----------------- | --------------------- |
| `rate`            | `setRate`             |
| `volume`          | `setVolume`           |
| `mute`            | `setMuted`            |
| `audioTracks`     | `selectAudioTrack`    |
| `textTracks`      | `selectTextTrack`     |
| `quality`         | `selectQuality`       |
| `headers`         | `load` with `headers` |
| `drm` (a list)    | `load` with `drm`     |
| `pip`             | `enterPip`, `exitPip` |
| `autoPip`         | `setAutoPip`          |
| `backgroundAudio` | `setBackgroundAudio`  |

A gated method on an engine without the capability rejects with a `CapabilityError`, in any state, and changes nothing. `error.capability` is the key in the table.

## Errors

Two kinds, both rejections:

- `CapabilityError`: the engine never does this on this device. It matches `capabilities`.
- `PlayerError`: this operation failed. `error.code` says why, and `error.cause` is the engine's own error.

| Code                 | Meaning                                                          |
| -------------------- | ---------------------------------------------------------------- |
| `aborted`            | A later `load`, `stop` or `dispose` took this operation's place. |
| `invalid-state`      | No source is loaded, or the player is disposed.                  |
| `unsupported`        | The loaded source cannot do this: no such track, not seekable.   |
| `network`            | The connection failed.                                           |
| `unauthorized`       | The origin refused the request.                                  |
| `not-found`          | The URL no longer serves the media: missing, or expired.         |
| `unsupported-format` | The device cannot decode the container or a codec.               |
| `autoplay-blocked`   | The browser allows playback only from a user gesture.            |
| `engine-unavailable` | The engine is not part of this build.                            |
| `load-failed`        | The engine could not open or play the source and said no more.   |
| `seek-failed`        | The position is not a number, or the engine could not seek.      |
| `unknown`            | Anything else.                                                   |

A `load` that fails leaves the player in `error` with the same code in `snapshot.error`. An `aborted` operation changes nothing: something newer is already in its place.

```ts
import {
  CapabilityError,
  PlayerError,
} from '@solid-multiplatform/video/contract';

try {
  await player.load(source);
} catch (error) {
  if (error instanceof PlayerError && error.code === 'aborted') return;
  throw error;
}
```

`CapabilityError` here has the name and the `capability` field of the platform's (`@solid-multiplatform/platform/services`), but it is this package's own class: the video package does not depend on the platform package. Import it from `@solid-multiplatform/video/contract` for `instanceof`, or test `error.name === 'CapabilityError'`.

## Test with the fake player

`createFakePlayer` is a player with no engine. It has every capability unless told otherwise, and its clock moves only when the test says so:

```ts
import { createFakePlayer } from '@solid-multiplatform/video/fake';

const player = createFakePlayer({
  duration: 60,
  textTracks: [{ id: 'en', label: 'English' }],
  capabilities: { pip: false },
  failures: { 'https://example.test/gone.mp4': 'not-found' },
});
await player.load({ src: 'https://example.test/film.mp4' });
await player.play();
player.advance(5);
// player.snapshot.position === 5
```

## Check an engine

`playerConformance` returns the cases every player passes, as plain `{ name, run }` objects for any test runner:

```ts
import { playerConformance } from '@solid-multiplatform/video/conformance';

for (const c of playerConformance(harness)) test(c.name, c.run);
```

The harness gives a fresh player, a source that plays, one that cannot be loaded, and `elapse(seconds)`: wait that long on a real engine, step the clock on a simulated one. With `scheduled()`, the suite also checks that a paused player holds no timer. In this repository the cases run against the fake player, against `NativePlayer` with a simulated driver (`packages/video/tests/contract.test.mjs`) and against the Roku adapter with a simulated host bridge (`packages/platform/tests/roku-video-contract.test.mjs`).
