#!/usr/bin/env node
/**
 * Writes the comparator's fixtures (compare.mjs --self-test and the README's
 * examples use them):
 *
 * - short-flick-reference.json: the UIKit reference for `short-flick` at
 *   60 Hz, sampled on harness A's frames: matches `uikit-scroll`.
 * - short-flick-mismatch.json: the same flick drawn one frame late after the
 *   release: fails `uikit-scroll` (gated), and only reports against the
 *   provisional `uikit-scroll-nobounce`.
 * - spring-bouncy.json: SwiftUI's `.bouncy` from 0 to 400 sampled at 60 Hz:
 *   matches `springs`.
 *
 *   node packages/platform/tests/verify/traces/fixtures/make-fixtures.mjs
 */
import { writeFileSync } from 'node:fs';
import { makeTrace } from '../format.mjs';
import { frameTimes, script } from '../scripts.mjs';
import { simulate } from '../../reference/uikit-scroll.mjs';
import { oscillate, physics, constants } from '../../reference/springs.mjs';

const here = (/** @type {string} */ name) =>
  new URL(`./${name}`, import.meta.url);
/** Written with one sample or event per line. */
const write = (/** @type {string} */ name, /** @type {unknown} */ trace) =>
  writeFileSync(
    here(name),
    JSON.stringify(trace, null, 2).replace(
      /\[\n\s+([^\n[\]{}]+),\n\s+([^\n[\]{}]+)\n\s+\]/g,
      '[$1, $2]',
    ) + '\n',
  );

const flick = script('short-flick');
const rate = { hz: 60, drops: null };
const frames = frameTimes(rate, 4000);
const ref = simulate(flick, { frames, hz: 60 });
const times = frames.filter((t) => t <= ref.restAt + 100);
const release = /** @type {[number, string]} */ (
  ref.events.find((e) => e[1] === 'release')
)[0];
const meta = { harness: 'A', hz: 60, drops: null, ...flick.layout };
write(
  'short-flick-reference.json',
  makeTrace({
    id: 'short-flick@60',
    source: 'reference',
    subject: 'uikit-scroll',
    script: flick.id,
    unit: 'u',
    samples: times.map((t) => [t, ref.valueAt(t)]),
    events: ref.events,
    meta,
  }),
);
write(
  'short-flick-mismatch.json',
  makeTrace({
    id: 'short-flick@60',
    source: 'impl',
    subject: 'fixture: one frame late after release',
    script: flick.id,
    unit: 'u',
    samples: times.map((t) => [
      t,
      ref.valueAt(t > release ? t - 1000 / 60 : t),
    ]),
    events: ref.events,
    meta,
  }),
);

const spring = physics(constants.presets.bouncy);
const run = { from: 0, to: 400, velocity: 0 };
write(
  'spring-bouncy.json',
  makeTrace({
    id: 'spring-bouncy@60',
    source: 'reference',
    subject: 'springs',
    unit: 'u',
    samples: frameTimes(rate, 1200).map((t) => [
      t,
      oscillate(spring, run, t / 1000).value,
    ]),
    events: [[0, 'start']],
    meta: { spring: { duration: 500, bounce: 0.3 }, preset: 'bouncy', ...run },
  }),
);
