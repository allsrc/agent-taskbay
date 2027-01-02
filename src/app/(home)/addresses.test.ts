import { expect, it } from "vitest";
import { inboxHref } from "@/lib/inbox-view";
import nextConfig from "../../../next.config.mjs";

it("sends the addresses that only point at another screen there", async () => {
  expect(await nextConfig.redirects!()).toEqual([
    { source: "/", destination: "/inbox", permanent: false },
    { source: "/approvals", destination: "/inbox?kind=approval&view=needs-input", permanent: false },
    { source: "/inbox/approvals/:id", destination: "/approvals/:id", permanent: false },
  ]);
});
it("opens an approval at its one address, and a waiting task beside the Home list", () => {
  expect(inboxHref({ kind: "approval", id: "a" })).toBe("/approvals/a");
  expect(inboxHref({ kind: "task", id: "t" })).toBe("/inbox/tasks/t");
});
