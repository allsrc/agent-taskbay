import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { DecisionRequestView } from "@/shared/decision-types";
import { ChatApprovals } from "./chat-approvals";

const request = (id: string, change: Partial<DecisionRequestView> = {}) => ({ id, title: `Title ${id}`, summary: "", risk: "low", status: "pending",
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...change }) as DecisionRequestView;
const html = (requests: DecisionRequestView[]) => renderToStaticMarkup(<ChatApprovals requests={requests} onDecided={() => undefined} />);

it("shows the open requests it is given and nothing for closed or expired ones", () => {
  const shown = html([request("a"), request("b", { status: "rejected" }), request("c", { expiresAt: new Date(Date.now() - 1000).toISOString() })]);
  expect(shown).toContain("Title a"); expect(shown).not.toContain("Title b"); expect(shown).not.toContain("Title c");
  expect(html([request("b", { status: "approved" })])).toBe("");
});
