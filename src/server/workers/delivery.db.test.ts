import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DatabaseConfig } from "../adapters/db/config";
import { bootstrapDefaultLocalOrganization } from "../adapters/db/default-organization";
import { NotificationRecipientEntity, OutboxMessageEntity } from "../adapters/db/entities";
import { provisionIdentity } from "../adapters/db/identity-repository";
import { createDatabaseOrm } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { WebhookChannel } from "../adapters/notify/webhook-channel";
import { WEBHOOK_TOPIC } from "../application/ports/notifications";
import { enqueueNotificationEvent } from "../application/services/notification-fanout";
import { createNotificationDelivery, createNotificationFanout } from "../runtime/notification-delivery";
import { startDeliveryLoop } from "./delivery-loop";
import { startNotificationLoop } from "./notification-loop";

async function contract(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  // A receiver that accepts the request and does not answer until it is told to.
  let hanging = true; const received: string[] = [];
  const receiver = createServer((request, response) => {
    received.push(String(request.headers["x-agent-taskbay-delivery"]));
    request.resume();
    if (!hanging) response.end("ok");
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const stops: Array<() => Promise<void>> = [];
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const org = await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations);
    const { membershipId } = await provisionIdentity(orm.em.fork(), { issuer: "https://idp.example.test", subject: "ada", displayName: "Ada", organizationId: org.id, role: "admin" });
    const channel = new WebhookChannel({ url: `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook`, secret: "s".repeat(40), organizationSlug: "local" });
    const raise = async () => (await orm.em.fork().transactional((tx) => enqueueNotificationEvent(createPersistenceRepositories(tx).outbox, org.id, { kind: "test", toMembershipId: membershipId }, new Date()))).id;
    const inInbox = (notificationId: string) => vi.waitFor(async () => expect(await orm.em.fork().count(NotificationRecipientEntity, { notificationId, membershipId })).toBe(1), { timeout: 5000, interval: 25 });
    const deliveries = () => orm.em.fork().find(OutboxMessageEntity, { topic: WEBHOOK_TOPIC }, { orderBy: { createdAt: "asc" } });

    stops.push(startNotificationLoop(createNotificationFanout({ orm, channel })));
    const stopDelivery = startDeliveryLoop(createNotificationDelivery({ orm, channel }));
    const first = await raise();
    await vi.waitFor(() => expect(received).toEqual([first]), 10_000);
    // The receiver holds the first message and gives up only after ten seconds. Nobody's inbox waits for that.
    const second = await raise();
    await inInbox(second);
    expect(received).toEqual([first]);
    expect(await deliveries()).toMatchObject([{ status: "processing", attempts: 1 }, { status: "pending", attempts: 0 }]);

    // Stopping in the middle of a request costs no attempt and no place in the queue.
    await stopDelivery();
    expect(await deliveries()).toMatchObject([{ status: "pending", attempts: 0, lastError: null, leaseOwner: null }, { status: "pending", attempts: 0 }]);
    hanging = false;
    stops.push(startDeliveryLoop(createNotificationDelivery({ orm, channel })));
    await vi.waitFor(async () => expect(await deliveries()).toMatchObject([{ status: "processed", attempts: 1 }, { status: "processed", attempts: 1 }]), 10_000);
    expect(received).toEqual([first, first, second]);
  } finally {
    await Promise.all(stops.map((stop) => stop()));
    receiver.closeAllConnections(); await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await orm.close(true);
  }
}

async function temporary(config: (directory: string) => DatabaseConfig) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-delivery-"));
  try { await contract(config(directory)); } finally { await rm(directory, { recursive: true, force: true }); }
}
describe("outside delivery, on PGlite", () => {
  it("keeps a slow receiver away from the inbox, and survives a stop without losing an attempt", () => temporary((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })), 60_000);
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("outside delivery, on PostgreSQL", () => {
  it("keeps a slow receiver away from the inbox, and survives a stop without losing an attempt", () => temporary(() => ({ profile: "postgresql", url: postgresUrl! })), 60_000);
});
