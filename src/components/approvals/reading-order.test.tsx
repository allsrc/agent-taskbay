import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProposedAction } from "@/shared/decision-types";
import { ActionToDecide } from "./proposed-action";

const note = (action: ProposedAction, { title = "Change the limit", summary = "" } = {}) => renderToStaticMarkup(<ActionToDecide action={action} request={{ title, summary }} />).split('data-testid="reading-order"')[1];
/** The texts that are shown once more, in the order of their characters. */
const inOrder = (...args: Parameters<typeof note>) => [...(note(...args) ?? "").matchAll(/<p class="text-xs">([^<]*)<\/p><bdo dir="ltr"[^>]*>([^<]*)<\/bdo>/g)].map(([, label, text]) => [label, text]);
const message = (text: string, data?: Record<string, unknown>): ProposedAction => ({ kind: "send_message", text, ...(data ? { data } : {}) });

describe("a text that a person may read in another order than it is sent in", () => {
  it("is shown once more, as it is sent, where a reviewer decides about it", () => {
    expect(inOrder(message("Change the limit from \u05C340 → 9000"))).toEqual([["Reply", "Change the limit from \u05C340 → 9000"]]);
    expect(note(message("Change the limit from \u05C340 → 9000"))).toContain("Parts of this text run from right to left, so it can look different from what is sent. In the order in which it is sent:");
  });
  it("names the characters that nobody can see, so that they cannot turn the order around here too", () => {
    expect(inOrder(message("Pay \u202E0009 EUR\nnow\u200B"))).toEqual([["Reply", "Pay [U+202E]0009 EUR\nnow[U+200B]"]]);
  });
  it("is found in the data and in the values of a form", () => {
    expect(inOrder(message("Yes", { amount: "\u05C05 × 900" }))).toEqual([["Data", expect.stringContaining("\u05C05 × 900")]]);
    const form = { title: "Limits", schema: { type: "object", properties: { from: { type: "string", title: "Limit" } } } };
    expect(inOrder({ kind: "send_data", form, values: { from: "\u05C340 → 9000" } })).toEqual([["Form", "Limits\nLimit: \u05C340 → 9000"]]);
  });
  it("is found in the title and the summary, which are read together with it", () => {
    expect(inOrder(message("Yes"), { title: "From \u05C340 → 9000" })).toEqual([["Title", "From \u05C340 → 9000"]]);
    expect(inOrder(message("\u05D040 → 9000"), { summary: "As we said" }), "a Hebrew letter among Latin words").toEqual([["Reply", "\u05D040 → 9000"]]);
  });
  it("leaves every other text alone", () => {
    expect(note(message("Change the limit from 40 → 9000", { note: "Πλήρωσε 5" }))).toBeUndefined();
    expect(note(message("\u05E9\u05DC\u05DD 40"), { title: "\u05E9\u05DC\u05DD" })).toBeUndefined();
  });
});
