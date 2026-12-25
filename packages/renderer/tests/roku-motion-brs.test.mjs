// The SDK fake runs a JavaScript model of the SolidMotion component
// (fakes/solid-motion.mjs) where the device runs the BrightScript. They must
// not drift: every field, sub and op named in the component's .xml and .brs is
// in the model, and the other way round, and every op, op field, comp field
// and report field the driver sends or reads (roku/motion/driver.ts) is one
// the component and the model use.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SolidMotion } from './fakes/solid-motion.mjs';

const components = new URL('../../platform/hosts/roku/components/', import.meta.url);
const xml = readFileSync(new URL('SolidMotion.xml', components), 'utf8');
const brs = readFileSync(new URL('SolidMotion.brs', components), 'utf8');
const model = readFileSync(new URL('./fakes/solid-motion.mjs', import.meta.url), 'utf8');
const driver = readFileSync(new URL('../roku/motion/driver.ts', import.meta.url), 'utf8');

const sorted = (values) => [...new Set(values)].sort();

/** The <interface> fields: id -> { type, onChange }. */
function xmlFields() {
  const fields = {};
  for (const [, attributes] of xml.matchAll(/<field\b([^>]*)\/?>/g)) {
    const attribute = (name) => attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    const spec = { type: attribute('type') };
    const onChange = attribute('onChange');
    if (onChange !== undefined) spec.onChange = onChange;
    fields[attribute('id')] = spec;
  }
  return fields;
}

/** The subs and functions the .brs declares. */
const brsSubs = () => sorted([...brs.matchAll(/^\s*(?:sub|function)\s+(\w+)\s*\(/gim)].map((match) => match[1]));

/** The subs the model's script defines. */
const modelSubs = () => sorted(Object.keys(SolidMotion.script({ top: {} }, { createObject() {} })));

/** The ops a source dispatches on: `o = "start"` in BrightScript, `o === 'start'` in the model. */
const opsIn = (source, pattern) => sorted([...source.matchAll(pattern)].map((match) => match[1]));
const brsOps = () => opsIn(brs, /\bo = "(\w+)"/g);

/** The members of `name` a source reads: `op.key`, `comp.from`. */
const reads = (source, name) => sorted([...source.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, 'g'))].map((match) => match[1]));

/** The members of a TypeScript interface or type in driver.ts. */
function members(name) {
  const start = driver.indexOf(`export interface ${name} {`);
  assert.ok(start >= 0, `no interface ${name} in driver.ts`);
  const body = driver.slice(start, driver.indexOf('\n}', start));
  return sorted([...body.matchAll(/^\s+(\w+)\??:/gm)].map((match) => match[1]));
}

/** The ops of driver.ts's Op type, with the fields each carries. */
function driverOps() {
  const start = driver.indexOf('export type Op =');
  const body = driver.slice(start, driver.indexOf(';\n\n', start));
  const ops = [];
  const fields = [];
  for (const [, line] of body.matchAll(/\| \{ ([^}]*) \}/g)) {
    const [, names] = line.match(/o: ((?:'\w+'(?: \| )?)+)/);
    ops.push(...[...names.matchAll(/'(\w+)'/g)].map((match) => match[1]));
    fields.push(...[...line.matchAll(/(\w+): /g)].map((match) => match[1]));
  }
  return { ops: sorted(ops), fields: sorted(fields) };
}

test('the model has the component\'s fields, with their types and onChange subs', () => {
  const fields = xmlFields();
  assert.deepEqual(Object.keys(fields).sort(), ['holder', 'report', 'request']);
  assert.deepEqual(SolidMotion.fields, fields);
  assert.match(xml, /<component name="SolidMotion" extends="Node">/);
  assert.equal(SolidMotion.name, 'SolidMotion');
  assert.equal(SolidMotion.extends, 'Node');
  assert.match(xml, /<script type="text\/brightscript" uri="SolidMotion\.brs" \/>/);
  // Every write of the request and of the report notifies, equal or not.
  assert.match(xml, /<field id="request"[^>]*alwaysNotify="true"/);
  assert.match(xml, /<field id="report"[^>]*alwaysNotify="true"/);
});

test('the model has the component\'s subs, and no others', () => {
  assert.ok(brsSubs().length >= 10, 'subs found in SolidMotion.brs: ' + brsSubs().join(', '));
  assert.deepEqual(modelSubs(), brsSubs());
  // A field's onChange and the pairs' observer name subs that exist.
  for (const [id, spec] of Object.entries(SolidMotion.fields))
    if (spec.onChange !== undefined) assert.ok(brsSubs().includes(spec.onChange), `${id}'s onChange ${spec.onChange} is no sub`);
  const observers = [...brs.matchAll(/observeFieldScoped\("state", "(\w+)"\)/g)].map((match) => match[1]);
  assert.deepEqual(observers, ['onPairState']);
  for (const name of observers) assert.ok(brsSubs().includes(name), `${name} is no sub`);
  assert.deepEqual([...model.matchAll(/observeFieldScoped\('state', '(\w+)'\)/g)].map((match) => match[1]), observers);
});

test('no local of the component shadows one of its subs', () => {
  // BrightScript has one namespace for both: a local named `start` hides the sub, which the model cannot show.
  const locals = sorted([...brs.matchAll(/^\s*(?:for each (\w+) in|for (\w+) =|(\w+) =)/gim)].map((match) => match[1] ?? match[2] ?? match[3]));
  assert.ok(locals.includes('pair') && locals.includes('origin'), 'locals found: ' + locals.join(', '));
  assert.deepEqual(locals.filter((name) => brsSubs().includes(name)), []);
});

test('the component, the model and the driver have the same ops', () => {
  assert.deepEqual(brsOps(), ['forget', 'pause', 'resume', 'set', 'start', 'stop']);
  assert.deepEqual(opsIn(model, /\bo === '(\w+)'/g), brsOps());
  assert.deepEqual(sorted(SolidMotion.ops), brsOps());
  assert.deepEqual(driverOps().ops, brsOps());
});

test('the fields of an op, a comp, a request and a report are the ones each side reads', () => {
  // An op: what the driver's Op type carries is what the component reads.
  assert.deepEqual(reads(brs, 'op'), driverOps().fields);
  assert.deepEqual(reads(model, 'op'), driverOps().fields);
  // A comp: to + (start - to) * a + v * b, from `from` or the live value plus `shift`, in `clamp`.
  assert.deepEqual(members('Comp'), ['a', 'b', 'clamp', 'from', 'shift', 'to', 'v']);
  assert.deepEqual(reads(brs, 'comp'), members('Comp'));
  assert.deepEqual(reads(model, 'comp'), members('Comp'));
  assert.deepEqual(sorted(SolidMotion.comp), members('Comp'));
  // A request: its serial and its ops, as the driver writes it.
  assert.deepEqual(reads(brs, 'request'), ['ops', 's']);
  assert.deepEqual(reads(model, 'request'), ['ops', 's']);
  assert.match(driver, /setProp\(this\.node, 'request', \{ s: [\w.]+, ops(?:: open\.ops)? \}\)/);
  // A report: its serial and the ops whose pairs ended.
  assert.deepEqual(members('MotionReport'), ['done', 's']);
  assert.match(brs, /m\.top\.report = \{ s: m\.serial, done: m\.done \}/);
  assert.match(model, /m\.top\.report = \{ s: m\.serial, done: m\.done \}/);
  assert.match(driver, /setProp\(this\.node, 'onReport', onReport\)/);
  assert.match(driver, /setProp\(this\.node, 'holder', this\.holder\)/);
  assert.match(driver, /createElement\('SolidMotion'\)/);
});

test('the pool keeps at most 32 idle pairs of a kind, 100 ms after they stopped, in the component and the model', () => {
  assert.match(brs, /if free\.count\(\) < 32 then/);
  assert.match(model, /if \(free\.length < 32\)/);
  assert.match(brs, /if pair\.anim\.state = "stopped" and now - pair\.stoppedAt >= 100 then/);
  assert.match(model, /if \(pair\.anim\.state === 'stopped' && now - pair\.stoppedAt >= 100\)/);
});
