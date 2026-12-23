interface Runner { runOne(onClaim?: () => void): Promise<boolean> }

/**
 * Up to `size` commands in flight, so a slow agent does not hold up the others. An idle process polls with one lane;
 * a lane that claims work starts the next one. Each lane has its own dispatcher, and so its own lease owner.
 */
export class CommandPool {
  private readonly lanes = new Set<Promise<void>>();
  private stopped = false;
  constructor(private readonly size: number, private readonly create: () => Runner, private readonly onError: (error: unknown) => void) {}

  fill = () => {
    if (this.stopped || this.lanes.size >= this.size) return;
    const runner = this.create();
    // Started on a later microtask, so the lane is counted before it can ask for another.
    const lane: Promise<void> = Promise.resolve().then(async () => {
      try { while (!this.stopped && await runner.runOne(this.fill)); }
      catch (error) { this.onError(error); }
    }).finally(() => this.lanes.delete(lane));
    this.lanes.add(lane);
  };

  async stop() {
    this.stopped = true;
    await Promise.all(this.lanes);
  }
}
