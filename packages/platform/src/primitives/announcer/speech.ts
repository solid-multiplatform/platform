import type { SpeechPort } from '../../sdk/a11y.js';
import { peekService } from '../../sdk/registry.js';

/**
 * A phrase with its own language and voice. A `SpeechSynthesisUtterance` is
 * one: its text, language and voice's name are what is said, through the
 * host's speech service like every phrase.
 */
export interface SpeechUtterance {
  text: string;
  lang?: string;
  voice?: { name: string } | null;
}

type CoreSpeechType =
  | string
  | (() => SpeechType)
  | SpeechType[]
  | SpeechUtterance;
export type SpeechType = CoreSpeechType | Promise<CoreSpeechType>;

export interface SeriesResult {
  series: Promise<void>;
  readonly active: boolean;
  append: (toSpeak: SpeechType) => void;
  cancel: () => void;
}

// Aria label
type AriaLabel = { text: string; lang: string };
const ARIA_PARENT_ID = 'aria-parent';
let ariaLabelPhrases: AriaLabel[] = [];

// What `SpeechPort.speak` rejects with: `transient` when trying again may
// succeed.
interface SpeechError extends Error {
  transient?: boolean;
}

// The phrases are said through the host's `speech` service: the browser's
// speech synthesis, TalkBack or VoiceOver. A host without one (desktop, Roku,
// webOS, which has no Web Speech API) leaves the announcer silent; nothing
// here reads a browser global for it.
const speechPort = (): SpeechPort | undefined => peekService('speech');

function isUtterance(phrase: unknown): phrase is SpeechUtterance {
  return (
    typeof phrase === 'object' &&
    phrase !== null &&
    typeof (phrase as SpeechUtterance).text === 'string'
  );
}

function flattenStrings(series: SpeechType[] = []): SpeechType[] {
  const flattenedSeries = [];

  let i;
  for (i = 0; i < series.length; i++) {
    const s = series[i];
    if (typeof s === 'string' && !s.includes('PAUSE-')) {
      flattenedSeries.push(series[i]);
    } else {
      break;
    }
  }
  // add a "word boundary" to ensure the Announcer doesn't automatically try to
  // interpret strings that look like dates but are not actually dates
  // for example, if "Rising Sun" and "1993" are meant to be two separate lines,
  // when read together, "Sun 1993" is interpretted as "Sunday 1993"
  return ([flattenedSeries.join(',\b ')] as SpeechType[]).concat(
    series.slice(i),
  );
}

function delay(pause: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, pause);
  });
}

/**
 * @description This function is called at the end of the speak series
 * @param Phrase is an object containing the text and the language
 */
function addChildrenToAriaDiv(phrase: AriaLabel) {
  if (phrase?.text?.trim().length === 0) return;
  ariaLabelPhrases.push(phrase);
}

/**
 * @description This function is triggered finally when the speak series is finished and we are to speak the aria labels
 */
function focusElementForAria() {
  // Nothing new to announce (e.g. a canceled series). Leave whatever the live
  // region currently holds in place so an in-progress screen reader isn't cut off.
  if (ariaLabelPhrases.length === 0) {
    return;
  }

  const element = createAriaElement();

  if (!element) {
    console.error(`ARIA div not found: ${ARIA_PARENT_ID}`);
    return;
  }

  // Replace-on-next-write: drop the previous announcement's nodes, then inject
  // the current label. The label stays in the assertive live region until the
  // *next* announcement replaces it — rather than being torn down on a timer —
  // so on-device TV screen readers have time to finish reading it.
  cleanAriaLabelParent();

  for (const object of ariaLabelPhrases) {
    const span = document.createElement('span');

    // TODO: Not sure LG or Samsung support lang attribute on span or switching language
    span.setAttribute('lang', object.lang);
    span.setAttribute('aria-label', object.text);
    element.appendChild(span);
  }

  ariaLabelPhrases = [];
}

/**
 * @description Clean the aria label parent after speaking
 */
function cleanAriaLabelParent(): void {
  const parentTag = document.getElementById(ARIA_PARENT_ID);
  if (parentTag) {
    while (parentTag.firstChild) {
      parentTag.removeChild(parentTag.firstChild);
    }
  }
}

/**
 * @description Create the aria element in the DOM if it doesn't exist
 * @private For xbox, we may need to create a different element each time we wanna use aria
 */
function createAriaElement(): HTMLDivElement | HTMLElement {
  const aria_container = document.getElementById(ARIA_PARENT_ID);

  if (!aria_container) {
    const element = document.createElement('div');
    element.setAttribute('id', ARIA_PARENT_ID);
    element.setAttribute('aria-live', 'assertive');
    element.setAttribute('tabindex', '0');
    document.body.appendChild(element);
    return element;
  }

  return aria_container;
}

/**
 * Says one phrase through the host's speech service, or nothing without one.
 * Resolves when it has been said; rejects when the engine could not say it.
 */
function speak(
  phrase: string,
  lang: string | undefined,
  voice: string | undefined,
  interrupt: boolean,
): Promise<void> {
  const port = speechPort();
  if (port === undefined) return Promise.resolve();
  return port.speak(phrase, { lang, voice, interrupt });
}

/**
 * @description Classify a caught speech error and apply back-off.
 * Returns the retries remaining after handling. A phrase cut off by a newer
 * announcement is not an error: the speech service resolves it. A transient
 * failure (a network voice) backs off and retries. Anything else is the
 * device's speech engine declining to speak: logged, not rethrown.
 */
async function handleSpeechError(
  e: unknown,
  retriesLeft: number,
  totalRetries: number,
): Promise<number> {
  if ((e as SpeechError | undefined)?.transient === true) {
    retriesLeft--;
    console.warn(`Speech failed, retries left: ${retriesLeft}`);
    await delay(500 * (totalRetries - retriesLeft));
    return retriesLeft;
  }

  // Xumo (Safari 11) and Tizen report "synthesis-failed", "not-allowed" or no
  // code at all when the system voice is unavailable or refuses to start
  // unprompted. Rethrowing used to abort the whole remaining series *and*
  // surface as an uncaught exception in the host app, so it is logged, the
  // rest of the phrases go on, and it is not retried (a refused engine won't
  // change its mind the way a network blip might).
  console.warn('Speech failed:', (e as Error | undefined)?.message ?? e);
  return 0;
}

function speakSeries(
  series: SpeechType,
  aria: boolean,
  lang: string,
  voice?: string,
  root = true,
  // Whether the next phrase is the root series' first and cuts off whatever
  // was being said; the rest queue after it.
  said = { first: true },
): SeriesResult {
  const remainingPhrases = flattenStrings(
    Array.isArray(series) ? series : [series],
  );
  const nestedSeriesResults: SeriesResult[] = [];
  let active: boolean = true;

  const seriesChain = (async () => {
    try {
      while (active && remainingPhrases.length) {
        const phrase = await Promise.resolve(remainingPhrases.shift());
        if (!active) {
          break; // Exit if canceled
        }

        if (typeof phrase === 'string' && phrase.includes('PAUSE-')) {
          // Handle pauses
          const pause = Number(phrase.split('PAUSE-')[1]) * 1000;
          if (!isNaN(pause)) {
            await delay(pause);
          }
        } else if (typeof phrase === 'string' || isUtterance(phrase)) {
          const text = typeof phrase === 'string' ? phrase : phrase.text;
          if (!text) {
            continue; // Skip empty phrases
          }
          const phraseLang =
            typeof phrase === 'string' ? lang : phrase.lang || lang;
          const phraseVoice =
            typeof phrase === 'string' ? voice : phrase.voice?.name;
          // Say it, with retry logic
          const totalRetries = 3;
          let retriesLeft = totalRetries;

          while (active && retriesLeft > 0) {
            try {
              if (aria) addChildrenToAriaDiv({ text, lang: phraseLang });
              else {
                await speak(text, phraseLang, phraseVoice, said.first);
                said.first = false;
              }
              retriesLeft = 0; // Exit retry loop on success
            } catch (e) {
              retriesLeft = await handleSpeechError(
                e,
                retriesLeft,
                totalRetries,
              );
            }
          }
        } else if (typeof phrase === 'function') {
          // Handle functions
          const seriesResult = speakSeries(
            phrase(),
            aria,
            lang,
            voice,
            false,
            said,
          );
          nestedSeriesResults.push(seriesResult);
          await seriesResult.series;
        } else if (Array.isArray(phrase)) {
          // Handle nested arrays
          const seriesResult = speakSeries(
            phrase,
            aria,
            lang,
            voice,
            false,
            said,
          );
          nestedSeriesResults.push(seriesResult);
          await seriesResult.series;
        }
      }
    } finally {
      active = false;
      // Call completion logic only for the original (root) series
      if (root && aria) {
        focusElementForAria();
      }
    }
  })().catch((e) => {
    // Last line of defence, and the reason the fixes above are not enough on
    // their own: `SeriesResult.series` is handed to callers who usually never
    // await it, so anything escaping this chain lands as an `unhandledrejection`
    // and is reported as an uncaught exception in the host app. A failed
    // announcement must never do that — whatever the cause (a caller-supplied
    // function phrase throwing, a future synthesis error code), log it and let
    // the promise resolve.
    console.warn('Speech series failed:', e);
  });

  return {
    series: seriesChain,
    get active() {
      return active;
    },
    append: (toSpeak: SpeechType) => {
      remainingPhrases.push(toSpeak);
    },
    cancel: () => {
      if (!active) {
        return;
      }

      if (root) {
        if (aria) {
          // Replace-on-next-write: don't tear down the live region here. The
          // current label stays until the next announcement replaces it, so the
          // screen reader can finish. Just drop any partially accumulated
          // phrases from this canceled series.
          ariaLabelPhrases = [];
        } else {
          // Cancel all ongoing speech; nothing to stop without the service.
          speechPort()?.cancel();
        }
      }
      nestedSeriesResults.forEach((nestedSeriesResult) => {
        nestedSeriesResult.cancel();
      });
      active = false;
    },
  };
}

let currentSeries: SeriesResult | undefined;
export default function (
  toSpeak: SpeechType,
  aria: boolean,
  lang: string = 'en-US',
  voice?: string,
  // False: said after what a screen reader still says of an earlier series.
  interrupt = true,
) {
  currentSeries?.cancel();
  currentSeries = speakSeries(toSpeak, aria, lang, voice, true, {
    first: interrupt,
  });
  return currentSeries;
}
