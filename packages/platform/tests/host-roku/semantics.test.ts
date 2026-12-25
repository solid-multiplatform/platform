// Audio Guide on Roku (hosts/roku/semantics.ts): what is said for a control,
// when the focus moving to it, a live region and a change of the focused
// control speak, and that with Audio Guide off the host supplies no sink and
// registers nothing with the firmware. The firmware's TextToSpeech and
// AudioGuide are faked through the `roku` global the host reads them from.
import * as v from 'vitest';
import { vi } from 'vitest';
import { rokuSemantics, rokuUtterance } from '../../hosts/roku/semantics.js';
import type { Semantics } from '../../src/sdk/semantics.js';

/** `TextToSpeechEventType` (rsg-sdk interfaces/src/runtime/text-to-speech.ts). */
const SAID = 1;
const ENABLED = 3;

/** What AudioGuide.say was called with: [text, flushSpeech, dontRepeat]. */
let said: [string, boolean, boolean][];
let enabled: boolean;
let handler: ((event: { subtype: number }) => void) | null | undefined;
let handlerCalls: number;
let guides: number;
let reported: string[];
let timers: ReturnType<typeof vi.fn>[];

v.beforeEach(() => {
  said = [];
  enabled = true;
  handler = undefined;
  handlerCalls = 0;
  guides = 0;
  reported = [];
  vi.stubGlobal('roku', {
    TextToSpeechHostFunc: () => ({
      isEnabled: () => enabled,
      setEventHandler(next: typeof handler) {
        handlerCalls++;
        handler = next;
      },
    }),
    AudioGuideHostFunc: () => {
      guides++;
      return {
        say(text: string, flush: boolean, dontRepeat: boolean) {
          said.push([text, flush, dontRepeat]);
          return said.length;
        },
      };
    },
  });
  vi.spyOn(console, 'error').mockImplementation((text: unknown) => {
    reported.push(String(text));
  });
  timers = [
    vi.spyOn(globalThis, 'setTimeout'),
    vi.spyOn(globalThis, 'setInterval'),
  ] as unknown as ReturnType<typeof vi.fn>[];
});

v.afterEach(() => {
  // Nothing here waits or polls.
  for (const timer of timers) v.expect(timer).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const item = (semantics: Partial<Semantics>): Semantics => ({
  role: 'button',
  label: '',
  ...semantics,
});

v.describe('the utterance', () => {
  const cases: [Partial<Semantics>, string][] = [
    [{ role: 'button', label: 'Play' }, 'Play, button'],
    [{ role: 'link', label: 'Privacy' }, 'Privacy, link'],
    [
      { role: 'tab', label: 'Season 2', selected: true },
      'Season 2, tab, selected',
    ],
    [{ role: 'tab', label: 'Season 1', selected: false }, 'Season 1, tab'],
    [
      { role: 'checkbox', label: 'Autoplay', checked: true },
      'Autoplay, checkbox, checked',
    ],
    [
      { role: 'checkbox', label: 'Autoplay', checked: false },
      'Autoplay, checkbox, not checked',
    ],
    [
      { role: 'radio', label: 'English', checked: true },
      'English, radio button, checked',
    ],
    [
      { role: 'switch', label: 'Subtitles', checked: true },
      'Subtitles, switch, on',
    ],
    [
      { role: 'switch', label: 'Subtitles', checked: false },
      'Subtitles, switch, off',
    ],
    [
      { role: 'heading', label: 'Continue watching', level: 2 },
      'Continue watching, heading',
    ],
    [
      { role: 'button', label: 'More', expanded: false },
      'More, button, collapsed',
    ],
    [{ role: 'menu', label: 'Audio', expanded: true }, 'Audio, menu, expanded'],
    [
      { role: 'menuitem', label: 'Delete', disabled: true },
      'Delete, menu item, disabled',
    ],
    [{ role: 'button', label: 'Buy', disabled: false }, 'Buy, button'],
    [
      { role: 'slider', label: 'Volume', now: 5, min: 0, max: 10 },
      'Volume, slider, 50 percent',
    ],
    [{ role: 'slider', label: 'Volume', now: 7 }, 'Volume, slider, 7'],
    [
      {
        role: 'slider',
        label: 'Volume',
        now: 7,
        min: 0,
        max: 10,
        value: 'Loud',
      },
      'Volume, slider, Loud',
    ],
    [
      { role: 'progressbar', label: 'Download', now: 1, min: 0, max: 3 },
      'Download, progress bar, 33 percent',
    ],
    [{ role: 'textbox', label: 'Email' }, 'Email, text field'],
    [{ role: 'searchbox', label: 'Search' }, 'Search, search field'],
    [{ role: 'img', label: 'Poster' }, 'Poster, image'],
    [{ role: 'dialog', label: 'Sign in' }, 'Sign in, dialog'],
    [{ role: 'alertdialog', label: 'Error' }, 'Error, alert'],
    [{ role: 'list', label: 'Movies' }, 'Movies, list'],
    // Roles with no word say the name alone.
    [{ role: 'listitem', label: 'Episode 1' }, 'Episode 1'],
    [{ role: 'status', label: '3 results' }, '3 results'],
    [{ role: 'group', label: '' }, ''],
    // The description comes last.
    [
      { role: 'button', label: 'Play', description: 'Starts episode 4' },
      'Play, button, Starts episode 4',
    ],
    // An unnamed control still says what it is.
    [{ role: 'checkbox', label: '', checked: true }, 'checkbox, checked'],
    // Several states, in order: selected, checked, expanded, disabled, value.
    [
      { role: 'tab', label: 'Extras', selected: true, disabled: true },
      'Extras, tab, selected, disabled',
    ],
  ];
  for (const [semantics, expected] of cases)
    v.test(`${semantics.role} ${JSON.stringify(semantics)}`, () => {
      v.expect(rokuUtterance(item(semantics))).toBe(expected);
    });
});

v.describe('the host decides at launch', () => {
  v.test(
    'with Audio Guide off it supplies no sink and registers nothing',
    () => {
      enabled = false;
      v.expect(rokuSemantics()).toBeUndefined();
      v.expect(guides).toBe(0);
      v.expect(handlerCalls).toBe(0);
      v.expect(reported).toEqual([]);
    },
  );

  v.test('a firmware without TextToSpeech gets no sink, and no report', () => {
    vi.stubGlobal('roku', {});
    v.expect(rokuSemantics()).toBeUndefined();
    vi.stubGlobal('roku', undefined);
    v.expect(rokuSemantics()).toBeUndefined();
    v.expect(reported).toEqual([]);
  });

  v.test('a TextToSpeech that throws is reported and gets no sink', () => {
    vi.stubGlobal('roku', {
      TextToSpeechHostFunc: () => ({
        isEnabled() {
          throw new Error('no speech engine');
        },
        setEventHandler() {},
      }),
      AudioGuideHostFunc: () => ({ say: () => 0 }),
    });
    v.expect(rokuSemantics()).toBeUndefined();
    v.expect(reported).toHaveLength(1);
    v.expect(reported[0]).toMatch(/^ROKU_A11Y .*no speech engine/);
  });

  v.test(
    'with Audio Guide on it supplies a sink and listens for it being turned off',
    () => {
      const sink = rokuSemantics();
      v.expect(sink).toBeDefined();
      v.expect(guides).toBe(1);
      v.expect(typeof handler).toBe('function');
      // Registering says nothing: only focus and changes speak.
      sink!.register(item({ label: 'Play' }));
      v.expect(said).toEqual([]);
      sink!.dispose();
      v.expect(handler).toBeNull();
    },
  );
});

v.describe('what is spoken', () => {
  v.test(
    'the focus moving to a control speaks it once, flushing what was being said',
    () => {
      const sink = rokuSemantics()!;
      const play = sink.register(item({ label: 'Play' }));
      const subtitles = sink.register(
        item({ role: 'switch', label: 'Subtitles', checked: false }),
      );
      play.focus!();
      v.expect(said).toEqual([['Play, button', true, false]]);
      subtitles.focus!();
      v.expect(said).toEqual([
        ['Play, button', true, false],
        ['Subtitles, switch, off', true, false],
      ]);
    },
  );

  v.test('focus speaks what the control is now, after updates', () => {
    const sink = rokuSemantics()!;
    const tab = sink.register(item({ role: 'tab', label: 'Season 1' }));
    tab.update(item({ role: 'tab', label: 'Season 1', selected: true }));
    v.expect(said).toEqual([]);
    tab.focus!();
    v.expect(said).toEqual([['Season 1, tab, selected', true, false]]);
  });

  v.test(
    'a live region speaks its new name: polite queues, assertive flushes',
    () => {
      const sink = rokuSemantics()!;
      const polite = sink.register(
        item({ role: 'status', label: '', live: 'polite' }),
      );
      const assertive = sink.register(
        item({ role: 'status', label: '', live: 'assertive' }),
      );
      polite.update(
        item({ role: 'status', label: '3 results', live: 'polite' }),
      );
      assertive.update(
        item({ role: 'status', label: 'Connection lost', live: 'assertive' }),
      );
      v.expect(said).toEqual([
        ['3 results', false, false],
        ['Connection lost', true, false],
      ]);
      // The same name again, or an empty one, says nothing.
      polite.update(
        item({ role: 'status', label: '3 results', live: 'polite' }),
      );
      polite.update(item({ role: 'status', label: '', live: 'polite' }));
      v.expect(said).toHaveLength(2);
    },
  );

  v.test(
    'a change of a control that is not focused and not live says nothing',
    () => {
      const sink = rokuSemantics()!;
      const box = sink.register(
        item({ role: 'checkbox', label: 'Autoplay', checked: false }),
      );
      box.update(item({ role: 'checkbox', label: 'Autoplay', checked: true }));
      box.update(
        item({ role: 'checkbox', label: 'Autoplay on', checked: true }),
      );
      v.expect(said).toEqual([]);
    },
  );

  v.test('the focused control says what changed on it', () => {
    const sink = rokuSemantics()!;
    const box = sink.register(
      item({ role: 'checkbox', label: 'Autoplay', checked: false }),
    );
    const volume = sink.register(
      item({ role: 'slider', label: 'Volume', now: 5, min: 0, max: 10 }),
    );
    const play = sink.register(item({ label: 'Play' }));
    box.focus!();
    box.update(item({ role: 'checkbox', label: 'Autoplay', checked: true }));
    volume.focus!();
    volume.update(
      item({ role: 'slider', label: 'Volume', now: 6, min: 0, max: 10 }),
    );
    play.focus!();
    play.update(item({ label: 'Pause' }));
    // Only the actions changed: nothing to say.
    play.update(item({ label: 'Pause', activate() {} }));
    v.expect(said).toEqual([
      ['Autoplay, checkbox, not checked', true, false],
      ['checked', true, false],
      ['Volume, slider, 50 percent', true, false],
      ['60 percent', true, false],
      ['Play, button', true, false],
      ['Pause', true, false],
    ]);
    // The checkbox is no longer focused: its change is not spoken.
    box.update(item({ role: 'checkbox', label: 'Autoplay', checked: false }));
    v.expect(said).toHaveLength(6);
  });

  v.test('a disposed control is forgotten', () => {
    const sink = rokuSemantics()!;
    const box = sink.register(
      item({ role: 'checkbox', label: 'Autoplay', checked: false }),
    );
    box.focus!();
    box.dispose();
    box.update(item({ role: 'checkbox', label: 'Autoplay', checked: true }));
    v.expect(said).toEqual([['Autoplay, checkbox, not checked', true, false]]);
  });

  v.test(
    'Audio Guide turned off mid-session silences the sink; on again, it speaks',
    () => {
      const sink = rokuSemantics()!;
      const play = sink.register(item({ label: 'Play' }));
      const status = sink.register(
        item({ role: 'status', label: '', live: 'assertive' }),
      );
      // Other events change nothing.
      handler!({ subtype: SAID });
      enabled = false;
      handler!({ subtype: ENABLED });
      play.focus!();
      status.update(
        item({ role: 'status', label: 'Saved', live: 'assertive' }),
      );
      v.expect(said).toEqual([]);
      enabled = true;
      handler!({ subtype: ENABLED });
      play.focus!();
      v.expect(said).toEqual([['Play, button', true, false]]);
    },
  );

  v.test(
    'a held arrow: each move says the new control and flushes the last, nothing queues',
    () => {
      const sink = rokuSemantics()!;
      const items = Array.from({ length: 50 }, (_, i) =>
        sink.register(item({ label: `Episode ${i + 1}` })),
      );
      for (const handle of items) handle.focus!();
      v.expect(said).toHaveLength(50);
      v.expect(said.every(([, flush]) => flush)).toBe(true);
      v.expect(said.at(-1)).toEqual(['Episode 50, button', true, false]);
    },
  );

  v.test('an AudioGuide.say that throws is reported, not thrown', () => {
    let refuse = true;
    vi.stubGlobal('roku', {
      TextToSpeechHostFunc: () => ({
        isEnabled: () => true,
        setEventHandler() {},
      }),
      AudioGuideHostFunc: () => ({
        say(text: string, flush: boolean, dontRepeat: boolean) {
          if (refuse) throw new Error('not on this thread');
          said.push([text, flush, dontRepeat]);
          return said.length;
        },
      }),
    });
    const sink = rokuSemantics()!;
    const play = sink.register(item({ label: 'Play' }));
    v.expect(() => play.focus!()).not.toThrow();
    v.expect(reported).toHaveLength(1);
    v.expect(reported[0]).toMatch(
      /^ROKU_A11Y AudioGuide\.say failed .*not on this thread/,
    );
    refuse = false;
    play.focus!();
    v.expect(said).toEqual([['Play, button', true, false]]);
  });

  v.test('nothing is said after the sink is disposed', () => {
    const sink = rokuSemantics()!;
    const play = sink.register(item({ label: 'Play' }));
    sink.dispose();
    play.focus!();
    v.expect(said).toEqual([]);
    v.expect(handler).toBeNull();
  });
});
