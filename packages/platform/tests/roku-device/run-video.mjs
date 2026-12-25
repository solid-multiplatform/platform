// The device test of the Roku video player (packages/video/roku.mjs) behind
// `<Video>` on the host's video surface, through the device lab: it builds
// tests/roku-device/video-app.tsx, installs it in the developer slot, drives
// it with launch parameters and remote keys, and reads the console: VIDEO
// lines from the app, VIDEOBS lines from SolidVideo.brs.
// Exits non-zero on a failed check. Hold the Roku first:
//
//   export LAB_AGENT=<name>
//   node scripts/lab/lab.mjs lease acquire roku --ttl 30m
//   node packages/platform/tests/roku-device/run-video.mjs [--out <dir>]
//
// `--out` writes result.txt, console.txt and the screenshots there.
//
// Selecting a caption track turns the TV's caption setting On (docs/video.md);
// the run reports the setting it found and the one it leaves.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeImage, sample } from './image.mjs';

const project = fileURLToPath(new URL('../../examples/roku/', import.meta.url));
const lab = fileURLToPath(new URL('../../../../scripts/lab/lab.mjs', import.meta.url));
const args = process.argv.slice(2);
const at = args.indexOf('--out');
const target = at === -1 ? undefined : path.resolve(args[at + 1]);
const scratch = target ?? path.join('/var/tmp/smp-lab', process.env.LAB_AGENT ?? 'video', 'run-video');
const build = path.join(scratch, 'build');
const zip = path.join(scratch, 'video.zip');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The TV cannot reach this host over the LAN, so every source is public HTTPS.
const CLIP = 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4';
const ZAP = [
  CLIP,
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_2MB.mp4',
  'https://test-videos.co.uk/vids/jellyfish/mp4/h264/360/Jellyfish_360_10s_1MB.mp4',
  'https://test-videos.co.uk/vids/sintel/mp4/h264/360/Sintel_360_10s_1MB.mp4',
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4',
];
// HLS with WebVTT subtitles (English first) and two audio renditions.
const CAPTIONED = 'https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8';
// HLS with English and Italian audio.
const MULTI_AUDIO = 'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel-multi-lang.ism/.m3u8';
const MISSING = 'https://example.com/missing.mp4';

const output = [];
const results = [];
const say = (line) => {
  output.push(line);
  console.log(line);
};
const check = (what, ok, detail = '') => {
  results.push({ what, ok });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}${detail ? ' — ' + detail : ''}`);
};
const labRun = (...verb) =>
  execFileSync('node', [lab, 'roku', ...verb], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });

// ---- the console -------------------------------------------------------------

const notes = [];
const stamped = [];
const began = Date.now();
const waiters = [];
const reader = spawn('node', [lab, 'roku', 'logs', '--follow', '--seconds', '900'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
let partial = '';
reader.stdout.setEncoding('utf8');
reader.stdout.on('data', (chunk) => {
  const lines = (partial + chunk).split('\n');
  partial = lines.pop();
  for (const line of lines) {
    const from = line.search(/VIDEO |VIDEOBS /);
    if (from === -1) continue;
    const text = line.slice(from).trimEnd();
    notes.push(text);
    stamped.push(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} ${text}`);
    console.log('  ' + text);
    for (const waiter of waiters.slice())
      if (waiter.test.test(text)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(text);
      }
  }
});
const waitFor = (test, ms = 20_000, from = 0) => {
  const seen = notes.slice(from).find((note) => test.test(note));
  if (seen) return Promise.resolve(seen);
  return new Promise((resolve) => {
    const waiter = { test, resolve };
    waiters.push(waiter);
    setTimeout(() => {
      const index = waiters.indexOf(waiter);
      if (index !== -1) waiters.splice(index, 1);
      resolve(undefined);
    }, ms);
  });
};
const states = (from = 0, to = notes.length) =>
  notes
    .slice(from, to)
    .map((note) => /^VIDEO STATE (\w+) position=([\d.]+) duration=(\S+)/.exec(note))
    .filter(Boolean)
    .map((match) => ({ state: match[1], position: Number(match[2]) }));
const lines = (test, from = 0, to = notes.length) =>
  notes.slice(from, to).filter((note) => test.test(note));

async function open(params, wait = /^VIDEO LOAD\d+ (OPENED|OPEN_FAILED)/) {
  const from = notes.length;
  labRun(
    'launch',
    ...Object.entries({ contentId: 'video', mediaType: 'movie', ...params }).flatMap(
      ([key, value]) => ['--arg', `${key}=${value}`],
    ),
  );
  const done = await waitFor(wait, 30_000, from);
  return { from, done };
}

async function press(name, test, ms = 10_000) {
  const from = notes.length;
  labRun('key', name);
  return { from, seen: test ? await waitFor(test, ms, from) : undefined };
}

function shot(name) {
  mkdirSync(scratch, { recursive: true });
  const file = path.join(scratch, name + '.png');
  labRun('shot', file);
  return file;
}

// Bright pixels in the band where captions are drawn.
function captionPixels(file) {
  const image = decodeImage(execFileSync('cat', [file], { maxBuffer: 64 << 20 }));
  let count = 0;
  for (let y = 840; y < 970; y += 3)
    for (let x = 100; x < 1820; x += 3) if (Math.min(...sample(image, x, y)) > 120) count++;
  return count;
}

try {
  // ---- build and install ------------------------------------------------------
  rmSync(build, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  execFileSync(
    path.join(project, 'node_modules/.bin/rk'),
    ['build', '--local', '--no-drop-console', '--no-source-map', '--out-dir', build, '--config', 'video.roku-config.ts'],
    { cwd: project, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  if (!existsSync(path.join(build, 'pkg-dir/manifest')))
    throw new Error('The Roku build produced no package directory.');
  execFileSync(
    'python3',
    [
      '-I',
      '-c',
      'import sys,zipfile,pathlib\n' +
        'root=pathlib.Path(sys.argv[1])\n' +
        'with zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED) as z:\n' +
        '    [z.write(f,f.relative_to(root)) for f in sorted(root.rglob("*")) if f.is_file()]',
      path.join(build, 'pkg-dir'),
      zip,
    ],
    { stdio: 'inherit' },
  );
  say(labRun('status').split('\n').filter((line) => /^(model|os|uiResolution):/.test(line)).join(', '));
  await sleep(2000);
  labRun('install', zip);

  // ---- 1. a paused open at a start position -----------------------------------
  // The firmware starts at the key frame at or before startAt: 30 s is a
  // segment boundary of this stream.
  let mark = await open({ url: CAPTIONED, mode: 'paused', start: '30' });
  check('a paused open resolves', /LOAD0 OPENED/.test(mark.done ?? ''), mark.done ?? 'nothing');
  const opened = notes.indexOf(mark.done, mark.from);
  await sleep(1500);
  check(
    'a paused open never reports playing',
    states(mark.from).every((item) => item.state !== 'playing') && states(mark.from).at(-1)?.state === 'paused',
    states(mark.from).map((item) => item.state).join(','),
  );
  const unseen = lines(/^VIDEOBS (state|ready) /, mark.from, opened);
  check(
    'the node is muted and hidden until ready',
    unseen.some((line) => line.startsWith('VIDEOBS ready paused')) &&
      unseen.every((line) => /mute=true visible=false/.test(line)),
    unseen.join(' ; '),
  );
  const start = states(mark.from).at(-1);
  check('it opens where it starts', start !== undefined && Math.abs(start.position - 30) <= 1, JSON.stringify(start));
  check(
    'the Video layer is a Scene child under the app surface',
    notes.some((note) => /^VIDEOBS order .*second=videoLayer\/Video/.test(note)),
    notes.find((note) => note.startsWith('VIDEOBS order')) ?? 'no order line',
  );
  const covered = await press('Select', /^VIDEO COVER on/);
  await sleep(400);
  say('Screenshot: ' + shot('covered'));
  check('Select covers the player', covered.seen !== undefined, covered.seen ?? 'no COVER on');
  await press('Select', /^VIDEO COVER off/);

  // ---- 2. play, pause --------------------------------------------------------
  let step = await press('Play', /^VIDEO STATE playing/);
  await sleep(2500);
  const moved = states(step.from).at(-1);
  check('Play plays on from there', moved?.state === 'playing' && moved.position > 30.5 && moved.position < 35, JSON.stringify(moved));
  step = await press('Play', /^VIDEO STATE paused/);
  await sleep(1200);
  const held = states(step.from).at(-1);
  await sleep(1200);
  const still = states(step.from).at(-1);
  check(
    'Play again pauses and the position holds',
    held?.state === 'paused' && still !== undefined && Math.abs(still.position - held.position) < 0.5,
    `${JSON.stringify(held)} -> ${JSON.stringify(still)}`,
  );

  // ---- 3. the end, and play after it -----------------------------------------
  mark = await open({ url: CLIP, mode: 'play' });
  const ended = await waitFor(/^VIDEO STATE ended/, 20_000, mark.from);
  check('the clip ends', ended !== undefined, ended ?? 'no ended state');
  step = await press('Play', /^VIDEO STATE playing/);
  await sleep(2500);
  // The core seeks an ended source to 0 and plays: the host keeps the seek
  // for the restart, which is one `play` from playStart 0.
  const restarted = states(step.from).filter((item) => item.state !== 'ended');
  check(
    'Play after the end starts again from the beginning',
    ['buffering', 'playing'].includes(restarted[0]?.state) &&
      restarted[0].position < 1 &&
      restarted.at(-1).state === 'playing' &&
      restarted.at(-1).position > 1,
    restarted.map((item) => `${item.state}@${item.position}`).join(','),
  );
  check(
    'the restart is one play from 0',
    lines(/^VIDEOBS restart playStart=\s*0\b/, step.from).length === 1 &&
      lines(/^VIDEOBS cmd .*op=play/, step.from).length === 1,
    lines(/^VIDEOBS (cmd|restart) /, step.from).join(' ; '),
  );

  // ---- 4. a 404 -----------------------------------------------------------------
  mark = await open({ url: MISSING, mode: 'paused' });
  check(
    'a 404 fails as not-found with the firmware error',
    /OPEN_FAILED not-found status=404 cause=\{"errorCode":-?\d+,"errorInfo":\{/.test(mark.done ?? ''),
    mark.done ?? 'nothing',
  );

  // ---- 5. five opens within a second ---------------------------------------------
  mark = await open({ urls: ZAP.join('|'), mode: 'play' }, /^VIDEO LOAD4 (OPENED|OPEN_FAILED)/);
  await sleep(2000);
  const opens = lines(/^VIDEOBS cmd .*op=open/, mark.from).map((line) => Number(/seq=\s*(\d+)/.exec(line)[1]));
  const aborted = lines(/^VIDEO LOAD[0-3] OPEN_FAILED aborted/, mark.from);
  const lastSources = lines(/^VIDEOBS state /, mark.from)
    .slice(-1)
    .map((line) => Number(/source=\s*(\d+)/.exec(line)[1]));
  check(
    'five quick opens end on the last, none lost',
    /LOAD4 OPENED/.test(mark.done ?? '') &&
      opens.length === 5 &&
      opens.every((seq, index) => index === 0 || seq > opens[index - 1]) &&
      aborted.length === 4 &&
      lastSources[0] === opens.at(-1) &&
      states(mark.from).at(-1)?.state === 'playing',
    `opens=${opens.join(',')} aborted=${aborted.length} last=${lastSources[0]} ${mark.done ?? ''}`,
  );

  // ---- 6. captions ---------------------------------------------------------------
  mark = await open({ url: CAPTIONED, mode: 'play' });
  await sleep(3000);
  const found = /captionmode=([^,| ]+(?: [a-z]+)?)/.exec(lines(/captionmode=/, mark.from)[0] ?? '')?.[1];
  say(`The TV's caption setting at the open: ${found ?? 'unknown'}`);
  const textIds = /text=(\S*)/.exec(lines(/^VIDEO TRACKS /, mark.from).at(-1) ?? '')?.[1] ?? '';
  check('the stream lists caption tracks', textIds.length > 0, 'text=' + textIds);
  const before = shot('captions-default');
  step = await press('Up', /^VIDEOBS captions /);
  const chosen = /SELECT text (\S+)/.exec(lines(/^VIDEO SELECT text /, step.from)[0] ?? '')?.[1];
  await waitFor(/^VIDEO TRACKS .*selected=\S*\/(?!null)/, 5000, step.from);
  await sleep(4000);
  const on = shot('captions-on');
  check(
    'selecting a track turns captions On',
    new RegExp(`^VIDEOBS captions mode=On track=${chosen} suppress=false`).test(step.seen ?? '') &&
      lines(/^VIDEO TRACKS /, step.from).some((line) => line.endsWith('/' + chosen)),
    `${step.seen} ; ${lines(/^VIDEO TRACKS /, step.from).at(-1)}`,
  );
  step = await press('Left', /^VIDEOBS captions /);
  await waitFor(/^VIDEO TRACKS .*\/null$/, 5000, step.from);
  await sleep(3000);
  const off = shot('captions-off');
  check(
    'none hides them without an off track',
    /^VIDEOBS captions mode=On track=\S* suppress=true/.test(step.seen ?? '') &&
      lines(/^VIDEO TRACKS /, step.from).some((line) => line.endsWith('/null')) &&
      !lines(/^VIDEO CMD /, step.from).some((line) => /id=off/.test(line)),
    `${step.seen} ; ${lines(/^VIDEO TRACKS /, step.from).at(-1)}`,
  );
  // With the TV's setting On, the default track shows too.
  const pixels = [before, on, off].map(captionPixels);
  check(
    'the screenshot shows caption text with a track and none without',
    pixels[1] > 200 && pixels[2] < 20 && (found !== 'On' || pixels[0] > 200),
    `caption pixels default=${pixels[0]} on=${pixels[1]} off=${pixels[2]}`,
  );

  // ---- 7. another audio track ------------------------------------------------------
  mark = await open({ url: MULTI_AUDIO, mode: 'play' });
  await waitFor(/^VIDEO TRACKS audio=[^,\s]+,/, 10_000, mark.from);
  const audio = /audio=(\S*)/.exec(lines(/^VIDEO TRACKS /, mark.from).at(-1) ?? '')?.[1].split(',') ?? [];
  step = await press('Down', /^VIDEO TRACKS .*selected=/);
  const picked = /SELECT audio (\S+)/.exec(lines(/^VIDEO SELECT audio /, step.from)[0] ?? '')?.[1];
  await waitFor(new RegExp(`^VIDEO TRACKS .*selected=${picked}/`), 8000, step.from);
  await sleep(2000);
  check(
    'an audio track switch reaches the stream',
    audio.length >= 2 &&
      lines(/^VIDEOBS cmd .*op=audioTrack/, step.from).length === 1 &&
      lines(/^VIDEO TRACKS /, step.from).some((line) => line.includes(`selected=${picked}/`)) &&
      states(step.from).at(-1)?.state !== 'error',
    `audio=${audio.join(',')} picked=${picked} ${lines(/^VIDEO TRACKS /, step.from).at(-1) ?? ''}`,
  );

  // ---- 8. at the element, and a second <Video> --------------------------------------
  // An inset `<Video>` over a transparent scene: the host moves and sizes its
  // Video node to the element. ECP screenshots leave the video plane out, so
  // the console is the evidence of where the node is.
  mark = await open({ url: CAPTIONED, mode: 'play', rect: '100,100,640,360', second: '1' });
  await sleep(4000);
  const placedAt = lines(/^VIDEOBS bounds /, mark.from).at(-1) ?? '';
  check(
    'the Video node is at the element, in UI coordinates',
    /translation=\s*100\s*,\s*100\s+width=\s*640\s+height=\s*360\s+shown=true\s+visible=true/.test(placedAt),
    placedAt || 'no bounds line',
  );
  const there = states(mark.from).filter((item) => item.state === 'playing');
  check(
    'it plays there: the position advances',
    /LOAD0 OPENED/.test(mark.done ?? '') && there.length >= 2 && there.at(-1).position > there[0].position + 1,
    there.map((item) => item.position).join(','),
  );
  const refused = await waitFor(/^VIDEO SECOND /, 5000, mark.from);
  check(
    'a second <Video> reports the capability error',
    /^VIDEO SECOND CapabilityError videoSurface .*one video plane/.test(refused ?? ''),
    refused ?? 'no SECOND line',
  );
  const barOn = await press('Select', /^VIDEO COVER on/);
  await sleep(600);
  const barShot = shot('element-bar');
  // The bar is over the lower part of the element: 100 + 360 * 0.6 to 0.8.
  const bar = sample(decodeImage(execFileSync('cat', [barShot], { maxBuffer: 64 << 20 })), 420, 352, 3);
  check(
    'an opaque bar over the video stays visible',
    barOn.seen !== undefined && bar[0] > 200 && bar[1] < 60 && bar[2] < 60,
    `bar pixel ${bar.map(Math.round).join(',')}`,
  );
  await press('Select', /^VIDEO COVER off/);

  // ---- 9. teardown -----------------------------------------------------------------
  mark = await open({ url: CLIP, mode: 'paused' });
  step = await press('Right', /^VIDEO TEARDOWN pending=/);
  check(
    'dispose stops the source and leaves no timer',
    /pending=0\b/.test(step.seen ?? '') && lines(/^VIDEOBS cmd .*op=stop/, step.from).length === 1,
    step.seen ?? 'no TEARDOWN line',
  );
  // The stop and the surface's release are two writes in one turn: both run.
  const released = lines(/^VIDEOBS bounds /, step.from);
  check(
    'the released surface hides the node',
    released.length === 1 && /shown=false\s+visible=false/.test(released[0]),
    released.join(' ; ') || 'no bounds line',
  );

  // The setting the run leaves, as the last open read it.
  const left = /captionmode=([^,| ]+(?: [a-z]+)?)/.exec(lines(/captionmode=/, mark.from)[0] ?? '')?.[1];
  say(`The TV's caption setting after the run: ${left ?? 'unknown'}`);

  const passed = results.filter((result) => result.ok).length;
  say(`VIDEO RESULT passed=${passed} failed=${results.length - passed}`);
} catch (error) {
  say('VIDEO ERROR ' + (error instanceof Error ? error.message : String(error)));
  results.push({ what: 'device run', ok: false });
} finally {
  reader.kill('SIGINT');
  if (target) {
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'result.txt'), output.join('\n') + '\n');
    writeFileSync(path.join(target, 'console.txt'), stamped.join('\n') + '\n');
  }
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}
