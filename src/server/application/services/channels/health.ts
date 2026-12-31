import { notWritten, type ChannelWiring } from "./wiring";

/** Asks the platforms whether they work, and turns channels on and off again by itself. */
export class ChannelHealth {
  constructor(private readonly wiring: ChannelWiring) {}
  /** One due check; also ends `closing`. False when none was due. */
  runOne(signal: AbortSignal): Promise<boolean> { return notWritten(this.wiring, signal); }
}
