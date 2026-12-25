/**
 * Audio Guide, Roku's screen reader, for the scene's accessibility semantics
 * (`src/sdk/semantics.ts`). When the focus moves to a control, the sink
 * speaks it through the firmware's `AudioGuide`: its name, its kind, its
 * state and its value ("Subtitles, switch, on"), after the dialog it is in
 * when the focus enters one. Live regions speak as they appear and change.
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

/** What is there of `parts`, comma-separated so that the voice pauses between them. */
const join = (...parts: (string | undefined)[]): string =>
  parts.filter((part) => part).join(', ');

/** A control's states and value, as spoken after its name and kind. */
function stateOf(item: Semantics): string {
  let checked: string | undefined;
  if (item.checked !== undefined) {
    if (item.role === 'switch') checked = item.checked ? 'on' : 'off';
    else checked = item.checked ? 'checked' : 'not checked';
  }
  let expanded: string | undefined;
  if (item.expanded !== undefined)
    expanded = item.expanded ? 'expanded' : 'collapsed';
  return join(
    item.selected === true ? 'selected' : undefined,
    checked,
    expanded,
    item.disabled === true ? 'disabled' : undefined,
    valueOf(item),
  );
}

/**
 * What Audio Guide says for an item: its name, the word for its role, its
 * states, its value and its description. English only.
 */
export function rokuUtterance(item: Semantics): string {
  return join(
    item.label,
    ROLE_WORDS[item.role],
    stateOf(item),
    item.description,
  );
}

/** A sink that speaks to Audio Guide; `dispose` stops listening to the firmware. */
export interface RokuSemantics extends SemanticsSink {
  dispose(): void;
}

/** One registered item, and the handle core has of it. */
interface Item extends SemanticsHandle {
  node: Semantics;
  /** The dialog it is, or is in. */
  dialog: Item | undefined;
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
  let on = true;
  let tts: TextToSpeech;
  let guide: AudioGuide;
  try {
    tts = runtime.TextToSpeechHostFunc();
    if (!tts.isEnabled()) return undefined;
    guide = runtime.AudioGuideHostFunc();
    tts.setEventHandler((event) => {
      if (event?.subtype === ENABLED) on = tts.isEnabled();
    });
  } catch (error) {
    reportError('ROKU_A11Y Audio Guide unavailable', error);
    return undefined;
  }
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

  // Live regions speak in the next task. The focus speaks with a flush, and
  // it moves a few microtasks after the change that moved it (a closing
  // dialog gives it back, an opening one takes it): said at once, the toast
  // that dialog shows would be cut off. One shot, armed by a region that
  // appears or changes and by nothing else.
  const news = new Set<Item>();
  const sayNews = () => {
    for (const { node } of news) say(node.label, node.live === 'assertive');
    news.clear();
  };
  const announce = (item: Item) => {
    if (item.node.live === undefined || item.node.label === '') return;
    if (news.add(item).size === 1) setTimeout(sayNews, 0);
  };

  /** The item the scene's focus is on, and the dialog it is in. */
  let focused: Item | undefined;
  let inside: Item | undefined;
  return {
    // Core gives back the handles it got from here.
    register(node, parent?: SemanticsHandle) {
      const item: Item = {
        node,
        dialog: (parent as Item | undefined)?.dialog,
        update(next) {
          const { node: last } = item;
          item.node = next;
          const renamed = next.label !== last.label;
          if (renamed) announce(item);
          if (focused !== item) return;
          // What changed on the focused control: a checkbox checked, a
          // slider moved, Play now Pause.
          const state = stateOf(next);
          say(
            join(
              renamed && next.live === undefined ? next.label : undefined,
              state !== stateOf(last) ? state : undefined,
            ),
            true,
          );
        },
        focus() {
          // A dialog the focus enters is said before the control in it: the
          // question before its answer.
          const { dialog } = item;
          const entered =
            dialog !== undefined && dialog !== item && dialog !== inside;
          focused = item;
          inside = dialog;
          say(
            join(
              entered ? rokuUtterance(dialog.node) : undefined,
              rokuUtterance(item.node),
            ),
            true,
          );
        },
        dispose() {
          if (focused === item) focused = undefined;
        },
      };
      if (node.role === 'dialog' || node.role === 'alertdialog')
        item.dialog = item;
      // A live region that appears has something to say: a toast.
      announce(item);
      return item;
    },
    dispose() {
      on = false;
      focused = inside = undefined;
      tts.setEventHandler(null);
    },
  };
}
