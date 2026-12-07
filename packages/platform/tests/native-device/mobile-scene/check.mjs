import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../../roku-device/image.mjs';

export function checkMobileScene(report, screenshot) {
  assert.ok(!report.error, report.error);
  const { width, height, data } = decodePng(screenshot);
  const scale = width / report.width;
  assert.ok(
    Math.abs(height / scale - report.height) < 2,
    'viewport matches screenshot',
  );
  const near = (a, b) => Math.abs(a - b) < 2;
  assert.equal(report.count, 1);
  assert.ok(
    near(report.left.x, 20) && near(report.left.y, 120),
    'left item is padded and centred',
  );
  assert.ok(
    report.textWidth > 10 &&
      near(report.right.x, 20 + 64 + 24 + report.textWidth) &&
      near(report.right.y, 120),
    'text measurement and two gaps position the right item',
  );
  function pixel(x, y) {
    const at = (Math.floor(y * scale) * width + Math.floor(x * scale)) * 4;
    return Array.from(data.slice(at, at + 3));
  }
  function matches(x, y, expected) {
    return pixel(x, y).every((c, i) => Math.abs(c - expected[i]) <= 4);
  }
  assert.ok(matches(32, 140, [145, 42, 69]), 'left button painted');
  assert.ok(
    matches(report.right.x + 20, 140, [49, 172, 117]),
    'activated button painted green',
  );
  let ink = 0;
  for (let y = 110; y < 168; y++)
    for (let x = 96; x < 96 + report.textWidth; x++) {
      if (pixel(x, y).every((c) => c > 180)) ink++;
    }
  assert.ok(ink > 8, `visible glyphs between the two buttons (ink=${ink})`);
  return 'flex padding, gaps and measured text matched the screenshot; Right then Enter activated the second button';
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  console.log(
    checkMobileScene(
      JSON.parse(readFileSync(process.argv[2], 'utf8')),
      readFileSync(process.argv[3]),
    ),
  );
}
