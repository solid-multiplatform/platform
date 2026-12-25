/**
 * Roku's `videoSurface`: the scene's one SceneGraph `Video` node, a layer
 * under the app's tree (components/BaseAppScene.xml) that
 * components/SolidVideo.brs runs. A surface's `container` is the bridge to
 * that node, which a player of `@solid-multiplatform/video/roku` drives;
 * `place` moves and sizes the node with one `bounds` command.
 *
 * The node is in the scene's UI coordinates, which are the renderer's own
 * units (1920 by 1080: the channel's `ui_resolutions` is `fhd`). The video
 * plane cannot be clipped: the node shows whole while any of it is seen and
 * is hidden while none is. It shows nothing until it is placed.
 *
 * The firmware has one Video node, so there is one surface at a time.
 */
import { CapabilityError } from '@solid-multiplatform/platform/services';
import type {
  VideoSurfacePort,
  VideoSurfaceRect,
} from '@solid-multiplatform/platform/video';

/**
 * The SolidApp anchor's video fields: `videocommand` out, `videoevent` in.
 * Both are inert while the app plays no video.
 */
export interface RokuVideoBridge {
  /** One JSON array of commands, written to `videocommand`. */
  send(commands: string): void;
  /**
   * Calls `listener` with each JSON array of events the host writes to
   * `videoevent`, parsed. Returns the function that unsubscribes.
   */
  subscribe(listener: (events: unknown) => void): () => void;
  /**
   * The device's answers, every key true or false (`widevine`,
   * `playready`, ...); undefined until they are in (the first call asks).
   */
  features(): Readonly<Record<string, boolean>> | undefined;
}

export function rokuVideoSurface(bridge: RokuVideoBridge): VideoSurfacePort {
  let taken = false;
  return {
    create() {
      if (taken)
        throw Object.assign(new CapabilityError('videoSurface'), {
          message:
            'Roku has one video plane, and another surface has it: release that one (unmount its <Video>) first',
        });
      taken = true;
      let released = false;
      let last: VideoSurfaceRect = { x: 0, y: 0, width: 0, height: 0 };
      const bounds = (rect: VideoSurfaceRect, shown: boolean) =>
        bridge.send(
          JSON.stringify([
            {
              op: 'bounds',
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
              shown,
            },
          ]),
        );
      return {
        container: bridge,
        place(rect) {
          if (released) return;
          last = rect;
          const seen = rect.clip ?? rect;
          bounds(rect, seen.width > 0 && seen.height > 0);
        },
        release() {
          if (released) return;
          released = true;
          taken = false;
          bounds(last, false);
        },
      };
    },
  };
}
