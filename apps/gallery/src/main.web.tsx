/**
 * The browser entry: web, and the browser TVs (Tizen, webOS) on the same
 * bundle. Which UI family the app runs as is decided inside `App` from the
 * host's capabilities, not from this target name.
 */
import { Config } from '@solid-multiplatform/platform';
import { tvHost } from '@solid-multiplatform/platform/browser-tv/input';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { installServices } from '@solid-multiplatform/platform/services';
import { App } from './App';
import { fonts } from './fonts';

declare const __GALLERY_TARGET__: 'web' | 'tizen' | 'webos';

const target = __GALLERY_TARGET__;
Config.fontSettings = { fontFamily: 'Roboto', fontSize: 24 };

// The engine `<Video>` plays with in a browser. A function, so the engine is
// loaded when the Watch screen first mounts a video, not at start-up.
installServices({
  videoPlayer: () =>
    import('@solid-multiplatform/video/web').then((m) => m.loadWebVideo()),
});

startApp(
  target === 'web'
    ? webHost({ target, namespace: 'gallery' })
    : tvHost(webHost, { target, namespace: 'gallery' }),
  () => <App />,
  { fonts },
);
