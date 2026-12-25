export class FrameClock {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private previous: number | null = null;
  private deadline = 0;

  constructor(
    private update: (elapsedMs: number) => boolean,
    private now: () => number,
    private interval = 1000 / 60,
  ) {}

  /** A frame is scheduled. */
  get active(): boolean {
    return this.timer !== null;
  }

  /**
   * The time of the values it stepped at `now`: its last frame (its start,
   * before the first), while it runs and that frame is current, less than two
   * intervals old. Else null: a late clock (a busy JavaScript thread) is not
   * the time of anything.
   */
  timeAt(now: number): number | null {
    const previous = this.previous;
    if (this.timer === null || previous === null) return null;
    return previous <= now && now - previous < 2 * this.interval ? previous : null;
  }

  start() {
    if (this.timer !== null) return;
    const now = this.now();
    if (this.previous === null) {
      this.previous = now;
      this.deadline = now + this.interval;
    } else if (this.deadline <= now) {
      this.deadline += (Math.floor((now - this.deadline) / this.interval) + 1) * this.interval;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = this.now();
      const elapsed = Math.max(0, now - (this.previous ?? now));
      this.previous = now;
      this.deadline += this.interval;
      if (this.update(elapsed)) this.start();
      else this.stop();
    }, Math.max(0, this.deadline - now));
  }

  stop() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.previous = null;
  }
}
