import {
  createSignal,
  createMemo,
  createEffect,
  createRenderEffect,
  JSX,
  on,
  untrack,
  Index,
  onCleanup,
  splitProps,
} from 'solid-js';
import {
  type NodeProps,
  ElementNode,
  NewOmit,
  isElementNode,
} from '@solid-multiplatform/platform';
import { activeElement } from '../core/activeElement.js';
import { motion } from '../core/motion/tokens.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import { focusPath, followingFocus } from '../core/focusManager.js';
import { viewport } from '../sdk/viewport.js';
import { chainFunctions, chainRefs } from './utils/chainFunctions.js';
import { applyNavigationTransition } from './utils/handleNavigation.js';
import {
  keyIndex,
  registerFocusKey,
  registerItemSource,
  setItemKey,
  unregisterFocusKey,
  unregisterItemSource,
} from './screenHistory.js';

export interface GridItemProps<T> {
  item: T;
  index: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface GridProps<T> extends NewOmit<NodeProps, 'children'> {
  /** Stable key for screen-history focus restore. */
  focusKey?: string;
  items: readonly T[];
  /** Stable key for one entry; screen-history restore resolves it against `items`. */
  itemKey?: (item: T) => string;
  children: (props: GridItemProps<T>) => JSX.Element;
  /** Cell height. Defaults to the cell width over `itemAspectRatio`. */
  itemHeight?: number;
  /** Cell width. Defaults to the grid's width shared out among its columns. */
  itemWidth?: number;
  /** Cell width over cell height, when no `itemHeight` is given. Defaults to 1. */
  itemAspectRatio?: number;
  /** Gap between cells, across and down. */
  itemOffset?: number;
  /** Cells per row. Defaults to as many as the width holds at `minItemWidth`. */
  columns?: number;
  /**
   * The narrowest a cell may be when the grid picks its columns from its
   * width. Defaults to `itemWidth`, or 300.
   */
  minItemWidth?: number;
  looping?: boolean;
  scroll?: 'auto' | 'none';
  /** Index of the cell focus is on, or goes to when it enters the grid. */
  selected?: number;
  onSelectedChanged?: (
    index: number,
    grid: ElementNode,
    elm?: ElementNode,
  ) => void;
}

// A row step scrolls y: a held Up or Down tracks it (applyNavigationTransition).
const rowStep = { y: true } as const;

/** Cells are this wide at least when nothing else says how wide. */
const DEFAULT_MIN_ITEM_WIDTH = 300;

export function Grid<T>(props: GridProps<T>): JSX.Element {
  const [, rest] = splitProps(props, [
    'focusKey',
    'items',
    'itemKey',
    'children',
    'itemHeight',
    'itemWidth',
    'itemAspectRatio',
    'itemOffset',
    'columns',
    'minItemWidth',
    'looping',
    'scroll',
    'selected',
    'onSelectedChanged',
  ]);
  let gridRef!: ElementNode;
  const indexByKey = createMemo(() =>
    keyIndex(props.items, props.itemKey, 'Grid'),
  );
  const count = () => props.items?.length ?? 0;

  // The cells fit the grid's width: its `width`, or what its parent gave it
  // when it was rendered (a node with no width fills its parent).
  const [measured, setMeasured] = createSignal(0);
  const gap = () => props.itemOffset ?? 0;
  const width = () => props.width ?? (measured() || viewport().width);
  const columns = createMemo(() => {
    if (props.columns) return props.columns;
    const min = props.minItemWidth ?? props.itemWidth ?? DEFAULT_MIN_ITEM_WIDTH;
    return Math.max(1, Math.floor((width() + gap()) / (min + gap())));
  });
  const itemWidth = createMemo(
    () =>
      props.itemWidth ??
      Math.max(0, Math.floor((width() - gap() * (columns() - 1)) / columns())),
  );
  const itemHeight = createMemo(
    () =>
      props.itemHeight ??
      Math.round(itemWidth() / (props.itemAspectRatio || 1)),
  );
  const totalWidth = createMemo(() => itemWidth() + gap());
  const totalHeight = createMemo(() => itemHeight() + gap());
  const rows = createMemo(() => Math.ceil(count() / columns()));

  // The cell focus is on is the node's `selected`, as in a Row or Column: a
  // tap, a hover, Tab and a restore keep it current (the focus manager selects
  // the child focus entered), so the next arrow moves from where focus is.
  const current = () =>
    Math.min(Math.max(gridRef?.selected ?? 0, 0), Math.max(0, count() - 1));
  // The cell whose row is scrolled to the top. Keys and `selected` move it
  // with focus; a tap does not, so the tapped cell stays under the finger.
  const [anchor, setAnchor] = createSignal(untrack(() => props.selected ?? 0));
  const holdsFocus = () => untrack(focusPath).indexOf(gridRef) !== -1;

  // The last cell asked for focus, and the focus path when it was asked: a
  // second ask before focus has moved at all (autofocus forwards twice until
  // core keeps one focus request) is the same move, and is not reported
  // again. Every focus change publishes a new path array, so any move in
  // between (focus applied, a tap, leaving the grid) makes the next ask new.
  let asked: ElementNode | undefined;
  let askedOn: readonly ElementNode[] | undefined;

  /** Focuses cell `index`; false when it was focused already. */
  function focusAt(index: number): boolean {
    const cell = gridRef.children[index];
    if (!isElementNode(cell)) return false;
    gridRef.selected = index;
    setAnchor(index);
    if (untrack(activeElement) === cell) return false;
    const path = untrack(focusPath);
    const again = cell === asked && path === askedOn;
    asked = cell;
    askedOn = path;
    cell.setFocus();
    if (!again) props.onSelectedChanged?.call(gridRef, index, gridRef, cell);
    return true;
  }

  // Focus on the grid itself goes on to its selected cell. Focus that lands
  // on a cell (a tap, a restore) stays there.
  const enter: ForwardFocusHandler = function () {
    return untrack(() => {
      if (count() === 0 || !isElementNode(gridRef.children[current()]))
        return false;
      focusAt(current());
      return true;
    });
  };

  // Focus reached a cell without the grid's own keys: a tap, a hover, Tab,
  // setFocus() or a restore. The cell becomes the cursor and is reported, as
  // a Row reports it. A restore (followingFocus 'land') scrolls its row to
  // the top, where the arrows would have left it; anything else keeps the
  // scroll, so the grid does not move under the pointer.
  function onChildFocused(child: ElementNode) {
    const children = gridRef.children;
    if (children[gridRef.selected ?? 0] === child) return;
    const index = children.indexOf(child);
    if (index === -1 || index >= count()) return;
    gridRef.selected = index;
    if (followingFocus() === 'land') setAnchor(index);
    props.onSelectedChanged?.call(gridRef, index, gridRef, child);
  }

  function moveFocus(delta: number) {
    const total = count();
    if (total === 0) return false;
    const from = current();
    const perRow = columns();
    let next = from + delta;
    if (next < 0 || next >= total) {
      if (!props.looping) return false;
      if (delta < 0) {
        const lastRowStart = total - (total % perRow) || total - perRow;
        const target = lastRowStart + (from % perRow);
        next = target < total ? target : target - perRow;
      } else {
        next = from % perRow;
      }
    }
    return focusAt(next);
  }

  function handleHorizontalFocus(delta: number) {
    const total = count();
    if (total === 0) return false;
    const from = current();
    const perRow = columns();
    let next = from + delta;
    const isWithinRow = Math.floor(next / perRow) === Math.floor(from / perRow);
    if (!(next >= 0 && next < total && isWithinRow)) {
      if (!props.looping) return false;
      const rowStart = Math.floor(from / perRow) * perRow;
      const rowEnd = Math.min(rowStart + perRow - 1, total - 1);
      next =
        delta > 0
          ? next > rowEnd
            ? rowStart
            : next
          : next < rowStart
            ? rowEnd
            : next;
    }
    return focusAt(next);
  }

  // A new `selected` moves the cursor; focus follows only if the grid has it.
  createEffect(
    on(
      () => props.selected,
      (selected) => {
        if (selected === undefined || gridRef === undefined) return;
        untrack(() => {
          if (selected < 0 || selected === gridRef.selected) return;
          // Past the items (they have not arrived yet): the cursor waits
          // there, and focus enters on it once that cell exists.
          if (selected >= count()) gridRef.selected = selected;
          else if (holdsFocus()) focusAt(selected);
          else {
            gridRef.selected = selected;
            setAnchor(selected);
          }
        });
      },
      { defer: true },
    ),
  );

  // New items while the grid has focus: focus a cell that exists (the grid
  // itself had focus while it was empty, or the focused cell went away).
  createEffect(() => {
    if (props.items && count() > 0 && gridRef && holdsFocus()) {
      queueMicrotask(() => {
        if (count() > 0) focusAt(current());
      });
    }
  });

  // Keep the cursor inside the data. Shrinking the list while the grid is
  // focused would otherwise scroll to a row that no longer exists.
  createEffect(() => {
    const total = count();
    if (total === 0 || gridRef === undefined) return;
    if ((gridRef.selected ?? 0) >= total) gridRef.selected = total - 1;
    if (untrack(anchor) >= total) setAnchor(total - 1);
  });

  function scrollToIndex(
    this: ElementNode,
    index: number,
    options?: { noFocus?: boolean },
  ) {
    untrack(() => {
      const total = count();
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(index, total - 1));
      gridRef.selected = clamped;
      setAnchor(clamped);
      if (options?.noFocus) return;
      if (holdsFocus()) focusAt(clamped);
      else gridRef.setFocus();
    });
  }

  const scrollY = createMemo(() =>
    props.scroll === 'none'
      ? (props.y ?? 0)
      : -Math.floor(anchor() / columns()) * totalHeight() + (props.y || 0),
  );

  onCleanup(() => {
    if (gridRef === undefined) return;
    unregisterFocusKey(gridRef, props.focusKey);
    unregisterItemSource(gridRef);
  });
  return (
    <view
      {...rest}
      ref={chainRefs((el) => {
        const node = el as ElementNode;
        gridRef = node;
        registerFocusKey(node, props.focusKey);
        registerItemSource(node, indexByKey);
      }, props.ref)}
      onCreate={chainFunctions(rest.onCreate, (el: ElementNode) => {
        // Rendered without a width, the node took its parent's.
        if (props.width === undefined) setMeasured(el.width || 0);
      })}
      selected={/* @once */ props.selected ?? 0}
      forwardFocus={enter}
      onChildFocused={/* @once */ onChildFocused}
      transition={/* @once */ { y: motion().scroll }}
      height={totalHeight() * rows()}
      scrollToIndex={/* @once */ scrollToIndex}
      onUp={chainFunctions(rest.onUp, (e: KeyboardEvent) => {
        applyNavigationTransition(gridRef, rowStep, e?.repeat === true);
        return moveFocus(-columns());
      })}
      onDown={chainFunctions(rest.onDown, (e: KeyboardEvent) => {
        applyNavigationTransition(gridRef, rowStep, e?.repeat === true);
        return moveFocus(columns());
      })}
      onLeft={chainFunctions(rest.onLeft, () => handleHorizontalFocus(-1))}
      onRight={chainFunctions(rest.onRight, () => handleHorizontalFocus(1))}
      y={scrollY()}
    >
      <Index each={props.items}>
        {(item, index) => {
          const node = (
            <props.children
              item={item()}
              index={index}
              width={itemWidth()}
              height={itemHeight()}
              x={(index % columns()) * totalWidth()}
              y={Math.floor(index / columns()) * totalHeight()}
            />
          ) as unknown;
          if (isElementNode(node) && props.itemKey !== undefined) {
            const itemKey = props.itemKey;
            createRenderEffect(() => setItemKey(node, itemKey(item())));
          }
          return node as JSX.Element;
        }}
      </Index>
    </view>
  );
}
