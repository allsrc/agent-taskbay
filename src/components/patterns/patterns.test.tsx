// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfirm, type ConfirmOptions } from "./confirm-dialog";
import { FilterChips } from "./filter-chips";
import { PageHeader } from "./layout";
import { ResponsiveDialog } from "./responsive-dialog";
import { Pill } from "./status";
import type { Tone } from "@/shared/tone";

let desktop = true;
vi.mock("@/hooks/use-media-query", () => ({ useIsDesktop: () => desktop }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { desktop = true; container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

describe("Pill", () => {
  it("shows its tone in the border and the text, without a dot or an icon", () => {
    const classes = (tone: Tone) => renderToStaticMarkup(<Pill tone={tone}>High risk</Pill>);
    for (const tone of ["success", "warning", "danger", "info"] as const) {
      expect(classes(tone)).toContain(`text-${tone}`);
      expect(classes(tone)).toContain(`border-${tone}/35`);
    }
    expect(classes("brand")).toContain("text-brand-text");
    expect(new Set((["brand", "success", "warning", "danger", "info", "neutral"] as const).map(classes)).size).toBe(6);
  });
});

describe("a word that is longer than its line", () => {
  it("goes on in the next line in the heading of a page, and is not cut off at the side of its box anywhere", () => {
    expect(renderToStaticMarkup(<PageHeader title="Delete /srv/backups/customers/production/eu-central-1" />)).toMatch(/<h1 class="[^"]*\bown-box\b[^"]*\bbreak-words\b/);
    expect(readFileSync("src/styles/globals.css", "utf8")).toMatch(/@utility own-box \{\s*clip-path: inset\(-0\.35em -100vw\);\s*overflow-wrap: break-word;/);
  });
});

describe("FilterChips", () => {
  const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
  async function press(label: string, multiple: boolean) {
    const onValueChange = vi.fn();
    await act(async () => root.render(<FilterChips label="View" options={options} value={["a"]} multiple={multiple} onValueChange={onValueChange} />));
    await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === label)!.click());
    return onValueChange.mock.calls;
  }
  it("keeps the active filter when it is clicked again", async () => {
    expect(await press("A", false)).toEqual([]);
    expect(await press("B", false)).toEqual([[["b"]]]);
  });
  it("adds and removes when several may be chosen", async () => {
    expect(await press("A", true)).toEqual([[[]]]);
    expect(await press("B", true)).toEqual([[["a", "b"]]]);
  });
});

describe("useConfirm", () => {
  let ask: (options: ConfirmOptions) => Promise<boolean>;
  function Asker() {
    const { confirm, dialog } = useConfirm();
    return <><button type="button" onClick={() => { answer = confirm(options); }}>Ask</button>{dialog}</>;
  }
  let options: ConfirmOptions;
  let answer: Promise<boolean>;
  const button = (label: string) => [...document.querySelectorAll("button")].find((element) => element.textContent === label)!;
  beforeEach(() => {
    ask = async (next) => {
      options = next;
      await act(async () => root.render(<Asker />));
      await act(async () => button("Ask").click());
      await vi.waitFor(() => expect(document.activeElement?.closest("[role=dialog]")).toBeTruthy());
      return true;
    };
  });
  const body = <a href="https://agent.example">A link in the body</a>;

  it.each([true, false])("starts on Cancel when confirming cannot be undone (desktop: %s)", async (wide) => {
    desktop = wide;
    await ask({ title: "Approve?", body, confirmLabel: "Approve and send", irreversible: true });
    expect(document.activeElement).toBe(button("Cancel"));
    await act(async () => (document.activeElement as HTMLElement).click());
    expect(await answer).toBe(false);
  });
  it("starts on Cancel for a destructive action", async () => {
    await ask({ title: "Remove?", confirmLabel: "Remove", destructive: true });
    expect(document.activeElement).toBe(button("Cancel"));
  });
  it("starts on the confirming button otherwise, not on the first link", async () => {
    await ask({ title: "Continue?", body, confirmLabel: "Continue" });
    expect(document.activeElement).toBe(button("Continue"));
    await act(async () => button("Continue").click());
    expect(await answer).toBe(true);
  });
});

describe("ResponsiveDialog", () => {
  function Form() {
    const [open, setOpen] = useState(false), field = useRef<HTMLInputElement>(null);
    return <><button type="button" onClick={() => setOpen(true)}>Add</button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} title="Add" initialFocus={field}><a href="/help">Help</a><input ref={field} aria-label="Name" /></ResponsiveDialog></>;
  }
  it.each([true, false])("keeps its title and its buttons out of the part that scrolls, desktop: %s", async (wide) => {
    desktop = wide;
    await act(async () => root.render(<ResponsiveDialog open onOpenChange={() => undefined} title="Title" footer={<button type="button">Go</button>}><p id="long">Long</p></ResponsiveDialog>));
    const scrolls = document.getElementById("long")!.parentElement!, dialog = document.querySelector("[role=dialog]")!;
    expect(scrolls.className).toMatch(/\bmin-h-0\b.*\boverflow-y-auto\b/);
    expect([dialog.contains(scrolls), dialog.textContent, scrolls.textContent]).toEqual([true, expect.stringMatching(/Title.*Long.*Go/), "Long"]);
    await act(async () => root.render(null));
  });
  it("starts in the given field and returns the focus to the button that opened it", async () => {
    await act(async () => root.render(<Form />));
    const opener = container.querySelector("button")!; opener.focus();
    await act(async () => opener.click());
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Name"));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
