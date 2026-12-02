// A host's capabilities declare only what nothing else answers. Whether
// haptics play is `serviceAvailable('haptics')`, and the safe area is
// `viewport().insets`: no static flag per target may claim either.
import * as v from 'vitest';
import {
  resetCapabilities,
  setCapabilities,
  useCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';

const targets: PlatformTarget[] = [
  'web',
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'roku',
  'android',
  'android-tv',
  'ios',
  'apple-tv',
  'desktop',
];

v.afterEach(() => resetCapabilities());

v.it('declares inputs, colour scheme and focus visibility only', () => {
  for (const target of targets) {
    setCapabilities(target);
    v.expect(Object.keys(useCapabilities()).sort(), target).toEqual([
      'colorScheme',
      'focusVisibility',
      'inputs',
      'target',
    ]);
  }
});
