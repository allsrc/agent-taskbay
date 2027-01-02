// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer, urlMediaType } from "@/components/chat/composer";
import type { OutgoingPart } from "@/lib/message-parts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: Root;
const onSend = vi.fn<(parts: OutgoingPart[]) => void>();
beforeEach(async () => {
  onSend.mockClear(); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<Composer inputModes={["text/plain"]} sending={false} onSend={onSend} />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const button = (name: string) => [...container.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.includes(name))!;
const press = (name: string) => act(async () => { button(name).click(); });
const field = (name: string) => { const label = [...container.querySelectorAll("label")].find((item) => item.textContent === name)!; return document.getElementById(label.htmlFor) as HTMLInputElement | HTMLTextAreaElement; };
const fill = (name: string, value: string) => act(async () => {
  const input = field(name);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const submit = () => act(async () => { container.querySelector("form")!.requestSubmit(); });

describe("adding a part", () => {
  it("moves the focus into each step and back to the button on Escape", async () => {
    await press("Add a part");
    expect(document.activeElement).toBe(button("Upload file"));
    await press("Add file URL");
    expect(document.activeElement).toBe(field("Address of the file"));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(button("Add a part").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button("Add a part"));
  });
  it("gives a file URL the media type of its address, which the person can correct", async () => {
    await press("Add a part"); await press("Add file URL");
    await fill("Address of the file", "https://files.test/report.pdf");
    expect(field("Media type").value).toBe("application/pdf");
    await fill("Media type", "application/x-report");
    await submit(); await press("Send");
    expect(onSend).toHaveBeenCalledWith([{ url: "https://files.test/report.pdf", mediaType: "application/x-report" }]);
  });
  it("starts structured data empty", async () => {
    await press("Add a part"); await press("Add structured data");
    expect(field("JSON value").value).toBe("");
    expect(button("Add data part").disabled).toBe(true);
    await fill("JSON value", '{"a":1}');
    await submit(); await press("Send");
    expect(onSend).toHaveBeenCalledWith([{ data: { a: 1 }, mediaType: "application/json" }]);
  });
});

describe("the media type of an address", () => {
  it.each([["https://a.test/x.PDF?v=1", "application/pdf"], ["https://a.test/page", "text/html"], ["https://a.test/", "text/html"], ["https://a.test/x.bin", "application/octet-stream"], ["https://a.test/x.constructor", "application/octet-stream"], ["not a url", "text/html"]])(
    "of %s is %s", (address, type) => expect(urlMediaType(address)).toBe(type));
});
