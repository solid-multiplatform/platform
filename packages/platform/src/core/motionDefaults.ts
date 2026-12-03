import type { SceneCapabilities } from '@solid-multiplatform/renderer/contracts';
import type { PlatformCapabilities } from '../sdk/capabilities.js';
import type { SceneTransitionOptions } from './sceneTransition.js';

export function chooseMotionDefaults(
  { target, inputs }: PlatformCapabilities,
  compositorProps: SceneCapabilities['compositorProps'],
): SceneTransitionOptions {
  // A fade can finish on a compositor that advertises alpha. Use a curve
  // SceneGraph maps to its native outCubic on Roku.
  if (target === 'roku' || compositorProps.includes('alpha'))
    return { type: 'fade', duration: 150, easing: 'ease-out-cubic' };

  if (target === 'ios')
    return {
      type: 'slide-up',
      distance: 24,
      spring: { stiffness: 210, damping: 30 },
    };

  if (target === 'android')
    return {
      type: 'slide-up',
      distance: 24,
      duration: 250,
      easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)',
    };

  if (inputs.includes('remote') || target === 'ps4')
    return { type: 'fade', duration: 150, easing: 'ease-out-cubic' };

  return { type: 'fade', duration: 220, easing: 'ease-out-cubic' };
}
