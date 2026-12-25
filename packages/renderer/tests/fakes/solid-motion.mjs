// A line-by-line JavaScript model of the SolidMotion component that the Roku
// host ships (packages/platform/hosts/roku/components/SolidMotion.xml and
// .brs). The fake render thread in roku-sdk.mjs runs it for the renderer's
// motion driver, so CI runs the renderer's production motion path against
// what the device runs. roku-motion-brs.test.mjs fails when a field, a sub or
// an op named in the .xml/.brs is missing here, or the other way round:
// change both together.
//
// BrightScript to JavaScript: `m` is the component's `m` (m.top is the node,
// read and written field by field), `invalid` is undefined, and createObject is
// the render thread's.

export const SolidMotion = {
  name: 'SolidMotion',
  extends: 'Node',
  /** The <interface> fields, with their onChange subs. */
  fields: {
    holder: { type: 'node' },
    request: { type: 'assocarray', onChange: 'onRequest' },
    report: { type: 'assocarray' },
  },
  /** The ops onRequest dispatches. */
  ops: ['start', 'set', 'stop', 'pause', 'resume', 'forget'],
  /** The fields a comp of an op may carry. */
  comp: ['to', 'from', 'shift', 'v', 'a', 'b', 'clamp'],

  /** The component's script: its subs, closed over `m`. */
  script(m, { createObject }) {
    const isInvalid = (value) => value === undefined || value === null;

    function init() {
      m.nodes = {};
      m.active = {};
      m.byId = {};
      m.free = { f: [], v2: [] };
      m.cooling = [];
      m.clock = createObject('roTimespan');
      m.count = 0;
      m.done = [];
      m.serial = 0;
      m.ran = -1;
      m.handled = 0;
      m.inRequest = false;
    }

    function nodeOf(id) {
      let node = m.nodes[id];
      if (isInvalid(node)) {
        node = m.top.holder.getParent().findNode(id);
        if (!isInvalid(node)) m.nodes[id] = node;
      }
      return node;
    }

    function take(kind) {
      const free = m.free[kind];
      if (free.length > 0) return free.pop();
      m.count = m.count + 1;
      const anim = createObject('roSGNode', 'Animation');
      anim.id = 'm' + String(m.count);
      anim.easeFunction = 'linear';
      anim.delay = 0;
      let interp;
      if (kind === 'v2') {
        interp = createObject('roSGNode', 'Vector2DFieldInterpolator');
      } else {
        interp = createObject('roSGNode', 'FloatFieldInterpolator');
      }
      anim.appendChild(interp);
      m.top.holder.appendChild(anim);
      const pair = { anim, interp, kind, key: '', r: 0, stoppedAt: 0 };
      m.byId[anim.id] = pair;
      anim.observeFieldScoped('state', 'onPairState');
      return pair;
    }

    function retire(pair) {
      delete m.active[pair.key];
      pair.stoppedAt = m.clock.totalMilliseconds();
      m.cooling.push(pair);
    }

    function cool() {
      const now = m.clock.totalMilliseconds();
      const cooling = [];
      for (const pair of m.cooling) {
        if (pair.anim.state === 'stopped' && now - pair.stoppedAt >= 100) {
          release(pair);
        } else {
          cooling.push(pair);
        }
      }
      m.cooling = cooling;
    }

    function release(pair) {
      const free = m.free[pair.kind];
      if (free.length < 32) {
        free.push(pair);
        return;
      }
      pair.anim.unobserveFieldScoped('state');
      delete m.byId[pair.anim.id];
      m.top.holder.removeChild(pair.anim);
    }

    function place(node, op, value) {
      const pair = m.active[op.id + '.' + op.field];
      if (!isInvalid(pair)) {
        retire(pair);
        pair.interp.key = [0, 1];
        pair.interp.keyValue = [value, value];
        pair.anim.control = 'stop';
      }
      node.setField(op.field, value);
    }

    function startOf(comp, live) {
      if (!isInvalid(comp.from)) return comp.from;
      if (!isInvalid(comp.shift)) return live + comp.shift;
      return live;
    }

    function values(comp, live, n) {
      const origin = startOf(comp, live);
      const out = [];
      const a = comp.a;
      if (isInvalid(a)) {
        for (let i = 0; i <= n - 1; i++) out.push(origin);
        return out;
      }
      const b = comp.b;
      let v = comp.v;
      if (isInvalid(v)) v = 0;
      const goal = comp.to;
      const d = origin - goal;
      const clamp = comp.clamp;
      for (let i = 0; i <= n - 1; i++) {
        let value = goal + d * a[i];
        if (!isInvalid(b)) value = value + v * b[i];
        if (!isInvalid(clamp)) {
          if (value < clamp[0]) value = clamp[0];
          if (value > clamp[1]) value = clamp[1];
        }
        out.push(value);
      }
      return out;
    }

    function keyValues(op, live, n) {
      if (op.kind !== 'v2') return values(op.comps[0], live, n);
      const xs = values(op.comps[0], live[0], n);
      const ys = values(op.comps[1], live[1], n);
      const out = [];
      for (let i = 0; i <= n - 1; i++) out.push([xs[i], ys[i]]);
      return out;
    }

    function start(op) {
      const node = nodeOf(op.id);
      if (isInvalid(node)) return;
      const span = keyValues(op, node.getField(op.field), op.key.length);
      place(node, op, span[0]);
      const pair = take(op.kind);
      pair.key = op.id + '.' + op.field;
      pair.r = op.r;
      m.active[pair.key] = pair;
      pair.interp.fieldToInterp = pair.key;
      pair.interp.key = op.key;
      pair.interp.keyValue = span;
      pair.anim.duration = op.ms / 1000;
      pair.anim.repeat = op.loop;
      pair.anim.control = 'start';
    }

    function land(op) {
      const node = nodeOf(op.id);
      if (isInvalid(node)) return;
      let value = node.getField(op.field);
      if (op.o === 'set') value = keyValues(op, value, 1)[0];
      place(node, op, value);
    }

    function control(op) {
      const pair = m.active[op.id + '.' + op.field];
      if (!isInvalid(pair)) pair.anim.control = op.o;
    }

    function forget(ids) {
      for (const id of ids) {
        for (const field of ['translation', 'opacity']) {
          const pair = m.active[id + '.' + field];
          if (!isInvalid(pair)) {
            retire(pair);
            pair.anim.control = 'stop';
          }
        }
        delete m.nodes[id];
      }
    }

    function onRequest() {
      const request = m.top.request;
      if (isInvalid(request) || isInvalid(request.ops)) return;
      m.inRequest = true;
      cool();
      let first = 0;
      if (request.s === m.ran) first = m.handled;
      const ops = request.ops;
      for (let i = first; i <= ops.length - 1; i++) {
        const op = ops[i];
        const o = op.o;
        if (o === 'start') {
          start(op);
        } else if (o === 'set' || o === 'stop') {
          land(op);
        } else if (o === 'pause' || o === 'resume') {
          control(op);
        } else if (o === 'forget') {
          forget(op.ids);
        }
      }
      m.ran = request.s;
      m.handled = ops.length;
      m.inRequest = false;
      report();
    }

    function onPairState(event) {
      if (event.getData() !== 'stopped') return;
      const pair = m.byId[event.getNode()];
      if (isInvalid(pair)) return;
      const playing = m.active[pair.key];
      if (isInvalid(playing) || playing.r !== pair.r) return;
      retire(pair);
      m.done.push(pair.r);
      if (!m.inRequest) report();
    }

    function report() {
      if (m.done.length === 0) return;
      m.serial = m.serial + 1;
      m.top.report = { s: m.serial, done: m.done };
      m.done = [];
    }

    return {
      init,
      nodeOf,
      take,
      retire,
      cool,
      release,
      place,
      startOf,
      values,
      keyValues,
      start,
      land,
      control,
      forget,
      onRequest,
      onPairState,
      report,
    };
  },
};
