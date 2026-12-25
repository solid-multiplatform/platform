// @ts-check
// Web, the browser TVs (Tizen, webOS, Vizio) and the PS4 build with Vite.
// `run` serves the web, Vizio and PS4 builds; Tizen and webOS run as a
// package installed and launched with the vendor's tools, which also list
// the devices, and their logs and screenshots come from the TV's web
// inspector (cli/tv-inspector.mjs).
import path from 'node:path';
import { CliError } from '../context.mjs';
import { serve } from '../serve.mjs';
import {
  packageTV,
  tizenIds,
  tizenProfile,
  webosAppInfo,
} from '../tv-package.mjs';
import {
  ares,
  aresInstalled,
  aresScript,
  findTizenTool,
  parseDebugPort,
  parseInspectorOrigin,
  selectTizenDevice,
  selectWebosDevice,
  tizenDevices,
  tizenTool,
  vendorTool,
  webosDevices,
} from '../tv-tools.mjs';
import { buildProfile } from '../vite-config.mjs';
import {
  buildTarget,
  commonChecks,
  missing,
  ok,
  skipped,
} from '../target-helpers.mjs';

/** @typedef {import('../types.d.ts').TargetContext} TargetContext */
/** @typedef {import('../types.d.ts').TargetDefinition} TargetDefinition */
/** @typedef {'tizen' | 'webos'} TV */
/**
 * The TV's web inspector for one app: where this machine reaches it, and
 * what to undo afterwards (a tunnel or a port forward).
 * @typedef {import('../types.d.ts').TVInspectorPage & { origin: Promise<string>, close(): void }} Inspector
 */

const aresTools = [
  'ares-package',
  'ares-setup-device',
  'ares-install',
  'ares-launch',
  'ares-inspect',
];

/** The targets whose `run` serves the build; only they take --host and --port. */
export const servedTargets = ['web', 'vizio', 'ps4'];

/** How long `screenshot` waits for the TV's inspector: to come up, then for the PNG. */
const inspectorStart = 60_000;

/**
 * What ends a session: Ctrl+C, SIGTERM or the time limit. While it waits the
 * signals end the session instead of the process, so the tunnel and port
 * forward are undone. `signal` aborts with the reason, which ends the
 * inspector client's every step; `reason` settles with it. `dispose`
 * removes the listeners and the timer.
 * @param {number | undefined} ms
 */
function stopWhen(ms) {
  const controller = new AbortController();
  const { signal } = controller;
  /** @type {Promise<'SIGINT' | 'SIGTERM' | 'timeout'>} */
  const reason = new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(signal.reason), {
      once: true,
    }),
  );
  const onInterrupt = () => controller.abort('SIGINT');
  const onTerminate = () => controller.abort('SIGTERM');
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onTerminate);
  const timer =
    ms === undefined
      ? undefined
      : setTimeout(() => controller.abort('timeout'), ms);
  return {
    reason,
    signal,
    dispose() {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      clearTimeout(timer);
    },
  };
}

/** @param {TargetContext} ctx */
async function inspectorModule(ctx) {
  return ctx.tvInspector ?? (await import('../tv-inspector.mjs'));
}

/**
 * A failure of the inspector protocol, as one line.
 * @template T
 * @param {() => Promise<T>} step
 * @returns {Promise<T>}
 */
async function onInspector(step) {
  try {
    return await step();
  } catch (error) {
    if (error instanceof CliError) throw error;
    const failure = /** @type {Error & { cause?: { code?: string } }} */ (
      error
    );
    throw new CliError(
      `The TV's web inspector: ${failure.cause?.code ?? failure.message}`,
    );
  }
}

/**
 * Starts the Tizen app in debug mode and reaches its inspector: on a TV
 * connected over the network at the TV's address, on an emulator through an
 * sdb port forward, as Samsung's Wits does (lib/appLaunchHelper.js).
 * @param {TargetContext} ctx
 * @param {string | undefined} requested
 * @returns {Inspector}
 */
function tizenInspector(ctx, requested) {
  const sdb = tizenTool(ctx, 'sdb');
  const { serial } = selectTizenDevice(tizenDevices(ctx), requested);
  const appId = tizenIds(ctx.config).applicationId;
  /** @param {string[]} wait */
  const debug = (wait) =>
    vendorTool(ctx, 'tizen', 'sdb shell 0 debug', sdb, [
      '-s',
      serial,
      'shell',
      '0',
      'debug',
      appId,
      ...wait,
    ]);
  let said = '';
  try {
    said = debug([]);
  } catch {
    // Tizen 3.0 closes the first call; Wits retries it with a timeout.
  }
  let port = parseDebugPort(said);
  if (port === undefined && !/fail/i.test(said)) {
    said = debug(['300']);
    port = parseDebugPort(said);
  }
  if (port === undefined)
    throw new CliError(
      `${appId} did not start in debug mode on ${serial}: ${said.trim().split('\n').pop() || 'no port'}. Install it with \`solid-platform run tizen\`.`,
    );
  const host = /^(.+):\d+$/.exec(serial)?.[1];
  if (host)
    return {
      appId,
      appOnly: true,
      origin: Promise.resolve(`http://${host}:${port}`),
      close() {},
    };
  const forward = `tcp:${port}`;
  ctx.exec(sdb, ['-s', serial, 'forward', '--remove', forward]);
  vendorTool(ctx, 'tizen', 'sdb forward', sdb, [
    '-s',
    serial,
    'forward',
    forward,
    forward,
  ]);
  return {
    appId,
    appOnly: true,
    origin: Promise.resolve(`http://127.0.0.1:${port}`),
    close: () =>
      void ctx.exec(sdb, ['-s', serial, 'forward', '--remove', forward]),
  };
}

/**
 * Starts `ares-inspect`, which launches the app when it is not running and
 * tunnels the TV's inspector to a local port for as long as it runs.
 * @param {TargetContext} ctx
 * @param {string | undefined} requested
 * @returns {Inspector}
 */
function webosInspector(ctx, requested) {
  const device = selectWebosDevice(webosDevices(ctx), requested);
  const appId = webosAppInfo(ctx.config).id;
  /** @type {(origin: string) => void} */
  let found = () => {};
  /** @type {Promise<string>} */
  const printed = new Promise((resolve) => (found = resolve));
  let last = '';
  const tunnel = ctx.spawn(
    process.execPath,
    [aresScript(ctx, 'ares-inspect'), '-d', device.name, '-a', appId],
    {
      cwd: path.join(ctx.root, 'targets/webos'),
      onLine(line) {
        if (line.trim()) last = line.trim();
        const origin = parseInspectorOrigin(line);
        if (origin) found(origin);
      },
    },
  );
  const ended = tunnel.exited.then(({ status, reason }) => {
    throw new CliError(
      `ares-inspect ended before it gave the inspector's address (${reason ?? 'exit code ' + status})${last ? ': ' + last : ''}`,
    );
  });
  return {
    appId,
    appOnly: false,
    origin: Promise.race([printed, ended]),
    close: () => tunnel.stop(),
  };
}

/**
 * `run` of a served build: build it unless told not to, then serve it.
 * @param {'web' | 'vizio' | 'ps4'} name
 * @returns {NonNullable<TargetDefinition['run']>}
 */
function serveRun(name) {
  return async (ctx, options) => {
    const build = { legacy: options.legacy, backend: options.backend };
    if (options.build !== false) buildTarget(ctx, name, build);
    const out = buildProfile(name, ctx.config, build).outDir;
    const shown = `targets/${name}/${out}`;
    const dist = path.join(ctx.root, 'targets', name, out);
    if (!ctx.exists(path.join(dist, 'index.html')))
      throw new CliError(
        `No build at ${shown}. Run \`solid-platform build ${name}\`.`,
      );
    const host = options.host ?? '127.0.0.1';
    let server;
    try {
      server = await serve(dist, options.port ?? 0, host);
    } catch (error) {
      throw new CliError(
        `Cannot serve on ${host} port ${options.port ?? 0}: ${/** @type {{ code?: string }} */ (error).code ?? /** @type {Error} */ (error).message}`,
      );
    }
    if (host === '0.0.0.0' || host === '::') {
      ctx.out(`Serving ${shown} on every network (Ctrl+C to stop):`);
      for (const address of ctx.networkAddresses())
        ctx.out(`  http://${address}:${server.port}/`);
      ctx.out('  ' + server.url);
    } else {
      ctx.out(`Serving ${shown} at ${server.url} (Ctrl+C to stop)`);
      if (name !== 'web' && host === '127.0.0.1')
        ctx.out(
          `Only this computer can open it: \`solid-platform run ${name} --host\` serves it to the ${name === 'ps4' ? 'PS4' : 'TV'} on your network.`,
        );
    }
    return server;
  };
}

/**
 * Installs and launches the Tizen package with Tizen Studio's CLI. The
 * device is chosen before the build, which then packages a signed `.wgt`.
 * @param {TargetContext} ctx
 * @param {import('../types.d.ts').RunOptions} options
 * @returns {void}
 */
function runTizen(ctx, options) {
  const profile = tizenProfile(ctx);
  if (!profile)
    throw new CliError(
      `run tizen installs a signed .wgt: set signing.tizen.profile in ${ctx.config.source} to a Tizen Studio certificate profile (see docs/targets/browser-tv.md).`,
    );
  const tizen = tizenTool(ctx, 'tizen');
  const { serial } = selectTizenDevice(tizenDevices(ctx), options.device);
  const build = { legacy: options.legacy, backend: options.backend };
  if (options.build !== false) {
    buildTarget(ctx, 'tizen', build);
    packageTV(ctx, 'tizen', build);
  }
  const out = buildProfile('tizen', ctx.config, build).outDir;
  const dist = path.join(ctx.root, 'targets/tizen', out);
  const packages = ctx.readdir(dist).filter((file) => /\.wgt$/i.test(file));
  if (packages.length !== 1)
    throw new CliError(
      packages.length
        ? `${packages.length} .wgt files in targets/tizen/${out}; run \`solid-platform run tizen\` without --no-build to make one.`
        : `No .wgt in targets/tizen/${out}. Run \`solid-platform package tizen\`.`,
    );
  const wgt = /** @type {string} */ (packages[0]);
  const { applicationId, packageId } = tizenIds(ctx.config);
  // A failure the Tizen CLI prints counts, whatever its exit code. The
  // paths and ids this command gave it, which the CLI prints back, are not
  // read: an app in a directory such as `fail-safe` installs.
  const given = [dist, wgt, applicationId, packageId];
  /** @param {string} line */
  const failed = (line) =>
    /\bfail/i.test(
      given.reduce((text, value) => text.replaceAll(value, ''), line),
    );
  /** @param {string} step @param {string[]} args */
  const tizenStep = (step, args) => {
    const said = vendorTool(ctx, 'tizen', step, tizen, args);
    const failure = said.split(/\r?\n/).find(failed);
    if (failure) throw new CliError(`${step} failed: ${failure.trim()}`);
  };
  tizenStep('tizen install', ['install', '-n', wgt, '-s', serial, '--', dist]);
  tizenStep('tizen run', ['run', '-p', applicationId, '-s', serial]);
  ctx.out(`Installed ${wgt} and started ${applicationId} on ${serial}`);
}

/**
 * Installs and launches the webOS package with LG's CLI.
 * @param {TargetContext} ctx
 * @param {import('../types.d.ts').RunOptions} options
 * @returns {void}
 */
function runWebos(ctx, options) {
  const select = () => selectWebosDevice(webosDevices(ctx), options.device);
  // The TV is chosen before a build is spent on it, unless that build is
  // what installs LG's CLI.
  let device =
    aresInstalled(ctx) || options.build === false ? select() : undefined;
  const build = { legacy: options.legacy, backend: options.backend };
  if (options.build !== false) {
    buildTarget(ctx, 'webos', build);
    packageTV(ctx, 'webos', build);
  }
  device ??= select();
  const info = webosAppInfo(ctx.config);
  const out = buildProfile('webos', ctx.config, build).outDir + '-package';
  const ipk = `${info.id}_${info.version}_all.ipk`;
  const file = path.join(ctx.root, 'targets/webos', out, ipk);
  if (!ctx.exists(file))
    throw new CliError(
      `No package at targets/webos/${out}/${ipk}. Run \`solid-platform package webos\`.`,
    );
  ares(ctx, 'ares-install', ['-d', device.name, file]);
  ares(ctx, 'ares-launch', ['-d', device.name, info.id]);
  ctx.out(`Installed ${ipk} and started ${info.id} on ${device.name}`);
}

/**
 * devices, logs and screenshot of a TV with a vendor device tool.
 * @param {TV} name
 * @returns {Pick<TargetDefinition, 'devices' | 'logs' | 'screenshot'>}
 */
function tvDeviceVerbs(name) {
  /** @param {TargetContext} ctx @param {string | undefined} device */
  const open = (ctx, device) =>
    name === 'tizen'
      ? tizenInspector(ctx, device)
      : webosInspector(ctx, device);
  return {
    devices(ctx) {
      if (name === 'tizen') {
        const devices = tizenDevices(ctx);
        if (!devices.length) ctx.out('tizen  no device connected');
        for (const d of devices)
          ctx.out(
            `tizen  ${(d.emulator ? 'emulator' : 'tv').padEnd(8)}  ${d.serial}  ${d.state}${d.name ? '  ' + d.name : ''}`,
          );
        return;
      }
      for (const d of webosDevices(ctx))
        ctx.out(
          `webos  ${(d.emulator ? 'emulator' : 'tv').padEnd(8)}  ${d.name}${d.isDefault ? '  default' : ''}`,
        );
    },

    async logs(ctx, options) {
      const inspector = open(ctx, options.device);
      const stop = stopWhen(options.timeoutMs);
      try {
        const origin = await Promise.race([
          inspector.origin,
          stop.reason.then(() => undefined),
        ]);
        if (origin === undefined) return;
        const client = await inspectorModule(ctx);
        const ended = await onInspector(() =>
          client.logs(origin, {
            appId: inspector.appId,
            appOnly: inspector.appOnly,
            out: (line) => ctx.out(line),
            signal: stop.signal,
          }),
        );
        if (ended === 'closed')
          ctx.err(`The page of ${inspector.appId} closed.`);
      } finally {
        stop.dispose();
        inspector.close();
      }
    },

    async screenshot(ctx, options) {
      const inspector = open(ctx, options.device);
      const limit = stopWhen(inspectorStart);
      // What ends the command before the PNG is written, as its error.
      const stopped = limit.reason.then((reason) => {
        throw reason === 'timeout'
          ? new CliError(
              `The TV's web inspector did not answer within ${inspectorStart / 1000} s.`,
            )
          : new CliError(
              `Stopped (${reason}).`,
              reason === 'SIGINT' ? 130 : 143,
            );
      });
      try {
        const origin = await Promise.race([inspector.origin, stopped]);
        const client = await inspectorModule(ctx);
        const png = await Promise.race([
          onInspector(() =>
            client.screenshot(origin, {
              appId: inspector.appId,
              appOnly: inspector.appOnly,
              signal: limit.signal,
            }),
          ),
          stopped,
        ]);
        ctx.writeFile(options.file, png);
        ctx.out(`Wrote ${options.file}`);
      } finally {
        limit.dispose();
        inspector.close();
      }
    },
  };
}

/**
 * @param {'web' | 'tizen' | 'webos' | 'vizio' | 'ps4'} name
 * @param {string} summary
 * @returns {TargetDefinition}
 */
export function browserTarget(name, summary) {
  /** @type {TargetDefinition} */
  const target = {
    name,
    family: name === 'web' ? 'web' : 'browser-tv',
    summary,

    doctor(ctx) {
      const checks = commonChecks(ctx);
      if (name === 'tizen') {
        if (!tizenProfile(ctx))
          checks.push(
            skipped(
              'tizen-cli',
              'no signing profile, so `package tizen` stops at an unsigned app directory and `run tizen` cannot install; set signing.tizen.profile to make a .wgt',
            ),
          );
        else
          checks.push(
            findTizenTool(ctx, 'tizen')
              ? ok('tizen-cli', 'found')
              : missing(
                  'tizen-cli',
                  'a signing profile is set; install Tizen Studio and add tools/ide/bin to PATH, or set TIZEN_STUDIO_HOME',
                ),
          );
        checks.push(
          findTizenTool(ctx, 'sdb')
            ? ok('sdb', 'found')
            : missing(
                'sdb',
                'install Tizen Studio and add its tools directory to PATH, or set TIZEN_STUDIO_HOME; run, devices, logs and screenshot need sdb',
                false,
              ),
        );
      }
      if (name === 'webos') {
        checks.push(
          aresTools.every((tool) => aresInstalled(ctx, tool))
            ? ok('webos-cli', `${aresTools.join(', ')} in targets/webos`)
            : skipped(
                'webos-cli',
                "LG's webOS CLI is a dependency of targets/webos; the first build installs it",
              ),
        );
      }
      return checks;
    },

    build(ctx, options) {
      buildTarget(ctx, name, options);
    },
  };

  if (servedTargets.includes(name))
    target.run = serveRun(/** @type {'web' | 'vizio' | 'ps4'} */ (name));

  if (name === 'tizen' || name === 'webos') {
    // Each lists its own devices, with its vendor's tool.
    target.deviceGroup = name;
    target.run = name === 'tizen' ? runTizen : runWebos;
    Object.assign(target, tvDeviceVerbs(name));
    // `build` makes the app directory; `package` builds it, then writes the
    // manifest and runs the vendor's packaging tool.
    target.package = (ctx, options) => {
      const build = { legacy: options.legacy, backend: options.backend };
      buildTarget(ctx, name, build);
      packageTV(ctx, name, build);
    };
  }
  return target;
}
