import { startApp } from '@solid-multiplatform/platform/host';
import { installServices } from '@solid-multiplatform/platform/services';
import { desktopHost } from '@solid-multiplatform/host-desktop';
import type { Player } from '../../../video/contract.mjs';
import { desktopVideo } from '../../../video/desktop-runtime.mjs';
import { Video } from '../../../video/scene.mjs';

const providers = desktopVideo();
if (!providers.videoPlayer)
  throw new Error('libmpv is required to test desktop video');
installServices(providers);
let player!: Player;

function App() {
  return (
    <Video
      x={100}
      y={100}
      width={160}
      height={90}
      src="./green.webm"
      autoplay
      onPlayer={(value) => {
        player = value;
      }}
      onError={(error) => {
        console.error(error);
        __solid.exit(1);
      }}
    />
  );
}

const stop = startApp(desktopHost(), App);
const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function seekWhilePaused() {
  await player.pause();
  await player.setRate(1.25);
  await player.setVolume(0.5);
  await player.setMuted(true);
  await player.seek(2);
  const deadline = performance.now() + 2_000;
  while (Math.abs(player.snapshot.position - 2) > 0.15) {
    if (performance.now() >= deadline)
      throw new Error('seek to two seconds was not reported');
    await pause(20);
  }
  const { state, rate, volume, muted } = player.snapshot;
  if (state !== 'paused' || rate !== 1.25 || volume !== 0.5 || !muted)
    throw new Error(
      'desktop playback controls were not reflected in the snapshot',
    );
}

async function run() {
  const gl = __solid.gl!;
  const layout = __solid.window!.size();
  const ratio = layout.pixelWidth / layout.width;
  const pixel = new Uint8Array(4);
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    gl.readPixels(
      Math.round(180 * ratio),
      Math.round(layout.pixelHeight - 145 * ratio),
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixel,
    );
    if (
      pixel[1]! > 220 &&
      pixel[0]! < 40 &&
      pixel[2]! < 40 &&
      player?.snapshot.state === 'playing'
    ) {
      await seekWhilePaused();
      await pause(250);
      const before = __solid.stats().frames;
      await pause(250);
      if (__solid.stats().frames !== before)
        throw new Error('paused desktop video scheduled a frame');
      print(
        'Desktop Video rendered green, applied playback controls, and paused at rest',
      );
      (stop as (() => void) | undefined)?.();
      __solid.exit(0);
      return;
    }
  }
  throw new Error(
    `Desktop Video did not show a green frame (last pixel ${pixel.join(',')})`,
  );
}

run().catch((error) => {
  console.error(error);
  __solid.exit(1);
});
