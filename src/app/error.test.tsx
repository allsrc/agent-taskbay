// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ScreenError from "./error";

vi.mock("next/navigation", () => ({ usePathname: () => "/notifications" }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement, root: Root;
const reload = vi.fn(), retry = vi.fn();
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  reload.mockClear(); retry.mockClear(); vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("location", { ...window.location, reload });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const tryAgain = async (error: Error) => {
  await act(async () => root.render(<ScreenError error={error} retry={retry} />));
  await act(async () => container.querySelector("button")!.click());
};

it("draws the screen again after an error in it", async () => {
  await tryAgain(new Error("boom"));
  expect(retry).toHaveBeenCalledOnce(); expect(reload).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("boom");
});
it("loads the page again when the code of the screen is missing, for example after an update of the server", async () => {
  await tryAgain(Object.assign(new Error("Loading chunk 6173 failed."), { name: "ChunkLoadError" }));
  expect(reload).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
  expect(container.querySelector("h1")!.textContent).toBe("This screen could not be loaded");
});
