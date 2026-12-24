// The Roku target's logic that needs no TV: ECP parsers, the app-ui tree,
// the request queue's gaps, the debug shell against a fake server, the ZIP
// writer and the manifest stamp. The app-ui and chanperf fixtures copy the
// shape this TV (Roku OS 16.1.4) answers with.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import {
  bitmapKind,
  debugShell,
  devApp,
  ensureOn,
  frameStats,
  isLabTitle,
  launchParams,
  normaliseTree,
  parseBitmaps,
  parseChanperf,
  parseKeys,
  parseXml,
  queue,
  stampManifest,
  tag,
  zip,
} from '../targets/roku.mjs';
import roku from '../targets/roku.mjs';

const APP_UI = `<?xml version="1.0" encoding="UTF-8" ?>
<app-ui>
	<status>OK</status>
	<topscreen>
		<plugin id="dev" name="[lab] starter" />
		<screen type="SGScreen" focused="true">
			<BaseAppScene children="3" extends="Scene" focused="true" rcid="0" bounds="{0, 0, 1920, 1080}">
				<Poster rcid="0" inheritParentTransform="false" bounds="{0, 0, 1920, 1080}" uri="pkg:/assets/black.png" index="0" />
				<Video children="1" name="videoLayer" rcid="0" visible="false" index="0">
					<VideoBackground rcid="0" bounds="{0, 0, 1920, 1080}" color="#000000ff" index="0" />
				</Video>
				<SolidApp children="5" extends="Group" name="solidApp" rcid="0" bounds="{0, 0, 1920, 1080}" index="0">
					<SolidMotionGroup children="2" extends="Group" name="s3" rcid="0" translation="{32, 32}" scaleRotateCenter="{928, 508}" bounds="{32, 33, 204, 125.95999}" index="0">
						<SolidMotionGroup children="1" extends="Group" name="s4" rcid="0" scaleRotateCenter="{49, 24.48}" bounds="{0, 1, 98, 43}" index="0">
							<Label rcid="0" translation="{0, 1}" bounds="{0, 1, 98, 43}" text="starter &amp; co" color="#f2f6faff" index="0" />
						</SolidMotionGroup>
						<SolidMotionGroup children="1" extends="Group" name="s5" rcid="0" translation="{0, 72.96}" bounds="{0, 72.96, 204, 54}" index="1">
							<Rectangle rcid="0" bounds="{0, 0, 204, 54}" color="#60a5faff" index="0" />
						</SolidMotionGroup>
					</SolidMotionGroup>
					<SolidMotionGroup children="4" extends="Group" name="rail" rcid="0" clippingRect="{0, 0, 220, 220}" translation="{24, 600}" bounds="{-20.49, -40.6, 370, 262.6}" index="1">
						<Rectangle name="art" rcid="0" bounds="{122.2, -40.6, 173.6, 173.6}" index="0" />
						<Label name="initials" rcid="0" bounds="{17.6, 176, 51, 46}" text="NA" index="0" />
						<Rectangle name="hidden" rcid="0" bounds="{300, 0, 50, 50}" index="1" />
						<SolidMotionGroup children="1" extends="Group" name="line" rcid="0" translation="{-22, 154}" rotation="-0.18" scaleRotateCenter="{99, 0.5}" bounds="{-20.490042, 136.28415, 194.98009, 36.4317}" index="0">
							<Rectangle rcid="0" bounds="{0, 0, 198, 1}" color="#ffffff26" index="0" />
						</SolidMotionGroup>
					</SolidMotionGroup>
					<Label name="tooWide" rcid="0" translation="{1800, 500}" bounds="{1800, 500, 200, 40}" text="Long title" index="1" />
					<Group name="scaled" rcid="0" translation="{100, 900}" scale="{2, 2}" bounds="{100, 900, 20, 20}" index="0">
						<Rectangle name="small" rcid="0" bounds="{0, 0, 10, 10}" index="0" />
					</Group>
					<Group name="screenspace" rcid="0" translation="{500, 500}" bounds="{10, 10, 30, 30}" index="1">
						<Poster name="fixed" rcid="0" inheritParentTransform="false" bounds="{10, 10, 30, 30}" index="0" />
						<Label name="empty" rcid="0" text="" index="1" />
					</Group>
				</SolidApp>
			</BaseAppScene>
		</screen>
	</topscreen>
</app-ui>`;

const near = (actual, expected, what) =>
  assert.ok(
    Math.abs(actual - expected) < 0.02,
    `${what}: ${actual} is not ${expected}`,
  );

test('app-ui bounds compose to screen pixels through the parents', () => {
  const tree = normaliseTree(APP_UI, { width: 1920, height: 1080 });
  const node = (id) => tree.nodes.find((n) => n.id === id);
  assert.deepEqual(tree.viewport, { width: 1920, height: 1080 });
  const label = node('s4/Label[0]');
  assert.equal(label.text, 'starter & co');
  assert.deepEqual(
    [label.x, label.y, label.width, label.height, label.parent],
    [32, 33, 98, 43, 's4'],
  );
  const button = node('s5/Rectangle[0]');
  near(button.y, 104.96, 'translation of s3 and s5');
  assert.equal(node('videoLayer/VideoBackground[0]').visible, false);
  assert.equal(node('BaseAppScene').visible, true);
  // scale applies to the children's coordinates, not to the node's bounds.
  assert.deepEqual(
    ['x', 'y', 'width', 'height'].map((k) => node('small')[k]),
    [100, 900, 20, 20],
  );
  // inheritParentTransform="false": screen coordinates.
  assert.deepEqual([node('fixed').x, node('fixed').y], [10, 10]);
  assert.equal(node('empty').visible, false, 'no bounds draws nothing');
  // Rotation about scaleRotateCenter, inside the translated rail.
  const line = node('line/Rectangle[0]');
  near(line.x, 3.51, 'rotated x');
  near(line.y, 736.28, 'rotated y');
  near(line.width, 194.98, 'rotated width');
  assert.equal(node('hidden').visible, false, 'wholly outside its clip');
  assert.equal(node('hidden').clipped, true);
});

test('overflow lists drawn nodes cut by their clip or the screen', () => {
  const tree = normaliseTree(APP_UI, { width: 1920, height: 1080 });
  const byId = Object.fromEntries(tree.overflow.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'art',
    'initials',
    'line/Rectangle[0]',
    'tooWide',
  ]);
  assert.equal(byId.art.clip, 'rail');
  near(byId.art.outside.top, 40.6, 'art top');
  near(byId.art.outside.right, 75.8, 'art right');
  near(byId.initials.outside.bottom, 2, 'initials bottom');
  assert.equal(byId.tooWide.clip, 'viewport');
  assert.equal(byId.tooWide.outside.right, 80);
  assert.equal(
    tree.nodes.find((n) => n.id === 'line').clipped,
    true,
    'a container is clipped too but not listed',
  );
});

test('a 720p UI scales the FHD canvas to its pixels', () => {
  const tree = normaliseTree(APP_UI, { width: 1280, height: 720 });
  const label = tree.nodes.find((n) => n.id === 's4/Label[0]');
  near(label.x, 21.33, '32 * 2/3');
  near(label.width, 65.33, '98 * 2/3');
});

test('ECP answers parse', () => {
  const apps = `<apps>
	<app id="31012" type="appl" version="1.2.3">Some Channel</app>
	<app id="dev" type="appl" version="2.4.1001">Owner&apos;s App</app>
</apps>`;
  assert.deepEqual(devApp(apps), {
    title: "Owner's App",
    version: '2.4.1001',
    lab: false,
  });
  assert.equal(devApp('<apps></apps>'), null);
  assert.equal(
    devApp('<app id="dev" type="appl" version="1.0.1">[lab] starter</app>').lab,
    true,
  );
  assert.equal(tag('<a><fps>0.133343</fps></a>', 'fps'), '0.133343');
  const chanperf = `<chanperf><timestamp>1798142911532</timestamp><plugin>
		<cpu-percent><duration-seconds>1.000000</duration-seconds><user>0.0</user><sys>0.0</sys></cpu-percent>
		<proc-stat><utime>328</utime><stime>39</stime><clk-tck>100</clk-tck></proc-stat>
		<memory><used>42029056</used><res>42029056</res><anon>22794240</anon><swap>0</swap><file>18944000</file><shared>290816</shared><limit>351272960</limit></memory>
		<id>dev</id></plugin><status>OK</status></chanperf>`;
  assert.deepEqual(parseChanperf(chanperf), {
    cpuTicks: 367,
    clockTicks: 100,
    memory: {
      used: 42029056,
      anon: 22794240,
      file: 18944000,
      shared: 290816,
      limit: 351272960,
    },
  });
  assert.equal(
    parseChanperf(
      '<chanperf><status>FAILED</status><error>Channel not running: active UI</error></chanperf>',
    ),
    null,
  );
  const xml = parseXml('<a x="1"><b y=\'2\'/>t&lt;x</a>');
  assert.deepEqual(xml.children[0].children[0].attrs, { y: '2' });
  assert.equal(xml.children[0].text, 't<x');
});

test('r2d2_bitmaps output parses per graphics instance', () => {
  const text = [
    'RoGraphics instance 0xbe3d5078',
    'address    width height bpp     size   buf sz  tex  fbo name',
    '0xbe3666c0  4096     51   1   229376        0    3    0 Font: Roku UI:Regular 0x68 SDF 40',
    '0x070f35f8  1920   1080   3  8355840        0    2    0 /nvram/themes/visual/X/FHD/BackgroundBitmap.jpg',
    '0x070174f8   525    735   3  1601536        0   10    0 https://images.sr.roku.com/a/magic/525x0',
    '0x073cd6c0     8      8   4     4096        0    9    0 /tmp/plugin/ABC/pkg:/assets/black.png',
    '0x0700e0f8  4096     69   1   294912        0   27    0 56',
    'System memory used 0',
    'Available texture memory 51175424 used 32710656 max 83886080',
    'RoGraphics instance 0xbe689598',
    'Available texture memory 83886080 used 0 max 83886080',
  ].join('\n');
  const [main, spare] = parseBitmaps(text);
  assert.equal(main.used, 32710656);
  assert.equal(main.bitmaps.length, 5);
  assert.deepEqual(main.bitmaps[3], {
    width: 8,
    height: 8,
    bytes: 4096,
    name: '/tmp/plugin/ABC/pkg:/assets/black.png',
  });
  assert.equal(spare.bitmaps.length, 0);
  assert.deepEqual(
    main.bitmaps.map((b) => bitmapKind(b.name)),
    ['system', 'system', 'rokuCdn', 'packages', 'fontGlyphs'],
  );
});

test('the debug shell drops its banner and answers each command', async (t) => {
  const seen = [];
  const server = net.createServer((socket) => {
    socket.write('SERIAL123 (10.1.2.3 - 16.1.4.1213)\r\n>');
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\r\n')) !== -1) {
        const command = pending.slice(0, end);
        pending = pending.slice(end + 2);
        seen.push(command);
        socket.write(`${command} line one\r\n`);
        setTimeout(() => socket.write(`${command} line two\r\n>`), 50);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const outputs = await debugShell('127.0.0.1', ['free', 'chanperf'], {
    port: server.address().port,
  });
  assert.deepEqual(seen, ['free', 'chanperf']);
  assert.equal(outputs.length, 2);
  assert.match(outputs[0], /^free line one\r?\nfree line two$/);
  assert.ok(!outputs.join('').includes('SERIAL123'));
});

test('the request queue runs one request at a time with per-kind gaps', async () => {
  const run = queue();
  const log = [];
  let busy = 0;
  const task = (name) => async () => {
    busy++;
    assert.equal(busy, 1, 'never two at once');
    log.push([name, Date.now()]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    busy--;
  };
  await Promise.all([
    run('app-ui', task('a1')),
    run('ecp', task('e1')),
    run('app-ui', task('a2')),
    run('screenshot', task('s1')),
    run('screenshot', task('s2')),
  ]);
  const at = Object.fromEntries(log);
  assert.deepEqual(
    log.map(([name]) => name),
    ['a1', 'e1', 'a2', 's1', 's2'],
  );
  assert.ok(at.a2 - at.a1 >= 200 + 20 - 5, 'app-ui 200 ms after the last');
  assert.ok(at.s2 - at.s1 >= 500 + 20 - 5, 'screenshots 500 ms apart');
  assert.ok(at.e1 - at.a1 < 100, 'other requests are not held back');
});

test('key scripts', () => {
  assert.deepEqual(
    parseKeys(['down', 'Select,wait:300', 'keydown:Right keyup:right']),
    [
      { kind: 'press', key: 'Down' },
      { kind: 'press', key: 'Select' },
      { kind: 'wait', ms: 300 },
      { kind: 'keydown', key: 'Right' },
      { kind: 'keyup', key: 'Right' },
    ],
  );
  assert.throws(
    () => parseKeys(['PowerOff']),
    (e) => e.exitCode === 2,
  );
  assert.throws(
    () => parseKeys(['wait:soon']),
    (e) => e.exitCode === 2,
  );
});

test('lab builds are stamped in the manifest title', () => {
  const manifest =
    'title=starter\nmajor_version=1\nminor_version=0\nbuild_version=00001\nui_resolutions=fhd\n';
  const stamped = stampManifest(manifest, 'agent 2026-12-24T00:00:00Z abc1234');
  assert.equal(stamped.title, '[lab] starter');
  assert.equal(stamped.version, '1.0.1');
  assert.match(stamped.text, /^title=\[lab\] starter$/m);
  assert.match(
    stamped.text,
    /^smp_lab_build=agent 2026-12-24T00:00:00Z abc1234\n$/m,
  );
  assert.ok(isLabTitle(stamped.title));
  const again = stampManifest(stamped.text, 'second');
  assert.equal(again.title, '[lab] starter', 'stamping twice keeps one mark');
  assert.equal(again.text.match(/smp_lab_build=/g).length, 1);
});

test('the ZIP writer produces entries that inflate back', () => {
  const entries = [
    { name: 'manifest', data: Buffer.from('title=x\n') },
    {
      name: 'source/Main.brs',
      data: Buffer.from('sub Main()\nend sub\n'.repeat(50)),
    },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ];
  const archive = zip(entries);
  const found = [];
  let at = 0;
  while (archive.readUInt32LE(at) === 0x04034b50) {
    const packed = archive.readUInt32LE(at + 18);
    const nameLength = archive.readUInt16LE(at + 26);
    const name = archive.toString('utf8', at + 30, at + 30 + nameLength);
    const start = at + 30 + nameLength;
    found.push({
      name,
      data: inflateRawSync(archive.subarray(start, start + packed)),
    });
    at = start + packed;
  }
  assert.deepEqual(
    found.map((e) => e.name),
    entries.map((e) => e.name),
  );
  for (const [i, entry] of found.entries())
    assert.ok(entry.data.equals(entries[i].data), entry.name);
  const end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end), 0x06054b50);
  assert.equal(archive.readUInt16LE(end + 10), 3);
});

test('frame statistics from render and swapBuffers slices', () => {
  const rows = [];
  const ms = 1e6;
  for (let i = 0; i < 10; i++) {
    const ts = 1000 * ms + i * (1000 / 60) * ms;
    const render = i === 5 ? 30 : 5;
    rows.push({ ts, dur: render * ms, name: 'render' });
    rows.push({
      ts: ts + render * ms,
      dur: (1000 / 60 - 5) * ms,
      name: 'swapBuffers',
    });
  }
  // A startup frame before the window and one after it, which must not count.
  rows.unshift(
    { ts: 0, dur: 90 * ms, name: 'render' },
    { ts: 90 * ms, dur: 5 * ms, name: 'swapBuffers' },
  );
  rows.push(
    { ts: 1600 * ms, dur: 90 * ms, name: 'render' },
    { ts: 1690 * ms, dur: 5 * ms, name: 'swapBuffers' },
  );
  const stats = frameStats(rows, 900 * ms, 500);
  assert.equal(stats.frames, 10);
  assert.equal(stats.missedFrames, 2, 'the 41.7 ms frame missed two vsyncs');
  assert.equal(stats.frameTimeMs.p50, 16.67);
  assert.equal(stats.frameTimeMs.max, 41.67);
  assert.equal(stats.fps, 20);
});

/** A Roku whose ECP answers only device-info, and a ctx with in-memory state. */
function fakeTv(mode) {
  const pressed = [];
  const logged = [];
  let saved = {};
  const roku = {
    ecp: async (route) => {
      assert.equal(route, 'query/device-info');
      return `<device-info><power-mode>${mode}</power-mode></device-info>`;
    },
    call: async (_category, what) => {
      pressed.push(what);
      if (what === 'PowerOn') mode = 'PowerOn';
    },
  };
  const ctx = {
    log: (message) => logged.push(message),
    state: { read: () => ({ ...saved }), write: (value) => (saved = value) },
  };
  return { roku, ctx, pressed, logged, state: () => saved };
}

test('waking verbs power a TV in standby on and record it for down', async () => {
  const tv = fakeTv('Ready');
  const woke = await ensureOn(tv.ctx, tv.roku);
  assert.deepEqual(tv.pressed, ['PowerOn']);
  assert.equal(woke.poweredOn, true);
  assert.equal(woke.was, 'Ready');
  assert.equal(tv.state().standbyBeforeUp, 'Ready');
  assert.match(tv.logged[0], /standby \(Ready\)/);
  const again = await ensureOn(tv.ctx, tv.roku);
  assert.equal(again.poweredOn, false);
  assert.deepEqual(tv.pressed, ['PowerOn'], 'no second PowerOn');

  // A TV the lab already woke keeps the first record.
  const later = fakeTv('DisplayOff');
  later.ctx.state.write({ standbyBeforeUp: 'Ready', ownerApp: { title: 'x' } });
  await ensureOn(later.ctx, later.roku);
  assert.deepEqual(later.state(), {
    standbyBeforeUp: 'Ready',
    ownerApp: { title: 'x' },
  });

  const on = fakeTv('PowerOn');
  assert.equal((await ensureOn(on.ctx, on.roku)).poweredOn, false);
  assert.deepEqual(on.pressed, []);
  assert.deepEqual(on.state(), {}, 'nothing recorded for a TV that was on');
});

test('launch parameters', () => {
  assert.deepEqual(launchParams(['contentId=a=b', 'mediaType=movie']), {
    contentId: 'a=b',
    mediaType: 'movie',
  });
  assert.deepEqual(launchParams(), {});
  for (const bad of ['bad', '=x'])
    assert.throws(
      () => launchParams([bad]),
      (e) => e.exitCode === 2,
    );
});

test('perf relaunches the app it left when Perfetto is refused, then samples ECP', async (t) => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'lab-roku-perf-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  let front = 'dev';
  let clock = 1_000_000;
  const calls = [];
  const fake = {
    device: { ip: '127.0.0.1' },
    info: '<device-info></device-info>',
    ecp: async (route, { method = 'GET' } = {}) => {
      calls.push(`${method} ${route}`);
      if (route === 'query/device-info')
        return '<device-info><power-mode>PowerOn</power-mode></device-info>';
      if (route === 'query/active-app')
        return front === 'dev'
          ? '<active-app><app id="dev">[lab] app</app></active-app>'
          : '<active-app><app>Roku</app></active-app>';
      if (route === 'perfetto/enable/dev') throw new Error('HTTP 403');
      if (route === 'query/app-ui')
        return front === 'dev'
          ? '<app-ui><status>OK</status></app-ui>'
          : '<app-ui><status>FAILED</status></app-ui>';
      if (route === 'query/graphics-frame-rate') {
        clock += 250;
        return `<r><fps>0</fps><timestamp>${clock}</timestamp></r>`;
      }
      if (route === 'query/chanperf')
        return '<r><status>OK</status><utime>1</utime><stime>1</stime><clk-tck>100</clk-tck></r>';
      if (route === 'query/sgrendezvous')
        return '<r><tracking-enabled>true</tracking-enabled><count>0</count></r>';
      throw new Error(`unexpected ECP ${route}`);
    },
    call: async (_category, what) => {
      calls.push(what);
      if (what === 'Home') front = 'home';
      if (what === 'Launch') front = 'dev';
    },
  };
  let saved = {};
  const ctx = {
    roku: fake,
    scratch,
    traceProcessor: { path: '/nonexistent', version: 'fake' },
    log: () => {},
    state: { read: () => ({ ...saved }), write: (value) => (saved = value) },
  };
  const result = await roku.verbs.perf.run(ctx, ['--seconds', '1']);
  assert.match(result.source, /^ecp graphics-frame-rate/);
  assert.match(result.note, /Perfetto enable refused .*relaunched the app/);
  assert.ok(
    calls.indexOf('Launch') > calls.indexOf('POST perfetto/enable/dev'),
    'relaunched after the refusal',
  );
  assert.equal(front, 'dev');
  // Asking only for Perfetto still fails, with the app back in front.
  front = 'dev';
  await assert.rejects(
    roku.verbs.perf.run(ctx, ['--seconds', '1', '--source', 'perfetto']),
    /Perfetto enable refused/,
  );
  assert.equal(front, 'dev');
});
