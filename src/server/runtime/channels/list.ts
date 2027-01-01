import type { ChannelKind, ChannelRecord } from "../../domain/channel-model";
import { channelUnitOfWork } from "./ports";

const EVERY_MS = 10_000;

/**
 * The channels of every organization, as this process read them at most ten seconds ago. So the loops ask nothing for a kind that nobody set
 * up, and a request with an unknown ID costs no query. It must never decide whether a press counts or a message is sent: for that the channel
 * is read again in the transaction.
 */
export class ChannelList {
  private latest?: Promise<readonly ChannelRecord[]>;
  private reading = false; private readAt = -Infinity; private reloadedAt = -Infinity;
  constructor(private readonly read: () => Promise<readonly ChannelRecord[]>, private readonly clock: () => number = Date.now) {}

  async byId(id: string) { return (await this.current()).find((channel) => channel.id === id); }
  async ofKind(kind: ChannelKind) { return (await this.current()).filter((channel) => channel.kind === kind); }
  /** After a signature that does not fit: somebody may have typed a new secret. False, and nothing is read, when this was tried in the last ten seconds. */
  async reload(): Promise<boolean> {
    if (this.clock() - this.reloadedAt < EVERY_MS) return false;
    this.reloadedAt = this.clock();
    await this.load();
    return true;
  }

  private current() { return this.latest && this.clock() - this.readAt < EVERY_MS ? this.latest : this.load(); }
  /** One read at a time. When it fails the list before it stays; without one everybody gets the error until the next read. */
  private load() {
    if (this.latest && this.reading) return this.latest;
    const before = this.latest;
    this.reading = true; this.readAt = this.clock();
    this.latest = this.read().catch((error: unknown) => { if (before) return before; throw error; }).finally(() => { this.reading = false; });
    return this.latest;
  }
}

/** The one of this process. */
export const channelList = new ChannelList(() => channelUnitOfWork().run(({ channels }) => channels.all()));
