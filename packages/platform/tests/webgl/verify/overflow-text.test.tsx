/**
 * The overflow audit's `text-overflow` rule on real text: the WebGL
 * renderer's measured lines (SDF, Lato) against the text's box. jsdom
 * measures nothing, so this rule is only provable here.
 *
 *   npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/overflow-text.test.tsx
 */
import * as v from 'vitest';
import {
  Config,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { resetOverflowAudit } from '../../../src/core/overflowAudit.ts';
import { render, settle } from '../setup.js';
import { auditScreen } from '../../verify/overflow.ts';

/** Disposing a root leaves its nodes in the scene: take them out. */
async function unmount(dispose: () => void, panel: ElementNode) {
  dispose();
  rootNode.removeChild(panel);
  panel.destroy();
  await settle();
}

/** 40 characters with nowhere to break. */
const WORD = 'Pneumonoultramicroscopicsilicovolcanocon';

v.test(
  'an unbreakable word wider than its contained box is text-overflow',
  async () => {
    v.expect(WORD.length).toBe(40);
    let label!: ElementNode;
    let panel!: ElementNode;
    const dispose = render(() => (
      <view
        ref={panel}
        x={100}
        y={100}
        width={600}
        height={200}
        color={0x000000ff}
      >
        <text
          ref={label}
          contain="width"
          width={200}
          wordBreak="overflow"
          fontSize={30}
        >
          {/* The WebGL layout splits a first word wider than the line in
            every mode (TextLayout.ts, as 1.10 did); 'overflow' lets a word
            run past the bound when it follows another on the line. */}
          {'A ' + WORD}
        </text>
      </view>
    ));
    await settle();

    const report = auditScreen({ root: panel, rules: { spill: false } });
    const found = report.findings.filter((f) => f.rule === 'text-overflow');
    v.expect(found.map((f) => f.path)).toEqual(['text']);
    const finding = found[0]!;
    v.expect(finding.node).toBe(label);
    // The box is the 200-wide bound; the ink runs far past its right edge.
    v.expect(finding.bounds.x).toBeCloseTo(100, 3);
    v.expect(finding.bounds.width).toBeCloseTo(200, 3);
    v.expect(finding.by.right).toBeGreaterThan(200);
    v.expect(finding.by.left).toBe(0);
    v.expect(report.textUnmeasured).toBe(0);

    await unmount(dispose, panel);
  },
);

v.test(
  'the development audit reports the text once it is measured',
  async () => {
    // The text is measured in a frame after the flush that mounted it; its
    // `loaded` event lays its flex parent out again outside phase 2, and the
    // next flush audits that layout.
    Config.overflowAudit = 'warn';
    resetOverflowAudit();
    const warn = v.vi.spyOn(console, 'warn').mockImplementation(() => {});
    let panel!: ElementNode;
    const dispose = render(() => (
      <view
        ref={panel}
        x={100}
        y={100}
        width={600}
        height={200}
        color={0x000000ff}
        display="flex"
      >
        <text contain="width" width={200} wordBreak="overflow" fontSize={30}>
          {'A ' + WORD}
        </text>
      </view>
    ));
    try {
      await settle();
      const messages = warn.mock.calls.map((call) => String(call[0]));
      v.expect(
        messages.filter((m) => m.includes('overflows its text box')),
      ).toHaveLength(1);
      v.expect(messages[0]).toMatch(
        /^\[overflow\] text "A Pneumono.*" overflows its text box by \d+ right: box 100,100 \d+x\d+ at text$/,
      );
    } finally {
      warn.mockRestore();
      Config.overflowAudit = false;
      resetOverflowAudit();
      await unmount(dispose, panel);
    }
  },
);

v.test('wrapped text inside its box reports nothing', async () => {
  let panel!: ElementNode;
  const dispose = render(() => (
    <view
      ref={panel}
      x={100}
      y={100}
      width={600}
      height={400}
      color={0x000000ff}
    >
      <text contain="width" width={200} fontSize={30}>
        Normal words wrap onto as many lines as they need inside the box.
      </text>
    </view>
  ));
  await settle();

  const report = auditScreen({ root: panel });
  v.expect(report.findings.map((f) => `${f.rule}:${f.path}`)).toEqual([]);
  v.expect(report.textUnmeasured).toBe(0);
  v.expect(report.visited).toBe(2);

  await unmount(dispose, panel);
});
