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
import { rootNode, type ElementNode } from '@solid-multiplatform/platform';
import { TextField } from '../../src/primitives/TextField.tsx';
import { render, settle } from './setup.js';
import { auditScreen } from '../verify/overflow.ts';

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
