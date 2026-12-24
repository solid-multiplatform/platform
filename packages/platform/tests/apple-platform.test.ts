// The Apple render platform (hosts/apple/platform.ts) against stand-ins for
// the NativeScript iOS runtime: CADisplayLink, UIScreen, NSRunLoop and
// CACurrentMediaTime. The display link is driven one vsync at a time the way
// Core Animation drives it, and what matters is when it is paused: whenever
// no frame is requested, so an idle scene wakes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getDefaultPlatform,
  setDefaultPlatform,
} from '@solid-multiplatform/renderer/platform';
import { ApplePlatform, bindAppleCanvas } from '../hosts/apple/platform.js';
// The renderer's own frame loop, which no package export names: the link's
// pausing is only right if it holds under the loop's real request pattern
// (in-frame requests, the wake fallback's cancel, stop on destroy).
import {
  FrameLoop,
  type LoopHost,
} from '../../renderer/webgl/src/core/loop.js';

/** A `CADisplayLink`: what the platform sets, and a vsync to fire it. */
class FakeLink {
  paused = false;
  /** Seconds on the CACurrentMediaTime clock, as Core Animation stamps it. */
  timestamp = 0;
  preferredFrameRateRange: unknown;
  /** The paused state when the link went on the run loop. */
  pausedWhenAdded: boolean | undefined;
  runLoops: [unknown, string][] = [];
  invalidated = false;
  /** Writes to `paused`: each one is a native call. */
  pauseWrites: boolean[] = [];

  constructor(
    readonly target: Record<string, (link: FakeLink) => void>,
    readonly selector: string,
    private readonly frameRateRange: boolean,
  ) {
    let paused = false;
    Object.defineProperty(this, 'paused', {
      get: () => paused,
      set: (value: boolean) => {
        paused = value;
        this.pauseWrites.push(value);
      },
    });
  }

  addToRunLoopForMode(loop: unknown, mode: string): void {
    this.pausedWhenAdded ??= this.paused;
    this.runLoops.push([loop, mode]);
  }

  respondsToSelector(selector: string): boolean {
    return this.frameRateRange && selector === 'setPreferredFrameRateRange:';
  }

  invalidate(): void {
    this.invalidated = true;
  }

  /** One vsync at `seconds`; Core Animation calls only an unpaused link. */
  vsync(seconds: number): boolean {
    if (this.paused || this.invalidated) return false;
    this.timestamp = seconds;
    this.target[this.selector]!(this);
    return true;
  }
}

let links: FakeLink[];
/** The options of every NSObject.extend call: the module defines its class once. */
const extendOptions: unknown[] = [];
let media: number;
let screen: { maximumFramesPerSecond: number };
let frameRateRange: boolean;

const link = (): FakeLink => {
  expect(links).toHaveLength(1);
  return links[0]!;
};

beforeEach(() => {
  links = [];
  media = 5000; // seconds since boot
  screen = { maximumFramesPerSecond: 60 };
  frameRateRange = true;
  vi.stubGlobal('NSObject', {
    extend(methods: object, options: unknown) {
      extendOptions.push(options);
      return class {
        constructor() {
          Object.assign(this, methods);
        }
      };
    },
  });
  vi.stubGlobal('interop', { types: { void: 'void' } });
  vi.stubGlobal('CADisplayLink', {
    displayLinkWithTargetSelector(
      target: FakeLink['target'],
      selector: string,
    ) {
      const created = new FakeLink(target, selector, frameRateRange);
      links.push(created);
      return created;
    },
  });
  vi.stubGlobal('UIScreen', {
    get mainScreen() {
      return screen;
    },
  });
  vi.stubGlobal('NSRunLoop', { mainRunLoop: 'main run loop' });
  vi.stubGlobal('NSRunLoopCommonModes', 'common modes');
  vi.stubGlobal('CACurrentMediaTime', () => media);
  vi.stubGlobal(
    'CAFrameRateRangeMake',
    (minimum: number, maximum: number, preferred: number) => ({
      minimum,
      maximum,
      preferred,
    }),
  );
});

let unbind: (() => void) | undefined;
afterEach(() => {
  unbind?.();
  unbind = undefined;
  // The link is the module's: each case starts without one.
  unbindAll();
  setDefaultPlatform(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ApplePlatform frames', () => {
  it('creates its link paused, on the main run loop in the common modes', () => {
    const platform = new ApplePlatform();
    // Nothing is created until a frame is asked for.
    expect(links).toHaveLength(0);
    platform.requestAnimationFrame(() => {});
    const created = link();
    expect(created.pausedWhenAdded).toBe(true);
    expect(created.runLoops).toEqual([['main run loop', 'common modes']]);
    // The target's method is exposed to Objective-C under the selector the
    // link calls; the class is defined once, whichever case made it.
    expect(extendOptions).toHaveLength(1);
    const options = extendOptions[0] as {
      exposedMethods: Record<string, { returns: unknown; params: unknown[] }>;
    };
    expect(options.exposedMethods[created.selector]).toEqual({
      returns: 'void',
      params: [CADisplayLink],
    });
    // The request unpaused it.
    expect(created.paused).toBe(false);
  });

  it('pauses the link once the callbacks ran and nothing asked again', () => {
    const platform = new ApplePlatform();
    const ran: number[] = [];
    platform.requestAnimationFrame(() => ran.push(1));
    platform.requestAnimationFrame(() => ran.push(2));
    const created = link();
    // Two requests, one native unpause.
    expect(created.pauseWrites).toEqual([true, false]);
    expect(created.vsync(5000.016)).toBe(true);
    expect(ran).toEqual([1, 2]);
    expect(created.paused).toBe(true);
    // Idle: no vsync reaches it.
    expect(created.vsync(5000.033)).toBe(false);
    expect(ran).toEqual([1, 2]);
    // A new request wakes the same link.
    platform.requestAnimationFrame(() => ran.push(3));
    expect(links).toHaveLength(1);
    expect(created.vsync(5000.05)).toBe(true);
    expect(ran).toEqual([1, 2, 3]);
    expect(created.paused).toBe(true);
  });

  it('runs a request made inside a callback on the next vsync, and keeps the link running for it', () => {
    const platform = new ApplePlatform();
    const ran: string[] = [];
    platform.requestAnimationFrame(() => {
      ran.push('first');
      platform.requestAnimationFrame(() => ran.push('second'));
    });
    const created = link();
    created.vsync(5000.016);
    expect(ran).toEqual(['first']);
    expect(created.paused).toBe(false);
    created.vsync(5000.033);
    expect(ran).toEqual(['first', 'second']);
    expect(created.paused).toBe(true);
  });

  it('drops a cancelled callback, pausing the link when it was the last', () => {
    const platform = new ApplePlatform();
    const ran: string[] = [];
    const a = platform.requestAnimationFrame(() => ran.push('a'));
    const b = platform.requestAnimationFrame(() => ran.push('b'));
    platform.cancelAnimationFrame(a);
    const created = link();
    expect(created.paused).toBe(false);
    platform.cancelAnimationFrame(b);
    // Nothing is pending: the link sleeps without waiting for a vsync.
    expect(created.paused).toBe(true);
    expect(created.vsync(5000.016)).toBe(false);
    expect(ran).toEqual([]);
  });

  it('drops a callback that an earlier one in the same frame cancels', () => {
    const platform = new ApplePlatform();
    const ran: string[] = [];
    let later = 0;
    platform.requestAnimationFrame(() => {
      ran.push('first');
      platform.cancelAnimationFrame(later);
    });
    later = platform.requestAnimationFrame(() => ran.push('later'));
    link().vsync(5000.016);
    expect(ran).toEqual(['first']);
    expect(link().paused).toBe(true);
  });

  it('runs the other callbacks of a frame when one throws', () => {
    const platform = new ApplePlatform();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    platform.requestAnimationFrame(() => {
      throw new Error('broken frame');
    });
    platform.requestAnimationFrame(() => ran.push('after'));
    link().vsync(5000.016);
    expect(ran).toEqual(['after']);
    expect(error).toHaveBeenCalledTimes(1);
    expect(link().paused).toBe(true);
  });

  it('stamps frames on the performance.now() clock', () => {
    // performance.now() is 1234.5 ms when CACurrentMediaTime() is 5000 s.
    const now = vi.spyOn(performance, 'now').mockReturnValue(1234.5);
    const platform = new ApplePlatform();
    const times: number[] = [];
    platform.requestAnimationFrame((time) => times.push(time));
    // One reading of each clock, when the link is made, not one per frame.
    expect(now).toHaveBeenCalledTimes(1);
    link().vsync(5000.0165);
    platform.requestAnimationFrame((time) => times.push(time));
    link().vsync(5000.033);
    expect(times[0]).toBeCloseTo(1234.5 + 16.5, 6);
    expect(times[1]).toBeCloseTo(1234.5 + 33, 6);
    expect(now).toHaveBeenCalledTimes(1);
  });

  it('asks a ProMotion display for up to its maximum rate', () => {
    screen.maximumFramesPerSecond = 120;
    new ApplePlatform().requestAnimationFrame(() => {});
    expect(link().preferredFrameRateRange).toEqual({
      minimum: 80,
      maximum: 120,
      preferred: 120,
    });
  });

  it('leaves the rate alone at 60 Hz, and before iOS 15', () => {
    new ApplePlatform().requestAnimationFrame(() => {});
    expect(link().preferredFrameRateRange).toBeUndefined();
    unbindAll();
    links = [];
    screen.maximumFramesPerSecond = 120;
    frameRateRange = false;
    new ApplePlatform().requestAnimationFrame(() => {});
    expect(link().preferredFrameRateRange).toBeUndefined();
  });

  it('shares one link between renderers, like the vsync of a page', () => {
    const first = new ApplePlatform();
    const second = new ApplePlatform();
    const ran: string[] = [];
    first.requestAnimationFrame(() => ran.push('first'));
    second.requestAnimationFrame(() => ran.push('second'));
    link().vsync(5000.016);
    expect(ran).toEqual(['first', 'second']);
    expect(link().paused).toBe(true);
  });

  it('invalidates the link when the host unbinds, and makes a new one after', () => {
    unbind = bindAppleCanvas(fakeCanvas('scene'), {
      createCanvas: () => fakeCanvas('private'),
    });
    const platform = new ApplePlatform();
    const ran: string[] = [];
    platform.requestAnimationFrame(() => ran.push('dropped'));
    const created = link();
    unbind();
    unbind = undefined;
    expect(created.invalidated).toBe(true);
    expect(created.vsync(5000.016)).toBe(false);
    platform.requestAnimationFrame(() => ran.push('later'));
    expect(links).toHaveLength(2);
    expect(links[1]!.vsync(5000.033)).toBe(true);
    expect(ran).toEqual(['later']);
  });
});

describe("ApplePlatform under the renderer's frame loop", () => {
  /** A loop owner that needs `frames` more frames, and logs each drawn. */
  const owner = (frames: number) => {
    let left = frames;
    const drawn: { time: number; dt: number }[] = [];
    const host: LoopHost = {
      needsFrame: () => left > 0,
      // No animation waits inside a delay.
      wakeAt: () => Infinity,
      animating: () => left > 0,
      frame(time, dt) {
        drawn.push({ time, dt });
        left--;
      },
      idle() {},
      paused() {},
      maintain() {},
      error(error) {
        throw error;
      },
    };
    return { host, drawn };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sleeps once an animation ends, and no vsync reaches it after', () => {
    vi.spyOn(performance, 'now').mockReturnValue(100);
    const { host, drawn } = owner(3);
    const loop = new FrameLoop(new ApplePlatform(), host);
    loop.wakeFallbackDelay = 50;
    loop.schedule();
    const created = link();
    expect(created.paused).toBe(false);
    let seconds = media;
    const fired: boolean[] = [];
    for (let i = 0; i < 5; i++) fired.push(created.vsync((seconds += 0.01)));
    // Three frames drawn, one vsync apart on the performance.now() clock.
    expect(drawn.map((frame) => Math.round(frame.time))).toEqual([
      110, 120, 130,
    ]);
    expect(drawn.slice(1).map((frame) => Math.round(frame.dt))).toEqual([
      10, 10,
    ]);
    expect(fired).toEqual([true, true, true, false, false]);
    expect(created.paused).toBe(true);
    // The idle maintenance timer runs; nothing wakes the link.
    vi.advanceTimersByTime(1000);
    expect(created.paused).toBe(true);
  });

  it('sleeps when the wake fallback ran the frame and cancelled the request (no vsync: the app is in the background)', () => {
    const { host, drawn } = owner(1);
    const loop = new FrameLoop(new ApplePlatform(), host);
    loop.wakeFallbackDelay = 50;
    loop.schedule();
    const created = link();
    expect(created.paused).toBe(false);
    vi.advanceTimersByTime(60);
    expect(drawn).toHaveLength(1);
    expect(created.paused).toBe(true);
  });

  it('keeps running after a fallback frame that asks for more, then sleeps', () => {
    const { host, drawn } = owner(3);
    const loop = new FrameLoop(new ApplePlatform(), host);
    loop.wakeFallbackDelay = 50;
    loop.schedule();
    const created = link();
    vi.advanceTimersByTime(60);
    expect(drawn).toHaveLength(1);
    expect(created.paused).toBe(false);
    let seconds = media;
    for (let i = 0; i < 4; i++) created.vsync((seconds += 0.01));
    expect(drawn).toHaveLength(3);
    expect(created.paused).toBe(true);
  });

  it('sleeps when the renderer stops with a frame pending', () => {
    const loop = new FrameLoop(new ApplePlatform(), owner(5).host);
    loop.schedule();
    loop.stop();
    expect(link().paused).toBe(true);
    expect(link().vsync(media + 0.01)).toBe(false);
  });

  it('sleeps through a capped loop’s timer waits', () => {
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const { host, drawn } = owner(3);
    const loop = new FrameLoop(new ApplePlatform(), host);
    loop.targetFrameTime = 1000 / 30;
    loop.schedule();
    const created = link();
    let seconds = media;
    const pausedAfter: boolean[] = [];
    for (let i = 0; i < 20 && drawn.length < 3; i++) {
      created.vsync((seconds += 1 / 60));
      pausedAfter.push(created.paused);
      vi.advanceTimersByTime(1000 / 60);
    }
    expect(drawn).toHaveLength(3);
    // A vsync the cap skips leaves a timer, not a request: the link sleeps.
    expect(pausedAfter).toContain(true);
    vi.advanceTimersByTime(1000);
    expect(created.paused).toBe(true);
  });
});

/** Releases the module's link between the cases of one test. */
function unbindAll(): void {
  bindAppleCanvas(fakeCanvas('scene'), {
    createCanvas: () => fakeCanvas('private'),
  })();
}

describe('ApplePlatform frame period', () => {
  it('is the display maximum rate', () => {
    const platform = new ApplePlatform();
    screen.maximumFramesPerSecond = 120;
    expect(platform.framePeriod()).toBeCloseTo(8.333, 3);
    screen.maximumFramesPerSecond = 60;
    expect(platform.framePeriod()).toBeCloseTo(16.667, 3);
  });
});

function fakeCanvas(name: string): HTMLCanvasElement {
  return { name } as unknown as HTMLCanvasElement;
}

describe('ApplePlatform canvases', () => {
  it('registers itself as the default platform', () => {
    unbind = bindAppleCanvas(fakeCanvas('scene'), {
      createCanvas: () => fakeCanvas('private'),
    });
    expect(getDefaultPlatform()).toBe(ApplePlatform);
  });

  it('never hands out the scene view: every canvas is a new private one', () => {
    const scene = fakeCanvas('scene');
    let made = 0;
    unbind = bindAppleCanvas(scene, {
      createCanvas: () => fakeCanvas('private ' + ++made),
    });
    const platform = new ApplePlatform();
    const a = platform.createCanvas();
    const b = platform.createCanvas();
    expect(a).not.toBe(scene);
    expect(b).not.toBe(scene);
    expect(a).not.toBe(b);
    expect(made).toBe(2);
  });

  it('draws a renderer that names no canvas into the scene view', () => {
    const scene = fakeCanvas('scene');
    unbind = bindAppleCanvas(scene, {
      createCanvas: () => fakeCanvas('private'),
    });
    const platform = new ApplePlatform();
    expect(platform.resolveSettings({}).canvas).toBe(scene);
    const own = fakeCanvas('own');
    expect(platform.resolveSettings({ canvas: own }).canvas).toBe(own);
    // The host's settings still apply over the app's.
    expect(platform.resolveSettings({ forceWebGL2: false }).forceWebGL2).toBe(
      true,
    );
  });

  it('says what is missing when no factory was bound', () => {
    expect(() => new ApplePlatform().createCanvas()).toThrow(/bindAppleCanvas/);
  });
});

describe('ApplePlatform fetch', () => {
  const requested = (url: string): string => {
    const open = vi.fn();
    class FakeRequest {
      readyState = 0;
      status = 0;
      response: unknown = null;
      responseType = '';
      timeout = 0;
      onreadystatechange: (() => void) | null = null;
      open = open;
      send(): void {
        this.readyState = 4;
        this.status = 200;
        this.response = 'body';
        this.onreadystatechange?.();
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeRequest);
    void new ApplePlatform().fetch(url, 'blob');
    return open.mock.calls[0]![1] as string;
  };

  it('asks for a bundled file without the cache query or fragment', () => {
    expect(requested('file:///app/a.png?v=2#x')).toBe('file:///app/a.png');
    expect(requested('file:///app/b.png#frag')).toBe('file:///app/b.png');
  });

  it('leaves a remote URL as it is', () => {
    expect(requested('https://example.test/a.png?v=2#x')).toBe(
      'https://example.test/a.png?v=2#x',
    );
  });
});
