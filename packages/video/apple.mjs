import { View } from '@nativescript/core';
import { NativePlayer, PlayerOperationError } from './native.mjs';
import { adaptPlayer } from './adapt.mjs';
import { PlayerError } from './contract.mjs';

function playbackAccepted(reason) {
  if (reason) throw new PlayerError('not-allowed', String(reason));
}

export function createApplePlayer(
  root,
  { target = 'ios', bounds, controls } = {},
) {
  return new NativePlayer(
    target,
    'avplayer',
    (request, emit) => {
      if (typeof SolidPlayback === 'undefined')
        throw new PlayerOperationError(
          'engine-unavailable',
          'The app must compile SolidPlayback.swift',
        );
      const native = SolidPlayback.make();
      class Surface extends View {
        createNativeView() {
          return native;
        }
      }
      const view = new Surface();
      if (bounds) {
        view.horizontalAlignment = 'left';
        view.verticalAlignment = 'top';
        Object.assign(view, {
          marginLeft: bounds.x,
          marginTop: bounds.y,
          width: bounds.width,
          height: bounds.height,
        });
      }
      root.insertChild(view, 0);
      controls?.attach(native);
      native.observe((state, position, duration) => {
        if (state === 'error') {
          emit({
            state,
            error: new PlayerOperationError(
              'prepare-failed',
              'AVPlayer item failed',
            ).toFailure(),
          });
          return;
        }
        emit({
          state,
          time: {
            positionSeconds: position,
            durationSeconds: duration > 0 ? duration : null,
          },
        });
      });
      const tracks = () => emit({ tracks: JSON.parse(native.tracksJSON()) });
      function select(kind, id) {
        if (!native.selectKindIdentifier(kind, id))
          throw new PlayerOperationError(
            'unsupported-operation',
            'Unavailable media track',
          );
        tracks();
      }
      return {
        async prepare(url) {
          const fairPlay =
            request.drm?.system === 'fairplay' && request.drm.license;
          if (fairPlay && !fairPlay.certificateUrl)
            throw new PlayerOperationError(
              'unsupported-operation',
              'FairPlay requires a certificateUrl',
            );
          await new Promise((resolve, reject) => {
            const complete = (error) =>
              error
                ? reject(
                    new PlayerOperationError('prepare-failed', String(error)),
                  )
                : resolve();
            if (fairPlay)
              native.prepareFairPlayURLCertificateURLLicenseURLHeadersJSONCompletion(
                url,
                fairPlay.certificateUrl,
                fairPlay.licenseUrl,
                JSON.stringify(fairPlay.headers ?? {}),
                complete,
              );
            else native.prepareURLCompletion(url, complete);
          });
          tracks();
        },
        play: () => playbackAccepted(native.play()),
        pause: () => native.pause(),
        seek: (s) =>
          new Promise((resolve, reject) =>
            native.seekSecondsCompletion(s, (ok) =>
              ok
                ? resolve()
                : reject(
                    new PlayerOperationError('seek-failed', 'Seek interrupted'),
                  ),
            ),
          ),
        setVolume: (v) => native.volume(v),
        setMuted: (v) => native.mute(v),
        setPictureMode: (mode) => native.fill(mode === 'fill'),
        selectAudioTrack: (id) => select('audio', id),
        selectTextTrack: (id) => select('text', id),
        dispose() {
          controls?.detach(native);
          native.close();
          root.removeChild(view);
        },
      };
    },
    {
      canSetVolume: true,
      canSelectAudioTrack: true,
      canSelectTextTrack: true,
      canDisableTextTrack: true,
    },
  );
}

function appleVideoFor(target) {
  return {
    create(surface) {
      const bridge =
        typeof SolidPlayback === 'undefined' ? undefined : SolidPlayback;
      const supportsBackground = bridge?.supportsBackgroundAudio?.() === true;
      const supportsPip = bridge?.supportsPictureInPicture?.() === true;
      const supportsFairPlay = bridge?.supportsFairPlay?.() === true;
      let native;
      let onPip;
      let background = false;
      let automatic = false;
      const engine = createApplePlayer(surface.container, {
        target,
        controls: {
          attach(next) {
            native = next;
            if (background) playbackAccepted(next.setBackgroundAudio(true));
            if (supportsPip) {
              next.observePictureInPicture((active) => {
                if (native === next) onPip?.(active);
              });
              next.setAutoPictureInPicture(automatic);
            }
          },
          detach(current) {
            if (native !== current) return;
            native = undefined;
            onPip?.(false);
          },
        },
      });
      return adaptPlayer(engine, {
        ...(supportsFairPlay && { drm: ['fairplay'] }),
        ...(supportsBackground && {
          backgroundAudio: {
            set(value) {
              playbackAccepted(native?.setBackgroundAudio(value));
              background = value;
            },
          },
        }),
        ...(supportsPip && {
          pip: {
            async enter() {
              const current = native;
              if (!current)
                throw new PlayerError('invalid-state', 'No video is loaded');
              const reason = await new Promise((resolve) =>
                current.enterPictureInPicture(resolve),
              );
              playbackAccepted(reason);
            },
            exit: () => native?.exitPictureInPicture(),
            subscribe(listener) {
              onPip = listener;
              return () => {
                onPip = undefined;
              };
            },
          },
          autoPip: {
            set(value) {
              native?.setAutoPictureInPicture(value);
              automatic = value;
            },
          },
        }),
      });
    },
  };
}

export const appleVideo = appleVideoFor('ios');
export const appleTVVideo = appleVideoFor('apple-tv');
