/**
 * Every framework overlay sits inside the safe room (the viewport less the
 * safe area and the keyboard) at phone and ten-foot sizes, menu rows never
 * paint outside their panel, and anchored panels are drawn where they were
 * computed: in window coordinates, not shifted again by the insets.
 */
import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Alert,
  ContextMenu,
  Menu,
  Popover,
  Select,
  Tooltip,
  type MenuItem,
  type PopoverPlacement,
} from '@solid-multiplatform/platform/primitives';
import {
  setCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import {
  updateViewport,
  zeroInsets,
  type Insets,
} from '../src/sdk/viewport.js';
import { createScenePointer } from '../src/sdk/input.js';
import { flush, mount } from './contract-focus-helpers.js';
import { renderer, waitForUpdate } from './setup.js';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Size {
  name: string;
  width: number;
  height: number;
  safeArea: Insets;
}

const PORTRAIT: Size = {
  name: '390x844 phone',
  width: 390,
  height: 844,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
};
const LANDSCAPE: Size = {
  name: '844x390 phone',
  width: 844,
  height: 390,
  safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
};
const HD: Size = {
  name: '1280x720',
  width: 1280,
  height: 720,
  safeArea: zeroInsets,
};
const FHD: Size = {
  name: '1920x1080',
  width: 1920,
  height: 1080,
  safeArea: zeroInsets,
};

function setViewport(size: Size, keyboard = 0) {
  updateViewport({
    width: size.width,
    height: size.height,
    scale: 1,
    safeArea: size.safeArea,
    keyboardInset: keyboard,
    reducedMotion: false,
  });
}

/**
 * The room an overlay may use, worked out here independently of the code.
 * Under a TV `target` (other than Apple TV, which measures its own) the safe
 * area is never less than the 5% overscan floor.
 */
function roomOf(size: Size, keyboard = 0, target?: PlatformTarget): Box {
  const tv =
    target !== undefined &&
    ['roku', 'tizen', 'webos', 'vizio', 'ps4', 'android-tv'].includes(target);
  const floorX = tv ? size.width * 0.05 : 0;
  const floorY = tv ? size.height * 0.05 : 0;
  const s = {
    top: Math.max(size.safeArea.top, floorY),
    right: Math.max(size.safeArea.right, floorX),
    bottom: Math.max(size.safeArea.bottom, floorY),
    left: Math.max(size.safeArea.left, floorX),
  };
  const bottom = Math.max(s.bottom, keyboard);
  return {
    x: s.left,
    y: s.top,
    width: size.width - s.left - s.right,
    height: size.height - s.top - bottom,
  };
}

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

const byRole = (role: string) =>
  findAll(renderer.rootNode, (node) => node.role === role);

/** The one node with `role`: an overlay left over from an earlier case would fail this. */
const only = (role: string) => {
  const found = byRole(role);
  v.expect(found, role).toHaveLength(1);
  return found[0]!;
};

const textNode = (label: string) =>
  findAll(
    renderer.rootNode,
    (node) => (node as unknown as { text?: string }).text === label,
  )[0]!;

/** Where a node is drawn; nothing in these overlays is scaled. */
const boxOf = (node: lng.ElementNode): Box => ({
  x: node.absX ?? 0,
  y: node.absY ?? 0,
  width: node.width,
  height: node.height,
});

function expectInside(inner: Box, outer: Box, what: string) {
  v.expect(inner.x, `${what} left`).toBeGreaterThanOrEqual(outer.x - 0.001);
  v.expect(inner.y, `${what} top`).toBeGreaterThanOrEqual(outer.y - 0.001);
  v.expect(inner.x + inner.width, `${what} right`).toBeLessThanOrEqual(
    outer.x + outer.width + 0.001,
  );
  v.expect(inner.y + inner.height, `${what} bottom`).toBeLessThanOrEqual(
    outer.y + outer.height + 0.001,
  );
}

/** The panel is placed in window coordinates: its parent box is the origin. */
function expectWindowCoordinates(panel: lng.ElementNode) {
  v.expect(panel.absX).toBe(panel.x);
  v.expect(panel.absY).toBe(panel.y);
}

const nearestClip = (node: lng.ElementNode) => {
  let current = node.parent;
  while (current && current.clipping !== true) current = current.parent;
  return current;
};

/**
 * A menu's panel is in the room, every row is within the panel's width, and
 * the rows are clipped by a window that lies inside the panel.
 */
function expectMenuFits(room: Box) {
  const panel = only('menu');
  v.expect(panel).toBeDefined();
  const box = boxOf(panel);
  expectInside(box, room, 'menu panel');
  expectWindowCoordinates(panel);
  const rows = byRole('menuitem');
  v.expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const r = boxOf(row);
    v.expect(r.x).toBeGreaterThanOrEqual(box.x);
    v.expect(r.x + r.width, 'row right edge').toBeLessThanOrEqual(
      box.x + box.width,
    );
  }
  const clip = nearestClip(rows[0]!);
  v.expect(clip, 'a clipping ancestor of the rows').toBeDefined();
  expectInside(boxOf(clip!), box, 'row clip');
  return { panel, box, rows, clip: clip! };
}

const items = (count: number): MenuItem[] =>
  Array.from({ length: count }, (_, i) => ({ label: `Item ${i + 1}` }));

let restore: (() => void) | undefined;
v.afterEach(() => {
  restore?.();
  restore = undefined;
  setCapabilities('web');
  setViewport(FHD);
});

function useTarget(target: PlatformTarget, size: Size, keyboard = 0) {
  setCapabilities(target);
  setViewport(size, keyboard);
}

v.describe('sceneRect', () => {
  v.it('composes mount, scale and pivot from the root down', async () => {
    let inner!: lng.ElementNode;
    let mounted!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view x={200} y={100} width={800} height={600} scale={0.5}>
        <view
          ref={(node) => (inner = node)}
          x={100}
          y={50}
          width={200}
          height={100}
          scaleX={2}
          pivot={0}
        />
        <view
          ref={(node) => (mounted = node)}
          x={400}
          y={300}
          width={100}
          height={40}
          mountX={1}
        />
      </view>
    ));
    restore = dispose;
    await waitForUpdate();
    // The inner box is [100, 500] x [50, 150] in the parent, which halves
    // it about its centre (400, 300) and moves it by (200, 100).
    v.expect(lng.sceneRect(inner)).toEqual({
      x: 450,
      y: 275,
      width: 200,
      height: 50,
    });
    // Mounted at its right edge: [300, 400] x [300, 340] in the parent.
    v.expect(lng.sceneRect(mounted)).toEqual({
      x: 550,
      y: 400,
      width: 50,
      height: 20,
    });
  });
});

v.describe('sceneRect, nested', () => {
  // The same tree and the same numbers as tests/webgl/overlay-menu, where
  // the renderer's own world bounds give them: the walk here composes as
  // the renderer does.
  v.it('composes scales about pivots through two ancestors', async () => {
    let leaf!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view x={100} y={50} width={1000} height={800} scale={2}>
        <view
          x={200}
          y={100}
          width={400}
          height={200}
          scaleX={0.5}
          scaleY={0.5}
          pivotX={0}
          pivotY={0}
        >
          <view
            ref={(node) => (leaf = node)}
            x={50}
            y={20}
            width={100}
            height={40}
            mountX={0.5}
            mountY={1}
          />
        </view>
      </view>
    ));
    restore = dispose;
    await waitForUpdate();
    v.expect(lng.sceneRect(leaf)).toEqual({
      x: 0,
      y: -170,
      width: 100,
      height: 40,
    });
  });
});

v.describe('reproductions', () => {
  v.it('(a) a TV menu is as wide as its rows', async () => {
    useTarget('roku', FHD);
    const dispose = renderer.render(() => (
      <Menu
        visible
        anchor={{ x: 100, y: 100, width: 200, height: 60 }}
        items={items(5)}
      />
    ));
    restore = dispose;
    await waitForUpdate();
    const { box, rows } = expectMenuFits(roomOf(FHD));
    v.expect(rows[0]!.width).toBe(box.width);
  });

  v.it(
    '(b) a 20-item menu near the bottom of a landscape phone fits',
    async () => {
      useTarget('android', LANDSCAPE);
      const dispose = renderer.render(() => (
        <Menu
          visible
          anchor={{ x: 400, y: 300, width: 160, height: 48 }}
          items={items(20)}
        />
      ));
      restore = dispose;
      await waitForUpdate();
      const { box } = expectMenuFits(roomOf(LANDSCAPE));
      v.expect(box.y + box.height).toBeLessThanOrEqual(369);
    },
  );

  v.it('(c) a popover is 8 under its anchor on a notched phone', async () => {
    useTarget('ios', PORTRAIT);
    let inner!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <Popover
        visible
        anchor={{ x: 20, y: 100, width: 100, height: 40 }}
        label="Filters"
      >
        <view ref={(node) => (inner = node)} width={100} height={40} />
      </Popover>
    ));
    restore = dispose;
    await waitForUpdate();
    const panel = inner.parent!;
    v.expect(panel.absY).toBe(148);
    v.expect(panel.absX).toBe(20);
  });

  v.it('(c) a long alert ends above the home indicator', async () => {
    useTarget('ios', PORTRAIT);
    const dispose = renderer.render(() => (
      <Alert visible title="Long" message={'A long message. '.repeat(38)} />
    ));
    restore = dispose;
    await waitForUpdate();
    const panel = textNode('Long').parent!;
    const box = boxOf(panel);
    v.expect(box.y + box.height).toBeLessThanOrEqual(810);
    expectInside(box, roomOf(PORTRAIT), 'alert');
  });

  v.it('(d) a popover flips above the keyboard', async () => {
    useTarget('ios', PORTRAIT, 336);
    let inner!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <Popover
        visible
        placement="bottom"
        anchor={{ x: 20, y: 440, width: 200, height: 44 }}
        label="Suggestions"
      >
        <view ref={(node) => (inner = node)} width={100} height={40} />
      </Popover>
    ));
    restore = dispose;
    await waitForUpdate();
    const box = boxOf(inner.parent!);
    v.expect(box.y + box.height).toBeLessThanOrEqual(508);
    // Above the anchor, 8 away from it.
    v.expect(box.y + box.height).toBe(440 - 8);
  });

  v.it(
    '(f) a Select under a scaled parent anchors to its drawn rect',
    async () => {
      useTarget('web', FHD);
      const [value, setValue] = createSignal('a');
      const { target, dispose } = await mount(() => (
        <view x={200} y={100} width={800} height={600} scale={0.5}>
          <Select
            label="Letter"
            value={value}
            onChange={setValue}
            options={[
              { value: 'a', label: 'A' },
              { value: 'b', label: 'B' },
            ]}
          />
        </view>
      ));
      restore = dispose;
      const trigger = findAll(
        renderer.rootNode,
        (node) => node.ariaLabel === 'Letter',
      )[0]!;
      trigger.setFocus();
      await flush();
      target.down('Enter');
      target.up('Enter');
      await flush();
      await waitForUpdate();
      // The parent scales by 0.5 about its centre (600, 400): the trigger at
      // its top-left is drawn at (400, 250), half its size.
      const panel = only('menu');
      v.expect(panel.x).toBe(400);
      v.expect(panel.y).toBe(250 + trigger.height / 2 + 8);
    },
  );
});

const SIZES: [Size, PlatformTarget][] = [
  [PORTRAIT, 'ios'],
  [PORTRAIT, 'android'],
  [LANDSCAPE, 'android'],
  [HD, 'roku'],
  [HD, 'android-tv'],
  [FHD, 'roku'],
  [FHD, 'android-tv'],
  [PORTRAIT, 'roku'],
  [LANDSCAPE, 'android-tv'],
];

v.describe.each(
  SIZES.map(([size, target]) => ({ size, target, name: size.name })),
)('$name under $target', ({ size, target }) => {
  const room = () => roomOf(size, 0, target);
  /** Anchors near each corner of the room and in its middle. */
  const anchors = (): Box[] => {
    const r = room();
    const w = 120;
    const h = 44;
    return [
      { x: r.x + 4, y: r.y + 4, width: w, height: h },
      { x: r.x + r.width - w - 4, y: r.y + 4, width: w, height: h },
      { x: r.x + 4, y: r.y + r.height - h - 4, width: w, height: h },
      {
        x: r.x + r.width - w - 4,
        y: r.y + r.height - h - 4,
        width: w,
        height: h,
      },
      {
        x: r.x + r.width / 2 - w / 2,
        y: r.y + r.height / 2 - h / 2,
        width: w,
        height: h,
      },
    ];
  };

  v.it(`(${target}) menus of 3 and 20 items fit at every anchor`, async () => {
    useTarget(target, size);
    for (const count of [3, 20]) {
      for (const anchor of anchors()) {
        const dispose = renderer.render(() => (
          <Menu visible anchor={anchor} items={items(count)} />
        ));
        try {
          await waitForUpdate();
          const { box, clip } = expectMenuFits(room());
          // The panel is the clip window plus its 8-unit padding.
          v.expect(box.height).toBe(clip.height + 16);
        } finally {
          dispose();
        }
      }
    }
  });

  v.it(
    `(${target}) a context menu in the bottom-right corner fits`,
    async () => {
      useTarget(target, size);
      const r = room();
      const point = {
        x: r.x + r.width - 2,
        y: r.y + r.height - 2,
        width: 0,
        height: 0,
      };
      const dispose = renderer.render(() => (
        <ContextMenu visible point={point} items={items(12)} />
      ));
      restore = dispose;
      await waitForUpdate();
      expectMenuFits(r);
    },
  );

  v.it(
    `(${target}) a select near the bottom opens inside the room`,
    async () => {
      useTarget(target, size);
      const r = room();
      const [value, setValue] = createSignal(0);
      const { target: keys, dispose } = await mount(() => (
        <Select
          x={r.x + 8}
          y={r.y + r.height - 56}
          width={Math.min(280, r.width - 16)}
          label="Number"
          value={value}
          onChange={setValue}
          options={Array.from({ length: 12 }, (_, i) => ({
            value: i,
            label: `${i}`,
          }))}
        />
      ));
      restore = dispose;
      findAll(
        renderer.rootNode,
        (node) => node.ariaLabel === 'Number',
      )[0]!.setFocus();
      await flush();
      keys.down('Enter');
      keys.up('Enter');
      await flush();
      await waitForUpdate();
      expectMenuFits(r);
    },
  );

  v.it(
    `(${target}) popovers fit for every placement near every edge`,
    async () => {
      useTarget(target, size);
      const placements: PopoverPlacement[] = ['bottom', 'top', 'left', 'right'];
      for (const placement of placements) {
        for (const anchor of anchors()) {
          let inner!: lng.ElementNode;
          const dispose = renderer.render(() => (
            <Popover
              visible
              placement={placement}
              anchor={anchor}
              label="Panel"
            >
              <view ref={(node) => (inner = node)} width={100} height={40} />
            </Popover>
          ));
          try {
            await waitForUpdate();
            const panel = inner.parent!;
            expectInside(boxOf(panel), room(), `${placement} popover`);
            expectWindowCoordinates(panel);
            v.expect(panel.clipping).toBe(true);
          } finally {
            dispose();
          }
        }
      }
    },
  );

  v.it(`(${target}) short and long alerts fit and are centred`, async () => {
    useTarget(target, size);
    for (const message of ['Short message', 'A long message. '.repeat(60)]) {
      const dispose = renderer.render(() => (
        <Alert visible title="Title" message={message} />
      ));
      try {
        await waitForUpdate();
        const panel = textNode('Title').parent!;
        const box = boxOf(panel);
        const r = room();
        expectInside(box, r, 'alert');
        expectWindowCoordinates(panel);
        v.expect(box.x - r.x).toBeCloseTo(r.x + r.width - (box.x + box.width));
        v.expect(box.y - r.y).toBeCloseTo(
          r.y + r.height - (box.y + box.height),
        );
      } finally {
        dispose();
      }
    }
  });

  v.it(`(${target}) tooltips fit near every edge`, async () => {
    useTarget(target, size);
    for (const placement of ['top', 'bottom'] as const) {
      for (const anchor of anchors()) {
        const dispose = renderer.render(() => (
          <Tooltip visible placement={placement} anchor={anchor} label="Hint" />
        ));
        try {
          await waitForUpdate();
          const tip = only('tooltip');
          expectInside(boxOf(tip), room(), `${placement} tooltip`);
        } finally {
          dispose();
        }
      }
    }
  });
});

v.describe('the keyboard', () => {
  v.it('a menu and a tooltip stay above it', async () => {
    useTarget('android', PORTRAIT, 336);
    const room = roomOf(PORTRAIT, 336);
    const anchor = { x: 20, y: 440, width: 200, height: 44 };
    const dispose = renderer.render(() => (
      <>
        <Menu visible anchor={anchor} items={items(20)} />
        <Tooltip visible placement="bottom" anchor={anchor} label="Hint" />
      </>
    ));
    restore = dispose;
    await waitForUpdate();
    expectMenuFits(room);
    expectInside(boxOf(only('tooltip')), room, 'tooltip');
  });
});

v.describe('a viewport change while open', () => {
  v.it('a menu and a popover re-fit after a turn and a keyboard', async () => {
    useTarget('android', PORTRAIT);
    let inner!: lng.ElementNode;
    const anchor = { x: 200, y: 300, width: 160, height: 48 };
    const dispose = renderer.render(() => (
      <>
        <Menu visible anchor={anchor} items={items(20)} />
        <Popover visible anchor={anchor} label="Panel">
          <view ref={(node) => (inner = node)} width={100} height={40} />
        </Popover>
      </>
    ));
    restore = dispose;
    await waitForUpdate();
    expectMenuFits(roomOf(PORTRAIT));
    expectInside(boxOf(inner.parent!), roomOf(PORTRAIT), 'popover');
    for (const keyboard of [0, 200]) {
      setViewport(LANDSCAPE, keyboard);
      await waitForUpdate();
      const room = roomOf(LANDSCAPE, keyboard);
      const { box, clip } = expectMenuFits(room);
      v.expect(box.height).toBe(clip.height + 16);
      expectInside(boxOf(inner.parent!), room, 'popover');
    }
  });
});

// The TV scroll mode places the list by arithmetic (no render state), so
// jsdom can assert it. Every host that moves by focus is covered, the PS4's
// pointer-only console too: its wheel and its Select move the same way.
v.describe('a long menu on a focus host', () => {
  const TV_TARGETS: PlatformTarget[] = [
    'roku',
    'android-tv',
    'apple-tv',
    'tizen',
    'webos',
    'vizio',
    'ps4',
  ];
  let animations = true;
  v.beforeEach(() => {
    animations = lng.Config.animationsEnabled;
    lng.Config.animationsEnabled = false;
  });
  v.afterEach(() => {
    lng.Config.animationsEnabled = animations;
  });

  /** Where row `index` lies inside the clip window, in window units. */
  const inWindow = (index: number) => {
    const row = byRole('menuitem')[index]!;
    const clip = nearestClip(row)!;
    const top = (row.absY ?? 0) - (clip.absY ?? 0);
    return { top, bottom: top + row.height, window: clip.height };
  };
  const expectShown = (index: number, what: string) => {
    v.expect(lng.activeElement(), what).toBe(byRole('menuitem')[index]);
    const { top, bottom, window } = inWindow(index);
    v.expect(top, `${what}: row ${index} top`).toBeGreaterThanOrEqual(-0.001);
    v.expect(bottom, `${what}: row ${index} bottom`).toBeLessThanOrEqual(
      window + 0.001,
    );
  };

  for (const target of TV_TARGETS) {
    v.it(`(${target}) focus never leaves the window`, async () => {
      useTarget(target, FHD);
      // Anchored high (the panel opens below) and low (it flips above).
      for (const y of [40, FHD.height - 80]) {
        const anchor = { x: 400, y, width: 160, height: 48 };
        const { target: keys, dispose } = await mount(() => (
          <Menu visible anchor={anchor} items={items(20)} />
        ));
        try {
          await flush();
          await waitForUpdate();
          expectMenuFits(roomOf(FHD));
          expectShown(0, `anchor y ${y}, opened`);
          for (let i = 1; i < 20; i++) {
            keys.down('ArrowDown');
            keys.up('ArrowDown');
            await flush();
            await waitForUpdate();
            expectShown(i, `anchor y ${y}, Down`);
          }
          for (let i = 18; i >= 0; i--) {
            keys.down('ArrowUp');
            keys.up('ArrowUp');
            await flush();
            await waitForUpdate();
            expectShown(i, `anchor y ${y}, Up`);
          }
        } finally {
          dispose();
        }
      }
    });

    // A pointer remote focuses what it hovers. Were a hovered row scrolled to
    // the centre line, the next move would land on another row and the list
    // would run away under a still hand.
    v.it(`(${target}) a hovered row is focused where it is`, async () => {
      useTarget(target, FHD);
      const { dispose } = await mount(() => (
        <Menu
          visible
          anchor={{ x: 400, y: 40, width: 160, height: 48 }}
          items={items(20)}
        />
      ));
      const pointer = createScenePointer(lng.rootNode, { hoverFocus: true });
      restore = () => {
        pointer.dispose();
        dispose();
      };
      await flush();
      await waitForUpdate();
      const rows = byRole('menuitem');
      const clip = nearestClip(rows[0]!)!;
      const list = rows[0]!.parent!;
      const at = {
        x: (clip.absX ?? 0) + 40,
        y: (clip.absY ?? 0) + clip.height - 20,
      };
      const hovered = rows.findIndex(
        (row) => (row.absY ?? 0) <= at.y && at.y < (row.absY ?? 0) + row.height,
      );
      for (let i = 0; i < 6; i++) {
        pointer.move(1, { x: at.x, y: at.y + (i % 2) }, true);
        await flush();
        await waitForUpdate();
        v.expect(lng.activeElement()).toBe(rows[hovered]);
        v.expect(list.y).toBe(0);
      }
    });

    v.it(`(${target}) a menu opened on a late row shows it`, async () => {
      useTarget(target, FHD);
      const { dispose } = await mount(() => (
        <Menu
          visible
          selected={15}
          anchor={{ x: 400, y: 40, width: 160, height: 48 }}
          items={items(20)}
        />
      ));
      restore = dispose;
      await flush();
      await waitForUpdate();
      expectShown(15, 'opened on row 15');
    });
  }
});

v.describe('a long menu on a phone', () => {
  v.it('drags inside its panel, and a clipped row takes no tap', async () => {
    useTarget('android', LANDSCAPE);
    const picked: string[] = [];
    const list = Array.from({ length: 20 }, (_, i) => ({
      label: `Item ${i + 1}`,
      onSelect: () => picked.push(`Item ${i + 1}`),
    }));
    const dispose = renderer.render(() => (
      <Menu
        visible
        anchor={{ x: 400, y: 20, width: 160, height: 48 }}
        items={list}
      />
    ));
    const pointer = createScenePointer(lng.rootNode);
    restore = () => {
      pointer.dispose();
      dispose();
    };
    await waitForUpdate();
    const { clip } = expectMenuFits(roomOf(LANDSCAPE));
    const window = boxOf(clip);
    const column = byRole('menuitem')[0]!.parent!;
    // The eighth row lies below the window: a tap there is not on it.
    const hidden = byRole('menuitem')[7]!;
    v.expect(boxOf(hidden).y).toBeGreaterThanOrEqual(window.y + window.height);
    const below = { x: window.x + 20, y: boxOf(hidden).y + 10 };
    pointer.down(1, below);
    pointer.up(1, below);
    await flush();
    v.expect(picked).toEqual([]);

    // A drag up on the list moves it inside the window.
    const start = { x: window.x + 40, y: window.y + window.height - 20 };
    pointer.down(2, start);
    pointer.move(2, { ...start, y: start.y - 30 });
    pointer.move(2, { ...start, y: start.y - 120 });
    v.expect(column.y).toBeLessThan(-60);
    pointer.cancel(2);
  });
});
