import type { PersonalChannelKind } from "../../../domain/channel-model";
import { notWritten, type ChannelWiring } from "./wiring";

/** Sends what waits, and corrects what is out. */
export class ChannelDelivery {
  constructor(private readonly wiring: ChannelWiring) {}
  /** One message of a kind: take it, read everything again, call the platform outside the transaction, settle. False when there was none. */
  runOne(kind: PersonalChannelKind, signal: AbortSignal): Promise<boolean> { return notWritten(this.wiring, kind, signal); }
  /** Compares cards that are out with what they should show, and refreshes the ones that differ. No network. Returns how many differed. */
  lookAgain(): Promise<number> { return notWritten(this.wiring); }
}
