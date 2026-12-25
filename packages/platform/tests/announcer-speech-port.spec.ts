// The announcer speaks through the host's `speech` service and reads no
// browser global: on a host without `window` (the desktop runtime, Roku) it
// is silent instead of throwing a ReferenceError out of the focus effect.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ElementNode } from '@solid-multiplatform/platform';
import { Announcer } from '../src/primitives/announcer/announcer.ts';
import type { SpeechOptions, SpeechPort } from '../src/sdk/a11y.ts';
import { installServices } from '../src/sdk/registry.ts';

let remove: (() => void) | undefined;
afterEach(() => {
  Announcer.cancel();
  remove?.();
  remove = undefined;
});

/** A speech service that records what it is asked to say. */
function fakeSpeech() {
  const said: [string, SpeechOptions | undefined][] = [];
  const port: SpeechPort = {
    speak: vi.fn((text: string, options?: SpeechOptions) => {
      said.push([text, options]);
      return Promise.resolve();
    }),
    cancel: vi.fn(),
  };
  remove = installServices({ speech: port });
  return { port, said };
}

describe('Announcer and the speech service', () => {
  it('speaks without a window global, saying nothing', async () => {
    Announcer.setupTimers();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
    // The desktop runtime and Roku define no `window`.
    delete (globalThis as { window?: unknown }).window;
    try {
      expect(typeof window).toBe('undefined');
      let result: ReturnType<typeof Announcer.speak> | undefined;
      expect(() => {
        result = Announcer.speak('x');
      }).not.toThrow();
      await expect(result!.series).resolves.toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, 'window', descriptor!);
    }
  });

  it('says each phrase in order; the first interrupts, the rest queue', async () => {
    Announcer.setupTimers();
    const { said } = fakeSpeech();
    const result = Announcer.speak([
      'Movies',
      () => 'Despicable Me',
      ['2010', 'PAUSE-0', 'Rated PG'],
    ]);
    await result.series;
    expect(said).toEqual([
      ['Movies', { lang: 'en-US', voice: undefined, interrupt: true }],
      ['Despicable Me', { lang: 'en-US', voice: undefined, interrupt: false }],
      ['2010', { lang: 'en-US', voice: undefined, interrupt: false }],
      ['Rated PG', { lang: 'en-US', voice: undefined, interrupt: false }],
    ]);
  });

  it("an utterance's own language and voice go to the service", async () => {
    Announcer.setupTimers();
    const { said } = fakeSpeech();
    await Announcer.speak({
      text: 'Bonjour',
      lang: 'fr-FR',
      voice: { name: 'Amélie' },
    }).series;
    expect(said).toEqual([
      ['Bonjour', { lang: 'fr-FR', voice: 'Amélie', interrupt: true }],
    ]);
  });

  it('a new announcement cancels the one being said', () => {
    Announcer.setupTimers();
    const { port } = fakeSpeech();
    Announcer.speak('First');
    Announcer.speak('Second');
    expect(port.cancel).toHaveBeenCalled();
  });

  // TalkBack and VoiceOver take a phrase and are still saying it when
  // `speak` has resolved, so its series is over by then.
  it('an appended phrase does not cut off what a screen reader is saying', async () => {
    Announcer.setupTimers();
    const { port, said } = fakeSpeech();
    await Announcer.speak('First').series;
    await Announcer.speak('Second', { append: true }).series;
    expect(said.map(([text, options]) => [text, options?.interrupt])).toEqual([
      ['First', true],
      ['Second', false],
    ]);
    expect(port.cancel).not.toHaveBeenCalled();
    await Announcer.speak('Third').series;
    expect(said.at(-1)).toMatchObject(['Third', { interrupt: true }]);
  });

  it('the focus announced after a notification does not cut it off', async () => {
    Announcer.setupTimers({ focusDebounce: 0 });
    const { said } = fakeSpeech();
    const focused = { announce: 'Play' } as unknown as ElementNode;
    const refresh = vi
      .spyOn(Announcer, 'refresh')
      .mockImplementation(() => Announcer.onFocusChange!([focused]));
    try {
      await Announcer.speak('Saved', { notification: true }).series;
      await vi.waitFor(() => expect(said).toHaveLength(2));
    } finally {
      refresh.mockRestore();
    }
    expect(said.map(([text, options]) => [text, options?.interrupt])).toEqual([
      ['Saved', true],
      ['Play', false],
    ]);
    // The next one interrupts again.
    await Announcer.speak('Next').series;
    expect(said.at(-1)).toMatchObject(['Next', { interrupt: true }]);
  });
});
