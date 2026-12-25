/**
 * Audio Guide, Roku's screen reader, for the scene's accessibility semantics
 * (`src/sdk/semantics.ts`). When the focus moves to a control, the sink
 * speaks it through the firmware's `AudioGuide`: its name, its kind, its
 * state and its value ("Subtitles, switch, on").
 *
 * With Audio Guide off it costs nothing: `rokuSemantics()` asks the
 * firmware's `TextToSpeech` once, as the app starts, and returns no sink, so
 * core keeps no semantics and nothing is registered with the firmware.
 * Turning it on while the app runs takes effect at the next launch. Turning
 * it off silences the sink (TextToSpeech's `Enabled` event); on again, it
 * speaks again. While there is a sink, the anchor sets `muteAudioGuide` on
 * its focused node, so the firmware does not also read the app's labels.
 */
import type {
  Semantics,
  SemanticsHandle,
  SemanticsRole,
  SemanticsSink,
} from '@solid-multiplatform/platform/semantics';
import { reportError } from './report';

/** What is used of the firmware's AudioGuide (rsg-sdk `runtime/audio-guide.ts`). */
interface AudioGuide {
  say(text: string, flushSpeech: boolean, dontRepeat: boolean): number;
}

/** What is used of the firmware's TextToSpeech (rsg-sdk `runtime/text-to-speech.ts`). */
interface TextToSpeech {
  isEnabled(): boolean;
  setEventHandler(
    handler: ((event: { subtype?: unknown }) => void) | null,
  ): void;
}

interface SpeechRuntime {
  TextToSpeechHostFunc?(): TextToSpeech;
  AudioGuideHostFunc(): AudioGuide;
}

/** `TextToSpeechEventType.Enabled`: Audio Guide was turned on or off. */
const ENABLED = 3;

/** The word said after a control's name. Roles with none say only the name. */
const ROLE_WORDS: { [role in SemanticsRole]?: string } = {
  button: 'button',
  link: 'link',
  tab: 'tab',
  checkbox: 'checkbox',
  radio: 'radio button',
  switch: 'switch',
  heading: 'heading',
  slider: 'slider',
  progressbar: 'progress bar',
  textbox: 'text field',
  searchbox: 'search field',
  menu: 'menu',
  menuitem: 'menu item',
  list: 'list',
  dialog: 'dialog',
  alertdialog: 'alert',
  img: 'image',
};

/**
 * The value: the app's text for it, or the position in the range as a
 * percentage, as TalkBack and VoiceOver say a slider's.
 */
function valueOf(item: Semantics): string | undefined {
  if (item.value) return item.value;
  const { now, min, max } = item;
  if (now === undefined) return undefined;
  if (min !== undefined && max !== undefined && max > min)
    return `${Math.round(((now - min) / (max - min)) * 100)} percent`;
  return String(now);
}

/** A control's states and value, as spoken after its name and kind. */
function stateOf(item: Semantics): string {
  const parts: string[] = [];
  if (item.selected === true) parts.push('selected');
  if (item.checked !== undefined)
    parts.push(
      item.role === 'switch'
        ? item.checked
          ? 'on'
          : 'off'
        : item.checked
          ? 'checked'
          : 'not checked',
    );
  if (item.expanded !== undefined)
    parts.push(item.expanded ? 'expanded' : 'collapsed');
  if (item.disabled === true) parts.push('disabled');
  const value = valueOf(item);
  if (value) parts.push(value);
  return parts.join(', ');
}

/**
 * What Audio Guide says for a control the focus moved to: its name, the word
 * for its role, its states, its value and its description, comma-separated
 * so that the voice pauses between them. English only.
 */
export function rokuUtterance(item: Semantics): string {
  const parts = [item.label, ROLE_WORDS[item.role], stateOf(item)];
  if (item.description) parts.push(item.description);
  return parts.filter((part) => part).join(', ');
}

/** A sink that speaks to Audio Guide; `dispose` stops listening to the firmware. */
export interface RokuSemantics extends SemanticsSink {
  dispose(): void;
}

/**
 * The host's semantics sink when Audio Guide is on as the app starts, else
 * undefined (and then nothing here registers with the firmware). Called once
 * per mount, before the app runs: asking the firmware is synchronous.
 */
export function rokuSemantics(): RokuSemantics | undefined {
  const runtime = (globalThis as unknown as { roku?: SpeechRuntime }).roku;
  // A firmware without TextToSpeech has no Audio Guide for an app.
  if (typeof runtime?.TextToSpeechHostFunc !== 'function') return undefined;
  let tts: TextToSpeech;
  let guide: AudioGuide;
  try {
    tts = runtime.TextToSpeechHostFunc();
    if (!tts.isEnabled()) return undefined;
    guide = runtime.AudioGuideHostFunc();
  } catch (error) {
    reportError('ROKU_A11Y Audio Guide unavailable', error);
    return undefined;
  }
  let on = true;
  tts.setEventHandler((event) => {
    if (event?.subtype === ENABLED) on = tts.isEnabled();
  });
  // Called from core's semantics flush: a firmware failure is reported here
  // rather than thrown into it, where it would stop the flush half-way.
  const say = (text: string, flush: boolean) => {
    if (!on || text === '') return;
    try {
      guide.say(text, flush, false);
    } catch (error) {
      reportError('ROKU_A11Y AudioGuide.say failed', error);
    }
  };
  /** The item the scene's focus is on. */
  let focused: SemanticsHandle | undefined;
  return {
    register(node) {
      let current = node;
      const handle: SemanticsHandle = {
        update(next) {
          const renamed = next.label !== current.label && next.label !== '';
          const live = next.live !== undefined && renamed;
          const isFocused = focused === handle;
          const said: string[] = [];
          // A live region's new name, and what changed on the focused
          // control (a checkbox checked, a slider moved, Play now Pause).
          if (live || (isFocused && renamed)) said.push(next.label);
          if (isFocused) {
            const state = stateOf(next);
            if (state !== '' && state !== stateOf(current)) said.push(state);
          }
          current = next;
          say(said.join(', '), isFocused || next.live === 'assertive');
        },
        focus() {
          focused = handle;
          say(rokuUtterance(current), true);
        },
        dispose() {
          if (focused === handle) focused = undefined;
        },
      };
      return handle;
    },
    dispose() {
      on = false;
      focused = undefined;
      tts.setEventHandler(null);
    },
  };
}
