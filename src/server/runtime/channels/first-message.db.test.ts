import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { onEachDatabase, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import type { PersonActor } from "../../application/ports/actor";
import { peopleService } from "../access-administration";
import { ALLOWED, channelEnvironment, channelWorld, MINUTE, type ChannelWorld } from "./channels.test.support";
import { channelInbox } from "./inbox";
import { ChannelList } from "./list";
import { createMyChannels } from "./my-channels";

/** From a typed address to a decision in the chat, with the loops that run in a worker. */
onEachDatabase("somebody links an account and gets their first messages", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { channelEnvironment(); vi.restoreAllMocks(); vi.spyOn(console, "warn").mockImplementation(() => undefined); await w.tidy(); c = await channelWorld(w); await c.store.sql("delete from security_rate_buckets"); await c.open("slack"); });

  const mine = () => createMyChannels({ orm: w.orm, allowed: ALLOWED, clock: c.clock });
  const view = async (who: PersonActor, at = 0) => (await mine().read(who)).channels[at]!;
  const codes = (name: string) => c.sees(name).flatMap(({ text }) => /Code (\d{4} \d{4}) /.exec(text)?.[1] ?? []);
  const linked = async (who: PersonActor) => { const { accountId } = await mine().startLink(who, "slack", who.displayName); await c.deliver(); await mine().confirm(who, accountId, codes(who.displayName).at(-1)!); return accountId; };
  /** What a press brings: saved by the web process, acted on by a worker. */
  const press = async (name: string, button: "approve" | "reject") => {
    const inbox = channelInbox({ orm: w.orm, allowed: ALLOWED, adapters: c.options.adapters, channels: new ChannelList(() => c.work(({ channels }) => channels.all())) }), { id } = (await c.work(({ channels }) => channels.find(w.org, "slack")))!;
    const answer = await inbox.receive(id, c.slack.platform.press(c.sees(name).at(-1)!.ref, button));
    while (await inbox.runOne(c.still)) { /* Until nothing waits. */ }
    return answer.status;
  };

  it("sends the code, says that the account is linked, and then brings a card that decides", async () => {
    const accountId = await linked(w.bob);
    await c.fan(); await c.deliver();
    expect(c.sees("bob").map(({ text }) => text.split("\n")[0])).toEqual(["Link code from Agent Taskbay", "Your Slack account is linked"]);
    expect(await c.inbox("channel.linked")).toMatchObject([{ who: "bob", link: "/settings" }]);

    await mine().test(w.bob, accountId); await c.fan(); await c.deliver();
    expect(c.sees("bob").at(-1)).toMatchObject({ text: expect.stringContaining("Test notification"), buttons: ["probe", "open"] });
    expect(c.sees("carol"), "nobody else is linked").toEqual([]);

    const request = await c.asked(); await c.fan(); await c.deliver();
    expect(c.sees("bob").at(-1)).toMatchObject({ text: expect.stringContaining("Refund order 1234"), buttons: ["approve", "reject", "open"] });
    expect([await press("bob", "approve"), (await w.request(request.id)).status]).toEqual([200, "approved"]);
    await c.fan(); await c.deliver();
    expect(c.sees("bob").at(-1)).toMatchObject({ text: expect.stringMatching(/^Approved\n/), buttons: ["open"] });
  });

  it("takes text and buttons from the cards of somebody who is deactivated or unlinked, and no press of theirs counts", async () => {
    const carols = await linked(w.carol); await linked(w.bob);
    const request = await c.asked(); await c.fan(); await c.deliver();
    for (const name of ["bob", "carol"]) expect(c.sees(name).at(-1), name).toMatchObject({ buttons: ["approve", "reject", "open"] });
    await peopleService({ orm: w.orm }).deactivate(w.admin, w.org, w.bob.membershipId);
    await mine().unlink(w.admin, carols);
    // Pressed before a worker has changed the card.
    expect([await press("bob", "approve"), await press("carol", "approve"), (await w.request(request.id)).status]).toEqual([200, 200, "pending"]);
    await c.deliver();
    for (const name of ["bob", "carol"]) expect(c.sees(name).at(-1), name).toMatchObject({ buttons: ["open"], text: expect.not.stringMatching(/Refund|Agent\n/) });
  });

  it("shows on the page whatever keeps a code from arriving", async () => {
    await mine().startLink(w.bob, "slack", "bbo"); await c.deliver();
    expect(await view(w.bob)).toMatchObject({ state: "problem", problem: "nobody_found", pendingLabel: "bbo" });
    await mine().startLink(w.bob, "slack", "bob"); c.slack.platform.fail("message-refused"); await c.deliver();
    expect(await view(w.bob), "a question that the platform does not like").toMatchObject({ state: "problem", problem: "person_gone" });
    await mine().startLink(w.bob, "slack", "bob"); c.slack.platform.fail("login-refused"); await c.deliver();
    expect(await view(w.bob), "the whole channel stopped").toMatchObject({ state: "finding", working: false });
    c.pass(20 * MINUTE);
    expect(await view(w.bob)).toMatchObject({ state: "problem", problem: "gave_up" });
    expect(codes("bob")).toEqual([]);
  });

  it("sends the same code twice when the first answer was lost, and either message links", async () => {
    const { accountId } = await mine().startLink(w.bob, "slack", "bob");
    // The account is found, and then the answer to the message is lost.
    const { notify } = c.slack.adapter; let calls = 0;
    vi.spyOn(c.slack.adapter, "notify").mockImplementation((...call) => { if (!calls++) c.slack.platform.fail("accepted-then-lost"); return notify(...call); });
    await c.deliver();
    expect(await view(w.bob), "it may have arrived, so the page asks for it").toMatchObject({ state: "code_sent" });
    await c.health.runOne(c.still); c.pass(MINUTE); await c.health.runOne(c.still); await c.deliver();
    const [first, second] = codes("bob");
    expect([codes("bob").length, second]).toEqual([2, first]);
    await mine().confirm(w.bob, accountId, first!);
    expect(await view(w.bob)).toMatchObject({ state: "linked" });
  });

  it("does the same for an address, whose mail has no button and no name of a task", async () => {
    await c.open("email");
    const { accountId } = await mine().startLink(w.bob, "email", "bob@example.com"); await c.deliver("email");
    const [mail] = c.mails("bob");
    expect(mail!.text).toMatch(/^Code \d{4} \d{4} links this address to bob in Agent Taskbay at taskbay\.test\. If you did not ask for this, ignore it\./);
    await mine().confirm(w.bob, accountId, /Code (\d{4} \d{4}) /.exec(mail!.text)![1]!);
    await c.fan(); await c.asked(); await c.fan(); c.pass(2 * MINUTE); await c.deliver("email");
    const last = c.mails("bob").map(({ text }) => text).join("\n");
    expect(last).toContain("Your email address is linked"); expect(last).toContain("Approval needed"); expect(last).not.toContain("Refund");
  });
});
