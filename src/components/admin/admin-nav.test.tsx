import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activeAdminLink, ADMIN_GROUPS } from "./admin-nav";

describe("Admin navigation", () => {
  it("groups one entry per job under the overview", () => {
    expect(ADMIN_GROUPS.map((group) => [group.label, group.links.map((link) => link.href)])).toEqual([
      [undefined, ["/admin"]],
      ["People and access", ["/admin/people", "/admin/teams", "/admin/access"]],
      ["Oversight", ["/admin/policies", "/admin/audit"]],
      ["Notifications", ["/admin/channels"]],
    ]);
  });
  it("lists only pages that exist", () => {
    for (const link of ADMIN_GROUPS.flatMap((group) => group.links)) expect(existsSync(`src/app${link.href}/page.tsx`), link.href).toBe(true);
  });
  it("marks the entry of the page, also on a page below it, and the overview only on its own address", () => {
    const active = (path: string) => activeAdminLink(path)?.label;
    expect(["/admin", "/admin/people", "/admin/channels/webhook", "/admin/peoples", "/admin/unknown"].map(active)).toEqual(["Overview", "People", "Channels", undefined, undefined]);
  });
});
