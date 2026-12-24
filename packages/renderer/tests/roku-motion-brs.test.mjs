// The SDK fake runs a JavaScript model of the SolidMotionGroup component
// (fakes/solid-motion-group.mjs) where the device runs the BrightScript. They
// must not drift: every field, sub and request action named in the component's
// .xml and .brs is in the model, and the other way round, and every request
// field, state field and action the renderer sends (roku/motion/channel.ts) is
// one the component has.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SolidMotionGroup } from './fakes/solid-motion-group.mjs';

const components = new URL('../../platform/hosts/roku/components/', import.meta.url);
const xml = readFileSync(new URL('SolidMotionGroup.xml', components), 'utf8');
const brs = readFileSync(new URL('SolidMotionGroup.brs', components), 'utf8');
const channel = readFileSync(new URL('../roku/motion/channel.ts', import.meta.url), 'utf8');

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

/** The request actions requestMotion compares against. */
const brsActions = () => sorted([...brs.matchAll(/\baction\s*(?:=|<>)\s*"(\w+)"/g)].map((match) => match[1]));

/** The subs the model's script defines. */
const modelSubs = () => sorted(Object.keys(SolidMotionGroup.script({ top: {} }, { createObject() {} })));

test('the model has the component\'s fields, with their types and onChange subs', () => {
  const fields = xmlFields();
  assert.ok(Object.keys(fields).length > 0, 'no field found in SolidMotionGroup.xml');
  assert.deepEqual(SolidMotionGroup.fields, fields);
  assert.match(xml, /<component name="SolidMotionGroup" extends="Group">/);
  assert.equal(SolidMotionGroup.name, 'SolidMotionGroup');
  assert.equal(SolidMotionGroup.extends, 'Group');
  assert.match(xml, /<script type="text\/brightscript" uri="SolidMotionGroup\.brs" \/>/);
});

test('the model has the component\'s subs, and no others', () => {
  assert.ok(brsSubs().length >= 10, 'subs found in SolidMotionGroup.brs: ' + brsSubs().join(', '));
  assert.deepEqual(modelSubs(), brsSubs());
  // A field's onChange and a scoped observer name subs that exist.
  for (const [id, spec] of Object.entries(SolidMotionGroup.fields))
    if (spec.onChange !== undefined) assert.ok(brsSubs().includes(spec.onChange), `${id}'s onChange ${spec.onChange} is no sub`);
  for (const [, name] of brs.matchAll(/return "(on\w+State)"/g)) assert.ok(brsSubs().includes(name), `${name} is no sub`);
});

test('the model acts on the component\'s request actions, and no others', () => {
  assert.deepEqual(brsActions(), ['pause', 'resume', 'snap', 'start', 'stop']);
  assert.deepEqual(sorted(SolidMotionGroup.actions), brsActions());
  const model = readFileSync(new URL('./fakes/solid-motion-group.mjs', import.meta.url), 'utf8');
  const modelActions = sorted([...model.matchAll(/\baction\s*(?:===|!==)\s*'(\w+)'/g)].map((match) => match[1]));
  assert.deepEqual(modelActions, brsActions());
});

test('what the renderer sends is what the component reads', () => {
  const fields = xmlFields();
  const named = sorted([...channel.matchAll(/'((?:x|y|alpha)(?:Request|State))'/g)].map((match) => match[1]));
  const outputs = sorted([...channel.matchAll(/'on((?:X|Y|Alpha)State)'/g)].map((match) => match[1].charAt(0).toLowerCase() + match[1].slice(1)));
  assert.deepEqual(named, ['alphaRequest', 'xRequest', 'yRequest']);
  assert.deepEqual(outputs, ['alphaState', 'xState', 'yState']);
  for (const field of [...named, ...outputs]) assert.ok(field in fields, `${field} is no field of the component`);
  const sent = sorted([...channel.matchAll(/action: '(\w+)'/g)].map((match) => match[1]));
  assert.deepEqual(sent, brsActions());
});
