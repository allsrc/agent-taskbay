export interface Runner {
  /** Does one piece of work and answers true, or answers false when there is none. Calls `onClaim` as soon as the work is its own. */
  runOne(onClaim?: () => void): Promise<boolean>;
}

/**
 * Up to `size` pieces of work in flight, so a slow agent does not hold up the others. An idle process looks with one lane;
 * a lane that claims work starts the next one, and a lane that finishes looks again itself. Each lane has its own runner.
 */
export class CommandPool {
  private readonly lanes = new Set<Promise<void>>();
  private stopped = false;
  private worked = false;
  constructor(private readonly size: number, private readonly create: () => Runner, private readonly onError: (error: unknown) => void) {}

  /**
   * Looks for work once, and returns when that lane has claimed something or found nothing; what it claimed goes on in the background.
   * True when any lane claimed work since the last call. A full pool does not look: a lane does as soon as it is free.
   */
  async poll() {
    await this.open();
    const worked = this.worked;
    this.worked = false;
    return worked;
  }

  private open(): Promise<void> {
    if (this.stopped || this.lanes.size >= this.size) return Promise.resolve();
    return new Promise((looked) => {
      const claimed = () => { this.worked = true; looked(); void this.open(); };
      // Started on a later microtask, so the lane is counted before it can ask for another.
      const lane: Promise<void> = Promise.resolve().then(async () => {
        try { const runner = this.create(); while (!this.stopped && await runner.runOne(claimed)); }
        catch (error) { this.onError(error); }
      }).finally(() => { this.lanes.delete(lane); looked(); });
      this.lanes.add(lane);
    });
  }

  async stop() {
    this.stopped = true;
    await Promise.all(this.lanes);
  }
}
