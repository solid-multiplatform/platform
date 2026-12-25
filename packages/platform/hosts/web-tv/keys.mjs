// The browser TVs' remote keys. No imports: the CLI validates
// `tizen.remoteKeys` against `tizenOptionalKeys` in Node.
//
// Key codes: Samsung's remote control guide (Table 3,
// https://developer.samsung.com/smarttv/develop/guides/user-interaction/remote-control.html)
// and LG's Magic Remote guide
// (https://webostv.developer.lge.com/develop/guides/magic-remote). The names
// are the W3C `KeyboardEvent.key` values the Android TV and Roku hosts
// deliver for the same buttons.

/**
 * Buttons whose key name differs per vendor or engine (Tizen's Back is
 * `XF86Back`, webOS's is `GoBack`): the event gets the W3C name whatever
 * `key` it came with.
 */
export const vendorKeys = {
  10009: 'Backspace', // Tizen Back
  461: 'Backspace', // webOS Back
  415: 'MediaPlay',
  19: 'MediaPause',
  413: 'MediaStop',
  10252: 'MediaPlayPause',
  412: 'MediaRewind',
  417: 'MediaFastForward',
  10232: 'MediaTrackPrevious',
  10233: 'MediaTrackNext',
  403: 'ColorF0Red',
  404: 'ColorF1Green',
  405: 'ColorF2Yellow',
  406: 'ColorF3Blue',
  427: 'ChannelUp',
  428: 'ChannelDown',
};

/**
 * Keys a keyboard has too: named only when the event has no name, as on
 * engines before Chromium 51. A keyboard's `key` is what it types (Shift+1 is
 * `!`), so a name it gave is kept.
 */
export const standardKeys = {
  8: 'Backspace',
  13: 'Enter',
  27: 'Escape',
  37: 'ArrowLeft',
  38: 'ArrowUp',
  39: 'ArrowRight',
  40: 'ArrowDown',
  48: '0',
  49: '1',
  50: '2',
  51: '3',
  52: '4',
  53: '5',
  54: '6',
  55: '7',
  56: '8',
  57: '9',
};

/**
 * Tizen hands a key other than the arrows, Enter and Back to the system
 * unless the app registers it. The media keys are registered for every app,
 * so that a player receives them.
 */
export const tizenMediaKeys = [
  'MediaPlay',
  'MediaPause',
  'MediaPlayPause',
  'MediaStop',
  'MediaFastForward',
  'MediaRewind',
  'MediaTrackNext',
  'MediaTrackPrevious',
];

/**
 * Tizen keys an app may also take (`tizen.remoteKeys` in the config): while
 * registered, the TV no longer acts on them itself (the digits stop changing
 * channel).
 */
export const tizenOptionalKeys = [
  'ColorF0Red',
  'ColorF1Green',
  'ColorF2Yellow',
  'ColorF3Blue',
  'ChannelUp',
  'ChannelDown',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
];
