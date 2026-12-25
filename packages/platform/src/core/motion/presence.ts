// Presence: a view that enters and exits on renderer runs of its render
// offset, scale and alpha (design 2.6). It enters after layout, from poses
// resolved against its laid-out size, so it lands where layout puts it,
// also when layout moves it mid-run: layout owns x and y, presence only the
// offset. An exit and a re-entry never stop the run under way: each starts
// the opposite run, which takes the props over with their speed, so an
// interrupted view turns round on the same node and is never copied.
// Nothing is scheduled once a run has settled.
import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../elementNode.js';
import { markLeaving, onAfterLayout } from '../postMutation.js';
import { motionPolicy } from './policy.js';
import {
  awaitingSize,
  resolvePose,
  restOf,
  restProps,
  writePose,
  type PoseProps,
  type Rest,
} from './pose.js';
import {
  motion,
  type MotionSpec,
  type Pose,
  type PresenceKind,
  type PresenceMotion,
} from './tokens.js';

/** A kind of the family's, or the parts of its `fade` to replace. */
export type PresenceMotionOption = PresenceKind | Partial<PresenceMotion>;

/** The motion `option` names on this host; its `fade` when unset. */
export function presenceMotion(
  option: PresenceMotionOption | undefined,
): PresenceMotion {
  const kinds = motion().presence;
  if (option === undefined) return kinds.fade;
  if (typeof option === 'string') return kinds[option] ?? kinds.fade;
  return { ...kinds.fade, ...option };
}

type Phase = 'rest' | 'pending' | 'entering' | 'exiting' | 'gone';

/** One view's entrance and exit, as renderer runs on that view. */
export class PresenceRuns {
  phase: Phase = 'rest';
  /** Bumped by every enter, exit and stop: a run's end counts for its turn only. */
  private turn = 0;
  private runs: SceneAnimationController[] = [];
  private readonly rest: Rest;

  constructor(
    readonly node: ElementNode,
    private readonly motion: () => PresenceMotion,
  ) {
    // The app's alpha and scale: read before any pose is written.
    this.rest = restOf(node);
  }

  /**
   * Hides the view at its entering alpha now, so nothing shows before it
   * enters, and enters it after the next layout.
   */
  enterAfterLayout(): void {
    const from = this.spec().from;
    if (from.alpha !== undefined)
      this.node.setImmediate('alpha', from.alpha * this.rest.alpha);
    this.phase = 'pending';
    const turn = ++this.turn;
    onAfterLayout(() => {
      if (turn === this.turn) this.enter();
    });
  }

  /**
   * Runs to rest: from the entering pose after `enterAfterLayout`, from
   * where the view is otherwise (a reversal of its exit).
   */
  enter(): void {
    const m = this.spec();
    const node = this.node;
    const fresh = this.phase === 'pending';
    const turn = ++this.turn;
    let from = m.from;
    if (fresh && node.rendered) {
      const sized = awaitingSize(node, from);
      if (sized !== undefined) {
        from = sized.now;
        this.slideWhenSized(sized.later, m.enter, turn);
      }
      writePose(node, resolvePose(node, from, this.rest));
    }
    this.phase = 'entering';
    this.play(
      restProps(this.rest, from, fresh ? undefined : m.to),
      m.enter,
      m.fadeEnter,
      turn,
      () => {
        this.phase = 'rest';
      },
    );
  }

  /**
   * The percentages of a size a text has not given the view yet. The text
   * is measured once the rising alpha draws it, and the view is laid out in
   * that same frame (the text's `loaded`): the slide starts then, from its
   * full offset, before the frame is drawn. It queues nothing while it
   * waits: it runs in a pass something else queues.
   */
  private slideWhenSized(offset: Pose, spec: MotionSpec, turn: number): void {
    onAfterLayout(() => {
      if (turn !== this.turn || this.phase !== 'entering') return;
      const node = this.node;
      if (awaitingSize(node, offset) !== undefined)
        return this.slideWhenSized(offset, spec, turn);
      writePose(node, resolvePose(node, offset, this.rest));
      run(node, restProps(this.rest, offset), spec, this.runs);
    }, true);
  }

  /**
   * Runs from where the view is to its exit pose, then calls `done`. A view
   * that has not entered yet is done at once.
   */
  exit(done: () => void): void {
    const m = this.spec();
    const turn = ++this.turn;
    const finish = () => {
      this.phase = 'gone';
      done();
    };
    if (this.phase === 'pending') {
      finish();
      return;
    }
    this.phase = 'exiting';
    this.play(
      resolvePose(this.node, m.to ?? m.from, this.rest),
      m.exit,
      m.fadeExit,
      turn,
      finish,
    );
  }

  /**
   * The motion as the policy plays it. Under Reduced Motion a view fades
   * where it is (HIG, Accessibility: "replacing transitions in x-, y-, and
   * z-axes with fades"): the poses keep only alpha, so an exit never jumps
   * to an offset or a scale before it fades. Untracked: a node's create and
   * destroy hooks run inside the insert that made it, which must not make
   * the view again when the user's setting changes.
   */
  private spec(): PresenceMotion {
    const m = this.motion();
    if (untrack(motionPolicy) !== 'reduced') return m;
    const faded: PresenceMotion = { ...m, from: { alpha: m.from.alpha ?? 0 } };
    return m.to === undefined
      ? faded
      : { ...faded, to: { alpha: m.to.alpha ?? 0 } };
  }

  /** Stops the runs: the view stays where it is. */
  stop(): void {
    ++this.turn;
    const runs = this.runs;
    this.runs = [];
    for (const run of runs) run.stop();
  }

  private play(
    props: PoseProps,
    spec: MotionSpec,
    fade: MotionSpec | undefined,
    turn: number,
    done: () => void,
  ): void {
    const node = this.node;
    if (!node.rendered) {
      writePose(node, props);
      done();
      return;
    }
    const runs: SceneAnimationController[] = [];
    if (fade !== undefined && props.alpha !== undefined) {
      const { alpha, ...others } = props;
      run(node, { alpha }, fade, runs);
      run(node, others, spec, runs);
    } else run(node, props, spec, runs);
    this.runs = runs;
    if (runs.every((r) => r.state === 'stopped')) {
      done();
      return;
    }
    // One run, the common case, is waited on directly: done before anyone
    // who waits on the run after it was started.
    const settled =
      runs.length === 1
        ? runs[0]!.waitUntilStopped()
        : Promise.all(runs.map((r) => r.waitUntilStopped()));
    void settled.then(() => {
      if (turn === this.turn) done();
    });
  }
}

/** Starts one run of `props`, or writes them when `spec` takes no time. */
function run(
  node: ElementNode,
  props: PoseProps,
  spec: MotionSpec,
  runs: SceneAnimationController[],
): void {
  if (Object.keys(props).length === 0) return;
  if (spec.spring === undefined && !(spec.duration > 0)) {
    writePose(node, props);
    return;
  }
  runs.push(node.animate(props, spec).start());
}

export interface PresenceOptions {
  /** Whether the content is shown. */
  when: boolean | Accessor<boolean>;
  /** A kind of the host's family, or a motion of its own; `'fade'` by default. */
  motion?: PresenceMotionOption | Accessor<PresenceMotionOption | undefined>;
  /** Called once an exit has finished and the content left. */
  onExited?(): void;
}

export interface PresenceValues {
  /** True while entering, shown or exiting: render the subtree on this. */
  mounted: Accessor<boolean>;
  /** Pass to the scene element that enters and exits. */
  ref(node: ElementNode): void;
}

/**
 * Enter and exit a scene subtree on renderer runs. Content shown from the
 * start renders at rest; content shown later enters after layout. Reduced
 * Motion replaces the movement with a fade (core/motion/policy.ts).
 *
 * ```tsx
 * const panel = createPresence({ when: open, motion: 'slide-up' });
 * <Show when={panel.mounted()}>
 *   <view ref={panel.ref} ... />
 * </Show>
 * ```
 */
export function createPresence(options: PresenceOptions): PresenceValues {
  const when = () =>
    typeof options.when === 'function' ? options.when() : options.when;
  const spec = () =>
    untrack(() =>
      presenceMotion(
        typeof options.motion === 'function'
          ? options.motion()
          : options.motion,
      ),
    );
  // The first view of content shown from the start is at rest.
  let initial = untrack(when);
  const [mounted, setMounted] = createSignal(initial);
  const [element, setElement] = createSignal<ElementNode>();
  let bound: PresenceRuns | undefined;

  function exited() {
    setMounted(false);
    options.onExited?.();
  }

  // An effect, not the ref: Solid calls a ref before it sets the element's
  // props, and the view's rest is the alpha and scale the app gave it.
  createEffect(
    on([when, element], ([visible, node]) => {
      if (visible) setMounted(true);
      if (node === undefined) {
        bound?.stop();
        bound = undefined;
        if (!visible && untrack(mounted)) exited();
        return;
      }
      if (bound?.node !== node) {
        bound?.stop();
        bound = new PresenceRuns(node, spec);
        if (initial) initial = false;
        else if (visible) bound.enterAfterLayout();
      }
      if (visible) {
        // Mid-exit, or exited on a view the app kept mounted: back from
        // where it is.
        if (bound.phase === 'exiting' || bound.phase === 'gone') {
          markLeaving(node, false);
          bound.enter();
        }
      } else if (bound.phase !== 'exiting' && bound.phase !== 'gone') {
        markLeaving(node, true);
        bound.exit(exited);
      }
    }),
  );

  onCleanup(() => bound?.stop());

  return {
    mounted,
    ref(node) {
      setElement(node);
      onCleanup(() =>
        setElement((current) => (current === node ? undefined : current)),
      );
    },
  };
}
