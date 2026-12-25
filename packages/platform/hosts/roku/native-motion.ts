/**
 * Runs `x`, `y` and `alpha` animations on SceneGraph's render thread.
 *
 * The app's manifest registers the `SolidMotionGroup` component
 * (components/SolidMotionGroup.xml): one `Animation` node per channel, with a
 * `FloatFieldInterpolator` driving a float field the component copies to
 * `translation`/`opacity`. With `nativeMotion`, the renderer makes every node
 * as that component and sends every x, y and alpha run to it, its timing baked
 * into keys (renderer/roku/motion/channel.ts, motion/curve.ts). The JavaScript
 * side never ticks those props, so no frame timer runs while they animate.
 */
import type { SceneGraphHost } from '@solid-multiplatform/renderer/roku';

export function createRokuMotionHost(): SceneGraphHost {
  return { nativeMotion: true };
}
