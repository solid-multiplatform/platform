import { expect, it } from 'vitest';
import { createSignal } from 'solid-js';
import { type ElementNode } from '@solid-multiplatform/platform';
import { renderer } from './setup.js';

it('passes packed RGBA to the backend for initial and updated scene colours', () => {
  // Build the strings at runtime so a bundler transform cannot mask a failure.
  const [color, change] = createSignal('#' + '101820ff');
  let tile!: ElementNode;
  let label!: ElementNode;
  const dispose = renderer.render(() => (
    <view ref={tile} color={color()} colorTop={'#' + 'a3c'} border={{ width: 2, color: color() }}>
      <text ref={label} color={'#' + '00cc99'}>{'#' + 'abc'}</text>
    </view>
  ));
  try {
    expect(tile.lng.color).toBe(0x101820ff);
    expect(tile.lng.colorTop).toBe(0xaa33ccff);
    expect(tile.lng.shader?.props?.['border-color']).toBe(0x101820ff);
    expect(label.lng.color).toBe(0x00cc99ff);
    expect(label.lng.text).toBe('#' + 'abc');
    change('#' + 'abc0');
    expect(tile.lng.color).toBe(0xaabbcc00);
  } finally {
    dispose();
  }
});
