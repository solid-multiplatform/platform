// Contract tests: the motion policy (core/motion/policy.ts), the one gate
// between a prop change and the backend's animation engine.
//
// Every cell of the policy table (full, reduced, off x the roles ui, scroll
// and gesture) through the three ways a prop animates: `animate()`, the
// `transition` prop and a shader transition. What reaches the backend is
// read on the DOM backend's two entries, `animate` and `animateProp`.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import { withoutTransitions } from '@solid-multiplatform/platform';
import { renderer } from './setup.js';
import { updateViewport, viewport } from '../src/sdk/viewport.js';
import {
  motion,
  resetMotion,
  setMotion,
  type MotionRole,
} from '../src/core/motion/tokens.js';
import { motionPolicy, planProp } from '../src/core/motion/policy.js';
import { createSignal } from 'solid-js';
import { setCapabilities, useCapabilities } from '../src/sdk/capabilities.js';

type Policy = 'full' | 'reduced' | 'off';

function setPolicy(policy: Policy) {
  lng.Config.animationsEnabled = policy !== 'off';
  updateViewport({ ...viewport(), reducedMotion: policy === 'reduced' });
}

let animateProp: v.MockInstance<lng.DOMNode['animateProp']>;
/**
 * The DOM backend's `animate` is an instance field: each test spies on its
 * node's (`watch`), and the calls land here.
 */
let animate: { mock: { calls: Parameters<lng.DOMNode['animate']>[] } };
const watch = (el: lng.ElementNode) => {
  const node = el.lng as lng.DOMNode;
  const original = node.animate;
  node.animate = function (...args) {
    animate.mock.calls.push(args);
    return original.apply(this, args);
  };
};

v.beforeEach(() => {
  animate = { mock: { calls: [] } };
  animateProp = v.vi.spyOn(lng.DOMNode.prototype, 'animateProp');
});
v.afterEach(() => {
  setPolicy('full');
  resetMotion();
  v.vi.restoreAllMocks();
});

const RED = 0xff0000ff;

function mount() {
  let el!: lng.ElementNode;
  const dispose = renderer.render(() => (
    <view ref={el} x={10} alpha={1} width={10} height={10} />
  ));
  watch(el);
  return { el, dispose };
}

/** The settings the policy runs alpha with under Reduced Motion. */
const reducedFade = () => {
  const fade = motion().reducedFade;
  return { duration: fade.duration, easing: fade.easing };
};

const cells: [Policy, MotionRole | undefined, 'runs' | 'fades' | 'lands'][] = [
  ['full', undefined, 'runs'],
  ['full', 'scroll', 'runs'],
  ['full', 'gesture', 'runs'],
  ['reduced', undefined, 'fades'],
  ['reduced', 'ui', 'fades'],
  ['reduced', 'scroll', 'runs'],
  ['reduced', 'gesture', 'runs'],
  ['off', undefined, 'lands'],
  ['off', 'scroll', 'lands'],
  ['off', 'gesture', 'runs'],
];

v.describe.each(cells)('policy %s, role %s: %s', (policy, role, outcome) => {
  v.beforeEach(() => setPolicy(policy));

  v.it('motionPolicy() reads it', () => {
    v.expect(motionPolicy()).toBe(policy);
    // The app switch is the app's alone: Reduced Motion does not fold in.
    v.expect(lng.Config.animationsEnabled).toBe(policy !== 'off');
  });

  v.it('animate()', async () => {
    const { el, dispose } = mount();
    const settings = { duration: 500, easing: 'linear', role };
    const run = el.animate({ x: 100, alpha: 0.5 }, settings);
    // Nothing moves before start(), whatever the policy.
    v.expect([el.x, el.alpha]).toEqual([10, 1]);
    run.start();
    if (outcome === 'runs') {
      v.expect(animate.mock.calls).toHaveLength(1);
      v.expect(animate.mock.calls[0]).toEqual([
        { x: 100, alpha: 0.5 },
        settings,
      ]);
      v.expect(animate.mock.calls[0]![1]).toBe(settings);
      v.expect(run.state).not.toBe('stopped');
    } else if (outcome === 'fades') {
      // x lands at start(); alpha fades with the reduced fade.
      v.expect(animate.mock.calls).toHaveLength(1);
      v.expect(animate.mock.calls[0]![0]).toEqual({ alpha: 0.5 });
      v.expect(animate.mock.calls[0]![1]).toMatchObject(reducedFade());
      v.expect(el.lng.x).toBe(100);
      v.expect(el.lng.alpha).toBe(1);
      v.expect(run.state).not.toBe('stopped');
      await run.waitUntilStopped();
      v.expect(el.lng.alpha).toBe(0.5);
      run.restore();
      v.expect([el.lng.x, el.lng.alpha]).toEqual([10, 1]);
    } else {
      v.expect(animate.mock.calls).toHaveLength(0);
      v.expect([el.x, el.alpha]).toEqual([100, 0.5]);
      v.expect(run.state).toBe('stopped');
    }
    run.stop();
    dispose();
  });

  v.it('the transition prop', () => {
    let el!: lng.ElementNode;
    const settings = { duration: 500, easing: 'linear', role };
    const dispose = renderer.render(() => (
      <view
        ref={el}
        x={10}
        alpha={1}
        width={10}
        height={10}
        transition={{ x: settings, alpha: settings }}
      />
    ));
    el.x = 100;
    el.alpha = 0.5;
    const props = animateProp.mock.calls.map((call) => call[0]);
    if (outcome === 'runs') {
      v.expect(props).toEqual(['x', 'alpha']);
      for (const call of animateProp.mock.calls)
        v.expect(call[2]).toBe(settings);
    } else if (outcome === 'fades') {
      v.expect(props).toEqual(['alpha']);
      v.expect(animateProp.mock.calls[0]![2]).toMatchObject(reducedFade());
      v.expect(el.lng.x).toBe(100);
    } else {
      v.expect(props).toEqual([]);
      v.expect([el.lng.x, el.lng.alpha]).toEqual([100, 0.5]);
    }
    dispose();
  });

  v.it('a shader transition', () => {
    let el!: lng.ElementNode;
    const settings = { duration: 500, easing: 'linear', role };
    const dispose = renderer.render(() => (
      <view
        ref={el}
        width={10}
        height={10}
        border={{ width: 2, color: RED }}
        transition={{ border: settings }}
      />
    ));
    watch(el);
    el.border = { width: 6, color: RED };
    const shaderRuns = animate.mock.calls.filter(
      (call) => 'shaderProps' in call[0],
    );
    // A shader prop moves: under Reduced Motion it lands, as x does.
    if (outcome === 'runs') v.expect(shaderRuns).toHaveLength(1);
    else {
      v.expect(shaderRuns).toHaveLength(0);
      v.expect(el.lng.shader?.props?.['border-w']).toBe(6);
    }
    dispose();
  });
});

v.describe('the gate keeps settings identity', () => {
  v.it(
    'full: the caller object itself; reduced: one object per caller object',
    () => {
      const a = { duration: 300, easing: 'ease' };
      const b = { duration: 300, easing: 'ease' };
      v.expect(planProp('alpha', a)).toBe(a);
      setPolicy('reduced');
      const fadeA = planProp('alpha', a);
      v.expect(fadeA).not.toBe(a);
      v.expect(planProp('alpha', a)).toBe(fadeA);
      v.expect(planProp('color', a)).toBe(fadeA);
      v.expect(planProp('alpha', b)).not.toBe(fadeA);
      // The caller's object is never written.
      v.expect(a).toEqual({ duration: 300, easing: 'ease' });
      // A held key's retargets reach animateProp with one settings object, so
      // the backend keeps one run going.
      let el!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <view
          ref={el}
          alpha={1}
          width={10}
          height={10}
          transition={{ alpha: a }}
        />
      ));
      el.alpha = 0.5;
      el.alpha = 0.25;
      v.expect(animateProp.mock.calls.map((call) => call[2])).toEqual([
        fadeA,
        fadeA,
      ]);
      v.expect(animateProp.mock.calls[0]![2]).toBe(
        animateProp.mock.calls[1]![2],
      );
      dispose();
    },
  );

  v.it('a spring alpha fades on the reduced fade, not a spring', () => {
    setPolicy('reduced');
    const fade = planProp('alpha', { spring: { duration: 400, bounce: 0.2 } });
    v.expect(fade).toEqual(reducedFade());
  });

  v.it('loops, repeats and reversing runs land under Reduced Motion', () => {
    setPolicy('reduced');
    for (const settings of [
      { duration: 300, loop: true },
      { duration: 300, repeat: 3 },
      { duration: 300, stopMethod: 'reverse' as const },
    ])
      v.expect(planProp('alpha', settings)).toBeNull();
  });
});

v.describe('withoutTransitions', () => {
  v.it('lands everything inside it, whatever the role', async () => {
    let el!: lng.ElementNode;
    const gesture = { duration: 500, role: 'gesture' as const };
    const dispose = renderer.render(() => (
      <view
        ref={el}
        x={10}
        y={10}
        alpha={1}
        width={10}
        height={10}
        transition={{ x: gesture }}
      />
    ));
    watch(el);
    withoutTransitions(() => {
      el.x = 50;
      el.animate({ y: 70, alpha: 0.5 }, gesture).start();
    });
    v.expect(animate.mock.calls).toHaveLength(0);
    v.expect(animateProp).not.toHaveBeenCalled();
    v.expect([el.lng.x, el.lng.y, el.lng.alpha]).toEqual([50, 70, 0.5]);
    // Outside it, the same calls run.
    el.x = 90;
    el.animate({ y: 0 }, gesture).start().stop();
    v.expect(animateProp).toHaveBeenCalledTimes(1);
    v.expect(animate.mock.calls).toHaveLength(1);
    dispose();
  });
});

v.describe('families', () => {
  v.it('material: Reduced Motion lands fades too (animator scale 0)', () => {
    setMotion('material');
    setPolicy('reduced');
    const { el, dispose } = mount();
    el.animate({ x: 100, alpha: 0.5 }, { duration: 500 }).start();
    v.expect(animate.mock.calls).toHaveLength(0);
    v.expect([el.lng.x, el.lng.alpha]).toEqual([100, 0.5]);
    dispose();
  });

  v.it(
    'transition: true and animate() without settings run the standard token',
    () => {
      let el!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <view ref={el} x={0} width={10} height={10} transition />
      ));
      watch(el);
      el.x = 40;
      v.expect(animateProp.mock.calls[0]![2]).toBe(motion().standard);
      el.animate({ y: 20 }).start().stop();
      v.expect(animate.mock.calls[0]![1]).toBe(motion().standard);
      // setMotion is the one app-wide override.
      const standard = { duration: 120, easing: 'ease-in' };
      setMotion({ standard });
      el.x = 80;
      v.expect(animateProp.mock.calls[1]![2]).toBe(standard);
      // An element's own animationSettings still win.
      const own = { duration: 70 };
      el.animationSettings = own;
      el.x = 0;
      v.expect(animateProp.mock.calls[2]![2]).toBe(own);
      dispose();
    },
  );
});

v.describe('reading the tokens tracks nothing', () => {
  v.it(
    "a transition write does not tie its render effect to the host's capabilities",
    () => {
      // `transition: true` reads motion().standard inside the render effect
      // that writes `x`; a capabilities change must not re-run that effect
      // (it re-wrote x twice per change while motion() read the signal).
      const [x, setX] = createSignal(0);
      let writes = 0;
      const dispose = renderer.render(() => (
        <view
          x={(writes++, x())}
          width={10}
          height={10}
          transition={{ x: true }}
        />
      ));
      setX(10);
      const before = writes;
      const target = useCapabilities().target;
      setCapabilities(target === 'web' ? 'desktop' : 'web');
      setCapabilities(target);
      v.expect(writes).toBe(before);
      dispose();
    },
  );
});
