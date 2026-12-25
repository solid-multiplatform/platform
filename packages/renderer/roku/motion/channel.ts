/**
 * Native motion on Roku: every x, y and alpha run plays on the render thread.
 *
 * Every node is a plain Group. The fields a run moves are the node's own:
 * `translation` (x and y, its two components) and `opacity` (alpha). One
 * driver per renderer plays them (motion/driver.ts and the SolidMotion
 * component): an op per field, all the ops of a flush in one request, written
 * after that flush's node writes. A node gets its id (`s<uid>`, what the
 * driver's interpolators address) on its first run.
 *
 * Every run is sent with its curve baked into keys (motion/curve.ts), so every
 * easing, bezier, function, spring, delay, repeat, reverse and loop runs on
 * the render thread, and a run that takes a moving prop over goes on at its
 * speed.
 *
 * Model and presentation. The JS node keeps the model; the device keeps the
 * presentation. While a run is attached to a component, reads of its prop
 * return an estimate of the presentation: the run's curve at the renderer's
 * turn clock (at the last JavaScript frame while that clock steps other props,
 * see readTime), measured from the flush that sent it (`t0`), or a write made
 * since the last flush. The rules, numbered as in the design (R1-R10):
 *
 * - R1 A run starts from the JS model (sent as `from`), unless the device
 *   holds a value JS does not know (the component's `truth`: a run of it was
 *   stopped or taken over mid-flight); then the device starts from its live
 *   value. The run is queued, not written: it goes out at the end of the
 *   flush slice that writes the node, after the node's own writes, and that
 *   flush's turn clock is `t0`. Until then reads return `from`.
 * - R2 A JS write to a prop under a run sets the model and is read back until
 *   the next flush; it is not sent (the run overwrites it, as on WebGL). A
 *   write to a component with no run reaches the device in that flush: while
 *   the other component of its field runs, it is held in a new op beside it,
 *   which goes on where it is; beside a component that holds a value of the
 *   device's own, that one is left as it is.
 * - R3 `stop()` freezes the estimate at the turn clock into the model (reads
 *   are equal from then on) and leaves the device where it is on screen. No
 *   report of a run that is no longer attached writes the model. A write
 *   after stop() reaches the device.
 * - R4 The end report (or the flight timer, for a run that ends before the
 *   other component of its op, and for a run whose report is lost) puts the
 *   model where the timeline ends (the target, or the start after
 *   `stopMethod: 'reverse'`).
 * - R5 pause/resume map to the device's; the estimate holds at the pause and
 *   resumes with `t0` moved on by its length. `renderer.pause()` holds every
 *   run the same way without changing its controller's state.
 * - R6 A run that takes a component from another starts from the device's
 *   live value (its estimate is the old run's) at the old run's speed, and
 *   the old run lets go of it.
 * - R8 A node's runs end with it, and the driver forgets its handle.
 * - R9 A run of no length lands at once: a plain write.
 * - R10 A change of what a prop maps to on the device (mount, RTL, the box or
 *   parent width, the visual offset) is sent at once also where the device
 *   holds a value JS does not know, under a run or after one was stopped: it
 *   goes on, or stays, where the device has it, moved by the change.
 *
 * A node out of the scene (it, or an ancestor, has no parent) is not played:
 * no Animation reaches it. It is put where its run ends, and the run keeps its
 * time.
 */
import { setProp } from '@roku-sdk/solid';
import type { RokuNode } from '../node.js';
import { nowMs } from './flight.js';
import type { Flight } from './flight.js';
import { RokuMotionController } from './controller.js';
import { bake, basesAt, totalMs, type BakedCurve, type Motion, type Timing } from './curve.js';
import { MotionDriver, heldComp, startOp, type MotionReport, type Op, type Track } from './driver.js';

export type MotionKey = 'x' | 'y' | 'alpha';

export const isMotionKey = (key: string): key is MotionKey => key === 'x' || key === 'y' || key === 'alpha';

/** The part of one run that moves one component. Values are in prop space. */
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
  /** Its start went out. */
  sent: boolean;
  /** Its op's report ends it (it ends last there); else the flight timer does, at its own end. */
  reports: boolean;
}

/** Where `leg`'s timeline ends, in prop space. */
export const endOf = (leg: Leg) => leg.to + (leg.from - leg.to) * leg.curve.end;

/** One component of a device field: translation x or y, or opacity. */
export interface Component {
  readonly key: MotionKey;
  readonly field: Field;
  /** The run that drives it now. */
  leg: Leg | undefined;
  /** The device holds a value JS does not know exactly: a run of it was stopped or taken over mid-flight. */
  truth: boolean;
  /** A JS write made while a run is attached, read back until the next flush (R2). */
  pendingFrom: number | undefined;
  /** What the last flush asked the device to show (device space). */
  target: number;
  /** What the device shows when no run moves it, as JS knows it (device space); NaN while it does not know. */
  shown: number;
  /** The map to device space it was last sent under: device = slope * value + offset. */
  slope: number;
  offset: number;
}

/** What the device's pair does with a field: none plays it, or one runs or is paused. */
export type Pair = 'none' | 'running' | 'paused';

/** A field of a node on the device. */
export interface Field {
  readonly node: RokuNode;
  readonly name: 'translation' | 'opacity';
  readonly comps: Component[];
  pair: Pair;
  /** The legs the device's pair moves, by component (none for one that landed), and where it leaves each (device space; NaN: the device's own value). */
  readonly moving: (Leg | undefined)[];
  readonly held: number[];
  /** The `r` of its last start: the report that names it ends the pair. */
  op: number;
  /** That op ends and plays a loop beside a run that ends: at that end the loop goes on in an op of its own. */
  bounded: boolean;
  /** The next drain composes what the device plays. */
  dirty: boolean;
}

/** The fields of a node that has had a native run. */
export interface NodeMotion {
  /** The node's id on the device. */
  readonly id: string;
  readonly x: Component;
  readonly y: Component;
  readonly alpha: Component;
  readonly translation: Field;
  readonly opacity: Field;
  /** An op named the node: the device may hold its handle. */
  named: boolean;
}

function makeField(node: RokuNode, name: Field['name'], keys: MotionKey[], shown: number[]): Field {
  const field: Field = { node, name, comps: [], pair: 'none', moving: [], held: [], op: 0, bounded: false, dirty: false };
  for (let i = 0; i < keys.length; i++) {
    field.comps.push({ key: keys[i]!, field, leg: undefined, truth: false, pendingFrom: undefined, target: shown[i]!, shown: shown[i]!, slope: 1, offset: 0 });
    field.moving.push(undefined);
    field.held.push(NaN);
  }
  return field;
}

/** Equal, or both NaN. */
const same = (p: number, q: number) => p === q || (p !== p && q !== q);

/** What the motion system needs of the renderer. */
export interface MotionHost {
  markDirty(node: RokuNode): void;
  /** A flush, for a request that names no dirty node (a node's handle to forget). */
  requestFlush(): void;
  /** While the JavaScript clock steps runs, the time of its last frame if that is current at `now`; else null. */
  frameTime(now: number): number | null;
}

let nextOp = 0;

export class MotionSystem {
  /** Legs attached to a component. While none is, absX/absY use the world cache. */
  attached = 0;
  /** Native runs started, one per prop (stats()). */
  runs = 0;
  /** Nodes whose fields are composed at the end of the flush slice. */
  private outbox: RokuNode[] = [];
  /** Ids of nodes gone whose handle the device may hold. */
  private forgotten: string[] = [];
  /** The field each running pair plays, by the `r` of its op. */
  private readonly pairs = new Map<number, Field>();
  private turn: number | undefined = undefined;
  private readonly resetTurn = () => {
    this.turn = undefined;
  };
  /** The renderer is paused (app in the background): runs are held. */
  suspended = false;
  /** Runs with an attached leg. */
  readonly live = new Set<RokuMotionController>();
  readonly driver: MotionDriver;

  constructor(
    private readonly host: MotionHost,
    readonly flight: Flight,
    /** The root group: the driver and its holder are made in it. */
    root: any,
  ) {
    this.driver = new MotionDriver(root, (report) => this.report(report));
  }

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

  /** The fields of `node`, made on its first native run from what the flush last wrote; the node gets its id. */
  channels(node: RokuNode): NodeMotion {
    let motion = node.motion;
    if (motion === null) {
      const written = node.writtenTransform();
      const id = 's' + node.uid;
      setProp(node.dom, 'id', id);
      const translation = makeField(node, 'translation', ['x', 'y'], [written.x, written.y]);
      const opacity = makeField(node, 'opacity', ['alpha'], [written.alpha]);
      motion = node.motion = {
        id,
        x: translation.comps[0]!,
        y: translation.comps[1]!,
        alpha: opacity.comps[0]!,
        translation,
        opacity,
        named: false,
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
   * component lets go of it.
   */
  attach(run: RokuMotionController, key: MotionKey, to: number, timing: Timing, v: number, from?: number): Leg {
    const node = run.node;
    const c = this.channels(node)[key];
    const leg: Leg = { run, key, from: 0, to, timing, v, curve: bake(timing), live: false, sent: false, reports: true };
    const prev = c.leg;
    if (from !== undefined) leg.from = from;
    else if (c.pendingFrom !== undefined) leg.from = c.pendingFrom;
    else if (prev !== undefined) {
      if (prev.sent) {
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
    this.mark(c.field);
    // The run that had the component lets go of it, and ends if that was its last.
    if (prev !== undefined && prev.run !== run) prev.run.lostChannel(prev);
    return leg;
  }

  /**
   * The leg lets go of its component, which keeps what is presented (R3): the
   * model is the estimate (or a write since the last flush), and the device is
   * left where it is. Returns the value it was frozen at.
   */
  detach(leg: Leg): number {
    const node = leg.run.node;
    const c = node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return node.motionModel(leg.key);
    const written = c.pendingFrom;
    const value = written ?? this.estimate(leg);
    // JS knows what is presented: a write, or a start that never went out with its `from`.
    const known = written !== undefined || (!leg.live && !leg.sent);
    c.leg = undefined;
    c.pendingFrom = undefined;
    this.attached--;
    c.truth = !known;
    node.setMotionModel(leg.key, value);
    this.mark(c.field);
    if (known) node.markTransform(leg.key === 'alpha' ? 'alpha' : 'position');
    return value;
  }

  /**
   * The leg ran to its end (R4): from its op's report, or from the flight
   * timer. `lost`: its report never came; the device is set to the end.
   */
  land(leg: Leg, lost = false): void {
    const node = leg.run.node;
    const c = node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return;
    c.leg = undefined;
    c.pendingFrom = undefined;
    this.attached--;
    c.truth = false;
    const end = endOf(leg);
    node.setMotionModel(leg.key, end);
    // The pair holds it there (its keys end there), or is set there. A map
    // that changed since is the next flush's to send.
    c.target = c.slope * end + c.offset;
    c.shown = lost ? NaN : c.target;
    const field = c.field;
    const at = field.comps.indexOf(c);
    if (field.moving[at] === leg) field.moving[at] = undefined;
    if ((lost || field.bounded) && !node.destroyed) this.mark(field);
  }

  /** The node is gone: its legs let go without a request (R8). */
  drop(leg: Leg): void {
    const c = leg.run.node.motion?.[leg.key];
    if (c === undefined || c.leg !== leg) return;
    c.leg = undefined;
    c.pendingFrom = undefined;
    this.attached--;
  }

  /** The leg's run paused or resumed: its field is composed again. */
  changed(leg: Leg): void {
    const c = leg.run.node.motion?.[leg.key];
    if (c !== undefined && c.leg === leg && !leg.run.node.destroyed) this.mark(c.field);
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

  /** The translation the flush computed: the field is composed if the device does not show it. */
  translate(node: RokuNode, motion: NodeMotion, tx: number, ty: number): void {
    const { x, y } = motion;
    x.target = tx;
    y.target = ty;
    if (stale(node, x) || stale(node, y)) motion.translation.dirty = true;
  }

  /** The opacity the flush computed, as `translate`. */
  fade(node: RokuNode, motion: NodeMotion, alpha: number): void {
    const c = motion.alpha;
    c.target = alpha;
    if (stale(node, c)) motion.opacity.dirty = true;
  }

  // ---- composing ---------------------------------------------------------------

  /** The field is composed again in the next flush of its node. */
  private mark(field: Field): void {
    field.dirty = true;
    this.host.markDirty(field.node);
  }

  /** The node was written in this flush slice: its fields are composed at the slice's end. */
  flushed(node: RokuNode): void {
    const motion = node.motion!;
    motion.x.pendingFrom = undefined;
    motion.y.pendingFrom = undefined;
    motion.alpha.pendingFrom = undefined;
    if (motion.translation.dirty || motion.opacity.dirty) this.outbox.push(node);
  }

  /**
   * The end of a flush slice: the fields of the nodes it wrote are composed,
   * and their ops go out in one request, in the same transaction, after those
   * writes. A start stamps its new runs' `t0` with this flush's turn clock and
   * puts them in flight.
   */
  drain(): void {
    const outbox = this.outbox;
    if (outbox.length === 0 && this.forgotten.length === 0) return;
    this.outbox = [];
    const ops: Op[] = [];
    const now = outbox.length > 0 ? this.now() : 0;
    for (let i = 0; i < outbox.length; i++) {
      const node = outbox[i]!;
      const motion = node.motion;
      if (node.destroyed || motion === null) continue;
      if (motion.translation.dirty) this.compose(motion, motion.translation, now, ops);
      if (motion.opacity.dirty) this.compose(motion, motion.opacity, now, ops);
    }
    if (this.forgotten.length > 0) {
      ops.push({ o: 'forget', ids: this.forgotten });
      this.forgotten = [];
    }
    if (ops.length > 0) this.driver.send(ops);
  }

  /**
   * What the device should play of `field` now, from its components: each one
   * moved by a run that plays, or held (at a known value, or at the device's
   * own). Sends the op that gets it there, if any.
   */
  private compose(motion: NodeMotion, field: Field, now: number, ops: Op[]): void {
    field.dirty = false;
    const node = field.node;
    const comps = field.comps;
    const n = comps.length;
    const legs: (Leg | undefined)[] = [];
    const holds: number[] = [];
    const shifts: number[] = [];
    const inScene = node.inScene;
    let moving = 0;
    for (let i = 0; i < n; i++) {
      const c = comps[i]!;
      const leg = c.leg;
      const plays = leg !== undefined && leg.run.playing;
      let hold = NaN;
      if (plays && inScene) moving++;
      else if (plays) {
        // Out of the scene no Animation reaches the node: it is put where the
        // run ends, and the run ends on the flight timer.
        hold = node.mapped(c.key, endOf(leg));
        leg.reports = false;
        this.launch(leg, now);
      } else if (leg !== undefined) hold = leg.sent || leg.live ? NaN : node.mapped(c.key, leg.from);
      else if (!c.truth) hold = c.target;
      // The device's own value moves with its map (R10); under one that turned
      // round (RTL), JS's estimate is what there is to send.
      let shift = 0;
      if (hold !== hold) {
        if (node.slope(c.key) === c.slope) shift = node.offset(c.key) - c.offset;
        else hold = node.mapped(c.key, leg !== undefined ? this.estimate(leg) : node.motionModel(c.key));
      }
      legs.push(plays && inScene ? leg : undefined);
      holds.push(hold);
      shifts.push(shift);
    }
    const id = motion.id;
    const name = field.name;
    if (moving === 0) {
      if (field.pair !== 'none' && inScene && this.holding(field, holds, shifts)) {
        // Every run of the pair paused, nothing else changed.
        if (field.pair === 'running') {
          field.pair = 'paused';
          ops.push({ o: 'pause', id, field: name });
        }
        return;
      }
      let known = 0;
      let changed = false;
      for (let i = 0; i < n; i++) {
        if (holds[i] !== holds[i]) {
          if (shifts[i] !== 0) changed = true;
          continue;
        }
        known++;
        if (holds[i] !== comps[i]!.shown) changed = true;
      }
      if (field.pair === 'none' && !changed) return;
      if (field.pair === 'none' && known === n) {
        // A plain write: nothing plays the field.
        setProp(node.dom, name, n === 1 ? holds[0] : holds.slice());
      } else if (!changed) {
        // The pair stops where it is: each value JS knows is where it holds it.
        this.release(field);
        ops.push({ o: 'stop', id, field: name });
      } else {
        // Values to set, beside the device's own; a pair stops.
        this.release(field);
        motion.named = true;
        ops.push({ o: 'set', id, field: name, kind: n === 1 ? 'f' : 'v2', comps: holds.map((hold, i) => heldComp(hold, shifts[i]!)) });
      }
      for (let i = 0; i < n; i++) this.placed(node, comps[i]!, holds[i]!);
      return;
    }
    if (field.pair !== 'none' && this.unchanged(node, field, legs, holds, shifts)) {
      if (field.pair === 'paused') {
        field.pair = 'running';
        ops.push({ o: 'resume', id, field: name });
      }
      return;
    }
    // A start: the runs that play, and the others held.
    const tracks: (Track | undefined)[] = [];
    let longest = 0;
    for (let i = 0; i < n; i++) {
      const leg = legs[i];
      if (leg === undefined) {
        tracks.push(undefined);
        continue;
      }
      const track = this.track(node, comps[i]!, leg, now);
      if (track.rest > longest) longest = track.rest;
      tracks.push(track);
    }
    const start = startOp(tracks, holds, shifts, name === 'opacity');
    const r = ++nextOp;
    this.pairs.delete(field.op);
    this.pairs.set(r, field);
    field.op = r;
    field.pair = 'running';
    field.bounded = !start.loop && longest === Infinity;
    motion.named = true;
    ops.push({ o: 'start', r, id, field: name, kind: n === 1 ? 'f' : 'v2', key: start.key, ms: start.ms, loop: start.loop, comps: start.comps });
    for (let i = 0; i < n; i++) {
      const c = comps[i]!;
      const leg = legs[i];
      field.moving[i] = leg;
      field.held[i] = leg === undefined ? holds[i]! : node.mapped(c.key, endOf(leg));
      this.placed(node, c, leg === undefined ? holds[i]! : NaN);
      if (leg === undefined) continue;
      // The run that ends last ends with the pair's report; one that ends
      // before it, on the flight timer at its own end.
      leg.reports = !start.loop && tracks[i]!.rest >= longest - 1e-6;
      this.launch(leg, now);
    }
  }

  /** The leg went out: a new one starts its run's clock; its end may now come another way (`reports`). */
  private launch(leg: Leg, now: number): void {
    if (leg.sent) {
      leg.run.fly();
      return;
    }
    leg.sent = true;
    leg.run.launched(now);
  }

  /** An op puts `c` at `shown` (NaN: the device's own value, or a run's), under the node's map now. */
  private placed(node: RokuNode, c: Component, shown: number): void {
    c.shown = shown;
    c.slope = node.slope(c.key);
    c.offset = node.offset(c.key);
  }

  /** A leg as the op plays it: in device space, from where it is now. */
  private track(node: RokuNode, c: Component, leg: Leg, now: number): Track {
    const slope = node.slope(leg.key);
    const offset = node.offset(leg.key);
    const to = slope * leg.to + offset;
    const d = slope * (leg.from - leg.to);
    const v = slope * leg.v;
    const total = totalMs(leg.timing);
    // Under a map that turned round (RTL), it goes on from JS's estimate.
    const turned = slope !== c.slope;
    const shift = turned ? 0 : offset - c.offset;
    if (!leg.sent) {
      const live = leg.live && !turned;
      // A run that ends away from its target ends where JS has it begin, not
      // where the device did: the difference fades out, as in one that goes on.
      const goesOn = live && leg.curve.end !== 0 && total < Infinity;
      return { curve: leg.curve, to, from: live ? NaN : to + d, d, v, elapsed: 0, goesOn, shift, rest: total };
    }
    const elapsed = leg.run.elapsed(now);
    return {
      curve: leg.curve,
      to,
      from: to + d,
      d,
      v,
      elapsed,
      goesOn: !turned,
      shift,
      // Past its end by JS's clock (its report on the way): one more ms.
      rest: total === Infinity ? Infinity : Math.max(1, total - elapsed),
    };
  }

  /** The pair plays nothing new: each run it moves is attached and paused, and the others are held where it holds them. */
  private holding(field: Field, holds: number[], shifts: number[]): boolean {
    let paused = false;
    for (let i = 0; i < field.comps.length; i++) {
      if (shifts[i] !== 0) return false;
      const leg = field.moving[i];
      if (leg === undefined) {
        if (!same(holds[i]!, field.held[i]!)) return false;
      } else if (field.comps[i]!.leg !== leg) return false;
      else paused = true;
    }
    return paused;
  }

  /** The pair plays what it should: the same runs on the same maps, the others held where it holds them, and no loop left alone in an op that ends. */
  private unchanged(node: RokuNode, field: Field, legs: (Leg | undefined)[], holds: number[], shifts: number[]): boolean {
    let ends = false;
    for (let i = 0; i < field.comps.length; i++) {
      const leg = legs[i];
      // It moves what it should not: a run that began, stopped or paused, or whose map moved.
      if (leg !== field.moving[i]) return false;
      if (leg === undefined) {
        if (shifts[i] !== 0 || !same(holds[i]!, field.held[i]!)) return false;
      } else {
        if (remapped(node, field.comps[i]!)) return false;
        if (!leg.curve.loop) ends = true;
      }
    }
    return ends || !field.bounded;
  }

  /** The field's pair is let go of: it reports nothing more. */
  private release(field: Field): void {
    this.pairs.delete(field.op);
    field.pair = 'none';
    for (let i = 0; i < field.comps.length; i++) field.moving[i] = undefined;
  }

  /** The device's report: the pairs of these ops reached their end. */
  private report(report: MotionReport): void {
    const done = report?.done;
    if (!Array.isArray(done)) return;
    for (let i = 0; i < done.length; i++) {
      const field = this.pairs.get(done[i]!);
      if (field === undefined) continue;
      this.pairs.delete(done[i]!);
      field.pair = 'none';
      const comps = field.comps;
      let again = false;
      for (let k = 0; k < comps.length; k++) {
        const c = comps[k]!;
        const leg = field.moving[k];
        field.moving[k] = undefined;
        c.shown = field.held[k]!;
        if (leg === undefined || c.leg !== leg || field.node.destroyed) continue;
        // A loop played out beside a run that ended goes on in a pair of its own.
        if (leg.curve.loop) {
          c.shown = NaN;
          again = true;
        } else leg.run.legLanded(leg);
      }
      if (again) this.mark(field);
    }
  }

  // ---- the renderer ------------------------------------------------------------

  /** `node` is gone: the device drops its handle in the next request (R8). */
  forget(node: RokuNode): void {
    const motion = node.motion;
    if (motion === null) return;
    this.release(motion.translation);
    this.release(motion.opacity);
    if (!motion.named) return;
    this.forgotten.push(motion.id);
    this.host.requestFlush();
  }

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
    this.forgotten.length = 0;
    this.pairs.clear();
  }
}

/** The node's map of `c` to device space is not the one it was last sent under. */
const remapped = (node: RokuNode, c: Component) => node.slope(c.key) !== c.slope || node.offset(c.key) !== c.offset;

/** The device does not show what the flush asks: a value that changed, or one of the device's own whose map moved (R10). */
function stale(node: RokuNode, c: Component): boolean {
  const leg = c.leg;
  const own = leg !== undefined ? leg.sent || leg.live : c.truth;
  return own ? remapped(node, c) : c.target !== c.shown;
}
