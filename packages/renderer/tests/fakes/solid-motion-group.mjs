// A line-by-line JavaScript model of the SolidMotionGroup component that the
// Roku host ships (packages/platform/hosts/roku/components/SolidMotionGroup.xml
// and .brs). The fake render thread in roku-sdk.mjs runs it for every node of
// that type, so CI runs the renderer's production motion path against what the
// device runs. roku-motion-brs.test.mjs fails when a field, a sub or a request
// action named in the .xml/.brs is missing here, or the other way round: change
// both together.
//
// BrightScript to JavaScript: `m` is the component's `m` (m.top is the node,
// read and written field by field), `invalid` is undefined, and createObject is
// the render thread's.

export const SolidMotionGroup = {
  name: 'SolidMotionGroup',
  extends: 'Group',
  /** The <interface> fields, with their onChange subs. */
  fields: {
    xRequest: { type: 'assocarray', onChange: 'onXRequest' },
    yRequest: { type: 'assocarray', onChange: 'onYRequest' },
    alphaRequest: { type: 'assocarray', onChange: 'onAlphaRequest' },
    xState: { type: 'assocarray' },
    yState: { type: 'assocarray' },
    alphaState: { type: 'assocarray' },
    motionX: { type: 'float', onChange: 'onXValue' },
    motionY: { type: 'float', onChange: 'onYValue' },
  },
  /** The request actions requestMotion acts on. */
  actions: ['start', 'pause', 'resume', 'snap', 'stop'],

  /** The component's script: its subs, closed over `m`. */
  script(m, { createObject }) {
    const invalid = undefined;
    const isInvalid = (value) => value === undefined || value === null;

    function init() {
      m.channels = {};
    }

    function onXValue() {
      const position = m.top.translation;
      m.top.translation = [m.top.motionX, position[1]];
    }

    function onYValue() {
      const position = m.top.translation;
      m.top.translation = [position[0], m.top.motionY];
    }

    function currentValue(key) {
      if (key === 'alpha') return m.top.opacity;
      if (key === 'x') return m.top.translation[0];
      return m.top.translation[1];
    }

    function writeValue(key, value) {
      if (key === 'alpha') {
        m.top.opacity = value;
      } else if (key === 'x') {
        m.top.motionX = value;
        const position = m.top.translation;
        m.top.translation = [value, position[1]];
      } else {
        m.top.motionY = value;
        const position = m.top.translation;
        m.top.translation = [position[0], value];
      }
    }

    function publishState(key, state) {
      const channel = m.channels[key];
      m.top[key + 'State'] = { serial: channel.request.serial, state, value: currentValue(key) };
    }

    function stateCallback(key) {
      if (key === 'x') return 'onXState';
      if (key === 'y') return 'onYState';
      return 'onAlphaState';
    }

    // Removes the channel's Animation, if any, from the render tree.
    function releaseAnimation(channel) {
      if (isInvalid(channel.anim)) return;
      channel.anim.unobserveFieldScoped('state');
      channel.anim.control = 'stop';
      const parent = channel.anim.getParent();
      if (!isInvalid(parent)) parent.removeChild(channel.anim);
      channel.anim = invalid;
      channel.interp = invalid;
    }

    // A fresh Animation + FloatFieldInterpolator for one run of `key`, observed.
    function armAnimation(key, channel) {
      releaseAnimation(channel);
      const anim = createObject('roSGNode', 'Animation');
      const interp = createObject('roSGNode', 'FloatFieldInterpolator');
      interp.key = [0, 1];
      let field = 'opacity';
      if (key === 'x') field = 'motionX';
      if (key === 'y') field = 'motionY';
      interp.fieldToInterp = m.top.id + '.' + field;
      anim.appendChild(interp);
      m.top.appendChild(anim);
      channel.anim = anim;
      channel.interp = interp;
      anim.observeFieldScoped('state', stateCallback(key));
    }

    // keyValue[i] = to + (from - to) * a[i] + v * b[i]; opacity stays in 0..1.
    function keyValues(key, request, origin) {
      const values = [];
      const a = request.a;
      const b = request.b;
      let v = request.v;
      if (isInvalid(v)) v = 0;
      const d = origin - request.to;
      for (let i = 0; i <= a.length - 1; i++) {
        let value = request.to + d * a[i];
        if (!isInvalid(b)) value = value + v * b[i];
        if (key === 'alpha') {
          if (value < 0) value = 0;
          if (value > 1) value = 1;
        }
        values.push(value);
      }
      return values;
    }

    function requestMotion(key, request) {
      if (isInvalid(request)) return;
      let channel = m.channels[key];
      if (isInvalid(channel)) {
        channel = { anim: invalid, interp: invalid, request, changing: false };
        m.channels[key] = channel;
      }
      channel.changing = true;
      channel.request = request;
      let value = currentValue(key);
      const action = request.action;
      let immediate = false;
      if (action === 'start') {
        if (!isInvalid(request.from)) value = request.from;
        armAnimation(key, channel);
        writeValue(key, value);
        channel.interp.key = request.key;
        channel.interp.keyValue = keyValues(key, request, value);
        channel.anim.duration = request.ms / 1000;
        channel.anim.easeFunction = 'linear';
        channel.anim.repeat = request.loop;
        channel.anim.delay = 0;
        if (request.ms <= 0) {
          immediate = true;
          channel.interp.key = [0, 1];
          channel.interp.keyValue = [request.to, request.to];
          writeValue(key, request.to);
        } else {
          channel.anim.control = 'start';
        }
      } else if (action === 'pause') {
        if (!isInvalid(channel.anim) && channel.anim.state === 'running') channel.anim.control = 'pause';
      } else if (action === 'resume') {
        if (!isInvalid(channel.anim) && channel.anim.state === 'paused') channel.anim.control = 'resume';
      } else if (action === 'snap') {
        value = request.to;
        if (!isInvalid(channel.anim)) {
          channel.interp.key = [0, 1];
          channel.interp.keyValue = [value, value];
          channel.anim.control = 'stop';
        }
        writeValue(key, value);
      } else if (action === 'stop') {
        if (!isInvalid(channel.anim)) {
          channel.interp.key = [0, 1];
          channel.interp.keyValue = [value, value];
          channel.anim.control = 'stop';
          writeValue(key, value);
        }
      }
      channel.changing = false;
      if (action === 'snap') return;
      if (!isInvalid(channel.anim) && (action !== 'start' || immediate)) {
        publishState(key, channel.anim.state);
      }
    }

    function onXRequest() {
      requestMotion('x', m.top.xRequest);
    }
    function onYRequest() {
      requestMotion('y', m.top.yRequest);
    }
    function onAlphaRequest() {
      requestMotion('alpha', m.top.alphaRequest);
    }

    function animationState(key, event) {
      const channel = m.channels[key];
      if (isInvalid(channel) || isInvalid(channel.anim)) return;
      if (channel.changing) return;
      if (event.getData() !== channel.anim.state) return;
      publishState(key, channel.anim.state);
    }
    function onXState(event) {
      animationState('x', event);
    }
    function onYState(event) {
      animationState('y', event);
    }
    function onAlphaState(event) {
      animationState('alpha', event);
    }

    return {
      init,
      onXValue,
      onYValue,
      currentValue,
      writeValue,
      publishState,
      stateCallback,
      releaseAnimation,
      armAnimation,
      keyValues,
      requestMotion,
      onXRequest,
      onYRequest,
      onAlphaRequest,
      animationState,
      onXState,
      onYState,
      onAlphaState,
    };
  },
};
