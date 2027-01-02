import type { ChannelRecord, ProblemCode } from "../../../domain/channel-model";
import type { SystemActor } from "../../ports/actor";
import type { ChannelPorts } from "../../ports/channels";

/** Once for each fault: whoever calls this wrote it on the channel in the same transaction, and it was not there before. */
export async function tellAdministrators(ports: Pick<ChannelPorts, "audit" | "notifyEvent">, as: SystemActor, { organizationId, id, kind }: Pick<ChannelRecord, "organizationId" | "id" | "kind">, problem: ProblemCode) {
  await ports.audit.append(organizationId, as, { action: "channel.broken", targetId: id, data: { channel: kind, problem } });
  await ports.notifyEvent(organizationId, { kind: "channel.broken", subjectId: id, detail: problem });
}
