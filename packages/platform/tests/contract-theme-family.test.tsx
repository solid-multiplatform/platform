/**
 * Primitives size their type and controls from the theme of the UI family
 * the host resolves to (phone, tablet, tv, desktop), scaled by the OS text
 * scale, and read the theme live. Overlays drawn at the window's origin
 * take the app's design scale into their sizes.
 */
import * as v from 'vitest';
import { createRoot, createSignal, type JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Alert,
  Checkbox,
  Menu,
  Modal,
  Select,
  Sheet,
  Toast,
  Tooltip,
} from '@solid-multiplatform/platform/primitives';
import { Button, Screen, Text } from '@solid-multiplatform/platform/app';
import { AppScope } from '../src/app/context.js';
import { defineTheme } from '../src/app/theme.js';
import {
  setCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import { setTextScale } from '../src/sdk/i18n.js';
import {
  ThemeProvider,
  darkTheme,
  lightTheme,
  useTheme,
  useUiFamily,
  type Theme,
  type UiFamily,
} from '../src/sdk/theme.jsx';
import { updateViewport, zeroInsets } from '../src/sdk/viewport.js';
import { renderer, waitForUpdate } from './setup.js';

function setViewport(width: number, height: number) {
  updateViewport({
    width,
    height,
    scale: 1,
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion: false,
  });
}

v.afterEach(() => {
  setCapabilities('web');
  setViewport(1920, 1080);
  setTextScale(1);
});

const findAll = (
  node: unknown,
  predicate: (node: lng.ElementNode) => boolean,
  found: lng.ElementNode[] = [],
): lng.ElementNode[] => {
  if (!lng.isINode(node)) return found;
  if (lng.isElementNode(node) && predicate(node)) found.push(node);
  for (const child of node.children) findAll(child, predicate, found);
  return found;
};

const textNode = (label: string) => {
  const found = findAll(
    renderer.rootNode,
    (node) => (node as unknown as { text?: string }).text === label,
  );
  v.expect(found, label).toHaveLength(1);
  return found[0]!;
};

const byLabel = (label: string) => {
  const found = findAll(renderer.rootNode, (node) => node.ariaLabel === label);
  v.expect(found, label).toHaveLength(1);
  return found[0]!;
};

/** The family a component reads where it is mounted. */
const familyOutside = () => createRoot(() => useUiFamily());
const themeOutside = () => createRoot(() => useTheme());

v.describe('UI family', () => {
  const cases: [PlatformTarget, number, number, UiFamily][] = [
    ['ios', 390, 844, 'phone'],
    ['ios', 844, 390, 'phone'],
    ['ios', 1024, 1366, 'tablet'],
    ['android', 412, 915, 'phone'],
    ['android', 800, 1280, 'tablet'],
    ['android', 599, 1000, 'phone'],
    ['android', 600, 1000, 'tablet'],
    ['roku', 1920, 1080, 'tv'],
    ['android-tv', 1280, 720, 'tv'],
    ['apple-tv', 1920, 1080, 'tv'],
    ['tizen', 1920, 1080, 'tv'],
    // A Magic Remote is a pointer, and still a remote.
    ['webos', 1920, 1080, 'tv'],
    ['vizio', 1280, 720, 'tv'],
    // The PS4 has a pointer and no remote the host can read: its pointer is
    // its remote, and it moves by focus.
    ['ps4', 1920, 1080, 'tv'],
    ['desktop', 1280, 800, 'desktop'],
    ['web', 390, 844, 'desktop'],
  ];
  v.it.each(cases)('%s at %ix%i is %s', (target, width, height, family) => {
    setCapabilities(target);
    setViewport(width, height);
    v.expect(familyOutside()).toBe(family);
    v.expect(themeOutside().family).toBe(family);
  });

  v.it('follows a rotation across the tablet line', () => {
    setCapabilities('android');
    setViewport(500, 900);
    v.expect(familyOutside()).toBe('phone');
    setViewport(700, 1100);
    v.expect(familyOutside()).toBe('tablet');
  });

  v.it(
    'ThemeProvider family overrides the host; a nested provider keeps it',
    async () => {
      const seen: UiFamily[] = [];
      const Probe = () => {
        seen.push(useUiFamily());
        return null;
      };
      const id = ++mounts;
      const dispose = renderer.render(() => (
        <ThemeProvider family="tv">
          <Probe />
          <Text>{`Outer ${id}`}</Text>
          <ThemeProvider theme={lightTheme}>
            <Probe />
            <Text>{`Inner ${id}`}</Text>
          </ThemeProvider>
        </ThemeProvider>
      ));
      try {
        await waitForUpdate();
        v.expect(familyOutside()).toBe('desktop');
        v.expect(seen).toEqual(['tv', 'tv']);
        v.expect(textNode(`Outer ${id}`).fontSize).toBe(29);
        v.expect(textNode(`Inner ${id}`).fontSize).toBe(29);
        v.expect(textNode(`Inner ${id}`).color).toBe(lightTheme.colors.text);
      } finally {
        dispose();
      }
    },
  );
});

// What each family's sizes are, from the platform references (HIG Dynamic
// Type Large, Material 3, the Fluent ramp, tvOS at 1920x1080): body, label,
// title, a control's height and a menu's width.
const FAMILIES: {
  target: PlatformTarget;
  width: number;
  height: number;
  body: number;
  label: number;
  title: number;
  control: number;
  menu: number;
}[] = [
  {
    target: 'ios',
    width: 390,
    height: 844,
    body: 17,
    label: 15,
    title: 22,
    control: 44,
    menu: 250,
  },
  {
    target: 'android',
    width: 412,
    height: 915,
    body: 16,
    label: 14,
    title: 22,
    control: 48,
    menu: 280,
  },
  {
    target: 'desktop',
    width: 1280,
    height: 800,
    body: 14,
    label: 12,
    title: 20,
    control: 32,
    menu: 280,
  },
  {
    target: 'roku',
    width: 1920,
    height: 1080,
    body: 29,
    label: 25,
    title: 38,
    control: 72,
    menu: 420,
  },
];

const anchor = { x: 40, y: 80, width: 160, height: 40 };

// The test backend keeps a disposed tree's nodes under the root: every mount
// labels its nodes with an id of its own.
let mounts = 0;

function Everything(props: { id: number }): JSX.Element {
  const [value, setValue] = createSignal('a');
  const id = props.id;
  return (
    <view width={1920} height={1080}>
      <Button>{`Press ${id}`}</Button>
      <Select
        y={100}
        label={`Letter ${id}`}
        value={value}
        onChange={setValue}
        options={[
          { value: 'a', label: `Option A ${id}` },
          { value: 'b', label: `Option B ${id}` },
        ]}
      />
      <Checkbox y={200} label={`Agree ${id}`} checked={false} />
      <Menu
        visible
        anchor={anchor}
        items={[{ label: `Open ${id}` }, { label: `Close ${id}` }]}
      />
      <Alert
        visible
        title={`Leave ${id}?`}
        message={`Unsaved changes are lost ${id}`}
        confirmLabel={`OK ${id}`}
      />
      <Toast
        visible
        message={`Saved ${id}`}
        actionLabel={`Undo ${id}`}
        duration={0}
      />
      <Tooltip visible anchor={anchor} label={`Hint ${id}`} />
      <Text>{`Plain ${id}`}</Text>
    </view>
  );
}

/** Every size the primitives drew, read off the scene. */
function measure(id: number) {
  return {
    menuFont: textNode(`Open ${id}`).fontSize,
    menuRow: textNode(`Open ${id}`).parent!.height,
    alertTitle: textNode(`Leave ${id}?`).fontSize,
    alertMessage: textNode(`Unsaved changes are lost ${id}`).fontSize,
    alertAction: byLabel(`OK ${id}`).height,
    alertActionFont: textNode(`OK ${id}`).fontSize,
    toastFont: textNode(`Saved ${id}`).fontSize,
    toastAction: byLabel(`Undo ${id}`).height,
    toastActionFont: textNode(`Undo ${id}`).fontSize,
    tooltipFont: textNode(`Hint ${id}`).fontSize,
    button: textNode(`Press ${id}`).parent!.height,
    buttonFont: textNode(`Press ${id}`).fontSize,
    select: byLabel(`Letter ${id}`).height,
    selectFont: textNode(`Option A ${id}`).fontSize,
    checkbox: byLabel(`Agree ${id}`).height,
    checkboxFont: textNode(`Agree ${id}`).fontSize,
  };
}

v.describe('primitives take the family sizes', () => {
  v.it.each(FAMILIES)(
    '$target: type and control heights are the family tokens',
    async (family) => {
      setCapabilities(family.target);
      setViewport(family.width, family.height);
      const id = ++mounts;
      const dispose = renderer.render(() => <Everything id={id} />);
      try {
        await waitForUpdate();
        const theme = themeOutside();
        v.expect(theme.typography).toMatchObject({
          body: family.body,
          label: family.label,
          title: family.title,
        });
        v.expect(theme.metrics).toMatchObject({
          controlHeight: family.control,
          rowHeight: family.control,
          menuWidth: family.menu,
        });
        const { body, label, title, control } = family;
        v.expect(measure(id)).toEqual({
          menuFont: body,
          menuRow: control,
          alertTitle: title,
          alertMessage: body,
          alertAction: control,
          alertActionFont: body,
          toastFont: body,
          toastAction: control,
          toastActionFont: body,
          tooltipFont: label,
          button: control,
          buttonFont: body,
          select: control,
          selectFont: body,
          checkbox: control,
          checkboxFont: body,
        });
        // The menu is a menu's width where the room has it, and an alert
        // the family's dialog width.
        const panel = findAll(
          renderer.rootNode,
          (node) => node.role === 'menu',
        )[0]!;
        v.expect(panel.width).toBe(Math.min(family.menu, family.width - 16));
        v.expect(textNode(`Leave ${id}?`).parent!.width).toBe(
          Math.min(
            theme.metrics.dialogWidth,
            family.width - 2 * theme.metrics.gutter,
          ),
        );
      } finally {
        dispose();
      }
    },
  );

  v.it.each(FAMILIES)(
    '$target: the OS text scale grows the type and the rows with it',
    async (family) => {
      setCapabilities(family.target);
      setViewport(family.width, family.height);
      setTextScale(1.5);
      const id = ++mounts;
      const dispose = renderer.render(() => <Everything id={id} />);
      try {
        await waitForUpdate();
        const body = Math.round(family.body * 1.5);
        const label = Math.round(family.label * 1.5);
        const title = Math.round(family.title * 1.5);
        const control = themeOutside().metrics.controlHeight;
        v.expect(control).toBeGreaterThan(family.control);
        v.expect(measure(id)).toEqual({
          menuFont: body,
          menuRow: control,
          alertTitle: title,
          alertMessage: body,
          alertAction: control,
          alertActionFont: body,
          toastFont: body,
          toastAction: control,
          toastActionFont: body,
          tooltipFont: label,
          button: control,
          buttonFont: body,
          select: control,
          selectFont: body,
          checkbox: control,
          checkboxFont: body,
        });
      } finally {
        dispose();
      }
    },
  );

  v.it(
    'a control without a width stays inside the safe room at a large text size',
    async () => {
      // iPhone SE at the largest text size: a menu's width is 750, the
      // screen 320 with 16-unit gutters.
      setCapabilities('ios');
      setViewport(320, 568);
      setTextScale(3);
      const id = ++mounts;
      const dispose = renderer.render(() => <Everything id={id} />);
      try {
        await waitForUpdate();
        v.expect(themeOutside().metrics.menuWidth).toBe(750);
        const room = 320 - 2 * 16;
        v.expect(byLabel(`Letter ${id}`).width).toBe(room);
        v.expect(byLabel(`Agree ${id}`).width).toBe(room);
        // Where the room has it, the width is still a menu's.
        setTextScale(1);
        await waitForUpdate();
        v.expect(byLabel(`Letter ${id}`).width).toBe(250);
        v.expect(byLabel(`Agree ${id}`).width).toBe(250);
      } finally {
        dispose();
      }
    },
  );

  v.it('a theme that sets a size keeps it on every family', async () => {
    const brand = defineTheme({ typography: { title: 40 } });
    setCapabilities('roku');
    const id = ++mounts;
    const dispose = renderer.render(() => (
      <ThemeProvider theme={brand}>
        <Text size="title">{`Title ${id}`}</Text>
        <Text>{`Body ${id}`}</Text>
      </ThemeProvider>
    ));
    try {
      await waitForUpdate();
      v.expect(textNode(`Title ${id}`).fontSize).toBe(40);
      v.expect(textNode(`Body ${id}`).fontSize).toBe(29);
      setTextScale(1.5);
      await waitForUpdate();
      v.expect(textNode(`Title ${id}`).fontSize).toBe(60);
      v.expect(textNode(`Body ${id}`).fontSize).toBe(44);
    } finally {
      dispose();
    }
  });
});

v.describe('the theme is read live', () => {
  v.it(
    'a theme change recolours what mounted primitives draw as props',
    async () => {
      const [theme, setTheme] = createSignal<Theme>(darkTheme);
      const id = ++mounts;
      const warn = v.vi.spyOn(console, 'warn');
      const dispose = renderer.render(() => (
        <ThemeProvider theme={theme}>
          <Everything id={id} />
        </ThemeProvider>
      ));
      try {
        await waitForUpdate();
        const read = () => ({
          text: textNode(`Plain ${id}`).color,
          menuLabel: textNode(`Open ${id}`).color,
          alertPanel: textNode(`Leave ${id}?`).parent!.color,
          alertTitle: textNode(`Leave ${id}?`).color,
          toast: textNode(`Saved ${id}`).parent!.color,
          tooltip: byLabel(`Hint ${id}`).color,
          tooltipLabel: textNode(`Hint ${id}`).color,
          trigger: byLabel(`Letter ${id}`).color,
          checkboxLabel: textNode(`Agree ${id}`).color,
        });
        const expected = (t: Theme) => ({
          text: t.colors.text,
          menuLabel: t.colors.text,
          alertPanel: t.colors.surfaceRaised,
          alertTitle: t.colors.text,
          toast: t.colors.surfaceRaised,
          tooltip: t.colors.text,
          tooltipLabel: t.colors.background,
          trigger: t.colors.surfaceRaised,
          checkboxLabel: t.colors.text,
        });
        v.expect(read()).toEqual(expected(darkTheme));
        setTheme(lightTheme);
        await waitForUpdate();
        v.expect(read()).toEqual(expected(lightTheme));
        // A Button's label follows the theme's type size.
        v.expect(textNode(`Press ${id}`).fontSize).toBe(14);
        setTheme(defineTheme({ typography: { body: 40 } }, lightTheme));
        await waitForUpdate();
        v.expect(textNode(`Press ${id}`).fontSize).toBe(40);
        v.expect(textNode(`Open ${id}`).fontSize).toBe(40);
        // No control sets its write-once style again.
        v.expect(
          warn.mock.calls.filter(([message]) =>
            String(message).startsWith('Style already set'),
          ),
        ).toEqual([]);
      } finally {
        warn.mockRestore();
        dispose();
      }
    },
  );

  v.it('a family or text-scale change resizes mounted primitives', async () => {
    const [family, setFamily] = createSignal<UiFamily>('desktop');
    const id = ++mounts;
    const dispose = renderer.render(() => (
      <ThemeProvider family={family()}>
        <Everything id={id} />
      </ThemeProvider>
    ));
    try {
      await waitForUpdate();
      v.expect(measure(id)).toMatchObject({
        button: 32,
        buttonFont: 14,
        menuRow: 32,
        alertTitle: 20,
      });
      setFamily('tv');
      await waitForUpdate();
      v.expect(measure(id)).toMatchObject({
        button: 72,
        buttonFont: 29,
        menuRow: 72,
        alertTitle: 38,
      });
      setTextScale(2);
      await waitForUpdate();
      v.expect(measure(id)).toMatchObject({
        buttonFont: 58,
        menuFont: 58,
        alertTitle: 76,
      });
    } finally {
      dispose();
    }
  });

  // Styles are write-once (Config.lockStyles): a control's resting and
  // $focus colours live in its `style` and keep the first theme's values.
  v.it.todo(
    "a Button's resting and $focus colours follow a theme change: needs layout core-engine-11",
  );
});

v.describe('overlays under an app design size', () => {
  function Designed(props: { children: JSX.Element }): JSX.Element {
    return (
      <AppScope.Provider
        value={{ plugins: {}, designSize: { width: 1920, height: 1080 } }}
      >
        {props.children}
      </AppScope.Provider>
    );
  }

  v.it('draw in window units; a Screen draws in design units', async () => {
    // A 720p TV: the 1920x1080 design is drawn at two thirds.
    setCapabilities('roku');
    setViewport(1280, 720);
    const id = ++mounts;
    const dispose = renderer.render(() => (
      <Designed>
        <Screen>
          <Button>{`Inside the screen ${id}`}</Button>
        </Screen>
        <Menu visible anchor={anchor} items={[{ label: `Row ${id}` }]} />
        <Sheet visible label={`Sheet ${id}`}>
          <Text>{`In the sheet ${id}`}</Text>
        </Sheet>
      </Designed>
    ));
    try {
      await waitForUpdate();
      const third = (value: number) => Math.round((value * 2) / 3);
      // The screen's button is in design units and scaled with the column.
      const button = textNode(`Inside the screen ${id}`).parent!;
      v.expect(button.height).toBe(72);
      v.expect(textNode(`Inside the screen ${id}`).fontSize).toBe(29);
      v.expect(button.parent!.scale).toBeCloseTo(2 / 3);
      // The menu draws at the window's origin: its sizes are two thirds,
      // so it reads as large as the screen it covers.
      v.expect(textNode(`Row ${id}`).fontSize).toBe(third(29));
      v.expect(textNode(`Row ${id}`).parent!.height).toBe(third(72));
      // So does what an app puts in a sheet.
      v.expect(textNode(`In the sheet ${id}`).fontSize).toBe(third(29));
      v.expect(textNode(`Sheet ${id}`).fontSize).toBe(third(38));
    } finally {
      dispose();
    }
  });

  v.it(
    'a Screen inside a portal draws in design units, not twice scaled',
    async () => {
      setCapabilities('roku');
      setViewport(1280, 720);
      const id = ++mounts;
      const dispose = renderer.render(() => (
        <Designed>
          <Modal visible label={`Modal ${id}`}>
            <Screen>
              <Button>{`In a modal screen ${id}`}</Button>
            </Screen>
          </Modal>
        </Designed>
      ));
      try {
        await waitForUpdate();
        // The modal's Screen scales its column by two thirds, as the app's
        // does: what is in it is in design units.
        const label = textNode(`In a modal screen ${id}`);
        v.expect(label.parent!.parent!.scale).toBeCloseTo(2 / 3);
        v.expect(label.fontSize).toBe(29);
        v.expect(label.parent!.height).toBe(72);
      } finally {
        dispose();
      }
    },
  );

  v.it('the factor is 1 when the design is the window', async () => {
    setCapabilities('roku');
    setViewport(1920, 1080);
    const id = ++mounts;
    const dispose = renderer.render(() => (
      <Designed>
        <Menu visible anchor={anchor} items={[{ label: `Row ${id}` }]} />
      </Designed>
    ));
    try {
      await waitForUpdate();
      v.expect(textNode(`Row ${id}`).fontSize).toBe(29);
      v.expect(textNode(`Row ${id}`).parent!.height).toBe(72);
    } finally {
      dispose();
    }
  });
});
