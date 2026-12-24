// The Roku target: the owner's Roku TV named by ROKU_DEV_IP in the device
// file. Device I/O reuses packages/platform/cli/roku-device.mjs (developer
// installer with digest auth, ECP keys and launch, console on 8085). Every
// request goes through one queue, because the device's ECP server is single
// threaded: app-ui at least 200 ms apart, screenshots 500 ms (Roku's own
// device-test-client uses the same gaps).
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { configFiles } from '../../../packages/platform/cli/config.mjs';
import * as rokuDevice from '../../../packages/platform/cli/roku-device.mjs';
import {
  findTraceProcessor,
  pairFrames,
  percentile,
  queryTrace,
} from '../../../packages/platform/tests/performance/analyze-roku-perfetto.mjs';
import { decodeImage } from '../../../packages/platform/tests/roku-device/image.mjs';
import { EXIT, fail, options } from '../lib/cli.mjs';
import { encodePng } from '../lib/png.mjs';

/** Lab builds carry this in their manifest title, so the dev slot shows one. */
export const LAB_MARK = '[lab]';
export const isLabTitle = (title) => String(title ?? '').startsWith(LAB_MARK);

const GAPS = { 'app-ui': 200, screenshot: 500 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// device-info fields that identify the TV, its owner or their network. They
// are never shown, and their values are masked in everything the lab prints.
const IDENTIFYING = [
  'udn',
  'serial-number',
  'device-id',
  'advertising-id',
  'wifi-mac',
  'ethernet-mac',
  'network-name',
  'friendly-device-name',
  'default-device-name',
  'user-device-name',
  'user-device-location',
  'keyed-developer-id',
  'panel-id',
];

// ---- parsing -------------------------------------------------------------------

const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) =>
    name[0] === '#'
      ? String.fromCodePoint(
          name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
        )
      : (entities[name] ?? whole),
  );

/** The text of the first `<name>` element. */
export const tag = (xml, name) => {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? decode(match[1]) : undefined;
};

/** A small XML reader for ECP answers: `{ tag, attrs, text?, children }`. */
export function parseXml(xml) {
  const root = { tag: '#document', attrs: {}, children: [] };
  const stack = [root];
  const token =
    /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|([^<]+)/g;
  for (const match of xml.matchAll(token)) {
    const top = stack[stack.length - 1];
    if (match[5] !== undefined) {
      const text = decode(match[5]).trim();
      if (text) top.text = (top.text ?? '') + text;
    } else if (!match[2]) continue;
    else if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else {
      const attrs = {};
      for (const [, name, , value] of match[3].matchAll(
        /([\w:.-]+)\s*=\s*("|')([\s\S]*?)\2/g,
      ))
        attrs[name] = decode(value);
      const node = { tag: match[2], attrs, children: [] };
      top.children.push(node);
      if (!match[4]) stack.push(node);
    }
  }
  return root;
}

/** The developer app from /query/apps: `{ title, version, lab }` or null. */
export function devApp(appsXml) {
  const match = /<app id="dev"[^>]*?version="([^"]*)"[^>]*>([^<]*)<\/app>/.exec(
    appsXml,
  );
  if (!match) return null;
  const title = decode(match[2]);
  return { title, version: match[1], lab: isLabTitle(title) };
}

// ---- the device ------------------------------------------------------------

export function queue() {
  let tail = Promise.resolve();
  const last = {};
  return (category, task) => {
    const next = tail.then(async () => {
      const wait = (last[category] ?? 0) + (GAPS[category] ?? 0) - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await task();
      } finally {
        last[category] = Date.now();
      }
    });
    tail = next.catch(() => {});
    return next;
  };
}

/** A network failure, said without the address the error text carries. */
function unreachable(what, error) {
  if (error.exitCode !== undefined) return error;
  const code = error.cause?.code ?? error.code ?? error.name;
  return fail(`${what}: the Roku did not answer (${code}).`, EXIT.failed);
}

let connection;

/**
 * The configured Roku, its request queue, and its device-info (read once;
 * identifying values become secrets before anything is printed).
 */
async function connect(ctx) {
  // A test passes its own device as ctx.roku.
  if (ctx.roku) return ctx.roku;
  if (connection) return connection;
  let device;
  try {
    device = rokuDevice.rokuDevice(ctx.env);
  } catch (error) {
    throw fail(error.message + ' (device file: $SMP_DEVICE_ENV)', EXIT.failed);
  }
  const run = queue();
  const ecp = (route, { method = 'GET', category = 'ecp' } = {}) =>
    run(category, async () => {
      let response;
      try {
        response = await fetch(`http://${device.ip}:8060/${route}`, {
          method,
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        throw unreachable(`ECP ${route}`, error);
      }
      const text = await response.text();
      if (!response.ok)
        throw fail(`ECP ${route}: HTTP ${response.status}`, EXIT.failed);
      return text;
    });
  /** A call from roku-device.mjs, queued, with its failure made address-free. */
  const call = (category, what, task) =>
    run(category, async () => {
      try {
        return await task(device);
      } catch (error) {
        if (error.cause || error.code || error.name === 'TimeoutError')
          throw unreachable(what, error);
        throw fail(`${what}: ${error.message}`, EXIT.failed);
      }
    });
  const info = await ecp('query/device-info');
  for (const field of IDENTIFYING) ctx.secret(tag(info, field));
  connection = { device, ecp, call, info };
  return connection;
}

async function activeApp(roku) {
  const xml = await roku.ecp('query/active-app');
  const app = /<app([^>]*)>([^<]*)<\/app>/.exec(xml);
  if (!app) return { id: null, title: null };
  return {
    id: /\bid="([^"]*)"/.exec(app[1])?.[1] ?? null,
    title: decode(app[2]),
  };
}

const powerMode = async (roku) =>
  tag(await roku.ecp('query/device-info'), 'power-mode');

async function waitFor(test, ms, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value || Date.now() >= end) return value;
    await sleep(every);
  }
}

// ---- verbs --------------------------------------------------------------------

async function status(ctx) {
  const roku = await connect(ctx);
  const info = roku.info;
  const state = ctx.state.read();
  return {
    model: `${tag(info, 'vendor-name')} ${tag(info, 'model-name')}`,
    os: `${tag(info, 'software-version')} build ${tag(info, 'software-build')}`,
    uiResolution: tag(info, 'ui-resolution'),
    powerMode: tag(info, 'power-mode'),
    developerMode: tag(info, 'developer-enabled') === 'true',
    ecpMode: tag(info, 'ecp-setting-mode'),
    hermesBytecode: tag(info, 'hermes-bytecode-version'),
    activeApp: await activeApp(roku),
    devApp: devApp(await roku.ecp('query/apps')),
    labPoweredOn: Boolean(state.standbyBeforeUp),
    ownerApp: state.ownerApp ?? null,
  };
}

/**
 * Powers the TV on when it is in standby and records that it was, so `down`
 * returns it there. Every verb that would wake the TV (launch, install, keys)
 * calls this first: ECP launch and sideload power the panel on by themselves,
 * and the lab must not leave the owner's TV on without knowing it did.
 */
export async function ensureOn(ctx, roku) {
  const was = await powerMode(roku);
  if (was === 'PowerOn') return { powerMode: was, poweredOn: false };
  ctx.log(
    `the TV is in standby (${was}); powering it on (roku down puts it back)`,
  );
  const started = Date.now();
  // Remember first, so `down` can return the TV to standby even if the wait fails.
  const state = ctx.state.read();
  if (!state.standbyBeforeUp)
    ctx.state.write({ ...state, standbyBeforeUp: was });
  await roku.call('key', 'PowerOn', (device) =>
    rokuDevice.keypress(device, 'PowerOn', 0),
  );
  const now = await waitFor(
    async () => ((await powerMode(roku)) === 'PowerOn' ? 'PowerOn' : ''),
    20_000,
  );
  if (!now) throw fail(`The TV did not power on (was ${was}).`);
  return { powerMode: now, was, poweredOn: true, ms: Date.now() - started };
}

async function up(ctx) {
  return ensureOn(ctx, await connect(ctx));
}

async function down(ctx) {
  const roku = await connect(ctx);
  const actions = [];
  if ((await activeApp(roku)).id === 'dev') {
    await roku.call('key', 'Home', (device) =>
      rokuDevice.keypress(device, 'Home'),
    );
    actions.push('home');
  }
  const state = ctx.state.read();
  if (state.standbyBeforeUp) {
    await roku.call('key', 'PowerOff', (device) =>
      rokuDevice.keypress(device, 'PowerOff', 0),
    );
    const off = await waitFor(
      async () => (await powerMode(roku)) !== 'PowerOn',
      20_000,
    );
    // Keep the record, so another `down` tries again.
    if (!off) throw fail('The TV is still on after PowerOff.');
    delete state.standbyBeforeUp;
    ctx.state.write(state);
    actions.push('standby');
  }
  return {
    powerMode: await powerMode(roku),
    actions,
    devApp: devApp(await roku.ecp('query/apps')),
    ownerApp: state.ownerApp ?? null,
  };
}

// ---- build ------------------------------------------------------------------------

/** A ZIP of `entries` ({ name, data }), deflated, as the installer accepts. */
export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const file = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, file, packed);
    centrals.push(central, file);
    offset += local.length + file.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The manifest with the lab mark in its title and a build stamp line. */
export function stampManifest(text, note) {
  const title = /^title=(.*)$/m.exec(text)?.[1]?.trim() ?? 'app';
  const marked = isLabTitle(title) ? title : `${LAB_MARK} ${title}`;
  const lines = text
    .replace(/^title=.*$/m, `title=${marked}`)
    .replace(/^smp_lab_build=.*\n?/m, '')
    .replace(/\n*$/, '\n');
  const version = ['major_version', 'minor_version', 'build_version']
    .map((key) => Number(new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]))
    .join('.');
  return { text: `${lines}smp_lab_build=${note}\n`, title: marked, version };
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? walk(full, base)
      : [path.relative(base, full).split(path.sep).join('/')];
  });
}

// What the CLI reads, plus the file apps made before the config file have.
const CONFIGS = [...configFiles, 'solid-platform.json'];

async function build(ctx, argv) {
  const { rest } = options(argv, {});
  if (!rest[0]) throw fail('Usage: roku build <appDir>', EXIT.usage);
  const app = path.resolve(rest[0]);
  if (!CONFIGS.some((file) => existsSync(path.join(app, file))))
    throw fail(`${app} has no solid-platform config.`, EXIT.usage);
  if (!existsSync(path.join(app, 'node_modules'))) {
    ctx.log(`installing the app's dependencies in ${app}`);
    const lock = existsSync(path.join(app, 'pnpm-lock.yaml'));
    const install = ctx.sh(
      'corepack',
      ['pnpm', 'install', lock ? '--frozen-lockfile' : '--no-frozen-lockfile'],
      { cwd: app, stream: true },
    );
    if (install.code !== 0) throw fail('pnpm install failed in ' + app);
  }
  const started = Date.now();
  const cli = path.join(ctx.repoRoot, 'packages/platform/cli/main.mjs');
  // `node` from ctx.env's PATH: Node 24 even when the lab runs on another.
  const built = ctx.sh('node', [cli, 'build', 'roku'], {
    cwd: app,
    stream: true,
  });
  if (built.code !== 0)
    throw fail(`solid-platform build roku failed in ${app} (${built.code}).`);
  const pkg = path.join(app, 'targets/roku/dist-roku/pkg-dir');
  if (!existsSync(path.join(pkg, 'manifest')))
    throw fail(`The build left no ${path.relative(app, pkg)}/manifest.`);
  const sha = ctx
    .sh('git', ['rev-parse', '--short', 'HEAD'], { cwd: ctx.repoRoot })
    .stdout.trim();
  const manifest = stampManifest(
    readFileSync(path.join(pkg, 'manifest'), 'utf8'),
    `${ctx.agent} ${new Date().toISOString()} ${sha || 'unknown'}`,
  );
  const files = walk(pkg).sort();
  const archive = zip(
    files.map((name) => ({
      name,
      data:
        name === 'manifest'
          ? Buffer.from(manifest.text)
          : readFileSync(path.join(pkg, name)),
    })),
  );
  const artifact = path.join(ctx.scratch, `${path.basename(app)}-lab.zip`);
  writeFileSync(artifact, archive);
  return {
    artifact,
    title: manifest.title,
    version: manifest.version,
    bytes: archive.length,
    files: files.length,
    ms: Date.now() - started,
  };
}

// ---- install, launch, stop --------------------------------------------------------

async function install(ctx, argv) {
  const { rest } = options(argv, {});
  if (!rest[0]) throw fail('Usage: roku install <artifact.zip>', EXIT.usage);
  const file = path.resolve(rest[0]);
  if (!existsSync(file)) throw fail(`No such file: ${file}`, EXIT.usage);
  const head = readFileSync(file).subarray(0, 2).toString('latin1');
  if (head !== 'PK') throw fail(`${file} is not a ZIP.`, EXIT.usage);
  const roku = await connect(ctx);
  // The device launches what it installed, which wakes a TV in standby.
  await ensureOn(ctx, roku);
  const before = devApp(await roku.ecp('query/apps'));
  const state = ctx.state.read();
  if (state.devSlotLease !== ctx.lease?.token) {
    // The first install of this lease: write down what the slot held.
    state.devSlotLease = ctx.lease?.token;
    state.devSlotBefore = before && { ...before, at: new Date().toISOString() };
    if (before && !before.lab)
      state.ownerApp = { ...before, at: new Date().toISOString() };
    ctx.state.write(state);
    ctx.log(
      before
        ? `the developer slot holds "${before.title}" ${before.version}${before.lab ? ' (a lab build)' : ''}; this install replaces it (recorded in ${ctx.state.file})`
        : 'the developer slot is empty',
    );
  }
  const started = Date.now();
  await roku.call('install', 'Sideload', (device) =>
    rokuDevice.sideload(device, file),
  );
  const after = devApp(await roku.ecp('query/apps'));
  if (after && !after.lab)
    ctx.log(`installed "${after.title}" has no ${LAB_MARK} mark in its title`);
  return {
    installed: after,
    replaced: before,
    artifact: file,
    ms: Date.now() - started,
  };
}

/** The SceneGraph tree of the app in front, or null when ECP has none. */
async function appUi(roku) {
  const xml = await roku.ecp('query/app-ui', { category: 'app-ui' });
  if (tag(xml, 'status') === 'FAILED') return null;
  return xml;
}

/** `--arg key=value` options as launch parameters. */
export function launchParams(pairs = []) {
  const params = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at < 1) throw fail(`--arg expects key=value, got ${pair}`, EXIT.usage);
    params[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return params;
}

async function launch(ctx, argv) {
  const { opts } = options(argv, { arg: 'list', timeout: 'duration' });
  const params = launchParams(opts.arg);
  const roku = await connect(ctx);
  await ensureOn(ctx, roku);
  const started = Date.now();
  await roku.call('ecp', 'Launch', (device) =>
    rokuDevice.launch(device, 'dev', params),
  );
  const ready = await waitFor(async () => {
    const app = await activeApp(roku);
    return app.id === 'dev' && (await appUi(roku)) ? app : null;
  }, opts.timeout ?? 30_000);
  if (!ready)
    throw fail('The developer app did not answer app-ui after launch.');
  return { app: ready, params, readyMs: Date.now() - started };
}

async function stop(ctx) {
  const roku = await connect(ctx);
  const before = await activeApp(roku);
  // Home on a TV in standby would wake it; with no dev app there is nothing to stop.
  if (before.id !== 'dev') return { activeApp: before, stopped: false };
  await roku.call('key', 'Home', (device) =>
    rokuDevice.keypress(device, 'Home'),
  );
  const app = await waitFor(async () => {
    const now = await activeApp(roku);
    return now.id !== 'dev' ? now : null;
  }, 10_000);
  if (!app) throw fail('The developer app is still in front after Home.');
  return { activeApp: app, stopped: true };
}

// ---- input -----------------------------------------------------------------------

const KEYS = [
  'Up',
  'Down',
  'Left',
  'Right',
  'Select',
  'Back',
  'Home',
  'Play',
  'Rev',
  'Fwd',
  'Info',
  'InstantReplay',
  'Search',
  'Enter',
  'Backspace',
];
const keyName = (name) => {
  const key = KEYS.find((k) => k.toLowerCase() === name.toLowerCase());
  if (!key)
    throw fail(`Unknown key ${name}. Keys: ${KEYS.join(' ')}`, EXIT.usage);
  return key;
};

/**
 * A key script: names press a key, `keydown:Name` and `keyup:Name` hold and
 * let go, `wait:<ms>` pauses.
 */
export function parseKeys(words) {
  return words.flatMap((word) =>
    word
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((token) => {
        const [kind, value] = token.includes(':')
          ? token.split(':', 2)
          : ['press', token];
        if (kind === 'wait') {
          if (!/^\d+$/.test(value))
            throw fail(`wait:<ms> expects a number: ${token}`, EXIT.usage);
          return { kind, ms: Number(value) };
        }
        if (!['press', 'keydown', 'keyup'].includes(kind))
          throw fail(`Unknown key step ${token}`, EXIT.usage);
        return { kind, key: keyName(value) };
      }),
  );
}

async function sendKeys(roku, steps, gapMs, holdMs) {
  const sent = [];
  for (const step of steps) {
    if (step.kind === 'wait') {
      await sleep(step.ms);
      sent.push(`wait:${step.ms}`);
    } else if (step.kind === 'press' && holdMs) {
      await roku.call('key', `Hold ${step.key}`, (device) =>
        rokuDevice.keyhold(device, step.key, holdMs),
      );
      await sleep(gapMs);
      sent.push(`${step.key}(${holdMs}ms)`);
    } else if (step.kind === 'press') {
      await roku.call('key', `Key ${step.key}`, (device) =>
        rokuDevice.keypress(device, step.key, gapMs),
      );
      sent.push(step.key);
    } else {
      await roku.ecp(`${step.kind}/${step.key}`, {
        method: 'POST',
        category: 'key',
      });
      await sleep(gapMs);
      sent.push(`${step.kind}:${step.key}`);
    }
  }
  return sent;
}

async function key(ctx, argv) {
  const { opts, rest } = options(argv, { gap: 'number', hold: 'number' });
  const steps = parseKeys(rest);
  if (!steps.length) throw fail('Usage: roku key <name...>', EXIT.usage);
  const roku = await connect(ctx);
  await ensureOn(ctx, roku);
  const started = Date.now();
  const keys = await sendKeys(roku, steps, opts.gap ?? 150, opts.hold);
  return { keys, ms: Date.now() - started };
}

async function text(ctx, argv) {
  const { opts, rest } = options(argv, { gap: 'number' });
  const value = rest.join(' ');
  if (!value) throw fail('Usage: roku text <string>', EXIT.usage);
  const roku = await connect(ctx);
  await ensureOn(ctx, roku);
  for (const char of value)
    await roku.call('key', 'Text', (device) =>
      rokuDevice.keypress(device, 'Lit_' + char, opts.gap ?? 150),
    );
  return { typed: value.length };
}

// ---- observe ---------------------------------------------------------------------

async function shot(ctx, argv) {
  const { rest } = options(argv, {});
  const out = path.resolve(
    rest[0] ?? path.join(ctx.scratch, `shot-${stamp()}.png`),
  );
  mkdirSync(path.dirname(out), { recursive: true });
  const roku = await connect(ctx);
  const app = await activeApp(roku);
  if (app.id !== 'dev')
    throw fail(
      `Roku screenshots show only the developer app; "${app.title}" is in front.`,
    );
  const image = await roku.call('screenshot', 'Screenshot', (device) =>
    rokuDevice.screenshot(device),
  );
  const decoded = decodeImage(image);
  writeFileSync(out, encodePng(decoded));
  return {
    path: out,
    width: decoded.width,
    height: decoded.height,
    source: image[0] === 0x89 ? 'png' : 'jpg',
  };
}

// ---- tree --------------------------------------------------------------------

const VIEWPORTS = { '1080p': [1920, 1080], '720p': [1280, 720] };
const numbers = (raw) =>
  (String(raw ?? '').match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) ?? []).map(
    Number,
  );

// 2D affine transforms [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f.
const IDENTITY = [1, 0, 0, 1, 0, 0];
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/**
 * A node's own coordinates to its parent's: SceneGraph applies scale, then
 * rotation (radians, counter-clockwise) about scaleRotateCenter, then
 * translation.
 */
function nodeTransform(attrs) {
  const [tx = 0, ty = 0] = numbers(attrs.translation);
  const [sx = 1, sy = sx] = numbers(attrs.scale);
  const [cx = 0, cy = 0] = numbers(attrs.scaleRotateCenter);
  const angle = Number(attrs.rotation ?? 0) || 0;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const turn = [cos * sx, -sin * sx, sin * sy, cos * sy, 0, 0];
  return multiply(
    [1, 0, 0, 1, tx + cx, ty + cy],
    multiply(turn, [1, 0, 0, 1, -cx, -cy]),
  );
}

/** The axis-aligned box of rectangle [x, y, w, h] under transform `m`. */
function box(m, [x, y, w, h]) {
  const xs = [];
  const ys = [];
  for (const [px, py] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ]) {
    xs.push(m[0] * px + m[2] * py + m[4]);
    ys.push(m[1] * px + m[3] * py + m[5]);
  }
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return [left, top, Math.max(...xs) - left, Math.max(...ys) - top];
}

const intersect = (a, b) => {
  const x = Math.max(a[0], b[0]);
  const y = Math.max(a[1], b[1]);
  const right = Math.min(a[0] + a[2], b[0] + b[2]);
  const bottom = Math.min(a[1] + a[3], b[1] + b[3]);
  return [x, y, Math.max(0, right - x), Math.max(0, bottom - y)];
};
const EPSILON = 0.5;
const inside = (a, b) =>
  a[0] >= b[0] - EPSILON &&
  a[1] >= b[1] - EPSILON &&
  a[0] + a[2] <= b[0] + b[2] + EPSILON &&
  a[1] + a[3] <= b[1] + b[3] + EPSILON;
const round = (value) => Math.round(value * 100) / 100;

/** Containers draw nothing themselves; only drawing nodes can overflow. */
const container = (node) =>
  ['Group', 'Scene'].includes(node.attrs.extends) ||
  ['Group', 'RenderableNode', 'LayoutGroup'].includes(node.tag);

/**
 * The app-ui answer as the lab's tree. `bounds` on this firmware is the
 * node's box in its parent's coordinates (FHD canvas units, own transform
 * applied); clippingRect is in the node's own coordinates and clips its
 * children. Boxes are composed to screen pixels with `scale`.
 */
export function normaliseTree(xml, viewport) {
  const document = parseXml(xml);
  const find = (node, name) =>
    node.tag === name
      ? node
      : node.children.map((child) => find(child, name)).find(Boolean);
  const screen = find(document, 'screen');
  if (!screen) throw fail('app-ui has no screen element.');
  const scale = viewport.width / 1920;
  const screenRect = [0, 0, viewport.width, viewport.height];
  const nodes = [];
  const overflow = [];
  const visit = (
    node,
    parent,
    siblingIndex,
    parentWorld,
    region,
    clips,
    shown,
  ) => {
    const { attrs } = node;
    const id =
      attrs.name ??
      (parent ? `${parent}/${node.tag}[${siblingIndex}]` : node.tag);
    // inheritParentTransform="false" places a node in screen coordinates.
    const base =
      attrs.inheritParentTransform === 'false' ? IDENTITY : parentWorld;
    const world = multiply(base, nodeTransform(attrs));
    const bounds = numbers(attrs.bounds);
    const rect =
      bounds.length === 4
        ? box(base, bounds).map((value) => value * scale)
        : null;
    const own =
      shown && attrs.visible !== 'false' && Number(attrs.opacity ?? 1) > 0;
    const area = rect !== null && rect[2] > 0 && rect[3] > 0;
    const visible =
      own &&
      area &&
      intersect(rect, region)[2] * intersect(rect, region)[3] > 0;
    const clipped = area && !inside(rect, region);
    const entry = { id, type: node.tag };
    if (attrs.text) entry.text = attrs.text;
    Object.assign(entry, {
      x: round(rect?.[0] ?? 0),
      y: round(rect?.[1] ?? 0),
      width: round(rect?.[2] ?? 0),
      height: round(rect?.[3] ?? 0),
      clipped,
      visible,
    });
    if (parent) entry.parent = parent;
    nodes.push(entry);
    if (visible && clipped && !container(node)) {
      const by = clips.find((clip) => !inside(rect, clip.rect));
      const edge = by?.rect ?? screenRect;
      overflow.push({
        ...entry,
        clip: by ? by.id : 'viewport',
        outside: {
          left: round(Math.max(0, edge[0] - rect[0])),
          top: round(Math.max(0, edge[1] - rect[1])),
          right: round(Math.max(0, rect[0] + rect[2] - edge[0] - edge[2])),
          bottom: round(Math.max(0, rect[1] + rect[3] - edge[1] - edge[3])),
        },
      });
    }
    let childRegion = region;
    let childClips = clips;
    const clip = numbers(attrs.clippingRect);
    if (clip.length === 4) {
      const rect = box(world, clip).map((value) => value * scale);
      childRegion = intersect(region, rect);
      childClips = [{ id, rect }, ...clips];
    }
    node.children.forEach((child, index) =>
      visit(child, id, index, world, childRegion, childClips, own),
    );
  };
  screen.children.forEach((child, index) =>
    visit(child, null, index, IDENTITY, screenRect, [], true),
  );
  return {
    viewport,
    // A Roku TV shows the whole panel; the OS reports no inset.
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    nodes,
    overflow,
  };
}

async function tree(ctx, argv) {
  const { opts } = options(argv, { overflow: 'boolean' });
  const roku = await connect(ctx);
  const xml = await appUi(roku);
  if (!xml)
    throw fail('No app in front answers app-ui (is the dev app running?).');
  const [width, height] = VIEWPORTS[tag(roku.info, 'ui-resolution')] ?? [
    1920, 1080,
  ];
  const raw = path.join(ctx.scratch, `app-ui-${stamp()}.xml`);
  writeFileSync(raw, ctx.redact(xml));
  const { overflow, ...result } = normaliseTree(xml, { width, height });
  if (!opts.overflow) return { ...result, raw };
  return { ...result, raw, overflow, exitCode: overflow.length ? 1 : 0 };
}

// ---- perf and idle -----------------------------------------------------------------

/** chanperf's numbers for the channel in front, or null when none runs. */
export function parseChanperf(xml) {
  if (tag(xml, 'status') !== 'OK') return null;
  const n = (name) => Number(tag(xml, name));
  return {
    cpuTicks: n('utime') + n('stime'),
    clockTicks: n('clk-tck') || 100,
    memory: {
      used: n('used'),
      anon: n('anon'),
      file: n('file'),
      shared: n('shared'),
      limit: n('limit'),
    },
  };
}

/** graphics-frame-rate: the device averages over the time since the last query. */
async function frameRate(roku) {
  const xml = await roku.ecp('query/graphics-frame-rate');
  return { fps: Number(tag(xml, 'fps')), at: Number(tag(xml, 'timestamp')) };
}

/**
 * Counts frames for `ms` and until `during` (started with the window) has
 * finished, from one graphics-frame-rate query a second. The device answers
 * with the rate since the previous query, so a first query opens the window
 * and the frames add up exactly; another client's query would split them.
 */
async function sampleFrameRate(roku, ms, during) {
  const first = await frameRate(roku);
  let last = first;
  const samples = [];
  let frames = 0;
  let finished = false;
  const work = (during?.() ?? Promise.resolve()).finally(() => {
    finished = true;
  });
  const started = Date.now();
  while (Date.now() - started < ms || !finished) {
    await sleep(Math.max(0, 1000 - ((Date.now() - started) % 1000)));
    const now = await frameRate(roku);
    const drawn = (now.fps * (now.at - last.at)) / 1000;
    frames += drawn;
    samples.push({
      t: now.at - first.at,
      fps: round(now.fps),
      frames: round(drawn),
    });
    last = now;
  }
  await work;
  const seconds = (last.at - first.at) / 1000;
  return {
    samples,
    seconds: round(seconds),
    frames: Math.round(frames),
    meanFps: round(seconds > 0 ? frames / seconds : 0),
    maxFps: round(Math.max(0, ...samples.map((s) => s.fps))),
  };
}

/**
 * Waits until the screen draws nothing for a whole second, or `maxMs`. app-ui
 * answers as soon as the scene exists, seconds before an app like the
 * gallery has drawn its first screen; a key script sent then measures the
 * startup instead. An app that animates forever never settles: it gets `maxMs`.
 */
async function settleFrames(roku, maxMs) {
  const started = Date.now();
  let last = await frameRate(roku);
  let quietSince = null;
  while (Date.now() - started < maxMs) {
    await sleep(250);
    const now = await frameRate(roku);
    const drawn = (now.fps * (now.at - last.at)) / 1000;
    last = now;
    if (drawn >= 0.5) quietSince = null;
    else if (quietSince === null) quietSince = Date.now();
    else if (Date.now() - quietSince >= 1000)
      return { settled: true, ms: Date.now() - started };
  }
  return { settled: false, ms: Date.now() - started };
}

async function rendezvousCount(roku) {
  const xml = await roku.ecp('query/sgrendezvous');
  return {
    tracking: tag(xml, 'tracking-enabled') === 'true',
    count: Number(tag(xml, 'count') ?? 0),
    dropped: Number(tag(xml, 'drop-count') ?? 0),
  };
}

/** Counters before and after `measure`: CPU ticks of the channel, rendezvous. */
async function withCounters(roku, measure) {
  const before = await rendezvousCount(roku);
  if (!before.tracking)
    await roku.ecp('sgrendezvous/track', { method: 'POST' });
  const start = parseChanperf(await roku.ecp('query/chanperf'));
  const rendezvousStart = (await rendezvousCount(roku)).count;
  try {
    const measured = await measure();
    const end = parseChanperf(await roku.ecp('query/chanperf'));
    const after = await rendezvousCount(roku);
    const ticks = start && end ? end.cpuTicks - start.cpuTicks : null;
    return {
      ...measured,
      cpuMs: ticks === null ? null : (ticks * 1000) / end.clockTicks,
      rendezvous: after.count - rendezvousStart,
      rendezvousDropped: after.dropped,
    };
  } finally {
    if (!before.tracking)
      await roku
        .ecp('sgrendezvous/untrack', { method: 'POST' })
        .catch(() => {});
  }
}

// The device flushes its trace buffers once a second (the trace's
// all_data_source_flushed_ns), so events of the last second arrive only with
// the next flush: the session stays open this long after the window.
const FLUSH_MS = 1200;

/** Records the device's Perfetto WebSocket into `file`; stop() resolves with the bytes. */
async function captureTrace(ip, file) {
  const fd = openSync(file, 'w');
  let bytes = 0;
  const socket = new WebSocket(`ws://${ip}:8060/perfetto-session`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = (event) => {
    const data = Buffer.from(
      event.data instanceof ArrayBuffer ? event.data : String(event.data),
    );
    writeSync(fd, data);
    bytes += data.length;
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('connect timeout')),
        5000,
      );
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WebSocket error'));
      };
    });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  const stop = async () => {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      socket.onclose = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.close();
    });
    closeSync(fd);
    return bytes;
  };
  return { stop };
}

const FRAME_SQL = `
SELECT s.ts AS ts, s.dur AS dur, s.name AS name
FROM slice s
JOIN thread_track tt ON s.track_id = tt.id
JOIN thread t ON tt.utid = t.utid
WHERE t.name = 'RenderThr:Main' AND s.name IN ('render', 'swapBuffers')
ORDER BY s.ts, s.dur DESC`;
const VSYNC_MS = 1000 / 60;
// A gap longer than this between two frames means the scene stopped drawing.
const IDLE_GAP_MS = 250;

const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? {
        p50: round(percentile(sorted, 0.5)),
        p90: round(percentile(sorted, 0.9)),
        p99: round(percentile(sorted, 0.99)),
        max: round(sorted[sorted.length - 1]),
      }
    : null;
};

/**
 * Frame numbers from render/swapBuffers rows (trace ns) in the window of
 * `windowMs` from `fromNs`. A frame's time is render + swapBuffers, the
 * SDK's frame budget rule (swapBuffers waits for vsync); every vsync past
 * the first is a missed frame.
 */
export function frameStats(rows, fromNs, windowMs) {
  const to = fromNs + windowMs * 1e6;
  const inWindow = rows.filter(
    (row) => Number(row.ts) >= fromNs && Number(row.ts) < to,
  );
  const times = pairFrames(inWindow);
  const ends = inWindow
    .filter((row) => row.name === 'swapBuffers')
    .map((row) => (Number(row.ts) + Number(row.dur)) / 1e6);
  const intervals = ends
    .slice(1)
    .map((end, i) => end - ends[i])
    .filter((gap) => gap <= IDLE_GAP_MS);
  return {
    frames: times.length,
    fps: round(times.length / (windowMs / 1000)),
    frameTimeMs: spread(times),
    intervalMs: spread(intervals),
    missedFrames: times.reduce(
      (sum, ms) => sum + Math.max(0, Math.floor((ms - 1) / VSYNC_MS)),
      0,
    ),
  };
}

/**
 * Launches the dev app and waits for app-ui and a quiet screen: what perf
 * measures from. `{ settle: { settled, ms } }`.
 */
async function relaunch(roku, params, settleSeconds) {
  await roku.call('ecp', 'Launch', (device) =>
    rokuDevice.launch(device, 'dev', params),
  );
  const ready = await waitFor(async () => Boolean(await appUi(roku)), 30_000);
  if (!ready) throw fail('The dev app did not answer app-ui after launch.');
  return { settle: await settleFrames(roku, settleSeconds * 1000) };
}

async function perfettoPerf(ctx, roku, opts, steps, params) {
  const processor = ctx.traceProcessor ?? findTraceProcessor();
  if (!processor) return { skipped: 'no trace_processor_shell found' };
  // Tracing is read when the channel starts: leave it, enable, relaunch.
  await ensureOn(ctx, roku);
  // Whether the app was in front: a refusal from here on relaunches it, so
  // the ECP fallback has the app to sample.
  let left = false;
  if ((await activeApp(roku)).id === 'dev') {
    await roku.call('key', 'Home', (device) =>
      rokuDevice.keypress(device, 'Home'),
    );
    left = await waitFor(
      async () => (await activeApp(roku)).id !== 'dev',
      10_000,
    );
    if (!left) throw fail('The developer app is still in front after Home.');
  }
  try {
    await roku.ecp('perfetto/enable/dev', { method: 'POST' });
  } catch (error) {
    return { skipped: `Perfetto enable refused (${error.message})`, left };
  }
  const trace = path.join(ctx.scratch, `perf-${stamp()}.perfetto-trace`);
  let capture;
  try {
    capture = await captureTrace(roku.device.ip, trace);
  } catch (error) {
    return { skipped: `Perfetto session failed (${error.message})`, left };
  }
  let started;
  let tvStart;
  let windowMs;
  let bytes;
  let counters;
  let settle;
  try {
    ({ settle } = await relaunch(roku, params, opts.settle ?? 10));
    counters = await withCounters(roku, async () => {
      // The TV's own clock at the window's start: ECP stamps its answers.
      tvStart = (await frameRate(roku)).at;
      started = Date.now();
      await Promise.all([
        sleep((opts.seconds ?? 10) * 1000),
        sendKeys(roku, steps, opts.gap ?? 150),
      ]);
    });
    windowMs = Date.now() - started;
    await sleep(FLUSH_MS);
  } finally {
    bytes = await capture.stop();
  }
  const rows = queryTrace(processor.path, trace, FRAME_SQL);
  const [bounds] = queryTrace(
    processor.path,
    trace,
    `SELECT start_ts, end_ts,
       (SELECT ts - clock_value FROM clock_snapshot WHERE clock_name = 'REALTIME'
        ORDER BY ts LIMIT 1) AS boot_minus_real FROM trace_bounds`,
  );
  // Trace time is the TV's boot clock; its clock snapshot maps the TV's wall
  // clock, which stamps ECP answers, onto it. Neither end of the trace is an
  // anchor: tracing starts with the channel, and the end is the last flush.
  const fromNs = Number(bounds.boot_minus_real) + tvStart * 1e6;
  if (!Number.isFinite(fromNs))
    throw fail('The trace has no REALTIME clock snapshot to place the window.');
  return {
    seconds: round(windowMs / 1000),
    ...frameStats(rows, fromNs, windowMs),
    cpuMs: counters.cpuMs,
    rendezvous: counters.rendezvous,
    settledMs: settle.ms,
    ...(settle.settled ? {} : { note: 'still drawing when the window began' }),
    source: `perfetto render+swapBuffers on RenderThr:Main (${processor.version})`,
    traceSeconds: round(
      (Number(bounds?.end_ts) - Number(bounds?.start_ts)) / 1e9,
    ),
    // Where the window lies in the trace, in seconds from its start.
    traceWindow: [0, windowMs * 1e6].map((offset) =>
      round((fromNs + offset - Number(bounds?.start_ts)) / 1e9),
    ),
    trace,
    traceBytes: bytes,
  };
}

async function perf(ctx, argv) {
  const { opts } = options(argv, {
    seconds: 'number',
    settle: 'number',
    keys: 'string',
    source: 'string',
    arg: 'list',
    gap: 'number',
    out: 'string',
  });
  const source = opts.source ?? 'auto';
  if (!['auto', 'perfetto', 'ecp'].includes(source))
    throw fail('--source is auto, perfetto or ecp', EXIT.usage);
  const steps = parseKeys(opts.keys ? [opts.keys] : []);
  const params = launchParams(opts.arg);
  const out = path.resolve(
    opts.out ?? path.join(ctx.scratch, `perf-${stamp()}.json`),
  );
  mkdirSync(path.dirname(out), { recursive: true });
  const roku = await connect(ctx);
  let result;
  let note;
  if (source !== 'ecp') {
    result = await perfettoPerf(ctx, roku, opts, steps, params);
    if (result.skipped) {
      if (result.left) {
        // perf left the app for Perfetto: bring it back to sample it.
        const { settle } = await relaunch(roku, params, opts.settle ?? 10);
        note = `${result.skipped}; relaunched the app (settled in ${settle.ms} ms) and sampled ECP instead`;
      } else note = result.skipped + '; sampled ECP instead';
      if (source === 'perfetto') throw fail(result.skipped);
      result = undefined;
    }
  }
  if (!result) {
    if ((await activeApp(roku)).id !== 'dev')
      throw fail('The dev app is not in front (roku launch first).');
    const sampled = await withCounters(roku, () =>
      sampleFrameRate(roku, (opts.seconds ?? 10) * 1000, () =>
        sendKeys(roku, steps, opts.gap ?? 150),
      ),
    );
    result = {
      seconds: sampled.seconds,
      frames: sampled.frames,
      fps: sampled.meanFps,
      frameTimeMs: null,
      missedFrames: null,
      maxFps: sampled.maxFps,
      cpuMs: sampled.cpuMs,
      rendezvous: sampled.rendezvous,
      source: 'ecp graphics-frame-rate, 1 s samples',
      samples: sampled.samples,
    };
  }
  if (note) result.note = note;
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  delete result.samples;
  return { ...result, out };
}

const DEFAULT_BASELINE_FPS = 0.2;

async function idle(ctx, argv) {
  const { opts } = options(argv, {
    seconds: 'number',
    settle: 'number',
    baseline: 'boolean',
  });
  const seconds = opts.seconds ?? 10;
  const roku = await connect(ctx);
  const state = ctx.state.read();
  if (opts.baseline) {
    // The Home screen's own frame rate: what "nothing scheduled" looks like.
    // In standby the panel draws nothing, which would be no baseline at all.
    await ensureOn(ctx, roku);
    if ((await activeApp(roku)).id === 'dev')
      await roku.call('key', 'Home', (device) =>
        rokuDevice.keypress(device, 'Home'),
      );
    await sleep((opts.settle ?? 5) * 1000);
    const home = await sampleFrameRate(roku, seconds * 1000);
    // Home rotates promotions now and then; its median second is the floor.
    const sorted = home.samples.map((s) => s.fps).sort((a, b) => a - b);
    state.homeBaseline = {
      fps: round(percentile(sorted, 0.5)),
      meanFps: home.meanFps,
      seconds: home.seconds,
      os: tag(roku.info, 'software-version'),
      at: new Date().toISOString(),
    };
    ctx.state.write(state);
    return {
      baseline: state.homeBaseline,
      samples: home.samples.map((s) => s.fps),
    };
  }
  const app = await activeApp(roku);
  if (app.id !== 'dev')
    throw fail(`The dev app is not in front ("${app.title}" is).`);
  await sleep((opts.settle ?? 5) * 1000);
  const measured = await withCounters(roku, () =>
    sampleFrameRate(roku, seconds * 1000),
  );
  const baseline = state.homeBaseline
    ? { ...state.homeBaseline, source: 'home screen, measured' }
    : { fps: DEFAULT_BASELINE_FPS, source: 'default (run idle --baseline)' };
  const limitFps = Math.max(baseline.fps, 0.1) + 0.05;
  // 1% of one core: an app that schedules nothing stays far below it.
  const limitCpuMs = Math.round(measured.seconds * 10);
  const framesOk = measured.meanFps <= limitFps;
  const cpuOk = measured.cpuMs === null || measured.cpuMs <= limitCpuMs;
  return {
    seconds: measured.seconds,
    framesDrawn: measured.frames,
    meanFps: measured.meanFps,
    maxFps: measured.maxFps,
    cpuMs: measured.cpuMs,
    rendezvous: measured.rendezvous,
    baseline,
    limits: { fps: round(limitFps), cpuMs: limitCpuMs },
    pass: framesOk && cpuOk,
    samples: measured.samples.map((s) => s.fps),
    exitCode: framesOk && cpuOk ? 0 : 1,
  };
}

// ---- mem ---------------------------------------------------------------------

/**
 * Runs commands on the debug shell (port 8080), one at a time, and resolves
 * with each output. The banner line, which names the device, is dropped.
 */
export function debugShell(
  ip,
  commands,
  { port = 8080, timeoutMs = 15_000 } = {},
) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, ip);
    const outputs = [];
    let buffer = '';
    let banner = true;
    let quiet;
    const timer = setTimeout(
      () => finish(new Error('debug shell timed out')),
      timeoutMs,
    );
    const finish = (error) => {
      clearTimeout(timer);
      clearTimeout(quiet);
      socket.destroy();
      if (error) reject(unreachable('Debug shell', error));
      else resolve(outputs);
    };
    const next = () => {
      if (!banner)
        outputs.push(buffer.replace(/\s*>\s*$/, '').replace(/^>/, ''));
      banner = false;
      buffer = '';
      const command = commands[outputs.length];
      if (command === undefined) return finish();
      socket.write(command + '\r\n');
    };
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      clearTimeout(quiet);
      // A prompt at the end, and nothing more for a moment: the command is done.
      if (/(^|\n)>\s*$/.test(buffer)) quiet = setTimeout(next, 300);
    });
    socket.on('error', finish);
  });
}

/** r2d2_bitmaps output: each RoGraphics instance with its texture use and bitmaps. */
export function parseBitmaps(text) {
  const instances = [];
  let current;
  for (const line of text.split(/\r?\n/)) {
    if (/RoGraphics instance/.test(line)) {
      current = { bitmaps: [] };
      instances.push(current);
      continue;
    }
    const memory = /Available texture memory (\d+) used (\d+) max (\d+)/.exec(
      line,
    );
    if (memory && current) {
      current.available = Number(memory[1]);
      current.used = Number(memory[2]);
      current.max = Number(memory[3]);
      continue;
    }
    const bitmap =
      /^0x[0-9a-f]+\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+\s+\d+\s+\d+\s+(.*)$/.exec(
        line,
      );
    if (bitmap && current)
      current.bitmaps.push({
        width: Number(bitmap[1]),
        height: Number(bitmap[2]),
        bytes: Number(bitmap[4]),
        name: bitmap[5].trim(),
      });
  }
  return instances.filter((instance) => instance.max !== undefined);
}

/** Whose bitmap a r2d2 name is, as far as its name tells. */
export const bitmapKind = (name) =>
  /^(\/RokuOS\/|\/nvram\/|Font: )/.test(name)
    ? 'system'
    : /^(cache\+[^+]*\+)?https?:\/\/[^/]*roku\.com\//.test(name)
      ? 'rokuCdn'
      : name.includes('pkg:/')
        ? 'packages'
        : /^\d+$/.test(name)
          ? 'fontGlyphs'
          : 'other';

async function mem(ctx) {
  const roku = await connect(ctx);
  const app = await activeApp(roku);
  const chan = parseChanperf(await roku.ecp('query/chanperf'));
  const dev = devApp(await roku.ecp('query/apps'));
  // The shell runs commands against one process; pick the dev channel by title.
  const [targets] = await roku.call('ecp', 'Debug shell', (device) =>
    debugShell(device.ip, ['target list']),
  );
  const index =
    app.id === 'dev' && dev
      ? targets
          .split(/\r?\n/)
          .map((line) => /\[(\d+)\]\s+(.*)$/.exec(line))
          .find((match) => match && match[2].trim() === dev.title)?.[1]
      : undefined;
  const commands = ['r2d2_bitmaps'];
  if (index !== undefined) commands.push(`target ${index}`, 'loaded_textures');
  const outputs = await roku.call('ecp', 'Debug shell', (device) =>
    debugShell(device.ip, commands),
  );
  const instances = parseBitmaps(outputs[0]);
  const main = instances.reduce(
    (best, instance) =>
      !best || instance.bitmaps.length > best.bitmaps.length ? instance : best,
    undefined,
  );
  const fonts = (outputs[2] ?? '')
    .split(/\r?\n/)
    .map((line) => /^(\S.*?)\s{2,}(pkg:\S+|<SYSTEM FONT>)$/.exec(line.trim()))
    .filter(Boolean)
    .map((match) => `${match[1]} ${match[2]}`);
  const raw = path.join(ctx.scratch, `mem-${stamp()}.txt`);
  writeFileSync(raw, ctx.redact(outputs.join('\n----\n')));
  const bitmaps = main?.bitmaps ?? [];
  const byKind = {};
  for (const bitmap of bitmaps) {
    const kind = bitmapKind(bitmap.name);
    byKind[kind] = (byKind[kind] ?? 0) + bitmap.bytes;
  }
  return {
    app: app.title,
    totalBytes: chan?.memory.used ?? null,
    textureBytes: main?.used ?? null,
    raw: {
      chanperf: chan?.memory ?? null,
      textureMemory: main
        ? { used: main.used, available: main.available, max: main.max }
        : null,
      bitmaps: bitmaps.length,
      bitmapBytesByKind: byKind,
      fontTextures: fonts,
      file: raw,
    },
    note: 'textureBytes is the texture memory in use on the UI graphics instance. The Home screen shares it and its cached bitmaps stay loaded (rokuCdn, system); packages holds every channel package bitmap (pkg:/), fontGlyphs the glyph caches of package fonts.',
  };
}

// ---- logs --------------------------------------------------------------------

async function logs(ctx, argv) {
  const { opts } = options(argv, {
    seconds: 'number',
    follow: 'boolean',
    replay: 'boolean',
  });
  const seconds = opts.seconds ?? (opts.follow ? 24 * 3600 : 10);
  const roku = await connect(ctx);
  const file = path.join(ctx.scratch, `logs-${stamp()}.txt`);
  const started = Date.now();
  let kept = 0;
  let replayed = 0;
  const tail = [];
  // The console replays what the previous app printed when a client connects.
  const reading = rokuDevice.readConsole(
    roku.device,
    (line) => {
      if (!opts.replay && Date.now() - started < 1500) {
        replayed++;
        return false;
      }
      const clean = ctx.redact(line);
      appendFileSync(file, clean + '\n');
      kept++;
      tail.push(clean);
      if (tail.length > 20) tail.shift();
      if (opts.follow) process.stdout.write(clean + '\n');
      return false;
    },
    seconds * 1000,
  );
  const interrupt = () => reading.stop();
  process.once('SIGINT', interrupt);
  try {
    await reading.done;
  } catch (error) {
    throw unreachable('Console', error);
  } finally {
    process.off('SIGINT', interrupt);
  }
  if (!existsSync(file)) writeFileSync(file, '');
  return {
    seconds: round((Date.now() - started) / 1000),
    lines: kept,
    skippedReplay: replayed,
    file,
    ...(opts.follow ? {} : { tail }),
  };
}

/** What `lab doctor` checks: the device file's Roku and trace_processor. */
function doctor(probe) {
  const processor = findTraceProcessor();
  const set = ['ROKU_DEV_IP', 'ROKU_DEV_PASSWORD'].filter(
    (name) => probe.env[name],
  );
  return [
    {
      name: 'device file',
      status: set.length === 2 ? 'ok' : 'missing',
      detail:
        set.length === 2
          ? 'ROKU_DEV_IP and ROKU_DEV_PASSWORD set'
          : 'ROKU_DEV_IP and ROKU_DEV_PASSWORD are needed ($SMP_DEVICE_ENV)',
    },
    {
      name: 'trace_processor',
      status: processor ? 'ok' : 'warn',
      detail: processor
        ? processor.version
        : 'not found: perf samples ECP frame rate (no frame times)',
    },
  ];
}

export default {
  name: 'roku',
  device: 'roku',
  doctor,
  summary: "the owner's Roku TV (ECP, developer installer, consoles)",
  verbs: {
    status: {
      summary:
        'model, OS, resolution, power mode, apps in front and in the dev slot',
      usage: 'status',
      run: status,
    },
    up: {
      summary: 'power the TV on if it is in standby (down puts it back)',
      usage: 'up',
      run: up,
    },
    down: {
      summary: 'leave the dev app; standby again if up powered the TV on',
      usage: 'down',
      run: down,
    },
    build: {
      summary: 'solid-platform build roku in an app, then a lab-stamped ZIP',
      usage: 'build <appDir>',
      lease: false,
      run: build,
    },
    install: {
      summary:
        'sideload a ZIP into the developer slot (records what it replaces)',
      usage: 'install <artifact.zip>',
      run: install,
    },
    launch: {
      summary: 'launch the dev app and wait until app-ui answers',
      usage: 'launch [--arg key=value ...] [--timeout 30s]',
      run: launch,
    },
    stop: { summary: 'press Home', usage: 'stop', run: stop },
    key: {
      summary: `remote keys (${KEYS.join(' ')}), keydown:K keyup:K wait:ms`,
      usage: 'key <name...> [--gap 150] [--hold ms]',
      run: key,
    },
    text: {
      summary: 'type text with ECP Lit_ keys',
      usage: 'text <string> [--gap 150]',
      run: text,
    },
    shot: {
      summary: 'developer screenshot as PNG (the dev app must be in front)',
      usage: 'shot [out.png]',
      run: shot,
    },
    tree: {
      summary:
        'app-ui as boxes in screen pixels; --overflow exits 1 on cut nodes',
      usage: 'tree [--overflow]',
      run: tree,
    },
    perf: {
      summary: 'frame times (Perfetto, relaunches dev) or ECP frame rate',
      usage:
        'perf [--seconds 10] [--keys "Right Right wait:500"] [--source auto|perfetto|ecp] [--settle 10] [--arg k=v] [--out file]',
      run: perf,
    },
    idle: {
      summary: 'frames and CPU of the settled app against the Home baseline',
      usage: 'idle [--seconds 10] [--settle 5] [--baseline]',
      run: idle,
    },
    mem: {
      summary: 'channel memory (chanperf) and texture memory (debug shell)',
      usage: 'mem',
      run: mem,
    },
    logs: {
      summary: 'BrightScript console (port 8085, one client at a time)',
      usage: 'logs [--seconds 10] [--follow] [--replay]',
      run: logs,
    },
  },
};
