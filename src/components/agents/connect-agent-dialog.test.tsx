// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectAgentDialog } from "./connect-agent-dialog";

let desktop = true;
vi.mock("@/hooks/use-media-query", () => ({ useIsDesktop: () => desktop }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const card = { name: "Books", version: "1", description: "", capabilities: {}, skills: [], supportedInterfaces: [{ url: "https://agent.test/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }] };
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/agents/preview" ? { card, connection: { binding: "JSONRPC" } } : {})));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

function Opener() {
  const [open, setOpen] = useState(false);
  return <><button type="button" onClick={() => setOpen(true)}>Add agent</button><ConnectAgentDialog open={open} onOpenChange={setOpen} onConnected={() => undefined} /></>;
}
const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;
const focused = (label: string) => vi.waitFor(() => expect(document.activeElement?.id || document.activeElement?.textContent?.trim()).toBe(label));

const escape = () => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

it.each([true, false])("starts in the address and returns the focus to the button that opened it (desktop: %s)", async (wide) => {
  desktop = wide;
  await act(async () => root.render(<Opener />));
  button("Add agent").focus();
  await act(async () => button("Add agent").click());
  await focused("card-url");
  await escape();
  await focused("Add agent");

  // Also from a later step, whose button took the focus over.
  await act(async () => button("Add agent").click());
  await focused("card-url");
  const address = document.querySelector<HTMLInputElement>("#card-url")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address, "https://agent.test/card.json");
    address.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Fetch Agent Card").click());
  await focused("Continue");
  await escape();
  await focused("Add agent");
});
