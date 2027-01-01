import type { ChannelKind, ChannelRecord, ChannelsAllowed, Json } from "../../../domain/channel-model";
import type { PersonActor } from "../../ports/actor";
import type { ChannelUnitOfWork } from "../../ports/channels";
import type { SecretBox } from "../../ports/secret-box";
import { notWritten } from "./wiring";

/** What administrators do with a channel. Every method checks the role itself, and every change is an audit fact. */
export class ChannelSettings {
  constructor(private readonly work: ChannelUnitOfWork, private readonly secrets: SecretBox, private readonly allowed: ChannelsAllowed) {}
  save(actor: PersonActor, kind: ChannelKind, input: { config: Json; secret?: Json; version: number | null }): Promise<ChannelRecord> { return notWritten(this.work, this.secrets, this.allowed, actor, kind, input); }
  check(actor: PersonActor, kind: ChannelKind): Promise<void> { return notWritten(actor, kind); }
  /** `closing`, and the worker ends it, because cards that are out have to lose their buttons. A webhook has none: it is `off` at once. */
  turnOff(actor: PersonActor, kind: ChannelKind): Promise<void> { return notWritten(actor, kind); }
  forget(actor: PersonActor, kind: ChannelKind): Promise<void> { return notWritten(actor, kind); }
}
