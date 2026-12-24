import { createEffect, createMemo, on, onCleanup, type JSX } from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import { isElementNode } from '../core/utils.js';
import type { Point } from '../sdk/input.js';
import { useThemeAccessor } from '../sdk/theme.jsx';
import { viewport } from '../sdk/viewport.js';
import { Modal } from './Modal.jsx';

// Focus on the sheet goes to the first of the app's children that takes it
// (the panel's second child holds them); with none that view keeps it.
const focusContent: ForwardFocusHandler = function () {
  const children = this.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (isElementNode(child) && !child.skipFocus) {
      child.setFocus();
      return true;
    }
  }
  return false;
};

export interface SheetProps {
  visible: boolean | (() => boolean);
  onRequestClose?(): void;
  /** Accessible name, also used as the default title. */
  label: string;
  title?: string;
  /** Height in logical units; defaults to 60% of the window (max 640). */
  height?: number;
  /** Keep the panel above the software keyboard. Defaults to true. */
  avoidKeyboard?: boolean;
  /** Drag the header down to dismiss. Defaults to false. */
  swipeToDismiss?: boolean;
  initialFocus?: ElementNode | (() => ElementNode | undefined);
  children?: JSX.Element;
}

/**
 * Bottom sheet. This is the Flutter `showModalBottomSheet` shape built on the
 * same modal behaviour: dimmed barrier, safe-area padding, Back/Escape close
 * and focus restoration.
 */
export function Sheet(props: SheetProps): JSX.Element {
  return (
    <Modal
      visible={props.visible}
      onRequestClose={props.onRequestClose}
      label={props.label}
      transparent
      // A sheet dims its parent and its own surface takes the tap: a tap
      // inside must not fall through to the barrier and dismiss it.
      barrierColor={0x00000080}
      useSafeArea={false}
      initialFocus={props.initialFocus}
    >
      <SheetPanel {...props} />
    </Modal>
  );
}

function SheetPanel(props: SheetProps): JSX.Element {
  // The sheet is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  // The header (the drag handle's area) is a row and its margins tall.
  const header = () => theme().metrics.rowHeight + theme().spacing(6);
  const safe = () => viewport().insets.safeArea;
  const keyboard = () =>
    props.avoidKeyboard === false ? 0 : viewport().insets.ime.bottom;
  const bottom = () => Math.max(safe().bottom, keyboard());
  const height = () =>
    Math.max(
      0,
      Math.min(
        props.height ?? Math.min(640, viewport().height * 0.6),
        viewport().height - safe().top - bottom(),
      ),
    );
  const top = createMemo(() => viewport().height - height() - bottom());
  const enabled =
    props.swipeToDismiss === true && props.onRequestClose !== undefined;
  let panel!: ElementNode;
  let moving: SceneAnimationController | undefined;
  let drag:
    | {
        start: number;
        offset: number;
        y: number;
        time: number;
        velocity: number;
      }
    | undefined;

  function stop() {
    const previous = moving;
    moving = undefined;
    previous?.stop();
  }

  if (enabled) {
    onCleanup(stop);
    createEffect(
      on(
        top,
        () => {
          drag = undefined;
          stop();
          panel.setImmediate('y', top());
        },
        { defer: true },
      ),
    );
  }

  function onDrag(
    phase: 'start' | 'move' | 'end' | 'cancel',
    point: Point,
    origin: Point,
  ) {
    const time = performance.now();
    if (phase === 'start') {
      if (Math.abs(point.x - origin.x) > Math.abs(point.y - origin.y)) return;
      stop();
      drag = {
        start: point.y,
        offset: Math.max(0, panel.y - top()),
        y: point.y,
        time,
        velocity: 0,
      };
      return;
    }
    if (!drag) return;

    const distance = Math.max(0, drag.offset + point.y - drag.start);
    if (phase !== 'cancel') {
      if (drag.y !== point.y) {
        const elapsed = Math.max(8, time - drag.time);
        drag.velocity = (point.y - drag.y) / elapsed;
        drag.y = point.y;
        drag.time = time;
      }
      panel.setImmediate('y', top() + distance);
    }
    if (phase === 'move') return;

    const velocity = time - drag.time < 80 ? drag.velocity : 0;
    drag = undefined;
    if (panel.y === top()) return;
    const closing =
      phase === 'end' && distance + Math.max(0, velocity) * 140 >= height() / 3;
    const run = panel
      .animate(
        { y: closing ? viewport().height : top() },
        {
          spring: { stiffness: 260, damping: 34, velocity: velocity * 1_000 },
        },
      )
      .start();
    moving = run;

    const finish = () => {
      if (moving !== run) return;
      moving = undefined;
      if (closing) {
        props.onRequestClose?.();
        // A controlled sheet can decline a close request.
        if (
          typeof props.visible === 'function' ? props.visible() : props.visible
        )
          panel.setImmediate('y', top());
      }
    };
    if (run.state === 'stopped') finish();
    else void run.waitUntilStopped().then(finish);
  }

  return (
    <view
      ref={panel}
      x={0}
      y={top()}
      width={viewport().width}
      height={height() + bottom() - keyboard()}
      color={theme().colors.surfaceRaised}
      borderRadius={[theme().radius.medium, theme().radius.medium, 0, 0]}
      forwardFocus={1}
      onMouseClick={() => true}
    >
      <view
        width={viewport().width}
        height={header()}
        onPointerDrag={enabled ? onDrag : undefined}
      >
        <text
          skipFocus
          x={theme().spacing(7) + safe().left}
          y={Math.round((header() - theme().typography.title) / 2)}
          fontSize={theme().typography.title}
          color={theme().colors.text}
        >
          {props.title ?? props.label}
        </text>
        {enabled && (
          <view
            x={(viewport().width - theme().spacing(9)) / 2}
            y={theme().spacing(2)}
            width={theme().spacing(9)}
            height={theme().spacing(1)}
            borderRadius={theme().spacing(1) / 2}
            color={theme().colors.textMuted}
          />
        )}
      </view>
      <view
        x={theme().spacing(6) + safe().left}
        y={header() + theme().spacing(2)}
        width={Math.max(
          0,
          viewport().width -
            safe().left -
            safe().right -
            2 * theme().spacing(6),
        )}
        height={Math.max(
          0,
          height() - header() - theme().spacing(2) - theme().spacing(6),
        )}
        forwardFocus={focusContent}
      >
        {props.children}
      </view>
    </view>
  );
}
