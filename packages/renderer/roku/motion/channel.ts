/**
 * Native motion on Roku: the renderer sends the runs the render thread plays,
 * every x, y and alpha run of a motion node.
 *
 * A node that the render thread animates is a `SolidMotionGroup`
 * (packages/platform/hosts/roku/components): one SceneGraph Animation per
 * channel, `x` and `y` (the components of `translation`) and `alpha`
 * (`opacity`), driven by `<channel>Request` and reporting through
 * `<channel>State`.
 *
 * Every run is sent with its curve baked into keys (motion/curve.ts): the
 * device computes `keyValue[i] = to + (from - to) * a[i] + v * b[i]` and plays
 * them linearly, so every easing, bezier, function, spring, delay, repeat,
 * reverse and loop runs on the render thread, and a run that takes a moving
 * prop over goes on at its speed.
 *
 * Model and presentation. The JS node keeps the model; the device keeps the
 * presentation. While a run is attached to a channel, reads of its prop return
 * an estimate of the presentation: the run's curve at the renderer's turn
 * clock (at the last JavaScript frame while that clock steps other props, see
 * readTime), measured from the flush that sent it (`t0`), or a write made
 * since the last flush. The rules, numbered as in the design (R1-R10):
 *
 * - R1 A run starts from the JS model (sent as `from`), unless the device
 *   holds a value JS does not know (the channel's `truth`: a run of it was
 *   stopped or taken over mid-flight); then the device starts from its live
 *   value. The request is queued, not written: it goes out at the end of the
 *   flush slice that writes the node, after the node's own writes, and that
 *   flush's turn clock is `t0`. Until then reads return `from`.
 * - R2 A JS write to a prop under a run sets the model and is read back until
 *   the next flush; it is not sent (the run overwrites it, as on WebGL). A
 *   write to a channel with no run reaches the device in that flush; while
 *   another channel of the node is under a run or holds a device value, it
 *   goes out as a `snap` request of its own channel, which leaves the others
 *   alone.
 * - R3 `stop()` freezes the estimate at the turn clock into the model (reads
 *   are equal from then on) and holds the device where it is on screen. Its
 *   reply never writes the model, nor does any report of a run that is no
 *   longer attached. A write after stop() reaches the device.
 * - R4 The end report (or the run's lost-report deadline) puts the model where
 *   the timeline ends (the target, or the start after `stopMethod: 'reverse'`)
 *   and lets the flush write it from then on.
 * - R5 pause/resume map to the device's; the estimate holds at the pause and
 *   resumes with `t0` moved on by its length. `renderer.pause()` holds every
 *   run the same way without changing its controller's state.
 * - R6 A run that takes a channel from another starts from the device's live
 *   value (its estimate is the old run's) at the old run's speed, and the old
 *   run lets go of that channel.
 * - R8 A node's runs end with it.
 * - R9 A run of no length lands at once: a plain write.
 * - R10 A change of what a prop maps to on the device (mount, RTL, the box or
 *   parent width) while a run moves it lands when the run ends: the flush
 *   after the end writes the mapped value. The run itself goes on to the
 *   value its start mapped to.
 */
import { setProp } from '@roku-sdk/solid';
import type { RokuNode } from '../node.js';
import { LOST_REPORT_MARGIN_MS, nowMs } from './flight.js';
import type { Flight } from './flight.js';
import { RokuMotionController } from './controller.js';
import { bake, basesAt, type BakedCurve, type Motion, type Timing } from './curve.js';

export type MotionKey = 'x' | 'y' | 'alpha';

export const isMotionKey = (key: string): key is MotionKey => key === 'x' || key === 'y' || key === 'alpha';

/** The part of one run that moves one channel. Values are in prop space. */
export interface Leg {
  readonly run: RokuMotionController;
  readonly key: MotionKey;
  /** Where the run starts: the value sent, or the estimate of the live value. */
  from: number;
  to: number;
  /** The run's timing, its speed in the bases (units per second), and its baked curve. */
  readonly timing: Timing;
  readonly v: number;
  readonly curve: BakedCurve;
  /** The device starts from its own value: no `from` is sent. */
  live: boolean;
  /** The serial of the last request sent for this leg; 0 before its start goes out. */
  serial: number;
  /** The device value the timeline ends at, as sent. */
  sentEnd: number;
}

/** Where `leg`'s timeline ends, in prop space. */
const endOf = (leg: Leg) => leg.to + (leg.from - leg.to) * leg.curve.end;

type Op =
  | { action: 'start'; leg: Leg }
  | { action: 'stop' }
  | { action: 'pause' }
  | { action: 'resume' }
  | { action: 'snap'; to: number };

/** One channel of a node on the device. */
export interface Channel {
  readonly key: MotionKey;
  /** The run that drives the channel now. */
  leg: Leg | undefined;
  /** A run was sent and has not ended: the device may be playing it, or holding it paused. */
  active: boolean;
  /** The device holds a value JS does not know exactly: a run of it was stopped or taken over mid-flight. */
  truth: boolean;
  /** A JS write made while a run is attached, read back until the next flush (R2). */
  pendingFrom: number | undefined;
  /** The request the next flush sends. */
  op: Op | undefined;
  /** What JS believes the device field holds (device space); NaN when it does not know. */
  value: number;
  /** The state output is bound. */
  bound: boolean;
}

/** The channels of a node that has had a native run. */
export interface NodeMotion {
  x: Channel;
  y: Channel;
  alpha: Channel;
}

const channel = (key: MotionKey, value: number): Channel => ({
  key,
  leg: undefined,
  active: false,
  truth: false,
  pendingFrom: undefined,
  op: undefined,
  value,
  bound: false,
});

/** The JS-side name of a channel's state output (`xState` -> `onXState`). */
const OUTPUTS: Record<MotionKey, string> = { x: 'onXState', y: 'onYState', alpha: 'onAlphaState' };
const REQUESTS: Record<MotionKey, string> = { x: 'xRequest', y: 'yRequest', alpha: 'alphaRequest' };

let nextSerial = 0;

/** A channel the flush may write directly: no run on the device, no device-held value, no hold or snap on its way. */
const clean = (c: Channel) => !c.active && !c.truth && (c.op === undefined || c.op.action === 'start');

/** What the motion system needs of the renderer. */
export interface MotionHost {
  markDirty(node: RokuNode): void;
  /** While the JavaScript clock steps runs, the time of its last frame if that is current at `now`; else null. */
  frameTime(now: number): number | null;
}

export class MotionSystem {
  /** Legs attached to a channel. While none is, absX/absY use the world cache. */
  attached = 0;
  /** Native runs started, one per prop (stats()). */
  runs = 0;
  /** Nodes whose requests go out at the end of the flush slice. */
  private outbox: RokuNode[] = [];
  private turn: number | undefined = undefined;
  private readonly resetTurn = () => {
    this.turn = undefined;
  };
  /** The renderer is paused (app in the background): runs are held. */
  suspended = false;
  /** Runs with an attached leg. */
  readonly live = new Set<RokuMotionController>();

  constructor(
    private readonly host: MotionHost,
    readonly flight: Flight,
  ) {}

  /**
   * The renderer's turn clock: one time per turn, so every read of one turn
   * sees one presentation. A read arms the microtask that ends the turn.
   */
  now(): number {
    if (this.turn === undefined) {
      this.turn = nowMs();
      void Promise.resolve().then(this.resetTurn);
    }
    return this.turn;
  }

  /**
   * The time reads see: the turn clock, or while the JavaScript clock steps
   * runs (props not yet on the render thread), its last frame, the time of
   * every value it stepped, as long as that frame is current (under two
   * frames old). So a scene reads at one time whichever clock runs a prop: an
   * x on the render thread and a colour on the JavaScript clock started
   * together read the same progress. A run is not read before it was sent.
   */
  readTime(): number {
    const now = this.now();
    return this.host.frameTime(now) ?? now;
  }

  /** The channels of `node`, made on its first native run from what the flush last wrote. */
  channels(node: RokuNode): NodeMotion {
    let motion = node.motion;
    if (motion === null) {
      const written = node.writtenTransform();
      motion = node.motion = {
        x: channel('x', written.x),
        y: channel('y', written.y),
        alpha: channel('alpha', written.alpha),
      };
    }
    return motion;
  }

  /** A run of `key` on `node` to `to`, with a call's settings; not started. */
  create(node: RokuNode, key: MotionKey, to: number, motion: Motion): RokuMotionController {
    return new RokuMotionController(this, node, key, to, motion);
  }

  // ---- legs ----------------------------------------------------------------

  /**
   * Attaches a leg of `run` to `key` on `node` (R1, R6), on `timing` at speed
   * `v`. `from` given: the run starts there (a replay). The run that had the
   * channel lets go of it.
   */
  attach(run: RokuMotionController, key: MotionKey, to: number, timing: Timing, v: number, from?: number): Leg {
    const node = run.node;
    const c = this.channels(node)[key];
    const leg: Leg = { run, key, from: 0, to, timing, v, curve: bake(timing), live: false, serial: 0, sentEnd: NaN };
    const prev = c.leg;
    if (from !== undefined) leg.from = from;
    else if (c.pendingFrom !== undefined) leg.from = c.pendingFrom;
    else if (prev !== undefined) {
      if (prev.run.sent) {
        leg.live = true;
        leg.from = this.estimate(prev);
      } else {
        leg.live = prev.live;
        leg.from = prev.from;
      }
    } else {
      leg.live = c.truth;
      leg.from = node.motionModel(key);
    }
    if (prev === undefined) this.attached++;
    c.leg = leg;
    c.pendingFrom = undefined;
    this.live.add(run);
    node.setMotionModel(key, leg.from);
    this.queue(node, c, { action: 'start', leg });
    // The run that had the channel lets go of it, and ends if that was its last.
    if (prev !== undefined && prev.run !== run) prev.run.lostChannel(prev);
    return leg;
  }

  /**
   * The leg lets go of its channel, which keeps what is presented (R3): the
   * model is the estimate (or a write since the last flush), and the device is
   * held where it is. Returns the value it was frozen at.
   */
  detach(leg: Leg): number {
    const node = leg.run.node;
    const c = node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return node.motionModel(leg.key);
    const written = c.pendingFrom;
    const value = written ?? this.estimate(leg);
    // JS knows what is presented: a write, or a start that never went out with its `from`.
    const known = written !== undefined || (!leg.live && !leg.run.sent);
    c.leg = undefined;
    c.pendingFrom = undefined;
    this.attached--;
    if (c.active) this.queue(node, c, { action: 'stop' });
    else if (c.op?.action === 'start') c.op = undefined;
    if (known) c.truth = false;
    else if (c.active) c.truth = true;
    node.setMotionModel(leg.key, value);
    if (known) node.markTransform(leg.key === 'alpha' ? 'alpha' : 'position');
    return value;
  }

  /** The leg ran to its end (R4). `lost`: its report never came; the device is snapped to the end. */
  land(leg: Leg, lost = false): void {
    const node = leg.run.node;
    const c = node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return;
    c.leg = undefined;
    c.pendingFrom = undefined;
    this.attached--;
    c.active = false;
    c.truth = false;
    c.value = leg.sentEnd;
    // A pause or resume of the leg still queued has nothing left to act on.
    c.op = undefined;
    if (lost && !node.destroyed) this.queue(node, c, { action: 'snap', to: leg.sentEnd });
    node.setMotionModel(leg.key, endOf(leg));
    // The flush writes the mapped value if the mapping moved during the run (R10).
    node.markTransform(leg.key === 'alpha' ? 'alpha' : 'position');
  }

  /** The node is gone: its legs let go without a request (R8). */
  drop(leg: Leg): void {
    const c = leg.run.node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return;
    c.leg = undefined;
    c.pendingFrom = undefined;
    c.op = undefined;
    this.attached--;
  }

  /** The presentation of `leg` now, in prop space: its curve at the read time. */
  estimate(leg: Leg): number {
    const run = leg.run;
    if (!run.sent) return leg.from;
    const at = basesAt(leg.timing, run.elapsed(this.readTime()));
    const value = leg.to + (leg.from - leg.to) * at.a + leg.v * at.b;
    // The device holds opacity in 0..1 (a spring or a back curve overshoots).
    return leg.key === 'alpha' ? (value < 0 ? 0 : value > 1 ? 1 : value) : value;
  }

  // ---- reads and writes ------------------------------------------------------

  /** What a read of `key` returns while a run is attached, or undefined. */
  read(node: RokuNode, key: MotionKey): number | undefined {
    const c = node.motion?.[key];
    if (c === undefined || c.leg === undefined) return undefined;
    return c.pendingFrom ?? this.estimate(c.leg);
  }

  /**
   * A JS write of `key` (R2). Returns true when the device write is held: a
   * run is attached, and the write is read back until the next flush.
   */
  write(node: RokuNode, key: MotionKey, value: number): boolean {
    const c = node.motion?.[key];
    if (c === undefined) return false;
    if (c.leg !== undefined) {
      c.pendingFrom = value;
      this.host.markDirty(node);
      return true;
    }
    c.truth = false;
    return false;
  }

  /** Writes the translation the flush computed, through the channels that may take it. */
  translate(node: RokuNode, motion: NodeMotion, tx: number, ty: number): void {
    const { x, y } = motion;
    if (clean(x) && clean(y)) {
      if (x.value !== tx || y.value !== ty) setProp(node.dom, 'translation', [tx, ty]);
      x.value = tx;
      y.value = ty;
      return;
    }
    this.snap(node, x, tx);
    this.snap(node, y, ty);
  }

  /** Writes the opacity the flush computed, as `translate` does. */
  fade(node: RokuNode, motion: NodeMotion, alpha: number): void {
    const c = motion.alpha;
    if (clean(c)) {
      if (c.value !== alpha) setProp(node.dom, 'opacity', alpha);
      c.value = alpha;
      return;
    }
    this.snap(node, c, alpha);
  }

  private snap(node: RokuNode, c: Channel, value: number): void {
    // Under a run, the run drives it; holding a device value, that value stands.
    if (c.leg !== undefined || c.truth) return;
    if (c.value === value && c.op === undefined) return;
    c.value = value;
    // Called from the node's flush, which sends it at the end of the slice.
    this.queue(node, c, { action: 'snap', to: value }, false);
  }

  // ---- requests --------------------------------------------------------------

  /** Queues `op` for the channel's next request, folded into the one queued. `mark`: the node is not being flushed. */
  queue(node: RokuNode, c: Channel, op: Op, mark = true): void {
    const queued = c.op;
    switch (op.action) {
      case 'stop':
        // A start that never went out: the device has nothing to stop.
        c.op = queued?.action === 'start' && !c.active ? undefined : op;
        break;
      case 'pause':
        if (queued?.action === 'resume') c.op = undefined;
        else if (queued?.action !== 'start') c.op = op;
        break;
      case 'resume':
        if (queued?.action === 'pause') c.op = undefined;
        else if (queued?.action !== 'start') c.op = op;
        break;
      default:
        c.op = op;
    }
    if (mark) this.host.markDirty(node);
  }

  /** The node was written in this flush slice: its requests go out at the slice's end. */
  flushed(node: RokuNode): void {
    const motion = node.motion!;
    motion.x.pendingFrom = undefined;
    motion.y.pendingFrom = undefined;
    motion.alpha.pendingFrom = undefined;
    if (motion.x.op !== undefined || motion.y.op !== undefined || motion.alpha.op !== undefined) this.outbox.push(node);
  }

  /**
   * The end of a flush slice: the requests of the nodes it wrote go out, in the
   * same transaction, after those writes. A start stamps its run's `t0` with
   * this flush's turn clock and puts it in flight.
   */
  drain(): void {
    const outbox = this.outbox;
    if (outbox.length === 0) return;
    this.outbox = [];
    for (let i = 0; i < outbox.length; i++) {
      const node = outbox[i]!;
      const motion = node.motion;
      if (node.destroyed || motion === null) continue;
      this.send(node, motion.x);
      this.send(node, motion.y);
      this.send(node, motion.alpha);
    }
  }

  private send(node: RokuNode, c: Channel): void {
    const op = c.op;
    if (op === undefined) return;
    if (op.action === 'start' && !op.leg.run.playing) return; // held until resumed
    c.op = undefined;
    if (!c.bound) {
      c.bound = true;
      setProp(node.dom, OUTPUTS[c.key], (event: { serial?: number; state?: string }) => this.report(node, c, event));
    }
    const serial = ++nextSerial;
    const request: Record<string, unknown> = { serial, action: op.action };
    if (op.action === 'start') {
      const leg = op.leg;
      const run = leg.run;
      const curve = leg.curve;
      leg.serial = serial;
      leg.sentEnd = node.mapped(c.key, endOf(leg));
      request.to = node.mapped(c.key, leg.to);
      if (!leg.live) request.from = node.mapped(c.key, leg.from);
      // The keys of the curve: the device computes its values from from, to and v.
      request.key = curve.key;
      request.a = curve.a;
      if (curve.b !== null) request.b = curve.b;
      // Speeds map with the slope of the mapping (-1 for x under RTL).
      request.v = leg.v === 0 ? 0 : leg.v * (node.mapped(c.key, 1) - node.mapped(c.key, 0));
      request.ms = curve.ms;
      request.loop = curve.loop;
      c.active = true;
      c.truth = false;
      c.value = NaN;
      run.launched(this.now());
    } else if (op.action === 'snap') {
      request.to = op.to;
      c.active = false;
    } else if (op.action === 'stop') {
      c.active = false;
      c.value = NaN;
    } else if (c.leg !== undefined) {
      c.leg.serial = serial;
    }
    setProp(node.dom, REQUESTS[c.key], request);
  }

  /** A channel's state report. Only the end of the run attached now, by its last request, counts. */
  private report(node: RokuNode, c: Channel, event: { serial?: number; state?: string }): void {
    const leg = c.leg;
    if (node.destroyed || leg === undefined || event?.state !== 'stopped' || event.serial !== leg.serial) return;
    leg.run.legLanded(leg);
  }

  // ---- the renderer ------------------------------------------------------------

  /** The app went to the background: every run holds, without changing its controller's state (R5). */
  suspend(): void {
    if (this.suspended) return;
    this.suspended = true;
    this.live.forEach((run) => run.hold(true));
  }

  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.live.forEach((run) => run.hold(false));
  }

  /** The renderer is going: every run ends, nothing is sent. */
  destroy(): void {
    const runs = Array.from(this.live);
    this.live.clear();
    for (let i = 0; i < runs.length; i++) runs[i]!.remove();
    this.outbox.length = 0;
  }

  /** A run's deadline, for the flight registry: Infinity for a loop. */
  deadline(t0: number, total: number): number {
    return t0 + total + LOST_REPORT_MARGIN_MS;
  }
}
