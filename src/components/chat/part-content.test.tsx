import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BubblePart, answeredForm } from "@/components/chat/part-content";
import type { NormalizedPart } from "@/shared/parts";
import { STRUCTURED_FORM_MEDIA_TYPE } from "@/shared/structured-form";
import type { ThreadMessage } from "@/shared/task-types";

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
    expect(html).toContain("<bdi>high</bdi> risk");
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

describe("forms and controls in words", () => {
  const data = (value: unknown, mediaType = "application/json") => ({ id: "d", kind: "data", mediaType, value }) as NormalizedPart;
  const request = data({ title: "Deploy request", order: ["environment", "dryRun"], schema: { type: "object", properties: {
    dryRun: { type: "boolean", title: "Dry run" }, environment: { type: "string", title: "Environment", enum: ["stg"], enumNames: ["Staging"] } } } }, STRUCTURED_FORM_MEDIA_TYPE);
  const answer = data({ dryRun: false, environment: "stg" });
  const words = (html: string) => html.split("<details")[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const thread = [{ id: "a", role: "agent", parts: [request], timestamp: "" }, { id: "u", role: "user", parts: [answer], timestamp: "" }] as ThreadMessage[];

  it("says what a form asks for, with the request itself one click away", () => {
    const html = renderToStaticMarkup(<BubblePart part={request} />);
    expect(words(html)).toBe("Asked to fill in: Deploy request Environment, Dry run");
    expect(html).toContain("Show the request as sent");
  });
  it("shows an answer with the names, labels and order of its form", () => {
    const html = renderToStaticMarkup(<BubblePart part={answer} onUser form={answeredForm(thread, 1)} />);
    expect(words(html)).toBe("Filled in: Deploy request Environment Staging sent as stg Dry run No");
    expect(html).toContain("Show the answer as sent");
  });
  it("does not credit values to a form they do not fit", () => {
    const other = [thread[0], { ...thread[1], parts: [data({ month: 3 })] }];
    expect(answeredForm(other, 1)).toBeUndefined();
    expect(words(renderToStaticMarkup(<BubblePart part={other[1].parts[0]} onUser />))).toBe("Sent these values: month 3");
  });
  it("names the control a person used", () => {
    const pressed = data({ version: "v0.9", action: { name: "confirm_deploy", context: { reason: "Ready", env: ["staging", "test"] } } }, "application/a2ui+json");
    expect(words(renderToStaticMarkup(<BubblePart part={pressed} onUser />))).toBe("Used the agent&#x27;s controls: confirm_deploy reason Ready env staging, test");
  });
  it("leaves nested data to the full renderer", () => {
    expect(renderToStaticMarkup(<BubblePart part={data({ a: { b: 1 } })} onUser />)).not.toContain("part-in-words");
  });
});
