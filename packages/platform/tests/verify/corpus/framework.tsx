/**
 * The framework corpus (tests/verify/corpus/index.ts has the shape). One
 * entry per primitive specimen and per overlay, each opened through its own
 * props in `act()`. The primitives track adds an entry for every primitive it
 * adds; the owner is the track whose code a finding in the entry points at
 * first.
 */
import {
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
  type JSX,
  type Setter,
} from 'solid-js';
import {
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  Alert,
  Checkbox,
  Column,
  ContextMenu,
  DatePicker,
  Drawer,
  Grid,
  Marquee,
  Menu,
  Modal,
  Popover,
  Presence,
  RadioGroup,
  Row,
  Select,
  Sheet,
  Toast,
  Tooltip,
  useFocusManager,
  VirtualGrid,
  VirtualRow,
  type GridItemProps,
  type MenuItem,
} from '@solid-multiplatform/platform/primitives';
import { Button } from '../../../src/primitives/Button.tsx';
import { ScreenTransition } from '../../../src/primitives/ScreenTransition.tsx';
import { TextField } from '../../../src/primitives/TextField.tsx';
import { createScenePointer } from '../../../src/sdk/input.ts';
import { viewport } from '../../../src/sdk/viewport.ts';
import {
  CorpusKeys,
  IMAGES,
  wait,
  waitStable,
  type CorpusEntry,
  type Track,
} from './index.ts';

const LONG_TEXT =
  'Solid Multiplatform draws one scene on every screen: a television across the room, a phone in the hand, a desktop window. ' +
  'Text wraps inside its box, rails scroll to the focused card, and a settled scene asks for nothing until something changes. ' +
  'This paragraph is long on purpose, so that it wraps over several lines on every viewport class the corpus runs at.';

const items = (count: number): MenuItem[] =>
  Array.from({ length: count }, (_, i) => ({ label: `Action ${i + 1}` }));

/** The entry's scene: the viewport's size, and its own focus manager. */
function Stage(props: { keys: CorpusKeys; children: JSX.Element }) {
  useFocusManager(undefined, props.keys);
  return (
    <view width={viewport().width} height={viewport().height}>
      {props.children}
    </view>
  );
}

/** An image card: a data-URI image and its title. */
function Card(props: { index: number; width?: number; height?: number }) {
  const width = () => props.width ?? 240;
  const height = () => props.height ?? 180;
  return (
    <view
      width={width()}
      height={height()}
      style={{ color: 0x1c2433ff, $focus: { color: 0x3462a3ff } }}
    >
      <view
        width={width()}
        height={height() - 44}
        src={IMAGES[props.index % IMAGES.length]}
      />
      <text x={12} y={height() - 38} fontSize={24} color={0xffffffff}>
        {`Card ${props.index + 1}`}
      </text>
    </view>
  );
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** The first node under `node` with `ariaLabel`. */
function byLabel(
  label: string,
  node: ElementNode = rootNode,
): ElementNode | undefined {
  for (const child of node.children) {
    if (!isElementNode(child)) continue;
    if (child.ariaLabel === label) return child;
    const found = byLabel(label, child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * An overlay shown by its own `visible` prop: closed at mount, opened by
 * `act()`, so the entry checks the scene after the enter motion.
 */
function overlay(
  id: string,
  owner: Track,
  view: (open: () => boolean, close: () => void) => JSX.Element,
): CorpusEntry {
  let setOpen: Setter<boolean> | undefined;
  return {
    id,
    owner,
    text: true,
    mount() {
      const keys = new CorpusKeys();
      const [open, set] = createSignal(false);
      setOpen = set;
      return (
        <Stage keys={keys}>
          <view
            x={80}
            y={80}
            width={320}
            height={64}
            ariaLabel="Trigger"
            color={0x243145ff}
            autofocus
          />
          {view(open, () => set(false))}
        </Stage>
      );
    },
    async act() {
      setOpen?.(true);
    },
  };
}

/** A rail entry: mounted with focus in it, moved by `presses` keys. */
function rail(
  id: string,
  owner: Track,
  presses: string[],
  view: () => JSX.Element,
): CorpusEntry {
  let keys: CorpusKeys | undefined;
  return {
    id,
    owner,
    text: true,
    mount() {
      keys = new CorpusKeys();
      return <Stage keys={keys}>{view()}</Stage>;
    },
    act:
      presses.length === 0
        ? undefined
        : async () => {
            for (const key of presses) {
              keys?.press(key);
              await wait(20);
            }
          },
  };
}

const ANCHOR = { x: 80, y: 80, width: 320, height: 64 };

export const frameworkCorpus: readonly CorpusEntry[] = [
  // ---- Overlays, each opened through its own props.
  overlay('menu.open', 'primitives', (open, close) => (
    <Menu
      visible={open}
      anchor={ANCHOR}
      items={items(6)}
      label="Actions"
      onRequestClose={close}
    />
  )),
  overlay('popover.open', 'primitives', (open, close) => (
    <Popover visible={open} anchor={ANCHOR} label="Filters" onRequestClose={close}>
      <view width={280} height={160} color={0x2b3a55ff}>
        <text x={16} y={16} fontSize={24} color={0xffffffff}>
          Filters
        </text>
      </view>
    </Popover>
  )),
  overlay('context-menu.open', 'primitives', (open, close) => (
    <ContextMenu
      visible={open}
      point={{ x: 600, y: 300, width: 0, height: 0 }}
      items={items(4)}
      label="Edit"
      onRequestClose={close}
    />
  )),
  overlay('alert.open', 'primitives', (open, close) => (
    <Alert
      visible={open}
      title="Delete the download?"
      message="The episode is removed from this device. You can download it again later."
      confirmLabel="Delete"
      cancelLabel="Cancel"
      destructive
      onRequestClose={close}
    />
  )),
  overlay('modal.open', 'primitives', (open, close) => (
    <Modal visible={open} label="Settings" onRequestClose={close}>
      <Column gap={16}>
        <Button>Account</Button>
        <Button>Playback</Button>
        <Button>About</Button>
      </Column>
    </Modal>
  )),
  overlay('tooltip.open', 'primitives', (open) => (
    <Tooltip visible={open} anchor={ANCHOR} label="Adds the title to your list" />
  )),
  // duration 0: a toast with a countdown is waiting to dismiss, not idle.
  overlay('toast.open', 'primitives', (open, close) => (
    <Toast
      visible={open}
      message="Added to your list"
      duration={0}
      actionLabel="Undo"
      onDismiss={close}
    />
  )),
  overlay('drawer.open', 'primitives', (open, close) => (
    <Drawer visible={open} label="Library" onRequestClose={close}>
      <Column gap={12}>
        <Button>Movies</Button>
        <Button>Series</Button>
      </Column>
    </Drawer>
  )),
  overlay('sheet.open', 'primitives', (open, close) => (
    <Sheet visible={open} label="Share" onRequestClose={close}>
      <Row gap={16}>
        <Button>Copy link</Button>
        <Button>Message</Button>
      </Row>
    </Sheet>
  )),
  overlay('date-picker.open', 'primitives', (open, close) => (
    <DatePicker
      visible={open}
      value={new Date(2026, 0, 15)}
      title="Record on"
      onRequestClose={close}
    />
  )),
  (() => {
    let keys: CorpusKeys | undefined;
    const entry: CorpusEntry = {
      id: 'select.open',
      owner: 'primitives',
      text: true,
      mount() {
        keys = new CorpusKeys();
        const [value, setValue] = createSignal('hd');
        return (
          <Stage keys={keys}>
            <Select
              x={80}
              y={80}
              label="Quality"
              value={value}
              onChange={setValue}
              options={[
                { value: 'auto', label: 'Automatic' },
                { value: 'hd', label: 'High definition' },
                { value: 'sd', label: 'Standard' },
              ]}
            />
          </Stage>
        );
      },
      async act() {
        const trigger = byLabel('Quality');
        if (trigger === undefined) throw new Error('corpus: no Select trigger');
        trigger.setFocus();
        await wait(0);
        keys?.press('Enter');
      },
    };
    return entry;
  })(),

  // ---- Rails of image cards, moved by keys.
  rail('row.images', 'scroll', ['ArrowRight', 'ArrowRight', 'ArrowRight'], () => (
    <view x={60} y={120} width={viewport().width - 120} height={220} clipping>
      <Row autofocus gap={24}>
        <For each={range(12)}>{(i) => <Card index={i} />}</For>
      </Row>
    </view>
  )),
  rail('column.images', 'scroll', ['ArrowDown', 'ArrowDown', 'ArrowDown'], () => (
    <view x={60} y={40} width={300} height={viewport().height - 80} clipping>
      <Column autofocus gap={24}>
        <For each={range(10)}>{(i) => <Card index={i} />}</For>
      </Column>
    </view>
  )),
  rail('grid.images', 'primitives', ['ArrowRight', 'ArrowDown', 'ArrowDown'], () => (
    <Grid
      autofocus
      x={60}
      y={60}
      width={Math.min(1200, viewport().width - 120)}
      items={range(18)}
      columns={4}
      itemWidth={240}
      itemHeight={180}
      itemOffset={24}
    >
      {(p: GridItemProps<number>) => (
        <view x={p.x} y={p.y} width={p.width} height={p.height}>
          <Card index={p.index} width={p.width} height={p.height} />
        </view>
      )}
    </Grid>
  )),
  rail('virtual-row.images', 'scroll', ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight'], () => (
    <view x={60} y={120} width={viewport().width - 120} height={220} clipping>
      <VirtualRow autofocus gap={24} each={range(40)} displaySize={6} bufferSize={2}>
        {(i) => <Card index={i()} />}
      </VirtualRow>
    </view>
  )),
  rail('virtual-grid.images', 'scroll', ['ArrowDown', 'ArrowDown', 'ArrowRight'], () => (
    <VirtualGrid
      autofocus
      x={60}
      y={60}
      width={Math.min(1100, viewport().width - 120)}
      columns={4}
      rows={2}
      buffer={1}
      each={range(40)}
    >
      {(i) => <Card index={i()} />}
    </VirtualGrid>
  )),

  // ---- Controls and text.
  rail('controls', 'primitives', ['ArrowDown', 'ArrowDown'], () => {
    const [checked, setChecked] = createSignal(true);
    const [choice, setChoice] = createSignal('stereo');
    return (
      <Column x={80} y={80} gap={16} autofocus>
        <Button>Play</Button>
        <Checkbox label="Subtitles" checked={checked} onChange={setChecked} />
        <RadioGroup
          value={choice}
          onChange={setChoice}
          options={[
            { value: 'stereo', label: 'Stereo' },
            { value: 'surround', label: 'Surround' },
          ]}
        />
      </Column>
    );
  }),
  rail('text-field', 'input', [], () => (
    <view x={80} y={80}>
      <TextField label="Search" placeholder="Titles, people, genres" width={480} autofocus />
    </view>
  )),
  rail('marquee', 'primitives', [], () => (
    <Marquee x={80} y={80} width={360} marquee textProps={{ fontSize: 28, color: 0xffffffff }}>
      A title far too long for its tile scrolls while the tile has focus
    </Marquee>
  )),
  rail('text.long', 'layout', [], () => (
    <text
      x={80}
      y={80}
      width={Math.min(900, viewport().width - 160)}
      contain="width"
      fontSize={28}
      color={0xffffffff}
    >
      {LONG_TEXT}
    </text>
  )),
  rail('focus.key', 'input', ['ArrowRight', 'ArrowRight', 'ArrowLeft'], () => (
    <Row x={80} y={80} gap={16} autofocus>
      <Button>Episodes</Button>
      <Button>Trailer</Button>
      <Button>More like this</Button>
    </Row>
  )),

  // ---- Motion: a screen push, a presence in and out.
  (() => {
    let push: Setter<boolean> | undefined;
    const entry: CorpusEntry = {
      id: 'screen-transition.push',
      owner: 'motion',
      mount() {
        const keys = new CorpusKeys();
        const [pushed, setPushed] = createSignal(false);
        push = setPushed;
        return (
          <Stage keys={keys}>
            <Show
              when={pushed()}
              fallback={
                <ScreenTransition width={viewport().width} height={viewport().height} color={0x243145ff}>
                  <text x={80} y={80} fontSize={32} color={0xffffffff}>
                    Home
                  </text>
                </ScreenTransition>
              }
            >
              <ScreenTransition
                width={viewport().width}
                height={viewport().height}
                color={0x385f92ff}
                motion={{ type: 'slide-up' }}
              >
                <text x={80} y={80} fontSize={32} color={0xffffffff}>
                  Details
                </text>
              </ScreenTransition>
            </Show>
          </Stage>
        );
      },
      async act() {
        push?.(true);
      },
    };
    return entry;
  })(),
  (() => {
    let show: Setter<boolean> | undefined;
    const entry: CorpusEntry = {
      id: 'presence.toggle',
      owner: 'motion',
      mount() {
        const keys = new CorpusKeys();
        const [when, setWhen] = createSignal(false);
        show = setWhen;
        return (
          <Stage keys={keys}>
            <Presence when={when()} x={80} y={80} width={400} height={240} color={0x3c9d5dff} />
          </Stage>
        );
      },
      async act() {
        show?.(true);
        await wait(250);
        show?.(false);
        // In again before the exit ends: an interrupted transition.
        await wait(80);
        show?.(true);
      },
    };
    return entry;
  })(),

  // ---- A touch rail flung into its end: the fling, the edge and the
  // settle, in well under a second.
  (() => {
    let pointer: ReturnType<typeof createScenePointer> | undefined;
    let row: ElementNode | undefined;
    const entry: CorpusEntry = {
      id: 'row.touch-fling',
      owner: 'scroll',
      text: true,
      mount() {
        const keys = new CorpusKeys();
        let stage!: ElementNode;
        const view = (
          <Stage keys={keys}>
            <view ref={stage} width={viewport().width} height={viewport().height}>
              <view x={0} y={100} width={Math.min(800, viewport().width)} height={200} clipping>
                <Row ref={row} scroll="touch" gap={20}>
                  <For each={range(8)}>{(i) => <Card index={i} width={180} height={200} />}</For>
                </Row>
              </view>
            </view>
          </Stage>
        );
        const scene = untrack(() => createScenePointer(stage));
        pointer = scene;
        onCleanup(() => scene.dispose());
        return view;
      },
      async act() {
        const p = pointer;
        if (p === undefined) return;
        p.down(1, { x: 600, y: 200 });
        for (let x = 560; x >= 200; x -= 60) {
          await wait(16);
          p.move(1, { x, y: 200 }, false);
        }
        p.up(1, { x: 200, y: 200 });
        await waitStable(() => row?.x ?? 0, 3000);
      },
    };
    return entry;
  })(),
];

/** One entry by id. */
export function corpusEntry(id: string): CorpusEntry {
  const entry = frameworkCorpus.find((e) => e.id === id);
  if (entry === undefined) throw new Error(`corpus: no entry ${id}`);
  return entry;
}
