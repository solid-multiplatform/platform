// Contract tests: the motion tokens (core/motion/tokens.ts).
//
// The family each host gets; that tokens are data a backend can run (no
// functions); that every value says where it came from; that the tv family
// runs on Roku's render thread without the JS clock; Apple's spring presets;
// and what `setMotion` changes.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { springPhysics } from '../../renderer/common/spring.js';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { createRokuMotionHost } from '../hosts/roku/native-motion.js';
import { createElement } from './webgl/scenegraph-sdk/nodes.js';
import {
  MOTION_FAMILIES,
  motion,
  resetMotion,
  setMotion,
  SPRINGS,
  type MotionFamily,
  type MotionSpec,
} from '../src/core/motion/tokens.js';
import {
  setCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import * as sdk from '../src/sdk/motion.js';

afterEach(() => {
  resetMotion();
  setCapabilities('web');
});

const SPEC_KEYS = [
  'fade',
  'standard',
  'emphasized',
  'scroll',
  'release',
  'reducedFade',
] as const;

describe('family per host', () => {
  test.each([
    ['ios', 'apple'],
    ['android', 'material'],
    ['roku', 'tv'],
    ['android-tv', 'tv'],
    ['apple-tv', 'tv'],
    ['tizen', 'tv'],
    ['webos', 'tv'],
    ['vizio', 'tv'],
    ['ps4', 'tv'],
    ['web', 'desktop'],
    ['desktop', 'desktop'],
  ] satisfies [PlatformTarget, MotionFamily][])('%s: %s', (target, family) => {
    setCapabilities(target);
    expect(motion().family).toBe(family);
    expect(motion()).toBe(MOTION_FAMILIES[family]);
  });

  test('a remote-first web host is tv', () => {
    setCapabilities('web', { inputs: ['remote'] });
    expect(motion().family).toBe('tv');
  });

  test('resolved once: the same object until the host or the app changes it', () => {
    const first = motion();
    expect(motion()).toBe(first);
    expect(motion().scroll).toBe(first.scroll);
    setCapabilities('ios');
    expect(motion()).not.toBe(first);
  });
});

describe('tokens are data', () => {
  test.each(Object.keys(MOTION_FAMILIES) as MotionFamily[])(
    '%s has no functions and every spec is eased or a spring',
    (family) => {
      const tokens = MOTION_FAMILIES[family];
      const walk = (value: unknown, path: string) => {
        expect(typeof value, path).not.toBe('function');
        if (value && typeof value === 'object')
          for (const [key, inner] of Object.entries(value))
            walk(inner, `${path}.${key}`);
      };
      walk(tokens, family);
      for (const key of SPEC_KEYS) {
        const spec: MotionSpec = tokens[key];
        if (spec.spring !== undefined) continue;
        expect(spec.duration, `${family}.${key}`).toBeGreaterThanOrEqual(0);
        expect(typeof spec.easing, `${family}.${key}`).toBe('string');
      }
      expect(tokens.scroll.role).toBe('scroll');
      expect(tokens.release.role).toBe('gesture');
      expect(tokens.marquee.cycles).toBeGreaterThan(0);
      expect(tokens.marquee.hold).toBeGreaterThan(0);
    },
  );

  test('every value says where it came from', () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../src/core/motion/tokens.ts',
      ),
      'utf8',
    ).split('\n');
    const keys = new RegExp(
      `^\\s+(${[...SPEC_KEYS, 'marquee', 'presence', 'screen', 'smooth', 'snappy', 'bouncy', 'easing', 'lead'].join('|')}):`,
    );
    let checked = 0;
    source.forEach((line, i) => {
      if (!keys.test(line) || /^\s+readonly /.test(source[i]!)) return;
      // A property of a token table, not of a type or a nested spec.
      if (/^\s{4,}/.test(line)) return;
      const above = source[i - 1]!.trim();
      expect(above, `tokens.ts:${i + 1} ${line.trim()}`).toMatch(/^\/\/ \S/);
      checked++;
    });
    // 4 families x 9 tokens, the 3 springs and the 2 tracking constants.
    expect(checked).toBe(4 * 9 + 3 + 2);
  });
});

describe('the tv family runs on the Roku compositor', () => {
  const tv = MOTION_FAMILIES.tv;

  test.each(SPEC_KEYS)('tv.%s: no spring, delay, loop or repeat', (key) => {
    const spec = tv[key] as Record<string, unknown>;
    expect(spec.spring).toBeUndefined();
    expect(spec.delay ?? 0).toBe(0);
    expect(spec.loop).toBeUndefined();
    expect(spec.repeat).toBeUndefined();
  });

  /** Fails unless every spec runs alpha on the render thread. */
  const expectNativeFades = (specs: readonly MotionSpec[], name: string) => {
    const renderer = new SceneGraphRenderer(
      { flushBudgetMs: Infinity },
      createElement('group'),
      createRokuMotionHost(),
    );
    const node = renderer.createNode({
      w: 10,
      h: 10,
      alpha: 0,
      parent: renderer.root,
    });
    const before = renderer.stats();
    specs.forEach((spec, i) => {
      const settings = spec as Record<string, unknown>;
      expect(settings.spring, name).toBeUndefined();
      expect(settings.delay ?? 0, name).toBe(0);
      expect(settings.loop, name).toBeUndefined();
      expect(settings.repeat, name).toBeUndefined();
      node.animate({ alpha: i % 2 === 0 ? 1 : 0 }, spec as never).start();
    });
    const after = renderer.stats();
    renderer.destroy();
    expect(after.nativeRuns - before.nativeRuns, name).toBe(specs.length);
    expect(after.jsRuns - before.jsRuns, name).toBe(0);
  };

  test.each(Object.keys(tv.presence) as (keyof typeof tv.presence)[])(
    'tv.presence.%s: a crossfade on the render thread',
    (kind) => {
      const presence = tv.presence[kind];
      // Alpha only, until the Roku host runs translate and scale natively.
      expect(Object.keys(presence.from)).toEqual(['alpha']);
      expect(presence.to).toBeUndefined();
      expectNativeFades([presence.enter, presence.exit], kind);
    },
  );

  test.each(Object.keys(tv.screen) as (keyof typeof tv.screen)[])(
    'tv.screen.%s: a crossfade on the render thread, back again too',
    (kind) => {
      const { incoming, outgoing, incomingOnTop, backdrop } = tv.screen[kind];
      expect(incoming.from).toEqual({ alpha: 0 });
      expect(outgoing.to).toEqual({});
      expect(incoming.fade ?? outgoing.fade).toBeUndefined();
      expect(incomingOnTop).toBe(true);
      expect(backdrop).toBeUndefined();
      expectNativeFades([incoming.spec, outgoing.spec], kind);
    },
  );

  test('the props tv tokens move are ones the Roku host runs natively', () => {
    // fade and reducedFade move alpha; scroll moves x and y. The Roku
    // renderer reports what its render thread runs for the host the anchor
    // builds.
    const renderer = new SceneGraphRenderer(
      { flushBudgetMs: Infinity },
      createElement('group'),
      createRokuMotionHost(),
    );
    const props = renderer.capabilities.compositorProps;
    renderer.destroy();
    for (const prop of ['alpha', 'x', 'y'] as const)
      expect(props).toContain(prop);
  });

  test('every tv token moves x on the render thread, not the JS clock', () => {
    // The Roku renderer bakes any easing into the device's keys.
    const renderer = new SceneGraphRenderer(
      { flushBudgetMs: Infinity },
      createElement('group'),
      createRokuMotionHost(),
    );
    const node = renderer.createNode({
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      parent: renderer.root,
    });
    const before = renderer.stats();
    for (const key of SPEC_KEYS)
      node.animate({ x: 100 }, tv[key] as never).start();
    const after = renderer.stats();
    renderer.destroy();
    expect(after.nativeRuns - before.nativeRuns).toBe(SPEC_KEYS.length);
    expect(after.jsRuns - before.jsRuns).toBe(0);
  });
});

describe('springs', () => {
  test('SPRINGS are SwiftUI presets and convert to the physics the renderer checks', () => {
    const physics = (spec: typeof SPRINGS.smooth) => {
      const p = springPhysics(spec);
      return [+p.stiffness.toFixed(2), +p.damping.toFixed(2)];
    };
    expect(physics(SPRINGS.smooth)).toEqual([157.91, 25.13]);
    expect(physics(SPRINGS.snappy)).toEqual([157.91, 21.36]);
    expect(physics(SPRINGS.bouncy)).toEqual([157.91, 17.59]);
  });

  test('Apple standard and emphasized are .smooth and .snappy', () => {
    expect(MOTION_FAMILIES.apple.standard.spring).toBe(SPRINGS.smooth);
    expect(MOTION_FAMILIES.apple.emphasized.spring).toBe(SPRINGS.snappy);
  });
});

describe('setMotion', () => {
  test('chooses a family over the host', () => {
    setCapabilities('ios');
    setMotion('tv');
    expect(motion().family).toBe('tv');
  });

  test('a spec replaces the family spec, keeps the slot role, and adds up', () => {
    const scroll = { duration: 300, easing: 'ease-out' };
    setMotion({ scroll });
    setMotion({ marquee: { cycles: 1 } });
    const tokens = motion();
    expect(tokens.scroll).toEqual({ ...scroll, role: 'scroll' });
    expect(tokens.marquee).toEqual({
      cycles: 1,
      hold: MOTION_FAMILIES.desktop.marquee.hold,
    });
    // Untouched tokens are the family's own objects.
    expect(tokens.fade).toBe(MOTION_FAMILIES.desktop.fade);
    expect(motion()).toBe(tokens);
    // A family choice keeps the overrides.
    setMotion('apple');
    expect(motion().scroll).toEqual({ ...scroll, role: 'scroll' });
    expect(motion().standard).toBe(MOTION_FAMILIES.apple.standard);
  });

  test('a presence kind replaces the family kind, the others stay', () => {
    const fade = {
      from: { alpha: 0 },
      enter: { duration: 90, easing: 'linear' },
      exit: { duration: 60, easing: 'linear' },
    };
    setMotion({ presence: { fade } });
    expect(motion().presence.fade).toBe(fade);
    expect(motion().presence.scale).toBe(
      MOTION_FAMILIES.desktop.presence.scale,
    );
  });

  test('a screen kind replaces the family kind, the others stay', () => {
    const push = MOTION_FAMILIES.tv.screen.push;
    setCapabilities('ios');
    setMotion({ screen: { push } });
    expect(motion().screen.push).toBe(push);
    expect(motion().screen.pop).toBe(MOTION_FAMILIES.apple.screen.pop);
  });

  test('is the public API of @solid-multiplatform/platform/motion', () => {
    expect(sdk.motion).toBe(motion);
    expect(sdk.setMotion).toBe(setMotion);
    expect(sdk.SPRINGS).toBe(SPRINGS);
  });
});
