import { describe, expect, it } from "vitest";
import type * as browser from "../../../shared/channel-types";
import type { CardView } from "../../domain/card-view";
import type * as domain from "../../domain/channel-model";
import type { Told } from "../services/channels/plan-deliveries";
import type { Decider } from "../services/channels/wiring";
import { IS_CHAT } from "./actor";
import { InboundRefused, type ChannelAdapter, type ChatAdapter } from "./channels";
import type { Principal } from "./identity";

// Never called: `npm run typecheck` fails when one of these starts to compile.
// @ts-expect-error A webhook reaches a program, not a person.
export const webhook: ChannelAdapter["kind"] = "webhook";
// @ts-expect-error The buttons need the text of the action.
export const card: CardView["decide"] = [];
// @ts-expect-error A new way in has to say whether it is a chat.
export const chats: typeof IS_CHAT = { web: false, "ag-ui": false, slack: true };
export const decide = (service: Decider, principal: Principal) => service.decide({
  // @ts-expect-error Somebody without a way in cannot decide.
  principal, requestId: "", outcome: "approve", rationale: "", expectedRevision: 1, idempotencyKey: "" });

export const listener: Parameters<NonNullable<ChatAdapter["listen"]>>[1] = { up: async () => undefined,
  // @ts-expect-error An outbound connection has to know whether the press was saved before it acknowledges it.
  received: async () => undefined };
export const failed: Awaited<ReturnType<ChannelAdapter["check"]>> = { kind: "refused",
  // @ts-expect-error The browser has a sentence for our own codes only.
  code: "invalid_blocks" };

/** What the fan-out always knows, also when nobody is told in the app, and the link of a test. */
export const told: Pick<Told, "organizationId" | "notification" | "accountId"> = { organizationId: "o", notification: null, accountId: "the link" };

type Same<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
/** The browser repeats these names, because nothing shared imports from the server. */
export const sameNames: [Same<browser.ChannelKind, domain.ChannelKind>, Same<browser.ChannelState, domain.ChannelState>, Same<browser.NotifyChoice, domain.NotifyChoice>, Same<browser.ShareAction, domain.ShareAction>,
  Same<browser.QuietHours, domain.QuietHours>, Same<browser.ProblemCode, domain.ProblemCode>] = [true, true, true, true, true, true];

describe("the ways in", () => {
  it("treats chats as chats, and says nothing about why a request was refused", () => {
    expect(IS_CHAT).toEqual({ web: false, "ag-ui": false, slack: true, teams: true });
    expect(new InboundRefused(401)).toMatchObject({ status: 401, message: "Refused." });
  });
});
