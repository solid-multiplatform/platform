import type { SceneEffectKind } from '../contracts.js';

/** Every `SceneEffectKind`, for a backend to declare the ones it makes. */
export const EFFECT_KINDS: readonly SceneEffectKind[] = [
  'rounded',
  'roundedWithBorder',
  'roundedWithShadow',
  'roundedWithBorderWithShadow',
  'linearGradient',
  'radialGradient',
  'cutout',
];

/** `compositorProps` of a backend that animates in its own frame loop. */
export const NO_COMPOSITOR_PROPS: readonly never[] = [];
