import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { OTHER_FORM_TEXT } from "../../../shared/bar-text";
import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import type { ProposedAction } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { detailView, readDecision } from "../../runtime/decisions";
import { withTaskQueries } from "../../runtime/task-persistence";
import { asking, onEachDatabase, timed, working, type ApprovalWorld } from "./approvals.test.support";

/** What the agent asks a person, in whatever parts. */
const asks = (id: string, messageId: string, ...parts: JsonValue[]): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId, role: "ROLE_AGENT", parts } } } });
const fillIn = (form: JsonValue): JsonValue => ({ data: form, mediaType: STRUCTURED_FORM_MEDIA_TYPE });
/** The same in words, with a form or without. */
const question = (id: string, text: string, form?: JsonValue, messageId = `${id}:${text}`) => asks(id, messageId, { text }, ...(form ? [fillIn(form)] : []));

onEachDatabase("a text or a form that a person proposes", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const deletes = (names: string[], title = "Delete"): Record<string, JsonValue> => ({ title: "Clean up", schema: { type: "object", required: ["scope"], properties: { scope: { type: "string", title, enum: ["nothing", "everything"], enumNames: names } } } });
  const filled = (form: Record<string, JsonValue>, scope = "everything"): ProposedAction => ({ kind: "send_data", form, values: { scope } });
  const FORM = "The agent does not ask to fill in this form now. Use the one in its newest question, or propose a text.";
  /** Two forms with the same field, so that only their names tell them apart. */
  const [COPY, DATABASE] = ["Delete the staging copy", "Delete the PRODUCTION database"].map((title) => ({ title, schema: { type: "object", properties: { confirm: { type: "boolean", title: "Confirm" } } } }));
  const confirmed = (form: Record<string, JsonValue>, confirm = true): ProposedAction => ({ kind: "send_data", form, values: { confirm } });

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

  it("takes no form that the agent sent in another task, or that a person sent", async () => {
    const form = deletes(["Nothing", "Everything"]), own = deletes(["Everything", "Nothing"]);
    await w.observe(question("here", "What shall I delete?", form));
    await w.observe(question("elsewhere", "Anything else?"));
    await w.observe({ task: { id: "elsewhere", contextId: "ctx-elsewhere", history: [{ messageId: "from-a-person", role: "ROLE_USER", parts: [fillIn(own)] }], status: { state: "TASK_STATE_WORKING" } } });
    expect((await w.propose(w.alice, "here", "", { action: filled(form) })).kind).toBe("send_data");
    for (const other of [form, own]) await expect(w.propose(w.alice, "elsewhere", "", { action: filled(other) })).rejects.toMatchObject({ status: 400, message: FORM });
  });

  it("takes only the form of the agent's newest question, which is the one that a task names, also where it uses a message ID again", async () => {
    const opens = async (form: Record<string, JsonValue>) => w.propose(w.alice, "steps", "", { action: confirmed(form) }).then(() => 201, ({ status, message }: { status: number; message: string }) => { expect(message).toBe(FORM); return status; });
    const named = async () => withTaskQueries(w.alice, async (queries, organizationId) => { const { promptId, messages } = (await queries.detail(organizationId, (await w.task("steps")).id))!;
      return { promptId, last: messages.at(-1)!.id }; }, w.orm, w.store);
    const SAY = "Please confirm this step.";
    await w.observe(timed(question("steps", SAY, COPY, "first")));
    expect([await opens(DATABASE), await opens(COPY)]).toEqual([400, 201]);
    await w.observe(timed(question("steps", SAY, DATABASE, "second")));
    expect([await opens(COPY), await opens(DATABASE)], "the same words with another form").toEqual([400, 201]);
    expect(await named()).toEqual({ promptId: "second", last: "second" });
    await w.observe(timed(question("steps", SAY, COPY, "first")));
    expect([await opens(DATABASE), await opens(COPY)], "the first ID again").toEqual([400, 201]);
    expect(await named()).toEqual({ promptId: "first", last: "second" });
    await w.observe(timed(question("steps", SAY, undefined, "third")));
    expect([await opens(COPY), await opens(DATABASE)], "a question without a form").toEqual([400, 400]);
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

  it("never makes the values for one form the answer to another", async () => {
    const SAY = "Please confirm this step.";
    await w.observe(question("swapped", SAY, COPY, "q1"));
    const request = await w.propose(w.alice, "swapped", "", { action: confirmed(COPY) });
    expect(await shown(request)).toEqual({ mark: expect.any(String), waiting: true, text: SAY, form: COPY.title, other: false });
    await w.observe(question("swapped", SAY, DATABASE, "q2"));
    const now = await shown(request);
    expect(now).toEqual({ mark: expect.any(String), waiting: true, text: SAY, form: DATABASE.title, other: true, otherForm: true });
    const refusal = { status: 409, message: OTHER_FORM_TEXT };
    for (const seen of [{ question: now!.mark }, {}]) await expect(w.decide(w.bob, request, "edit", { edit: confirmed(COPY, false), ...seen })).rejects.toMatchObject(refusal);
    // A new version counts as written for the question of now, so it would be sent as its answer.
    await expect(w.service().revise({ principal: w.carol, requestId: request.id, action: confirmed(COPY, false), expectedRevision: 1 })).rejects.toMatchObject(refusal);
    expect((await readDecision(w.bob, request.id, w.options))!.revisions, "nothing is stored").toHaveLength(1);
    expect(await outcome("swapped", await w.decide(w.bob, request, "approve")), "as it is, it is held as before").toBe("approval_open");
  });

  it("can be changed to answer another question with the same form", async () => {
    await w.observe(question("same-form", "For region 1?", COPY));
    const request = await w.propose(w.alice, "same-form", "", { action: confirmed(COPY) });
    await w.observe(question("same-form", "For region 2?", COPY));
    const { mark, ...now } = (await shown(request))!;
    expect(now).toEqual({ waiting: true, text: "For region 2?", form: COPY.title, other: true });
    expect(await outcome("same-form", await w.decide(w.bob, request, "edit", { edit: confirmed(COPY, false), question: mark }))).toBe("succeeded");
    expect(w.delivered.at(-1)).toMatchObject({ parts: [{ data: { confirm: false } }] });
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
    expect(second).toEqual({ mark: expect.any(String), waiting: true, text: PRODUCTION, form: "Clean up", other: true });
    expect(second!.mark).not.toBe(first!.mark);
    await w.observe(question("shown", " ", deletes(["Nothing", "Everything"])));
    expect(await shown(request), "a form without a word about it").toMatchObject({ waiting: true, text: null, form: "Clean up" });
    await w.observe(working("shown", undefined, "TASK_STATE_WORKING"));
    expect(await shown(request)).toMatchObject({ waiting: false, text: null, other: false });
    await w.decide(w.bob, request, "reject");
    expect(await shown(request), "nobody decides about it any more").toBeUndefined();
    await w.observe(asking("shown", "Something else"));
    expect(await shown(await w.latest("shown")), "a request of the agent is its question").toBeUndefined();
  });

  it("tells the reviewer when the question has more than its words, and notices when only that changes", async () => {
    const SAY = { text: "Delete this database and its backups?" }, names = (database: string): JsonValue => ({ data: { database } }), file: JsonValue = { url: "https://files.test/report.pdf", filename: "report.pdf", mediaType: "application/pdf" };
    await w.observe(asks("more", "q1", SAY, names("staging")));
    const request = await w.propose(w.alice, "more", "Yes, delete it"), first = await shown(request);
    expect(first).toEqual({ mark: expect.any(String), waiting: true, text: SAY.text, more: true, other: false });
    await w.observe(asks("more", "q2", SAY, names("PRODUCTION")));
    const second = await shown(request);
    expect(second).toEqual({ ...first, mark: expect.any(String), other: true });
    expect(second!.mark).not.toBe(first!.mark);
    for (const [id, parts, said] of [
      ["q3", [file], { text: null, more: true }],
      ["q4", [SAY, fillIn(COPY), file], { text: SAY.text, form: COPY.title, more: true }],
      ["q5", [SAY, fillIn({ title: "Not a form that Taskbay can show" })], { text: SAY.text, more: true }],
    ] as Array<[string, JsonValue[], object]>) {
      await w.observe(asks("more", id, ...parts));
      expect(await shown(request), id).toEqual({ mark: expect.any(String), waiting: true, other: true, ...said });
    }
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
