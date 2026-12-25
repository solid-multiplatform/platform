// Probes of the roku-u03 device cases (motion-app.tsx, U03 in
// motion-cases.mjs) over decoded screenshots and the app's MOTION lines:
// curves with no SceneGraph name, baked into keys, play on the device where
// JS reads them.
import { sample } from './image.mjs';
import { SCREEN, U03, rgb } from './motion-cases.mjs';
import { noted } from './motion-u02-probes.mjs';

const worst = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** The first x on row `y` whose colour is within 40 of `color`, or -1. */
function leftEdge(img, y, color) {
  const want = rgb(color);
  for (let x = 0; x < SCREEN.w - 1; x++)
    if (worst(sample(img, x, y), want) <= 40) return x;
  return -1;
}

/** The screenshots the u03 probes need: [marker, key]. */
export const U03_SHOTS = [
  ['U03_PAUSED', 'u03Paused'],
  ['U03_DONE', 'u03Done'],
];

/** The bake costs the app printed, as lines for the report. */
export function bakeCosts(notes) {
  return notes.filter((note) => note.startsWith('U03_BAKE '));
}

/** Checks each case, as probeU02 does. Returns [{ pass, line }]. */
export function probeU03(image, notes) {
  const out = [];
  const check = (pass, line) => out.push({ pass, line });
  const near = (what, got, want, tolerance) =>
    check(
      Math.abs(got - want) <= tolerance,
      `${what}: got ${got}, want ${want} +-${tolerance}`,
    );
  const paused = image('u03Paused');
  const done = image('u03Done');
  U03.curves.forEach((curve, i) => {
    const y = curve.y + U03.h / 2;
    const read = noted(notes, 'U03_PAUSED', 'c' + i);
    // A device that played the span linearly would be at the half-way mark.
    check(
      Math.abs(read - (U03.x0 + U03.x1) / 2) > 100,
      `${curve.easing}: JS reads ${read} half way, not near the linear ${(U03.x0 + U03.x1) / 2}`,
    );
    near(
      `${curve.easing} paused: left edge against the JS read`,
      leftEdge(paused, y, curve.color),
      read,
      40,
    );
    near(
      `${curve.easing} landed: left edge`,
      leftEdge(done, y, curve.color),
      U03.x1,
      3,
    );
    near(
      `${curve.easing} landed: JS read`,
      noted(notes, 'U03_DONE', 'c' + i),
      U03.x1,
      0.5,
    );
  });
  const loop = U03.loop;
  near(
    'loop stopped in its wait before the second way back: JS read',
    noted(notes, 'U03_PAUSED', 'loop'),
    loop.x1,
    0.5,
  );
  near(
    'loop stopped: left edge against the JS read',
    leftEdge(paused, loop.y + loop.h / 2, loop.color),
    noted(notes, 'U03_PAUSED', 'loop'),
    40,
  );
  near(
    'loop stopped: left edge holds',
    leftEdge(done, loop.y + loop.h / 2, loop.color),
    leftEdge(paused, loop.y + loop.h / 2, loop.color),
    2,
  );
  return out;
}
