// @ts-check
// Roku builds a sideloadable ZIP; `package` makes the signed .pkg on the
// configured Roku. Device commands go through cli/roku-device.mjs to the Roku
// named by ROKU_DEV_IP, ROKU_DEV_USERNAME and ROKU_DEV_PASSWORD; the signing
// key's password is in the variable `signing.roku.passwordEnv` names
// (ROKU_SIGNING_PASSWORD by default). Nothing here prints those values or the
// device address.
import path from 'node:path';
import { CliError } from '../context.mjs';
import {
  buildTarget,
  commonChecks,
  missing,
  ok,
  rokuDeviceModule,
} from '../target-helpers.mjs';

/** @typedef {import('../types.d.ts').TargetContext} TargetContext */

const dist = 'targets/roku/dist-roku';

/**
 * Runs one device call. A failure is reported without the network error's
 * own text, which names the address.
 * @template T
 * @param {string} what
 * @param {() => Promise<T>} call
 * @returns {Promise<T>}
 */
async function onDevice(what, call) {
  try {
    return await call();
  } catch (error) {
    const failure = /** @type {Error & { cause?: { code?: string } }} */ (error);
    const code = failure.cause?.code ?? /** @type {any} */ (failure).code;
    throw new CliError(
      typeof code === 'string'
        ? `${what} failed: the configured Roku did not answer (${code}).`
        : `${what} failed: ${failure.message}`,
    );
  }
}

/** @param {TargetContext} ctx */
async function connect(ctx) {
  const roku = await rokuDeviceModule(ctx);
  try {
    return { roku, device: roku.rokuDevice(ctx.env) };
  } catch (error) {
    throw new CliError(/** @type {Error} */ (error).message);
  }
}

/** The ZIP the last build wrote: its name and path. @param {TargetContext} ctx */
function channelZip(ctx) {
  const dir = path.join(ctx.root, dist);
  const zips = ctx.readdir(dir).filter((file) => file.endsWith('.zip'));
  if (zips.length !== 1)
    throw new CliError(
      zips.length
        ? `More than one ZIP in ${dist}; remove the old ones.`
        : `No ZIP in ${dist}. Run \`solid-platform build roku\`.`,
    );
  const name = /** @type {string} */ (zips[0]);
  return { name, file: path.join(dir, name) };
}

/**
 * The ZIP's size and the package budget, and whether it is over.
 * @param {TargetContext} ctx
 * @param {string} file
 */
async function sizeCheck(ctx, file) {
  const { ROKU_CERTIFICATION_BUDGETS } = await import(
    '@solid-multiplatform/platform/certification'
  );
  const bytes = ctx.fileSize(file);
  const limit = ROKU_CERTIFICATION_BUDGETS.packageBytes;
  const mib = (/** @type {number} */ n) => (n / 1024 / 1024).toFixed(2) + ' MiB';
  return {
    over: bytes !== undefined && bytes > limit,
    text: `${path.relative(ctx.root, file)} is ${bytes} bytes (${mib(bytes ?? 0)}), over the Roku package budget of ${limit} bytes (${mib(limit)})`,
  };
}

/**
 * The variable that holds the signing password; an empty setting is unset.
 * @param {TargetContext} ctx
 */
const signingVariable = (ctx) =>
  ctx.config.signing.roku?.passwordEnv || 'ROKU_SIGNING_PASSWORD';

/** `major.minor.build` from the built channel's manifest. @param {TargetContext} ctx */
function builtVersion(ctx) {
  const manifest = ctx.readFile(path.join(ctx.root, dist, 'pkg-dir/manifest'));
  const value = (/** @type {string} */ key) =>
    new RegExp(`^${key}=\\s*(\\d+)\\s*$`, 'm').exec(manifest)?.[1];
  const parts = ['major_version', 'minor_version', 'build_version'].map(value);
  if (parts.some((part) => part === undefined))
    throw new CliError(
      `${dist}/pkg-dir/manifest has no major_version, minor_version and build_version. Run \`solid-platform build roku\`.`,
    );
  return parts.map(Number).join('.');
}

/** @type {import('../types.d.ts').TargetDefinition} */
export default {
  name: 'roku',
  family: 'roku',
  summary: 'Roku players and TVs (SceneGraph on Hermes)',

  doctor(ctx) {
    const checks = commonChecks(ctx);
    checks.push(
      ctx.which('python3')
        ? ok('python3', 'found')
        : missing('python3', 'install Python 3; the build zips the app with it'),
    );
    for (const variable of ['ROKU_DEV_IP', 'ROKU_DEV_PASSWORD'])
      checks.push(
        ctx.env[variable]
          ? ok(variable, 'set')
          : missing(
              variable,
              'not set; run, logs, screenshot, devices and package need it (the build does not)',
              false,
            ),
      );
    checks.push(
      ok(
        'ROKU_DEV_USERNAME',
        ctx.env.ROKU_DEV_USERNAME ? 'set' : 'not set; the default is used',
      ),
    );
    let signing = 'ROKU_SIGNING_PASSWORD';
    try {
      signing = signingVariable(ctx);
    } catch {
      // Outside an app there is no config to name another variable.
    }
    checks.push(
      ctx.env[signing]
        ? ok(signing, 'set')
        : missing(
            signing,
            'not set; package needs the signing key password (the build does not)',
            false,
          ),
    );
    return checks;
  },

  async build(ctx, options) {
    await buildTarget(ctx, 'roku', options);
    // Only a warning here: the budget's figure is unverified (see
    // ROKU_CERTIFICATION_BUDGETS), and a developer build may be larger.
    const dir = path.join(ctx.root, dist);
    for (const name of ctx.readdir(dir).filter((file) => file.endsWith('.zip'))) {
      const size = await sizeCheck(ctx, path.join(dir, name));
      if (size.over)
        ctx.err(
          `Warning: ${size.text}; \`solid-platform package roku\` refuses it.`,
        );
    }
  },

  async package(ctx) {
    // Fail on a missing device or password before spending a build on them.
    const variable = signingVariable(ctx);
    const password = ctx.env[variable];
    if (!password)
      throw new CliError(
        `Set ${variable} to the password of the Roku's signing key to package roku.`,
      );
    const { roku, device } = await connect(ctx);
    buildTarget(ctx, 'roku');
    const zip = channelZip(ctx);
    const size = await sizeCheck(ctx, zip.file);
    if (size.over) throw new CliError(`Not packaged: ${size.text}.`);
    const version = builtVersion(ctx);
    ctx.err(
      'Packaging installs this build in the Roku developer slot, replacing the app that is there.',
    );
    await onDevice('Sideloading', () => roku.sideload(device, zip.file));
    const name = `${ctx.config.name}-${version}`;
    let signed;
    try {
      signed = await onDevice('Signing', () =>
        roku.signPackage(device, { appName: name, password }),
      );
    } catch (error) {
      // The password is in no message on purpose; this keeps it out of one
      // that came back from the device.
      throw new CliError(
        /** @type {Error} */ (error).message.split(password).join('[hidden]'),
      );
    }
    // Beside the ZIP it would not last: the SDK build empties dist-roku.
    const file = path.join(ctx.root, 'targets/roku/dist-package', name + '.pkg');
    ctx.writeFile(file, signed);
    ctx.out(
      `Signed package: ${path.relative(ctx.root, file)} (version ${version}, ${signed.length} bytes)`,
    );
  },

  async devices(ctx) {
    if (!ctx.env.ROKU_DEV_IP || !ctx.env.ROKU_DEV_PASSWORD) {
      ctx.out(
        'roku  no device configured; set ROKU_DEV_IP and ROKU_DEV_PASSWORD',
      );
      return;
    }
    const { roku, device } = await connect(ctx);
    const info = await onDevice('Reading the Roku', () =>
      roku.deviceInfo(device),
    );
    ctx.out(
      `roku  configured device  ${info.model ?? 'unknown model'}  Roku OS ${info.softwareVersion ?? 'unknown'}  developer mode ${info.developerEnabled ? 'on' : 'off'}`,
    );
  },

  async run(ctx, options) {
    // Fail on a missing device before spending a build on it.
    const { roku, device } = await connect(ctx);
    if (options.build !== false) buildTarget(ctx, 'roku');
    const zip = channelZip(ctx);
    await onDevice('Sideloading', () => roku.sideload(device, zip.file));
    await onDevice('Launching', () => roku.launch(device, 'dev'));
    ctx.out('Sideloaded and launched ' + zip.name + ' on the configured Roku');
  },

  async logs(ctx, options) {
    const { roku, device } = await connect(ctx);
    const reading = roku.readConsole(
      device,
      (line) => {
        ctx.out(line);
      },
      options.timeoutMs ?? 24 * 60 * 60 * 1000,
    );
    await onDevice('Reading the console', () => reading.done);
  },

  async screenshot(ctx, options) {
    const { roku, device } = await connect(ctx);
    const image = await onDevice('Taking a screenshot', () =>
      roku.screenshot(device),
    );
    ctx.writeFile(options.file, image);
    ctx.out(`Wrote ${options.file}`);
  },
};
