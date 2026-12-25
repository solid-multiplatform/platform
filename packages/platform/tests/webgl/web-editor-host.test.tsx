/**
 * The browser editor on a real engine. A browser TV's stage is drawn scaled
 * and centred in its window: the <input> must cover the field's value box on
 * that stage, at the stage's font size, and a remote must be able to leave
 * it (Back ends the edit without navigating, Down moves focus on). The web
 * surface claims touch gestures from the browser, and a hidden editor keeps
 * its focus. jsdom has no layout and drops these CSS properties.
 *
 *   npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/web-editor-host.test.tsx
 */
import { expect, test } from 'vitest';
import {
  activeElement,
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { tvHost } from '@solid-multiplatform/platform/browser-tv/input';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
import { Column, FocusGroup } from '@solid-multiplatform/platform/primitives';
import { TextField } from '../../src/primitives/TextField.tsx';
import { browserEditorHost } from '../../src/hosts/web-services/editor.ts';
import { sceneRect } from '../../src/core/utils.ts';
import { settle } from './conformance-harness';

function find(
  match: (node: ElementNode) => boolean,
  from: ElementNode = rootNode,
): ElementNode | undefined {
  for (const child of from.children) {
    if (!isElementNode(child)) continue;
    if (match(child)) return child;
    const found = find(match, child);
    if (found) return found;
  }
  return undefined;
}

/** A remote key as a TV browser sends it: a key code, sometimes no name. */
function remote(target: EventTarget, key: string, keyCode: number) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, 'keyCode', { value: keyCode });
  target.dispatchEvent(event);
  target.dispatchEvent(
    new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }),
  );
  return event;
}

const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

test('on a letterboxed TV stage the input covers the value box, and the remote leaves it', async () => {
  // 960 x 720: the 1920 x 1080 stage at half size, 90 px from the top.
  document.body.innerHTML =
    '<div id="app" style="width:960px;height:720px;overflow:hidden"></div>';
  const surface = document.getElementById('app')!;
  let backs = 0;
  const stop = startApp(
    tvHost(webHost, {
      root: surface,
      target: 'tizen',
      namespace: 'tv-editor-test',
    }),
    () =>
      appEntry(
        () => (
          <view width={1920} height={1080} onBack={() => (backs++, true)}>
            <Column x={300} y={200} width={600} height={600} gap={40}>
              <TextField label="Name" width={600} autofocus />
              <view id="below" width={600} height={100} onEnter={() => {}} />
            </Column>
          </view>
        ),
        {},
        {},
      ).root(),
    {},
  ) as () => void;
  try {
    await settle();
    const field = find((n) => n.role === 'textbox')!;
    expect(activeElement()).toBe(field);
    // OK on the remote starts the edit.
    remote(document.body, 'Enter', 13);
    await settle();
    const input = surface.querySelector('input')!;
    expect(document.activeElement).toBe(input);

    const canvas = surface.querySelector('canvas')!.getBoundingClientRect();
    const scale = canvas.width / 1920;
    expect(scale).toBeCloseTo(0.5, 3);
    expect(canvas.top - surface.getBoundingClientRect().top).toBeCloseTo(90, 0);
    const valueBox = field.children[1] as ElementNode;
    const rect = sceneRect(valueBox);
    const box = input.getBoundingClientRect();
    expect(box.left).toBeCloseTo(canvas.left + rect.x * scale, 0);
    expect(box.top).toBeCloseTo(canvas.top + rect.y * scale, 0);
    expect(box.width).toBeCloseTo(rect.width * scale, 0);
    expect(box.height).toBeCloseTo(rect.height * scale, 0);
    const valueText = valueBox.children[0]!.children[0] as ElementNode;
    const style = getComputedStyle(input);
    expect(parseFloat(style.fontSize)).toBeCloseTo(
      (valueText.fontSize as number) * scale,
      1,
    );
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(style.borderTopWidth).toBe('0px');

    // Back (Tizen 10009) ends the edit and nothing else.
    const back = remote(input, 'XF86Back', 10009);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(input);
    await settle();
    expect(backs).toBe(0);
    expect(activeElement()).toBe(field);
    // The next Back is the scene's.
    remote(document.body, 'XF86Back', 10009);
    await settle();
    expect(backs).toBe(1);

    // Down leaves the field and moves focus on.
    remote(document.body, 'Enter', 13);
    await settle();
    expect(document.activeElement).toBe(input);
    remote(input, 'ArrowDown', 40);
    await settle();
    expect(document.activeElement).not.toBe(input);
    expect(activeElement()?.id).toBe('below');
  } finally {
    stop();
  }
});

test('Next hands the edit to the next field of the FocusGroup, in its key press', async () => {
  document.body.innerHTML =
    '<div id="app" style="width:800px;height:600px"></div>';
  const surface = document.getElementById('app')!;
  let email!: ElementNode;
  let password!: ElementNode;
  const submitted: string[] = [];
  const stop = startApp(
    webHost({ root: surface, namespace: 'web-editor-next' }),
    () =>
      appEntry(
        () => (
          <FocusGroup items={() => [email, password]} width={800} height={600}>
            <Column x={40} y={40} width={400} height={400} gap={40}>
              <TextField
                ref={(el) => (email = el)}
                label="Email"
                purpose="email"
                returnKey="next"
                onSubmit={(text) => submitted.push(text)}
                autofocus
              />
              <TextField
                ref={(el) => (password = el)}
                label="Password"
                purpose="current-password"
              />
            </Column>
          </FocusGroup>
        ),
        {},
        {},
      ).root(),
    {},
  ) as () => void;
  try {
    await settle();
    expect(activeElement()).toBe(email);
    remote(document.body, 'Enter', 13);
    await settle();
    const first = document.activeElement as HTMLInputElement;
    expect(first.tagName).toBe('INPUT');
    expect(first.getAttribute('enterkeyhint')).toBe('next');
    expect(first.getAttribute('autocapitalize')).toBe('none');
    first.value = 'ada@example.org';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    // Return on the email field: the password field edits, in this key press.
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(enter, 'keyCode', { value: 13 });
    first.dispatchEvent(enter);
    const second = document.activeElement as HTMLInputElement;
    expect(second.tagName).toBe('INPUT');
    expect(second).not.toBe(first);
    expect(second.type).toBe('password');
    expect(first.hidden).toBe(true);
    expect(enter.defaultPrevented).toBe(true);
    expect(submitted).toEqual(['ada@example.org']);
    // Its key-up reaches the scene, as a key-up whose key-down the input
    // did not stop does; it moves nothing.
    second.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
    );
    await settle();
    expect(activeElement()).toBe(password);
    expect(document.activeElement).toBe(second);
    const box = second.getBoundingClientRect();
    const rect = sceneRect(password.children[1] as ElementNode);
    const page = surface.getBoundingClientRect();
    expect(box.left - page.left).toBeCloseTo(rect.x, 0);
    expect(box.top - page.top).toBeCloseTo(rect.y, 0);
  } finally {
    stop();
  }
});

test('the web surface takes touch gestures from the browser, and gives them back', async () => {
  document.body.innerHTML =
    '<div id="app" style="width:800px;height:600px"></div>';
  const surface = document.getElementById('app')!;
  const stop = startApp(
    webHost({ root: surface, namespace: 'web-editor-test' }),
    () => <view width={800} height={600} />,
    {},
  ) as () => void;
  let stopped = false;
  try {
    await settle();
    const style = getComputedStyle(surface);
    expect(style.touchAction).toBe('none');
    expect(style.overscrollBehaviorX).toBe('none');
    expect(style.overscrollBehaviorY).toBe('none');
    expect(style.userSelect).toBe('none');
    expect(style.getPropertyValue('-webkit-tap-highlight-color')).toBe(
      'rgba(0, 0, 0, 0)',
    );
    stop();
    stopped = true;
    expect(getComputedStyle(surface).touchAction).toBe('auto');
    expect(getComputedStyle(surface).userSelect).toBe('auto');
  } finally {
    if (!stopped) stop();
  }
});

test('an editor a clip hides keeps its focus, and text stays selectable in it', async () => {
  document.body.innerHTML =
    '<div id="app" style="width:800px;height:600px;user-select:none;-webkit-user-select:none"></div>';
  const surface = document.getElementById('app')!;
  let blurs = 0;
  const editor = browserEditorHost(surface).createEditor({
    label: 'Name',
    overlay: true,
    onChange() {},
    onBlur: () => blurs++,
  });
  try {
    const rect = { x: 10, y: 10, width: 300, height: 40 };
    editor.setBounds(rect, rect);
    editor.focus();
    const input = surface.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    expect(getComputedStyle(input).userSelect).toBe('text');
    // A field scrolled out of its clip: drawn nowhere, still editing.
    editor.setBounds(rect, { x: 10, y: 10, width: 0, height: 0 });
    await frames();
    expect(getComputedStyle(input).clipPath).toBe('inset(50%)');
    expect(document.activeElement).toBe(input);
    expect(blurs).toBe(0);
    // Taps on what is under it reach the scene.
    expect(document.elementFromPoint(100, 25)).not.toBe(input);
    editor.setBounds(rect, rect);
    await frames();
    expect(getComputedStyle(input).clipPath).toBe('none');
    expect(document.elementFromPoint(100, 25)).toBe(input);
    expect(document.activeElement).toBe(input);
    // Why the editor does not use visibility: Chromium blurs a focused
    // input that turns hidden.
    input.style.visibility = 'hidden';
    await frames();
    expect(document.activeElement).not.toBe(input);
  } finally {
    editor.dispose();
  }
});
