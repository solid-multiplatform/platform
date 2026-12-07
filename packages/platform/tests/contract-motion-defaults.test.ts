import { expect, test } from 'vitest';
import { compositorEasing } from '../../renderer/roku/compositor-animation.js';
import { chooseMotionDefaults } from '../src/core/motionDefaults.js';
import {
  setCapabilities,
  useCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import { motionDefaults } from '../src/sdk/motion.js';

test.each([
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'roku',
  'android-tv',
  'apple-tv',
] satisfies PlatformTarget[])(
  '%s gets a short fade with a named easing',
  (target) => {
    setCapabilities(target);
    const defaults = motionDefaults();
    expect(defaults).toEqual({
      type: 'fade',
      duration: 150,
      easing: 'ease-out-cubic',
    });
    if (target === 'roku') expect(compositorEasing(defaults)).toBe('outCubic');
  },
);

test('phones use their platform curve unless the renderer offers compositor alpha', () => {
  setCapabilities('android');
  expect(motionDefaults()).toMatchObject({
    type: 'slide-up',
    easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)',
  });

  setCapabilities('ios');
  expect(motionDefaults()).toMatchObject({
    type: 'slide-up',
    spring: { stiffness: 210, damping: 30 },
  });
  expect(chooseMotionDefaults(useCapabilities(), ['alpha'])).toEqual({
    type: 'fade',
    duration: 150,
    easing: 'ease-out-cubic',
  });
});

test.each(['web', 'desktop'] satisfies PlatformTarget[])(
  '%s uses the standard fade',
  (target) => {
    setCapabilities(target);
    expect(motionDefaults()).toMatchObject({ type: 'fade', duration: 220 });
  },
);
