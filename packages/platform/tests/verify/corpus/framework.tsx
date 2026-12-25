/**
 * The framework corpus (tests/verify/corpus/index.ts has the shape). One
 * entry per primitive specimen and per overlay, each opened through its own
 * props in `act()`. The primitives track adds an entry for every primitive it
 * adds; the owner is the track whose code a finding in the entry points at
 * first.
 *
 * Each entry is written as an app would write the screen: inside the safe
 * area (`Stage`), with sizes no larger than the room it is given, and its own
 * text in the theme's type sizes (so the OS text scale reaches it). What
 * still overflows is the framework's. The `long` variant is the adversarial
 * content: 40-character words with nowhere to break in every label and
 * title, 600-character messages, 50-item menus.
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
import { useTheme } from '../../../src/sdk/theme.tsx';
import { viewport } from '../../../src/sdk/viewport.ts';
import {
  CorpusKeys,
  IMAGES,
  wait,
  waitStable,
  type CorpusEntry,
  type Track,
  type Variant,
} from './index.ts';

const LONG_TEXT =
  'Solid Multiplatform draws one scene on every screen: a television across the room, a phone in the hand, a desktop window. ' +
  'Text wraps inside its box, rails scroll to the focused card, and a settled scene asks for nothing until something changes. ' +
  'This paragraph is long on purpose, so that it wraps over several lines on every viewport class the corpus runs at.';

/** 40 characters with nowhere to break. */
const WORD = 'Pneumonoultramicroscopicsilicovolcanocon';

/** `tag` run into a word with nowhere to break, 40 characters long. */
export const longWord = (tag: string) => (tag + WORD).slice(0, 40);

/** 600 characters that start with a 40-character word. */
export const longMessage = (tag: string) =>
  `${longWord(tag)} ${LONG_TEXT} ${LONG_TEXT}`.slice(0, 600);

/** `text` in the default variant, a 40-character word in `long`. */
const label = (variant: Variant, text: string) =>
  variant === 'long' ? longWord(text.replace(/\W+/g, '')) : text;

const items = (variant: Variant, count: number): MenuItem[] =>
  Array.from({ length: variant === 'long' ? 50 : count }, (_, i) => ({
    label: label(variant, `Action ${i + 1}`),
  }));

/**
 * The safe area, in the stage's coordinates' parent (the scene root): what an
 * app's screen lays its content out in.
 */
function area() {
  const v = viewport();
  const safe = v.insets.safeArea;
  return {
    x: safe.left,
    y: safe.top,
    width: v.width - safe.left - safe.right,
    height: v.height - safe.top - safe.bottom,
  };
}

/** The entry's screen: the safe area, and its own focus manager. */
function Stage(props: { keys: CorpusKeys; children: JSX.Element }) {
  useFocusManager(undefined, props.keys);
  const a = area();
  return (
    <view x={a.x} y={a.y} width={a.width} height={a.height}>
      {props.children}
    </view>
  );
}

/**
 * An image card: a data-URI image and its title, truncated to one line as a
 * card title is.
 */
function Card(props: {
  index: number;
  variant: Variant;
  width?: number;
  height?: number;
}) {
  const width = () => props.width ?? 240;
  const height = () => props.height ?? 180;
  const size = () => useTheme().typography.body;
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
      <text
        x={12}
        y={height() - 38}
        width={width() - 24}
        contain="width"
        maxLines={1}
        fontSize={size()}
        color={0xffffffff}
      >
        {label(props.variant, `Card ${props.index + 1}`)}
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

/** Where the trigger is, in scene coordinates: overlays anchor to it. */
const anchor = () => {
  const a = area();
  return { x: a.x + 80, y: a.y + 80, width: 320, height: 64 };
};

/**
 * An overlay shown by its own `visible` prop: closed at mount, opened by
 * `act()`, so the entry checks the scene after the enter motion.
 */
function overlay(
  id: string,
  owner: Track,
  view: (
    open: () => boolean,
    close: () => void,
    variant: Variant,
  ) => JSX.Element,
): CorpusEntry {
  let setOpen: Setter<boolean> | undefined;
  return {
    id,
    owner,
    text: true,
    mount(variant) {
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
          {view(open, () => set(false), variant)}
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
  view: (variant: Variant) => JSX.Element,
): CorpusEntry {
  let keys: CorpusKeys | undefined;
  return {
    id,
    owner,
    text: true,
    mount(variant) {
      keys = new CorpusKeys();
      return <Stage keys={keys}>{view(variant)}</Stage>;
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

export const frameworkCorpus: readonly CorpusEntry[] = [
  // ---- Overlays, each opened through its own props.
  overlay('menu.open', 'primitives', (open, close, variant) => (
    <Menu
      visible={open}
      anchor={anchor()}
      items={items(variant, 6)}
      label={label(variant, 'Actions')}
      onRequestClose={close}
    />
  )),
  overlay('popover.open', 'primitives', (open, close, variant) => (
    <Popover
      visible={open}
      anchor={anchor()}
      label={label(variant, 'Filters')}
      onRequestClose={close}
    >
      {/* A flex column fits its content: the popover has to hold it. */}
      <view
        width={280}
        display="flex"
        flexDirection="column"
        padding={16}
        color={0x2b3a55ff}
      >
        <text
          width={248}
          contain="width"
          fontSize={useTheme().typography.body}
          color={0xffffffff}
        >
          {variant === 'long' ? longMessage('Filters') : 'Filters'}
        </text>
      </view>
    </Popover>
  )),
  overlay('context-menu.open', 'primitives', (open, close, variant) => (
    <ContextMenu
      visible={open}
      point={{ x: area().x + 200, y: area().y + 220, width: 0, height: 0 }}
      items={items(variant, 4)}
      label={label(variant, 'Edit')}
      onRequestClose={close}
    />
  )),
  overlay('alert.open', 'primitives', (open, close, variant) => (
    <Alert
      visible={open}
      title={
        variant === 'long'
          ? `${longWord('Delete')} the download?`
          : 'Delete the download?'
      }
      message={
        variant === 'long'
          ? longMessage('Episode')
          : 'The episode is removed from this device. You can download it again later.'
      }
      confirmLabel={label(variant, 'Delete')}
      cancelLabel={label(variant, 'Cancel')}
      destructive
      onRequestClose={close}
    />
  )),
  overlay('modal.open', 'primitives', (open, close, variant) => (
    <Modal
      visible={open}
      label={label(variant, 'Settings')}
      onRequestClose={close}
    >
      <Column gap={16}>
        <Button>{label(variant, 'Account')}</Button>
        <Button>{label(variant, 'Playback')}</Button>
        <Button>{label(variant, 'About')}</Button>
      </Column>
    </Modal>
  )),
  overlay('tooltip.open', 'primitives', (open, _close, variant) => (
    <Tooltip
      visible={open}
      anchor={anchor()}
      label={
        variant === 'long'
          ? longMessage('Tooltip')
          : 'Adds the title to your list'
      }
    />
  )),
  // duration 0: a toast with a countdown is waiting to dismiss, not idle.
  overlay('toast.open', 'primitives', (open, close, variant) => (
    <Toast
      visible={open}
      message={variant === 'long' ? longMessage('Toast') : 'Added to your list'}
      duration={0}
      actionLabel={label(variant, 'Undo')}
      onDismiss={close}
    />
  )),
  overlay('drawer.open', 'primitives', (open, close, variant) => (
    <Drawer
      visible={open}
      label={label(variant, 'Library')}
      onRequestClose={close}
    >
      <Column gap={12}>
        <Button>{label(variant, 'Movies')}</Button>
        <Button>{label(variant, 'Series')}</Button>
      </Column>
    </Drawer>
  )),
  overlay('sheet.open', 'primitives', (open, close, variant) => (
    <Sheet
      visible={open}
      label={label(variant, 'Share')}
      onRequestClose={close}
    >
      <Row gap={16}>
        <Button>{label(variant, 'Copy link')}</Button>
        <Button>{label(variant, 'Message')}</Button>
      </Row>
    </Sheet>
  )),
  overlay('date-picker.open', 'primitives', (open, close, variant) => (
    <DatePicker
      visible={open}
      value={new Date(2026, 0, 15)}
      title={label(variant, 'Record on')}
      onRequestClose={close}
    />
  )),
  (() => {
    let keys: CorpusKeys | undefined;
    let name = 'Quality';
    const entry: CorpusEntry = {
      id: 'select.open',
      owner: 'primitives',
      text: true,
      mount(variant) {
        keys = new CorpusKeys();
        name = label(variant, 'Quality');
        const [value, setValue] = createSignal('hd');
        const options =
          variant === 'long'
            ? range(50).map((i) => ({
                value: i === 1 ? 'hd' : `q${i}`,
                label: longWord(`Quality${i + 1}`),
              }))
            : [
                { value: 'auto', label: 'Automatic' },
                { value: 'hd', label: 'High definition' },
                { value: 'sd', label: 'Standard' },
              ];
        return (
          <Stage keys={keys}>
            <Select
              x={80}
              y={80}
              label={name}
              value={value}
              onChange={setValue}
              options={options}
            />
          </Stage>
        );
      },
      async act() {
        const trigger = byLabel(name);
        if (trigger === undefined) throw new Error('corpus: no Select trigger');
        trigger.setFocus();
        await wait(0);
        keys?.press('Enter');
      },
    };
    return entry;
  })(),

  // ---- Rails of image cards, moved by keys.
  rail(
    'row.images',
    'scroll',
    ['ArrowRight', 'ArrowRight', 'ArrowRight'],
    (variant) => (
      <view x={60} y={120} width={area().width - 120} height={220} clipping>
        <Row autofocus gap={24}>
          <For each={range(12)}>
            {(i) => <Card index={i} variant={variant} />}
          </For>
        </Row>
      </view>
    ),
  ),
  rail(
    'column.images',
    'scroll',
    ['ArrowDown', 'ArrowDown', 'ArrowDown'],
    (variant) => (
      <view x={60} y={40} width={300} height={area().height - 80} clipping>
        <Column autofocus gap={24}>
          <For each={range(10)}>
            {(i) => <Card index={i} variant={variant} />}
          </For>
        </Column>
      </view>
    ),
  ),
  // Columns as many as the width holds at 240: the grid's own adaptive rule.
  rail(
    'grid.images',
    'primitives',
    ['ArrowRight', 'ArrowDown', 'ArrowDown'],
    (variant) => (
      <Grid
        autofocus
        x={60}
        y={60}
        width={Math.min(1200, area().width - 120)}
        items={range(18)}
        minItemWidth={240}
        itemAspectRatio={4 / 3}
        itemOffset={24}
      >
        {(p: GridItemProps<number>) => (
          <view x={p.x} y={p.y} width={p.width} height={p.height}>
            <Card
              index={p.index}
              variant={variant}
              width={p.width}
              height={p.height}
            />
          </view>
        )}
      </Grid>
    ),
  ),
  rail(
    'virtual-row.images',
    'scroll',
    ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight'],
    (variant) => (
      <view x={60} y={120} width={area().width - 120} height={220} clipping>
        <VirtualRow
          autofocus
          gap={24}
          each={range(40)}
          displaySize={6}
          bufferSize={2}
        >
          {(i) => <Card index={i()} variant={variant} />}
        </VirtualRow>
      </view>
    ),
  ),
  rail(
    'virtual-grid.images',
    'scroll',
    ['ArrowDown', 'ArrowDown', 'ArrowRight'],
    (variant) => (
      <VirtualGrid
        autofocus
        x={60}
        y={60}
        width={Math.min(1100, area().width - 120)}
        columns={4}
        rows={2}
        buffer={1}
        each={range(40)}
      >
        {(i) => <Card index={i()} variant={variant} />}
      </VirtualGrid>
    ),
  ),

  // ---- Controls and text.
  // A form scrolls when it is taller than the screen (large text, landscape).
  rail('controls', 'primitives', ['ArrowDown', 'ArrowDown'], (variant) => {
    const [checked, setChecked] = createSignal(true);
    const [choice, setChoice] = createSignal('stereo');
    return (
      <view
        x={80}
        y={80}
        width={area().width - 80}
        height={area().height - 80}
        clipping
      >
        <Column gap={16} autofocus>
          <Button>{label(variant, 'Play')}</Button>
          <Checkbox
            label={label(variant, 'Subtitles')}
            checked={checked}
            onChange={setChecked}
          />
          <RadioGroup
            value={choice}
            onChange={setChoice}
            options={[
              { value: 'stereo', label: label(variant, 'Stereo') },
              { value: 'surround', label: label(variant, 'Surround') },
            ]}
          />
        </Column>
      </view>
    );
  }),
  rail('text-field', 'input', [], (variant) => (
    <view x={80} y={80}>
      <TextField
        label={label(variant, 'Search')}
        placeholder={
          variant === 'long'
            ? `${longWord('Titles')} people genres`
            : 'Titles, people, genres'
        }
        width={Math.min(480, area().width - 160)}
        autofocus
      />
    </view>
  )),
  rail('marquee', 'primitives', [], (variant) => (
    <Marquee
      x={80}
      y={80}
      width={Math.min(360, area().width - 160)}
      marquee
      textProps={{ fontSize: useTheme().typography.body, color: 0xffffffff }}
    >
      {variant === 'long'
        ? longMessage('Marquee')
        : 'A title far too long for its tile scrolls while the tile has focus'}
    </Marquee>
  )),
  rail('text.long', 'layout', [], (variant) => (
    <text
      x={80}
      y={80}
      width={Math.min(900, area().width - 160)}
      contain="width"
      fontSize={useTheme().typography.body}
      color={0xffffffff}
    >
      {variant === 'long' ? longMessage('Paragraph') : LONG_TEXT}
    </text>
  )),
  rail(
    'focus.key',
    'input',
    ['ArrowRight', 'ArrowRight', 'ArrowLeft'],
    (variant) => (
      <Row x={80} y={80} gap={16} autofocus>
        <Button>{label(variant, 'Episodes')}</Button>
        <Button>{label(variant, 'Trailer')}</Button>
        <Button>{label(variant, 'More like this')}</Button>
      </Row>
    ),
  ),

  // ---- Motion: a screen push, a presence in and out.
  (() => {
    let push: Setter<boolean> | undefined;
    const entry: CorpusEntry = {
      id: 'screen-transition.push',
      owner: 'motion',
      text: true,
      mount(variant) {
        const keys = new CorpusKeys();
        const [pushed, setPushed] = createSignal(false);
        push = setPushed;
        const a = area();
        const heading = (text: string) => (
          <text
            x={80}
            y={80}
            width={Math.max(0, a.width - 160)}
            contain="width"
            fontSize={useTheme().typography.title}
            color={0xffffffff}
          >
            {label(variant, text)}
          </text>
        );
        return (
          <Stage keys={keys}>
            <Show
              when={pushed()}
              fallback={
                <ScreenTransition
                  width={a.width}
                  height={a.height}
                  color={0x243145ff}
                >
                  {heading('Home')}
                </ScreenTransition>
              }
            >
              <ScreenTransition
                width={a.width}
                height={a.height}
                color={0x385f92ff}
                motion={{ type: 'slide-up' }}
              >
                {heading('Details')}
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
  // No text: its `long` variant is its default.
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
            <Presence
              when={when()}
              x={80}
              y={80}
              width={400}
              height={240}
              color={0x3c9d5dff}
            />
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
      mount(variant) {
        const keys = new CorpusKeys();
        let stage!: ElementNode;
        const a = area();
        const view = (
          <Stage keys={keys}>
            <view ref={stage} width={a.width} height={a.height}>
              <view
                x={0}
                y={100}
                width={Math.min(800, a.width)}
                height={200}
                clipping
              >
                <Row ref={row} scroll="touch" gap={20}>
                  <For each={range(8)}>
                    {(i) => (
                      <Card
                        index={i}
                        variant={variant}
                        width={180}
                        height={200}
                      />
                    )}
                  </For>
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
        // In scene coordinates, across the rail at the safe area's left edge:
        // from 3/4 of its width to 1/4 (600 to 200 on an 800-wide rail).
        const { x, y, width } = area();
        const w = Math.min(800, width) / 800;
        p.down(1, { x: x + 600 * w, y: y + 200 });
        for (let at = 560; at >= 200; at -= 60) {
          await wait(16);
          p.move(1, { x: x + at * w, y: y + 200 }, false);
        }
        p.up(1, { x: x + 200 * w, y: y + 200 });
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
