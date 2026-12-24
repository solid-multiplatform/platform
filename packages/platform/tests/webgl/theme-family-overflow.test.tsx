// Every control and overlay the theme sizes, at each UI family and at large
// OS text sizes, keeps its text and its targets on the screen and inside its
// panel once the real renderer has measured the text (the overflow audit,
// tests/verify/overflow.ts). A control without a width sits at the family's
// gutter, where a screen puts it.
import * as v from 'vitest';
import {
  formatOverflowFinding,
  isElementNode,
  rootNode,
} from '@solid-multiplatform/platform';
import {
  Alert,
  Checkbox,
  DatePicker,
  Drawer,
  GestureAlternatives,
  ListState,
  Menu,
  RadioGroup,
  Select,
  Sheet,
  Toast,
  Tooltip,
} from '@solid-multiplatform/platform/primitives';
import { Button } from '@solid-multiplatform/platform/app';
import type { JSX } from 'solid-js';
import { setCapabilities } from '../../src/sdk/capabilities';
import { setTextScale } from '../../src/sdk/i18n';
import { useTheme } from '../../src/sdk/theme';
import { updateViewport, zeroInsets } from '../../src/sdk/viewport';
import { auditScreen } from '../verify/overflow';
import { profile, type Profile, type ProfileId } from '../verify/profiles';
import { render, settle } from './setup';

const PROFILES: ProfileId[] = [
  'phone-se',
  'android-phone',
  'phone-landscape',
  'tablet',
  'tv-720',
  'tv-1080',
  'desktop-narrow',
];

// Android's largest font scale is 2; iOS's largest accessibility body size
// is about three times the default.
const SCALES = [1, 2, 3];

/** A control placed where a screen would: at the family's gutter. */
function AtGutter(props: {
  p: Profile;
  children: (at: { x: number; y: number }) => JSX.Element;
}): JSX.Element {
  const gutter = useTheme().metrics.gutter;
  return props.children({
    x: props.p.safe.left + gutter,
    y: props.p.safe.top + gutter,
  });
}

const anchorOf = (p: Profile) => ({
  x: p.safe.left + 20,
  y: p.safe.top + 20,
  width: 100,
  height: 40,
});

const CASES: Record<string, (p: Profile) => JSX.Element> = {
  button: (p) => (
    <AtGutter p={p}>
      {(at) => (
        <view {...at}>
          <Button>Continue</Button>
        </view>
      )}
    </AtGutter>
  ),
  select: (p) => (
    <AtGutter p={p}>
      {(at) => (
        <Select
          {...at}
          label="Quality"
          value="a"
          options={[{ value: 'a', label: 'Automatic quality' }]}
        />
      )}
    </AtGutter>
  ),
  checkbox: (p) => (
    <AtGutter p={p}>
      {(at) => <Checkbox {...at} label="Show subtitles" checked={false} />}
    </AtGutter>
  ),
  radioGroup: (p) => (
    <AtGutter p={p}>
      {(at) => (
        <RadioGroup
          {...at}
          label="Size"
          value="a"
          options={[
            { value: 'a', label: 'Small' },
            { value: 'b', label: 'Large' },
          ]}
        />
      )}
    </AtGutter>
  ),
  gestureAlternatives: (p) => (
    <AtGutter p={p}>
      {(at) => (
        <GestureAlternatives
          {...at}
          actions={[
            { label: 'Delete', onPress() {} },
            { label: 'Archive', onPress() {} },
          ]}
        />
      )}
    </AtGutter>
  ),
  tooltipAndToast: (p) => (
    <>
      <Tooltip visible anchor={anchorOf(p)} label="Opens the library" />
      <Toast visible message="Saved" actionLabel="Undo" duration={0} />
    </>
  ),
  menu: (p) => (
    <Menu
      visible
      anchor={anchorOf(p)}
      items={[
        { label: 'Open in a new window', checked: true },
        { label: 'Rename' },
        { label: 'Delete' },
      ]}
    />
  ),
  alert: () => (
    <Alert
      visible
      title="Delete this conversation?"
      message="Everything in it is removed from all your devices. This cannot be undone."
      confirmLabel="Delete"
      destructive
    />
  ),
  listState: () => <ListState status="error" actionLabel="Try again" />,
  drawer: () => (
    <Drawer visible label="Navigation" title="Library">
      <view />
    </Drawer>
  ),
  sheet: () => (
    <Sheet visible label="Options" title="Sharing options">
      <view />
    </Sheet>
  ),
  datePicker: () => (
    <DatePicker visible title="Pick a date" value={new Date(2026, 11, 24)} />
  ),
};

v.afterEach(() => {
  setCapabilities('web');
  setTextScale(1);
  updateViewport({
    width: 1920,
    height: 1080,
    scale: 1,
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion: false,
    fixedScene: true,
  });
});

for (const [name, build] of Object.entries(CASES))
  for (const id of PROFILES)
    v.test(
      `${name} at ${id}: nothing overflows at text scales ${SCALES.join(', ')}`,
      async () => {
        const p = profile(id);
        const found: string[] = [];
        for (const scale of SCALES) {
          setCapabilities(p.target);
          setTextScale(scale);
          // The scene stays 1920x1080; the host publishes the profile's
          // window, which is all a control reads.
          updateViewport({
            width: p.width,
            height: p.height,
            scale: 1,
            safeArea: p.safe,
            keyboardInset: 0,
            reducedMotion: true,
            fixedScene: true,
          });
          const before = new Set(rootNode.children);
          const dispose = render(() => build(p));
          try {
            await settle();
            // A modal's scrim and a drawer's panel cover the window under the
            // status bar on purpose: the safe-area rule is not this test's.
            const report = auditScreen({
              profile: p,
              rules: { unsafe: false },
            });
            for (const finding of report.findings)
              found.push(`x${scale} ${formatOverflowFinding(finding)}`);
          } finally {
            dispose();
            // Disposing a root leaves its nodes in the scene: take them out.
            for (const child of rootNode.children.slice())
              if (!before.has(child) && isElementNode(child)) {
                rootNode.removeChild(child);
                child.destroy();
              }
            await settle();
          }
        }
        v.expect(found).toEqual([]);
      },
    );
