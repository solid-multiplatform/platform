// A text field drawn in the scene: the text, the selection behind it, a line
// under what an input method is composing, and the caret. `editor.ts` owns
// what is shown; this file only draws it and answers where a point falls.
//
// The view is a child of the field's own value box (`EditorOptions.parent`)
// and fills it, so it scrolls, clips and hides with the field, and sits under
// whatever the app draws over the field. It is drawn only while the field
// has the keyboard: otherwise its alpha is 0, and the scene's own value and
// pointer target are what show. The caret does not blink: a blink is a
// timer, and an idle scene runs none.
import { createRoot, createSignal, For } from 'solid-js';
import {
  Config,
  getRenderer,
  insertNode,
  sceneRect,
  visibleSceneRect,
  type ElementNode,
} from '@solid-multiplatform/platform';
import type { Point, Rect } from '@solid-multiplatform/platform/input';
import type { FieldState } from './editor.js';

/**
 * How fields look where the scene does not say. Colours are 0xRRGGBBAA. A
 * field's own type size, line and colour (`EditorOptions`) come first.
 */
export interface FieldStyle {
  /** Defaults to the app's `Config.fontSettings.fontFamily`. */
  fontFamily?: string;
  /** Defaults to half the field's height, between 12 and 28. */
  fontSize?: number;
  color?: number;
  selectionColor?: number;
  /** The caret and the composition underline. Default the text colour. */
  caretColor?: number;
}

export interface FieldView {
  update(state: FieldState): void;
  /** The parent may have changed size: fill it again. */
  place(): void;
  /** The offset in the text nearest to a point of the scene. */
  offsetAt(point: Point): number;
  /** Whether a point of the scene is on the part of the field drawn. */
  contains(point: Point): boolean;
  /**
   * Whether a point of the scene is on the field this view draws for: the
   * nearest `textbox` around the parent (its label and padding too), or the
   * parent.
   */
  owns(point: Point): boolean;
  /** Where the field is drawn, and the caret's offset into it, in scene units. */
  area(): { rect: Rect; caret: number };
  dispose(): void;
}

interface Mount {
  /** The node the field draws in, which it fills. */
  parent: ElementNode;
  state: FieldState;
  multiline: boolean;
  style: FieldStyle;
  /** Drawn while focused and empty, as the scene drew it. */
  placeholder?: string;
  placeholderColor?: number;
  /** The scene's line height for the type, if it has one. */
  lineHeight?: number;
  /** An offset into what is shown as an offset into the text. */
  toText(offset: number): number;
  /** The caret moved, or the field did: the input method follows it. */
  caretMoved(): void;
  /** The field was clicked at a point of the scene. */
  click(point: Point): void;
  /** A press on the field is being dragged from `origin` to `point`. */
  drag(point: Point, origin: Point): void;
}

interface Measurer {
  measureText(props: {
    text: string;
    fontFamily: string;
    fontSize: number;
  }): { w: number } | null;
  on(event: 'idle', listener: () => void): void;
  off(event: 'idle', listener: () => void): void;
}

export function mountField(mount: Mount): FieldView {
  const style = mount.style;
  const parent = mount.parent;
  const [state, setState] = createSignal(mount.state);
  const [size, setSize] = createSignal({
    width: parent.width || 0,
    height: parent.height || 0,
  });
  // Bumped when a font arrives, so that what was measured as nothing is
  // measured again.
  const [fonts, setFonts] = createSignal(0);

  const family = (): string =>
    style.fontFamily ?? String(Config.fontSettings.fontFamily ?? '');
  const fontSize = (): number =>
    style.fontSize ?? Math.max(12, Math.min(28, Math.round(size().height / 2)));
  const lineHeight = (): number =>
    mount.lineHeight ?? Math.round(fontSize() * 1.35);
  const color = (): number => style.color ?? 0xffffffff;

  let waiting = false;
  const remeasure = (): void => {
    waiting = false;
    (getRenderer() as unknown as Measurer).off('idle', remeasure);
    setFonts((n) => n + 1);
  };
  /** The width of `text` on one line; 0 until its font has loaded. */
  const measure = (text: string): number => {
    fonts();
    if (text === '') return 0;
    const renderer = getRenderer() as unknown as Measurer;
    // A trailing space has an advance but no ink, and a layout's width may
    // stop at the ink: measured with a mark after it, less the mark.
    const mark = text.endsWith(' ') ? '|' : '';
    const props = { fontFamily: family(), fontSize: fontSize() };
    const measured = renderer.measureText({ ...props, text: text + mark });
    if (measured === null) {
      // The font is still loading. The frame that draws its text ends in an
      // `idle` event: measure again then. No frame, no event.
      if (!waiting) {
        waiting = true;
        renderer.on('idle', remeasure);
      }
      return 0;
    }
    if (mark === '') return measured.w;
    return (
      measured.w - (renderer.measureText({ ...props, text: mark })?.w ?? 0)
    );
  };

  const lines = (): string[] =>
    mount.multiline ? state().display.split('\n') : [state().display];
  /** The offset at which each line starts in what is shown. */
  const starts = (): number[] => {
    const result: number[] = [];
    let at = 0;
    for (const line of lines()) {
      result.push(at);
      at += line.length + 1;
    }
    return result;
  };
  const caretRow = (): number => {
    const offsets = starts();
    let row = 0;
    while (row + 1 < offsets.length && offsets[row + 1]! <= state().caret)
      row++;
    return row;
  };
  const caretX = (): number => {
    const row = caretRow();
    return measure(lines()[row]!.slice(0, state().caret - starts()[row]!));
  };
  // The text scrolls so that the caret stays in view.
  const scrollX = (): number => Math.max(0, caretX() - (size().width - 1));
  // A single line sits in the middle of the box; lines start at its top.
  const top = (): number =>
    mount.multiline ? 0 : Math.max(0, (size().height - lineHeight()) / 2);
  const scrollY = (): number =>
    mount.multiline
      ? Math.max(0, (caretRow() + 1) * lineHeight() - size().height)
      : 0;
  /** The part of line `row` between two offsets, as x and width. */
  const span = (row: number, from: number, to: number): [number, number] => {
    const line = lines()[row]!;
    const start = starts()[row]!;
    const a = Math.max(0, Math.min(line.length, from - start));
    const b = Math.max(0, Math.min(line.length, to - start));
    if (b <= a) return [0, 0];
    const x = measure(line.slice(0, a));
    return [x, measure(line.slice(0, b)) - x];
  };
  /** The placeholder stands in for the first line while there is no text. */
  const hint = (row: number): boolean =>
    row === 0 &&
    state().focused &&
    state().display === '' &&
    mount.placeholder !== undefined;

  let node!: ElementNode;
  const dispose = createRoot((disposeRoot) => {
    node = (
      <view
        width={size().width}
        height={size().height}
        // Drawn while the field has the keyboard. Otherwise nothing of it
        // shows and the pointer passes it: the scene's own value and its
        // pointer target are back.
        alpha={state().focused ? 1 : 0}
        // What makes the field a pointer target of the scene: clicks and
        // drags place the caret and select. It has no focus handlers, so
        // focus traversal never stops on it.
        cursorStyle="text"
        // Its lines scroll to keep the caret in view, inside the value box's
        // clip: along y with several lines, each along x.
        scrollAxis={mount.multiline ? 'y' : undefined}
        onMouseClick={(point) => mount.click(point)}
        onPointerDrag={(phase, point, origin) => {
          if (phase !== 'cancel') mount.drag(point, origin);
        }}
      >
        <For each={lines()}>
          {(line, row) => (
            <view
              x={-scrollX()}
              y={top() + row() * lineHeight() - scrollY()}
              height={lineHeight()}
              scrollAxis="x"
            >
              <view
                x={span(row(), state().selectionStart, state().selectionEnd)[0]}
                width={
                  span(row(), state().selectionStart, state().selectionEnd)[1]
                }
                height={lineHeight()}
                color={style.selectionColor ?? 0x345e91ff}
              />
              <text
                fontFamily={family()}
                fontSize={fontSize()}
                lineHeight={lineHeight()}
                color={
                  hint(row()) ? (mount.placeholderColor ?? color()) : color()
                }
              >
                {hint(row()) ? mount.placeholder! : line}
              </text>
              <view
                x={
                  span(
                    row(),
                    state().compositionStart,
                    state().compositionEnd,
                  )[0]
                }
                y={lineHeight() - 3}
                width={
                  span(
                    row(),
                    state().compositionStart,
                    state().compositionEnd,
                  )[1]
                }
                height={1}
                color={style.caretColor ?? color()}
              />
            </view>
          )}
        </For>
        <view
          x={caretX() - scrollX()}
          y={top() + caretRow() * lineHeight() - scrollY()}
          // No width without the keyboard: the caret is not drawn.
          width={state().focused ? 1 : 0}
          height={lineHeight()}
          color={style.caretColor ?? color()}
        />
      </view>
    ) as unknown as ElementNode;
    return disposeRoot;
  });
  insertNode(parent, node);

  // Where the view is comes from its parent, which it fills: the parent is
  // drawn while the view is hidden, so its place in the last frame is known.
  /** Whether a point of the scene is on the part of `node` on screen. */
  const within = (node: ElementNode, point: Point): boolean => {
    const rect = visibleSceneRect(node);
    return (
      point.x >= rect.x &&
      point.y >= rect.y &&
      point.x < rect.x + rect.width &&
      point.y < rect.y + rect.height
    );
  };
  /** Scene units per unit of the view, along each axis. */
  const scaleOf = (rect: Rect): [number, number] => {
    const { width, height } = size();
    return [
      width > 0 ? rect.width / width : 1,
      height > 0 ? rect.height / height : 1,
    ];
  };

  return {
    update(next) {
      setState(next);
      mount.caretMoved();
    },
    place() {
      setSize({ width: parent.width || 0, height: parent.height || 0 });
      mount.caretMoved();
    },
    offsetAt(point) {
      const rect = sceneRect(parent);
      const [sx, sy] = scaleOf(rect);
      const all = lines();
      const y = (point.y - rect.y) / sy - top() + scrollY();
      const row = Math.max(
        0,
        Math.min(all.length - 1, Math.floor(y / lineHeight())),
      );
      const line = all[row]!;
      const x = (point.x - rect.x) / sx + scrollX();
      // The boundary whose x is nearest: widths grow with the offset, so the
      // search halves the line each step.
      const stops = __solid.text!.graphemes(line);
      let low = 0;
      let high = stops.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        const left = measure(line.slice(0, stops[middle]!));
        const right = measure(line.slice(0, stops[middle + 1]!));
        if (x < (left + right) / 2) high = middle;
        else low = middle + 1;
      }
      return mount.toText(starts()[row]! + stops[low]!);
    },
    contains: (point) => within(parent, point),
    owns(point) {
      let field: ElementNode | undefined = parent;
      while (field !== undefined && field.role !== 'textbox') {
        field = field.parent;
      }
      return within(field ?? parent, point);
    },
    area() {
      const rect = sceneRect(parent);
      return { rect, caret: (caretX() - scrollX()) * scaleOf(rect)[0] };
    },
    dispose() {
      if (waiting)
        (getRenderer() as unknown as Measurer).off('idle', remeasure);
      dispose();
      node.parent?.removeChild(node);
      node.destroy();
    },
  };
}
