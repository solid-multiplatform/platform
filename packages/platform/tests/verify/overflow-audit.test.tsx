/**
 * The overflow audit (src/core/overflowAudit.ts): its geometry (invariants
 * I1-I7 of the verify design, section 2.3), its keys, the test helpers in
 * tests/verify/overflow.ts and the development hook at the end of the layout
 * flush. jsdom measures text as 0x0, so texts here are given their box with
 * `contain: 'both'`; text-overflow runs in tests/webgl/verify.
 */
import * as v from 'vitest';
import { createSignal, For, type JSX } from 'solid-js';
import {
  auditOverflow,
  Config,
  formatOverflowFinding,
  isElementNode,
  rootNode,
  type ElementNode,
  type OverflowReport,
} from '@solid-multiplatform/platform';
import { Column, Row } from '@solid-multiplatform/platform/primitives';
import {
  devOverflowAuditStats,
  resetOverflowAudit,
  runDevOverflowAudit,
} from '../../src/core/overflowAudit.ts';
import { renderer } from '../setup.js';
import {
  auditScreen,
  expectNoOverflow,
  overflowKeys,
  runOverflowMatrix,
} from './overflow.ts';
import {
  applyProfile,
  CORE_PROFILES,
  PROFILES,
  profile,
  safeAreaOf,
} from './profiles.ts';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const settle = async () => {
  await flush();
  await flush();
};
const noop = () => {};

let dispose: (() => void) | undefined;
async function mount(view: () => JSX.Element): Promise<void> {
  dispose = renderer.render(view);
  await settle();
}
/** Disposing leaves the nodes in the scene the unit project shares. */
function unmount(): void {
  dispose?.();
  dispose = undefined;
  for (const child of [...rootNode.children]) {
    rootNode.removeChild(child);
    (child as ElementNode).destroy?.();
  }
}
v.afterEach(() => {
  unmount();
  Config.overflowAudit = false;
  resetOverflowAudit();
});

/** A text with its box set (jsdom does not measure text). */
const Label = (props: {
  x?: number;
  y?: number;
  width: number;
  height?: number;
  id?: string;
  text?: string;
}) => (
  <text
    id={props.id}
    x={props.x ?? 0}
    y={props.y ?? 0}
    contain="both"
    width={props.width}
    height={props.height ?? 30}
  >
    {props.text ?? 'Label'}
  </text>
);

const rules = (report: OverflowReport) =>
  report.findings.map((f) =>
    `${f.rule}:${f.path} by ${f.by.top},${f.by.right},${f.by.bottom},${f.by.left}`.replace(
      ' by 0,0,0,0',
      '',
    ),
  );

const FULL_HD = { x: 0, y: 0, width: 1920, height: 1080 };

v.describe('overflow audit: geometry', () => {
  v.it(
    '(a) at every profile, a full-width target fits and one unit more is cut off by 1',
    async () => {
      for (const p of PROFILES) {
        const restore = applyProfile(p);
        const [width, setWidth] = createSignal(p.width);
        try {
          await mount(() => (
            <view
              y={safeAreaOf(p).top}
              width={width()}
              height={40}
              onEnter={noop}
            />
          ));
          const fits = auditScreen({ profile: p, rules: { unsafe: false } });
          v.expect(rules(fits), p.id).toEqual([]);
          setWidth(p.width + 1);
          await settle();
          const wider = auditScreen({ profile: p, rules: { unsafe: false } });
          v.expect(rules(wider), p.id).toEqual(['cut-off:target by 0,1,0,0']);
          v.expect(wider.findings[0]!.by, p.id).toEqual({
            top: 0,
            right: 1,
            bottom: 0,
            left: 0,
          });
        } finally {
          unmount();
          restore();
        }
      }
    },
  );

  v.it(
    '(b) text past a clip is cut off; a coloured rectangle there is not (I7)',
    async () => {
      await mount(() => (
        <view width={300} height={100} clipping>
          <Label x={150} width={200} />
          <view x={150} y={40} width={200} height={30} color={0xff0000ff} />
        </view>
      ));
      const { findings } = auditScreen();
      v.expect(findings.map((f) => f.rule)).toEqual(['cut-off']);
      v.expect(findings[0]!.path).toBe('text');
      v.expect(findings[0]!.by).toEqual({
        top: 0,
        right: 50,
        bottom: 0,
        left: 0,
      });
      v.expect(findings[0]!.rect).toEqual({
        x: 150,
        y: 0,
        width: 200,
        height: 30,
      });
      v.expect(findings[0]!.bounds).toEqual({
        x: 0,
        y: 0,
        width: 300,
        height: 100,
      });
    },
  );

  v.it(
    '(c) text that leaves an unclipped coloured panel spills; overflow visible ends the panel',
    async () => {
      const [visible, setVisible] = createSignal(false);
      await mount(() => (
        <view
          x={100}
          y={100}
          width={300}
          height={200}
          color={0x333333ff}
          overflow={visible() ? 'visible' : undefined}
        >
          <Label x={250} width={100} />
          <Label y={50} width={100} />
        </view>
      ));
      const spill = auditScreen();
      v.expect(rules(spill)).toEqual(['spill:text by 0,50,0,0']);
      v.expect(spill.findings[0]!.by.right).toBe(50);
      setVisible(true);
      await settle();
      v.expect(rules(auditScreen())).toEqual([]);
    },
  );

  v.it(
    '(d) scroll axes: past the main axis is not reported, past the cross axis is',
    async () => {
      const item = (height = 40) => (
        <view width={200} height={height} onEnter={noop} />
      );
      // The Row fallback: Row carries no scroll prop and scrolls on x.
      await mount(() => (
        <view width={300} height={100} clipping>
          <Row y={10}>
            {item()}
            {item()}
            {item(120)}
          </Row>
        </view>
      ));
      const row = auditScreen();
      v.expect(rules(row)).toEqual(['cut-off:target by 0,0,30,0']);
      v.expect(row.findings[0]!.by).toEqual({
        top: 0,
        right: 0,
        bottom: 30,
        left: 0,
      });
      unmount();

      // A plain view with an explicit scroll axis, its content placed by hand.
      await mount(() => (
        <view width={300} height={100} clipping>
          <view scrollAxis="x" width={300} height={100}>
            <view x={0} width={200} height={40} onEnter={noop} />
            <view x={400} width={200} height={40} onEnter={noop} />
            <view x={-500} y={50} width={200} height={60} onEnter={noop} />
          </view>
        </view>
      ));
      const plain = auditScreen();
      v.expect(rules(plain)).toEqual(['cut-off:target by 0,0,10,0']);
      v.expect(plain.findings[0]!.by).toEqual({
        top: 0,
        right: 0,
        bottom: 10,
        left: 0,
      });
      unmount();

      // A Row that clips its own fixed box moves the clip with its content
      // when it scrolls, so what lies past the box is never shown: its own
      // clip bounds the scroll axis again. 5 x 100 with the Row's gap of 30
      // in a 300-wide box: the last three are cut off by 60, 190 and 320.
      await mount(() => (
        <Row width={300} height={40} clipping flexBoundary="fixed">
          {[1, 2, 3, 4, 5].map(() => (
            <view width={100} height={40} onEnter={noop} />
          ))}
        </Row>
      ));
      v.expect(auditScreen().findings.map((f) => f.by.right)).toEqual([
        60, 190, 320,
      ]);
    },
  );

  v.it('a 100-deep chain composes every level', async () => {
    const nest = (n: number): JSX.Element =>
      n === 0 ? (
        <view x={-150} width={10} height={10} onEnter={noop} />
      ) : (
        <view x={1} width={1000} height={1000}>
          {nest(n - 1)}
        </view>
      );
    await mount(() => (
      <view width={1000} height={1000} clipping>
        {nest(100)}
      </view>
    ));
    const report = auditScreen();
    v.expect(report.visited).toBe(103);
    v.expect(rules(report)).toEqual(['cut-off:target by 0,0,0,50']);
  });

  v.it(
    '(e) clipping margins [top, right, bottom, left] grow the clip',
    async () => {
      const [x, setX] = createSignal(-10);
      await mount(() => (
        <view
          x={100}
          y={100}
          width={200}
          height={100}
          clipping={[10, 10, 10, 10]}
        >
          <view x={x()} y={-10} width={220} height={120} onEnter={noop} />
        </view>
      ));
      v.expect(rules(auditScreen())).toEqual([]);
      setX(-11);
      await settle();
      const { findings } = auditScreen();
      v.expect(rules({ findings } as OverflowReport)).toEqual([
        'cut-off:target by 0,0,0,1',
      ]);
      v.expect(findings[0]!.by).toEqual({
        top: 0,
        right: 0,
        bottom: 0,
        left: 1,
      });
      v.expect(findings[0]!.bounds).toEqual({
        x: 90,
        y: 90,
        width: 220,
        height: 120,
      });
    },
  );

  v.it('(f) scale and rotation apply about the pivot (I3)', async () => {
    const cases: Array<[Record<string, number>, number[]]> = [
      [{ scale: 0.5, pivot: 0.5 }, [150, 125, 100, 50]],
      [{ scale: 0.5, pivot: 0 }, [100, 100, 100, 50]],
      [{ rotation: Math.PI / 2, pivot: 0.5 }, [150, 50, 100, 200]],
      [{ rotation: Math.PI / 2, pivot: 0 }, [0, 100, 100, 200]],
    ];
    for (const [transform, expected] of cases) {
      let node!: ElementNode;
      await mount(() => (
        <view
          ref={node}
          x={100}
          y={100}
          width={200}
          height={100}
          onEnter={noop}
          {...transform}
        />
      ));
      // A 1-unit viewport cuts everything off, so every box is reported.
      const report = auditOverflow(node, {
        viewport: { x: 0, y: 0, width: 1, height: 1 },
        rules: { unsafe: false },
      });
      const rect = report.findings[0]!.rect;
      const label = JSON.stringify(transform);
      v.expect(rect.x, label).toBeCloseTo(expected[0]!, 6);
      v.expect(rect.y, label).toBeCloseTo(expected[1]!, 6);
      v.expect(rect.width, label).toBeCloseTo(expected[2]!, 6);
      v.expect(rect.height, label).toBeCloseTo(expected[3]!, 6);
      unmount();
    }

    // A child inherits its parent's scale about the parent's pivot.
    let child!: ElementNode;
    await mount(() => (
      <view x={100} y={100} width={100} height={100} scale={2} pivot={0}>
        <view ref={child} x={10} y={10} width={20} height={20} onEnter={noop} />
      </view>
    ));
    const nested = auditOverflow(child, {
      viewport: { x: 0, y: 0, width: 1, height: 1 },
    });
    v.expect(nested.findings[0]!.rect).toEqual({
      x: 120,
      y: 120,
      width: 40,
      height: 40,
    });
  });

  v.it(
    '(g) unsafe at phone: text under the status bar, not a background, not text scrolled away',
    async () => {
      const phone = profile('phone');
      const restore = applyProfile(phone);
      try {
        await mount(() => (
          <view width={390} height={844} color={0x101010ff}>
            <Label y={10} width={100} text="Under the bar" />
            <view y={100} width={390} height={600} clipping>
              <Column y={-100} width={390}>
                <Label width={100} text="Scrolled away" />
                <view width={390} height={500} />
              </Column>
            </view>
          </view>
        ));
        const report = auditScreen({ profile: phone });
        v.expect(rules(report)).toEqual(['unsafe:text by 37,0,0,0']);
        v.expect(report.findings[0]!.label).toBe('text "Under the bar"');
        v.expect(report.findings[0]!.by.top).toBe(37);
      } finally {
        restore();
      }
    },
  );

  v.it(
    '(g2) unsafe: a target edge to edge across the safe area is judged by what it holds',
    async () => {
      const phone = profile('phone');
      const restore = applyProfile(phone);
      try {
        await mount(() => (
          <view width={390} height={844}>
            {/* A modal barrier over the whole screen. */}
            <view
              width={390}
              height={844}
              color={0x000000cc}
              onMouseClick={noop}
            >
              {/* A drawer panel: full height, under both bars. */}
              <view width={300} height={844} onMouseClick={noop}>
                <Label x={16} y={60} width={200} text="Library" />
                <Label x={16} y={20} width={200} text="Under the bar" />
              </view>
            </view>
            {/* A button, not edge to edge, half under the status bar. */}
            <view x={300} y={20} width={60} height={44} onEnter={noop} />
          </view>
        ));
        const report = auditScreen({ profile: phone });
        v.expect(rules(report)).toEqual([
          'unsafe:text by 27,0,0,0',
          'unsafe:target by 27,0,0,0',
        ]);
        v.expect(report.findings[0]!.label).toBe('text "Under the bar"');
      } finally {
        restore();
      }
    },
  );

  v.it('(h) a clipping node under a rotated parent does not clip', async () => {
    const [rotation, setRotation] = createSignal(Math.PI / 2);
    await mount(() => (
      <view width={1000} height={1000} clipping>
        <view x={300} y={300} width={200} height={200} rotation={rotation()}>
          <view width={100} height={100} clipping>
            <Label width={150} />
          </view>
        </view>
      </view>
    ));
    // Judged against the outer clip, which it fits.
    v.expect(rules(auditScreen())).toEqual([]);
    // Unrotated, the inner clip applies and cuts 50 off.
    setRotation(0);
    await settle();
    const { findings } = auditScreen();
    v.expect(findings.map((f) => `${f.rule}:${f.by.right}`)).toEqual([
      'cut-off:50',
    ]);
  });

  v.it(
    '(i) alpha 0, hidden and data.overflowAuditIgnore subtrees are skipped',
    async () => {
      const outside = () => (
        <view x={-100} width={200} height={40} onEnter={noop} />
      );
      let ignored!: ElementNode;
      await mount(() => (
        <view width={300} height={300}>
          <view alpha={0}>{outside()}</view>
          <view hidden>{outside()}</view>
          <view ref={ignored}>{outside()}</view>
        </view>
      ));
      // The DOM backend drops `data` given before render (follow-up for the
      // renderers track); WebGL keeps it. Set it on the rendered node.
      ignored.data = { overflowAuditIgnore: true };
      const report = auditScreen();
      v.expect(rules(report)).toEqual([]);
      v.expect(report.skipped).toBe(3);
    },
  );

  v.it('(j) the walk writes nothing and schedules nothing (I6)', async () => {
    await mount(() => (
      <view width={300} height={100} clipping color={0x202020ff}>
        <Label x={150} width={200} />
        <view
          x={-20}
          y={40}
          width={50}
          height={20}
          onEnter={noop}
          scale={1.5}
        />
        <view
          x={10}
          y={70}
          rotation={0.3}
          width={50}
          height={20}
          clipping={[1, 2, 3, 4]}
        >
          <view width={80} height={10} onEnter={noop} />
        </view>
      </view>
    ));
    const props = [
      'x',
      'y',
      'w',
      'h',
      'width',
      'height',
      'alpha',
      'scaleX',
      'scaleY',
      'rotation',
      'pivotX',
      'pivotY',
      'mountX',
      'mountY',
      'clipping',
      'color',
      'text',
      'maxWidth',
      'maxHeight',
      'data',
    ];
    const snapshot = () => {
      const out: unknown[] = [];
      const visit = (node: ElementNode) => {
        out.push(props.map((p) => node[p]));
        out.push(Object.keys(node).length, Object.keys(node.lng).length);
        for (const child of node.children)
          if (isElementNode(child)) visit(child);
      };
      visit(rootNode);
      return JSON.stringify(out);
    };
    const before = snapshot();
    v.vi.useFakeTimers();
    const microtask = v.vi.spyOn(globalThis, 'queueMicrotask');
    const frame = v.vi.spyOn(globalThis, 'requestAnimationFrame');
    try {
      const report = auditScreen();
      v.expect(report.findings.length).toBeGreaterThan(0);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.expect(microtask).not.toHaveBeenCalled();
      v.expect(frame).not.toHaveBeenCalled();
    } finally {
      microtask.mockRestore();
      frame.mockRestore();
      v.vi.useRealTimers();
    }
    v.expect(snapshot()).toBe(before);
  });

  v.it(
    '(k) keys survive an unnamed wrapper, a sibling and a move of a node with an id',
    async () => {
      const [wrapped, setWrapped] = createSignal(false);
      const [sibling, setSibling] = createSignal(false);
      const [inPanel, setInPanel] = createSignal(false);
      const [x, setX] = createSignal(-20);
      const cta = () => (
        <view id="cta" x={x()} width={60} height={20} onEnter={noop} />
      );
      let card!: ElementNode;
      let panel!: ElementNode;
      await mount(() => (
        <view width={600} height={300}>
          <view ref={card} width={100} height={50} clipping>
            {sibling() && <view width={10} height={10} />}
            {wrapped() ? (
              <view>
                <Label x={50} width={200} />
              </view>
            ) : (
              <Label x={50} width={200} />
            )}
            {!inPanel() && cta()}
          </view>
          <view ref={panel} y={100} width={100} height={50} clipping>
            {inPanel() && cta()}
          </view>
        </view>
      ));
      // Set once rendered: the DOM backend drops componentName given before.
      card.componentName = 'Card';
      panel.componentName = 'Panel';
      const keys = () => overflowKeys('card', 'tv-1080', auditScreen());
      const expected = [
        'card@tv-1080:cut-off:Card/text',
        'card@tv-1080:cut-off:cta',
      ];
      v.expect(keys()).toEqual(expected);
      setWrapped(true);
      await settle();
      v.expect(keys()).toEqual(expected);
      setSibling(true);
      await settle();
      v.expect(keys()).toEqual(expected);
      setInPanel(true);
      setX(-30);
      await settle();
      v.expect(keys()).toEqual(expected);
    },
  );

  v.it(
    'small-target: at phone with minTarget 44, a 30x30 target reports and a 44x44 one does not',
    async () => {
      const p = profile('phone');
      const restore = applyProfile(p);
      const [width, setWidth] = createSignal(30);
      const [height, setHeight] = createSignal(30);
      try {
        await mount(() => (
          <view>
            <view
              x={100}
              y={200}
              width={width()}
              height={height()}
              onMouseClick={noop}
            />
            <Label x={100} y={300} width={20} height={20} />
          </view>
        ));
        const small = auditScreen({ profile: p, minTarget: 44 });
        v.expect(rules(small)).toEqual(['small-target:target by 7,7,7,7']);
        v.expect(small.findings[0]!.rect).toEqual({
          x: 100,
          y: 200,
          width: 30,
          height: 30,
        });
        v.expect(small.findings[0]!.bounds).toEqual({
          x: 93,
          y: 193,
          width: 44,
          height: 44,
        });
        v.expect(formatOverflowFinding(small.findings[0]!)).toBe(
          '[overflow] target is smaller than the minimum target by 7 top, 7 right, 7 bottom, 7 left: box 100,200 30x30 at target',
        );
        // Only when a minimum is given, and the rule can be turned off.
        v.expect(rules(auditScreen({ profile: p }))).toEqual([]);
        v.expect(
          rules(
            auditScreen({
              profile: p,
              minTarget: 44,
              rules: { 'small-target': false },
            }),
          ),
        ).toEqual([]);
        // Either axis is enough; the text beside it is not a target.
        setWidth(120);
        await settle();
        v.expect(rules(auditScreen({ profile: p, minTarget: 44 }))).toEqual([
          'small-target:target by 7,0,7,0',
        ]);
        setWidth(44);
        setHeight(44);
        await settle();
        v.expect(rules(auditScreen({ profile: p, minTarget: 44 }))).toEqual([]);
        // Within the tolerance (1 by default) is not short.
        setWidth(43.5);
        await settle();
        v.expect(rules(auditScreen({ profile: p, minTarget: 44 }))).toEqual([]);
      } finally {
        unmount();
        restore();
      }
    },
  );

  v.it('expectNoOverflow throws the formatted findings', async () => {
    await mount(() => (
      <view width={300} height={100} clipping>
        <Label x={150} width={200} text="Settings" />
      </view>
    ));
    v.expect(() => expectNoOverflow()).toThrowError(
      '1 overflow finding:\n[overflow] text "Settings" cut off by 50 right: box 150,0 200x30 at text',
    );
  });

  v.it(
    'runOverflowMatrix audits an entry at every core profile and leaves the scene empty',
    async () => {
      const before = rootNode.children.length;
      const reports = await runOverflowMatrix({
        id: 'wide-button',
        mount: () => <view y={100} width={1000} height={40} onEnter={noop} />,
      });
      v.expect([...reports.keys()]).toEqual(CORE_PROFILES.map((p) => p.id));
      const keys = [...reports].flatMap(([scope, report]) =>
        overflowKeys('wide-button', scope, report),
      );
      // 1000 wide: cut off below 1000. Across the landscape notch insets it
      // spans the safe area edge to edge, which `unsafe` leaves to its content;
      // at x 0 it starts inside a TV's overscan floor.
      v.expect(keys).toEqual([
        'wide-button@phone-se:cut-off:target',
        'wide-button@phone:cut-off:target',
        'wide-button@phone-landscape:cut-off:target',
        'wide-button@tablet:cut-off:target',
        'wide-button@tv-720:unsafe:target',
        'wide-button@tv-1080:unsafe:target',
        'wide-button@tv-4k:unsafe:target',
      ]);
      v.expect(rootNode.children.length).toBe(before);
    },
  );

  v.it(
    'runOverflowMatrix with animations off audits a scroll run at its target, then turns animations back on',
    async () => {
      // A scroll-role run keeps running under Reduced Motion: only the
      // policy's 'off' lands it, so the drawn scene matches what the audit
      // judges and never depends on timing.
      const [x, setX] = createSignal(0);
      let node!: ElementNode;
      let drawnX = NaN;
      const entry = {
        id: 'scroll-run',
        mount: () => (
          <view
            ref={node}
            x={x()}
            y={100}
            width={100}
            height={40}
            onEnter={noop}
            transition={{ x: { duration: 60_000, role: 'scroll' as const } }}
          />
        ),
        async act() {
          setX(5000);
          await flush();
          drawnX = (node.lng as unknown as { x: number }).x;
        },
      };
      const phone = [profile('phone')];
      const keys = (reports: Map<string, OverflowReport>) =>
        overflowKeys('scroll-run', 'phone', reports.get('phone')!);
      // The audit reads layout targets (core-engine-04), so it judges the run
      // where it lands while the backend still draws it near 0.
      v.expect(keys(await runOverflowMatrix(entry, phone))).toEqual([
        'scroll-run@phone:cut-off:target',
      ]);
      v.expect(drawnX).toBeLessThan(5000);
      setX(0);
      v.expect(
        keys(await runOverflowMatrix(entry, phone, { animations: false })),
      ).toEqual(['scroll-run@phone:cut-off:target']);
      v.expect(drawnX).toBe(5000);
      v.expect(Config.animationsEnabled).toBe(true);
    },
  );
});

v.describe('overflow audit: dev hook', () => {
  const warn = () => v.vi.spyOn(console, 'warn').mockImplementation(noop);

  v.it(
    'dev hook: walks nothing for a flush that laid out nothing',
    async () => {
      Config.overflowAudit = 'warn';
      const spy = warn();
      let leaf!: ElementNode;
      await mount(() => (
        <view width={300} height={100}>
          <view ref={leaf} width={100} height={40} />
        </view>
      ));
      const runs = devOverflowAuditStats.runs;
      leaf.autofocus = true;
      await settle();
      v.expect(devOverflowAuditStats.runs).toBe(runs);
      spy.mockRestore();
    },
  );

  v.it(
    'dev hook: a layout of one rail visits only the rail and its ancestors',
    async () => {
      Config.overflowAudit = 'warn';
      const spy = warn();
      const [items, setItems] = createSignal([1, 2, 3]);
      let rail!: ElementNode;
      const rails = [0, 1, 2];
      await mount(() => (
        <Column width={1000}>
          {rails.map((i) =>
            i === 1 ? (
              <Row ref={rail} width={1000} height={50} flexBoundary="fixed">
                <For each={items()}>
                  {() => <view width={100} height={50} onEnter={noop} />}
                </For>
              </Row>
            ) : (
              <Row width={1000} height={50} flexBoundary="fixed">
                {[1, 2, 3, 4, 5, 6, 7, 8].map(() => (
                  <view width={100} height={50} onEnter={noop} />
                ))}
              </Row>
            ),
          )}
        </Column>
      ));
      resetOverflowAudit();
      setItems([4, 5, 6]);
      await settle();
      let ancestors = 0;
      for (let n = rail.parent; n !== undefined; n = n.parent) ancestors++;
      v.expect(devOverflowAuditStats.runs).toBe(1);
      v.expect(devOverflowAuditStats.roots).toBe(1);
      v.expect(devOverflowAuditStats.visited).toBe(1 + 3 + ancestors);
      spy.mockRestore();
    },
  );

  v.it(
    'dev hook: warns once per new key, never again for unchanged layouts',
    async () => {
      Config.overflowAudit = 'warn';
      const spy = warn();
      const [a, setA] = createSignal([1]);
      const [b, setB] = createSignal([1]);
      const rail = (name: string, items: () => number[]) => (
        <view id={name} width={1000} height={40} clipping>
          <Row width={1000} height={40} flexBoundary="fixed">
            <For each={items()}>
              {() => <view width={100} height={60} onEnter={noop} />}
            </For>
          </Row>
        </view>
      );
      await mount(() => (
        <Column width={1000}>
          {rail('A', a)}
          {rail('B', b)}
        </Column>
      ));
      const messages = () => spy.mock.calls.map((call) => String(call[0]));
      v.expect(messages().filter((m) => m.includes(' cut off '))).toEqual([
        '[overflow] target cut off by 20 bottom: box 0,0 100x60 at A/target',
        '[overflow] target cut off by 20 bottom: box 0,70 100x60 at B/target',
      ]);
      v.expect(spy).toHaveBeenCalledTimes(3); // and the hint, once
      for (const set of [setA, setB, setA, setB]) {
        set([Math.random()]);
        await settle();
      }
      v.expect(devOverflowAuditStats.runs).toBeGreaterThanOrEqual(5);
      v.expect(spy).toHaveBeenCalledTimes(3);
      spy.mockRestore();
    },
  );

  v.it(
    'dev hook: unnamed findings with different content are each warned once',
    async () => {
      Config.overflowAudit = 'warn';
      const spy = warn();
      const [second, setSecond] = createSignal(false);
      const [third, setThird] = createSignal(false);
      const card = (x: number, text: string) => (
        <view width={300} height={40} clipping>
          <Label x={x} width={100} text={text} />
        </view>
      );
      await mount(() => (
        <view display="flex" flexDirection="column" width={1000}>
          {card(250, 'First')}
          {second() && card(260, 'Second')}
          {third() && card(0, 'Third')}
        </view>
      ));
      setSecond(true);
      await settle();
      // Laid out again with both still cut off: no repeat.
      setThird(true);
      await settle();
      v.expect(
        spy.mock.calls
          .map((call) => String(call[0]))
          .filter((m) => m.includes(' cut off ')),
      ).toEqual([
        '[overflow] text "First" cut off by 50 right: box 250,0 100x30 at text',
        '[overflow] text "Second" cut off by 60 right: box 260,40 100x30 at text',
      ]);
      v.expect(devOverflowAuditStats.runs).toBeGreaterThanOrEqual(3);
      spy.mockRestore();
    },
  );

  v.it(
    "dev hook: 'error' logs with console.error and never throws",
    async () => {
      Config.overflowAudit = 'error';
      const error = v.vi.spyOn(console, 'error').mockImplementation(noop);
      await mount(() => (
        <view width={300} height={100} clipping>
          <view display="flex">
            <view width={400} height={40} onEnter={noop} />
          </view>
        </view>
      ));
      v.expect(error.mock.calls.map((c) => String(c[0]))[0]).toBe(
        '[overflow] target cut off by 100 right: box 0,0 400x40 at target',
      );
      error.mockRestore();
    },
  );

  v.it('dev hook: schedules no timer, microtask or frame', async () => {
    Config.overflowAudit = 'warn';
    const spy = warn();
    let panel!: ElementNode;
    await mount(() => (
      <view ref={panel} width={300} height={100} clipping>
        <Label x={150} width={200} />
      </view>
    ));
    resetOverflowAudit();
    v.vi.useFakeTimers();
    const microtask = v.vi.spyOn(globalThis, 'queueMicrotask');
    const frame = v.vi.spyOn(globalThis, 'requestAnimationFrame');
    try {
      runDevOverflowAudit([panel]);
      v.expect(devOverflowAuditStats.runs).toBe(1);
      v.expect(spy).toHaveBeenCalled();
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.expect(microtask).not.toHaveBeenCalled();
      v.expect(frame).not.toHaveBeenCalled();
    } finally {
      microtask.mockRestore();
      frame.mockRestore();
      v.vi.useRealTimers();
      spy.mockRestore();
    }
  });

  v.it(
    'dev hook: off by default in tests, so a test run prints nothing',
    () => {
      v.expect(Config.overflowAudit).toBe(false);
    },
  );

  v.it('auditOverflow takes the viewport it is given', async () => {
    await mount(() => <view x={1900} width={40} height={40} onEnter={noop} />);
    v.expect(
      auditOverflow(rootNode, { viewport: FULL_HD }).findings[0]!.by.right,
    ).toBe(20);
  });
});
