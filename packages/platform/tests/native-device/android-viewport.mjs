// The viewport check of ./android-verify.mjs: what the phone host reports as
// `viewport()` against what the system says about the same display, and
// against a screenshot.
//
// The system's side is `dumpsys window displays`: the display's size, the
// frame and visibility of the status bar, the navigation bar and the
// keyboard, and the cutout. The app's side is the probe's `viewport` step.
// The screenshot is the probe's scene: the window in one colour edge to edge
// and `<SafeArea>` in another, so the safe area the app laid out is measured
// in pixels and nothing of it may lie under a bar.
//
// Runs in portrait and both landscapes (the cutout changes sides), with
// gesture and with three-button navigation (the bar moves to a side in
// landscape), then raises the keyboard.

/** The probe scene's colours (./android-probe/app.tsx). */
const WINDOW = 0x101820;
const SAFE = 0x1f6f5c;
const TEXT = 0xffffff;
const EDGES = ['top', 'right', 'bottom', 'left'];
const NAVIGATION = {
  gestural: 'com.android.internal.systemui.navbar.gestural',
  threebutton: 'com.android.internal.systemui.navbar.threebutton',
};
const none = () => ({ top: 0, right: 0, bottom: 0, left: 0 });
const larger = (a, b) =>
  Object.fromEntries(EDGES.map((edge) => [edge, Math.max(a[edge], b[edge])]));
const show = (insets) => EDGES.map((edge) => insets[edge]).join(' ');
const systemDisplay = (emulator) =>
  parseDisplay(emulator.tryShell('dumpsys window displays'));
const currentNavigation = (emulator) =>
  emulator.tryShell('settings get secure navigation_mode').trim() === '2'
    ? 'gestural'
    : 'threebutton';

/** The display as the system describes it, in pixels. */
export function parseDisplay(dump) {
  const size = /\bcur=(\d+)x(\d+)/.exec(dump);
  if (!size) return undefined;
  const width = Number(size[1]);
  const height = Number(size[2]);
  /** The inset a visible bar makes: it lies along one edge of the display. */
  const bar = (type) => {
    const found = new RegExp(
      `type=${type} frame=\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\](?: visibleFrame=\\S+)? visible=(\\w+)`,
    ).exec(dump);
    const inset = none();
    if (!found || found[5] !== 'true') return inset;
    const [left, top, right, bottom] = found.slice(1, 5).map(Number);
    if (left === 0 && right === width) {
      if (top === 0) inset.top = bottom;
      else inset.bottom = height - top;
    } else if (top === 0 && bottom === height) {
      if (left === 0) inset.left = right;
      else inset.right = width - left;
    }
    return inset;
  };
  const cut = /DisplayCutout\{insets=Rect\((\d+), (\d+) - (\d+), (\d+)\)/.exec(
    dump,
  );
  const displayCutout = cut
    ? {
        left: Number(cut[1]),
        top: Number(cut[2]),
        right: Number(cut[3]),
        bottom: Number(cut[4]),
      }
    : none();
  const frame = (name) =>
    new RegExp(`\\b${name}=\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]`)
      .exec(dump)
      ?.slice(1)
      .map(Number);
  const stable = frame('mStable');
  const content = frame('mContent');
  // Android 12 and later list each inset source with its frame. Android 10
  // and 11 have the frames the bars leave (`mStable`) and the keyboard leaves
  // (`mContent`); their source list is not kept up to date.
  const modern = /type=statusBars /.test(dump) || !stable || !content;
  const navigation = modern
    ? bar('navigationBars')
    : {
        top: 0,
        left: stable[0],
        right: width - stable[2],
        bottom: height - stable[3],
      };
  const systemBars = modern
    ? larger(bar('statusBars'), navigation)
    : { ...navigation, top: stable[1] };
  const keyboard = modern
    ? bar('ime').bottom
    : content[3] < stable[3]
      ? height - content[3]
      : 0;
  return {
    width,
    height,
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
  const overlays = shell('cmd overlay list').split(/\s+/);
  const modes = overlays.includes(NAVIGATION[other])
    ? [other, original]
    : [original];
  if (modes.length === 1) seen.push(`no ${other} navigation on this image`);
  const pid = shell(`pidof ${app.id}`).trim();
  for (const navigationMode of modes) {
    await navigate(navigationMode);
    for (const [rotation, name] of [
      [0, 'portrait'],
      [1, 'landscape'],
      [3, 'landscape reversed'],
    ]) {
      put('system', 'user_rotation', rotation);
      const landscape = rotation !== 0;
      const state = await agree(
        `${navigationMode} ${name}: viewport matches the display`,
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
      note(`${navigationMode} ${name}`, state);
      if (rotation === 0) {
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
    put('system', 'user_rotation', 0);
  }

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
  return `top right bottom left, px. ${seen.join('; ')}; keyboard ${open.insets.ime.bottom}px from the bottom of a ${open.height}px window, counted once, animated ${shown} ms up and ${hidden} ms down`;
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
