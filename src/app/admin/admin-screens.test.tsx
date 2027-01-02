// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminDataProvider } from "@/components/admin/admin-data";
import type { SecurityView } from "@/lib/admin-access";
import { useAgentStore } from "@/store/agent-store";
import AgentAccessPage from "./access/page";
import AdminOverviewPage from "./page";
import PeoplePage from "./people/page";
import PoliciesPage from "./policies/page";
import TeamsPage from "./teams/page";

vi.mock("@/components/navigation/screen-title", () => ({ ScreenTitle: () => null }));
vi.mock("@/hooks/use-media-query", () => ({ useIsDesktop: () => true }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Element.prototype.scrollIntoView = vi.fn();

const base: SecurityView = {
  organizationId: "org", identity: { mode: "oidc", issuer: "https://idp.example.test", selfMembershipId: "ada" },
  memberships: [{ id: "ada", name: "Ada", role: "admin" }, { id: "bo", name: "Bo", role: "operator" }], inactiveMemberships: [{ id: "cy", name: "Cy", role: "viewer" }],
  teams: [{ id: "ops", name: "Ops", enabled: true }, { id: "old", name: "Old", enabled: false }],
  teamMembers: [{ id: "l1", teamId: "ops", membershipId: "cy" }],
  grants: [{ id: "g1", subjectType: "team", subjectId: "ops", agentId: "a1", skillId: null, permission: "read", enabled: true },
    { id: "g2", subjectType: "team", subjectId: "old", agentId: "a1", skillId: null, permission: "operate", enabled: true }],
  credentials: [], links: [],
};
let container: HTMLDivElement, root: Root, view: SecurityView;
let sent: unknown[];
let refusal: string | undefined, unreadable: boolean;

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  view = structuredClone(base); sent = []; refusal = undefined; unreadable = false;
  useAgentStore.setState({ agents: [{ id: "a1", cardUrl: "https://agent.test/card", source: "managed" }], status: "ready" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") {
      sent.push(JSON.parse(String(init.body)));
      return refusal ? Response.json({ error: { message: refusal } }, { status: 409 }) : Response.json({ updated: true });
    }
    if (unreadable && url === "/api/admin/security") return Response.json({ error: { message: "Something went wrong on the server. Try again." } }, { status: 500 });
    return Response.json(url === "/api/escalation-policies" ? { policies: [], people: {} } : view);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

const show = (page: React.ReactNode) => act(async () => root.render(<AdminDataProvider>{page}</AdminDataProvider>));
/** By visible text or accessible name. Dialogs open outside the container. */
const button = (name: string) => {
  const found = [...document.body.querySelectorAll("button")].filter((element) => (element.getAttribute("aria-label") ?? element.textContent)?.trim() === name).at(-1);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
};
const press = (name: string) => act(async () => button(name).click());
async function fill(selector: string, value: string) {
  const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
  const type = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const focusWindow = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const alert = () => container.querySelector("[role=alert]")?.textContent;
const listed = (label: string) => container.querySelector(`ul[aria-label="${label}"]`)?.textContent ?? "";

describe("Admin forms send what was filled in", () => {
  it("adds a person", async () => {
    await show(<PeoplePage />);
    await press("Add person");
    expect(container.querySelector("label[for=person-subject]")?.textContent).toBe("Subject");
    await fill("#person-name", "Dee"); await fill("#person-subject", "sub-dee"); await fill("#person-role", "operator");
    await press("Add person");
    expect(sent).toEqual([{ action: "provisionMember", subject: "sub-dee", displayName: "Dee", role: "operator" }]);
  });
  it("asks Entra administrators for the Object ID", async () => {
    view.identity.issuer = "https://login.microsoftonline.com/10000000-0000-4000-8000-000000000001/v2.0";
    await show(<PeoplePage />);
    await press("Add person");
    expect(container.querySelector("label[for=person-subject]")?.textContent).toBe("Object ID");
  });
  it("creates a team and adds a member", async () => {
    await show(<TeamsPage />);
    await fill("input[aria-label='Team name']", " Finance "); await press("Create team");
    await fill("select[aria-label='Add to Ops']", "bo"); await press("Add");
    expect(sent).toEqual([{ action: "createTeam", name: "Finance" }, { action: "addTeamMember", teamId: "ops", membershipId: "bo" }]);
  });
  it("grants access", async () => {
    await show(<AgentAccessPage />);
    await fill("#grant-subject", "membership:bo"); await fill("#grant-agent", "a1"); await fill("#grant-permission", "operate"); await press("Grant access");
    expect(sent).toEqual([{ action: "grant", subjectType: "membership", subjectId: "bo", agentId: "a1", skillId: null, permission: "operate" }]);
  });
  it("saves an escalation rule", async () => {
    await show(<PoliciesPage />);
    await fill("#escalation-target", "bo"); await press("Save rule");
    expect(sent).toEqual([{ agentId: null, targetMembershipId: "bo", enabled: true }]);
  });
});

describe("Accounts that people linked", () => {
  const links: SecurityView["links"] = [{ id: "s1", membershipId: "bo", channel: "slack", label: "Bo J." }, { id: "e1", membershipId: "bo", channel: "email", label: "bo@example.com" }];
  it("are listed for each person, and nothing stands there for somebody without one", async () => {
    view.links = links;
    await show(<PeoplePage />);
    const rows = [...container.querySelectorAll("ul[aria-label=People] > li")].map((row) => row.textContent);
    expect(rows[1]).toContain("LinkedSlack: Bo J.RemoveEmail: bo@example.comRemove"); expect(rows[0]).not.toContain("Linked");
  });
  it("can be removed by an administrator, once they said yes", async () => {
    view.links = links;
    await show(<PeoplePage />);
    const calls = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => url);
    await press("Remove the link of Bo to Slack");
    expect(document.body.textContent).toContain("They get nothing more there, and can link it again themselves."); expect(calls()).toEqual([]);
    vi.mocked(fetch).mockImplementationOnce(async () => { view.links = [links[1]!]; return Response.json({}); });
    await press("Remove");
    expect(calls()).toEqual(["/api/notifications/links/s1"]); expect(listed("People")).not.toContain("Slack");
    await press("Remove the link of Bo to Email");
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: { message: "This link does not exist any more. Start again." } }, { status: 404 }));
    await press("Remove");
    expect(alert()).toBe("This link does not exist any more. Start again.");
  });
  it("go with a person who is deactivated, and the question says so", async () => {
    view.links = links;
    await show(<PeoplePage />);
    await press("Deactivate Bo");
    expect(document.body.textContent).toContain("They are signed out now and can't sign in. Their linked accounts are removed. Their tasks and audit history stay.");
  });
});

describe("Admin shows what is really in effect", () => {
  it("lists the grants of a disabled team as paused, not as active", async () => {
    await show(<AgentAccessPage />);
    expect(listed("Active grants")).toContain("Team: Ops"); expect(listed("Active grants")).not.toContain("Team: Old");
    expect(listed("Paused grants")).toContain("Team: Old · The team is disabled");
  });
  it("counts a team's grants by the same rule", async () => {
    await show(<TeamsPage />);
    expect(container.textContent).toContain("1 person · 1 grant"); expect(listed("Disabled teams")).toContain("0 people · 1 paused grant");
    await act(async () => useAgentStore.setState({ agents: [] }));
    expect(container.textContent).toContain("1 person · 1 paused grant");
  });
  it("counts an agent as unreachable when its last check failed, not while the first one runs", async () => {
    const agent = (id: string, reachable: boolean | null) => ({ id, cardUrl: "https://agent.test/card", source: "managed" as const, reachable, checking: reachable === null });
    useAgentStore.setState({ agents: [agent("a1", null), agent("a2", false)] });
    await show(<AdminOverviewPage />);
    expect(container.textContent).toContain("1 unreachable");
  });
  it("lists disabled teams with a way back, and names deactivated members", async () => {
    await show(<TeamsPage />);
    expect(listed("Members of Ops")).toContain("Cy deactivated");
    expect(listed("Disabled teams")).toContain("Old");
    await press("Enable Old");
    expect(sent).toEqual([{ action: "enableTeam", teamId: "old" }]);
    expect(container.querySelector("[role=status]")?.textContent).toBe("Saved.");
  });
  it("takes access away only after a question", async () => {
    await show(<AgentAccessPage />);
    await press("Revoke https://agent.test/card from Team: Ops");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("“Team: Ops” loses read access now, unless another grant gives it.");
    expect(sent).toEqual([]);
    await press("Revoke");
    expect(sent).toEqual([{ action: "revokeGrant", grantId: "g1" }]);
  });
  it("removes someone from a team only after a question", async () => {
    await show(<TeamsPage />);
    await press("Remove Cy from Ops");
    expect(sent).toEqual([]);
    await press("Remove");
    expect(sent).toEqual([{ action: "removeTeamMember", teamId: "ops", membershipId: "cy" }]);
  });
  it("gives access to nobody that was not chosen", async () => {
    await show(<AgentAccessPage />);
    expect(container.querySelector<HTMLSelectElement>("#grant-subject")!.value).toBe("");
    expect(container.querySelector<HTMLSelectElement>("#grant-subject")!.required).toBe(true);
  });
  it("folds the grants of a person who has many", async () => {
    view.grants = Array.from({ length: 6 }, (_, index) => ({ id: `m${index}`, subjectType: "membership", subjectId: "bo", agentId: `agent-${index}`, skillId: null, permission: "read", enabled: true }));
    useAgentStore.setState({ agents: Array.from({ length: 6 }, (_, index) => ({ id: `agent-${index}`, cardUrl: `https://agent-${index}.test/card`, source: "managed" as const })) });
    await show(<PeoplePage />);
    const shown = () => (listed("People").match(/\(directly\)/g) ?? []).length;
    expect(shown()).toBe(4);
    await press("Show all 6 grants of Bo");
    expect(shown()).toBe(6);
  });
  it("changes a role only after a question, and shows why the server refused", async () => {
    refusal = "This is the last administrator who can sign in.";
    await show(<PeoplePage />);
    await fill("select[aria-label='Role of Bo']", "admin");
    expect(sent).toEqual([]);
    await press("Change role");
    expect(sent).toEqual([{ action: "changeRole", membershipId: "bo", role: "admin" }]);
    expect(alert()).toBe(refusal);
    expect(container.querySelector<HTMLSelectElement>("select[aria-label='Role of Bo']")!.value).toBe("operator");
    await focusWindow();
    expect(alert()).toBe(refusal);
  });
});

describe("Admin when the organization cannot be read", () => {
  it("offers to try again, also on the page for policies", async () => {
    unreadable = true;
    await show(<PoliciesPage />);
    expect(alert()).toContain("Something went wrong on the server.");
    expect(container.querySelector("#escalation-target")).toBeNull();
    unreadable = false;
    await press("Try again");
    expect(container.querySelector("#escalation-target")?.textContent).toContain("Bo (operator)");
  });
  it("drops the message as soon as a later read works, and keeps the screen when a later one fails", async () => {
    unreadable = true;
    await show(<PeoplePage />);
    unreadable = false;
    await focusWindow();
    expect(listed("People")).toContain("Bo"); expect(alert()).toBeUndefined();
    unreadable = true;
    await focusWindow();
    expect(listed("People")).toContain("Bo"); expect(alert()).toBeUndefined();
  });
});
