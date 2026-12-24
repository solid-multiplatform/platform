// PNG output, read back with the decoder the Roku runners use.
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePng } from '../../../packages/platform/tests/roku-device/image.mjs';
import { encodePng, pngSize } from '../lib/png.mjs';

const image = {
  width: 3,
  height: 2,
  data: Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 128, 40, 50, 60,
    0, 70, 80, 90, 255,
  ]),
};

test('RGB PNG round trip', () => {
  const png = encodePng(image);
  assert.deepEqual(pngSize(png), { width: 3, height: 2 });
  const back = decodePng(png);
  assert.equal(back.width, 3);
  for (let i = 0; i < 6; i++)
    assert.deepEqual(
      [...back.data.subarray(i * 4, i * 4 + 3)],
      [...image.data.subarray(i * 4, i * 4 + 3)],
    );
});

test('RGBA PNG keeps alpha', () => {
  const back = decodePng(encodePng(image, { alpha: true }));
  assert.deepEqual([...back.data], [...image.data]);
});

test('pngSize rejects other files', () => {
  assert.throws(() => pngSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0])));
});
