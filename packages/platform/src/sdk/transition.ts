// `useTransition` is `createPresence` (core/motion/presence.ts): a scene
// subtree that enters and exits on renderer runs of its render offset,
// scale and alpha, from poses resolved after layout.
export {
  createPresence as useTransition,
  type PresenceMotionOption,
  type PresenceOptions as TransitionOptions,
  type PresenceValues as TransitionValues,
} from '../core/motion/presence.js';
export type {
  Pose,
  PoseValue,
  PresenceKind,
  PresenceMotion,
} from '../core/motion/tokens.js';
