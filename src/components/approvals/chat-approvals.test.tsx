import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BAR_TEXT } from "@/shared/bar-text";
import type { DecisionRequestView } from "@/shared/decision-types";
import { ChatApprovals } from "./chat-approvals";

const request = (id: string, change: Partial<DecisionRequestView> = {}) => ({ id, title: `Title ${id}`, summary: "", risk: "low", status: "pending",
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(), viewer: { mayDecide: true, mayReject: true, barred: null }, ...change }) as DecisionRequestView;
const html = (requests: DecisionRequestView[]) => renderToStaticMarkup(<ChatApprovals requests={requests} onDecided={() => undefined} />);

it("shows the open requests it is given and nothing for closed or expired ones", () => {
  const shown = html([request("a"), request("b", { status: "rejected" }), request("c", { expiresAt: new Date(Date.now() - 1000).toISOString() })]);
  expect(shown).toContain("Title a"); expect(shown).not.toContain("Title b"); expect(shown).not.toContain("Title c");
  expect(html([request("b", { status: "approved" })])).toBe("");
});
it("offers Approve to someone who may decide", () => {
  const shown = html([request("a")]);
  expect(shown).toContain("Needs your approval"); expect(shown).toContain("Approve…"); expect(shown).toContain('href="/approvals/a"');
});
it("names approvals that share a title by their task", () => {
  const shown = html([request("a", { title: "Delete it", taskTitle: "Clean up staging" }), request("b", { title: "Delete it", taskTitle: "Clean up preview" })]);
  const names = [...shown.matchAll(/role="group" aria-label="([^"]*)"/g)].map(([, name]) => name);
  expect(names).toEqual(["Approval: Delete it, for “Clean up staging”", "Approval: Delete it, for “Clean up preview”"]);
});
it("tells everyone else why, and never offers Approve", () => {
  for (const viewer of [{ mayDecide: false, mayEdit: false, mayReject: true, barred: "starter" as const }, { mayDecide: false, mayEdit: false, mayReject: false, barred: null }, undefined]) {
    const shown = html([request("a", { viewer })]);
    expect(shown).not.toContain("Approve…"); expect(shown).not.toContain("Needs your approval"); expect(shown).toContain("Open approval");
    expect(shown).toContain(viewer?.barred ? BAR_TEXT[viewer.barred] : "Someone else must decide it.");
  }
});
