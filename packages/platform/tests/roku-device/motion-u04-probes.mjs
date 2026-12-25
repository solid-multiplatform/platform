// Probes of the roku-u04 device cases (motion-app.tsx, U04 in
// motion-cases.mjs) over decoded screenshots and the app's MOTION lines: what
// the motion driver composes on the device is where JS reads it.
import { sample } from './image.mjs';
import { SCREEN, U04, rgb } from './motion-cases.mjs';
import { noted } from './motion-u02-probes.mjs';

const worst = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** The first x on row `y` whose colour is within 40 of `color`, or -1. */
function leftEdge(img, y, color) {
  const want = rgb(color);
  for (let x = 0; x < SCREEN.w - 1; x++)
    if (worst(sample(img, x, y), want) <= 40) return x;
  return -1;
}

/** The screenshots the u04 probes need: [marker, key]. */
export const U04_SHOTS = [
  ['U04_PAUSED', 'u04Paused'],
  ['U04_DONE', 'u04Done'],
];

/** Checks each case, as probeU02 does. Returns [{ pass, line }]. */
export function probeU04(image, notes) {
  const out = [];
  const check = (pass, line) => out.push({ pass, line });
  const near = (what, got, want, tolerance) =>
    check(
      Math.abs(got - want) <= tolerance,
      `${what}: got ${got}, want ${want} +-${tolerance}`,
    );
  const { merge, mount, burst } = U04;
  const paused = image('u04Paused');
  const done = image('u04Done');
  const read = noted(notes, 'U04_PAUSED', 'merge');
  const linear = merge.x0 + ((merge.x1 - merge.x0) * merge.at) / merge.duration;
  check(
    linear - read > 80,
    `x beside y: JS reads ${read}, not near the linear ${linear}`,
  );
  // On the row y ended at: it is there, and x is where its own curve has it.
  near(
    'x beside y, paused: left edge against the JS read',
    leftEdge(paused, merge.y1 + merge.h / 2, merge.color),
    read,
    40,
  );
  near('y beside x: JS read', noted(notes, 'U04_PAUSED', 'y'), merge.y1, 0);
  near(
    'y beside x: ms to its own end',
    noted(notes, 'U04_PAUSED', 'yMs'),
    merge.yDuration,
    60,
  );
  near(
    'x beside y, landed: left edge',
    leftEdge(done, merge.y1 + merge.h / 2, merge.color),
    merge.x1,
    3,
  );
  near(
    'mount changed under a run, paused: left edge against the JS read',
    leftEdge(paused, mount.y + mount.h / 2, mount.color),
    noted(notes, 'U04_PAUSED', 'mount') - mount.w / 2,
    40,
  );
  near(
    'mount changed under a run, landed: left edge',
    leftEdge(done, mount.y + mount.h / 2, mount.color),
    mount.x1 - mount.w / 2,
    3,
  );
  for (let round = 0; round < burst.rounds; round++) {
    const line = `U04_BURST round=${round}`;
    near(
      `burst ${round}: JS read`,
      noted(notes, line, 'x'),
      (burst.count - 1) * 10,
      0,
    );
    // Its own end, not the deadline 250 ms after it.
    near(
      `burst ${round}: ms to the last run's end`,
      noted(notes, line, 'ms'),
      burst.duration,
      120,
    );
  }
  return out;
}
