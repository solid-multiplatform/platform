// devices, run, logs and screenshot of the browser TVs against canned vendor
// tools: Tizen Studio's sdb and tizen CLI, LG's ares-* scripts, and a fake
// web inspector. No TV is touched; addresses are from the documentation
// range.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAresDevices,
  parseDebugPort,
  parseInspectorOrigin,
  parseSdbDevices,
  selectTizenDevice,
  selectWebosDevice,
} from '../../../cli/tv-tools.mjs';
import { tizenIds } from '../../../cli/tv-package.mjs';
import { aresBin, aresInstalled, config, machine } from './helpers.mjs';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);

// `ares-setup-device --listfull`: the emulator the CLI ships with, and a TV.
const aresListing = (tvs = [{ name: 'tv', default: false }]) =>
  JSON.stringify(
    [
      {
        profile: 'tv',
        name: 'emulator',
        default: !tvs.some((tv) => tv.default),
        deviceinfo: { ip: '127.0.0.1', port: '6622', user: 'developer' },
        connection: ['ssh'],
        details: { platform: 'starfish', description: 'LG webOS TV Emulator' },
      },
      ...tvs.map((tv) => ({
        profile: 'tv',
        name: tv.name,
        default: tv.default,
        deviceinfo: { ip: '192.0.2.31', port: '9922', user: 'prisoner' },
        connection: ['ssh'],
        details: { platform: 'starfish' },
      })),
    ],
    null,
    4,
  );

// `sdb devices`, with the server's start notices and a tab-separated table.
const sdbListing = `* Server is not running. Start it now on port 26099 *
* Server has started successfully *
List of devices attached
192.0.2.40:26101    \tdevice    \tUE55NU7400
emulator-26101      \tdevice    \tT-samsung-6.5-x86
192.0.2.41:26101    \toffline   \tQE65Q80T
`;

const webosApp = 'com.example.demo';
const tizenApp = tizenIds(config()).applicationId;
const ipk = '/app/targets/webos/dist-package/com.example.demo_1.2.3_all.ipk';

function webosMachine(extra = {}) {
  return machine({
    texts: aresInstalled,
    files: [ipk],
    exec: (bin, args) =>
      args[0] === aresBin('ares-setup-device')
        ? { stdout: aresListing() }
        : {},
    ...extra,
  });
}

function tizenMachine(listing = sdbListing, extra = {}) {
  return machine({
    tools: ['corepack', 'sdb', 'tizen'],
    config: config({ signing: { tizen: { profile: 'release' } } }),
    dirs: { '/app/targets/tizen/dist': ['index.html', 'demo app.wgt'] },
    exec: (bin, args) => {
      const line = args.join(' ');
      if (line === 'devices') return { stdout: listing };
      if (line.includes('shell 0 debug'))
        return {
          stdout: `... successfully launched pid = 4242 with debug 1 port: 37011\n`,
        };
      return {};
    },
    ...extra,
  });
}

/** A web inspector that records where it was asked to connect. */
function fakeInspector() {
  const seen = [];
  return {
    seen,
    module: {
      async logs(origin, { appId, out, until }) {
        seen.push(['logs', origin, appId]);
        out('log     hello-tv');
        await until;
        return 'stopped';
      },
      async screenshot(origin, { appId }) {
        seen.push(['screenshot', origin, appId]);
        return png;
      },
    },
  };
}

test('sdb devices is read into serial, state, name and kind', () => {
  assert.deepEqual(parseSdbDevices(sdbListing.replaceAll('\n', '\r\n')), [
    {
      serial: '192.0.2.40:26101',
      state: 'device',
      name: 'UE55NU7400',
      emulator: false,
    },
    {
      serial: 'emulator-26101',
      state: 'device',
      name: 'T-samsung-6.5-x86',
      emulator: true,
    },
    {
      serial: '192.0.2.41:26101',
      state: 'offline',
      name: 'QE65Q80T',
      emulator: false,
    },
  ]);
  assert.deepEqual(parseSdbDevices('List of devices attached \n\n'), []);
});

test('a Tizen device is the one named, or the only ready one', () => {
  const devices = parseSdbDevices(sdbListing);
  assert.equal(selectTizenDevice(devices, 'emulator-26101').name, 'T-samsung-6.5-x86');
  assert.equal(selectTizenDevice(devices, 'UE55NU7400').serial, '192.0.2.40:26101');
  assert.throws(
    () => selectTizenDevice(devices),
    /^Error: 2 Tizen devices are connected\. Choose one with --device <serial>/,
  );
  assert.throws(
    () => selectTizenDevice(devices, '192.0.2.41:26101'),
    /is offline, not ready/,
  );
  assert.throws(() => selectTizenDevice([]), /sdb connect <address>/);
  assert.equal(
    selectTizenDevice(devices.filter((d) => d.emulator)).serial,
    'emulator-26101',
  );
});

test('ares-setup-device --listfull is read; the emulator is used only by name', () => {
  assert.deepEqual(parseAresDevices('Some notice\n' + aresListing()), [
    { name: 'emulator', isDefault: true, emulator: true, profile: 'tv' },
    { name: 'tv', isDefault: false, emulator: false, profile: 'tv' },
  ]);
  assert.throws(() => parseAresDevices('ares-setup-device: oops'), /oops/);
  const one = parseAresDevices(aresListing());
  assert.equal(selectWebosDevice(one).name, 'tv');
  assert.equal(selectWebosDevice(one, 'emulator').name, 'emulator');
  assert.throws(() => selectWebosDevice(one, 'den'), /No webOS device is named den/);
  assert.throws(
    () => selectWebosDevice(parseAresDevices(aresListing([]))),
    /^Error: No webOS TV is set up\. .*--device emulator/,
  );
  const two = [
    { name: 'den', default: false },
    { name: 'lounge', default: false },
  ];
  assert.throws(
    () => selectWebosDevice(parseAresDevices(aresListing(two))),
    /2 webOS TVs are set up \(den, lounge\)\. Choose one with --device <name>/,
  );
  two[1].default = true;
  assert.equal(selectWebosDevice(parseAresDevices(aresListing(two))).name, 'lounge');
});

test('the inspector port and address are read from what the tools print', () => {
  assert.equal(
    parseDebugPort('app_id[x] launched pid = 4242 with debug 1 port: 37011\n'),
    37011,
  );
  assert.equal(parseDebugPort('launch failed[-1]'), undefined);
  assert.equal(
    parseInspectorOrigin(
      'Application Debugging - http://localhost:41234/devtools/inspector.html?ws=localhost:41234/devtools/page/1',
    ),
    'http://localhost:41234',
  );
  assert.equal(parseInspectorOrigin('[Info] Set target device : tv'), undefined);
});

test('devices webos and devices tizen print what the vendor tools list, without addresses', async () => {
  const webos = webosMachine();
  assert.equal(await webos.cli('devices', 'webos'), 0);
  assert.deepEqual(webos.out, [
    'webos  emulator  emulator  default',
    'webos  tv        tv',
  ]);
  assert.deepEqual(webos.calls, [
    [process.execPath, aresBin('ares-setup-device'), '--listfull'],
  ]);
  assert.doesNotMatch(webos.text(), /192\.0\.2\.31|prisoner/);

  const tizen = tizenMachine();
  assert.equal(await tizen.cli('devices', 'tizen'), 0);
  assert.deepEqual(tizen.out, [
    'tizen  tv        192.0.2.40:26101  device  UE55NU7400',
    'tizen  emulator  emulator-26101  device  T-samsung-6.5-x86',
    'tizen  tv        192.0.2.41:26101  offline  QE65Q80T',
  ]);
  assert.deepEqual(tizen.calls, [['/usr/bin/sdb', 'devices']]);
});

test('devices without a target lists Tizen and webOS each with its own tool', async () => {
  const m = machine({
    tools: ['corepack', 'sdb'],
    texts: aresInstalled,
    exec: (bin, args) =>
      bin === '/usr/bin/sdb'
        ? { stdout: 'List of devices attached\n' }
        : args[0] === aresBin('ares-setup-device')
          ? { stdout: aresListing() }
          : undefined,
  });
  assert.equal(await m.cli('devices'), 0);
  assert.ok(m.out.includes('tizen  no device connected'), m.out.join('\n'));
  assert.ok(m.out.includes('webos  tv        tv'), m.out.join('\n'));
});

test('missing Tizen Studio tools are one line naming Tizen Studio', async () => {
  const m = machine();
  assert.equal(await m.cli('devices', 'tizen'), 1);
  assert.equal(m.err.length, 1);
  assert.match(
    m.err[0],
    /^Tizen Studio's sdb was not found\. Install Tizen Studio, then add its tools directory to PATH or set TIZEN_STUDIO_HOME/,
  );
  assert.deepEqual(m.calls, []);
  // Tizen Studio's own layout is found through TIZEN_STUDIO_HOME.
  const home = tizenMachine(sdbListing, {
    tools: ['corepack'],
    env: { TIZEN_STUDIO_HOME: '/opt/tizen-studio' },
    files: ['/opt/tizen-studio/tools/sdb'],
  });
  assert.equal(await home.cli('devices', 'tizen'), 0);
  assert.deepEqual(home.calls, [['/opt/tizen-studio/tools/sdb', 'devices']]);
});

test('run webos packages, then installs and launches on the only TV', async () => {
  const m = webosMachine();
  assert.equal(await m.cli('run', 'webos'), 0, m.err.join('\n'));
  assert.deepEqual(
    m.calls.map((call) => (call[0] === 'build' ? call : call.slice(1))),
    [
      [aresBin('ares-setup-device'), '--listfull'],
      ['build', 'webos', { dev: false }],
      [
        aresBin('ares-package'),
        '--no-minify',
        '/app/targets/webos/dist',
        '--outdir',
        '/app/targets/webos/dist-package',
      ],
      [aresBin('ares-install'), '-d', 'tv', ipk],
      [aresBin('ares-launch'), '-d', 'tv', webosApp],
    ],
  );
  assert.equal(
    m.out.at(-1),
    'Installed com.example.demo_1.2.3_all.ipk and started com.example.demo on tv',
  );
  for (const call of m.calls.filter((c) => c[0] !== 'build'))
    assert.equal(call[0], process.execPath);
});

test('run webos --no-build --legacy installs the legacy package on the device named', async () => {
  const legacy = ipk.replace('dist-package', 'dist-legacy-package');
  const m = webosMachine({ files: [legacy] });
  assert.equal(
    await m.cli('run', 'webos', '--no-build', '--legacy', '--device', 'emulator'),
    0,
  );
  assert.deepEqual(m.calls.at(-2).slice(1), [
    aresBin('ares-install'),
    '-d',
    'emulator',
    legacy,
  ]);
  const unbuilt = webosMachine({ files: [] });
  assert.equal(await unbuilt.cli('run', 'webos', '--no-build'), 1);
  assert.match(unbuilt.err[0], /^No package at targets\/webos\/dist-package\//);
});

test('run webos before the first build installs LG CLI first, then chooses the TV', async () => {
  let installed = false;
  const m = machine({
    files: [ipk],
    readFile: (file) =>
      installed ? (aresInstalled[file] ?? '') : '',
    buildProject: (_root, target) => {
      installed = true;
      m.calls.push(['build', target]);
    },
    exec: (bin, args) =>
      args[0] === aresBin('ares-setup-device') ? { stdout: aresListing() } : {},
  });
  assert.equal(await m.cli('run', 'webos'), 0, m.err.join('\n'));
  assert.deepEqual(m.calls[0], ['build', 'webos']);
  // Without a build there is nothing to install it.
  installed = false;
  const later = machine({ files: [ipk] });
  assert.equal(await later.cli('run', 'webos', '--no-build'), 1);
  assert.match(later.err[0], /ares-setup-device is not installed in targets\/webos/);
});

test('run tizen without a signing profile stops before any tool or build', async () => {
  const m = tizenMachine(sdbListing, { config: config() });
  assert.equal(await m.cli('run', 'tizen'), 1);
  assert.equal(m.err.length, 1);
  assert.match(m.err[0], /^run tizen installs a signed \.wgt: set signing\.tizen\.profile/);
  assert.deepEqual(m.calls, []);
});

test('run tizen packages a signed .wgt, then installs and runs it on the device', async () => {
  const m = tizenMachine(sdbListing.replace(/^192\.0\.2\.40.*\n/m, ''));
  assert.equal(await m.cli('run', 'tizen'), 0, m.err.join('\n'));
  assert.deepEqual(m.calls, [
    ['/usr/bin/sdb', 'devices'],
    ['build', 'tizen', { dev: false }],
    [
      '/usr/bin/tizen',
      'package',
      '-t',
      'wgt',
      '-s',
      'release',
      '--',
      '/app/targets/tizen/dist',
    ],
    [
      '/usr/bin/tizen',
      'install',
      '-n',
      'demo app.wgt',
      '-s',
      'emulator-26101',
      '--',
      '/app/targets/tizen/dist',
    ],
    ['/usr/bin/tizen', 'run', '-p', tizenApp, '-s', 'emulator-26101'],
  ]);
  assert.equal(
    m.out.at(-1),
    `Installed demo app.wgt and started ${tizenApp} on emulator-26101`,
  );
});

test('run tizen reports a failure the Tizen CLI prints with exit code 0', async () => {
  const m = tizenMachine(sdbListing, {
    exec: (bin, args) => {
      if (args[0] === 'devices') return { stdout: sdbListing };
      if (args[0] === 'install')
        return {
          stdout:
            'Installing the package...\ninstall failed[118, -12], reason: Check certificate error\nTotal time: 00:00:01.2\n',
        };
      return {};
    },
  });
  assert.equal(
    await m.cli('run', 'tizen', '--no-build', '--device', '192.0.2.40:26101'),
    1,
  );
  assert.deepEqual(m.err, [
    'tizen install failed: install failed[118, -12], reason: Check certificate error',
  ]);
  assert.ok(!m.calls.some((c) => c[1] === 'run'));
});

test('logs webos tunnels with ares-inspect and reads the console at the address it prints', async () => {
  const inspector = fakeInspector();
  let stopped = 0;
  const m = webosMachine({
    tvInspector: inspector.module,
    spawned: (bin, args, options) => {
      options.onLine('[Info] Set target device : tv');
      options.onLine(
        'Application Debugging - http://localhost:41234/devtools/inspector.html?ws=localhost:41234/devtools/page/1',
      );
      return { exited: new Promise(() => {}), stop: () => stopped++ };
    },
  });
  assert.equal(await m.cli('logs', 'webos', '--timeout', '0'), 0, m.err.join('\n'));
  assert.deepEqual(m.calls.at(-1), [
    'spawn',
    process.execPath,
    aresBin('ares-inspect'),
    '-d',
    'tv',
    '-a',
    webosApp,
  ]);
  assert.deepEqual(inspector.seen, [['logs', 'http://localhost:41234', webosApp]]);
  assert.deepEqual(m.out, ['log     hello-tv']);
  assert.equal(stopped, 1);
});

test('logs webos says why when ares-inspect ends without an address', async () => {
  const m = webosMachine({
    tvInspector: fakeInspector().module,
    spawned: (bin, args, options) => {
      options.onLine('ares-inspect ERR! [Tips]: Failed to connect to tv');
      return { exited: Promise.resolve({ status: 255 }), stop() {} };
    },
  });
  assert.equal(await m.cli('logs', 'webos'), 1);
  assert.deepEqual(m.err, [
    "ares-inspect ended before it gave the inspector's address (exit code 255): ares-inspect ERR! [Tips]: Failed to connect to tv",
  ]);
});

test('logs tizen starts the app in debug mode and forwards the emulator port, then removes it', async () => {
  const inspector = fakeInspector();
  const m = tizenMachine(sdbListing, { tvInspector: inspector.module });
  assert.equal(
    await m.cli('logs', 'tizen', '--device', 'emulator-26101', '--timeout', '0'),
    0,
    m.err.join('\n'),
  );
  const serial = ['-s', 'emulator-26101'];
  assert.deepEqual(m.calls, [
    ['/usr/bin/sdb', 'devices'],
    ['/usr/bin/sdb', ...serial, 'shell', '0', 'debug', tizenApp],
    ['/usr/bin/sdb', ...serial, 'forward', '--remove', 'tcp:37011'],
    ['/usr/bin/sdb', ...serial, 'forward', 'tcp:37011', 'tcp:37011'],
    ['/usr/bin/sdb', ...serial, 'forward', '--remove', 'tcp:37011'],
  ]);
  assert.deepEqual(inspector.seen, [['logs', 'http://127.0.0.1:37011', tizenApp]]);
  assert.deepEqual(m.out, ['log     hello-tv']);
});

test('screenshot tizen reaches a networked TV at its own address; Tizen 3.0 gets the retry', async () => {
  const inspector = fakeInspector();
  const written = [];
  let first = true;
  const m = tizenMachine(sdbListing, {
    tvInspector: inspector.module,
    writeFile: (file, data) => written.push([file, data]),
    exec: (bin, args) => {
      if (args[0] === 'devices') return { stdout: sdbListing };
      if (args.includes('debug')) {
        // Tizen 3.0 closes the first call.
        if (first) return (first = false), { status: 1, stderr: 'closed' };
        return { stdout: 'launched with debug 1 port: 7011\n' };
      }
      return {};
    },
  });
  assert.equal(
    await m.cli('screenshot', 'tizen', 'shot.png', '--device', 'UE55NU7400'),
    0,
    m.err.join('\n'),
  );
  assert.deepEqual(m.calls.slice(1), [
    ['/usr/bin/sdb', '-s', '192.0.2.40:26101', 'shell', '0', 'debug', tizenApp],
    ['/usr/bin/sdb', '-s', '192.0.2.40:26101', 'shell', '0', 'debug', tizenApp, '300'],
  ]);
  assert.deepEqual(inspector.seen, [['screenshot', 'http://192.0.2.40:7011', tizenApp]]);
  assert.deepEqual(written, [['/app/shot.png', png]]);
  assert.deepEqual(m.out, ['Wrote /app/shot.png']);
});

test('screenshot webos writes the page the inspector captures; a broken inspector is one line', async () => {
  const inspector = fakeInspector();
  const written = [];
  const tunnel = (bin, args, options) => {
    options.onLine('Application Debugging - http://localhost:41234/devtools/inspector.html');
    return { exited: new Promise(() => {}), stop() {} };
  };
  const m = webosMachine({
    tvInspector: inspector.module,
    spawned: tunnel,
    writeFile: (file, data) => written.push([file, data]),
  });
  assert.equal(await m.cli('screenshot', 'webos', 'a.png'), 0, m.err.join('\n'));
  assert.deepEqual(written, [['/app/a.png', png]]);
  assert.deepEqual(inspector.seen, [['screenshot', 'http://localhost:41234', webosApp]]);

  const refused = webosMachine({
    spawned: tunnel,
    tvInspector: {
      ...inspector.module,
      screenshot: async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      },
    },
  });
  assert.equal(await refused.cli('screenshot', 'webos', 'a.png'), 1);
  assert.deepEqual(refused.err, ["The TV's web inspector: ECONNREFUSED"]);
});

test('vizio and ps4 have run but no device tool: devices, logs and screenshot exit 2', async () => {
  for (const [verb, ...args] of [
    ['devices', 'vizio'],
    ['logs', 'ps4'],
    ['screenshot', 'vizio', 'a.png'],
  ]) {
    const m = machine();
    assert.equal(await m.cli(verb, ...args), 2, verb);
    assert.match(m.err[0], new RegExp(`Targets with ${verb}: .*tizen, webos`));
  }
});
