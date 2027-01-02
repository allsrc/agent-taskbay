import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { onEachDatabase, timed, working, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { WebhookChannel } from "../../adapters/notify/webhook-channel";
import type { FanoutPorts, FanoutUnitOfWork } from "../../application/ports/notifications";
import { MAX_CARDS_PER_HOUR, type ChannelRecord } from "../../domain/channel-model";
import { createNotificationFanout } from "../notification-delivery";
import { HOUR, MINUTE, channelEnvironment, channelWorld, type ChannelWorld } from "./channels.test.support";

/** Who hears of what, where and when: from an event to what people see on a platform. */
onEachDatabase("who is told outside Taskbay", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord;
  const webhook = new WebhookChannel({ url: "http://127.0.0.1:9/hook", secret: "s".repeat(40), organizationSlug: "local" });
  const posted = async () => (await c.store.sql<{ kind: string }>("select n.kind from outbox_messages o join notifications n on n.id::text = o.payload_json->>'notificationId' where o.topic = 'notification.webhook' order by o.created_at")).map(({ kind }) => kind);
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { channelEnvironment(); await w.tidy(); c = await channelWorld(w); slack = await c.open("slack"); });
  const everybody = async (channel = slack) => { for (const who of [w.admin, w.alice, w.bob, w.carol]) await c.link(channel, who); };
  const who = (rows: Array<{ who: string }>) => rows.map((row) => row.who).sort();

  it("sends a card to everyone who may decide, and tells the others nothing", async () => {
    await everybody();
    const request = await c.asked(); await c.fan();
    expect(who(await c.inbox("approval.requested", request.id))).toEqual(["admin", "bob", "carol"]);
    expect((await c.rows()).map(({ who, kind, status, available_at }) => [who, kind, status, new Date(available_at) <= c.clock.now()])).toEqual(["admin", "bob", "carol"].map((name) => [name, "card", "pending", true]));
    expect(await c.deliver()).toBe(3);
    expect(c.sees("bob")).toMatchObject([{ buttons: ["approve", "reject", "open"], text: expect.stringContaining("Refund order 1234") }]);
    expect(c.sees("alice"), "she started the work").toEqual([]);
    expect(await c.fan(), "without a team nobody is told later").toBe(0);
  });

  it("tells the team first, and after an hour everyone else, if nobody has decided", async () => {
    await everybody(); await c.team(w.bob);
    const request = await c.asked(); await c.fan(webhook); await c.deliver();
    expect([who(await c.inbox("approval.requested", request.id)), who(await c.rows())]).toEqual([["bob"], ["bob"]]);
    const due = await c.work((ports) => ports.everyoneElseAt(w.org, request.id, 1));
    expect(Math.round((due!.getTime() - Date.now()) / MINUTE)).toBe(60);
    c.pass(59 * MINUTE); expect(await c.fan(webhook)).toBe(0);
    c.pass(2 * MINUTE); expect(await c.fan(webhook)).toBe(1); await c.deliver();
    expect((await c.inbox("approval.unanswered", request.id)).map(({ who, title, body }) => `${who}: ${title}. ${body}`)).toEqual(["admin", "carol"].map((name) => `${name}: Approval needed. “Refund order 1234” from Agent. The team that is told first has not decided it yet.`));
    expect(c.sees("carol")).toMatchObject([{ buttons: ["approve", "reject", "open"] }]);
    expect([c.sees("bob").length, await posted()], "bob has his card, and the webhook does not know this event").toEqual([1, ["approval.requested"]]);
    expect(await c.work((ports) => ports.everyoneElseAt(w.org, request.id, 1))).toBeNull();
  });

  it("tells nobody else once it is decided, assigned or a newer version", async () => {
    await everybody(); await c.team(w.bob);
    const decided = await c.asked("Decided"), assigned = await c.asked("Assigned"), revised = await c.asked("Revised"); await c.fan();
    await w.decide(w.bob, decided, "reject");
    await w.decide(w.bob, assigned, "delegate", { delegateMembershipId: w.carol.membershipId });
    await w.service().revise({ principal: w.alice, requestId: revised.id, expectedRevision: 1, action: { kind: "send_message", text: "Another" } });
    await c.fan(); c.pass(50 * MINUTE); await c.fan();
    expect(await c.inbox("approval.unanswered")).toEqual([]);
    c.pass(11 * MINUTE); await c.fan();
    expect(new Set((await c.inbox("approval.unanswered")).map(({ body }) => body.slice(0, 9))), "the new version has an hour of its own").toEqual(new Set(["“Revised”"]));
  });

  it("waits half of the time when that is shorter, and tells everyone at once when the team is turned off", async () => {
    await everybody(); const team = await c.team(w.bob);
    await w.observe(working("short"));
    const short = await w.propose(w.alice, "short", "x", { expiresAt: new Date(Date.now() + 40 * MINUTE) }); await c.fan();
    expect(Math.round(((await c.work((ports) => ports.everyoneElseAt(w.org, short.id, 1)))!.getTime() - Date.now()) / MINUTE)).toBe(20);
    await c.store.sql("update teams set enabled = false where id = ?", [team]);
    const open = await c.asked(); await c.fan();
    expect(who(await c.inbox("approval.requested", open.id))).toEqual(["admin", "bob", "carol"]);
  });

  it("replaces the card of an old version, and sends another for the new one", async () => {
    await everybody();
    const request = await c.asked(); await c.fan(); await c.deliver();
    await w.service().revise({ principal: w.alice, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, but only 20 EUR" } });
    await c.fan(); await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringContaining("Replaced by a newer version") }, { buttons: ["approve", "reject", "open"], text: expect.stringContaining("only 20 EUR") }]);
  });

  it("sends one line to the new assignee who has the card already, and tells the others that it is not theirs", async () => {
    await everybody();
    const request = await c.asked(); await c.fan(); await c.deliver();
    await w.decide(w.bob, request, "delegate", { delegateMembershipId: w.carol.membershipId });
    await c.fan(); await c.deliver();
    expect(c.sees("carol")).toMatchObject([{ buttons: ["approve", "reject", "open"] }, { text: expect.stringMatching(/^Approval assigned to you: Agent\nRefund order 1234\nAgent\nAgent\nRisk\nmedium\nExpires\n\d{4}-\d\d-\d\d \d\d:\d\d UTC$/), buttons: ["open"] }]);
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringContaining("This is assigned to someone else.") }]);
  });

  it("sends one message and not two to an assignee whose card still waits, and none to somebody who has nothing to do any more", async () => {
    await everybody();
    const request = await c.asked(); await c.fan();
    await w.decide(w.bob, request, "delegate", { delegateMembershipId: w.carol.membershipId });
    await c.fan(); await c.deliver();
    expect([c.sees("carol").length, c.sees("bob").length, c.sees("admin").length], "an administrator may decide it too").toEqual([1, 0, 1]);
    expect((await c.rows()).filter((row) => row.who === "bob")).toMatchObject([{ status: "skipped" }]);
  });

  it("warns whoever has the card with one line, before an approval runs out", async () => {
    await everybody();
    const request = await c.asked(); await c.fan(); await c.deliver();
    await c.link(await c.open("email"), w.bob);
    await c.raise({ kind: "approval.expiring", taskId: request.taskId, subjectId: request.id }); await c.fan(); await c.deliver(); c.pass(MINUTE); await c.deliver("email");
    expect([c.sees("bob").map(({ text }) => text.split("\n")[0]), c.mails("bob").map(({ text }) => text.split("\n")[0])]).toEqual([["Approval needed", "Approval expiring soon: Agent"], ["Approval expiring soon: Agent"]]);
  });

  it("changes the cards after every decision, and tells more only to people who want everything", async () => {
    await c.link(slack, w.alice, { notify: "all" }); await c.link(slack, w.bob, { notify: "all" }); await c.link(slack, w.carol);
    await w.observe(working("tells"));
    const request = await w.propose(w.alice, "tells", "Yes"); await c.fan(); await c.deliver();
    await w.decide(w.bob, request, "request_changes"); await c.fan(); await c.deliver();
    expect(c.sees("alice").map(({ text }) => text.split("\n")[0])).toEqual(["Your request was sent back for changes: Agent"]);
    expect([c.sees("bob").length, c.sees("carol")[0]!.text.split("\n")[0]]).toEqual([1, "Sent back for changes"]);
    await c.store.sql("update channel_accounts set notify = 'needs_me'");
    await w.decide(w.alice, request, "reject"); await c.fan(); await c.deliver();
    expect(c.sees("alice").length).toBe(1);
    expect(c.sees("carol")).toMatchObject([{ buttons: ["open"], text: expect.stringMatching(/^Rejected\n[^]*By\nalice/) }]);
  });

  it("changes every card when the only reviewer decides, although nobody is told in Taskbay", async () => {
    await c.link(slack, w.bob);
    const request = await c.asked(); await c.fan(); await c.deliver();
    await w.decide(w.bob, request, "reject"); await c.fan();
    expect(await c.inbox("approval.decided", request.id), "the agent asked, and bob knows").toEqual([]);
    await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringMatching(/^Rejected/) }]);
  });

  it("tells the person who approved that the agent may not have the text, on every installation, and changes every card", async () => {
    await c.link(slack, w.bob); await c.link(slack, w.carol);
    const request = await c.asked(); await c.fan(webhook); await c.deliver();
    await w.decide(w.bob, request, "approve"); await c.fan(webhook); await c.deliver();
    await w.run(new Error("connection broke")); await c.fan(webhook); await c.deliver();
    expect(await c.inbox("approval.not_received", request.id)).toMatchObject([{ who: "bob", title: "Approved text may not have arrived", body: "“Refund order 1234”: Agent may not have received it. Look at the task before you send anything again.", link: `/approvals/${request.id}`, read: false }]);
    expect(c.sees("bob").map(({ text }) => text.split("\n")[0])).toEqual(["Approved", "Approved text may not have arrived: Agent"]);
    for (const name of ["bob", "carol"]) expect(c.sees(name)[0]!.text, name).toContain("The agent may not have received this.");
    expect(await posted()).not.toContain("approval.not_received");
  });

  it("keeps a record of a decision that was made in a chat, already read, for the person in whose name it was made", async () => {
    await c.link(slack, w.bob, { notify: "all" });
    const request = await c.asked(); await c.fan(webhook); const before = (await posted()).length;
    for (const detail of ["slack:approve", "teams:reject"]) await c.raise({ kind: "approval.recorded", taskId: request.taskId, subjectId: request.id, toMembershipId: w.bob.membershipId, detail });
    await c.fan(webhook);
    expect(await c.inbox("approval.recorded", request.id)).toMatchObject([{ who: "bob", title: "Approved in your name in Slack", body: "“Refund order 1234” from Agent", read: true }, { title: "Rejected in your name in Teams", read: true }]);
    expect([(await c.rows()).map(({ kind }) => kind), (await posted()).length]).toEqual([["card"], before]);
  });

  it("asks the team for input, and says nothing twice while an approval holds the question", async () => {
    await everybody(); await c.team(w.bob, w.carol);
    const asks = async (text: string) => { await w.observe(timed(working("input"))); await w.observe(timed({ task: { id: "input", contextId: "ctx-input", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text }] } } } })); };
    await asks("Which one?");
    await c.fan(); await c.deliver();
    const task = await w.task("input");
    expect([who(await c.inbox("task.needs_input", task.id)), c.sees("bob").map(({ text }) => text), c.sees("alice")]).toEqual([["bob", "carol"], ["Input needed: Agent\nAgent\nAgent"], []]);

    // Somebody proposes an answer. Then the agent asks something else, and the card must lose its buttons at once.
    const request = await w.propose(w.alice, "input", "The second one"); await c.fan(); await c.deliver();
    expect(c.sees("bob")[1]).toMatchObject({ buttons: ["approve", "reject", "open"], text: expect.stringContaining("Which one?") });
    await asks("Delete them all?");
    await c.fan(); await c.deliver();
    expect(c.sees("bob")).toMatchObject([{}, { buttons: ["open"], text: expect.stringContaining("The agent asks something else now") }]);
    expect((await w.request(request.id)).status).toBe("pending");
  });

  it("sends nothing outside when too many people would get it, and still tells them in Taskbay", async () => {
    await everybody();
    const more = []; for (let count = 0; count < 24; count++) more.push(await w.operator(`many-${randomUUID()}`));
    try {
      const request = await c.asked(); await c.fan();
      expect([(await c.inbox("approval.requested", request.id)).length, await c.rows()]).toEqual([27, []]);
      await c.team(w.bob);
      await c.asked(); await c.fan(); expect(who(await c.rows())).toEqual(["bob"]);
      c.pass(HOUR + MINUTE); await c.fan(); expect(who(await c.rows()), "the others find it in Taskbay").toEqual(["bob"]);
    } finally { for (const person of more) await w.enabled(person, false); }
  });

  it("tells the administrators what helps when nobody may decide", async () => {
    await c.link(slack, w.admin);
    await w.observe(working("nobody")); await w.send(w.admin, "hello", { contextId: "ctx-nobody" }); await w.tidy();
    const request = await w.propose(w.alice, "nobody", "x", { assignedMembershipId: w.bob.membershipId }); await w.enabled(w.bob, false);
    await c.fan(); await c.deliver();
    expect(await c.inbox("approval.requested", request.id)).toMatchObject([{ who: "admin", title: "Approval needs another reviewer", body: "“Proposal” from Agent. This request is assigned to bob, who can no longer decide it. Reject it, and let someone who had a part in the work request the approval again." }]);
    expect(c.sees("admin")).toMatchObject([{ buttons: ["open"], text: expect.stringContaining("assigned to bob, who can no longer decide it.") }]);
  });

  it("holds new messages back in the night, and changes cards that are out all the same", async () => {
    await c.link(slack, w.bob); await c.link(slack, w.carol);
    // Quiet for the next two hours.
    const clock = (ms: number) => new Date(Date.now() + ms).toISOString().slice(11, 16);
    const first = await c.asked("First"); await c.fan(); await c.deliver();
    await c.store.sql("update memberships set quiet_hours_json = ?::jsonb where id = ?", [JSON.stringify({ from: clock(-MINUTE), to: clock(2 * HOUR), timeZone: "UTC" }), w.bob.membershipId]);
    const second = await c.asked("Second"); await c.fan(); await c.deliver();
    expect((await c.rows()).find((row) => row.who === "bob" && row.request_id === second.id)).toMatchObject({ status: "pending", error_code: "quiet_hours" });
    await w.decide(w.carol, first, "reject"); await c.fan(); await c.deliver();
    expect(c.sees("bob").map(({ text }) => text.split("\n")[0])).toEqual(["Rejected"]);
    // A test comes at once: whoever asked for it is awake.
    await c.raise({ kind: "test", toMembershipId: w.bob.membershipId }); await c.fan(); await c.deliver();
    expect(c.sees("bob").length).toBe(2);
    c.pass(2 * HOUR + MINUTE); await c.deliver();
    expect(c.sees("bob")[2]).toMatchObject({ buttons: ["approve", "reject", "open"], text: expect.stringContaining("Second") });
  });

  it("lets the 21st card of one agent wait, and drops it when somebody decided meanwhile", async () => {
    await c.link(slack, w.bob); await c.link(await c.open("email"), w.bob);
    const requests = []; for (let card = 0; card <= MAX_CARDS_PER_HOUR + 1; card++) requests.push(await c.asked(`Card ${card}`));
    await c.fan(); await c.deliver();
    expect(c.sees("bob").length).toBe(MAX_CARDS_PER_HOUR);
    const waiting = (await c.rows()).filter((row) => row.status === "pending");
    expect(waiting).toMatchObject([{ error_code: "many_cards" }, { error_code: "many_cards" }]);
    for (const row of waiting) { const wait = new Date(row.available_at).getTime() - Date.now(); expect(wait).toBeGreaterThan(58 * MINUTE); expect(wait).toBeLessThan(62 * MINUTE); }
    await w.decide(w.carol, requests.at(-1)!, "reject"); await c.fan();
    c.pass(HOUR + MINUTE); await c.deliver();
    expect((await c.rows()).slice(-2).map(({ status }) => status)).toEqual(["sent", "skipped"]);
    expect(c.sees("bob").length).toBe(MAX_CARDS_PER_HOUR + 1);
    expect((await c.rows("email")).length, "a mail holds many, so none waits for that").toBe(requests.length);
  }, 90_000);

  it("waits a minute with a mail, puts what came together into one, and leaves out what is settled", async () => {
    const email = await c.open("email"); await c.link(email, w.bob);
    const settled = await c.asked("Settled"); await c.asked("Open one"); await c.asked("Open two"); await c.fan();
    expect(await c.deliver("email")).toBe(0);
    await w.decide(w.carol, settled, "reject"); await c.fan();
    c.pass(MINUTE); expect(await c.deliver("email")).toBe(1);
    expect(c.mails("bob")).toMatchObject([{ text: expect.stringMatching(/^Approval needed: Agent\n[^]*\nApproval needed: Agent\n/) }]);
    expect(c.mails("bob")[0]!.text, "no title ever leaves by mail").not.toMatch(/Open one|Settled/);
    expect((await c.rows("email")).map(({ status }) => status)).toEqual(["skipped", "sent", "sent"]);
  });

  it("leaves out a mail about an approval that was handed to somebody else within the minute", async () => {
    const email = await c.open("email"); for (const who of [w.admin, w.bob, w.carol]) await c.link(email, who);
    const request = await c.asked(); await c.fan(); await w.decide(w.admin, request, "delegate", { delegateMembershipId: w.bob.membershipId }); await c.fan();
    await w.decide(w.admin, request, "delegate", { delegateMembershipId: w.carol.membershipId }); await c.fan(); c.pass(MINUTE); await c.deliver("email");
    const titles = (name: string) => c.mails(name).flatMap(({ text }) => text.split("\n").filter((line) => line.endsWith(": Agent")));
    expect([titles("bob"), titles("carol"), titles("admin")], "carol reads one line about it and not two").toEqual([[], ["Approval assigned to you: Agent"], ["Approval needed: Agent"]]);
    expect((await c.rows("email")).filter((row) => row.who === "carol").map(({ status }) => status)).toEqual(["skipped", "sent"]);
  });

  it("says that an approved text was held back, and changes the cards", async () => {
    await c.link(slack, w.bob); const request = await c.asked(); await c.fan(); await c.deliver(); const calls = c.slack.platform.calls();
    await w.decide(w.bob, request, "approve");
    for (const detail of ["approval_open", "approval_unknown"]) await c.raise({ kind: "approval.not_sent", taskId: request.taskId, subjectId: request.id, toMembershipId: w.bob.membershipId, detail });
    await c.fan(); expect((await c.inbox("approval.not_sent", request.id)).map(({ body }) => body)).toEqual(["“Refund order 1234”: Agent asked for something else first", "“Refund order 1234”: Agent's answer to your last message was lost"]);
    await c.deliver(); expect(c.slack.platform.calls() - calls, "one change and two lines").toBe(3);
    expect(c.sees("bob").map(({ text }) => text.split("\n")[0])).toEqual(["Approved", "Approved text was not sent: Agent", "Approved text was not sent: Agent"]);
  });

  it("tells people in Taskbay although their other messages cannot be prepared", async () => {
    await c.link(slack, w.bob); const request = await c.asked();
    const fanout = createNotificationFanout({ orm: w.orm, allowed: c.options.allowed, clock: c.clock }), wiring = Reflect.get(fanout, "work") as FanoutUnitOfWork, { run } = wiring;
    Reflect.set(fanout, "work", { run: (work: (ports: FanoutPorts) => Promise<unknown>) => run((ports) => work({ ...ports, channels: new Proxy(ports.channels!, { get: () => () => { throw new Error("no such column"); } }) })) });
    for (let attempt = 1; attempt <= 5; attempt++) { expect(await c.inbox("approval.requested", request.id)).toEqual([]); while (await fanout.runOne()) { /* What is due. */ } c.pass(MINUTE); }
    expect([who(await c.inbox("approval.requested", request.id)), await c.rows()]).toEqual([["admin", "bob", "carol"], []]);
    expect(await c.store.sql("select status, last_error from outbox_messages where payload_json->>'subjectId' = ?", [request.id])).toEqual([{ status: "processed", last_error: "People were told in Taskbay only: their other messages could not be prepared." }]);
  });

  it("says in a chat which agent it is, and what it is about only where that is allowed", async () => {
    await c.link(slack, w.bob); await c.share("never");
    const request = await c.asked("rm -rf /"); await c.fan(); await c.deliver();
    await c.raise({ kind: "approval.expiring", taskId: request.taskId, subjectId: request.id }); await c.fan(); await c.deliver();
    expect(c.sees("bob").map(({ text, buttons }) => [text.split("\n")[0], text.includes("rm -rf"), buttons])).toEqual([["Approval needed", false, ["open"]], ["Approval expiring soon: Agent", false, ["open"]]]);
  });

  it("tells people about a channel in our words, and never through the channel that is broken", async () => {
    const email = await c.open("email"); await c.link(slack, w.admin); await c.link(email, w.admin); await c.link(slack, w.bob);
    const problem = (code: string | null) => c.store.sql("update channels set problem = ? where id = ?", [code, slack.id]);
    const raise = async (kind: "channel.linked" | "channel.unreachable" | "channel.broken", subjectId: string, detail?: string) => { await c.raise({ kind, subjectId, detail, ...(kind === "channel.broken" ? {} : { toMembershipId: w.bob.membershipId }) }); await c.fan(webhook); };
    await raise("channel.linked", slack.id); await raise("channel.unreachable", slack.id, "person_gone"); await raise("channel.broken", slack.id, "login_refused"); await raise("channel.broken", email.id, "no_answer"); await raise("channel.broken", randomUUID(), "no_answer");
    const said = async (kind: Parameters<ChannelWorld["inbox"]>[0]) => (await c.inbox(kind)).slice(-2).map(({ who, title, link }) => [who, title, link]);
    expect(await said("channel.linked")).toEqual([["bob", "Your Slack account is linked", "/settings"]]);
    expect(await said("channel.unreachable")).toEqual([["bob", "Slack could not deliver to you", "/settings"]]);
    expect(await said("channel.broken")).toEqual([["admin", "Slack stopped working", "/admin/channels/slack"], ["admin", "The mail server does not answer", "/admin/channels/email"]]);
    expect((await c.rows()).map(({ who, about }) => [who, about])).toEqual([["bob", "channel.linked"], ["admin", "channel.broken"]]);
    expect((await c.rows("email")).map(({ about }) => about)).toEqual(["channel.broken"]);
    await problem("login_refused"); await c.deliver(); c.pass(MINUTE);
    expect([c.sees("bob").map(({ text }) => text), c.sees("admin")], "the mail server works again by now").toEqual([["Your Slack account is linked"], []]);
    await problem("login_refused"); await c.deliver("email");
    expect(c.mails("admin").map(({ text }) => text)).toEqual(["Slack stopped working\nhttps://taskbay.test/admin/channels/slack"]);
    await raise("channel.broken", slack.id, "login_refused"); await problem(null); c.pass(MINUTE);
    expect([await c.deliver("email"), c.mails("admin").length, (await c.rows("email")).at(-1)!.status], "it was repaired within the minute").toEqual([1, 1, "skipped"]);
    expect(await posted()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^channel/)]));
  });

  it("sends a test to the one link it names, whatever is wrong with it, and not to the webhook", async () => {
    const email = await c.open("email"), broken = await c.link(email, w.bob, { notify: "off" }), chat = await c.link(slack, w.bob);
    await c.store.sql("update channel_accounts set problem = 'address_refused' where id = ?", [broken]);
    const before = (await posted()).length, test = async (accountId?: string, to = w.bob) => { await c.raise({ kind: "test", toMembershipId: to.membershipId, ...(accountId ? { detail: accountId } : {}) }); await c.fan(webhook); };
    await test(broken); await test(broken, w.carol);
    expect([(await c.rows()).length, (await c.rows("email")).length, (await posted()).length], "nobody tests the link of somebody else").toEqual([0, 1, before]);
    expect(await c.deliver("email"), "without the minute").toBe(1);
    expect((await c.work(({ channels }) => channels.findAccount(w.org, broken)))!.problem, "it works again").toBeNull();
    await test(chat); await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ text: "Test notification", buttons: ["probe", "open"] }]);
    await test(); expect([(await c.rows()).length, (await posted()).length], "a test of everything").toEqual([2, before + 1]);
  });

  it("offers no button in a test where a press could not reach Taskbay", async () => {
    vi.stubEnv("A2A_AUTH_ORIGIN", "http://127.0.0.1:3000"); c = await channelWorld(w); slack = await c.open("slack");
    const press = async () => { await c.raise({ kind: "test", toMembershipId: w.bob.membershipId }); await c.fan(); await c.deliver(); return c.sees("bob").at(-1)!.buttons; };
    await c.link(slack, w.bob);
    expect(await press()).toEqual(["open"]);
    await c.store.sql("update channels set config_json = config_json || '{\"receive\":\"connection\"}'::jsonb");
    expect(await press()).toEqual(["probe", "open"]);
  });

  it("writes nothing about channels where the operator allows none", async () => {
    await everybody();
    const none = { webhook: true, slack: false, teams: false, emailHosts: [], testOrigin: null }, request = await c.asked();
    const fanout = createNotificationFanout({ orm: w.orm, allowed: none }); while (await fanout.runOne()) { /* All of them. */ }
    expect([who(await c.inbox("approval.requested", request.id)), await c.rows()]).toEqual([["admin", "bob", "carol"], []]);
  });

  it("does everything once when an event is handled again after a crash", async () => {
    await everybody(); await c.team(w.bob);
    const request = await c.asked(); await c.fan(webhook); await c.deliver();
    const count = async () => [(await c.store.sql("select 1 from notification_recipients")).length, (await c.rows()).length, (await posted()).length, (await c.store.sql("select 1 from outbox_messages where payload_json->>'kind' = 'approval.unanswered'")).length];
    const before = await count();
    await c.store.sql("update outbox_messages set status = 'pending', attempts = 0, available_at = now() - interval '1 minute' where topic = 'notification.event' and payload_json->>'subjectId' = ? and payload_json->>'kind' = 'approval.requested'", [request.id]);
    expect(await c.fan(webhook)).toBeGreaterThan(0);
    expect([await count(), await c.deliver()]).toEqual([before, 0]);
  });
});
