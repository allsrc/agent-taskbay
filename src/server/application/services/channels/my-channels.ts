import type { ChannelsAllowed, NotifyChoice, PersonalChannelKind, QuietHours } from "../../../domain/channel-model";
import type { PersonActor } from "../../ports/actor";
import type { ChannelUnitOfWork } from "../../ports/channels";
import type { SecretBox } from "../../ports/secret-box";
import { notWritten } from "./wiring";

/** A person's own links and choices. */
export class MyChannels {
  constructor(private readonly work: ChannelUnitOfWork, private readonly secrets: SecretBox, private readonly allowed: ChannelsAllowed) {}
  /** `code` is null where Taskbay sends it to the outside account. */
  startLink(actor: PersonActor, kind: PersonalChannelKind, typed: string): Promise<{ accountId: string; code: string | null }> { return notWritten(this.work, this.secrets, this.allowed, actor, kind, typed); }
  confirm(actor: PersonActor, accountId: string, code: string | null): Promise<void> { return notWritten(actor, accountId, code); }
  /** One's own; an administrator may unlink anybody. */
  unlink(actor: PersonActor, accountId: string): Promise<void> { return notWritten(actor, accountId); }
  choose(actor: PersonActor, input: { accountId: string; notify: NotifyChoice } | { quietHours: QuietHours | null }): Promise<void> { return notWritten(actor, input); }
  test(actor: PersonActor, accountId: string): Promise<void> { return notWritten(actor, accountId); }
}
