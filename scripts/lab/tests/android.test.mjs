// The Android lab module's logic that needs no device: parsers of adb and
// dumpsys output (fixtures trimmed from API 36 emulator dumps), frame
// statistics, the overflow check and the target modules' shape.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  adbDevice,
  bufferLayers,
  cutoutOf,
  findOverflow,
  focusedPackage,
  frameStats,
  idlePass,
  inputStep,
  inputText,
  isBlank,
  keycode,
  latencyPresents,
  layerName,
  nestVirtualNodes,
  ownBuildScript,
  parseAmStart,
  parseBadging,
  parseHierarchy,
  parseMeminfo,
  parseScript,
  parseSwitches,
  parseWindow,
  patchIni,
  percentile,
  perfettoConfig,
  PROFILES,
  sdkTools,
  semanticParents,
  wakeups,
  withPackageId,
} from '../lib/android.mjs';
import { pngSize } from '../lib/png.mjs';
import phone from '../targets/phone.mjs';
import tv from '../targets/tv.mjs';

const WINDOW = `  mCurrentFocus=Window{f613fa7 u0 dev.solidapp.sona/com.tns.NativeScriptActivity}
    init=1080x2400 420dpi mMinSizeOfResizeableTaskDp=220 cur=1080x2400 app=1080x2400 rng=1080x1080-2400x2400
  overrideConfig={1.0 420dpi nrml long port winConfig={ mDisplayRotation=ROTATION_0 mWindowingMode=fullscreen mRotation=ROTATION_0} as.4 s.65}
    mRotation=0 mDeferredRotationPauseCount=0
  WindowInsetsStateController
    InsetsState
      mDisplayFrame=Rect(0, 0 - 1080, 2400)
      mDisplayCutout=DisplayCutout{insets=Rect(0, 136 - 0, 0) waterfall=Insets{left=0, top=0, right=0, bottom=0} boundingRect={Bounds=[Rect(0, 0 - 0, 0), Rect(480, 0 - 625, 136), Rect(0, 0 - 0, 0), Rect(0, 0 - 0, 0)]} cutoutPathParserInfo={CutoutPathParserInfo{displayWidth=1080 displayHeight=2400 cutoutSpec={M 506,68 a 34,34 0 1 0 68,0 34,34 0 1 0 -68,0 Z @left} rotation={0}}} sideOverrides={}}
        InsetsSource id=d0be0001 type=navigationBars frame=[0,2337][1080,2400] visible=true flags=SUPPRESS_SCRIM|ANIMATE_RESIZING sideHint=BOTTOM boundingRects=null
        InsetsSource id=d0be0004 type=systemGestures frame=[0,0][78,2400] visible=true flags= sideHint=LEFT boundingRects=null
        InsetsSource id=d0be0024 type=systemGestures frame=[1002,0][1080,2400] visible=true flags= sideHint=RIGHT boundingRects=null
        InsetsSource id=faaa0000 type=statusBars frame=[0,0][1080,136] visible=true flags= sideHint=TOP boundingRects=null
        InsetsSource id=3 type=ime frame=[0,1517][1080,2400] visible=true flags= sideHint=BOTTOM boundingRects=null
    Control map:
        mSource=InsetsSource id=faaa0000 type=statusBars frame=[0,0][1080,999] visible=true flags= sideHint=TOP boundingRects=null
`;

test('parseWindow reads the display, each inset type and the safe area', () => {
  const window = parseWindow(WINDOW);
  assert.deepEqual(window.viewport, { width: 1080, height: 2400 });
  assert.equal(window.rotation, 0);
  assert.deepEqual(window.insets.statusBars, {
    top: 136,
    right: 0,
    bottom: 0,
    left: 0,
  });
  assert.deepEqual(window.insets.navigationBars.bottom, 63);
  assert.deepEqual(window.insets.systemGestures, {
    top: 0,
    right: 78,
    bottom: 0,
    left: 78,
  });
  assert.deepEqual(window.insets.displayCutout, {
    top: 136,
    right: 0,
    bottom: 0,
    left: 0,
  });
  assert.match(window.cutoutSpec, /^M 506,68/);
  // The keyboard is not part of the safe area; the control map is ignored.
  assert.deepEqual(window.safeArea, {
    top: 136,
    right: 0,
    bottom: 63,
    left: 0,
  });
  assert.deepEqual(window.ime, { visible: true, height: 883 });
});

test('parseWindow derives the side from the frame when there is no hint', () => {
  const dump = `cur=2400x1080\nWindowInsetsStateController
  InsetsSource id=1 type=navigationBars frame=[2274,0][2400,1080] visible=true flags=
  InsetsSource id=2 type=statusBars frame=[0,0][2400,74] visible=false flags=
Control map:`;
  const window = parseWindow(dump);
  assert.equal(window.insets.navigationBars.right, 126);
  assert.equal(window.insets.statusBars.top, 0);
  assert.deepEqual(window.safeArea, { top: 0, right: 126, bottom: 0, left: 0 });
});

test('focusedPackage names the app in front', () => {
  assert.equal(focusedPackage(WINDOW), 'dev.solidapp.sona');
  assert.equal(focusedPackage('nothing'), undefined);
});

// The gallery's dump: a TextureView, the semantics host view and its flat
// virtual children (a row, then its cards).
const HIERARCHY = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.solidapp.sona" content-desc="" focused="false" bounds="[0,0][1080,2400]">
<node index="0" text="" resource-id="" class="android.view.TextureView" package="dev.solidapp.sona" content-desc="" bounds="[0,0][1080,2400]" />
<node index="1" text="" resource-id="" class="android.view.View" package="dev.solidapp.sona" content-desc="" bounds="[0,0][1080,2400]">
<node index="0" text="" class="android.widget.ListView" package="dev.solidapp.sona" content-desc="" bounds="[63,1357][1080,1809]" />
<node index="1" text="" class="android.widget.Button" package="dev.solidapp.sona" content-desc="Night Arithmetic" focused="true" bounds="[63,1357][426,1809]" />
<node index="2" text="" class="android.widget.Button" package="dev.solidapp.sona" content-desc="Paper &amp; Sun" bounds="[467,1357][830,1850]" />
<node index="3" text="" class="android.widget.Button" package="dev.solidapp.sona" content-desc="Library" bounds="[0,2153][217,2301]" />
</node>
</node>
</hierarchy>`;

test('parseHierarchy keeps the XML nesting, text and boxes', () => {
  const nodes = parseHierarchy(HIERARCHY);
  assert.equal(nodes.length, 7);
  assert.equal(nodes[1].parent, 0);
  assert.equal(nodes[3].parent, 2);
  assert.equal(nodes[5].text, 'Paper & Sun');
  assert.equal(nodes[4].focused, true);
  assert.deepEqual(
    [nodes[4].x, nodes[4].y, nodes[4].width, nodes[4].height],
    [63, 1357, 363, 452],
  );
});

test('nestVirtualNodes puts virtual nodes in the earlier container holding them', () => {
  const nodes = nestVirtualNodes(parseHierarchy(HIERARCHY));
  assert.equal(nodes[4].parent, 3);
  assert.equal(nodes[4].parentFrom, 'inferred');
  assert.equal(nodes[5].parent, 3);
  // The tab bar button is outside the row: it stays on the host view.
  assert.equal(nodes[6].parent, 2);
  assert.equal(nodes[6].parentFrom, undefined);
});

test('semanticParents takes the parent a host names over inference', () => {
  // The same page from a host that names its virtual nodes: the tab bar
  // button's centre lies inside the row's box, but its semantic parent is
  // the tab list, which inference would never pick.
  const node = (id, resourceId, x, y, width, height) => ({
    id,
    type: 'android.widget.Button',
    resourceId,
    x,
    y,
    width,
    height,
    visible: true,
    clipped: false,
    parent: 0,
  });
  const nodes = [
    { ...node(0, undefined, 0, 0, 1080, 2400), parent: undefined },
    { ...node(1, 'smp:id/semantics-1', 63, 1357, 1017, 452) },
    { ...node(2, 'smp:id/semantics-2', 0, 2153, 1080, 148) },
    node(3, 'smp:id/semantics-3-in-1', 63, 1357, 363, 452),
    node(4, 'smp:id/semantics-4-in-2', 63, 1700, 217, 148),
    node(5, 'smp:id/semantics-5-in-9', 300, 300, 10, 10),
  ];
  for (const n of nodes.slice(1, 3)) n.type = 'android.widget.ListView';
  assert.equal(semanticParents(nodes), 5);
  nestVirtualNodes(nodes);
  assert.deepEqual(
    nodes.map((n) => [n.parent, n.parentFrom]),
    [
      [undefined, undefined],
      [0, undefined],
      [0, undefined],
      [1, 'semantics'],
      [2, 'semantics'],
      // A parent uiautomator did not list: the node stays on the host view.
      [0, undefined],
    ],
  );
  assert.equal(nodes[3].semanticsId, 3);
  assert.equal(nodes[3].resourceId, undefined);
  assert.equal(semanticParents(parseHierarchy(HIERARCHY)), 0);
});

test('findOverflow lists a card that leaves its row, and marks it clipped', () => {
  const nodes = nestVirtualNodes(parseHierarchy(HIERARCHY));
  const overflow = findOverflow(nodes, { width: 1080, height: 2400 });
  assert.deepEqual(overflow, [
    {
      id: 5,
      type: 'android.widget.Button',
      text: 'Paper & Sun',
      box: [467, 1357, 363, 493],
      parent: 3,
      beyondParent: { bottom: 41 },
    },
  ]);
  assert.equal(nodes[5].clipped, true);
  assert.equal(nodes[4].clipped, false);
});

test('nestVirtualNodes keeps overlapping rows and a floating bar apart', () => {
  // Trimmed from the gallery's top page: row 2 starts 35 px above row 1's
  // bottom, and the tab bar lies over row 2's last 73 px.
  const box = (id, type, x, y, width, height) => ({
    id,
    type,
    x,
    y,
    width,
    height,
    visible: true,
    clipped: false,
    parent: 0,
  });
  const list = 'android.widget.ListView';
  const button = 'android.widget.Button';
  const nodes = nestVirtualNodes([
    { ...box(0, 'android.view.View', 0, 0, 1080, 2400), parent: undefined },
    box(1, list, 63, 1357, 1017, 452),
    box(2, button, 63, 1357, 363, 452),
    box(3, list, 63, 1774, 1017, 452),
    box(4, button, 63, 1774, 363, 452),
    box(5, button, 0, 2153, 217, 148),
    box(6, button, 216, 2153, 217, 148),
  ]);
  assert.deepEqual(
    nodes.map((node) => node.parent),
    [undefined, 0, 1, 0, 3, 0, 0],
  );
  assert.deepEqual(findOverflow(nodes, { width: 1080, height: 2400 }), []);
});

test('findOverflow reports a box beyond the viewport', () => {
  const nodes = [
    { id: 0, type: 'v', x: -10, y: 0, width: 50, height: 50, visible: true },
  ];
  assert.deepEqual(findOverflow(nodes, { width: 100, height: 100 })[0], {
    id: 0,
    type: 'v',
    box: [-10, 0, 50, 50],
    beyondViewport: { left: 10 },
  });
});

test('frameStats counts motion intervals and the refreshes they lost', () => {
  const ms = 1e6;
  // 60 Hz frames, one late by a refresh, a rest, then three more frames.
  const times = [0, 16.7, 33.3, 66.7, 83.3, 1000, 1016.7, 1033.3].map(
    (t) => t * ms,
  );
  const stats = frameStats(times, 2);
  assert.equal(stats.frames, 8);
  assert.equal(stats.fps, 4);
  assert.equal(stats.motionFrames, 6);
  assert.equal(stats.missedFrames, 1);
  assert.equal(stats.contentFps, 60);
  assert.equal(stats.missedContentFrames, 1);
  assert.equal(stats.frameTimeMs.max, 33.4);
  assert.equal(stats.frameTimeMs.p50, 16.6);
  // 30 fps content (a launcher's video) misses a refresh every frame but
  // none of its own frames; one frame late by its own cadence is one missed.
  const video = [0, 33.3, 66.7, 100, 133.3, 200, 233.3].map((t) => t * ms);
  const thirty = frameStats(video, 1);
  assert.equal(thirty.missedFrames, 8);
  assert.equal(thirty.contentFps, 30);
  assert.equal(thirty.missedContentFrames, 1);
  const idle = frameStats([], 10);
  assert.deepEqual(idle.frameTimeMs, {
    p50: null,
    p90: null,
    p99: null,
    max: null,
  });
  assert.equal(idle.missedFrames, 0);
  assert.equal(idle.contentFps, null);
  assert.equal(idle.missedContentFrames, 0);
});

test('percentile is nearest-rank', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  assert.equal(percentile([1, 2, 3, 4], 0.99), 4);
  assert.equal(percentile([], 0.5), null);
});

test('bufferLayers finds the app window and SurfaceView layers (API 36 list)', () => {
  const list = `RequestedLayerState{95de32d ActivityRecordInputSink dev.solidapp.sona/com.tns.NativeScriptActivity#1150 parentId=1141 z=-2147483648}
RequestedLayerState{7692704 dev.solidapp.sona/com.tns.NativeScriptActivity#1151 parentId=1141}
RequestedLayerState{ActivityRecord{167747682 u0 dev.solidapp.sona/com.tns.NativeScriptActivity#1141 parentId=1140}
RequestedLayerState{8f872 SurfaceView[dev.solidapp.sona/com.tns.NativeScriptActivity](BLAST)#86 parentId=85}
RequestedLayerState{Bounds for - com.google.android.tvlauncher/com.google.android.tvlauncher.MainActivity#73 parentId=69}`;
  assert.deepEqual(bufferLayers(list, 'dev.solidapp.sona'), [
    '7692704 dev.solidapp.sona/com.tns.NativeScriptActivity#1151',
    '8f872 SurfaceView[dev.solidapp.sona/com.tns.NativeScriptActivity](BLAST)#86',
  ]);
  assert.equal(
    layerName(
      '8f872 SurfaceView[dev.solidapp.sona/com.tns.NativeScriptActivity](BLAST)#86',
    ),
    'SurfaceView[dev.solidapp.sona/com.tns.NativeScriptActivity](BLAST)',
  );
});

test('latencyPresents keeps the presented frames', () => {
  const text = `16666666
0\t0\t0
427674512714\t427691562660\t427674568127
427707409760\t9223372036854775807\t427723180209
427741010382\t427757399103\t427756525817
`;
  assert.deepEqual(latencyPresents(text), [427691562660, 427757399103]);
});

test('parseSwitches and wakeups rank the threads that woke', () => {
  const before = parseSwitches(
    '3744|v.solidapp.sona|voluntary_ctxt_switches:\t4420|nonvoluntary_ctxt_switches:\t2249|\n3748|HeapTaskDaemon|voluntary_ctxt_switches:\t15|nonvoluntary_ctxt_switches:\t3|\n',
  );
  assert.deepEqual(before['3744'], { name: 'v.solidapp.sona', switches: 6669 });
  const after = parseSwitches(
    '3744|v.solidapp.sona|voluntary_ctxt_switches:\t5020|nonvoluntary_ctxt_switches:\t2249|\n3748|HeapTaskDaemon|voluntary_ctxt_switches:\t15|nonvoluntary_ctxt_switches:\t3|\n3800|new|voluntary_ctxt_switches:\t2|nonvoluntary_ctxt_switches:\t0|\n',
  );
  assert.deepEqual(wakeups(before, after), [
    { tid: 3744, name: 'v.solidapp.sona', wakeups: 600 },
    { tid: 3800, name: 'new', wakeups: 2 },
  ]);
});

test('parseMeminfo reads the App Summary in bytes', () => {
  const text = `** MEMINFO in pid 5201 [dev.solidapp.sona] **
                   Pss  Private  Private  SwapPss      Rss     Heap     Heap     Heap
                 Total    Dirty    Clean    Dirty    Total     Size    Alloc     Free
                ------   ------   ------   ------   ------   ------   ------   ------
  Native Heap    33845    33808        0        6    36960    54564    42930     7427
      Unknown    33483    33480        0        0    34080
        TOTAL   118279    73436    40200       35   244156    60696    45996    10493

 App Summary
                       Pss(KB)                        Rss(KB)
                        ------                         ------
           Java Heap:     3008                          40000
         Native Heap:    33808                          36960
                Code:    41448                         128416
            Graphics:        0                              0
             Unknown:                                   38180

           TOTAL PSS:   118279            TOTAL RSS:   244156       TOTAL SWAP PSS:       35
`;
  assert.deepEqual(parseMeminfo(text), {
    totalBytes: 118279 * 1024,
    rssBytes: 244156 * 1024,
    javaHeapBytes: 3008 * 1024,
    nativeHeapBytes: 33808 * 1024,
    graphicsBytes: 0,
    codeBytes: 41448 * 1024,
    // The summary's Unknown has no Pss: the table's Pss Total, not an Rss.
    unknownBytes: 33483 * 1024,
    // No GL rows (host GPU): unknown, not 0.
    textureBytes: undefined,
  });
  // GL memory lives on the host GPU; with SwiftShader it is in the table.
  assert.equal(
    parseMeminfo(`    GL mtrack     2048     2048        0        0     2048
   EGL mtrack     1024     1024        0        0     1024
 TOTAL PSS:   1`).textureBytes,
    3072 * 1024,
  );
  assert.throws(() => parseMeminfo('No process found for: x'), /App Summary/);
});

test('keycode maps friendly names, passes KEYCODE_* and rejects the rest', () => {
  assert.equal(keycode('Down'), 'KEYCODE_DPAD_DOWN');
  assert.equal(keycode('select'), 'KEYCODE_DPAD_CENTER');
  assert.equal(keycode('MENU'), 'KEYCODE_MENU');
  assert.equal(keycode('KEYCODE_MEDIA_PLAY'), 'KEYCODE_MEDIA_PLAY');
  assert.equal(keycode('66'), '66');
  assert.throws(
    () => keycode('Jump'),
    (error) => error.exitCode === 2,
  );
});

test('inputText quotes for the device shell and encodes spaces', () => {
  assert.equal(inputText("it's a b"), `'it'\\''s%sa%sb'`);
  assert.equal(inputText('a;rm -rf'), `'a;rm%s-rf'`);
});

test('inputStep turns commands into device commands and rejects bad ones', () => {
  assert.deepEqual(inputStep(['key', 'Down', 'select']), {
    shell: 'input keyevent KEYCODE_DPAD_DOWN KEYCODE_DPAD_CENTER',
  });
  assert.deepEqual(inputStep(['swipe', '1', '2', '3', '4', '100']), {
    shell: 'input swipe 1 2 3 4 100',
  });
  assert.deepEqual(inputStep(['sleep', '400']), { sleep: 400 });
  for (const words of [
    ['jump'],
    ['key', 'Jump'],
    ['tap', '1'],
    ['tap', '1', 'x'],
    ['sleep'],
    ['text'],
  ])
    assert.throws(
      () => inputStep(words),
      (error) => error.exitCode === 2,
      words.join(' '),
    );
});

test('parseScript splits commands and drops comments', () => {
  assert.deepEqual(
    parseScript('key Down Down; sleep 500\n# rest\nswipe 1 2 3 4 100'),
    [
      ['key', 'Down', 'Down'],
      ['sleep', '500'],
      ['swipe', '1', '2', '3', '4', '100'],
    ],
  );
});

test('pngSize reads IHDR; isBlank reads a raw capture', () => {
  const png = Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47, 0);
  png.write('IHDR', 12, 'latin1');
  png.writeUInt32BE(1920, 16);
  png.writeUInt32BE(1080, 20);
  assert.deepEqual(pngSize(png), { width: 1920, height: 1080 });
  assert.throws(
    () => pngSize(Buffer.from('GIF89a, not a PNG at all')),
    /Not a PNG/,
  );
  // lib/png.mjs is the lab's one PNG reader: android.mjs has none of its own.
  assert.equal(typeof pngSize, 'function');
  const raw = Buffer.alloc(16 + 4 * 4 * 4);
  raw.writeUInt32LE(4, 0);
  raw.writeUInt32LE(4, 4);
  raw.writeUInt32LE(1, 8);
  assert.equal(isBlank(raw), true);
  raw[16 + 5 * 4] = 200;
  assert.equal(isBlank(raw), false);
});

test('parseBadging and parseAmStart read the tools output', () => {
  assert.deepEqual(
    parseBadging(
      "package: name='dev.solidapp.sona' versionCode='1' versionName='1.0.0'\nleanback-launchable-activity: name='com.tns.NativeScriptActivity'  label='' icon=''\n",
    ),
    {
      package: 'dev.solidapp.sona',
      versionName: '1.0.0',
      activity: 'com.tns.NativeScriptActivity',
    },
  );
  const started = parseAmStart(
    'Starting: Intent { cmp=dev.solidapp.sona/com.tns.NativeScriptActivity }\nStatus: ok\nLaunchState: COLD\nActivity: dev.solidapp.sona/com.tns.NativeScriptActivity\nTotalTime: 588\nWaitTime: 590\nComplete\n',
  );
  assert.equal(started.status, 'ok');
  assert.equal(started.launchState, 'COLD');
  assert.equal(started.totalTimeMs, 588);
  assert.match(
    parseAmStart('Error: Activity not started, unable to resolve Intent').error,
    /unable to resolve/,
  );
});

test('patchIni replaces and appends AVD settings', () => {
  assert.equal(
    patchIni('hw.keyboard=yes\nhw.ramSize=2G\n', {
      'hw.keyboard': 'no',
      'hw.dPad': 'yes',
    }),
    'hw.keyboard=no\nhw.ramSize=2G\nhw.dPad=yes\n',
  );
});

test('cutoutOf tells the device cutout from an emulated shape', () => {
  const list = (lines) => lines.join('\n');
  const device = '[x] com.android.internal.emulation.pixel_7';
  const tall = '[x] com.android.internal.display.cutout.emulation.tall';
  assert.equal(cutoutOf(list([device]), PROFILES.phone), 'device');
  assert.equal(cutoutOf(list([tall]), PROFILES.phone), 'tall');
  assert.equal(cutoutOf(list(['[ ] x']), PROFILES.phone), 'none');
  assert.equal(cutoutOf(list([device, tall]), PROFILES.phone), 'device+tall');
});

test('perfettoConfig refuses a package that could break the config', () => {
  assert.match(perfettoConfig('dev.solidapp.sona', 2), /duration_ms: 2000/);
  assert.throws(
    () => perfettoConfig('a" } evil', 2),
    (error) => error.exitCode === 2,
  );
});

test('adbDevice drives only the lab emulators', () => {
  const tools = sdkTools({ env: {} });
  assert.throws(
    () => adbDevice(tools, 'a-physical-device'),
    (error) => error.exitCode === 2,
  );
  assert.throws(() => adbDevice(tools, 'emulator-5554'), /only its emulators/);
  assert.equal(adbDevice(tools, 'emulator-5600').serial, 'emulator-5600');
});

test('sdkTools keeps the device file out of child processes', () => {
  const tools = sdkTools({
    env: {
      ANDROID_HOME: '/sdk',
      LAB_TEST_SECRET: 'secret',
      ANDROID_SERIAL: 'x',
    },
    home: '/lab',
  });
  assert.equal(tools.adb, '/sdk/platform-tools/adb');
  assert.equal(tools.tmp, '/lab/android-tmp');
  assert.equal(tools.env.LAB_TEST_SECRET, undefined);
  assert.equal(tools.env.ANDROID_SERIAL, undefined);
  assert.equal(tools.env.ANDROID_TMP, '/lab/android-tmp');
});

test('the phone and tv targets follow the lab target contract', async () => {
  for (const [target, name, device] of [
    [phone, 'phone', 'emulator-5600'],
    [tv, 'tv', 'emulator-5602'],
  ]) {
    assert.equal(target.name, name);
    assert.equal(target.device, device);
    for (const verb of [
      'up',
      'down',
      'status',
      'build',
      'install',
      'launch',
      'stop',
      'key',
      'tap',
      'swipe',
      'text',
      'shot',
      'tree',
      'perf',
      'idle',
      'mem',
      'logs',
      'record',
      'rotate',
      'ime',
      'insets',
      'cutout',
      'nav',
      'fontscale',
      'dark',
    ]) {
      const spec = target.verbs[verb];
      assert.equal(typeof spec?.run, 'function', `${name} ${verb}`);
      assert.equal(typeof spec.usage, 'string', `${name} ${verb} usage`);
      assert.equal(typeof spec.summary, 'string', `${name} ${verb} summary`);
    }
  }
  await assert.rejects(
    tv.verbs.rotate.run({}, ['landscape']),
    (error) => error.exitCode === 3,
  );
  // Option errors are usage errors before any device is touched.
  await assert.rejects(
    phone.verbs.shot.run({ env: {} }, ['--bogus']),
    (error) => error.exitCode === 2,
  );
});

test('argument errors are exit 2 before the device is asked anything', async () => {
  // An SDK that does not exist: reaching adb would reject with ENOENT, which
  // has no exit code.
  const ctx = {
    env: { ANDROID_HOME: '/nonexistent-sdk' },
    scratch: '/nonexistent-scratch',
  };
  const cases = [
    [phone, 'key', []],
    [phone, 'key', ['Jump']],
    [phone, 'key', ['Down', '--gap', 'x']],
    [phone, 'tap', ['1']],
    [phone, 'swipe', ['1', '2', '3']],
    [phone, 'text', []],
    [phone, 'shot', ['--settle', '-1']],
    [phone, 'perf', ['--seconds', '0']],
    [phone, 'perf', ['--input', 'key Down; jump']],
    [phone, 'perf', ['--source', 'gfxinfo']],
    [phone, 'perf', ['--input', '@/nonexistent-script']],
    [phone, 'idle', ['--settle', 'x']],
    [phone, 'logs', ['--since', '5x']],
    [phone, 'logs', ['--seconds', '5']],
    [phone, 'record', ['--seconds', '999']],
    [phone, 'launch', ['--arg', 'novalue']],
    [phone, 'ime', ['open']],
    [phone, 'ime', ['show', '10']],
    [phone, 'fontscale', ['9']],
    [phone, 'dark', ['maybe']],
    [phone, 'rotate', ['toString']],
    [phone, 'cutout', ['notch']],
    [phone, 'nav', ['2button']],
    [tv, 'key', ['Jump']],
  ];
  for (const [target, verb, argv] of cases)
    await assert.rejects(
      target.verbs[verb].run(ctx, argv),
      (error) => error.exitCode === 2,
      `${target.name} ${verb} ${argv.join(' ')}`,
    );
});

test('idlePass fails a frame loop even when frame callbacks are unknown', () => {
  const quiet = {
    framesDrawn: 0,
    frameCallbacks: 0,
    mainThreadWakeupsPerSecond: 0.2,
  };
  assert.equal(idlePass(quiet), true);
  assert.equal(idlePass({ ...quiet, framesDrawn: 1 }), false);
  assert.equal(idlePass({ ...quiet, frameCallbacks: 587 }), false);
  // The SurfaceFlinger source: no callbacks, the gallery's 62 wakeups/s.
  assert.equal(
    idlePass({
      framesDrawn: 0,
      frameCallbacks: undefined,
      mainThreadWakeupsPerSecond: 61.9,
    }),
    false,
  );
  assert.equal(
    idlePass({ ...quiet, frameCallbacks: undefined }),
    true,
    'Settings through SurfaceFlinger',
  );
});

test('withPackageId gives a scaffolded target the app id', () => {
  const generated = `import { NativeScriptConfig } from '@nativescript/core';\nexport default {\n  id: 'dev.solidapp.afixtureappphone',\n  appPath: 'app',\n} as NativeScriptConfig;\n`;
  assert.match(
    withPackageId(generated, 'dev.solidapp.afixtureapp'),
    /\n {2}id: 'dev\.solidapp\.afixtureapp',\n/,
  );
  assert.throws(() => withPackageId('export default {}', 'a.b'), /no id/);
});

test('ownBuildScript takes only a build.mjs that follows the gallery', () => {
  const gallery = readFileSync(
    new URL('../../../apps/gallery/build.mjs', import.meta.url),
    'utf8',
  );
  const demo = readFileSync(
    new URL('../../../archive/mobile-demo/build.mjs', import.meta.url),
    'utf8',
  );
  assert.equal(ownBuildScript(gallery, 'phone'), true);
  assert.equal(ownBuildScript(gallery, 'tv'), true);
  assert.equal(ownBuildScript(demo, 'phone'), false);
  assert.equal(ownBuildScript(demo, 'tv'), false);
  assert.equal(
    ownBuildScript('process.env.GALLERY_SCRATCH; GALLERY_OUT', 'tv'),
    false,
    'no --tv',
  );
  assert.equal(
    ownBuildScript("process.env.GALLERY_SCRATCH; '--tv'", 'tv'),
    false,
    'no GALLERY_OUT: its APK and key would land in the checkout',
  );
});
