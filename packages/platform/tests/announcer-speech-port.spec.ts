// The announcer speaks through the host's `speech` service and reads no
// browser global: on a host without `window` (the desktop runtime, Roku) it
// is silent instead of throwing a ReferenceError out of the focus effect.
import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
