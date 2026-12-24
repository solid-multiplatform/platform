/**
 * TextField on real text (WebGL, SDF Lato): a value wider than the field
 * stays one line, unwrapped and uncut, with its end at the end of the
 * clipping value box; the label is cut to the content width with `…`; and
 * nothing the overflow audit reads escapes the field. jsdom measures no
 * text, so the measured widths and the `loaded` relayout are proven here.
 *
 *   npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/textfield.test.tsx
 */
import * as v from 'vitest';
import {
  formatOverflowFinding,
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { TextField } from '../../src/primitives/TextField.tsx';
import { setCapabilities } from '../../src/sdk/capabilities.ts';
import { setTextScale } from '../../src/sdk/i18n.ts';
import { useTheme } from '../../src/sdk/theme.tsx';
import { updateViewport, zeroInsets } from '../../src/sdk/viewport.ts';
import { render, settle } from './setup.js';
import { auditScreen } from '../verify/overflow.ts';
import { profile, type ProfileId } from '../verify/profiles.ts';

v.test(
  'a long value shows its end inside the value box, and the label ends in …',
  async () => {
    let panel!: ElementNode;
    const dispose = render(() => (
      <view
        ref={panel}
        x={100}
        y={100}
        width={700}
        height={400}
        color={0x101418ff}
      >
        <TextField
          label="An address label much longer than the field it names"
          value={'someone.with.a.long.name@' + 'example'.repeat(12) + '.org'}
          width={300}
        />
        <view y={120}>
          <TextField
            label="Password"
            password
            value={'p'.repeat(40)}
            width={300}
          />
        </view>
      </view>
    ));
    await settle();

    const fields: ElementNode[] = [];
    const collect = (node: ElementNode) => {
      for (const child of node.children as ElementNode[]) {
        if (child.role === 'textbox') fields.push(child);
        else collect(child);
      }
    };
    collect(panel);
    v.expect(fields).toHaveLength(2);
    for (const field of fields) {
      const label = field.children[0] as ElementNode;
      const box = field.children[1] as ElementNode;
      const line = box.children[0] as ElementNode;
      const text = line.children[0] as ElementNode;
      const content = field.width - 2 * box.x;
      v.expect(box.width).toBe(content);
      // One line, never wrapped or cut: the value is drawn whole and slides.
      v.expect((text.lng as { maxWidth: number }).maxWidth || 0).toBe(0);
      v.expect(text.height).toBeLessThan(box.height + 1);
      v.expect(text.width).toBeGreaterThan(content);
      v.expect(line.width).toBeCloseTo(text.width, 3);
      v.expect(line.x + text.width).toBeCloseTo(box.width, 3);
      // The label is cut to the content width with the suffix.
      v.expect(label.maxLines).toBe(1);
      v.expect(label.width).toBeLessThanOrEqual(content);
    }

    const report = auditScreen({ root: panel });
    v.expect(report.findings.map((f) => `${f.rule}:${f.path}`)).toEqual([]);
    v.expect(report.textUnmeasured).toBe(0);

    dispose();
    rootNode.removeChild(panel);
    panel.destroy();
    await settle();
  },
);

// Every UI family at large OS text sizes: a field with no width sits at the
// family's gutter, as a screen puts it, and nothing it draws leaves its box
// or the window (the sweep tests/webgl/theme-family-overflow runs over the
// other controls).
const PROFILES: ProfileId[] = [
  'phone-se',
  'android-phone',
  'phone-landscape',
  'tablet',
  'tv-720',
  'tv-1080',
  'desktop-narrow',
];

v.describe('at every UI family and text scale', () => {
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

  // One field at a time, as theme-family-overflow places one control: three
  // fields at text scale 3 are taller than a landscape phone.
  const FIELDS = {
    value: () => (
      <TextField
        label="The e-mail address you signed up with"
        value={'someone.with.a.long.name@' + 'example'.repeat(6) + '.org'}
      />
    ),
    password: () => (
      <TextField label="Password" password value={'p'.repeat(40)} />
    ),
    placeholder: () => (
      <TextField label="Search" placeholder="Titles, people and genres" />
    ),
  };

  for (const id of PROFILES)
    v.test(
      `${id}: a default field stays inside the window and its box`,
      async () => {
        const p = profile(id);
        const found: string[] = [];
        for (const [name, build] of Object.entries(FIELDS))
          for (const scale of [1, 2, 3]) {
            setCapabilities(p.target);
            setTextScale(scale);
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
            const dispose = render(() => {
              const gutter = useTheme().metrics.gutter;
              return (
                <view x={p.safe.left + gutter} y={p.safe.top + gutter}>
                  {build()}
                </view>
              );
            });
            try {
              await settle();
              const report = auditScreen({
                profile: p,
                rules: { unsafe: false },
              });
              for (const finding of report.findings)
                found.push(
                  `${name} x${scale} ${formatOverflowFinding(finding)}`,
                );
              if (report.textUnmeasured !== 0)
                found.push(
                  `${name} x${scale} ${report.textUnmeasured} unmeasured`,
                );
            } finally {
              dispose();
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
});
