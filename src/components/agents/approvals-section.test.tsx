// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentApprovalsView } from "@/shared/agent-approvals";
import { ApprovalsSection } from "./approvals-section";

vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TEAMS = [{ id: "fin", name: "Finance" }, { id: "ops", name: "Operations" }], LOW = "When the agent says the risk is low or medium";
const view = (extra: Partial<AgentApprovalsView> = {}): AgentApprovalsView => ({ kinds: ["slack"], shareAction: "never", skillOnly: false, why: "everyone", people: ["Ada", "Ben", "Cy", "Di"].map((name) => ({ name, channels: name === "Ada" ? ["slack"] : [] })), total: 4, outside: 1, others: 0,
  choice: { team: null, teams: TEAMS }, ...extra });

let container: HTMLDivElement, root: Root, stored: AgentApprovalsView | null, changes: unknown[], answer: () => Response;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  stored = view(); changes = []; answer = () => Response.json({});
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { if (init?.method !== "PATCH") return Response.json(stored); changes.push(JSON.parse(String(init.body))); return answer(); }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const show = async (next: AgentApprovalsView | null) => { stored = next; await act(async () => root.unmount()); root = createRoot(container); await act(async () => root.render(<ApprovalsSection agentId="a" />)); };
const button = (label: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label)!;
const press = (label: string) => act(async () => button(label).click());
const audience = () => container.querySelector("[data-testid=audience]")!.textContent;
/** It keeps the focus while it is off, so that somebody at the keyboard goes on from there. */
const off = () => button("Save").getAttribute("aria-disabled");
const radio = (label: string) => container.querySelector<HTMLElement>(`[role=radio][aria-label="${label}"]`)!;
const pick = (label: string) => act(async () => radio(label).click());
const checked = () => container.querySelector("[role=radio][aria-checked=true]")?.getAttribute("aria-label");
const choose = (value: string) => act(async () => {
  const select = container.querySelector("select")!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});

it("shows nothing where there is nothing to choose", async () => {
  await show(null);
  expect(container.textContent).toBe("");
});
it("lets an administrator choose a team, saves it only on Save, and says who is told then", async () => {
  await show(view());
  expect(audience()).toBe("Now this tells Ada, Ben and 2 others. 1 of them is reached in Slack.");
  expect([...container.querySelectorAll("details li")].map((person) => person.textContent)).toEqual(["Ada · Slack", "Ben · Taskbay only", "Cy · Taskbay only", "Di · Taskbay only"]);
  expect([...container.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Everyone who can review", "Finance", "Operations"]);
  expect(off()).toBe("true");
  await choose("fin");
  expect([changes, off(), audience()], "nothing about who was told before the choice").toEqual([[], "false", "Save to see whom this tells."]);
  stored = view({ why: "team", total: 1, people: [{ name: "Ben", channels: [] }], others: 3, choice: { team: { ...TEAMS[0], enabled: true }, teams: TEAMS } });
  await press("Save");
  expect(audience()).toBe("Now this tells Ben. Not reached outside Taskbay yet.");
  await choose(""); await press("Save");
  expect(changes).toEqual([{ approvalTeamId: "fin" }, { approvalTeamId: null }]);
});
it("says why a team was refused, and keeps the choice", async () => {
  await show(view());
  answer = () => Response.json({ error: { message: "This team is disabled. Enable it first." } }, { status: 409 });
  await choose("fin"); await press("Save");
  expect([container.querySelector("[role=alert]")!.textContent, container.querySelector("select")!.value]).toEqual(["This team is disabled. Enable it first.", "fin"]);
});
it("keeps a team that is disabled by now in the list, and says that it does nothing", async () => {
  await show(view({ choice: { team: { id: "old", name: "Old team", enabled: false }, teams: [] } }));
  expect(container.querySelector("select")!.selectedOptions[0].textContent).toBe("Old team (disabled)");
  expect(container.querySelector("[role=alert]")!.textContent).toBe("The team Old team is disabled. Everyone who can review is told instead.");
});
it("asks once before titles and actions leave Taskbay, and not when that ends", async () => {
  await show(view());
  await pick(LOW);
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("stays in your chat history");
  await press("Cancel");
  expect([changes, checked()]).toEqual([[], "Never"]);
  await pick(LOW);
  stored = view({ shareAction: "stated" });
  await press("Show them");
  expect(checked()).toBe(LOW);
  stored = view({ shareAction: "unstated" }); await pick("Also when the agent does not say");
  stored = view(); await pick("Never");
  expect(changes).toEqual(["stated", "unstated", "never"].map((shareAction) => ({ shareAction })));
  answer = () => Response.json({ error: { message: "This action is not permitted." } }, { status: 403 });
  await pick(LOW); await press("Show them");
  expect([checked(), container.querySelector("[role=alert]")!.textContent]).toEqual(["Never", "This action is not permitted."]);
});
it("offers no buttons in chats where only mail is allowed, and a way to a team where there is none yet", async () => {
  await show(view({ kinds: ["email"], choice: { team: null, teams: [] } }));
  expect([container.querySelector("[role=radiogroup]"), container.querySelector("select"), container.querySelector("a")?.getAttribute("href")]).toEqual([null, null, "/admin/teams"]);
});
it("tells an operator what applies, without a choice", async () => {
  await show(view({ why: "team", shareAction: "stated", skillOnly: true, choice: undefined }));
  expect(container.textContent).toContain("New approvals of this agent tell Ada, Ben and 2 others first. 1 of them is reached in Slack.");
  expect(container.textContent).toContain("They can also be decided in Slack");
  expect(container.textContent).toContain("People who can review one skill only are told about approvals for that skill too.");
  expect(container.querySelectorAll("select, button, [role=radio]")).toHaveLength(0);
});
