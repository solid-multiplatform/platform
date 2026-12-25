// The names the browser-TV host gives remote key events before the scene
// sees them: a vendor button gets its W3C name whatever name its engine gave
// it, a key a keyboard also has is named only when the event carries no name
// (engines before Chromium 51), and every other event is left as it came.
import { afterEach, expect, test } from 'vitest';
import { bindBrowserTV } from '../../hosts/web-tv/input.mjs';

let unbind: (() => void) | undefined;
afterEach(() => {
  unbind?.();
  unbind = undefined;
});

/**
 * The `key` a listener after the host's sees for one event, keydown and
 * keyup. `key: undefined` is an engine that has no `KeyboardEvent.key`.
 */
function seen(keyCode: number, key: string | undefined) {
  const names: unknown[] = [];
  const listen = (e: Event) => names.push((e as KeyboardEvent).key);
  document.addEventListener('keydown', listen);
  document.addEventListener('keyup', listen);
  for (const type of ['keydown', 'keyup']) {
    const event = new KeyboardEvent(type, { bubbles: true, key: key ?? '' });
    if (key === undefined)
      Object.defineProperty(event, 'key', {
        configurable: true,
        value: undefined,
      });
    Object.defineProperty(event, 'keyCode', { value: keyCode });
    document.body.dispatchEvent(event);
  }
  document.removeEventListener('keydown', listen);
  document.removeEventListener('keyup', listen);
  expect(names[0]).toBe(names[1]);
  return names[0];
}

function bind(target: string) {
  const root = document.body.appendChild(document.createElement('div'));
  const tv = bindBrowserTV(target, root, undefined, { pointer: false });
  unbind = () => {
    tv.dispose();
    root.remove();
  };
}

test.each(['tizen', 'webos', 'vizio'])(
  '%s: vendor buttons get their W3C name whatever name they came with',
  (target) => {
    bind(target);
    // Tizen's Back is XF86Back, webOS's GoBack; both are the remote's Back.
    expect(seen(10009, 'XF86Back')).toBe('Backspace');
    expect(seen(461, 'GoBack')).toBe('Backspace');
    expect(seen(461, undefined)).toBe('Backspace');
    expect(seen(417, 'Unidentified')).toBe('MediaFastForward');
    expect(seen(412, undefined)).toBe('MediaRewind');
    expect(seen(10232, 'XF86AudioPrev')).toBe('MediaTrackPrevious');
    expect(seen(406, undefined)).toBe('ColorF3Blue');
    expect(seen(428, '')).toBe('ChannelDown');
  },
);

test('a key a keyboard has is named only when the event carries no name', () => {
  bind('webos');
  expect(seen(49, undefined)).toBe('1');
  expect(seen(49, 'Unidentified')).toBe('1');
  expect(seen(57, '')).toBe('9');
  expect(seen(27, undefined)).toBe('Escape');
  expect(seen(8, undefined)).toBe('Backspace');
  expect(seen(40, undefined)).toBe('ArrowDown');
  // What a keyboard typed stays: Shift+1, and a layout's own digit key.
  expect(seen(49, '!')).toBe('!');
  expect(seen(50, 'é')).toBe('é');
  expect(seen(13, 'Enter')).toBe('Enter');
});

test('a key the host does not know is left as it came', () => {
  bind('tizen');
  expect(seen(65, undefined)).toBeUndefined();
  expect(seen(65, 'a')).toBe('a');
  expect(seen(457, 'XF86Info')).toBe('XF86Info');
  expect(seen(0, 'Unidentified')).toBe('Unidentified');
});

test('a disposed binding names nothing', () => {
  bind('tizen');
  unbind!();
  unbind = undefined;
  expect(seen(417, undefined)).toBeUndefined();
  expect(seen(10009, 'XF86Back')).toBe('XF86Back');
});
