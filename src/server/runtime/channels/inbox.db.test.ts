import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { asking, onEachDatabase, working } from "../../adapters/db/approvals.test.support";
import { DecisionEntity, MembershipEntity, OrganizationEntity, SecurityAuditEntity, TaskEntity } from "../../adapters/db/entities";
import type { PersonActor } from "../../application/ports/actor";
import { RateLimitError } from "../../application/ports/rate-limit";
import { DecisionError } from "../../application/services/decisions";
import type { ClickRefusal } from "../../domain/card-view";
import type { ChannelState } from "../../domain/channel-model";
import { createDecisionService } from "../decisions";
import { ALLOWED, adaptersOf, pressSuite } from "./presses.test.support";

const MINUTE = 60_000;
type Case = [name: string, expected: ClickRefusal | "approve" | "reject", between: () => Promise<unknown>, button?: "approve" | "reject"];

onEachDatabase("a press on a card", (open) => {
  const s = pressSuite(open);
  /** Bob and Carol have a card about a request of the agent, which Alice started. */
  const both = async (options?: Parameters<typeof s.asked>[0]) => { await s.link(s.w.bob); await s.link(s.w.carol); const request = await s.asked(options); await s.send(request.id, [s.w.bob, s.w.carol]); return request; };
  const nothing = { status: "pending", decisions: [], commands: 0, recorded: [], waiting: 0 };

  it("is saved once, decided once, and shown to everybody", async () => {
    const { w } = s, request = await both(), on = s.card("U-BOB"), press = s.fake.platform.press(on.ref, "approve"), inbox = s.inbox();
    expect([await inbox.receive(s.slack.id, press), await inbox.receive(s.slack.id, press)], "the platform may ask twice").toEqual([{ status: 200, body: null }, { status: 200, body: null }]);
    const [saved, ...more] = await s.saved();
    expect([saved, more]).toMatchObject([{ status: "pending", orderingKey: (await s.rowOf(on)).clickKey, aggregateId: s.slack.id, organizationId: w.org }, []]);
    expect(Object.keys(saved!.payloadJson as object).sort(), "no token, no address to answer to").toEqual(["approve", "clickKey", "delivery", "externalId", "kind", "message", "reason", "revision"]);
    expect([await s.act(), await s.act()]).toEqual([1, 0]);
    expect(await s.became(request.id)).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: [], recorded: ["slack:approve"], waiting: 0 });

    const em = w.orm.em.fork(), decision = await em.findOneOrFail(DecisionEntity, { requestId: request.id }), evidence = { clickId: saved!.id, channelId: s.slack.id, externalId: "U-BOB" };
    expect(decision).toMatchObject({ reviewerMembershipId: w.bob.membershipId, rationale: "", idempotencyKey: `click:${saved!.id}` });
    expect(await em.findOneOrFail(SecurityAuditEntity, { eventKey: `decision:${decision.id}` })).toMatchObject({ surface: "slack", actorUserId: w.bob.userId, dataJson: evidence });
    const [{ payload }] = await s.store.sql<{ payload: unknown }>("select payload_json as payload from outbox_messages where aggregate_id = ? and payload_json->>'kind' = 'approval.recorded'", [request.id]) as [{ payload: unknown }];
    expect(payload, "nobody is named as the one who acted, or the fan-out would leave them out").toEqual({ kind: "approval.recorded", subjectId: request.id, taskId: request.taskId, toMembershipId: w.bob.membershipId, detail: "slack:approve" });
    expect(await s.rowOf(on)).toMatchObject({ priority: 0, reply: null, status: "pending" });
    await s.deliver();
    expect(s.card("U-BOB")).toMatchObject({ buttons: ["open"], text: expect.stringMatching(/^Approved\n[^]*By\nbob/) });
    await w.run(working("done"));
    expect(w.delivered.at(-1)).toMatchObject({ text: "Yes: Refund order 1234" });
  });

  it("says no with the reason that was typed, cut and repaired, or with none", async () => {
    const reasonOf = async (requestId: string) => (await s.w.orm.em.fork().findOneOrFail(DecisionEntity, { requestId })).rationale;
    await s.link(s.w.bob);
    for (const [typed, stored] of [["Too much", "Too much"], ["  \n ", ""], ["", ""], ["a\0b\uD800c", "a\uFFFDb\uFFFDc"], [`${"x".repeat(999)}\u{1F600} and more`, "x".repeat(999)]] as const) {
      const request = await s.asked(); await s.send(request.id, [s.w.bob]);
      expect(await s.pressed(s.card("U-BOB"), "reject", { reason: typed })).toBe("reject");
      expect(await reasonOf(request.id)).toBe(stored);
      expect(await s.became(request.id)).toMatchObject({ status: "rejected", commands: 0, recorded: ["slack:reject"] });
    }
  });

  it("does not count after five minutes, and the card offers the buttons again", async () => {
    const request = await both(), on = s.card("U-BOB");
    await s.press(on); await s.age(5 * MINUTE + 1000);
    expect(await s.act()).toBe(1);
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: ["late"] });
    await s.deliver();
    expect(s.card("U-BOB")).toMatchObject({ buttons: ["approve", "reject", "open"], text: expect.stringContaining("Taskbay could not record this in time. Nothing was decided. Please decide again.") });
    expect(s.card("U-CAROL").text, "only for whoever pressed").not.toContain("in time");
    await s.press(on); await s.age(5 * MINUTE - 5000); await s.act();
    expect(await s.became(request.id)).toMatchObject({ status: "approved", decisions: ["approve"], refusals: ["late"] });
  });

  it("needs a channel that works, and that the operator still allows", async () => {
    const request = await both(), on = s.card("U-BOB");
    const state = (to: ChannelState) => s.store.sql("update channels set state = ? where id = ?", [to, s.slack.id]);
    for (const to of ["off", "checking", "broken", "closing"] as const) { await s.press(on); await state(to); await s.act(); await state("on"); }
    await s.press(on); await s.act(s.inbox({ allowed: { ...ALLOWED, slack: false } }));
    await s.press(on); await s.act(s.inbox({ adapters: { slack: undefined, teams: undefined, email: undefined } }));
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: Array(6).fill("channel_off") });
    await state("waiting");
    expect(await s.pressed(on), "the platform answers us no more, and its press counts").toBe("approve");
  });

  it("needs the key of a card that lies where it was pressed", async () => {
    const { w } = s, request = await both(), on = s.card("U-BOB"), press = (value: Partial<{ clickKey: string; conversation: string; from: string }>) => {
      const { chat } = s.fake.adapter, adapter = { ...s.fake.adapter, chat: { ...chat!, receive: async (...args: Parameters<NonNullable<typeof chat>["receive"]>) => { const inbound = await chat!.receive(...args); if (inbound.kind !== "click") throw new Error("not a press");
        return { ...inbound, ...(value.clickKey === undefined ? {} : { clickKey: value.clickKey }), ...(value.from ? { externalId: value.from } : {}), message: { ...inbound.message, ...(value.conversation ? { conversation: value.conversation } : {}) } }; } } };
      return s.inbox({ adapters: { ...adaptersOf(s.fake), slack: adapter } }).receive(s.slack.id, s.fake.platform.press(on.ref, "approve"));
    };
    for (const clickKey of [randomUUID(), "", "x", "k".repeat(5000), "\0", "' or 1=1"]) expect(await press({ clickKey }), clickKey.slice(0, 9)).toEqual({ status: 200, body: null });
    // Somebody forwarded the card to a conversation between two people. The platform names it, and who pressed there.
    for (const from of ["U-BOB", "U-CAROL", "U-EVE"]) await press({ conversation: "D-SOMEWHERE-ELSE", from });
    await press({ conversation: "D-U-CAROL", from: "U-CAROL" });
    expect(await s.act()).toBe(10);
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: Array(10).fill("unknown_card") });
    const row = await s.rowOf(on);
    expect(row, "nothing of the card is ever sent to a conversation that is not this person's").toMatchObject({ messages: [on.ref], wanted: 1, status: "sent", reply: null });
    const facts = await w.orm.em.fork().find(SecurityAuditEntity, { action: "channel.click_refused", organizationId: w.org }, { orderBy: { createdAt: "desc" }, limit: 1 });
    expect(facts[0]).toMatchObject({ actorType: "system", actorUserId: null, taskId: request.taskId, agentId: request.agentId, targetId: request.id, dataJson: { refusal: "unknown_card", channel: "slack", channelId: s.slack.id, externalId: "U-CAROL", outcome: "approve", reason: "channel-inbound" } });
    expect(facts[0]!.dataJson, "nobody of ours is blamed").not.toHaveProperty("membershipId");
    expect(JSON.stringify(facts), "the key stays secret").not.toContain(row.clickKey);
    expect(await s.pressed(on)).toBe("approve");
  });

  it("counts only for the channel whose card it is", async () => {
    const request = await both(), on = s.card("U-BOB"), em = s.w.orm.em.fork(), organizationId = randomUUID(), at = new Date();
    // Another organization uses the same app in the same workspace, so the request is proven there too.
    await em.insert(OrganizationEntity, { id: organizationId, slug: `other-${organizationId}`, name: "Other", createdAt: at, updatedAt: at } as never);
    const other = await s.channelOf(organizationId), press = s.fake.platform.press(on.ref, "approve");
    expect(await s.inbox().receive(other.id, press), "sent on to the address of the other one").toEqual({ status: 200, body: null });
    expect(await s.act()).toBe(1);
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: ["unknown_card"] });
    expect(await s.w.orm.em.fork().findOneOrFail(SecurityAuditEntity, { eventKey: `click:${(await s.saved())[0]!.id}` })).toMatchObject({ organizationId, targetId: other.id, taskId: null });
    await s.inbox().receive(s.slack.id, press); await s.act();
    expect(await s.became(request.id), "and the same press counts where it belongs").toMatchObject({ status: "approved", decisions: ["approve"] });
  });

  it("needs the link that the card was sent over, and the account that the person proved", async () => {
    const { w } = s, account = await s.link(w.bob), refusals: string[] = [];
    const once = async (between: () => Promise<unknown>, by?: string) => { const request = await s.asked(); await s.send(request.id, [w.bob]); const on = s.card("U-BOB"); await between(); refusals.push(await s.pressed(on, "approve", { by })); expect((await w.request(request.id)).status).toBe("pending"); };
    await once(async () => undefined, "U-EVE");
    await once(() => s.work(({ channels }) => channels.endLinks([account], new Date())));
    await s.link(w.bob);
    await once(() => s.link(w.bob, "U-BOB-TWO")); // Another account of his.
    await s.link(w.bob);
    await once(async () => { const mine = (await s.work(({ channels }) => channels.accountsOf(w.org, [w.bob.membershipId]))).map(({ id }) => id); await s.work(({ channels }) => channels.endLinks(mine, new Date())); await s.link(w.carol, "U-BOB"); }); // The same account, and it is somebody else's now.
    expect(refusals).toEqual(Array(4).fill("not_linked"));
    await s.deliver();
    for (const { text, buttons } of s.fake.platform.messages()) expect([text, buttons]).toEqual([expect.stringContaining("This is no longer shown here."), ["open"]]);
  });

  it("finds out what changed between the card and the press", async () => {
    const { w } = s, sql = s.store.sql, grants = (on: boolean, who: PersonActor) => sql("update access_grants set enabled = ? where subject_id = ?", [on, who.membershipId]);
    const role = (who: PersonActor, to: "operator" | "viewer") => w.orm.em.fork().nativeUpdate(MembershipEntity, { id: who.membershipId }, { role: to });
    let request: Awaited<ReturnType<typeof s.asked>>;
    const service = createDecisionService(w.options), signedIn = (at: Date | null) => w.orm.em.fork().nativeUpdate(MembershipEntity, { id: w.bob.membershipId }, { signedInAt: at });
    const cases: Case[] = [
      ["nothing", "approve", async () => undefined],
      ["he was deactivated", "not_allowed", () => w.enabled(w.bob, false)],
      ["his account was disabled on the server", "not_allowed", () => sql("update users set enabled = false where id = ?", [w.bob.userId])],
      ["he may only read now", "not_allowed", () => role(w.bob, "viewer")],
      ["he lost every grant", "not_allowed", () => grants(false, w.bob)],
      ["he did not sign in for two weeks", "not_allowed", () => signedIn(new Date(Date.now() - 15 * 86_400_000))],
      ["the same, and he says no", "not_allowed", () => signedIn(new Date(Date.now() - 15 * 86_400_000)), "reject"],
      ["a new version", "outdated", () => service.revise({ principal: w.carol, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, 20 EUR" } })],
      ["a new version, and he says no", "outdated", () => service.revise({ principal: w.carol, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, 20 EUR" } }), "reject"],
      ["somebody approved", "already_decided", () => w.decide(w.carol, request, "approve")],
      ["somebody rejected", "already_decided", () => w.decide(w.carol, request, "reject")],
      ["somebody sent it back", "already_decided", () => w.decide(w.carol, request, "request_changes")],
      ["it ran out a moment ago", "expired", () => w.runOut(request.id)],
      ["it ran out, and was closed", "expired", () => w.expire(request.id)],
      ["the work is finished, and nobody closed the approval yet", "already_decided", async () => { const { remoteTaskId, remoteContextId } = await w.orm.em.fork().findOneOrFail(TaskEntity, { id: request.taskId }); await w.observe(working(remoteTaskId!, remoteContextId!, "TASK_STATE_COMPLETED")); }],
      ["nothing is shared any more", "console_only", () => s.share("never")],
      ["the same, and he says no", "console_only", () => s.share("never"), "reject"],
      ["the risk is high", "console_only", () => w.rewrite(request.id, "risk", "high")],
      ["it was assigned to somebody else", "not_allowed", () => w.decide(w.admin, request, "delegate", { delegateMembershipId: w.carol.membershipId })],
      ["the same, and he says no", "reject", () => w.decide(w.admin, request, "delegate", { delegateMembershipId: w.carol.membershipId }), "reject"],
    ];
    for (const [name, expected, between, button] of cases) {
      await s.share("stated"); await role(w.bob, "operator"); await grants(true, w.bob); await w.enabled(w.bob, true); await signedIn(new Date()); await sql("update users set enabled = true");
      await s.link(w.bob); request = await s.asked(); await s.send(request.id, [w.bob]);
      const on = s.card("U-BOB"), before = (await between(), await s.became(request.id));
      expect(await s.pressed(on, button), name).toBe(expected);
      const { refusals, ...after } = await s.became(request.id), counted = expected === "approve" || expected === "reject";
      expect(refusals.at(-1), name).toBe(counted ? undefined : expected);
      // A refused press changes nothing, apart from closing what had run out.
      if (!counted) expect(after, name).toMatchObject({ decisions: before.decisions, commands: before.commands, recorded: [], ...(expected === "expired" || name.startsWith("the work is finished") ? {} : { status: before.status }) });
      await s.store.sql("delete from channel_deliveries"); await s.store.sql("delete from channel_accounts"); await w.tidy();
    }
  }, 60_000);

  it("lets nobody approve work that they became a part of, and lets them say no", async () => {
    const { w } = s;
    for (const [button, expected] of [["approve", "not_allowed"], ["reject", "reject"]] as const) {
      const id = `part-${randomUUID()}`, asks = asking(id, "Refund order 1234", { risk: "low" });
      await s.link(w.bob); await w.send(w.alice, "start"); await w.run(asks);
      const request = (await w.latest(id))!; await s.send(request.id, [w.bob]);
      const on = s.card("U-BOB");
      expect(on.buttons).toContain("approve");
      // The agent answers something new from him with the same task.
      await w.send(w.bob, "and this"); await w.run(asks);
      expect(await s.pressed(on, button), button).toBe(expected);
      if (button === "approve") { await s.deliver(); expect(s.card("U-BOB")).toMatchObject({ buttons: ["open"], text: expect.stringContaining("someone else") }); }
      await s.store.sql("delete from channel_deliveries"); await s.store.sql("delete from channel_accounts");
    }
  });

  it("decides nothing that the platform would not show in full, or that cannot be sent", async () => {
    const request = await both(), on = s.card("U-BOB"), { adapter } = s.fake;
    await s.press(on); await s.act(s.inbox({ adapters: { ...adaptersOf(s.fake), slack: { ...adapter, chat: { ...adapter.chat!, shows: (text) => text.length < 10 } } } }));
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: ["console_only"] });
    const card = (extensions: unknown[]) => s.store.sql("update agent_card_snapshots set normalized_card_json = jsonb_set(normalized_card_json, '{capabilities,extensions}', ?::jsonb) where agent_id = ?", [JSON.stringify(extensions), s.w.agentId]);
    const [{ known }] = await s.store.sql<{ known: unknown[] }>("select normalized_card_json #> '{capabilities,extensions}' as known from agent_card_snapshots where agent_id = ?", [s.w.agentId]) as [{ known: unknown[] }];
    await card([...known, { uri: "https://example.test/unknown/v1", required: true }]);
    expect(await s.pressed(on)).toBe("failed");
    await s.deliver();
    expect(s.card("U-BOB").text).toContain("Something went wrong and nothing was decided. Open Agent Taskbay.");
    expect(await s.became(request.id)).toEqual({ ...nothing, refusals: ["console_only", "failed"] });
    await card(known);
  });

  it("corrects a copy of the card that Taskbay did not know, wherever the press ended", async () => {
    const request = await both(), on = s.card("U-BOB"), row = await s.rowOf(on), copy = { ...on.ref, message: "M-LOST" };
    await s.store.sql("update channel_deliveries set messages_json = '[]'::jsonb where id = ?", [row.id]);
    await s.press(on);
    expect(await s.act()).toBe(1);
    expect((await s.rowOf(on)).messages, "his own conversation").toEqual([on.ref]);
    expect((await s.became(request.id)).status).toBe("approved");
    // The link is gone and with it the address, but another copy lies in the same conversation.
    await s.work(({ channels }) => channels.endLinks([row.accountId], new Date()));
    const { chat } = s.fake.adapter, adapter = { ...s.fake.adapter, chat: { ...chat!, receive: async (...args: Parameters<NonNullable<typeof chat>["receive"]>) => ({ ...await chat!.receive(...args), message: copy }) as never } };
    await s.inbox({ adapters: { ...adaptersOf(s.fake), slack: adapter } }).receive(s.slack.id, s.fake.platform.press(on.ref, "reject")); await s.act();
    expect((await s.rowOf(on)).messages).toEqual([on.ref, copy]);
    expect((await s.became(request.id)).refusals).toEqual(["not_linked"]);
  });

  // ---- what does not go as it should

  it("ends as one decision wherever a worker goes away", async () => {
    await s.link(s.w.bob);
    for (const at of ["before the look", "before the decision", "after the decision", "while it notes the end"] as const) {
      const request = await s.asked(); await s.send(request.id, [s.w.bob]); await s.press(s.card("U-BOB"));
      const { work, decisions } = s.dying(at);
      await expect(s.inbox({ work, decisions }).runOne(new AbortController().signal), at).rejects.toThrow("The process is gone.");
      expect(await s.became(request.id), at).toMatchObject({ waiting: 1, recorded: [], refusals: [] });
      expect(await s.act(), "the press is still that worker's").toBe(0);
      const decided = at === "after the decision" || at === "while it notes the end";
      // Once it is decided neither the time nor what became of the person makes it undone.
      if (decided) { await s.age(10 * MINUTE); await s.w.enabled(s.w.bob, false); }
      await s.again();
      expect(await s.act(), at).toBe(1);
      expect(await s.became(request.id), at).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: [], recorded: ["slack:approve"], waiting: 0 });
      await s.w.enabled(s.w.bob, true); await s.deliver();
      expect(s.card("U-BOB"), at).toMatchObject({ buttons: ["open"], text: expect.stringMatching(/^Approved\n/) });
      await s.w.tidy();
    }
  });

  it("is tried again after a fault that may pass, until it is too old", async () => {
    const request = await both(), on = s.card("U-BOB"), real = createDecisionService(s.w.options);
    const broken = (error: Error) => s.inbox({ decisions: { decide: async () => { throw error; } } }), once = (inbox: ReturnType<typeof s.inbox>) => inbox.runOne(new AbortController().signal);
    await s.press(on); await s.press(on, "reject");
    await expect(once(broken(new Error("lost the database")))).rejects.toThrow("lost the database");
    const [first] = await s.saved();
    expect(first).toMatchObject({ status: "pending", attempts: 1, leaseOwner: null });
    expect(first!.availableAt.getTime()).toBeGreaterThan(Date.now());
    expect([first!.lastError, await s.act()], "the second press waits behind the first, or No could overtake Yes").toEqual(["The press could not be acted on; retry scheduled.", 0]);
    await s.again();
    await expect(once(broken(new RateLimitError()))).rejects.toThrow(RateLimitError);
    await s.again();
    expect(await s.act(s.inbox({ decisions: real }))).toBe(2);
    expect(await s.became(request.id)).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: ["already_decided"], recorded: ["slack:approve"], waiting: 0 });

    const other = await s.asked(); await s.send(other.id, [s.w.bob]); await s.press(s.card("U-BOB"));
    await expect(once(broken(new Error("lost the database")))).rejects.toThrow();
    await s.again(); await s.age(5 * MINUTE + 1000);
    expect(await s.act(broken(new Error("lost the database")))).toBe(1);
    expect(await s.became(other.id)).toEqual({ ...nothing, refusals: ["late"] });
  });

  it("is given up when not even that it came too late can be recorded, and the card tells the truth", async () => {
    await s.link(s.w.bob);
    /** Nothing can be written into the audit trail, or announced. */
    const work = { run: <T>(run: Parameters<typeof s.work<T>>[0]) => s.work((ports) => run({ ...ports, audit: { append: async () => { throw new Error("no trail"); } }, notifyEvent: async () => { throw new Error("no event"); } })) };
    for (const decided of [false, true]) {
      const request = await s.asked(); await s.send(request.id, [s.w.bob]); await s.press(s.card("U-BOB"));
      if (!decided) await s.age(5 * MINUTE + 1000);
      for (let attempt = 1; attempt <= 5; attempt++) {
        if (attempt === 5) await s.age(5 * MINUTE + 1000);
        await expect(s.inbox({ work }).runOne(new AbortController().signal)).rejects.toThrow(decided ? "no event" : "no trail");
        expect((await s.saved()).at(-1)!.status).toBe(attempt < 5 ? "pending" : "failed");
        await s.again();
      }
      expect(await s.act()).toBe(0);
      await s.deliver();
      expect(s.card("U-BOB")).toMatchObject(decided ? { text: expect.stringMatching(/^Approved\n/) } : { text: expect.stringContaining("Something went wrong and nothing was decided."), buttons: ["approve", "reject", "open"] });
      expect((await s.became(request.id)).decisions).toEqual(decided ? ["approve"] : []);
    }
  });

  it("ends also when it cannot be read at all", async () => {
    await both(); await s.press(s.card("U-BOB"));
    await s.store.sql("update outbox_messages set payload_json = payload_json - 'message', attempts = 4, created_at = now() - interval '6 minutes' where topic = 'channel.inbound'");
    await expect(s.inbox().runOne(new AbortController().signal)).rejects.toThrow();
    expect((await s.saved())[0]).toMatchObject({ status: "failed", leaseOwner: null });
    expect(await s.act()).toBe(0);
  });

  it("is noted once when a worker that was slow comes back after another did its work", async () => {
    const request = await both(), real = createDecisionService(s.w.options);
    let go!: () => void, reached!: () => void;
    const held = new Promise<void>((resolve) => { go = resolve; }), there = new Promise<void>((resolve) => { reached = resolve; });
    await s.press(s.card("U-BOB"));
    const slow = s.inbox({ decisions: { decide: async (input) => { reached(); await held; return real.decide(input); } } }).runOne(new AbortController().signal).then(() => "noted", (error: Error) => error.message);
    await there; await s.again();
    expect(await s.act()).toBe(1);
    go();
    expect(await slow).toBe("Lease lost before completion.");
    expect(await s.became(request.id)).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: [], recorded: ["slack:approve"], waiting: 0 });
  });

  it("is never called refused once it is decided, whatever this worker was told", async () => {
    const request = await both(), real = createDecisionService(s.w.options);
    await s.press(s.card("U-BOB"));
    // Another worker had decided it a moment before, and then the person lost their access.
    expect(await s.act(s.inbox({ decisions: { decide: async (input) => { await real.decide(input); throw new DecisionError("Decision request not found.", 404, "not_found"); } } }))).toBe(1);
    expect(await s.became(request.id)).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: [], recorded: ["slack:approve"], waiting: 0 });
    expect((await s.rowOf(s.card("U-BOB"))).reply).toBeNull();
  });

  it("stays with a worker that is alive, however long the decision takes", async () => {
    await both(); await s.press(s.card("U-BOB"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let time = Date.now(), go!: () => void, reached!: () => void;
      const clock = { now: () => new Date(time) }, real = createDecisionService(s.w.options), held = new Promise<void>((resolve) => { go = resolve; }), there = new Promise<void>((resolve) => { reached = resolve; });
      const slow = s.inbox({ clock, decisions: { decide: async (input) => { reached(); await held; return real.decide(input); } } }).runOne(new AbortController().signal);
      await there;
      for (let step = 0; step < 6; step++) { const before = (await s.saved())[0]!.leaseUntil!.getTime(); time += 20_000; await vi.advanceTimersByTimeAsync(20_000); await vi.waitFor(async () => expect((await s.saved())[0]!.leaseUntil!.getTime()).toBeGreaterThan(before)); }
      expect(await s.inbox({ clock }).runOne(new AbortController().signal), "two minutes later").toBe(false);
      go();
      expect(await slow).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("takes nothing once the process is told to stop", async () => {
    await both(); await s.press(s.card("U-BOB"));
    expect(await s.inbox().runOne(AbortSignal.abort())).toBe(false);
    expect((await s.saved())[0]).toMatchObject({ status: "pending", attempts: 0 });
  });
});
