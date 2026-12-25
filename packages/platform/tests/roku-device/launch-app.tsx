// The device check of the Roku launch beacons with `rokuHost({ launch:
// 'manual' })` (hosts/roku/services.ts createRokuLaunch). By launch
// parameters:
//   - none: a loading screen for 2 s (a simulated data load), then the home
//     content, `LAUNCH content shown` and launchReady();
//   - contentId=dialog: first a fake sign-in dialog, marked with
//     launchDialog('start') and, 1.5 s later, launchDialog('end'); then the
//     same load and launchReady();
//   - contentId=playback&url=<stream URL>: a deep link straight into playback,
//     opened at once, with launchReady({ after: 'playback' }); the text
//     changes as playback starts (not with `static=1`).
// The app prints `LAUNCH <what> ms=<since the bundle ran>`; the firmware
// prints `[beacon.signal] |<beacon> ---> Duration(...)` for each beacon.
import { createSignal, onMount, type JSXElement } from 'solid-js';
import { startApp } from '@solid-multiplatform/platform/host';
import {
  launchDialog,
  launchReady,
} from '@solid-multiplatform/platform/launch';
import { rokuHost } from '@solid-multiplatform/platform/roku';
import { useService } from '@solid-multiplatform/platform/services';
import { rokuVideo } from '../../../video/roku.mjs';

const started = Date.now();
const log = (line: string) =>
  console.log(`LAUNCH ${line} ms=${Date.now() - started}`);

/** One query parameter of the launch link (Roku's Hermes has no URL here). */
function param(link: string, name: string): string | undefined {
  for (const pair of link.split('?')[1]?.split('&') ?? []) {
    const at = pair.indexOf('=');
    if (at > 0 && decodeURIComponent(pair.slice(0, at)) === name)
      return decodeURIComponent(pair.slice(at + 1));
  }
  return undefined;
}

function App(): JSXElement {
  const [line, setLine] = createSignal('Loading');
  const show = (text: string) => {
    setLine(text);
    log(text);
  };
  const link = useService('links').initial() ?? '';
  const load = () => {
    show('loading');
    setTimeout(() => {
      show('content shown');
      launchReady();
    }, 2000);
  };
  onMount(() => {
    const content = param(link, 'contentId');
    if (content === 'playback') {
      const url = param(link, 'url');
      if (!url) return show('no url');
      // The host's one video surface, over the whole scene.
      const surface = useService('videoSurface').create();
      surface.place({ x: 0, y: 0, width: 1920, height: 1080 });
      const player = rokuVideo.create(surface);
      // The firmware times AppLaunchComplete to the scene's next render
      // pass: as an app hides its loading screen, this one changes its text
      // when playback starts (`static` in the link leaves it unchanged).
      const still = param(link, 'static') !== undefined;
      player.subscribe((snapshot) => {
        log('STATE ' + snapshot.state);
        if (snapshot.state === 'playing' && !still) setLine('playing');
      });
      launchReady({ after: 'playback' });
      show('opening playback');
      // The stream format follows the URL (an .m3u8 is HLS, else MP4).
      void player.load({ src: url }, { play: true }).then(
        () => log('OPENED'),
        (error: { code?: string }) => log('OPEN_FAILED ' + error.code),
      );
    } else if (content === 'dialog') {
      show('sign-in dialog');
      launchDialog('start');
      setTimeout(() => {
        show('sign-in done');
        launchDialog('end');
        load();
      }, 1500);
    } else load();
  });
  return (
    <view width={1920} height={1080}>
      <text x={120} y={480} width={1680} color="#ffffffff" fontSize={48}>
        {line()}
      </text>
    </view>
  );
}

startApp(rokuHost({ namespace: 'launch', launch: 'manual' }), App);
