// Probes of the roku-u02 device cases (motion-app.tsx, U02 in
// motion-cases.mjs) over decoded screenshots and the app's MOTION lines.
// run-motion.mjs uses them; so can a run driven through scripts/lab.
import { sample } from './image.mjs';
import { BG, SCREEN, U02, rgb } from './motion-cases.mjs';

const worst = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** The first x on row `y` whose colour is within 40 of `color`, or -1. */
function leftEdge(img, y, color) {
  const want = rgb(color);
  for (let x = 0; x < SCREEN.w - 1; x++)
    if (worst(sample(img, x, y), want) <= 40) return x;
  return -1;
}

/** The first y in column `x`, from `from` down, whose colour is within 40 of `color`, or -1. */
function topEdge(img, x, from, color) {
  const want = rgb(color);
  for (let y = from; y < SCREEN.h - 1; y++)
    if (worst(sample(img, x, y), want) <= 40) return y;
  return -1;
}

/** The number after `name=` in the MOTION line that starts with `marker`. */
export function noted(notes, marker, name) {
  const line = notes.find((note) => note.startsWith(marker + ' '));
  return Number(
    line?.match(new RegExp('\\b' + name + '=(-?[\\d.]+)'))?.[1] ?? NaN,
  );
}

/** The screenshots the u02 probes need: [marker, key]. */
export const U02_SHOTS = [
  ['U02_ENTER', 'u02Enter'],
  ['U02_MOUNT_PAUSED', 'u02MountPaused'],
  ['U02_MOUNT_DONE', 'u02MountDone'],
  ['U02_RTL_PAUSED', 'u02RtlPaused'],
  ['U02_RTL_DONE', 'u02RtlDone'],
  ['U02_STOP_WRITE_DONE', 'u02StopWrite'],
  ['U02_ROW', 'u02Row'],
];

/**
 * Checks each case; `image(key)` decodes a screenshot, `notes` are the MOTION
 * lines. Returns [{ pass, line }].
 */
export function probeU02(image, notes) {
  const out = [];
  const check = (pass, line) => out.push({ pass, line });
  const near = (what, got, want, tolerance) =>
    check(
      Math.abs(got - want) <= tolerance,
      `${what}: got ${got}, want ${want} +-${tolerance}`,
    );

  // Enter fade: nearly clear early on; a run that starts from the device's 1 shows it whole.
  const enter = image('u02Enter');
  const { fade, slide, mount, rtl, stop, row } = U02;
  const red = sample(enter, fade.x + fade.w / 2, fade.y + fade.h / 2)[0];
  const alpha = (red - rgb(BG)[0]) / (rgb(fade.color)[0] - rgb(BG)[0]);
  check(
    alpha <= 0.35,
    `enter fade: opacity ${alpha.toFixed(3)} a few seconds into a 20 s fade from 0, want <= 0.35`,
  );
  // Slide from hidden: still near its hidden pose; from the device's 0,0 it would come down from the top.
  const top = topEdge(enter, slide.x + slide.w / 2, 0, slide.color);
  check(
    top >= slide.hidden - 0.35 * (slide.hidden - slide.shown) &&
      top <= slide.hidden + 4,
    `slide from hidden: top ${top} a few seconds into a 20 s slide from ${slide.hidden} to ${slide.shown}`,
  );
  const leftOfSlide = leftEdge(
    enter,
    Math.max(top, 0) + slide.h / 4,
    slide.color,
  );
  near(
    'slide from hidden: left edge (the other axis)',
    leftOfSlide,
    slide.x,
    4,
  );

  // Mount: paused half way, the device is at the mapped value of what JS reads.
  near(
    'mount paused: left edge against the JS read',
    leftEdge(image('u02MountPaused'), mount.y + mount.h / 2, mount.color),
    noted(notes, 'U02_MOUNT_PAUSED', 'x') - mount.w / 2,
    25,
  );
  near(
    'mount landed: left edge',
    leftEdge(image('u02MountDone'), mount.y + mount.h / 2, mount.color),
    mount.x1 - mount.w / 2,
    14,
  );

  // RTL: the same in a mirrored parent.
  near(
    'rtl paused: left edge against the JS read',
    leftEdge(image('u02RtlPaused'), rtl.y + rtl.h / 2, rtl.color),
    SCREEN.w - noted(notes, 'U02_RTL_PAUSED', 'x') - rtl.w,
    25,
  );
  near(
    'rtl landed: left edge',
    leftEdge(image('u02RtlDone'), rtl.y + rtl.h / 2, rtl.color),
    SCREEN.w - rtl.x1 - rtl.w,
    14,
  );

  // A write in the turn of stop() stays: the stopped run's report does not move it back.
  near(
    'stop then write: left edge',
    leftEdge(image('u02StopWrite'), stop.y + stop.h / 2, stop.color),
    stop.write,
    14,
  );
  near(
    'stop then write: JS read',
    noted(notes, 'U02_STOP_WRITE_DONE', 'x'),
    stop.write,
    0.5,
  );

  // Row reversed inside its scroll: item 0 (its own colour) is back at x 0.
  const shown = sample(image('u02Row'), row.w / 2, row.y + row.h / 2);
  check(
    worst(shown, rgb(row.first)) <= 40,
    `row reversal: colour at item 0's place [${shown.map(Math.round)}], want item 0's [${rgb(row.first)}]`,
  );
  near('row reversal: selected', noted(notes, 'U02_ROW', 'selected'), 0, 0);
  near('row reversal: JS x', noted(notes, 'U02_ROW', 'x'), 0, 0.5);
  return out;
}
