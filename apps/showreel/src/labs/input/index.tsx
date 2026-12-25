/**
 * The Input lab (design 10): exactly what the framework's pointer, focus
 * visibility and accessibility cells claim, composed from flow containers.
 *
 * - Controls that hover (their fill changes) and show the hand cursor.
 * - A control with a context menu: a secondary click opens it at the
 *   pointer, Enter opens it at the control; Up/Down move, Enter chooses,
 *   Escape closes and focus returns to the control.
 * - A virtual list of 200 rows the wheel scrolls (only a window is mounted).
 * - A paragraph a drag selects and Control+C (Command+C) copies through the
 *   clipboard service.
 * - Every control above is reached with the arrow keys; two status lines
 *   say whether the focus ring is drawn and what the last action did, for a
 *   person and for the accessibility mirror.
 *
 * Ids: `input.ring`, `input.last`, `input.play`, `input.trailer`,
 * `input.mylist`, `input.context`, `input.row` (the list's status),
 * `input.list` (its viewport), `input.rows.<n>`, `input.paragraph`.
 */
import { createSignal, type JSX } from 'solid-js';
import {
  Button,
  Row,
  Text,
  VirtualColumn,
  useTheme,
} from '@solid-multiplatform/platform/app';
import { sceneRect, type ElementNode } from '@solid-multiplatform/platform';
import { ContextMenu } from '@solid-multiplatform/platform/primitives';
import { isFocusVisible } from '@solid-multiplatform/platform/focusManager';
import { RouteScroller, useGutter } from '../../shell/RouteScroller';

/** How many rows the wheel list holds. */
export const ROW_COUNT = 200;
/** How many of them the list shows at once. */
const SHOWN = 5;
const rows = Array.from({ length: ROW_COUNT }, (_, i) => i);

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export default function InputLab(): JSX.Element {
  const theme = () => useTheme();
  const gutter = useGutter();
  const [last, setLast] = createSignal('nothing yet');
  const [row, setRow] = createSignal(0);
  // Where the context menu opens: the pointer, or the control for a key.
  const [menuAt, setMenuAt] = createSignal<Area>();
  let context: ElementNode | undefined;

  const ring = () => 'Focus ring: ' + (isFocusVisible() ? 'visible' : 'hidden');
  const lastLine = () => 'Last: ' + last();
  const rowLine = () => 'Row ' + (row() + 1) + ' of ' + ROW_COUNT;
  const heading = (id: string, text: string) => (
    <Text
      id={'input.' + id + '.heading'}
      size="title"
      fontWeight={700}
      contain="width"
      marginRight={gutter()}
    >
      {text}
    </Text>
  );
  // A control's height and the list's gap, from the theme: the list shows
  // SHOWN rows whatever the family's sizes.
  const rowGap = () => theme().spacing(1);
  const listHeight = () =>
    SHOWN * theme().metrics.controlHeight + (SHOWN - 1) * rowGap();

  return (
    <RouteScroller id="screen:lab">
      <Text id="lab:input" size="headline" fontWeight={700}>
        Input
      </Text>
      <Text id="input.summary" muted contain="width" marginRight={gutter()}>
        Hover, a context menu, the wheel, text selection and a keyboard walk.
      </Text>
      <Text
        id="input.ring"
        role="status"
        ariaLabel={ring()}
        contain="width"
        marginRight={gutter()}
      >
        {ring()}
      </Text>
      <Text
        id="input.last"
        role="status"
        ariaLabel={lastLine()}
        contain="width"
        marginRight={gutter()}
      >
        {lastLine()}
      </Text>

      {heading('pointer', 'Pointer')}
      <Row id="input.controls" gap={theme().spacing(3)}>
        <Button id="input.play" onPress={() => setLast('Play')}>
          Play
        </Button>
        <Button id="input.trailer" onPress={() => setLast('Trailer')}>
          Trailer
        </Button>
        <Button id="input.mylist" onPress={() => setLast('My List')}>
          My List
        </Button>
      </Row>

      {heading('context', 'Context menu')}
      <Button
        id="input.context"
        ref={(node: ElementNode) => (context = node)}
        onPress={() => {
          if (context !== undefined) setMenuAt(sceneRect(context));
        }}
        onPointerContext={(point: { x: number; y: number }) =>
          setMenuAt({ x: point.x, y: point.y, width: 0, height: 0 })
        }
      >
        Actions
      </Button>
      <Text muted contain="width" marginRight={gutter()}>
        A right-click or Enter opens its menu.
      </Text>

      {heading('wheel', 'Wheel')}
      <Text
        id="input.row"
        role="status"
        ariaLabel={rowLine()}
        contain="width"
        marginRight={gutter()}
      >
        {rowLine()}
      </Text>
      <view
        id="input.list"
        clipping
        height={listHeight()}
        marginRight={gutter()}
        forwardFocus={0}
      >
        <VirtualColumn
          id="input.rows"
          each={rows}
          displaySize={SHOWN}
          gap={rowGap()}
          onSelectedChanged={(_selected, _list, child) => {
            const item = (child as { item?: number } | undefined)?.item;
            if (item !== undefined) setRow(item);
          }}
        >
          {(item) => (
            <Button
              id={'input.rows.' + item()}
              item={item()}
              onPress={() => setLast('Row ' + (item() + 1))}
            >
              {'Row ' + (item() + 1)}
            </Button>
          )}
        </VirtualColumn>
      </view>

      {heading('selection', 'Selection')}
      {/* One short line: a selectable text is sized by its own measure and
          cannot wrap in the column yet (follow-up to the input track). */}
      <Text
        id="input.paragraph"
        selectable
        onSelectionChange={(text) => {
          if (text !== null) setLast('selected ' + text.length + ' characters');
        }}
      >
        Drag across me, then copy.
      </Text>
      <Text muted contain="width" marginRight={gutter()}>
        Control+C or Command+C copies the selection.
      </Text>

      <ContextMenu
        visible={() => menuAt() !== undefined}
        point={() => menuAt() ?? { x: 0, y: 0, width: 0, height: 0 }}
        label="Actions"
        items={[
          { label: 'Copy name', onSelect: () => setLast('context: Copy name') },
          { label: 'Rename', onSelect: () => setLast('context: Rename') },
          {
            label: 'Delete',
            destructive: true,
            onSelect: () => setLast('context: Delete'),
          },
        ]}
        onRequestClose={() => setMenuAt(undefined)}
      />
    </RouteScroller>
  );
}
