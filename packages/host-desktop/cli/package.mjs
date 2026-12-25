#!/usr/bin/env node
// Packages an app in a relocatable directory and a .tar.gz of it.
//
//   <name>/
//     bin/<name>            the runtime
//     resources/app.hbc     the app (app.js without bytecode)
//     resources/...         its assets, as the app names them
//     <appId>.desktop       the launcher entry
//     <appId>.png           the icon
//     README.txt            how to install it and what it needs
//
// macOS uses the standard .app/Contents/MacOS and .app/Contents/Resources
// directories. Windows uses the portable layout with an .exe in bin/.
// The runtime finds resources from its own executable, and the app's asset
// paths are relative to resources/, so nothing in the package names where it
// was built or where it is installed.
//
//   node cli/package.mjs <entry> --app-id <id> --name <name> --version <v>
//                        --out <dir> [--icon <file>] [--assets <path>]...
//                        [--scheme <scheme>] [--title <text>] [--no-bytecode]
//                        [--title-bar native|custom|hidden]
//                        [--window-size WxH] [--min-window-size WxH]
//                        [--runtime <solid-desktop>]
import path from 'node:path';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';
import { findRuntime, platformName, runtimeDiagnostics } from './runtime.mjs';
import { checkWindow, windowFromFlags } from './window.mjs';

/**
 * @typedef {object} PackageOptions
 * @property {string} entry The app's entry module.
 * @property {string} appId Reverse-DNS id, `com.example.player`: names the
 *   launcher entry and the icon. Use the same id in `desktopHost({ id })`.
 * @property {string} name The executable's and the directory's name: letters,
 *   digits, `.`, `_` and `-`.
 * @property {string} version The app's version, as in `1.2.0`.
 * @property {string} outDir Where `<name>/` and the archive are written.
 * @property {string} [title] The name people see; `name` when absent.
 * @property {string} [icon] A PNG or SVG on Linux and Windows, or ICNS on macOS.
 * @property {string[]} [assets] Files and directories copied into
 *   `resources/` under their own names: the app loads `fonts/a.png` when
 *   `fonts` is listed here.
 * @property {string} [scheme] A URL scheme the app opens (`myapp` for
 *   `myapp://…`): declared in the launcher entry, delivered to the `links`
 *   service.
 * @property {boolean} [bytecode] Compile to Hermes bytecode. Default true.
 * @property {boolean} [minify] Default true.
 * @property {'native' | 'custom' | 'hidden'} [titleBar] The window's chrome,
 *   written to `resources/app.json` for the runtime to read before SDL
 *   starts. A `--title-bar` flag at run time still wins.
 * @property {import('./window.mjs').DesktopWindow} [window] The window's
 *   size as it opens and its minimum, in layout units: written to
 *   `resources/app.json` beside the title bar, where flags at run time
 *   still win.
 * @property {string} [runtime] The runtime to package; found as
 *   `runtime.mjs` describes when absent.
 *
 * @typedef {object} PackageResult
 * @property {string} directory The relocatable app directory.
 * @property {string} executable The runnable file within the packaged directory.
 * @property {string} archive The `.tar.gz` of the directory.
 * @property {undefined} appImage Not built: see the note.
 * @property {'static' | 'dynamic'} sdl How the packaged runtime links SDL.
 * @property {string[]} notes What the package needs or lacks, in sentences.
 */

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const APP_ID = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
const SCHEME = /^[a-z][a-z0-9+.-]*$/;

/** A value of a desktop entry: one line, with its escapes. */
const entryValue = (text) =>
  String(text).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');

const xmlValue = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

function writeMacInfo(directory, { appId, name, title, version, icon }) {
  const values = {
    CFBundleIdentifier: appId,
    CFBundleName: name,
    CFBundleDisplayName: title,
    CFBundleExecutable: name,
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version.split(/[-+]/, 1)[0],
    CFBundleVersion: version.split(/[-+]/, 1)[0],
    ...(icon !== undefined && { CFBundleIconFile: 'app.icns' }),
  };
  writeFileSync(
    path.join(directory, 'Contents', 'Info.plist'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      ...Object.entries(values).flatMap(([key, value]) => [
        `  <key>${key}</key>`,
        `  <string>${xmlValue(value)}</string>`,
      ]),
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
  );
}

/**
 * Package an app for the system this runs on.
 *
 * @param {PackageOptions} options
 * @returns {Promise<PackageResult>}
 */
export async function packageDesktop(options) {
  const {
    entry,
    appId,
    name,
    version,
    outDir,
    title = name,
    icon,
    assets = [],
    scheme,
    titleBar = 'native',
    window,
    bytecode = true,
    minify = true,
  } = options;
  const mac = platformName === 'darwin-arm64';
  const windows = platformName === 'win32-x64';
  const linux = platformName === 'linux-x64';
  if (!linux && !mac && !windows) {
    throw new Error(
      `packageDesktop: packaging on ${platformName} is not implemented`,
    );
  }
  for (const [option, value] of Object.entries({
    entry,
    appId,
    name,
    version,
    outDir,
  })) {
    if (typeof value !== 'string' || value === '') {
      throw new Error(`packageDesktop: "${option}" is required`);
    }
  }
  if (!NAME.test(name)) {
    throw new Error(
      `packageDesktop: name "${name}" must be letters, digits, ".", "_" and "-"`,
    );
  }
  if (
    windows &&
    (name.endsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
  ) {
    throw new Error(`packageDesktop: name "${name}" is reserved on Windows`);
  }
  if (!VERSION.test(version)) {
    throw new Error(`packageDesktop: invalid version "${version}"`);
  }
  if (!APP_ID.test(appId)) {
    throw new Error(
      `packageDesktop: appId "${appId}" must look like com.example.app`,
    );
  }
  if (scheme !== undefined && !SCHEME.test(scheme)) {
    throw new Error(`packageDesktop: "${scheme}" is not a URL scheme`);
  }
  if (!['native', 'custom', 'hidden'].includes(titleBar)) {
    throw new Error(
      'packageDesktop: titleBar must be native, custom or hidden',
    );
  }
  checkWindow(window, 'packageDesktop');
  const iconType = icon === undefined ? '' : path.extname(icon).toLowerCase();
  if (
    icon !== undefined &&
    !(mac ? ['.icns'] : ['.png', '.svg']).includes(iconType)
  ) {
    throw new Error(
      `packageDesktop: the icon must be ${mac ? 'an .icns' : 'a .png or .svg'} file`,
    );
  }
  const runtime = options.runtime ?? findRuntime();
  const made = runtimeDiagnostics(runtime);

  const directory = path.resolve(outDir, mac ? `${name}.app` : name);
  const bin = path.join(directory, mac ? 'Contents/MacOS' : 'bin');
  const resources = path.join(
    directory,
    mac ? 'Contents/Resources' : 'resources',
  );
  const executable = path.join(bin, windows ? `${name}.exe` : name);
  // A package made before is replaced; anything else with that name is
  // somebody's directory and is left alone.
  if (
    existsSync(directory) &&
    !(existsSync(executable) && existsSync(path.join(resources, 'app.json'))) &&
    readdirSync(directory).length > 0
  ) {
    throw new Error(
      `packageDesktop: ${directory} exists and is not a package of "${name}"; remove it or choose another outDir`,
    );
  }
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(resources, { recursive: true });

  // Read by the runtime before SDL starts, which is why it is a file and not
  // an option of the app. Run-time flags (`--title-bar`, `--window-size`,
  // `--min-window-size`) still win.
  writeFileSync(
    path.join(resources, 'app.json'),
    JSON.stringify(
      window === undefined ? { titleBar } : { titleBar, window },
      null,
      2,
    ) + '\n',
  );
  const script = path.join(resources, 'app.js');
  await bundle({ entry, outfile: script, bytecode, minify, runtime });
  // The bytecode is the app; its source does not ship beside it.
  if (bytecode) rmSync(script);

  for (const asset of assets) {
    const target = path.join(resources, path.basename(asset));
    if (existsSync(target)) {
      throw new Error(
        `packageDesktop: two things would be resources/${path.basename(asset)}`,
      );
    }
    cpSync(asset, target, { recursive: true });
  }

  copyFileSync(runtime, executable);
  chmodSync(executable, 0o755);
  if (icon !== undefined) {
    copyFileSync(
      icon,
      mac
        ? path.join(resources, 'app.icns')
        : path.join(directory, appId + iconType),
    );
  }
  if (mac) {
    writeMacInfo(directory, { appId, name, title, version, icon });
  } else if (linux) {
    // Exec names the program so the entry works with bin/<name> on PATH.
    const entryLines = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${entryValue(title)}`,
      `Exec=${name} %U`,
      ...(icon === undefined ? [] : [`Icon=${appId}`]),
      'Terminal=false',
      'Categories=Utility;',
      `X-AppVersion=${entryValue(version)}`,
      ...(scheme === undefined ? [] : [`MimeType=x-scheme-handler/${scheme};`]),
    ];
    writeFileSync(
      path.join(directory, `${appId}.desktop`),
      entryLines.join('\n') + '\n',
    );
  }

  const notes = [];
  if (made.sdlLinkage === 'dynamic') {
    notes.push(
      `Needs SDL ${made.sdl.split('.')[0]} installed (${mac ? 'libSDL3.dylib' : windows ? 'SDL3.dll' : 'libSDL3.so.0'}, version ${made.sdl} or later): this runtime does not contain it.`,
    );
  } else {
    notes.push(
      `SDL ${made.sdl} is part of the executable (video drivers: ${made.videoDrivers.join(', ')}).`,
    );
  }
  if (linux)
    notes.push(
      'Needs the C and C++ standard libraries (glibc, libstdc++), and OpenGL ES 3 through EGL (Mesa or a vendor driver) with X11 or Wayland.',
    );
  if (mac)
    notes.push(
      'Set SDL_EGL_LIBRARY and SDL_OPENGL_LIBRARY to the installed ANGLE EGL and GLES libraries before launching.',
    );
  if (windows)
    notes.push(
      'Needs OpenGL ES 3. For ANGLE, add its DLL directory to PATH, set SDL_OPENGL_ES_DRIVER=1 and point SDL_EGL_LIBRARY to libEGL.dll.',
    );
  const appImageNote =
    'No AppImage was built: that needs appimagetool or mksquashfs and an AppImage runtime, and none is downloaded at build time.';
  writeFileSync(
    path.join(mac ? resources : directory, 'README.txt'),
    [
      `${title} ${version}`,
      '',
      `Run it:      ${path.relative(mac ? path.dirname(directory) : directory, executable)}`,
      mac
        ? 'Move or copy the .app bundle as a whole.'
        : 'Move or copy the directory as a whole.',
      '',
      ...(linux
        ? [
            'Install it for the launcher:',
            `  ln -s "$PWD/bin/${name}" ~/.local/bin/${name}`,
            `  cp ${appId}.desktop ~/.local/share/applications/`,
            ...(icon === undefined
              ? []
              : [
                  `  cp ${appId}${iconType} ~/.local/share/icons/hicolor/${iconType === '.svg' ? 'scalable' : '256x256'}/apps/`,
                ]),
            ...(scheme === undefined
              ? []
              : [
                  `  xdg-mime default ${appId}.desktop x-scheme-handler/${scheme}`,
                  '',
                  `Links that start with ${scheme}: then open this app.`,
                ]),
            '',
          ]
        : []),
      'Requirements:',
      ...notes.map((note) => `  ${note}`),
      '',
    ].join('\n'),
  );

  const archive = path.resolve(
    outDir,
    `${name}-${version}-${platformName}.tar.gz`,
  );
  // Relative inputs also work with Git Bash tar, where a drive colon
  // in an archive argument denotes a remote host.
  execFileSync(
    'tar',
    ['-czf', path.basename(archive), path.basename(directory)],
    {
      cwd: path.dirname(directory),
    },
  );
  return {
    directory,
    executable,
    archive,
    appImage: undefined,
    sdl: made.sdlLinkage,
    notes: linux ? [...notes, appImageNote] : notes,
  };
}

// pnpm installs packages behind symlinks; compare the real paths.
const invokedDirectly = () => {
  if (process.argv[1] === undefined) return false;
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
};

if (invokedDirectly()) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? false : args.splice(at, 1).length === 1;
  };
  const value = (name) => {
    const at = args.indexOf(name);
    if (at !== -1) return args.splice(at, 2)[1];
    // `--title-bar=custom` as the platform CLI writes it.
    const prefixed = args.findIndex((arg) => arg.startsWith(`${name}=`));
    return prefixed === -1
      ? undefined
      : args.splice(prefixed, 1)[0].slice(name.length + 1);
  };
  const assets = [];
  for (let asset; (asset = value('--assets')) !== undefined; ) {
    assets.push(path.resolve(asset));
  }
  const resolved = (file) =>
    file === undefined ? undefined : path.resolve(file);
  const options = {
    appId: value('--app-id'),
    name: value('--name'),
    version: value('--version'),
    outDir: value('--out'),
    title: value('--title'),
    titleBar: value('--title-bar'),
    window: windowFromFlags(value('--window-size'), value('--min-window-size')),
    icon: resolved(value('--icon')),
    scheme: value('--scheme'),
    runtime: resolved(value('--runtime')),
    bytecode: !flag('--no-bytecode'),
    assets,
  };
  if (args.length !== 1 || args[0].startsWith('--')) {
    console.error(
      'usage: package.mjs <entry> --app-id <id> --name <name> --version <v> --out <dir>\n' +
        '       [--icon <file>] [--assets <path>]... [--scheme <scheme>] [--title <text>]\n' +
        '       [--title-bar <mode>] [--window-size WxH] [--min-window-size WxH]\n' +
        '       [--no-bytecode] [--runtime <solid-desktop>]',
    );
    process.exit(2);
  }
  try {
    const result = await packageDesktop({
      ...Object.fromEntries(
        Object.entries(options).filter(([, v]) => v !== undefined),
      ),
      entry: path.resolve(args[0]),
    });
    console.log(result.directory);
    console.log(`${result.archive} (${statSync(result.archive).size} bytes)`);
    for (const note of result.notes) console.log(note);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
