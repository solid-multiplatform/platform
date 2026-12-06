import { File, knownFolders } from '@nativescript/core';
import { onMount } from 'solid-js';
import { useViewport } from '@solid-multiplatform/platform/app';
import { startApp } from '@solid-multiplatform/platform/host';
import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';
import type { Player } from '@solid-multiplatform/video/contract';
import { Video } from '@solid-multiplatform/video/scene';

export function mount(plugins, _fonts, _input, host) {
  const output = File.fromPath(
    knownFolders.documents().path + '/plugin-result.txt',
  );
  const progress = File.fromPath(
    knownFolders.documents().path + '/media-progress.txt',
  );
  const path = knownFolders.currentApp().path + '/clip.mp4';
  const source = NSURL.fileURLWithPath(path).absoluteString;
  if (!source) throw new Error('Unable to open the bundled clip URL');
  const phone = host.target === 'ios';
  let player: Player | undefined;
  let failure: unknown;

  async function waitFor(
    condition: () => boolean,
    message: string | (() => string),
    triesLimit = 60,
  ) {
    for (let tries = 0; tries < triesLimit; tries++) {
      if (failure) throw failure;
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(typeof message === 'function' ? message() : message);
  }

  async function check() {
    progress.writeTextSync('started');
    const result = await plugins.greeting.run();
    await waitFor(
      () => player?.snapshot.state === 'paused',
      'AVPlayer did not load the clip',
    );
    const playing = player!;
    progress.writeTextSync('opened');
    if (phone) await playing.setBackgroundAudio(true);
    await playing.play();
    await waitFor(
      () => playing.snapshot.position > 0.25,
      'No AVPlayer progress',
    );
    progress.writeTextSync('advanced');

    if (phone) {
      await playing.seek(0);
      await playing.play();
      progress.writeTextSync('awaiting background');
      await waitFor(
        () => UIApplication.sharedApplication.applicationState === 2,
        () =>
          `The simulator did not leave the video app (state=${UIApplication.sharedApplication.applicationState})`,
        200,
      );
      const before = playing.snapshot.position;
      await waitFor(
        () => playing.snapshot.position > before + 0.25,
        () =>
          `AVPlayer stopped advancing in the background (before=${before.toFixed(2)}, pos=${playing.snapshot.position.toFixed(2)}, state=${playing.snapshot.state}, dur=${playing.snapshot.duration})`,
      );
      progress.writeTextSync('background advanced');
    }

    await playing.pause();
    await playing.seek(2);
    await playing.stop();
    progress.writeTextSync('seek complete');
    output.writeTextSync(result);
  }

  try {
    return startApp(nativeHost({ form: phone ? 'ios' : 'tvOS', host }), () => {
      onMount(() => {
        void check().catch((error) => output.writeTextSync(String(error)));
      });
      return (
        <view
          width={useViewport().width}
          height={useViewport().height}
          color={0xff0000ff}
        >
          <Video
            src={{ src: source, type: 'video/mp4' }}
            x={12}
            y={12}
            width={220}
            height={124}
            onPlayer={(current) => (player = current)}
            onError={(error) => (failure = error)}
          />
        </view>
      );
    });
  } catch (error) {
    output.writeTextSync(String((error as Error)?.stack ?? error));
    throw error;
  }
}
