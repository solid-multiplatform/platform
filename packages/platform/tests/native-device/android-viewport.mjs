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
const EDGES = ['top', 'right', 'bottom', 'left'];
const NAVIGATION = {
  gestural: 'com.android.internal.systemui.navbar.gestural',
  threebutton: 'com.android.internal.systemui.navbar.threebutton',
};
const none = () => ({ top: 0, right: 0, bottom: 0, left: 0 });
const larger = (a, b) =>
  Object.fromEntries(EDGES.map((edge) => [edge, Math.max(a[edge], b[edge])]));
const show = (insets) => EDGES.map((edge) => insets[edge]).join(' ');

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
  shared,
  until,
  expect,
  restoring,
}) {
  const { shell, tryShell } = emulator;
  const system = () => parseDisplay(tryShell('dumpsys window displays'));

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
  const mode = () =>
    setting('secure', 'navigation_mode') === '2' ? 'gestural' : 'threebutton';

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

  // Changing the navigation mode is an overlay change, which Android answers
  // by recreating the activity; the probe is restarted instead, so each mode
  // is checked from a fresh start.
  const navigate = async (wanted) => {
    tryShell(`cmd overlay enable-exclusive --category ${NAVIGATION[wanted]}`);
    await until(`${wanted} navigation`, () => mode() === wanted, 10000);
    await app.restart();
  };
  const original = mode();
  restoring('navigation mode', () => navigate(original));
  const other = original === 'gestural' ? 'threebutton' : 'gestural';
  for (const navigationMode of [other, original]) {
    try {
      await navigate(navigationMode);
    } catch (error) {
      // An image without the other overlay: only the mode it has is checked.
      if (navigationMode === original) throw error;
      seen.push(`no ${other} navigation on this image`);
      continue;
    }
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
      note(`${navigationMode} ${name}`, state);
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
  await app.step('keyboard', { show: '0' });
  await agree('keyboard closed', original, ({ insets }) =>
    insets.ime.bottom > 0 ? 'keyboard still up' : undefined,
  );
  return `top right bottom left, px. ${seen.join('; ')}; keyboard ${open.insets.ime.bottom}px from the bottom of a ${open.height}px window, counted once`;
}
