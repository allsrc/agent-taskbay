import { describe, expect, it } from "vitest";
import { NAV, parentOf } from "@/components/app-shell";
import { activeNavItem, phoneTabs } from "@/lib/navigation";

/** The label of the highlighted phone tab. */
const tab = (path: string, nav = NAV) => {
  const { active } = phoneTabs(nav, path);
  return active === "you" ? "You" : active?.short;
};
const label = (path: string) => activeNavItem(NAV, path)?.label;

describe("console navigation", () => {
  it("has four destinations, one per job, and keeps notifications and settings at the bottom", () => {
    expect(NAV.filter((item) => item.group === "primary").map((item) => item.label)).toEqual(["Home", "Work", "Agents", "Admin"]);
    expect(NAV.filter((item) => item.group === "account").map((item) => item.label)).toEqual(["Notifications", "Settings"]);
    expect(NAV.find((item) => item.label === "Admin")?.adminOnly).toBe(true);
  });

  it("highlights the destination a screen belongs to", () => {
    expect(label("/")).toBe("Home");
    expect(label("/inbox")).toBe("Home");
    expect(label("/inbox/approvals/abc")).toBe("Home");
    expect(label("/approvals/abc")).toBe("Home");
    expect(label("/tasks/abc")).toBe("Work");
    expect(label("/chat/c-xyz")).toBe("Work");
    expect(label("/flows")).toBe("Work");
    expect(label("/discover")).toBe("Work");
    expect(label("/audit")).toBe("Work");
    expect(label("/agents/abc")).toBe("Agents");
    expect(label("/admin/people")).toBe("Admin");
    expect(label("/notifications")).toBe("Notifications");
    expect(label("/chatter")).toBeUndefined();
  });

  it("highlights a phone tab on every screen", () => {
    expect(phoneTabs(NAV, "/").tabs.map((item) => item.short)).toEqual(["Home", "Work", "Agents"]);
    for (const path of ["/", "/inbox", "/inbox/tasks/abc", "/approvals/abc"]) expect(tab(path), path).toBe("Home");
    for (const path of ["/tasks/abc", "/chat", "/chat/c-xyz", "/flows", "/discover", "/audit"]) expect(tab(path), path).toBe("Work");
    expect(tab("/agents/abc")).toBe("Agents");
    for (const path of ["/admin", "/admin/audit", "/settings", "/notifications"]) expect(tab(path), path).toBe("You");
    expect(tab("/chatter")).toBeUndefined();
    // Someone who is not an administrator has no Admin entry to highlight.
    expect(tab("/admin", NAV.filter((item) => !item.adminOnly))).toBeUndefined();
  });

  it("sends the phone back button to the list a screen belongs to", () => {
    expect(parentOf("/inbox/approvals/abc")).toBe("/inbox");
    expect(parentOf("/approvals/abc")).toBe("/inbox");
    expect(parentOf("/chat/c-xyz")).toBe("/tasks");
    expect(parentOf("/chat")).toBe("/tasks");
    expect(parentOf("/discover")).toBe("/tasks");
    expect(parentOf("/audit")).toBe("/tasks");
    expect(parentOf("/tasks/abc")).toBe("/tasks");
    expect(parentOf("/agents/abc")).toBe("/agents");
    expect(parentOf("/admin/teams")).toBe("/admin");
    expect(parentOf("/tasks")).toBeNull();
    expect(parentOf("/inbox")).toBeNull();
  });
});
