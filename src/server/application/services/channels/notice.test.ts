import { expect, it } from "vitest";
import { noticeOf } from "./notice";

const found = { id: "n", organizationId: "o", kind: "approval.expiring" as const, taskId: "t", subjectId: "r", actorUserId: null, title: "Approval expiring soon", body: "“Delete it” expires within 15 minutes", link: "/approvals/r", createdAt: new Date(0), stillUseful: true,
  agent: { name: "Billing", shareAction: "stated" as const }, approval: { risk: "unstated" as const, expiresAt: new Date("2027-01-02T12:34:56Z") }, about: "Delete it" };
const CHAT = { origin: "https://taskbay.test", chat: true, probe: false };

it("says in our words what it is, names the agent in the title and in a fact, and links to it", () => {
  expect(noticeOf("d", found, CHAT)).toEqual({ id: "d", title: "Approval expiring soon: Billing", detail: "Delete it", facts: [["Agent", "Billing"], ["Risk", "not stated"], ["Expires", "2027-01-02 12:34 UTC"]], url: "https://taskbay.test/approvals/r" });
  expect(noticeOf("d", { ...found, kind: "approval.decided" }, CHAT).facts, "nothing is to be decided any more").toEqual([["Agent", "Billing"]]);
  expect(noticeOf("d", { ...found, kind: "test", title: "Test notification", agent: null, approval: null, about: null, link: "/notifications" }, { ...CHAT, probe: true })).toEqual({ id: "d", title: "Test notification", detail: null, facts: [], url: "https://taskbay.test/notifications", probe: true });
});
it("holds the title back where the agent's switch is off, and from every mail, and never repeats the text of the inbox", () => {
  for (const notice of [noticeOf("d", { ...found, agent: { name: "Billing", shareAction: "never" } }, CHAT), noticeOf("d", found, { ...CHAT, chat: false })]) expect(JSON.stringify(notice)).not.toContain("Delete it");
});
it("keeps a name that runs the other way apart from our words, and shortens a long one in the same way in both places", () => {
  const notice = noticeOf("d", { ...found, agent: { name: "חיוב", shareAction: "stated" }, about: "a\u202Eb" }, CHAT);
  expect([notice.title, notice.facts[0]![1], notice.detail]).toEqual(["Approval expiring soon: \u2068חיוב\u2069", "\u2068חיוב\u2069", "a[U+202E]b"]);
  const long = noticeOf("d", { ...found, agent: { name: "x".repeat(200), shareAction: "stated" } }, CHAT);
  expect(long.facts[0]![1].length).toBe(60); expect(long.title.endsWith(long.facts[0]![1])).toBe(true);
});
