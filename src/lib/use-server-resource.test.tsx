// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useServerResource } from "./use-server-resource";

vi.mock("./task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement, root: Root, resource: ReturnType<typeof useServerResource<{ name: string }>>, answer: () => Response;
function Reader({ url }: { url: string }) {
  const value = useServerResource<{ name: string }>(url);
  useEffect(() => { resource = value; });
  return null;
}
beforeEach(() => { container = document.createElement("div"); root = createRoot(container); vi.stubGlobal("fetch", vi.fn(async () => answer())); });
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
const show = (url: string) => act(async () => root.render(<Reader url={url} />));
const again = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const refused = (message: string, status: number) => () => Response.json({ error: { message } }, { status });

it("keeps what is on screen when the session ends, and says other errors beside it", async () => {
  answer = () => Response.json({ name: "Deploy" });
  await show("/api/one");
  expect(resource).toMatchObject({ data: { name: "Deploy" }, loading: false });
  answer = refused("Sign in to continue.", 401); await again();
  expect(resource.data).toEqual({ name: "Deploy" }); expect(resource.error).toBeUndefined();
  answer = refused("Busy.", 503); await again();
  expect(resource).toMatchObject({ data: { name: "Deploy" }, error: "Busy.", status: 503 });
});
it("tells something that is not there from a server that does not answer", async () => {
  answer = refused("Task not found.", 404);
  await show("/api/three");
  expect(resource).toMatchObject({ error: "Task not found.", status: 404 });
  answer = () => { throw new TypeError("Failed to fetch"); };
  await show("/api/four");
  expect(resource).toMatchObject({ error: "The server could not be reached. Check your connection.", status: undefined });
});
it("says that the session ended when there is nothing to show", async () => {
  answer = refused("Sign in to continue.", 401);
  await show("/api/two");
  expect(resource).toMatchObject({ error: "Sign in to continue.", loading: false }); expect(resource.data).toBeUndefined();
});
