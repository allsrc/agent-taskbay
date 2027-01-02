import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import type { ProposedAction } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";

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
  const FORM = "This form is not one that the agent sent in this task. Use the agent's own form, or propose a text.";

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
});
