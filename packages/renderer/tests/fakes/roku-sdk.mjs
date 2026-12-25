// The device boundary of the Roku backend, for tests in plain Node and in the
// platform's Chromium tests (packages/platform/tests/webgl/scenegraph-sdk
// re-exports this file): the calls roku/*.ts makes on `@roku-sdk/solid` and
// `@roku-sdk/rsg-ts/runtime`, in front of a fake render thread.
//
// Every node has two views:
// - The TS-side mirror, `node.props` and `node.children`: written at once, as
//   the SDK's own handles are. Tests that check what the renderer wrote read it.
// - `device(node)`: the render thread's state. Writes, inserts and handler
//   registrations are queued per transaction and applied in order at the
//   microtask commit, as @roku-sdk/common's transaction manager does; removals
//   are applied at the end of the commit unless the node was inserted again
//   (the SDK's preCommit). A component's onChange subs for fields written by
//   the transaction run after the commit; fields its own script writes notify
//   at once. An output field the TS side observes (`setProp(node, 'onX', fn)`)
//   reaches `fn` after the pass that wrote it: in a later macrotask after a
//   commit, as the SDK's toTS does, and in a microtask after a timer pass.
//
// The render thread runs no frame loop. Animations (scenegraph-animation.mjs)
// are computed from the render clock when a pass starts or a test reads
// device(node), and each running one arms one timer, for its end. The clock is
// real time (performance.now) until `device.manual()`; then it moves only with
// `device.advance(ms)`, which ends due runs in order and arms nothing.
//
// Components with a JavaScript model (solid-motion.mjs) run that model, sub
// for sub, where the device runs the BrightScript.
import { INTERPOLATORS, animationFields, createAnimations, interpolatorFields } from './scenegraph-animation.mjs';
import { SolidMotion } from './solid-motion.mjs';

let nextRef = 1;

/** How many nodes of each type have been created, for tests that count them. */
export const created = {};

// ---- the render thread -------------------------------------------------------

/** Component types the fake runs a model of. */
const COMPONENTS = { SolidMotion };

/** Types that are not Groups: no translation, no opacity. */
const NOT_GROUPS = new Set(['font', 'effect', 'Animation', ...INTERPOLATORS]);

function fieldsFor(type) {
  if (type === 'Animation') return animationFields();
  if (INTERPOLATORS.has(type)) return interpolatorFields();
  if (NOT_GROUPS.has(type)) return {};
  const component = COMPONENTS[type];
  // A component that extends Node has its id and its own fields.
  const fields =
    component?.extends === 'Node'
      ? { id: '' }
      : { id: '', translation: [0, 0], opacity: 1, scale: [1, 1], rotation: 0, scaleRotateCenter: [0, 0], visible: true };
  if (component) {
    for (const [name, spec] of Object.entries(component.fields)) {
      fields[name] = spec.type === 'float' ? 0 : spec.type === 'assocarray' ? {} : undefined;
    }
  }
  return fields;
}

/** A node on the render thread. `handle` is the TS-side node; nodes a script makes have none. */
class SGNode {
  constructor(type, handle) {
    this.type = type;
    this.handle = handle;
    this.fields = fieldsFor(type);
    this.parent = null;
    this.children = [];
    /** field -> [{ script, callback }]: observeFieldScoped */
    this.observers = null;
    /** Fields the TS side registered a handler for. */
    this.outputs = null;
    /** The component's script, for a type in COMPONENTS. */
    this.script = null;
    /** An Animation's current run. */
    this.run = null;
    this.stoppedInPass = -1;
    this.proxy = null;
  }
}

/** handle -> SGNode */
const nodes = new WeakMap();
/** The render clock while it is manual; undefined for real time. */
let manualNow;
let passId = 0;
let inPass = false;
/** The script running now: observeFieldScoped binds to it. */
let current = null;
/** onChange subs owed for fields the transaction wrote: [script, sub] in write order. */
let changes = [];
/** Output field writes on their way to the TS side. */
const outbox = [];
let delivering = false;
/** Transactions as committed, while a test records them. */
let log = null;
/** Removals waiting for the next commit, as the SDK's nodesToRemove. */
const removals = new Set();

const now = () => (manualNow !== undefined ? manualNow : performance.now());

const animations = createAnimations({
  now,
  passId: () => passId,
  manual: () => manualNow !== undefined,
  assign: (node, name, value) => assign(node, name, value, false),
  find: (from, id) => findById(from, id),
  arm: (fn, ms) => setTimeout(fn, ms),
  disarm: (timer) => clearTimeout(timer),
  pass: (fn) => runPass('timer', fn),
});

/**
 * One render-thread callback. It starts with the frame: every running
 * Animation writes its fields as of the render clock. `kind` decides how the
 * output fields written in it reach the TS side.
 */
function runPass(kind, fn) {
  if (inPass) return fn();
  inPass = true;
  passId++;
  try {
    animations.catchUp(now());
    fn();
  } finally {
    inPass = false;
  }
  if (outbox.length > 0 && !delivering) {
    delivering = true;
    if (kind === 'commit') setTimeout(deliver, 0);
    else void Promise.resolve().then(deliver);
  }
}

const handlerName = (field) => 'on' + field.charAt(0).toUpperCase() + field.slice(1);

function deliver() {
  delivering = false;
  const batch = outbox.splice(0);
  let failure;
  for (const { handle, field, value } of batch) {
    if (device.lose && device.lose(handle, field, value)) continue;
    const handler = handle.props[handlerName(field)];
    if (typeof handler !== 'function') continue;
    try {
      handler(value);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

const isObject = (value) => value !== null && typeof value === 'object';
/** A field value as a read gets it: arrays and associative arrays copied; a node (a script's proxy) as it is. */
const clone = (value) => (Array.isArray(value) ? value.slice() : isObject(value) && !isHandle(value) && !value[SG] ? { ...value } : value);
const isHandle = (value) => isObject(value) && typeof value.r === 'number' && isObject(value.props);

/** A field write on the render thread, with what it notifies. */
function assign(node, name, value, fromTransaction) {
  const before = node.fields[name];
  node.fields[name] = value;
  if (node.type === 'Animation' && name === 'control') animations.control(node, value);
  // Arrays and associative arrays notify on every write; scalars on a change.
  if (!isObject(value) && before === value) return;
  const spec = node.script?.model.fields[name];
  if (spec?.onChange) {
    if (fromTransaction) changes.push([node.script, spec.onChange]);
    else call(node.script, spec.onChange);
  }
  const observers = node.observers?.get(name);
  if (observers) {
    for (const observer of observers.slice()) call(observer.script, observer.callback, fieldEvent(node, name, value));
  }
  if (node.outputs?.has(name)) outbox.push({ handle: node.handle, field: name, value: clone(value) });
}

function call(script, sub, ...args) {
  const fn = script.subs[sub];
  if (typeof fn !== 'function') throw new Error(script.model.name + ' has no sub ' + sub);
  const previous = current;
  current = script;
  try {
    fn(...args);
  } finally {
    current = previous;
  }
}

function fieldEvent(node, field, value) {
  return { getData: () => clone(value), getField: () => field, getNode: () => node.fields.id, getRoSGNode: () => wrap(node) };
}

function detach(node) {
  const parent = node.parent;
  if (!parent) return;
  const at = parent.children.indexOf(node);
  if (at >= 0) parent.children.splice(at, 1);
  node.parent = null;
}

function insert(parent, node, anchor) {
  if (node === anchor) return;
  detach(node);
  const at = anchor ? parent.children.indexOf(anchor) : -1;
  if (at < 0) parent.children.push(node);
  else parent.children.splice(at, 0, node);
  node.parent = parent;
}

function findIn(node, id) {
  if (node.fields.id === id) return node;
  for (const child of node.children) {
    const found = findIn(child, id);
    if (found) return found;
  }
  return null;
}

/** A node by id, from `from`'s place in the tree: `from`, then each ancestor, with what is under them. */
function findById(from, id) {
  for (let scope = from; scope; scope = scope.parent) {
    const found = findIn(scope, id);
    if (found) return found;
  }
  return null;
}

/** What a script gets for a node: its fields, read as copies, and the roSGNode methods it calls. */
const METHODS = {
  appendChild(node, child) {
    insert(node, unwrap(child), null);
    return true;
  },
  removeChild(node, child) {
    const target = unwrap(child);
    if (target.parent === node) detach(target);
    return true;
  },
  getParent: (node) => (node.parent ? wrap(node.parent) : undefined),
  getField: (node, field) => clone(node.fields[field]),
  setField(node, field, value) {
    assign(node, field, value, false);
    return true;
  },
  getChildCount: (node) => node.children.length,
  findNode: (node, id) => {
    const found = findIn(node, id);
    return found ? wrap(found) : undefined;
  },
  observeFieldScoped(node, field, callback) {
    if (!current) throw new Error('observeFieldScoped outside a script');
    node.observers ??= new Map();
    const list = node.observers.get(field) ?? [];
    list.push({ script: current, callback });
    node.observers.set(field, list);
    return true;
  },
  unobserveFieldScoped(node, field) {
    const list = node.observers?.get(field);
    if (list) node.observers.set(field, list.filter((observer) => observer.script !== current));
    return true;
  },
};

const SG = Symbol('SGNode');

function wrap(node) {
  node.proxy ??= new Proxy(node, {
    get(target, key) {
      if (key === SG) return target;
      const method = METHODS[key];
      if (method) return (...args) => method(target, ...args);
      return clone(target.fields[key]);
    },
    set(target, key, value) {
      assign(target, key, value, false);
      return true;
    },
  });
  return node.proxy;
}

const unwrap = (node) => node[SG];

function createObject(kind, type) {
  // A clock from its creation, in whole ms (mark() is not modelled).
  if (kind === 'roTimespan') {
    const from = now();
    return { totalMilliseconds: () => Math.floor(now() - from) };
  }
  if (kind !== 'roSGNode') throw new Error('createObject ' + kind + ' is not modelled');
  return wrap(make(type, null));
}

function make(type, handle) {
  const node = new SGNode(type, handle);
  const component = COMPONENTS[type];
  if (component) {
    const m = {};
    const script = { model: component, m, subs: null, node };
    m.top = wrap(node);
    script.subs = component.script(m, { createObject });
    node.script = script;
    call(script, 'init');
  }
  return node;
}

// ---- transactions -------------------------------------------------------------

let transaction = null;

function queue(op) {
  if (transaction === null) {
    transaction = [];
    void Promise.resolve().then(commit);
  }
  transaction.push(op);
}

function commit() {
  const ops = transaction;
  transaction = null;
  if (log) log.push(ops.map(({ k, node, name, value, field, parent }) => ({ k, node, name, value, field, parent })));
  runPass('commit', () => {
    for (const op of ops) apply(op);
    for (const handle of removals) {
      const node = nodes.get(handle);
      if (node) detach(node);
    }
    removals.clear();
    // The component subs for what the transaction wrote, once per sub, in order.
    const owed = changes;
    changes = [];
    const seen = new Set();
    for (const [script, sub] of owed) {
      const key = script.node.handle?.r + ':' + sub;
      if (seen.has(key)) continue;
      seen.add(key);
      call(script, sub);
    }
  });
}

/** The render thread's node for a handle; one the fake did not make (a test's stand-in) is made on first use. */
function sgOf(handle) {
  let node = nodes.get(handle);
  if (!node) nodes.set(handle, (node = make(handle.type, handle)));
  return node;
}

function apply(op) {
  switch (op.k) {
    case 'create':
      nodes.set(op.node, make(op.node.type, op.node));
      break;
    case 'set':
      // A node-typed field holds the node; a script reads it as one.
      assign(sgOf(op.node), op.name, isHandle(op.value) ? wrap(sgOf(op.value)) : op.value, true);
      break;
    case 'observe': {
      const node = sgOf(op.node);
      node.outputs ??= new Set();
      node.outputs.add(op.field);
      break;
    }
    case 'insert':
      insert(sgOf(op.parent), sgOf(op.node), op.anchor ? sgOf(op.anchor) : null);
      break;
  }
}

// ---- @roku-sdk/solid ------------------------------------------------------------

export function createElement(type) {
  created[type] = (created[type] || 0) + 1;
  const node = { type, r: nextRef++, props: {}, children: [], parent: null };
  if (type === 'font') trackFont(node);
  queue({ k: 'create', node });
  return node;
}

const isHandler = (name) => name.length > 2 && name.startsWith('on') && name.charAt(2) >= 'A' && name.charAt(2) <= 'Z';

export function setProp(node, name, value) {
  node.props[name] = value;
  if (node.type === 'font' && name === 'uri') trackFont(node);
  if (isHandler(name)) {
    if (typeof value === 'function') queue({ k: 'observe', node, field: name.charAt(2).toLowerCase() + name.slice(3) });
    return;
  }
  queue({ k: 'set', node, name, value: clone(value) });
}

function mirrorDetach(node) {
  const parent = node.parent;
  if (!parent) return;
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
  node.parent = null;
}

export function insertNode(parent, node, anchor) {
  mirrorDetach(node);
  const at = anchor ? parent.children.indexOf(anchor) : -1;
  if (at < 0) parent.children.push(node);
  else parent.children.splice(at, 0, node);
  node.parent = parent;
  removals.delete(node);
  queue({ k: 'insert', parent, node, anchor: at < 0 ? undefined : anchor });
}

export const tmTransaction = {
  /** As the SDK: recorded now, applied when a transaction next commits. */
  removeNode(parent, node) {
    if (node.parent === parent) mirrorDetach(node);
    removals.add(node);
  },
};

// ---- the device, for tests ------------------------------------------------------

/**
 * The render thread's view of `node` now: its fields (an animated field at the
 * render clock), its children and its parent, as TS handles (nodes a script
 * made are given as `{ type, fields }`). Undefined before the commit that
 * creates it.
 */
export function device(node) {
  const sg = nodes.get(node);
  if (!sg) return undefined;
  runPass('read', () => {});
  const view = {};
  for (const [name, value] of Object.entries(sg.fields)) view[name] = clone(value);
  view.children = sg.children.map((child) => child.handle ?? { type: child.type, fields: { ...child.fields } });
  view.parent = sg.parent ? (sg.parent.handle ?? sg.parent) : null;
  return view;
}

/** What `getDeviceInfo()` reports. A test replaces `device.info` before it makes a renderer. */
device.info = { osVersion: { major: '16', minor: '0' }, graphicsPlatform: 'opengl' };

/** When set, an output field write for which it returns true never reaches the TS side (a lost report). */
device.lose = null;

/** The render clock stops: it moves only with advance(). Running ends are moved off timers. */
device.manual = (at = performance.now()) => {
  manualNow = at;
  animations.rearm();
};

/** The render clock is real time again. */
device.realtime = () => {
  manualNow = undefined;
  animations.rearm();
};

/** Moves the manual render clock by `ms`, ending each run that is due on the way, in order. */
device.advance = (ms) => {
  if (manualNow === undefined) throw new Error('device.advance needs device.manual()');
  const until = manualNow + ms;
  for (;;) {
    const next = animations.nextEnd();
    if (next > until) break;
    manualNow = Math.max(manualNow, next);
    runPass('timer', () => animations.endDue(manualNow));
  }
  manualNow = until;
};

/** The render clock now. */
device.now = now;

/** Starts recording committed transactions (each an array of ops) into the array it returns; `false` stops. */
device.record = (on = true) => (log = on ? [] : null);

/** How many Animations are running or paused on the render thread. */
Object.defineProperty(device, 'animations', { get: () => animations.live });

/** The firmware quirk (a run restarted in the pass that stopped it never reports `stopped`); on by default. */
Object.defineProperty(device, 'quirk', {
  get: () => animations.quirk,
  set: (value) => {
    animations.quirk = value;
  },
});

/** Back to real time with nothing running, nothing on its way and nothing recorded. */
device.reset = () => {
  animations.reset();
  manualNow = undefined;
  outbox.length = 0;
  // A delivery a test's mocked timers never ran is not on its way any more.
  delivering = false;
  log = null;
  device.lose = null;
  animations.quirk = true;
};

// ---- @roku-sdk/rsg-ts/runtime ------------------------------------------------------

export async function getAppMemoryMonitor() {
  return null;
}

export function getDeviceInfo() {
  return device.info;
}

/**
 * How the fake device loads fonts. A Font node can be measured once it has a
 * `uri` that is not in `missing` and `delay` ms have passed since the uri was
 * written, as on a Roku: before that getOneLineHeight is 0 and the rest throw.
 * `polls` counts whenFontReady's checks.
 */
export const fonts = { missing: new Set(), delay: 0, polls: 0 };

const fontNodes = new Map();
const writtenAt = new WeakMap();

function measurable(ref) {
  const node = fontNodes.get(ref);
  // A ref that is not a Font node made here: measurable, as the fake always was.
  if (!node) return true;
  const uri = node.props.uri;
  return typeof uri === 'string' && !fonts.missing.has(uri) && Date.now() - writtenAt.get(node) >= fonts.delay;
}

/** A Font node, tracked so that its readiness can be asked by ref; stamped again when its uri is written. */
function trackFont(node) {
  fontNodes.set(node.r, node);
  writtenAt.set(node, Date.now());
}

export function getFontMeasure() {
  const need = (ref) => {
    if (!measurable(ref)) throw new Error('Font is not yet loaded');
  };
  return {
    getOneLineWidth: (ref, text) => (need(ref), text.length * 16),
    getOneLineHeight: (ref) => (measurable(ref) ? 32 : 0),
    getAscent: (ref) => (need(ref), 24),
    getDescent: (ref) => (need(ref), 8),
  };
}

/**
 * The SDK's device implementation in small: resolves on a microtask when the
 * font is measurable, else polls on a timer until it is. An abort signal with
 * listeners stops the poll at once; one without is noticed at the next poll.
 */
export function whenFontReady(ref, options) {
  const signal = options?.signal;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener?.('abort', onAbort);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener?.('abort', onAbort);
    const poll = () => {
      fonts.polls++;
      if (signal?.aborted) return onAbort();
      if (!measurable(ref)) {
        timer = setTimeout(poll, 16);
        return;
      }
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    };
    if (measurable(ref)) void Promise.resolve().then(poll);
    else timer = setTimeout(poll, 16);
  });
}
