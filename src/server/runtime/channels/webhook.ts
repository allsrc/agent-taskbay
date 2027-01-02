import type { EntityManager, MikroORM } from "@mikro-orm/core";
import { DatabaseChannelRepository } from "../../adapters/db/channel-repository";
import { OrganizationEntity } from "../../adapters/db/entities";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { loadNotifyConfig, WebhookChannel } from "../../adapters/notify/webhook-channel";
import { validateTargetUrl } from "../../adapters/outbound-http/url-safety";
import { WEBHOOK_TOPIC } from "../../application/ports/notifications";
import { channelAllowed } from "../../application/services/channels/channel-config";
import { openChannel } from "../../application/services/channels/wiring";
import { channelsAllowed, consoleOrigin } from "./config";
import { ChannelList, channelList } from "./list";
import { channelUnitOfWork } from "./ports";

// Read once per process. With variables that are wrong, people are told in the app only; the reason goes to the log once.
let operator: WebhookChannel | "unusable" | null | undefined;
/**
 * The webhook that the operator set with environment variables, null if they are not set. As long as they are, also when they are "unusable", they
 * win over what an administrator saved: nobody can redirect or silence from the browser what the operator configured.
 */
export function operatorWebhook(): WebhookChannel | "unusable" | null {
  if (operator === undefined) {
    try { const { webhook } = loadNotifyConfig(); operator = webhook ? new WebhookChannel(webhook) : null; }
    catch (error) { operator = "unusable"; console.error(error instanceof Error ? error.message : "Notification channel is misconfigured."); }
  }
  return operator;
}
export function resetNotificationChannelForTests() { operator = undefined; }

/** Whether this server may send to an address that somebody typed, by the rules for agents: the operator's list of origins, and HTTPS in production. */
export const mayCall = (url: unknown): boolean => { try { validateTargetUrl(String(url)); return true; } catch { return false; } };

/** Where the notifications of an organization go now: to the operator's webhook, or to the one that an administrator saved. */
async function current(em: EntityManager, organizationId: string, given = operatorWebhook()) {
  if (given === "unusable") return undefined;
  const allowed = channelsAllowed();
  const channel = !given && allowed.webhook ? await new DatabaseChannelRepository(em).find(organizationId, "webhook") : undefined;
  if (!given && !(channel?.state === "on" && channelAllowed(allowed, channel) && mayCall(channel.config.url))) return undefined;
  const slug = (await em.findOne(OrganizationEntity, { id: organizationId }))?.slug;
  return slug && (!given || given.enabledFor(organizationId, slug)) ? { slug, given, channel, allowed } : undefined;
}
/** Opens no secret, so that nothing that is wrong with one keeps people from being told in the app. */
export const hasWebhook = async (em: EntityManager, organizationId: string, given?: WebhookChannel) => await current(em, organizationId, given) !== undefined;
/** The webhook for one message, undefined when there is none any more. Throws when its secret cannot be opened. */
export async function webhookOf(em: EntityManager, organizationId: string, given?: WebhookChannel): Promise<WebhookChannel | undefined> {
  const now = await current(em, organizationId, given);
  if (!now?.channel) return now?.given ?? undefined;
  const opened = await openChannel(now.channel, { secrets: new VaultSecretBox(), origin: consoleOrigin(), allowed: now.allowed });
  if (typeof opened === "string") throw new Error("The webhook cannot be used.");
  return new WebhookChannel({ url: String(opened.config.url), secret: String(opened.secret.key), organizationSlug: now.slug });
}

/** For administrators: the server that a webhook sends to, without the path, which is often a key of its own, and whether the notifications of this organization go there. */
export async function webhookTarget(em: EntityManager, organizationId: string): Promise<{ on: boolean; host: string | null }> {
  const now = await current(em, organizationId), operator = operatorWebhook();
  return { on: now !== undefined, host: now?.channel ? new URL(String(now.channel.config.url)).host : operator && operator !== "unusable" ? operator.host : null };
}

/** Whether there can be messages to send at all. Asks the database at most once in ten seconds. Undefined when the operator allows no webhook in the browser. */
export function webhookWatch(orm?: MikroORM): (() => Promise<boolean>) | undefined {
  if (!channelsAllowed().webhook) return undefined;
  const list = orm ? new ChannelList(() => channelUnitOfWork({ orm }).run(({ channels }) => channels.all())) : channelList;
  // Also for one that is off: what still waited for it has to be given up.
  return async () => (await list.ofKind("webhook")).length > 0;
}

/** How the messages to the webhook of an organization fare. Those that are done are kept for 7 days, those that were given up for 30. */
export async function webhookCounts(em: EntityManager, organizationId: string) {
  const rows = await em.getConnection().execute("select status, count(*)::int as count from outbox_messages where organization_id = ? and topic = ? group by status",
    [organizationId, WEBHOOK_TOPIC], "all", em.getTransactionContext()) as Array<{ status: string; count: number }>;
  const of = (status: string) => rows.find((row) => row.status === status)?.count ?? 0;
  return { pending: of("pending"), processing: of("processing"), delivered: of("processed"), failed: of("failed") };
}
