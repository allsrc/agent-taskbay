import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REASONS } from "@/shared/sign-in";
import { SIGN_IN_PROBLEMS, SignInCard } from "./sign-in-card";

const place = vi.hoisted(() => ({ pathname: "/", query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => place.pathname, useSearchParams: () => new URLSearchParams(place.query) }));

/** The links of the card in order, as [text, address it returns to, whether it asks for another account]. */
function links(address: string) {
  const url = new URL(address, "https://console.test"); place.pathname = url.pathname; place.query = url.search;
  const html = renderToStaticMarkup(<SignInCard />).replaceAll("&amp;", "&");
  return { html, links: [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)</g)].map(([, href, text]) => {
    const target = new URL(href, "https://console.test"); expect(target.pathname).toBe("/api/auth/login");
    return [text, target.searchParams.get("returnTo"), target.searchParams.get("chooseAccount") === "1"];
  }) };
}

describe("SignInCard", () => {
  beforeEach(() => { place.pathname = "/"; place.query = ""; });

  it("comes back to the page and query it was shown on", () => {
    expect(links("/approvals/42?tab=history&from=a%2Fb").links).toEqual([["Sign in", "/approvals/42?tab=history&from=a%2Fb", false], ["Use another account", "/approvals/42?tab=history&from=a%2Fb", true]]);
    expect(links("/inbox").links[0]).toEqual(["Sign in", "/inbox", false]);
  });
  it("passes on the page after a failure, never the sign-in page itself", () => {
    expect(links("/sign-in?reason=expired&returnTo=%2Fapprovals%2F42").links[0]).toEqual(["Try again", "/approvals/42", false]);
    expect(links("/sign-in").links[0]).toEqual(["Sign in", null, false]);
  });
  it("explains every reason, and offers another account first when the same one cannot work", () => {
    for (const reason of SIGN_IN_REASONS) {
      const shown = links(`/sign-in?reason=${reason}`);
      expect(shown.html).toContain(SIGN_IN_PROBLEMS[reason].title.replaceAll("'", "&#x27;")); expect(shown.html).toContain('role="alert"');
      expect(shown.links[0][0]).toBe(["denied", "not_a_member"].includes(reason) ? "Use another account" : "Try again");
    }
  });
  it("shows no text that comes from the address", () => {
    for (const reason of ["Call+0900", "constructor", "toString"]) {
      const shown = links(`/sign-in?reason=${reason}`);
      expect(shown.html).not.toContain('role="alert"'); expect(shown.html).not.toContain("0900");
    }
    expect(links("/agents?reason=denied").html).not.toContain('role="alert"');
  });
});
