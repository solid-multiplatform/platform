import { describe, expect, it, vi } from 'vitest';

import { captureAppleLinks } from '../hosts/apple/links.mjs';

const web = (absoluteString: string) => ({
  activityType: 'NSUserActivityTypeBrowsingWeb',
  webpageURL: { absoluteString },
});

function delegate() {
  type Handler = (...args: unknown[]) => unknown;
  const methods = new Map<string, Handler>();
  const events = new Map<string, Handler>();
  const links = captureAppleLinks({
    addDelegateHandler: (name: string, handle: Handler) =>
      methods.set(name, handle),
    on: (name: string, handle: Handler) => events.set(name, handle),
  })!;
  return {
    links,
    open: (url: string | { absoluteString: string }) =>
      methods.get('applicationOpenURLOptions')!(
        undefined,
        typeof url === 'string' ? { absoluteString: url } : url,
      ),
    continue: (activity: unknown) =>
      methods.get('applicationContinueUserActivityRestorationHandler')!(
        undefined,
        activity,
      ),
    connect: (connectionOptions: unknown) =>
      events.get('sceneWillConnect')!({ connectionOptions }),
  };
}

const set = (...entries: unknown[]) => ({
  allObjects: {
    count: entries.length,
    objectAtIndex: (i: number) => entries[i],
  },
});

describe('Apple incoming links', () => {
  it('captures a cold app-delegate URL and delivers warm web and custom URLs', () => {
    const apple = delegate();
    expect(apple.open('music://album/cold')).toBe(true);
    expect(apple.links.initial()).toBe('music://album/cold');
    const listener = vi.fn();
    const stop = apple.links.subscribe(listener);
    expect(apple.continue(web('https://links.example.com/album?track=2'))).toBe(
      true,
    );
    expect(apple.open('music://album/warm')).toBe(true);
    expect(listener.mock.calls).toEqual([
      ['https://links.example.com/album?track=2'],
      ['music://album/warm'],
    ]);
    expect(
      apple.continue({
        activityType: 'my.activity',
        webpageURL: { absoluteString: 'https://example.com' },
      }),
    ).toBe(false);
    stop();
    apple.open('music://album/later');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(apple.links.initial()).toBe('music://album/cold');
  });

  it('reads the cold scene connection options and queues additional deliveries', () => {
    const apple = delegate();
    apple.connect({
      userActivities: set(web('https://links.example.com/cold')),
    });
    expect(apple.links.initial()).toBe('https://links.example.com/cold');
    apple.open('music://album/queued');
    const listener = vi.fn();
    apple.links.subscribe(listener);
    expect(listener).toHaveBeenCalledExactlyOnceWith('music://album/queued');
  });

  it('reads a custom URL from cold scene URL contexts', () => {
    const apple = delegate();
    apple.connect({
      URLContexts: set({ URL: { absoluteString: 'music://scene' } }),
    });
    expect(apple.links.initial()).toBe('music://scene');
  });

  it('receives a launch link once when NativeScript also hands it to the delegate hooks', () => {
    // @nativescript/core 9.1.4 under the scene life cycle: the scene
    // delegate raises sceneWillConnect, then delivers the same URL contexts
    // and activities to the delegate methods (deliverLaunchPayloads).
    const apple = delegate();
    const url = { absoluteString: 'music://album/cold' };
    const activity = web('https://links.example.com/cold');
    apple.connect({
      URLContexts: set({ URL: url }),
      userActivities: set(activity),
    });
    expect(apple.open(url)).toBe(true);
    expect(apple.continue(activity)).toBe(true);
    expect(apple.links.initial()).toBe('music://album/cold');
    const listener = vi.fn();
    apple.links.subscribe(listener);
    expect(listener.mock.calls).toEqual([['https://links.example.com/cold']]);
    // The same address opened again later is a new delivery.
    apple.open('music://album/cold');
    apple.continue(web('https://links.example.com/cold'));
    expect(listener.mock.calls).toEqual([
      ['https://links.example.com/cold'],
      ['music://album/cold'],
      ['https://links.example.com/cold'],
    ]);
  });
});
