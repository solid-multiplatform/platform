/**
 * The native desktop entry: the same scene in the Rust window. Built with
 * the host's bundler:
 *
 *   node packages/host-desktop/cli/index.mjs build src/main.desktop.tsx \
 *     --out dist/desktop --assets ../../packages/platform/bench/public/fonts --assets public/media
 */
import { Config } from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { installServices } from '@solid-multiplatform/platform/services';
import { desktopHost } from '@solid-multiplatform/host-desktop';
import { desktopVideo } from '@solid-multiplatform/video/desktop-runtime';
import { App } from './App';

Config.fontSettings = { fontFamily: 'Roboto', fontSize: 24 };
installServices(desktopVideo());

startApp(desktopHost({ id: 'gallery', title: 'Sona' }), () => <App />, {
  fonts: [
    {
      type: 'msdf',
      fontFamily: 'Roboto',
      aliases: ['Roboto500'],
      atlasUrl: './fonts/Roboto-Regular.msdf.png',
      atlasDataUrl: './fonts/Roboto-Regular.msdf.json',
    },
    {
      type: 'msdf',
      fontFamily: 'Roboto700',
      aliases: ['Roboto900'],
      atlasUrl: './fonts/Roboto-Bold.msdf.png',
      atlasDataUrl: './fonts/Roboto-Bold.msdf.json',
    },
  ],
});
