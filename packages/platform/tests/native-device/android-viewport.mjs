// The viewport check of ./android-verify.mjs: what the phone host reports as
// `viewport()` against what the system says about the same display, and
// against a screenshot.
//
// The system's side is `dumpsys window displays`: the display's size, the
// frame and visibility of every inset source (status bar, navigation bar,
// gesture areas, tappable bars, keyboard) and the cutout. The app's side is
// the probe's `viewport` step. Each kind must agree within a pixel. The
// screenshot is the probe's scene: the window in one colour edge to edge and
// `<SafeArea>` in another, so the safe area the app laid out is measured in
// pixels and nothing of it may lie under a bar.
//
// Runs in portrait and both landscapes (the cutout changes sides), with
// gesture and with three-button navigation (the bar moves to a side in
// landscape), with the device's own cutout and each cutout the image can
// emulate, then raises the keyboard, and last puts a field at the bottom
// of a Screen and raises the keyboard over it.

/** The probe scene's colours (./android-probe/app.tsx). */
const WINDOW = 0x101820;
const SAFE = 0x1f6f5c;
const TEXT = 0xffffff;
/** The band around the keyboard-field scene's field. */
const FIELD_BAND = 0xd0307c;
const EDGES = ['top', 'right', 'bottom', 'left'];
const NAVIGATION = {
  gestural: 'com.android.internal.systemui.navbar.gestural',
  threebutton: 'com.android.internal.systemui.navbar.threebutton',
};
/** The cutouts an emulator image can emulate (`cmd overlay list`). */
const CUTOUT_EMULATION = 'com.android.internal.display.cutout.emulation.';
/**
 * An emulator skin's own overlay (its cutout and corners). While it is on,
 * the emulated cutouts other than waterfall change nothing.
 */
const DEVICE_EMULATION = 'com.android.internal.emulation.';
const none = () => ({ top: 0, right: 0, bottom: 0, left: 0 });
const larger = (...all) =>
  Object.fromEntries(
    EDGES.map((edge) => [edge, Math.max(...all.map((one) => one[edge]))]),
  );
const show = (insets) => EDGES.map((edge) => insets[edge]).join(' ');
const systemDisplay = (emulator) =>
  parseDisplay(emulator.tryShell('dumpsys window displays'));
const currentNavigation = (emulator) =>
  emulator.tryShell('settings get secure navigation_mode').trim() === '2'
    ? 'gestural'
    : 'threebutton';

/**
 * The inset a source's frame makes: along the side its `sideHint` names, or
 * the edge it spans the display along. 0 for an empty frame.
 */
function sourceInset([left, top, right, bottom], side, width, height) {
  const inset = none();
  if (right <= left || bottom <= top) return inset;
  const edge =
    side && side !== 'NONE'
      ? side.toLowerCase()
      : left <= 0 && right >= width
        ? top <= 0
          ? 'top'
          : 'bottom'
        : top <= 0 && bottom >= height
          ? left <= 0
            ? 'left'
            : 'right'
          : undefined;
  if (edge === 'top') inset.top = bottom;
  else if (edge === 'bottom') inset.bottom = height - top;
  else if (edge === 'left') inset.left = right;
  else if (edge === 'right') inset.right = width - left;
  return inset;
}

/**
 * The display as the system describes it, in pixels: every inset kind the
 * app reads through `WindowInsetsCompat.Type`, and the groups.
 *
 * Android 12 and later list the display's inset sources, several of a type
 * (a gesture area per side), with their frames and visibility: a kind is the
 * per-edge maximum of its visible sources, as `InsetsState` computes it for
 * the app (mandatory system gestures count as system gestures too). Android
 * 10 and 11 have only the frames the bars leave (`mStable`) and the keyboard
 * leaves (`mContent`); their source list is not kept up to date, so only the
 * bars, the cutout and the keyboard are known there.
 */
export function parseDisplay(dump) {
  const size = /\bcur=(\d+)x(\d+)/.exec(dump);
  if (!size) return undefined;
  const width = Number(size[1]);
  const height = Number(size[2]);
  // The display's own inset state, before the per-window control map.
  const start = dump.indexOf('WindowInsetsStateController');
  const end = dump.indexOf('Control map:', start);
  const state =
    start >= 0 ? dump.slice(start, end > start ? end : undefined) : dump;
  const cut =
    /DisplayCutout\{insets=Rect\((-?\d+), (-?\d+) - (-?\d+), (-?\d+)\)/.exec(
      state,
    );
  const displayCutout = cut
    ? {
        top: Number(cut[2]),
        right: Number(cut[3]),
        bottom: Number(cut[4]),
        left: Number(cut[1]),
      }
    : none();
  const sources = {};
  for (const [, type, ...rest] of state.matchAll(
    /InsetsSource (?:id=\S+ )?type=(\w+) frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\](?: visibleFrame=\S+)? visible=(\w+)(?:.*?sideHint=(\w+))?/g,
  )) {
    const inset =
      rest[4] === 'true'
        ? sourceInset(rest.slice(0, 4).map(Number), rest[5], width, height)
        : none();
    sources[type] = larger(sources[type] ?? none(), inset);
  }
  const of = (type) => sources[type] ?? none();
  const frame = (name) =>
    new RegExp(`\\b${name}=\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]`)
      .exec(dump)
      ?.slice(1)
      .map(Number);
  const stable = frame('mStable');
  const content = frame('mContent');
  // The cutout's shape and its waterfall edges: they tell one emulated
  // cutout from another (a waterfall over the skin's own keeps its shape).
  const cutoutSpec = [
    /cutoutSpec=\{([^}]*)\}/.exec(state)?.[1] ?? '',
    /waterfall=Insets\{([^}]*)\}/.exec(state)?.[1] ?? '',
  ].join(' | ');
  if ('statusBars' in sources || !stable || !content) {
    const navigationBars = of('navigationBars');
    const statusBars = of('statusBars');
    const systemBars = larger(statusBars, navigationBars, of('captionBar'));
    return {
      width,
      height,
      cutoutSpec,
      navigation: navigationBars,
      insets: {
        safeArea: larger(systemBars, displayCutout),
        systemBars,
        statusBars,
        navigationBars,
        displayCutout,
        systemGestures: larger(
          of('systemGestures'),
          of('mandatorySystemGestures'),
        ),
        mandatorySystemGestures: of('mandatorySystemGestures'),
        tappableElement: of('tappableElement'),
        ime: { ...none(), bottom: of('ime').bottom },
      },
    };
  }
  const navigation = {
    top: 0,
    left: stable[0],
    right: width - stable[2],
    bottom: height - stable[3],
  };
  const systemBars = { ...navigation, top: stable[1] };
  const keyboard = content[3] < stable[3] ? height - content[3] : 0;
  return {
    width,
    height,
    cutoutSpec,
    navigation,
    insets: {
      safeArea: larger(systemBars, displayCutout),
      systemBars,
      displayCutout,
      ime: { ...none(), bottom: keyboard },
    },
  };
}

const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

const sameColour = (a, b) =>
  near(a >> 16, b >> 16, 6) &&
  near((a >> 8) & 255, (b >> 8) & 255, 6) &&
  near(a & 255, b & 255, 6);

/** A screenshot as pixels (`screencap` without -p: a header, then RGBA). */
function capture(emulator) {
  const raw = emulator.raw('exec-out', 'screencap');
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const offset = raw.length - width * height * 4;
  if (offset < 12 || offset > 16)
    throw new Error('Unexpected screencap format');
  return {
    width,
    height,
    at: (x, y) => raw.readUInt32BE(offset + (y * width + x) * 4) >>> 8,
  };
}

/** How many pixels of `rect` are `colour`, and the box around them. */
function find(shot, colour, rect) {
  const box = {
    left: rect.right,
    top: rect.bottom,
    right: rect.left,
    bottom: rect.top,
    count: 0,
  };
  for (let y = rect.top; y < rect.bottom; y++)
    for (let x = rect.left; x < rect.right; x++) {
      if (!sameColour(shot.at(x, y), colour)) continue;
      box.count++;
      if (x < box.left) box.left = x;
      if (x >= box.right) box.right = x + 1;
      if (y < box.top) box.top = y;
      if (y >= box.bottom) box.bottom = y + 1;
    }
  return box;
}

/**
 * Why the screenshot does not show the scene laid out for `system`, or
 * undefined when it does: the safe area's colour fills exactly the display
 * less the safe-area insets, and the window's colour is behind every inset
 * (edge to edge). A three-button navigation bar is left out of the second:
 * the system draws its own scrim over the app there.
 */
function sceneFault(shot, system, navigationMode) {
  const { width, height } = system;
  const inset = system.insets.safeArea;
  if (shot.width !== width || shot.height !== height)
    return `screenshot ${shot.width}x${shot.height}`;
  const all = { left: 0, top: 0, right: width, bottom: height };
  const safe = find(shot, SAFE, all);
  const wanted = {
    left: inset.left,
    top: inset.top,
    right: width - inset.right,
    bottom: height - inset.bottom,
  };
  for (const edge of EDGES)
    if (!near(safe[edge], wanted[edge], 2))
      return `safe area drawn ${safe.left},${safe.top} to ${safe.right},${safe.bottom}, not ${wanted.left},${wanted.top} to ${wanted.right},${wanted.bottom}`;
  const area = (safe.right - safe.left) * (safe.bottom - safe.top);
  if (safe.count / area < 0.9)
    return `the safe area is ${Math.round((safe.count / area) * 100)}% its colour`;
  if (find(shot, TEXT, safe).count < 50) return 'the scene text is missing';
  const bands = {
    top: { ...all, bottom: inset.top },
    bottom: { ...all, top: height - inset.bottom },
    left: { ...all, right: inset.left },
    right: { ...all, left: width - inset.right },
  };
  for (const edge of EDGES) {
    if (inset[edge] === 0) continue;
    if (navigationMode === 'threebutton' && system.navigation[edge] > 0)
      continue;
    const band = bands[edge];
    const share =
      find(shot, WINDOW, band).count /
      ((band.right - band.left) * (band.bottom - band.top));
    if (share < 0.5)
      return `the window is not drawn behind the ${edge} inset (${Math.round(share * 100)}% its colour)`;
  }
  return undefined;
}

/**
 * Runs the check and returns its one-line result; throws on the first
 * mismatch. `shared` leaves the device's rotation, navigation mode and
 * keyboard settings alone and checks the display as it is.
 */
export async function viewportCheck({
  emulator,
  app,
  sdk,
  shared,
  until,
  expect,
  restoring,
}) {
  const { shell, tryShell } = emulator;
  const system = () => systemDisplay(emulator);

  /** Waits until the app reports what the system does, and draws it. */
  const agree = async (what, navigationMode, more = () => undefined) => {
    let wanted;
    await until(
      what,
      async () => {
        wanted = system();
        expect(wanted, 'no display in dumpsys');
        const got = await app.step('viewport');
        const px = (value) => Math.round(value * got.scale);
        expect(
          px(got.width) === wanted.width && px(got.height) === wanted.height,
          `viewport ${px(got.width)}x${px(got.height)}, display ${wanted.width}x${wanted.height}`,
        );
        for (const kind of Object.keys(wanted.insets))
          for (const edge of EDGES)
            expect(
              near(px(got.insets[kind][edge]), wanted.insets[kind][edge], 1),
              `${kind} ${show(Object.fromEntries(EDGES.map((e) => [e, px(got.insets[kind][e])])))}, system ${show(wanted.insets[kind])}`,
            );
        const fault =
          more(wanted) ?? sceneFault(capture(emulator), wanted, navigationMode);
        expect(!fault, fault);
        return true;
      },
      30000,
      500,
    );
    return wanted;
  };

  const seen = [];
  const note = (name, { insets }) =>
    seen.push(
      `${name}: bars ${show(insets.systemBars)}, cutout ${show(insets.displayCutout)}`,
    );

  const setting = (space, name) =>
    tryShell(`settings get ${space} ${name}`).trim();
  // 2 is gesture navigation, 0 three buttons.
  const mode = () => currentNavigation(emulator);

  if (shared) {
    note('as found', await agree('viewport matches the display', mode()));
    return `top right bottom left, px. ${seen[0]} (shared device: rotation, navigation mode and keyboard left alone)`;
  }

  const put = (space, name, value) =>
    shell(
      value === 'null'
        ? `settings delete ${space} ${name}`
        : `settings put ${space} ${name} ${value}`,
    );
  for (const [space, name] of [
    ['system', 'accelerometer_rotation'],
    ['system', 'user_rotation'],
    ['secure', 'show_ime_with_hard_keyboard'],
  ]) {
    const before = setting(space, name);
    restoring(name, () => put(space, name, before));
  }
  put('system', 'accelerometer_rotation', 0);

  const selectMode = async (wanted) => {
    if (mode() === wanted) return;
    shell(`cmd overlay enable-exclusive --category ${NAVIGATION[wanted]}`);
    await until(`${wanted} navigation`, () => mode() === wanted, 10000);
  };
  const activity = () => app.step('activityState', {}, 5000);
  const portraitNavigation = () => {
    const display = system();
    return display && display.width < display.height && display.navigation;
  };
  const navigate = async (wanted) => {
    if (mode() === wanted) return;
    put('system', 'user_rotation', 0);
    const previousInsets = await until(
      'portrait navigation insets',
      portraitNavigation,
      10000,
    );
    const before = await activity();
    await selectMode(wanted);
    // The setting can change while the old activity and bars are still on
    // screen. Wait for the new scene before reading the window manager.
    if (sdk >= 31) {
      await until(
        `${wanted} navigation recreated the activity`,
        async () => (await activity()).mount === before.mount + 1,
        30000,
      );
    }
    if (EDGES.some((edge) => previousInsets[edge] > 0)) {
      await until(
        `${wanted} navigation insets changed`,
        () => {
          const next = portraitNavigation();
          return next && show(next) !== show(previousInsets);
        },
        30000,
      );
    }
  };
  const original = mode();
  restoring('navigation mode', () => selectMode(original));
  const other = original === 'gestural' ? 'threebutton' : 'gestural';
  const overlayList = shell('cmd overlay list');
  const overlays = overlayList.split(/\s+/);
  const modes = overlays.includes(NAVIGATION[other])
    ? [other, original]
    : [original];
  if (modes.length === 1) seen.push(`no ${other} navigation on this image`);

  // The cutouts: the device's as found, then each one the image emulates.
  // An emulated one replaces the skin's own, which is off meanwhile.
  const listed = (prefix) =>
    overlayList
      .split('\n')
      .map((line) => /^\s*\[(x| )\] (\S+)/.exec(line))
      .filter((match) => match?.[2].startsWith(prefix))
      .map((match) => ({ id: match[2], on: match[1] === 'x' }));
  const emulated = listed(CUTOUT_EMULATION);
  const skins = listed(DEVICE_EMULATION)
    .filter(({ on }) => on)
    .map(({ id }) => id);
  const foundSpec = system()?.cutoutSpec;
  let cutout = 'device';
  const setCutout = async (wanted) => {
    if (wanted === cutout) return;
    put('system', 'user_rotation', 0);
    const before = system()?.cutoutSpec;
    // One shell, the new shape first: the emulated shapes are not all in
    // one overlay category, so each other one is turned off by name.
    shell(
      (wanted === 'device'
        ? [
            ...skins.map((id) => `enable ${id}`),
            ...emulated.map(
              ({ id, on }) => `${on ? 'enable' : 'disable'} ${id}`,
            ),
          ]
        : [
            `enable ${wanted}`,
            ...emulated
              .filter(({ id }) => id !== wanted)
              .map(({ id }) => `disable ${id}`),
            ...skins.map((id) => `disable ${id}`),
          ]
      )
        .map((command) => `cmd overlay ${command}`)
        .join('; '),
    );
    cutout = wanted;
    await until(
      `cutout ${wanted.replace(CUTOUT_EMULATION, '')} applied`,
      () => {
        const spec = system()?.cutoutSpec;
        return wanted === 'device' ? spec === foundSpec : spec !== before;
      },
      15000,
    );
  };
  restoring('cutout', () => setCutout('device'));
  const cutouts = [
    'device',
    ...emulated.filter(({ on }) => !on).map(({ id }) => id),
  ];

  const pid = shell(`pidof ${app.id}`).trim();
  for (const navigationMode of modes) {
    await setCutout('device');
    await navigate(navigationMode);
    for (const shape of cutouts) {
      await setCutout(shape);
      const states = [];
      for (const [rotation, name] of [
        [0, 'portrait'],
        [1, 'landscape'],
        [3, 'landscape reversed'],
      ]) {
        put('system', 'user_rotation', rotation);
        const landscape = rotation !== 0;
        const label = `${navigationMode} ${shape.replace(CUTOUT_EMULATION, '')} ${name}`;
        const state = await agree(
          `${label}: viewport matches the display`,
          navigationMode,
          ({ width, height, insets }) =>
            width > height !== landscape
              ? `display ${width}x${height}`
              : // A phone app has its status bar: the theme is not fullscreen.
                insets.systemBars.top === 0
                ? 'no status bar'
                : undefined,
        );
        expect(
          shell(`pidof ${app.id}`).trim() === pid,
          'the probe process restarted',
        );
        states.push(
          `${name} bars ${show(state.insets.systemBars)} cutout ${show(state.insets.displayCutout)}`,
        );
        if (rotation === 0 && shape === 'device') {
          // The gesture kinds follow the mode: gestures take the sides and
          // the handle takes no taps; three buttons take taps and no sides.
          const { insets } = await app.step('viewport');
          const kinds = `systemGestures ${show(insets.systemGestures)}, tappableElement ${show(insets.tappableElement)}, navigationBars ${show(insets.navigationBars)}`;
          expect(
            navigationMode === 'gestural'
              ? insets.systemGestures.left > 0 &&
                  insets.systemGestures.right > 0 &&
                  insets.tappableElement.bottom === 0
              : insets.navigationBars.bottom > 0 &&
                  insets.tappableElement.bottom > 0 &&
                  insets.systemGestures.left === 0,
            `${navigationMode}: ${kinds}`,
          );
          seen.push(`${navigationMode} kinds (units): ${kinds}`);
        }
      }
      seen.push(
        `${navigationMode} ${shape.replace(CUTOUT_EMULATION, '')}: ${states.join(', ')}`,
      );
    }
    put('system', 'user_rotation', 0);
  }
  await setCutout('device');

  // The keyboard: reported once, as an inset, with the window its full size.
  put('secure', 'show_ime_with_hard_keyboard', 1);
  await agree('portrait again', original);
  restoring('keyboard', () => app.attempt('keyboard', { show: '0' }));
  await app.step('keyboard', { show: '1' });
  const open = await agree(
    'keyboard: viewport matches the display',
    original,
    // `false`: no fault, and no screenshot, which the keyboard covers.
    ({ insets }) => (insets.ime.bottom === 0 ? 'no keyboard yet' : false),
  );
  // The keyboard comes with the system's animation of it (published at the
  // animation's start), unless the device does not animate.
  const animates =
    Number(tryShell('settings get global animator_duration_scale').trim()) !==
    0;
  const timing = async (what) => {
    const { keyboard } = await app.step('viewport');
    const duration = keyboard?.animation?.duration;
    expect(
      !animates || duration > 0,
      `${what}: keyboard ${JSON.stringify(keyboard)}, no animation`,
    );
    return duration;
  };
  const shown = await timing('keyboard shown');
  await app.step('keyboard', { show: '0' });
  await agree('keyboard closed', original, ({ insets }) =>
    insets.ime.bottom > 0 ? 'keyboard still up' : undefined,
  );
  const hidden = await timing('keyboard hidden');
  const form = await keyboardField({
    emulator,
    app,
    until,
    expect,
    restoring,
    system,
  });
  return `top right bottom left, px. ${seen.join('; ')}; keyboard ${open.insets.ime.bottom}px from the bottom of a ${open.height}px window, counted once, animated ${shown} ms up and ${hidden} ms down; ${form}`;
}

/**
 * The keyboard over a form, end to end, as a user meets it: a tap on the
 * last field of a `Screen` (in the bottom third, where the keyboard rises)
 * raises the keyboard, and the screen moves the field up with it until the
 * field's band lies wholly above the keyboard, below the status bar. A tap
 * on the screen's empty space puts the keyboard down and the screen back;
 * after a second tap on the field, `dismissKeyboard()` puts it down too.
 */
async function keyboardField({
  emulator,
  app,
  until,
  expect,
  restoring,
  system,
}) {
  restoring('keyboard field', () =>
    app.attempt('keyboardField', { show: '0' }),
  );
  const form = await app.step('keyboardField', { show: '1' });
  const display = system();
  const px = (value) => Math.round(value * form.scale);
  const laid = {
    left: px(form.band.x),
    top: px(form.band.y),
    right: px(form.band.x + form.band.width),
    bottom: px(form.band.y + form.band.height),
  };
  const all = { left: 0, top: 0, right: display.width, bottom: display.height };
  const where = (box) => `${box.left},${box.top} to ${box.right},${box.bottom}`;
  expect(
    laid.top >= (display.height * 2) / 3,
    `the field's band is laid out at ${where(laid)} px: not in the bottom third of ${display.height}`,
  );
  /** The band is drawn where the screen laid it out (no keyboard). */
  const inPlace = () => {
    const band = find(capture(emulator), FIELD_BAND, all);
    expect(
      EDGES.every((edge) => near(band[edge], laid[edge], 2)),
      `band drawn at ${where(band)} px, laid out at ${where(laid)}`,
    );
    return true;
  };
  await until('the keyboard-field screen is drawn', inPlace, 15000);
  const tapField = () =>
    emulator.shell(
      `input tap ${px(form.field.x + form.field.width / 2)} ${px(form.field.y + form.field.height / 2)}`,
    );
  /** The system shows the keyboard and the scene reads the same height. */
  const keyboardUp = (what) =>
    until(
      what,
      async () => {
        const now = system();
        expect(now.insets.ime.bottom > 0, 'the system shows no keyboard');
        const { keyboard } = await app.step('viewport');
        expect(
          near(px(keyboard.height), now.insets.ime.bottom, 1),
          `keyboard() ${px(keyboard.height)} px, system ${now.insets.ime.bottom}`,
        );
        return now;
      },
      15000,
    );
  const keyboardDown = (what) =>
    until(
      what,
      async () => {
        expect(
          system().insets.ime.bottom === 0,
          'the system still shows the keyboard',
        );
        const { keyboard } = await app.step('viewport');
        expect(keyboard.height === 0, `keyboard() ${keyboard.height}`);
        return true;
      },
      15000,
    );

  tapField();
  const up = await keyboardUp('a tap on the field raised the keyboard');
  expect(
    laid.bottom > up.height - up.insets.ime.bottom,
    `the band ends at ${laid.bottom} px, above the keyboard at ${up.height - up.insets.ime.bottom}: nothing to avoid`,
  );
  // The field's bottom below the band's top, and the room Screen keeps
  // between the focused element and the keyboard (16 units).
  const fieldEnd = px(form.field.y + form.field.height - form.band.y);
  const margin = px(16);
  // Once the screen has stopped moving: every row of the band above the
  // keyboard, and the field 16 units above it.
  let last;
  const moved = await until(
    'the field band wholly above the keyboard',
    () => {
      const now = system();
      const top = now.height - now.insets.ime.bottom;
      const band = find(capture(emulator), FIELD_BAND, { ...all, bottom: top });
      const still = last && EDGES.every((edge) => band[edge] === last[edge]);
      last = band;
      expect(still, `band drawn at ${where(band)} px: still moving`);
      expect(
        band.count > 0 &&
          near(band.bottom - band.top, laid.bottom - laid.top, 2) &&
          near(band.right - band.left, laid.right - laid.left, 2),
        `band drawn at ${where(band)} px above the keyboard at ${top}: ${laid.bottom - laid.top} px tall when whole`,
      );
      expect(
        band.top >= now.insets.safeArea.top,
        `band at ${band.top} px, under the status bar (${now.insets.safeArea.top})`,
      );
      const gap = top - (band.top + fieldEnd);
      expect(
        near(gap, margin, 3),
        `the field ends ${gap} px above the keyboard at ${top}, not ${margin} (16 units)`,
      );
      return { ...band, keyboard: top, gap };
    },
    10000,
  );

  // A quarter of the way down: the screen's empty space, above the field.
  emulator.shell(
    `input tap ${Math.round(display.width / 2)} ${Math.round(display.height / 4)}`,
  );
  await keyboardDown('a tap on the empty screen put the keyboard down');
  await until('the screen moved back', inPlace, 10000);

  tapField();
  await keyboardUp('a second tap on the field raised the keyboard');
  await app.step('dismissKeyboard');
  await keyboardDown('dismissKeyboard() put the keyboard down');
  await until('the screen moved back after dismissKeyboard()', inPlace, 10000);
  await app.step('keyboardField', { show: '0' });
  return `field band ${laid.top}-${laid.bottom} px moved to ${moved.top}-${moved.bottom} px, the field ${moved.gap} px above the keyboard at ${moved.keyboard} px; down on a tap outside and on dismissKeyboard()`;
}

/**
 * The configuration changes the host's activity handles itself (its
 * manifest's `configChanges`): the app's locale, the font scale and the
 * display density update the mounted scene in place. The scene is not
 * mounted again, the process is the same, the scene follows the new locale,
 * and a larger font scale draws larger scene text.
 */
export async function recreationCheck({
  emulator,
  app,
  sdk,
  shared,
  until,
  expect,
  restoring,
}) {
  const { shell } = emulator;
  /** The scene text's pixels in the safe area; 0 until the scene is drawn. */
  const textPixels = () => {
    const shot = capture(emulator);
    if (!sameColour(shot.at(shot.width >> 1, shot.height >> 1), SAFE)) return 0;
    const safe = find(shot, SAFE, {
      left: 0,
      top: 0,
      right: shot.width,
      bottom: shot.height,
    });
    return find(shot, TEXT, safe).count;
  };
  const drawn = () => textPixels() >= 50;
  await until('the scene is drawn', drawn, 30000);
  if (shared) return 'scene drawn (shared device: settings left alone)';

  const state = () => app.step('activityState', {}, 5000);
  const pid = shell(`pidof ${app.id}`).trim();
  const check = async (name, update, applied) => {
    const before = await state();
    update();
    await until(
      name,
      async () => {
        const after = await state();
        expect(applied(after), 'the scene has the previous configuration');
        expect(
          after.mount === before.mount,
          `scene mount ${after.mount}, expected ${before.mount}: the activity was recreated`,
        );
        expect(drawn(), 'the scene or its text has not been drawn');
        expect(
          shell(`pidof ${app.id}`).trim() === pid,
          'the probe process restarted',
        );
        return true;
      },
      30000,
    );
  };

  if (sdk >= 33) {
    const locale = `cmd locale set-app-locales ${app.id}`;
    // verify owns the installed probe package. Its locales start unset.
    restoring('app locale', () => shell(locale));
    const wanted = (await state()).locale === 'fr-FR' ? 'ja-JP' : 'fr-FR';
    await check(
      'app locale updates the scene in place',
      () => shell(`${locale} --locales ${wanted}`),
      (next) => next.locale === wanted && next.sceneLocale === wanted,
    );
  }

  const savedScale = shell('settings get system font_scale').trim();
  const from = Number(savedScale) > 0 ? Number(savedScale) : 1;
  const scale = near(from, 1.3, 0.001) ? 1 : 1.3;
  restoring('font scale', () =>
    shell(
      savedScale === 'null'
        ? 'settings delete system font_scale'
        : `settings put system font_scale ${savedScale}`,
    ),
  );
  const text = textPixels();
  let scaled = 0;
  await check(
    'font scale updates the scene text in place',
    () => shell(`settings put system font_scale ${scale}`),
    (next) => {
      if (
        !near(next.fontScale, scale, 0.001) ||
        !near(next.textScale, scale, 0.001)
      )
        return false;
      scaled = textPixels();
      return scale > from ? scaled > text : scaled < text;
    },
  );

  const savedDensity = /Override density: (\d+)/.exec(shell('wm density'))?.[1];
  const density = (await state()).density + 20;
  restoring('display density', () =>
    shell(`wm density ${savedDensity ?? 'reset'}`),
  );
  await check(
    'display density relays out the scene',
    () => shell(`wm density ${density}`),
    (next) => next.density === density,
  );
  return `${sdk >= 33 ? 'app locale, ' : ''}font scale ${from} -> ${scale} (scene text ${text} -> ${scaled} px) and display density updated the scene in place`;
}
