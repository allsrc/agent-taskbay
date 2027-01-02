import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import type { ProposedAction } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { detailView, readDecision } from "../../runtime/decisions";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";

/** What the agent asks a person, with a form or without. */
const question = (id: string, text: string, form?: JsonValue, messageId = `${id}:${text}`): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED",
  message: { messageId, role: "ROLE_AGENT", parts: [{ text }, ...(form ? [{ data: form, mediaType: STRUCTURED_FORM_MEDIA_TYPE }] : [])] } } } });

onEachDatabase("a text or a form that a person proposes", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const deletes = (names: string[], title = "Delete"): Record<string, JsonValue> => ({ title: "Clean up", schema: { type: "object", required: ["scope"], properties: { scope: { type: "string", title, enum: ["nothing", "everything"], enumNames: names } } } });
  const filled = (form: Record<string, JsonValue>, scope = "everything"): ProposedAction => ({ kind: "send_data", form, values: { scope } });
  const FORM = "The agent did not ask to fill in this form on this task. Use one that it asked for, or propose a text.";

  it("cannot bring names of its own for the values, so that a reviewer reads the opposite of what is sent", async () => {
    const form = deletes(["Nothing", "Everything"]), turned = deletes(["Everything", "Nothing"]);
    await w.send(w.alice, "start"); await w.run(question("forms", "What shall I delete?", form));
    for (const other of [turned, deletes(["Nothing", "Everything"], "Keep"), { ...form, title: "Something else" }])
      await expect(w.propose(w.alice, "forms", "", { action: filled(other) })).rejects.toMatchObject({ status: 400, message: FORM });
    // The order of the keys says nothing: a database does not keep it.
    const { schema, title } = form;
    const request = await w.propose(w.alice, "forms", "", { action: filled({ schema, title }) });
    await w.decide(w.bob, request, "approve"); await w.run(working("forms"));
    expect(w.delivered.at(-1)).toMatchObject({ parts: [{ data: { scope: "everything" } }] });
  });

  it("takes a form that the agent sent earlier in the same task, and none that it sent in another one or that a person sent", async () => {
    const form = deletes(["Nothing", "Everything"]), own = deletes(["Everything", "Nothing"]);
    await w.observe(question("earlier", "What shall I delete?", form)); await w.observe(question("earlier", "Anything else?"));
    await w.observe(question("elsewhere", "Anything else?"));
    await w.observe({ task: { id: "elsewhere", contextId: "ctx-elsewhere", history: [{ messageId: "from-a-person", role: "ROLE_USER", parts: [{ data: own, mediaType: STRUCTURED_FORM_MEDIA_TYPE }] }], status: { state: "TASK_STATE_WORKING" } } });
    expect((await w.propose(w.alice, "earlier", "", { action: filled(form) })).kind).toBe("send_data");
    for (const other of [form, own]) await expect(w.propose(w.alice, "elsewhere", "", { action: filled(other) })).rejects.toMatchObject({ status: 400, message: FORM });
  });

  it("keeps its form in every new version", async () => {
    const form = deletes(["Nothing", "Everything"]);
    await w.observe(question("versions", "What shall I delete?", form));
    const request = await w.propose(w.alice, "versions", "", { action: filled(form) });
    await w.decide(w.bob, request, "request_changes");
    const revise = (action: ProposedAction) => w.service().revise({ principal: w.alice, requestId: request.id, action, expectedRevision: 1 });
    await expect(revise(filled(deletes(["Everything", "Nothing"]), "nothing"))).rejects.toMatchObject({ status: 422, message: "A revision can change the values but not the form they answer." });
    expect((await revise(filled(form, "nothing"))).revision.number).toBe(2);
  });

  const STAGING = "Delete the staging copy?", PRODUCTION = "Delete the PRODUCTION database?";
  const text = (words: string): ProposedAction => ({ kind: "send_message", text: words });
  /** The question as the page of the approval shows it. */
  const shown = async (on: { id: string }) => detailView((await readDecision(w.bob, on.id, w.options))!, w.bob).question;
  const edit = async (on: { id: string }, mark?: string, key?: string) => w.decide(w.bob, on, "edit", { edit: text("Yes, delete it."), ...(mark ? { question: mark } : {}), ...(key ? { idempotencyKey: key } : {}) });
  /** What becomes of the approved text when the worker gets to it. */
  const outcome = async (id: string, { execution }: Awaited<ReturnType<typeof edit>>) => { await w.run(working(id)); const { status, errorKind } = await w.command(execution!.commandId); return errorKind ?? status; };

  it("shows the reviewer what the agent asks now, and whether the text was written for that", async () => {
    await w.observe(question("shown", STAGING));
    const request = await w.propose(w.alice, "shown", "Yes, delete it");
    const first = await shown(request);
    expect(first).toEqual({ mark: expect.any(String), waiting: true, text: STAGING, other: false });
    await w.observe(question("shown", STAGING, undefined, "asked-again"));
    expect(await shown(request), "the same words under another ID").toEqual(first);
    await w.observe(question("shown", PRODUCTION, deletes(["Nothing", "Everything"])));
    const second = await shown(request);
    expect(second).toEqual({ mark: expect.any(String), waiting: true, text: PRODUCTION, other: true });
    expect(second!.mark).not.toBe(first!.mark);
    await w.observe(question("shown", " ", deletes(["Nothing", "Everything"])));
    expect(await shown(request), "a form without a word about it").toMatchObject({ waiting: true, text: "Clean up" });
    await w.observe(working("shown", undefined, "TASK_STATE_WORKING"));
    expect(await shown(request)).toMatchObject({ waiting: false, text: null, other: false });
    await w.decide(w.bob, request, "reject");
    expect(await shown(request), "nobody decides about it any more").toBeUndefined();
    await w.observe(asking("shown", "Something else"));
    expect(await shown(await w.latest("shown")), "a request of the agent is its question").toBeUndefined();
  });

  it("does not become the answer to a question that came while the reviewer changed it", async () => {
    for (const [id, before] of [["behind", question("behind", STAGING)], ["behind-nothing", working("behind-nothing")]] as const) {
      await w.observe(before);
      const request = await w.propose(w.alice, id, "Yes, delete it"), { mark } = (await shown(request))!;
      await w.observe(question(id, PRODUCTION));
      await expect(edit(request, mark), id).rejects.toMatchObject({ status: 409, message: "The agent asks something else now than what you saw. Read its question, then decide again." });
      const { request: after, revisions, decisions } = (await readDecision(w.bob, request.id, w.options))!;
      expect([after.status, revisions.length, decisions.length], "nothing is stored").toEqual(["pending", 1, 0]);
      // Whoever has read the new question can answer it.
      expect(await outcome(id, await edit(request, (await shown(request))!.mark)), id).toBe("succeeded");
      expect(w.delivered.at(-1)).toMatchObject({ text: "Yes, delete it." });
    }
  });

  it("is held when the question changes after the reviewer changed the text, and the same decision is never made twice", async () => {
    await w.observe(question("after", STAGING));
    const request = await w.propose(w.alice, "after", "Yes, delete it"), { mark } = (await shown(request))!;
    const decided = await edit(request, mark, "one-key");
    await w.observe(question("after", PRODUCTION));
    expect(await edit(request, mark, "one-key")).toMatchObject({ replay: true, decision: { id: decided.decision.id } });
    expect(await outcome("after", decided)).toBe("approval_open");
  });

  it("counts for the question that its author saw when a client does not say what the reviewer saw", async () => {
    for (const [id, next, expected] of [["unsaid", PRODUCTION, "approval_open"], ["unsaid-same", STAGING, "succeeded"]] as const) {
      await w.observe(question(id, STAGING));
      const request = await w.propose(w.alice, id, "Yes, delete it");
      await w.observe(question(id, next));
      expect(await outcome(id, await edit(request)), id).toBe(expected);
    }
  });

  it("takes the question only with a changed text", async () => {
    await w.observe(question("only-edit", STAGING));
    const request = await w.propose(w.alice, "only-edit", "Yes, delete it");
    await expect(w.decide(w.bob, request, "approve", { question: (await shown(request))!.mark })).rejects.toMatchObject({ status: 400 });
  });
});
