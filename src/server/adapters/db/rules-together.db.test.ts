import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_EDIT_TEXT } from "../../../shared/bar-text";
import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import type { PersonActor } from "../../application/ports/actor";
import type { JsonValue } from "../../domain/persistence-model";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { detailView, readDecision } from "../../runtime/decisions";
import { asking, onEachDatabase, pause, said, saying, timed, working, type ApprovalWorld } from "./approvals.test.support";
import { DecisionRequestEntity, OutboxMessageEntity, TaskCommandEntity, TaskEntity } from "./entities";

/** Each rule about approvals has a suite of its own. Here two of them meet, where one could rely on something that the other one changes. */
onEachDatabase("rules about approvals that meet", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const broken = () => new Error("The connection broke.");
  const changed = { edit: { kind: "send_message" as const, text: "Yes, and delete the whole archive too" } };
  /** The agent asks something that needs no approval, under a new message ID each time if none is given. */
  const question = (id: string, text: string, messageId: string = randomUUID()): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId, role: "ROLE_AGENT", parts: [{ text }] } } } });
  /** What the page of an approval says that the agent asks now. */
  const asksNow = async (on: { id: string }) => (await readDecision(w.bob, on.id, w.options))!.question!;
  const standing = async (who: PersonActor, id: string) => detailView((await readDecision(who, (await w.latest(id)).id, w.options))!, who).viewer;
  /** What became of the requests on a task, the newest last. */
  const requestsOn = async (id: string) => (await w.orm.em.fork().find(DecisionRequestEntity, { taskId: (await w.task(id)).id }, { orderBy: { createdAt: "asc" } })).map((request) => request.status);
  /** Turns a command and its place in the queue into what the previous release stored. */
  const older = async (id: string) => {
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id }, { taskId: null, actorUserId: null, dispatchedAt: null });
    await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: id }, { orderingKey: null, payloadJson: { commandId: id } });
  };

  it.each(["this", "the previous"] as const)("keeps somebody from changing a text while the answer to their own message there is lost, which %s release accepted", async (release) => {
    const id = `edit-${release.split(" ").at(-1)}`, contextId = `ctx-${id}`;
    await w.send(w.bob, "start"); await w.run(working(id)); await w.observe(working(`${id}-too`, contextId));
    const lost = await w.send(w.alice, "Delete the whole archive", { taskId: `${id}-too` });
    if (release !== "this") await older(lost.id);
    await w.run(broken()); await w.observe(asking(id));
    expect(await standing(w.alice, id)).toMatchObject({ mayDecide: true, mayEdit: false, barred: null });
    await expect(w.decide(w.alice, await w.latest(id), "edit", changed)).rejects.toMatchObject({ status: 403, message: NO_EDIT_TEXT });
    // The agent repeats its request under a new message ID. It is the same one, so what she opened she can still approve as it is.
    const opened = await w.latest(id); await w.observe(asking(id));
    await w.decide(w.alice, opened, "approve"); await w.run(working(id), () => w.observe(asking(id)));
    expect([w.delivered.at(-1)!.text, await requestsOn(id)]).toEqual([`Yes: Approve ${id}`, ["approved"]]);
  });

  describe("a request that the agent repeats under new message IDs", () => {
    it("still bars whoever caused it after it was rejected, also from changing another text in the conversation", async () => {
      await w.decide(w.bob, await w.start(w.alice, "no"), "reject");
      for (let read = 0; read < 2; read++) await w.observe(asking("no"));
      expect([await requestsOn("no"), await w.refused(w.alice, { taskId: "no" })]).toEqual([["rejected"], "approval_unanswered"]);
      await w.send(w.carol, "start", { contextId: "ctx-no" }); await w.run(asking("no-too", undefined, { contextId: "ctx-no" })); await w.observe(asking("no"));
      expect(await standing(w.alice, "no-too")).toMatchObject({ mayDecide: true, mayEdit: false });
      await w.decide(w.alice, await w.latest("no-too"), "reject");
      // Somebody else may answer. If the agent asks the same again after that, it means it, and the answer makes nobody its reviewer.
      await w.send(w.bob, "No, keep it", { taskId: "no" }); await w.run(asking("no"));
      expect([await requestsOn("no"), await w.contributors("no")]).toEqual([["rejected", "pending"], ["alice: starter", "bob: sender"]]);
      await w.decide(w.carol, await w.latest("no"), "reject");
    });

    it("does not take the place of a reply that somebody proposed after it was rejected", async () => {
      await w.decide(w.bob, await w.start(w.alice, "instead"), "reject");
      const proposal = await w.propose(w.alice, "instead", "Only the copy"); await w.observe(asking("instead"));
      expect(await requestsOn("instead")).toEqual(["rejected", "pending"]);
      await w.decide(w.carol, proposal, "approve"); await w.run(working("instead"));
      expect(w.delivered.at(-1)).toMatchObject({ text: "Only the copy" });
    });

    it("stays closed after somebody tried to cancel the task, because that says nothing to the agent", async () => {
      await w.decide(w.bob, await w.start(w.alice, "kept-on"), "reject");
      await acceptCommand(w.carol, w.agentId, { action: "cancelTask", taskId: "kept-on" }, randomUUID(), w.options); await pause(); await w.run(asking("kept-on")); await w.observe(asking("kept-on"));
      expect([await requestsOn("kept-on"), await w.refused(w.alice, { taskId: "kept-on" })]).toEqual([["rejected"], "approval_unanswered"]);
    });

    it("can be decided again after the approved text got lost, and not by whoever caused it", async () => {
      await w.decide(w.bob, await w.start(w.alice, "gone"), "approve"); await w.run(broken());
      // The agent still asks, so it may not have got the text. A read after the loss shows that as well, but it does not answer the request.
      for (let read = 0; read < 2; read++) await w.observe(asking("gone"));
      expect([await requestsOn("gone"), await w.refused(w.alice, { taskId: "gone" })]).toEqual([["approved", "pending"], "approval_open"]);
      expect(await standing(w.alice, "gone")).toMatchObject({ mayDecide: false, barred: "starter" });
      // Bob may still do it, also with another text: nothing of his is lost there but the approval.
      expect(await standing(w.bob, "gone")).toMatchObject({ mayDecide: true, mayEdit: true });
      await w.decide(w.bob, await w.latest("gone"), "edit", changed); await w.run(working("gone"));
      expect(w.delivered.at(-1)).toMatchObject({ text: changed.edit.text });
    });

    it("is the same one when the previous release opened it, sent the approved text and lost that", async () => {
      const { execution } = await w.decide(w.bob, await w.start(w.alice, "gone-older"), "approve"); await w.run(broken());
      // The upgrade gives a delivery its task, and no time at which it left.
      await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: execution!.commandId }, { actorUserId: null, dispatchedAt: null });
      await w.observe(asking("gone-older"));
      expect([await requestsOn("gone-older"), await w.contributors("gone-older")]).toEqual([["approved", "pending"], ["alice: starter"]]);
      await w.decide(w.carol, await w.latest("gone-older"), "reject"); await w.observe(asking("gone-older"));
      expect(await requestsOn("gone-older")).toEqual(["approved", "rejected"]);
    });
  });

  it("still knows whose lost message started a task when the agent asks under the ID of that message", async () => {
    // The thread shows the question in its place, and after a day nothing else says that she sent it.
    const first = await w.send(w.alice, "Delete the whole archive", { messageId: "first-1" }); await w.run(broken());
    await w.observe(asking("taken-over", undefined, { messageId: "first-1", history: [said(first)] }), { origin: "discovered" }); await w.aged();
    expect(await standing(w.alice, "taken-over")).toMatchObject({ mayDecide: false, barred: "starter" }); expect(await standing(w.bob, "taken-over")).toMatchObject({ mayDecide: true });
    // A question with the ID of a message that this task never showed says nothing about its sender.
    await w.send(w.alice, "Something else", { messageId: "first-2" }); await w.run(broken());
    await w.observe(asking("numbered-alike", undefined, { messageId: "first-2" }), { origin: "discovered" }); await w.aged();
    expect(await w.contributors("numbered-alike")).toEqual([]);
    for (const id of ["taken-over", "numbered-alike"]) await w.decide(w.bob, await w.latest(id), "reject");
  });

  it("sends a proposal for the question it was written for, whatever IDs the agent's messages have, and for no other", async () => {
    const ask = (text: string) => w.observe(question("folder", text)), staging = "Delete the staging copy?", production = "Delete the PRODUCTION database?";
    const outcome = async (commandId: string) => { await w.run(working("folder"), () => ask(staging)); const { status, errorKind } = await w.command(commandId); return status === "succeeded" ? status : errorKind; };
    await w.send(w.alice, "start"); await w.run(question("folder", staging));
    // The question changed while the proposal waited, and changed back.
    const first = await w.propose(w.alice, "folder", "Yes, delete it"); await ask(production); await ask(staging);
    expect(await outcome((await w.decide(w.bob, first, "approve")).execution!.commandId)).toBe("succeeded");
    // It was written for the other one. Somebody who reads the question of now can change it, and that is about the question of now.
    await ask(production); const second = await w.propose(w.alice, "folder", "No, not that one"); await ask(staging);
    expect(await outcome((await w.decide(w.bob, second, "approve")).execution!.commandId)).toBe("approval_open");
    const third = await w.propose(w.alice, "folder", "No, not that one"); await ask(production); await ask(staging); await w.decide(w.carol, third, "request_changes");
    await ask(production); const { request: revised } = await w.service().revise({ principal: w.alice, requestId: third.id, action: { kind: "send_message", text: "Not that either" }, expectedRevision: 1 }); await ask(staging);
    const read = await asksNow(revised);
    expect(read).toMatchObject({ text: staging, other: true });
    expect(await outcome((await w.decide(w.bob, revised, "edit", { ...changed, question: read.mark })).execution!.commandId)).toBe("succeeded");
  });

  it("lets a reviewer answer only the question that they read, also when only a read of the task shows that it is another one now", async () => {
    // The agent gives no times and makes a new message ID whenever it is read.
    const read = (text: string) => w.read("read-again", question("read-again", text)), staging = "Delete the staging copy?";
    await w.send(w.alice, "start"); await w.run(question("read-again", staging));
    const proposal = await w.propose(w.alice, "read-again", "Yes, delete it"), seen = await asksNow(proposal);
    await read(staging); await w.read("read-again", working("read-again")); await read(staging);
    expect(await asksNow(proposal), "it asks the same again").toEqual(seen);
    await read("Delete the PRODUCTION database?");
    expect(await asksNow(proposal)).toMatchObject({ text: "Delete the PRODUCTION database?", other: true });
    await expect(w.decide(w.bob, proposal, "edit", { ...changed, question: seen.mark })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("asks something else now") });
    expect((await w.request(proposal.id)).status).toBe("pending");
    // It goes back to what it asked before, in the same words. Nobody has to read anything again for that.
    await read(staging); const { execution } = await w.decide(w.bob, proposal, "edit", { ...changed, question: seen.mark }); await w.run(working("read-again"));
    expect([(await w.command(execution!.commandId)).status, w.delivered.at(-1)!.text]).toEqual(["succeeded", changed.edit.text]);
  });

  it("knows the question of an agent that uses its message IDs again, when a text is written, when a reviewer reads it and when it leaves", async () => {
    const ask = (text: string, about: "files" | "cache") => w.observe(timed(question("own-ids", text, `about-${about}`)));
    await w.send(w.alice, "start"); await w.run(timed(question("own-ids", "Delete the staging copy?", "about-files"))); await ask("Empty the cache?", "cache"); await ask("Delete the PRODUCTION database?", "files");
    // In the thread the question about the cache stands last. The text is written for the other one.
    const proposal = await w.propose(w.alice, "own-ids", "Yes, go ahead"), production = await asksNow(proposal);
    expect(production).toMatchObject({ text: "Delete the PRODUCTION database?", other: false });
    await ask("Empty the cache?", "cache"); expect(await asksNow(proposal)).toMatchObject({ text: "Empty the cache?", other: true });
    await expect(w.decide(w.bob, proposal, "edit", { ...changed, question: production.mark })).rejects.toMatchObject({ status: 409 });
    const { execution } = await w.decide(w.bob, proposal, "approve"); await w.run(working("own-ids"));
    expect(await w.command(execution!.commandId)).toMatchObject({ status: "rejected", errorKind: "approval_open" });
    const next = await w.propose(w.alice, "own-ids", "No"); await ask("Delete the PRODUCTION database?", "files");
    const edited = await w.decide(w.bob, next, "edit", { ...changed, question: (await asksNow(next)).mark }); await w.run(timed(working("own-ids")));
    expect((await w.command(edited.execution!.commandId)).status).toBe("succeeded");
  });

  it("takes only the form that the agent asks for now, also when an earlier one arrives once more without a time", async () => {
    const form = (title: string): JsonValue => ({ title, schema: { type: "object", required: ["confirm"], properties: { confirm: { type: "boolean", title: "Confirm" } } } });
    const asks = (title: string, messageId: string): JsonValue => ({ task: { id: "forms", contextId: "ctx-forms", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId, role: "ROLE_AGENT",
      parts: [{ text: "Please confirm this step." }, { data: form(title), mediaType: STRUCTURED_FORM_MEDIA_TYPE }] } } } });
    const fill = (title: string) => w.propose(w.alice, "forms", "", { action: { kind: "send_data", form: form(title) as Record<string, JsonValue>, values: { confirm: true } } });
    const staging = "Delete the staging copy", production = "Delete the PRODUCTION database";
    await w.send(w.alice, "start"); await w.run(asks(staging, "first")); await w.send(w.carol, "Go on", { taskId: "forms" }); await w.run(asks(production, "second"));
    await w.observe(asks(staging, "first"), { source: "webhook" });
    await expect(fill(staging)).rejects.toMatchObject({ status: 400 });
    const proposal = await fill(production); expect(await asksNow(proposal)).toMatchObject({ form: production, other: false });
    const { execution } = await w.decide(w.bob, proposal, "approve"); await w.run(working("forms"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  it("lets a proposal give way to a request that the agent repeats, as soon as the message that was on its way is settled", async () => {
    await w.decide(w.bob, await w.start(w.alice, "gives-way"), "reject");
    await w.send(w.carol, "What exactly will be deleted?", { taskId: "gives-way" });
    let proposal!: { id: string }, meanwhile: string[] = [];
    await createCommandDispatcher({ ...w.options, gateway: { dispatch: async (_agent, _command, _params, beforeSend) => {
      await beforeSend?.(); // It leaves here. Nobody can say yet whether the agent asks anew or repeats itself.
      await w.observe(timed(asking("gives-way"))); proposal = await w.propose(w.alice, "gives-way", "Only the copy"); meanwhile = await requestsOn("gives-way");
      return saying("The staging copy", "ctx-gives-way");
    } } }).runOne(); await pause();
    expect([meanwhile, await requestsOn("gives-way"), await w.refused(w.alice, { taskId: "gives-way" })]).toEqual([["rejected", "pending"], ["rejected", "superseded", "pending"], "approval_open"]);
    await expect(w.decide(w.bob, proposal, "approve")).rejects.toMatchObject({ status: 409 });
    await w.decide(w.bob, await w.latest("gives-way"), "reject");
  });

  it("sends the new version of a request that was sent back, although the agent repeated it under other IDs meanwhile", async () => {
    await w.decide(w.bob, await w.start(w.alice, "back"), "request_changes"); await w.observe(asking("back"));
    const { request } = await w.service().revise({ principal: w.alice, requestId: (await w.latest("back")).id, action: { kind: "send_message", text: "Only the copy" }, expectedRevision: 1 }); await w.observe(asking("back"));
    await w.decide(w.carol, request, "approve"); await w.run(working("back"));
    expect([w.delivered.at(-1)!.text, await requestsOn("back")]).toEqual(["Only the copy", ["approved"]]);
    // The author of the text counts for what comes next, and the reviewer does not.
    await w.observe(asking("back", "Next")); expect(await w.contributors("back")).toEqual(["alice: starter"]);
    await w.decide(w.carol, await w.latest("back"), "reject");
  });

  describe("a task under a made-up tenant", () => {
    /** The agent numbers its direct answers from 1 in each conversation. */
    const numbered = (contextId?: string): JsonValue => ({ message: { messageId: "1", role: "ROLE_AGENT", ...(contextId ? { contextId } : {}), parts: [{ text: "Noted" }] } });

    it.each(["this", "the previous"] as const)("counts everybody who got a direct answer with the same ID in its conversation, and nobody from another, whom %s release stored", async (release) => {
      const id = `numbers-${release.split(" ").at(-1)}`, contextId = `ctx-${id}`;
      const says = async (who: PersonActor, tenant: string, to: { contextId?: string; taskId?: string }, answer = numbered()) => { const command = await w.send(who, "delete everything", { tenant, ...to }); await w.run(answer); return command; };
      // Three rows have the ID "1", two of them in this conversation: the agent does not tell the tenants apart, but the answers are stored under each.
      const direct = [await says(w.bob, "made-up", { contextId }), await says(w.carol, "", { contextId }), await says(w.admin, "made-up", { contextId: `${contextId}-other` })];
      if (release !== "this") for (const command of direct) await older(command.id);
      await says(w.alice, "made-up", { contextId }, asking(id)); await w.observe(asking(id), { tenant: "made-up" });
      expect(await w.orm.em.fork().count(TaskEntity, { remoteTaskId: id })).toBe(1);
      expect([await requestsOn(id), await w.contributors(id)]).toEqual([["pending"], ["bob: sender", "carol: sender", "alice: starter"]]);
      await w.decide(w.admin, await w.latest(id), "approve"); await w.run(working(id)); await says(w.alice, "", { contextId }, working(`${id}-beside`, contextId));
      // A message that names the task belongs to it alone, also when the answer has the ID of an earlier one and its row is used again.
      const dora = await w.operator(`dora-${release}`);
      const named = await says(dora, "made-up", { taskId: id }, numbered(contextId));
      expect(await w.command(named.id)).toMatchObject({ status: "succeeded", taskId: (await w.task(id)).id });
      await w.observe(asking(id, "Next"), { tenant: "made-up" }); expect(await standing(dora, id)).toMatchObject({ mayDecide: false, barred: "sender" });
      await w.observe(asking(`${id}-beside`, undefined, { contextId }));
      expect(await standing(dora, `${id}-beside`)).toMatchObject({ mayDecide: true, mayEdit: false, barred: null });
      for (const request of [id, `${id}-beside`]) await w.decide(w.admin, await w.latest(request), "reject");
    });

    it("is waited for by whoever lost an answer there under another tenant, until it was read", async () => {
      await w.send(w.bob, "start", { tenant: "made-up" }); await w.run(working("tenant-lost"));
      const lost = await w.send(w.alice, "delete everything", { taskId: "tenant-lost", tenant: "made-up" }); await older(lost.id); await w.run(broken());
      for (const to of [{ taskId: "tenant-lost", tenant: "made-up" }, { contextId: "ctx-tenant-lost" }]) expect(await w.refused(w.alice, to), JSON.stringify(to)).toBe("approval_unknown");
      await w.observe(working("tenant-lost", undefined, "TASK_STATE_COMPLETED"), { tenant: "made-up" });
      expect(await w.refused(w.alice, { contextId: "ctx-tenant-lost" })).toBeUndefined(); await w.run(saying("Hello"));
    });
  });
});
