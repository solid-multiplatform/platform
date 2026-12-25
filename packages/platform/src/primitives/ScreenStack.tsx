import {
  createRenderEffect,
  createRoot,
  createSignal,
  getOwner,
  on,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import {
  enqueueDelete,
  onAfterLayout,
  type ElementNode,
} from '../core/elementNode.js';
import { activeElement } from '../core/activeElement.js';
import { focusPath } from '../core/focusManager.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import { leftScene } from '../core/leftScene.js';
import { onSettled } from '../core/motion/pose.js';
import {
  screenMotion,
  ScreenRuns,
  type ScreenMotions,
} from '../core/motion/screen.js';
import type { ScreenMotion, ScreenPose } from '../core/motion/tokens.js';
import {
  focusRequested,
  markLeaving,
  requestAutofocus,
} from '../core/postMutation.js';
import { hasFocus, isElementNode } from '../core/utils.js';
import { useTheme } from '../sdk/theme.jsx';
import { windowSize } from '../sdk/viewport.js';
import type {
  ScreenChange,
  ScreenEntry,
  ScreenHistory,
} from './screenHistory.js';
import { ScreenLeaving } from './screenScope.js';

export interface ScreenStackProps<T> {
  /** The history whose current entry the stack shows. */
  history: ScreenHistory<T>;
  /**
   * Motions of the app's own, by kind; the others are the host family's
   * (`motion().screen`). False changes screens at once.
   */
  motion?: ScreenMotions | false;
  /**
   * The screen of an entry. Called once each time the entry is mounted:
   * Back and Forward mount it again, from its snapshot.
   */
  children: (entry: ScreenEntry<T>) => JSX.Element;
}

/** A mounted screen. */
interface Layer {
  readonly id: string;
  readonly node: ElementNode;
  readonly runs: ScreenRuns;
  /** False until a frame can have shown it. */
  drawn: boolean;
  setLeaving(leaving: boolean): void;
  /** The alpha its dim starts at, or undefined for no dim. */
  dim(): number | undefined;
  setDim(alpha: number | undefined): void;
  dispose(): void;
}

const KIND = {
  push: 'push',
  forward: 'push',
  pop: 'pop',
  replace: 'replace',
  initial: undefined,
  reset: undefined,
} as const satisfies Record<
  ScreenChange['kind'],
  keyof ScreenMotions | undefined
>;

/**
 * The screens of a {@link ScreenHistory}, changing as the platform changes
 * them: iOS slides a pushed screen over the one below and back, Android
 * plays its activity open and close, a TV and a desktop crossfade. Each
 * screen fills the window. Focus, input and Back belong to the arriving
 * screen as soon as the change starts; the leaving one is unmounted when the
 * motion ends, and then nothing is scheduled.
 *
 * At most two screens are mounted. Going back during a change turns the same
 * two screens round where they are, at their speed; going on to a third one
 * unmounts the older of them.
 *
 * ```tsx
 * <ScreenStack history={history}>
 *   {(entry) => <Screen>{...}</Screen>}
 * </ScreenStack>
 * ```
 */
export function ScreenStack<T>(props: ScreenStackProps<T>): JSX.Element {
  const owner = getOwner();
  const history = untrack(() => props.history);
  const [backdrop, setBackdrop] = createSignal(false);
  let current = mount(untrack(history.current));
  /** The screen on its way out. */
  let leaving: Layer | undefined;
  /** Bumped by every change: a run's end counts for its own change only. */
  let turn = 0;
  /** The kind of the last change. */
  let last: ScreenChange['kind'] | undefined;

  const root = (
    <view
      width={windowSize().width}
      height={windowSize().height}
      color={backdrop() ? useTheme().colors.background : 0}
      forwardFocus={() => (current.node.setFocus(), true)}
      // A pointer host leaves focus here when what had it, or asked for it,
      // has left with its screen.
      onFocus={(focused) => {
        if (focused === root) current.node.setFocus();
      }}
    />
  ) as unknown as ElementNode;
  root.insertChild(current.node);
  onAfterLayout(() => (current.drawn = true));

  createRenderEffect(on(history.change, ({ kind }) => change(kind)));
  onCleanup(() => {
    turn++;
    current.dispose();
    leaving?.dispose();
  });
  return root as unknown as JSX.Element;

  function mount(entry: ScreenEntry<T>, from?: ScreenPose): Layer {
    // A root of its own: the stack ends a screen, not the change that
    // mounted it. It keeps the stack's owner for its contexts.
    return createRoot((dispose) => {
      const [leaves, setLeaves] = createSignal(false);
      const [dim, setDim] = createSignal(from?.dim);
      let black: ElementNode | undefined;
      // While focus is elsewhere, the element it was on in this screen.
      let focused: ElementNode | undefined;
      // Focus goes back there, else where the screen asks for it.
      const focusScreen: ForwardFocusHandler = function () {
        if (focused !== undefined && !leftScene(focused)) {
          focused.setFocus();
          return true;
        }
        let asked = false;
        for (const child of this.children) {
          if (isElementNode(child) && requestAutofocus(child)) asked = true;
        }
        if (asked) return true;
        const first = this.children[0];
        if (!isElementNode(first)) return false;
        first.setFocus();
        return true;
      };
      const node = (
        <view
          width={windowSize().width}
          height={windowSize().height}
          ariaHidden={leaves()}
          forwardFocus={focusScreen}
          onFocusChanged={(entered, _next, previous) => {
            focused = entered ? undefined : previous;
          }}
        >
          <ScreenLeaving.Provider value={leaves}>
            {untrack(() => props.children(entry))}
          </ScreenLeaving.Provider>
          <Show when={dim() !== undefined}>
            <view
              ref={black}
              width={windowSize().width}
              height={windowSize().height}
              color={0x000000ff}
              alpha={untrack(dim)}
              skipFocus
            />
          </Show>
        </view>
      ) as unknown as ElementNode;
      const runs = new ScreenRuns(node, () => black);
      if (from !== undefined) runs.place(from);
      return {
        id: entry.id,
        node,
        runs,
        drawn: false,
        setLeaving(leaving) {
          if (node._leaving === leaving) return;
          setLeaves(leaving);
          markLeaving(node, leaving);
        },
        dim,
        setDim,
        dispose,
      };
    }, owner);
  }

  function unmount(layer: Layer): void {
    layer.dispose();
    root.removeChild(layer.node);
    enqueueDelete(layer.node, -1);
  }

  function change(kind: ScreenChange['kind']): void {
    const entry = history.current();
    if (entry.id === current.id) return;
    const mine = ++turn;
    const focus = focusPath();
    // A pushed screen that replaced itself before it was drawn (a redirect to
    // a sign-in, say): what the user sees is the push.
    if (kind === 'replace' && last === 'push' && !current.drawn) kind = 'push';
    last = kind;
    const as = KIND[kind];
    const motion =
      as !== undefined && props.motion !== false && root.rendered
        ? screenMotion(as, props.motion)
        : undefined;

    // The screen in view, and the one still leaving it.
    let from: Layer | undefined = current;
    let older = leaving;
    if (!current.drawn) {
      // Two changes in one task: nobody saw the first one's screen, so this
      // change is from the one before it.
      unmount(current);
      from = older;
      older = undefined;
    }

    let mounted = false;
    let to: ScreenPose | undefined = motion?.outgoing.to;
    let uncovered = motion?.backdrop === true;
    if (from?.id === entry.id) {
      // Back before the screen that was coming was ever drawn.
      current = from;
      from = undefined;
    } else if (motion !== undefined && older?.id === entry.id) {
      // Back to the screen that was leaving: the two turn round. They keep
      // their order, and the other goes back where it came from.
      current = older;
      to = from!.runs.away;
    } else {
      if (older !== undefined) {
        // The window shows through what the older screen covered.
        unmount(older);
        uncovered = true;
      }
      if (motion === undefined && from !== undefined) {
        unmount(from);
        from = undefined;
      }
      mounted = true;
      current = mount(entry, motion && from && motion.incoming.from);
      root.insertChild(
        current.node,
        motion?.incomingOnTop === false ? from?.node : undefined,
      );
    }
    leaving = from;
    current.setLeaving(false);
    if (from !== undefined) {
      from.setLeaving(true);
      if (to?.dim !== undefined && from.dim() === undefined) from.setDim(0);
    }
    // A new screen may have asked for focus itself, as it mounted.
    if (
      focus.includes(root) &&
      !hasFocus(current.node) &&
      !(mounted && focusRequested())
    )
      current.node.setFocus();
    setBackdrop(uncovered && from !== undefined);

    // Once layout and focus are done: another change in this task replaces
    // this one before anything has run.
    onAfterLayout(() => {
      if (mine !== turn) return;
      current.drawn = true;
      // The dialog that had focus went with its screen, and focus with it: it
      // is on the removed element, or on what is left around it.
      if (focus[0]?.destroyed && focus.includes(activeElement()!)) {
        current.node.setFocus();
      }
      const runs: SceneAnimationController[] = [];
      if (motion !== undefined) start(motion, to, runs);
      onSettled(runs, () => {
        if (mine === turn) settle();
      });
    });
  }

  function start(
    motion: ScreenMotion,
    to: ScreenPose | undefined,
    runs: SceneAnimationController[],
  ): void {
    current.runs.arrive(motion.incoming, runs);
    leaving?.runs.leave(to ?? {}, motion.outgoing, runs);
  }

  function settle(): void {
    const gone = leaving;
    leaving = undefined;
    current.runs.away = undefined;
    current.setDim(undefined);
    setBackdrop(false);
    if (gone !== undefined) unmount(gone);
  }
}
