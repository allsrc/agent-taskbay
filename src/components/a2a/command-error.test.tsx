import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMMAND_ERROR_COPY, CommandError, canResend } from "./command-error";

const render = (props: Parameters<typeof CommandError>[0]) => renderToStaticMarkup(<CommandError {...props} />);
const hostile = "Remote said: <script>alert(1)</script> **bold** [link](https://evil.example)";

// The repository has no browser test environment, so these check what each kind renders.
describe("CommandError", () => {
  it.each(Object.entries(COMMAND_ERROR_COPY))("%s shows its own words, whatever the agent said", (kind, copy) => {
    const html = render({ failure: { kind, message: hostile } });
    expect(html).toContain(copy.text.replaceAll("'", "&#x27;"));
    expect(html).not.toContain("<script");
    expect(html).not.toContain("Remote said");
  });

  it("says to try again after a lost answer only when the server reads the task again, and otherwise what helps", () => {
    const lost = (details?: Record<string, unknown>) => render({ failure: { kind: "approval_unknown", message: hostile, details } });
    expect(lost({ readAgain: true })).toContain("Try again in a minute");
    for (const html of [lost({ readAgain: false }), lost()]) {
      expect(html).toContain("Start a new conversation, or ask someone else who can work with the agent to write here.");
      expect(html).not.toContain("minute");
    }
  });

  it("says when nobody is left who may answer, instead of sending the person to someone else", () => {
    const html = (request: Record<string, unknown>) => render({ failure: { kind: "approval_unanswered", message: hostile, details: { requests: [{ id: "a" }, { id: "b", ...request }] } } });
    expect(html({ nobodyLeft: true })).toContain("and nobody was left who may answer. Cancel the task and start a new conversation, or have an administrator give somebody else access to the agent.");
    expect(html({})).toContain("so someone else had to answer.");
    for (const details of [undefined, { requests: "none" }, { requests: [null] }]) expect(render({ failure: { kind: "approval_unanswered", message: "m", details } })).toContain("so someone else had to answer.");
  });

  it("covers every kind the API can return", () => {
    for (const kind of ["task_not_found", "task_not_cancelable", "push_not_supported", "unsupported_operation", "content_type_not_supported", "extended_card_not_configured",
      "extension_required", "version_not_supported", "invalid_request", "task_terminal", "uncertain", "whole_agent_required", "discovery_disabled", "listing_unsupported",
      "agent_unavailable", "agent_response_invalid", "task_not_found_on_agent", "unknown_agent", "approval_open", "approval_unanswered", "approval_unknown", "sender_not_permitted", "message_id_used", "idempotency_key_used"]) expect(COMMAND_ERROR_COPY[kind], kind).toBeDefined();
  });

  it("uses the message, as plain text, only when Taskbay has no words for the failure", () => {
    const html = render({ failure: { message: hostile } });
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<a ");
    expect(render({ failure: { kind: "something_new", message: "Plain failure." } })).toContain("Plain failure.");
    expect(render({ failure: { message: "" } })).toContain("The request could not be completed.");
  });

  it("truncates a long message", () => {
    const html = render({ failure: { message: "x".repeat(1000) } });
    expect(html).toContain("x".repeat(300) + "…");
    expect(html).not.toContain("x".repeat(301));
  });

  it("offers Start new task only for a finished task", () => {
    expect(render({ failure: { kind: "task_terminal", message: "m" }, onStartNew: () => undefined })).toContain("Start new task");
    expect(render({ failure: { kind: "uncertain", message: "m" }, onStartNew: () => undefined })).not.toContain("Start new task");
  });

  it("offers Try again where trying again can help", () => {
    expect(render({ failure: { kind: "unsupported_operation", message: "m" }, onRetry: () => undefined })).toContain("Try again");
    expect(render({ failure: { message: "network" }, onRetry: () => undefined })).toContain("Try again");
    for (const kind of ["task_not_found", "task_not_cancelable", "task_terminal"]) expect(render({ failure: { kind, message: "m" }, onRetry: () => undefined })).not.toContain("Try again");
  });

  it("leads to the approval that is in the way, when the server named one", () => {
    const details = { kind: "approval_open", hidden: 0, requests: [{ id: "a/1", title: hostile }] };
    const html = render({ failure: { kind: "approval_open", message: "m", details } });
    expect(html).toContain('href="/approvals/a%2F1"');
    expect(html).not.toContain("Remote said");
    expect(html).not.toContain("Try again");
    expect(render({ failure: { kind: "approval_unanswered", message: "m", details } })).toContain("Open approval");
    // Once the approval is out of the way, the message can be sent again.
    const again = render({ failure: { kind: "approval_open", message: "m", details }, onRetry: () => undefined });
    expect(again).toContain("Open approval");
    expect(again).toContain("Try again");
    // A message held after it was accepted says why, without naming the approval.
    expect(render({ failure: { kind: "approval_open", message: "m" } })).not.toContain("<a ");
    expect(render({ failure: { kind: "invalid_request", message: "m", details } })).not.toContain("<a ");
  });

  it("uses a danger tone for blocking problems and an info tone for finished states", () => {
    expect(COMMAND_ERROR_COPY.extension_required.tone).toBe("danger");
    expect(COMMAND_ERROR_COPY.task_terminal.tone).toBe("info");
    expect(COMMAND_ERROR_COPY.uncertain.tone).toBe("warning");
  });
});

describe("canResend", () => {
  it("offers a resend only when the agent certainly never got the message", () => {
    expect(canResend({ kind: "dispatch_failed" })).toBe(true);
    expect(canResend({ kind: "agent_unavailable" })).toBe(true);
    expect(canResend({ kind: "approval_open" })).toBe(true);
    expect(canResend({ kind: "sender_not_permitted" })).toBe(false);
    expect(canResend({ kind: "uncertain" })).toBe(false);
    expect(canResend({ kind: "invalid_request" })).toBe(false);
    expect(canResend({})).toBe(false);
  });
});
