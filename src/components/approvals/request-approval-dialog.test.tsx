// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewerOption } from "@/shared/decision-types";
import { STRUCTURED_FORM_EXTENSION_URI, STRUCTURED_FORM_MEDIA_TYPE } from "@/shared/structured-form";
import { RequestApprovalDialog } from "./request-approval-dialog";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement, root: Root, reviewers: ReviewerOption[], reads: string[], task: object | undefined;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container); reads = []; task = undefined;
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { reads.push(url); return Response.json(url.startsWith("/api/reviewers") ? { reviewers } : url.startsWith("/api/agents") ? { agents: [{ id: "a", card: { capabilities: { extensions: [{ uri: STRUCTURED_FORM_EXTENSION_URI }] } } }] } : { task }); }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const person = (displayName: string, barred: ReviewerOption["barred"]): ReviewerOption => ({ membershipId: displayName, displayName, role: "operator", self: barred === "requester", barred });
const submit = () => [...document.querySelectorAll<HTMLButtonElement>("button[type=submit]")].at(-1)!;
const fill = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const open = async (people: ReviewerOption[]) => {
  reviewers = people;
  await act(async () => root.render(<RequestApprovalDialog taskId="t" open onOpenChange={() => undefined} />));
  await fill(document.querySelector<HTMLInputElement>("#ra-title")!, "Delete it");
  await fill(document.querySelector<HTMLTextAreaElement>("#ra-text")!, "Yes, delete it");
};

it("does not open an approval that nobody could ever give, because it would hold the conversation", async () => {
  await open([person("Ada", "requester"), person("Bob", "sender")]);
  expect(document.body.textContent).toContain("Nobody is left who may approve it");
  expect(document.body.textContent).toContain("Cancel the task and start a new conversation");
  expect(document.body.textContent).not.toContain("Someone else must decide it");
  expect(submit().disabled).toBe(true);
  expect(reads, "about the proposal, not about a request that is open already").toContain("/api/reviewers?taskId=t&for=proposal");
});
it("opens one as soon as one person may give it, or while the people are not known", async () => {
  await open([person("Ada", "requester"), person("Bob", "sender"), person("Cy", null)]);
  expect(submit().disabled).toBe(false);
  await act(async () => root.unmount()); root = createRoot(container);
  await open([]);
  expect(submit().disabled).toBe(false);
  expect(document.body.textContent).not.toContain("Nobody is left");
});
it("offers the form of the agent's newest question, which need not stand last, and no other", async () => {
  const asked = (id: string, title?: string) => ({ id, role: "agent", fromStatus: true, parts: [title ? { kind: "data", mediaType: STRUCTURED_FORM_MEDIA_TYPE, value: { title, schema: { type: "object", properties: { confirm: { type: "boolean" } } } } } : { kind: "text", mediaType: "text/plain", value: "Which one?" }] });
  for (const [promptId, messages, offered] of [
    ["first", [asked("first", "Delete the staging copy"), asked("second", "Delete the PRODUCTION database")], "Fill in the agent's form: Delete the staging copy"],
    ["second", [asked("first", "Delete the staging copy"), asked("second")], undefined],
  ] as const) {
    task = { agentId: "a", promptId, messages };
    await open([]);
    expect(document.querySelector("#ra-kind option[value=form]")?.textContent?.replace(/[\u2068\u2069]/g, "")).toBe(offered);
    await act(async () => root.unmount()); root = createRoot(container);
  }
});
