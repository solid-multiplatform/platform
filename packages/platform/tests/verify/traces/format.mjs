/**
 * `smp-trace/1`: one recorded value over time, from an implementation, a
 * reference model or a device (design/verify 3.1). Plain ESM: device agents
 * write and compare traces with Node alone.
 *
 * ```json
 * {
 *   "format": "smp-trace/1",
 *   "id": "short-flick@60",
 *   "source": "impl",
 *   "subject": "scroll-engine",
 *   "script": "short-flick",
 *   "unit": "u",
 *   "anchor": "start",
 *   "samples": [[0, 1000], [16.667, 1000], [33.333, 1010.4]],
 *   "events": [[0, "down"], [133.333, "release"], [2900, "rest"]],
 *   "meta": { "harness": "A", "hz": 60, "drops": null, "content": 8000, "viewport": 800, "start": 1000 }
 * }
 * ```
 *
 * - `samples` are `[t, value]`, t in ms, ascending, relative to the anchor:
 *   `start` (the script's or the run's t = 0, the default) or an event name
 *   (`release`), whose time in `events` is then 0.
 * - `meta` never holds device identifiers (serials, addresses): a model and an
 *   OS version at most.
 */

/** @typedef {'impl' | 'reference' | 'device'} TraceSource */
/** @typedef {'u' | 'pt' | 'dp' | 'px'} TraceUnit */
/**
 * @typedef {{
 *   format: 'smp-trace/1',
 *   id: string,
 *   source: TraceSource,
 *   subject: string,
 *   target?: string,
 *   script?: string,
 *   unit: TraceUnit,
 *   scale?: number,
 *   samples: [number, number][],
 *   events?: [number, string][],
 *   anchor?: string,
 *   meta?: Record<string, unknown>,
 * }} Trace
 */

export const FORMAT = 'smp-trace/1';
const SOURCES = ['impl', 'reference', 'device'];
const UNITS = ['u', 'pt', 'dp', 'px'];
const FIELDS = [
  'format',
  'id',
  'source',
  'subject',
  'target',
  'script',
  'unit',
  'scale',
  'samples',
  'events',
  'anchor',
  'meta',
];
/** Keys and values in `meta` that look like a device identifier. */
const IDENTIFYING_KEYS =
  /^(serial|udid|imei|mac|ip|address|host|deviceid|device_id|androidid)$/i;
const IDENTIFYING_VALUES = [
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/, // an IPv4 address
  /\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/i, // a MAC address
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, // a UUID (UDID)
];

/**
 * Every problem with a trace, as messages; empty when it is valid.
 * @param {unknown} trace
 * @returns {string[]}
 */
export function validateTrace(trace) {
  /** @type {string[]} */
  const errors = [];
  if (trace === null || typeof trace !== 'object' || Array.isArray(trace))
    return ['a trace is a JSON object'];
  const t = /** @type {Record<string, any>} */ (trace);
  for (const field of Object.keys(t))
    if (!FIELDS.includes(field)) errors.push(`unknown field "${field}"`);
  if (t.format !== FORMAT) errors.push(`format must be "${FORMAT}"`);
  if (typeof t.id !== 'string' || t.id === '')
    errors.push('id must be a non-empty string');
  if (!SOURCES.includes(t.source))
    errors.push(`source must be one of ${SOURCES.join(', ')}`);
  if (typeof t.subject !== 'string' || t.subject === '')
    errors.push('subject must be a non-empty string');
  for (const field of ['target', 'script', 'anchor'])
    if (t[field] !== undefined && typeof t[field] !== 'string')
      errors.push(`${field} must be a string`);
  if (!UNITS.includes(t.unit))
    errors.push(`unit must be one of ${UNITS.join(', ')}`);
  if (t.scale !== undefined && !(typeof t.scale === 'number' && t.scale > 0))
    errors.push('scale must be a positive number');
  if (!Array.isArray(t.samples) || t.samples.length === 0)
    errors.push('samples must be a non-empty array of [t, value]');
  else {
    let previous = -Infinity;
    t.samples.forEach((/** @type {unknown} */ s, /** @type {number} */ i) => {
      if (
        !Array.isArray(s) ||
        s.length !== 2 ||
        !s.every((n) => typeof n === 'number' && Number.isFinite(n))
      )
        errors.push(`sample ${i} is not [t, value] of finite numbers`);
      else if (s[0] < previous)
        errors.push(`sample ${i}: time goes back (${s[0]} after ${previous})`);
      else previous = s[0];
    });
  }
  if (t.events !== undefined) {
    if (!Array.isArray(t.events))
      errors.push('events must be an array of [t, name]');
    else
      t.events.forEach((/** @type {unknown} */ e, /** @type {number} */ i) => {
        if (
          !Array.isArray(e) ||
          e.length !== 2 ||
          typeof e[0] !== 'number' ||
          !Number.isFinite(e[0]) ||
          typeof e[1] !== 'string'
        )
          errors.push(`event ${i} is not [t, name]`);
      });
  }
  if (typeof t.anchor === 'string' && t.anchor !== 'start') {
    const named =
      Array.isArray(t.events) &&
      t.events.some(
        (/** @type {unknown[]} */ e) => Array.isArray(e) && e[1] === t.anchor,
      );
    if (!named)
      errors.push(`anchor "${t.anchor}" is not an event of the trace`);
  }
  if (t.meta !== undefined) {
    if (t.meta === null || typeof t.meta !== 'object' || Array.isArray(t.meta))
      errors.push('meta must be an object');
    else identifiers(t.meta, 'meta', errors);
  }
  return errors;
}

/**
 * Device identifiers anywhere in `value` (nested objects and arrays too).
 * @param {unknown} value @param {string} path @param {string[]} errors
 */
function identifiers(value, path, errors) {
  if (typeof value === 'string') {
    if (IDENTIFYING_VALUES.some((re) => re.test(value)))
      errors.push(`${path} looks like a device identifier`);
  } else if (value !== null && typeof value === 'object')
    for (const [key, inner] of Object.entries(value)) {
      if (!Array.isArray(value) && IDENTIFYING_KEYS.test(key))
        errors.push(
          `${path}.${key} would identify a device: record a model and an OS only`,
        );
      identifiers(inner, `${path}.${key}`, errors);
    }
}

/**
 * The time of the trace's anchor on its own clock: 0 for `start` (or none),
 * else the anchor event's time.
 * @param {Trace} trace
 */
export function anchorTime(trace) {
  if (trace.anchor === undefined || trace.anchor === 'start') return 0;
  const event = trace.events?.find((e) => e[1] === trace.anchor);
  if (event === undefined)
    throw new Error(
      `trace ${trace.id}: anchor "${trace.anchor}" is not an event`,
    );
  return event[0];
}

/**
 * A trace from its parts, with times and values rounded to a thousandth so
 * that traces written to disk compare byte for byte across runs.
 * @param {Omit<Trace, 'format'>} parts
 * @returns {Trace}
 */
export function makeTrace(parts) {
  const r = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;
  /** @type {Trace} */
  const trace = {
    format: FORMAT,
    ...parts,
    samples: parts.samples.map(([t, v]) => [r(t), r(v)]),
  };
  if (parts.events !== undefined)
    trace.events = parts.events.map(([t, name]) => [r(t), name]);
  return trace;
}
