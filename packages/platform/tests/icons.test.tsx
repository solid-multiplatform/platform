// The raster icons: a named PNG the build staged, drawn as an image node and
// tinted by the node's colour. Where the files are comes from the app's
// settings, as the fonts do; there is no setter a host calls.
import * as v from 'vitest';
import { createComponent } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  ChevronIcon,
  CloseIcon,
  IconImage,
} from '@solid-multiplatform/platform/primitives';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
import { AppScope } from '../src/app/context.js';
import { FRAMEWORK_ICONS, iconUrl } from '../src/sdk/icons.js';
import { renderer, waitForUpdate } from './setup.js';

/** Every image node under `node`, in order. */
const images = (node: unknown): lng.ElementNode[] => {
  if (!lng.isINode(node)) return [];
  const own =
    lng.isElementNode(node) && typeof node.src === 'string' ? [node] : [];
  return [...own, ...node.children.flatMap((child) => images(child))];
};

v.test('iconUrl joins a base and a name, and falls back to ./icons', () => {
  v.expect(iconUrl(undefined, 'close')).toBe('./icons/close.png');
  v.expect(iconUrl('file:///app/icons', 'close')).toBe(
    'file:///app/icons/close.png',
  );
  v.expect(iconUrl('pkg:/icons/', 'chevron-left')).toBe(
    'pkg:/icons/chevron-left.png',
  );
  v.expect(FRAMEWORK_ICONS).toEqual([
    'check',
    'chevron-down',
    'chevron-left',
    'chevron-right',
    'close',
  ]);
});

v.test(
  'an icon is one image node: the file by name, the size, the tint',
  async () => {
    let box!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={box} width={400} height={100}>
        <IconImage name="check" size={24} />
        <IconImage name="library" size={32} color={0xff0000ff} x={40} y={8} />
        <CloseIcon size={18} color={0x112233ff} />
        <ChevronIcon size={16} color={0x445566ff} />
        <ChevronIcon size={16} color={0x445566ff} direction="left" />
        <ChevronIcon size={16} color={0x445566ff} direction="right" />
      </view>
    ));
    await waitForUpdate();
    v.expect(
      images(box).map((node) => [
        node.src,
        node.width,
        node.height,
        node.color,
      ]),
    ).toEqual([
      ['./icons/check.png', 24, 24, 0xffffffff],
      // A name that is not the framework's is the app's own file.
      ['./icons/library.png', 32, 32, 0xff0000ff],
      ['./icons/close.png', 18, 18, 0x112233ff],
      ['./icons/chevron-down.png', 16, 16, 0x445566ff],
      ['./icons/chevron-left.png', 16, 16, 0x445566ff],
      ['./icons/chevron-right.png', 16, 16, 0x445566ff],
    ]);
    v.expect([images(box)[1]!.x, images(box)[1]!.y]).toEqual([40, 8]);
    dispose();
  },
);

v.test(
  "the base comes from the app's settings, through the entry a build generates",
  async () => {
    // What a target's generated entry does: `icons` is in the settings, next
    // to the fonts, and the app's component is wrapped by `appEntry`.
    const entry = appEntry(
      () => <CloseIcon size={18} color={0xffffffff} />,
      {},
      { icons: 'file:///app/icons' },
    );
    // The setting is the app's, not one of the options the host is started with.
    v.expect(entry.options).not.toHaveProperty('icons');
    let app!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={app} width={400} height={100}>
        {entry.root()}
      </view>
    ));
    await waitForUpdate();
    v.expect(images(app).map((node) => node.src)).toEqual([
      'file:///app/icons/close.png',
    ]);
    dispose();

    // Two apps on one page keep their own base: nothing is module state.
    let both!: lng.ElementNode;
    const two = renderer.render(() => (
      <view ref={both} width={400} height={100}>
        {createComponent(AppScope.Provider, {
          value: { plugins: {}, icons: 'pkg:/icons' },
          get children() {
            return <CloseIcon size={18} color={0xffffffff} />;
          },
        })}
        <CloseIcon size={18} color={0xffffffff} />
      </view>
    ));
    await waitForUpdate();
    v.expect(images(both).map((node) => node.src)).toEqual([
      'pkg:/icons/close.png',
      './icons/close.png',
    ]);
    two();
  },
);
