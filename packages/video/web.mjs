/**
 * The browser engine as the `videoPlayer` service: the vendored player on a
 * `<video>` element of its own, inside the host's surface. Importing this
 * module loads the browser engine (hls.js, mediabunny), so install it as a
 * function: `videoPlayer: () => import('@solid-multiplatform/video/web')
 * .then((m) => m.webVideo)`.
 *
 * Rate and picture-in-picture are the element's own, which is why the
 * engine has its own element: the vendored player knows neither.
 */
import { adaptPlayer } from './adapt.mjs';
import { PlayerError } from './contract.mjs';
import { createPlayer } from './upstream/index.js';
import { browserKeySystems, ProtectedBrowserEngine } from './browser-drm.mjs';

function browserVideo(keySystems) {
  return {
    create(surface) {
      const video = document.createElement('video');
      video.playsInline = true;
      video.style.cssText =
        'display:block;width:100%;height:100%;object-fit:contain;background:#000';
      surface.container.append(video);
      const features = {
        rate: {
          set(rate) {
            // A load puts the rate back to the default one: set both.
            video.defaultPlaybackRate = rate;
            video.playbackRate = rate;
          },
        },
      };
      if (document.pictureInPictureEnabled && video.requestPictureInPicture)
        features.pip = {
          enter: () =>
            video.requestPictureInPicture().then(
              () => {},
              (error) => {
                // Outside a user's gesture, or with the feature disabled.
                throw new PlayerError('not-allowed', error.message, error);
              },
            ),
          exit: () =>
            document.pictureInPictureElement === video
              ? document.exitPictureInPicture()
              : undefined,
          // Fires for the browser's own close button too.
          subscribe(listener) {
            const entered = () => listener(true);
            const left = () => listener(false);
            video.addEventListener('enterpictureinpicture', entered);
            video.addEventListener('leavepictureinpicture', left);
            return () => {
              video.removeEventListener('enterpictureinpicture', entered);
              video.removeEventListener('leavepictureinpicture', left);
            };
          },
        };
      let engine;
      if (keySystems?.size) {
        let onSourceError;
        engine = new ProtectedBrowserEngine(video, keySystems, (error) =>
          onSourceError?.(error),
        );
        features.drm = [...keySystems.keys()];
        features.sourceErrors = {
          subscribe(listener) {
            onSourceError = listener;
            return () => {
              onSourceError = undefined;
            };
          },
        };
      } else engine = createPlayer({ platform: 'html5', video });
      const player = adaptPlayer(engine, features);
      const dispose = player.dispose;
      player.dispose = () => dispose().finally(() => video.remove());
      return player;
    },
  };
}

export const webVideo = browserVideo();

let protectedVideo;
/** Probe the browser's actual EME key systems before installing the port. */
export function loadWebVideo() {
  return (protectedVideo ??= browserKeySystems().then(browserVideo));
}
