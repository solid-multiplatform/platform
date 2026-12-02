/**
 * The browser engine as the `videoPlayer` service: the vendored player on a
 * `<video>` element of its own, inside the host's surface. Importing this
 * module loads the browser engine (hls.js, mediabunny), so install it as a
 * function: `videoPlayer: () => import('@solid-multiplatform/video/web')
 * .then((m) => m.webVideo)`.
 */
import { adaptPlayer } from './adapt.mjs';
import { createPlayer } from './upstream/index.js';

export const webVideo = {
  create(surface) {
    const video = document.createElement('video');
    video.playsInline = true;
    video.style.cssText =
      'display:block;width:100%;height:100%;object-fit:contain;background:#000';
    surface.container.append(video);
    const player = adaptPlayer(createPlayer({ platform: 'html5', video }));
    const dispose = player.dispose;
    player.dispose = () => dispose().finally(() => video.remove());
    return player;
  },
};
