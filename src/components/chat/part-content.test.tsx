import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BubblePart } from "@/components/chat/part-content";
import type { NormalizedPart } from "@/shared/parts";

const approvalPart = {
  kind: "data",
  mediaType: "application/vnd.agent-taskbay.approval-request+json",
  value: { title: "Delete the staging cluster", risk: "high", action: { kind: "send_message", text: "Yes" } },
} as unknown as NormalizedPart;

describe("chat bubble parts", () => {
  it("says in words what an agent's approval request asks, and keeps the exact payload behind a disclosure", () => {
    const html = renderToStaticMarkup(<BubblePart part={approvalPart} />);
    expect(html).toContain('data-testid="approval-request-part"');
    expect(html).toContain("Asked for approval:");
    expect(html).toContain("Delete the staging cluster");
    expect(html).toContain("high risk");
    expect(html).toContain("<details");
    expect(html).toContain("Show the request as sent");
  });

  it("falls back to a neutral title when the request has none", () => {
    const html = renderToStaticMarkup(<BubblePart part={{ ...approvalPart, value: {} } as NormalizedPart} />);
    expect(html).toContain("an action");
    expect(html).not.toContain("risk");
  });

  it("leaves other data parts to the full renderer", () => {
    const html = renderToStaticMarkup(<BubblePart part={{ kind: "data", mediaType: "application/json", value: { a: 1 } } as unknown as NormalizedPart} />);
    expect(html).not.toContain("Asked for approval");
  });
});
