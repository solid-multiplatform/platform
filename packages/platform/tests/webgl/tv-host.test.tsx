// The browser-TV host in a real browser engine, started as the generated
// entry starts it (`tvHost(webHost, { target })`): remote keys that carry
// only a keyCode, as engines before KeyboardEvent.key send them (webOS 3 is
// Chromium 38, Tizen 3.0 is Chromium 47; `key` arrived in Chromium 51);
// Tizen's key registration; LG's Magic Remote, whose pointer focuses what it
// is over and hands over to the 5-way keys when its cursor hides. Nothing is
// scheduled once the scene is settled.
import { afterEach, expect, test, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { RendererMain } from '@solid-multiplatform/renderer';
import {
  activeElement,
  getRenderer,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import {
  tvHost,
  type TizenRemoteKey,
} from '@solid-multiplatform/platform/browser-tv/input';
import { Column, Modal, Row } from '@solid-multiplatform/platform/primitives';
import { scheduled, settle } from './conformance-harness';

const tick = () =>
  new Promise((resolve) => queueMicrotask(() => resolve(undefined)));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/**
 * One remote key as an old engine sends it: a keyCode and no `key`. The
 * KeyboardEvent constructor ignores `keyCode`, so both are set on the event.
 */
function press(keyCode: number) {
  for (const type of ['keydown', 'keyup']) {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'key', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(event, 'keyCode', { value: keyCode });
    Object.defineProperty(event, 'which', { value: keyCode });
    (document.activeElement ?? document.body).dispatchEvent(event);
  }
}

/**
 * A row of three cards over a bottom card, and a modal over them. A card
 * takes Enter, so the pointer can target it, and records every other key.
 */
function mount(target: 'tizen' | 'webos', remoteKeys?: TizenRemoteKey[]) {
  document.body.innerHTML =
    '<div id="app" style="width:1920px;height:1080px"></div>';
  const surface = document.getElementById('app')!;
  const [open, setOpen] = createSignal(false);
  const closed = vi.fn(() => setOpen(false));
  const keys: unknown[] = [];
  const nodes = new Map<string, ElementNode>();
  const card = (id: string) => (
    <view
      id={id}
      width={400}
      height={280}
      ref={(node: ElementNode) => nodes.set(id, node)}
      onEnter={() => true}
      onKeyPress={(event: KeyboardEvent) => {
        keys.push(event.key);
        return false;
      }}
    />
  );
  const stop = startApp(
    tvHost(webHost, {
      root: surface,
      target,
      namespace: 'tv-host-test',
      ...(remoteKeys && { remoteKeys }),
    }),
    () => (
      <view width={1920} height={1080}>
        <Column x={100} y={100} gap={100} autofocus>
          <Row gap={200} height={280}>
            {card('one')}
            {card('two')}
            {card('three')}
          </Row>
          {card('four')}
        </Column>
        <Modal visible={open} label="Confirm" onRequestClose={closed}>
          <view id="dialog" width={320} height={200} />
        </Modal>
      </view>
    ),
    {},
  ) as () => void;
  return { surface, keys, nodes, open: () => setOpen(true), closed, stop };
}

/** A scene point as a client point on the fitted canvas. */
function pointer(surface: HTMLElement) {
  const canvas = surface.querySelector('canvas')!;
  const box = canvas.getBoundingClientRect();
  return (x: number, y: number) =>
    window.dispatchEvent(
      new MouseEvent('mousemove', {
        clientX: box.left + (x * box.width) / 1920,
        clientY: box.top + (y * box.height) / 1080,
        bubbles: true,
      }),
    );
}

const cursor = (visibility: boolean) =>
  document.dispatchEvent(
    new CustomEvent('cursorStateChange', { detail: { visibility } }),
  );

/**
 * Two seconds with nothing pressed schedule nothing but the wait's own
 * timer. The renderer's shader warm-up is finished first (see
 * ps4-host.test.tsx, issue #83).
 */
async function expectIdle() {
  const renderer = getRenderer();
  if (!(renderer instanceof RendererMain)) throw new Error('Expected WebGL');
  let warming = true;
  while (warming) warming = renderer.warmNext();
  await settle();
  await new Promise((resolve) => window.setTimeout(resolve, 500));
  const before = scheduled();
  await new Promise((resolve) => window.setTimeout(resolve, 2000));
  expect(scheduled()).toBe(before + 1);
}

/** The keys a 2022 Samsung TV lists in getSupportedKeys (Samsung's Table 3). */
const samsungKeys: [string, number][] = [
  ['ArrowLeft', 37],
  ['ArrowUp', 38],
  ['ArrowRight', 39],
  ['ArrowDown', 40],
  ['Enter', 13],
  ['Back', 10009],
  ...Array.from({ length: 10 }, (_, i): [string, number] => [`${i}`, 48 + i]),
  ['Minus', 189],
  ['VolumeUp', 447],
  ['VolumeDown', 448],
  ['VolumeMute', 449],
  ['ChannelUp', 427],
  ['ChannelDown', 428],
  ['ChannelList', 10073],
  ['PreviousChannel', 10190],
  ['MediaPlayPause', 10252],
  ['MediaRewind', 412],
  ['MediaFastForward', 417],
  ['MediaPlay', 415],
  ['MediaPause', 19],
  ['MediaStop', 413],
  ['MediaRecord', 416],
  ['MediaTrackPrevious', 10232],
  ['MediaTrackNext', 10233],
  ['ColorF0Red', 403],
  ['ColorF1Green', 404],
  ['ColorF2Yellow', 405],
  ['ColorF3Blue', 406],
  ['Menu', 18],
  ['Tools', 10135],
  ['Info', 457],
  ['Source', 10072],
  ['Exit', 10182],
  ['Caption', 10221],
  ['E-Manual', 10146],
  ['3D', 10199],
  ['Extra', 10253],
  ['PictureSize', 10140],
  ['Soccer', 10228],
  ['Teletext', 10200],
  ['MTS', 10195],
  ['Search', 10225],
  ['Guide', 458],
];

function samsungTV() {
  const registered = new Set<string>();
  const device = {
    getSupportedKeys: () => samsungKeys.map(([name, code]) => ({ name, code })),
    registerKey: vi.fn((name: string) => {
      registered.add(name);
    }),
    unregisterKey: vi.fn((name: string) => {
      registered.delete(name);
    }),
  };
  vi.stubGlobal('tizen', { tvinputdevice: device });
  return { device, registered };
}

test('Tizen: keyCode-only Back, media, colour and arrow keys reach the scene', async () => {
  samsungTV();
  const scene = mount('tizen', ['ColorF0Red']);
  try {
    await settle();
    expect(activeElement()?.id).toBe('one');

    // Arrows by keyCode move focus.
    press(39);
    await tick();
    expect(activeElement()?.id).toBe('two');
    press(40);
    await tick();
    expect(activeElement()?.id).toBe('four');
    press(38);
    await tick();
    expect(activeElement()?.id).toBe('two');

    // Media, colour and digit keys reach the focused node by their W3C names.
    expect(scene.keys).toEqual(['ArrowRight', 'ArrowDown', 'ArrowUp']);
    scene.keys.length = 0;
    press(417);
    press(412);
    press(403);
    press(10252);
    press(10233);
    press(53);
    expect(scene.keys).toEqual([
      'MediaFastForward',
      'MediaRewind',
      'ColorF0Red',
      'MediaPlayPause',
      'MediaTrackNext',
      '5',
    ]);

    // Tizen's Back (10009) goes through the Back dispatcher: the open
    // modal's onBack closes it once, and focus returns to the card.
    scene.open();
    await settle();
    expect(activeElement()?.id).not.toBe('two');
    press(10009);
    await settle();
    expect(scene.closed).toHaveBeenCalledTimes(1);
    expect(activeElement()?.id).toBe('two');

    await expectIdle();
  } finally {
    scene.stop();
  }
});

test('Tizen: the media keys are registered by default, more on request, and released on stop', async () => {
  const tv = samsungTV();
  const media = [
    'MediaPlay',
    'MediaPause',
    'MediaPlayPause',
    'MediaStop',
    'MediaFastForward',
    'MediaRewind',
    'MediaTrackNext',
    'MediaTrackPrevious',
  ];
  let scene = mount('tizen');
  await settle();
  expect([...tv.registered].sort()).toEqual([...media].sort());
  expect(tv.device.registerKey).toHaveBeenCalledTimes(media.length);
  scene.stop();
  expect(tv.registered.size).toBe(0);

  tv.device.registerKey.mockClear();
  scene = mount('tizen', ['ColorF0Red', 'ChannelUp', '1']);
  await settle();
  expect([...tv.registered].sort()).toEqual(
    [...media, 'ColorF0Red', 'ChannelUp', '1'].sort(),
  );
  scene.stop();
  expect(tv.registered.size).toBe(0);
  expect(tv.device.unregisterKey).toHaveBeenCalledTimes(media.length * 2 + 3);

  // A key this TV does not list is not asked for; one it refuses does not
  // keep the others from being registered.
  tv.device.registerKey.mockClear();
  tv.device.getSupportedKeys = () =>
    samsungKeys
      .filter(([name]) => name !== 'MediaTrackNext')
      .map(([name, code]) => ({ name, code }));
  tv.device.registerKey.mockImplementation((name: string) => {
    if (name === 'MediaRewind') throw new Error('refused');
    tv.registered.add(name);
  });
  scene = mount('tizen');
  await settle();
  expect(tv.device.registerKey).not.toHaveBeenCalledWith('MediaTrackNext');
  expect([...tv.registered].sort()).toEqual(
    media.filter((k) => k !== 'MediaTrackNext' && k !== 'MediaRewind').sort(),
  );
  scene.stop();
  expect(tv.registered.size).toBe(0);
});

test('webOS: the Magic Remote pointer focuses, and the 5-way keys go on from there', async () => {
  const scene = mount('webos');
  try {
    await settle();
    expect(activeElement()?.id).toBe('one');
    const move = pointer(scene.surface);
    const two = scene.nodes.get('two')!;

    // Pointer mode: the card under the cursor takes focus and hover.
    move(800, 240);
    await tick();
    expect(activeElement()?.id).toBe('two');
    expect(two.states.has('$hover')).toBe(true);

    // An arrow hides the cursor: the hover goes with it, and the keys move
    // from the card the pointer focused.
    cursor(false);
    expect(two.states.has('$hover')).toBe(false);
    press(39);
    await tick();
    expect(activeElement()?.id).toBe('three');
    // webOS's Back (461) by keyCode reaches the scene's dispatcher.
    scene.open();
    await settle();
    press(461);
    await settle();
    expect(scene.closed).toHaveBeenCalledTimes(1);
    expect(activeElement()?.id).toBe('three');

    // The cursor shows again: hover focus applies at once.
    cursor(true);
    move(300, 240);
    await tick();
    expect(activeElement()?.id).toBe('one');

    await expectIdle();
  } finally {
    scene.stop();
  }
});

test('webOS: the pointer focuses only inside an open modal, and still lands on its card after a resize', async () => {
  const scene = mount('webos');
  try {
    await settle();
    // Behind an open modal the cards are out of reach: focus stays in it.
    scene.open();
    await settle();
    const inside = activeElement()?.id;
    expect(inside).not.toMatch(/^(one|two|three|four)$/);
    pointer(scene.surface)(800, 240);
    await tick();
    expect(activeElement()?.id).toBe(inside);
    press(461);
    await settle();
    expect(scene.closed).toHaveBeenCalledTimes(1);

    // The stage is fitted again into a narrower window: the canvas moves and
    // shrinks, and the host reads its new box (it keeps one between fits).
    pointer(scene.surface)(1500, 240);
    await tick();
    expect(activeElement()?.id).toBe('three');
    scene.surface.style.width = '960px';
    window.dispatchEvent(new Event('resize'));
    await settle();
    const move = pointer(scene.surface);
    move(300, 240);
    await tick();
    expect(activeElement()?.id).toBe('one');
    move(300, 620);
    await tick();
    expect(activeElement()?.id).toBe('four');
  } finally {
    scene.stop();
  }
});

test('Tizen: the pointer does not move focus', async () => {
  samsungTV();
  const scene = mount('tizen');
  try {
    await settle();
    expect(activeElement()?.id).toBe('one');
    pointer(scene.surface)(800, 240);
    await tick();
    expect(activeElement()?.id).toBe('one');
  } finally {
    scene.stop();
  }
});
