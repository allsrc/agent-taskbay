// @vitest-environment jsdom
import { expect, it } from "vitest";
import { onRouterTransitionStart } from "@/instrumentation-client";
import { isNavigating } from "./pending-navigation";

it("knows from the start of a navigation until its screen is shown", () => {
  expect(isNavigating()).toBe(false);
  onRouterTransitionStart("/tasks?filter=all");
  expect(isNavigating()).toBe(true);
  window.history.replaceState(null, "", "/tasks?filter=all#top");
  expect(isNavigating()).toBe(false);
  onRouterTransitionStart(new URL("/agents", window.location.href).href);
  expect(isNavigating()).toBe(true);
});
