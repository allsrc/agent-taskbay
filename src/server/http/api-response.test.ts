import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SdkExtendedCardGateway } from "../adapters/a2a/extended-card-gateway";
import { validateTargetUrl, resolveTarget } from "../adapters/outbound-http/url-safety";
import { validateCardUrl } from "../application/services/agent-catalog";
import { DiscoveryError } from "../application/ports/remote-tasks";
import { RateLimitError } from "../application/ports/rate-limit";
import { CommandError } from "../application/services/task-command";
import { assertNicknameFree, normalizeNickname } from "../domain/agent-label";
import type { AgentRecord } from "../domain/persistence-model";
import { ExplainedError } from "../domain/explained-error";
import { apiError, describeError, failureText } from "./api-response";
import { RequestValidationError } from "./request-guard";

const logged = () => vi.mocked(console.error).mock.calls.map((call) => call.join(" ")).join("\n");
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });
/** As the PostgreSQL driver throws it: with the query, its values, and the bad value in the text. */
const databaseError = () => Object.assign(new Error('invalid input syntax for type uuid: "a private note"'), { name: "InvalidFieldNameException", code: "22P02", query: "insert into notes", params: ["a private note"], detail: "a private note" });
const answer = async (error: unknown, status?: number) => { const response = apiError(error, status); return { status: response.status, headers: response.headers, ...(await response.json() as { error: Record<string, unknown> }) }; };

describe("an error without a known status", () => {
  it("becomes a fixed text and a 500, whatever it is and whatever the route answers for its own failures", async () => {
    for (const error of [databaseError(), new Error('relation "message_projections" does not exist'), new TypeError("x is not a function"), "a private note", undefined])
      expect(await answer(error, 400)).toMatchObject({ status: 500, error: { name: "Error", message: "Something went wrong on the server. Try again." } });
    // Nothing else of it is passed on either.
    expect((await answer(Object.assign(databaseError(), { kind: "k", details: { a: 1 } }))).error).toEqual({ name: "Error", message: "Something went wrong on the server. Try again." });
  });
  it("is named in the log with its causes and where it happened, but without stored text", async () => {
    await answer(new Error("Unknown catalog organization.", { cause: databaseError() }));
    expect(logged()).toMatch(/^\[agent-taskbay\] request failed: Error: Unknown catalog organization\., caused by InvalidFieldNameException\/22P02\n\s+at .*api-response\.test/);
    expect(logged()).not.toContain("private note");
    expect(describeError(new SyntaxError('Unexpected token, "a private note" is not valid JSON'))).toMatch(/^SyntaxError\n/);
    expect(describeError(Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" }))).toMatch(/^Error\/ECONNREFUSED\n/);
    expect(describeError("text")).toBe("string");
  });
});

describe("an error written for the person who asked", () => {
  it("keeps its text, status, kind and details", async () => {
    expect(await answer(new CommandError("Finished.", 409, "task_terminal", { a: 1 }), 400)).toMatchObject({ status: 409, error: { message: "Finished.", kind: "task_terminal", details: { a: 1 } } });
    expect(await answer(new DiscoveryError("Off.", 409, "discovery_disabled"))).toMatchObject({ status: 409, error: { name: "DiscoveryError", kind: "discovery_disabled" } });
    expect(await answer(new RequestValidationError("cardUrl is required."))).toMatchObject({ status: 400, error: { message: "cardUrl is required." } });
    const limited = await answer(new RateLimitError());
    expect([limited.status, limited.headers.get("Retry-After")]).toEqual([429, "60"]);
    // A limit knows how long it lasts. An error that does not say so means a minute.
    const waits = await Promise.all([new RateLimitError(2_400_500), new RateLimitError(12), new RateLimitError(0), new DiscoveryError("Slow down.", 429, "rate_limited")].map(async (error) => (await answer(error)).headers.get("Retry-After")));
    expect(waits).toEqual(["2401", "1", "1", "60"]);
    expect((await answer(new CommandError("Finished.", 409))).headers.get("Retry-After")).toBeNull();
    expect(logged()).toBe("");
  });
  it("without a status takes the route's, also when another bundle made it", async () => {
    expect(await answer(new ExplainedError("The agent did not answer within 10 seconds."))).toMatchObject({ status: 502, error: { message: "The agent did not answer within 10 seconds." } });
    expect(await answer(Object.assign(new Error("From another copy of the class."), { explained: true }), 400)).toMatchObject({ status: 400, error: { message: "From another copy of the class." } });
  });
  it("leaves its cause in the log", () => {
    expect(failureText(new ExplainedError("The agent answered, but its card could not be stored.", { cause: databaseError() }))).toBe("The agent answered, but its card could not be stored.");
    expect(logged()).toContain("InvalidFieldNameException/22P02"); expect(logged()).not.toContain("private note");
  });
  it("is what goes wrong when someone connects or names an agent", async () => {
    const told = async (work: () => unknown) => { try { await work(); } catch (error) { return failureText(error); } };
    expect(await told(() => validateCardUrl("nowhere"))).toBe("Enter a valid absolute agent URL.");
    expect(await told(() => validateCardUrl("ftp://agent.test/card"))).toBe("Agent Card URL must be http(s).");
    expect(await told(() => validateTargetUrl("https://user:secret@agent.test/"))).toContain("without credentials");
    expect(await told(() => resolveTarget("https://typo.test/card", (async () => { throw Object.assign(new Error("getaddrinfo ENOTFOUND typo.test"), { code: "ENOTFOUND" }); }) as never))).toBe("No address was found for typo.test.");
    expect(await told(() => new SdkExtendedCardGateway({ resolve: async () => { throw new Error("A secret."); } }).fetch({ id: "a", organizationId: "o", cardUrl: "https://agent.test/card" } as AgentRecord))).toBe("Extended Agent Card fetch failed.");
    expect(await told(() => normalizeNickname("x".repeat(101)))).toContain("at most 100 characters");
    expect(await told(() => assertNicknameFree([{ id: "a", enabled: true, nickname: "Ops" }], "b", "ops"))).toContain("already called");
    expect(logged()).toBe("");
  });
});
