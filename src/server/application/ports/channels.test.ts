import { describe, expect, it } from "vitest";
import type { CardView } from "../../domain/card-view";
import type { Decider } from "../services/channels/wiring";
import { IS_CHAT, type Surface } from "./actor";
import { InboundRefused, type ChannelAdapter } from "./channels";
import type { Principal } from "./identity";

// Never called: `npm run typecheck` fails when one of these starts to compile.
// @ts-expect-error A webhook reaches a program, not a person.
export const webhook: ChannelAdapter["kind"] = "webhook";
// @ts-expect-error The buttons need the text of the action.
export const card: CardView["decide"] = [];
// @ts-expect-error A new way in has to say whether it is a chat.
export const chats: Readonly<Record<Surface, boolean>> = { web: false, "ag-ui": false, slack: true };
export const decide = (service: Decider, principal: Principal) => service.decide({
  // @ts-expect-error Somebody without a way in cannot decide.
  principal, requestId: "", outcome: "approve", rationale: "", expectedRevision: 1, idempotencyKey: "" });

describe("the ways in", () => {
  it("treats chats as chats, and says nothing about why a request was refused", () => {
    expect(IS_CHAT).toEqual({ web: false, "ag-ui": false, slack: true, teams: true });
    expect(new InboundRefused(401)).toMatchObject({ status: 401, message: "Refused." });
  });
});
