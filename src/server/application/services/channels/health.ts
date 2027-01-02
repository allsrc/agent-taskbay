import type { ChannelRecord, ChannelState, PersonalChannelKind } from "../../../domain/channel-model";
import type { ChannelAdapter, ChannelPorts } from "../../ports/channels";
import { REPAIR_MS, silent } from "./settlement";
import { tellAdministrators } from "./tell";
import { openChannel, type ChannelWiring } from "./wiring";

const SECOND = 1000, MINUTE = 60 * SECOND;
const EVERY_MS = 15 * MINUTE, AGAIN_MS = MINUTE;
/** A check is one or two small calls. Nobody else checks the same channel until the lease is over. */
const CHECK_MS = 20 * SECOND, LEASE_MS = MINUTE;
/** Turning off waits so long for the cards that are out, and looks so often whether they are done. */
const CLOSING_MS = 10 * MINUTE, CLOSING_LOOK_MS = 2 * SECOND;

/** A channel that is checked is never off. */
type Checked = ChannelRecord & { state: Exclude<ChannelState, "off"> };
type Found = Awaited<ReturnType<ChannelAdapter["check"]>>;
export type HealthWiring = ChannelWiring & {
  /** A fault of our own, for the log. */
  fault(kind: PersonalChannelKind, error: unknown): void };

/** Asks the platforms whether they work, and turns channels on and off again by itself. */
export class ChannelHealth {
  constructor(private readonly wiring: HealthWiring) {}
  private now() { return this.wiring.clock?.now() ?? new Date(); }

  /** One due check; also ends `closing`. False when none was due. `claimed` is called as soon as it has one. */
  async runOne(signal: AbortSignal, claimed?: () => void): Promise<boolean> {
    const { adapters, work } = this.wiring, kinds = (Object.keys(adapters) as PersonalChannelKind[]).filter((kind) => adapters[kind]), now = this.now();
    const channel = await work.run(({ channels }) => channels.claimCheck(kinds, now, new Date(now.getTime() + LEASE_MS))) as Checked | undefined;
    if (!channel || channel.kind === "webhook") return false;
    claimed?.();
    if (channel.state === "closing") { await work.run((ports) => this.close(ports, channel)); return true; }
    const found = await this.check(adapters[channel.kind]!, channel, AbortSignal.any([signal, AbortSignal.timeout(CHECK_MS)]));
    // A process that stops learned nothing about the platform. Another one asks when the lease is over.
    if (!(signal.aborted && found.kind === "retry")) await work.run((ports) => this.note(ports, channel, found));
    return true;
  }

  private async check(adapter: ChannelAdapter, channel: ChannelRecord, signal: AbortSignal): Promise<Found> {
    try {
      const opened = await openChannel(channel, this.wiring);
      return typeof opened === "string" ? { kind: "broken", code: opened, checkShows: true } : await adapter.check(opened, signal);
    } catch (error) { this.wiring.fault(adapter.kind, error); return { kind: "retry", code: "internal", mayHaveArrived: false }; }
  }

  private async close({ channels }: ChannelPorts, channel: Checked) {
    const now = this.now(), waiting = (await channels.counts(channel.organizationId, now)).get(channel.id)?.waiting ?? 0;
    if (waiting && now.getTime() - channel.stateSince.getTime() < CLOSING_MS) await channels.setState(channel, ["closing"], "closing", { checkAt: new Date(now.getTime() + CLOSING_LOOK_MS) }, now);
    else await channels.endClosing(channel, now);
  }

  /** Writes what was found, unless somebody saved the settings meanwhile or a message changed the state. */
  private async note(ports: ChannelPorts, channel: Checked, found: Found): Promise<void> {
    const now = this.now(), { state } = channel, after = (ms: number) => new Date(now.getTime() + ms);
    const write = (to: Checked["state"], changes: Parameters<ChannelPorts["channels"]["setState"]>[3]) => ports.channels.setState(channel, [state], to, changes, now);
    // The problem and the number of failures stay until a message arrives. So the same fault is not announced twice, and the next round waits longer.
    if (found.kind === "ok") { await write("on", { checkedAt: now, checkAt: after(EVERY_MS), found: found.config }); return; }
    if (found.kind === "broken") {
      const noted = await write("broken", { problem: found.code, checkedAt: now, checkAt: after(found.checkShows ? REPAIR_MS.shown : REPAIR_MS.hidden) });
      if (noted && channel.problem !== found.code && await this.used(ports, channel, now)) await tellAdministrators(ports, this.wiring.as, channel, found.code);
      return;
    }
    if (found.kind === "later") { await write(state, { checkAt: after(Math.min(Math.max(found.afterMs, AGAIN_MS), 60 * MINUTE)) }); return; }
    // While it is on only a message without an answer stops it, and while it is broken only a repair helps.
    if (state === "on" || state === "broken") { await write(state, { checkAt: after(state === "on" ? AGAIN_MS : REPAIR_MS.shown) }); return; }
    const round = silent(channel, now), noted = await write(state, { ...round, ...(state === "checking" ? { checkAt: after(AGAIN_MS) } : {}) });
    if (noted && round.problem && await this.used(ports, channel, now)) await tellAdministrators(ports, this.wiring.as, channel, round.problem);
  }

  /** While nobody is linked, whoever types the settings reads on the page what is wrong, and nobody else waits for a message. */
  private async used({ channels }: ChannelPorts, channel: Checked, now: Date) {
    return channel.state !== "checking" || ((await channels.counts(channel.organizationId, now)).get(channel.id)?.linked ?? 0) > 0;
  }
}
