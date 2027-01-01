import { describe, expect, it } from "vitest";
import { problemText } from "./channel-problems";

describe("the sentence for a problem of a channel", () => {
  it("names the platform, and what an administrator can do", () => {
    expect([problemText("login_refused", { kind: "slack" }), problemText("login_refused", { kind: "teams" }), problemText("login_refused", { kind: "email" })])
      .toEqual(["Slack no longer accepts the token.", "Teams no longer accepts the client secret.", "The mail server no longer accepts the login."]);
    expect(problemText("other_workspace", { kind: "slack" })).toBe("This token belongs to another workspace. Turn the channel off and forget it to move there.");
    expect(problemText("too_large", { kind: "email" })).toBe("The message is too large for the mail server.");
  });
  it("speaks to a person about their own link, and about somebody else's", () => {
    expect([problemText("person_gone", { kind: "slack", own: "linked" }), problemText("person_gone", { kind: "slack" })]).toEqual(["Slack could not deliver the last message. The next one tries again.", "Slack cannot reach this account."]);
    expect([problemText("address_refused", { kind: "email", own: "linked" }), problemText("address_refused", { kind: "email" })]).toEqual(["The mail server refused this address. Choose “Send me a test” to try again.", "The mail server refused this address."]);
    for (const own of ["linked", "pending"] as const) expect(problemText("not_installed", { kind: "teams", own })).toBe("The app is not installed for you in Teams yet.");
    expect(problemText("not_installed", { kind: "teams" })).toBe("The app is not installed for this person in Teams yet.");
    expect([problemText("not_a_member", { kind: "slack" }), problemText("not_a_member", { kind: "teams" })]).toEqual(["Only members of this workspace can link.", "Only people of this organization can link."]);
  });
  it("tells somebody whose link still waits for its code what they can do now", () => {
    expect(problemText("address_refused", { kind: "email", own: "pending" })).toBe("The mail server refused this address. Check it and start again.");
    expect(problemText("person_gone", { kind: "slack", own: "pending" })).toBe("Slack cannot reach this account. Check the address or the name and start again.");
    expect(problemText("too_many_codes", { kind: "slack", own: "pending" })).toBe("Too many codes were sent to this account. Try again in an hour.");
  });
  it("names the domains that an address may have", () => {
    const text = (domains: string[]) => problemText("wrong_domain", { kind: "email", own: "pending", domains });
    expect([text(["example.com"]), text(["a.test", "b.test", "c.test"]), text([])]).toEqual(["Addresses must end in example.com.", "Addresses must end in a.test, b.test or c.test.", "This address is not in a domain that is allowed."]);
  });
  it("has words for brackets for a message that waits", () => {
    expect([problemText("quiet_hours", { kind: "slack" }), problemText("many_cards", { kind: "slack" })]).toEqual(["quiet hours", "this agent sent 20 in an hour"]);
  });
});
