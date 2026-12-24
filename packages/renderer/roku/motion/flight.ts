/**
 * The runs in flight on the render thread, and the one timer they share.
 *
 * A run is in flight from the time its start is sent until its end report
 * arrives, it is stopped or paused, its node goes, or its deadline passes. A
 * finite run has an end time (`endsAt`, on `now()`'s clock); a loop has none.
 * The timer is armed at the earliest end time, moved only when that changes,
 * and cleared when no finite run is in flight, so a settled scene has no
 * timer. When it fires, every run that is due expires.
 */

/** What the flight registry holds: a run that can be ended by its deadline. */
export interface FlightRun {
  /** The deadline passed: the run ends at its target. */
  expire(): void;
}

/** A native run's end report may come this long after its last frame before the run is called lost. */
export const LOST_REPORT_MARGIN_MS = 250;

/**
 * The longest delay a timer takes (2^31 - 1 ms). A longer one fires at once,
 * so a deadline further away is armed for this and armed again when it fires.
 */
const MAX_TIMER_MS = 0x7fffffff;

export const nowMs = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export class Flight {
  private runs = new Map<FlightRun, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The end time the timer is armed for; Infinity when it is not armed. */
  private armedFor = Infinity;

  /**
   * `started` runs when a run enters flight (the renderer unsettles),
   * `landed` after a run leaves it (the renderer flushes, and the flush checks
   * whether it is idle).
   */
  constructor(
    private now: () => number,
    private started: () => void,
    private landed: () => void,
  ) {}

  /** How many runs are in flight. */
  get size(): number {
    return this.runs.size;
  }

  /** Puts `run` in flight until `endsAt` (Infinity: until it leaves), or moves its end time. */
  add(run: FlightRun, endsAt = Infinity): void {
    const before = this.runs.get(run);
    this.runs.set(run, endsAt);
    this.started();
    if (endsAt < this.armedFor) this.arm(endsAt);
    else if (before !== undefined && before === this.armedFor && endsAt !== before) this.rearm();
  }

  /** Takes `run` out of flight. Returns whether it was in flight. */
  remove(run: FlightRun): boolean {
    const endsAt = this.runs.get(run);
    if (endsAt === undefined) return false;
    this.runs.delete(run);
    if (endsAt === this.armedFor) this.rearm();
    this.landed();
    return true;
  }

  /** Drops every run and the timer, without ending them. */
  clear(): void {
    this.runs.clear();
    this.disarm();
  }

  /** Arms the timer at the earliest end time in flight, if that is not the one it is armed for. */
  private rearm(): void {
    let earliest = Infinity;
    this.runs.forEach((endsAt) => {
      if (endsAt < earliest) earliest = endsAt;
    });
    if (earliest !== this.armedFor) this.arm(earliest);
  }

  private arm(endsAt: number): void {
    this.disarm();
    if (endsAt === Infinity) return;
    this.armedFor = endsAt;
    this.timer = setTimeout(() => this.fire(), Math.min(MAX_TIMER_MS, Math.max(0, endsAt - this.now())));
  }

  private disarm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.armedFor = Infinity;
  }

  private fire(): void {
    this.timer = null;
    this.armedFor = Infinity;
    const now = this.now();
    const due: FlightRun[] = [];
    this.runs.forEach((endsAt, run) => {
      if (endsAt <= now) due.push(run);
    });
    for (let i = 0; i < due.length; i++) this.runs.delete(due[i]);
    for (let i = 0; i < due.length; i++) {
      try {
        due[i].expire();
      } catch (error) {
        console.error('ROKU_MOTION_EXPIRE ' + String((error as any)?.stack || error));
      }
    }
    // A timer that fires a little early finds nothing due and is armed again.
    this.rearm();
    if (due.length > 0) this.landed();
  }
}
