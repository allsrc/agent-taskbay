import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentQuestion, ProposedAction } from "@/shared/decision-types";
import { ActionInOrder } from "./proposed-action";

const note = (action: ProposedAction, { title = "Change the limit", summary = "", question }: { title?: string; summary?: string; question?: AgentQuestion } = {}) => renderToStaticMarkup(<ActionInOrder action={action} request={{ title, summary }} question={question} />).split('data-testid="reading-order"')[1];
/** The texts that are shown once more, in the order of their characters, and the words in them that are drawn in a direction of their own. */
const pieces = (...args: Parameters<typeof note>) => [...(note(...args) ?? "").matchAll(/<p class="text-xs">([^<]*)<\/p><bdo dir="ltr"[^>]*>([^]*?)<\/bdo>/g)]
  .map(([, label, text]) => ({ label, text: text.replace(/<\/?bdi>/g, ""), words: [...text.matchAll(/<bdi>([^<]*)<\/bdi>/g)].map(([, word]) => word) }));
const inOrder = (...args: Parameters<typeof note>) => pieces(...args).map(({ label, text }) => [label, text]);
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
    expect(inOrder({ kind: "send_data", form, values: { from: "\u05C340 → 9000" } })).toEqual([["Form", "Limits\nLimit (sent as from): \u05C340 → 9000"]]);
  });
  it("is found in the title and the summary, which are read together with it", () => {
    expect(inOrder(message("Yes"), { title: "From \u05C340 → 9000" })).toEqual([["Title", "From \u05C340 → 9000"]]);
    expect(inOrder(message("\u05D040 → 9000"), { summary: "As we said" }), "a Hebrew letter among Latin words").toEqual([["Reply", "\u05D040 → 9000"]]);
  });
  it("is found in the agent's question and in the name of the form that it asks for", () => {
    const question = { mark: "m", waiting: true, text: "Which limit?", form: "From \u05C340 → 9000", other: false };
    expect(inOrder(message("Yes"), { question })).toEqual([["The agent asks now", "Which limit?\nFrom \u05C340 → 9000"]]);
  });
  it("keeps each word from right to left readable, and leaves numbers and signs in the order in which they are sent", () => {
    const words = (text: string) => pieces(message(`${text} a`))[0].words;
    expect(words("\u05E9\u05C1\u05B0\u05DC\u05B7\u05DD 40 \u05DC\u05D9\u05D5\u05E1\u05D9"), "Hebrew with points").toEqual(["\u05E9\u05C1\u05B0\u05DC\u05B7\u05DD", "\u05DC\u05D9\u05D5\u05E1\u05D9"]);
    expect(words("\u0627\u062F\u0641\u064E\u0639 \u0664\u0660\u060C \u0644\u0639\u0644\u064A"), "Arabic with its digits and comma").toEqual(["\u0627\u062F\u0641\u064E\u0639", "\u0644\u0639\u0644\u064A"]);
    expect(words("x\u05D0\u05D1y \u05D2\u05BE\u05D3 \u0710\u0712 \u{1E900}\u{1E901}"), "within a Latin word, around a hyphen, and other scripts").toEqual(["\u05D0\u05D1", "\u05D2", "\u05D3", "\u0710\u0712", "\u{1E900}\u{1E901}"]);
    expect(words("\u05C340 → 9000"), "a mark that is no letter").toEqual([]);
  });
  it("is found where marks pile up on a letter, and those that are too many are named", () => {
    const pile = (count: number, mark = "\u030D") => `Delete${mark.repeat(count)} nothing`;
    expect(inOrder(message(pile(4)))).toEqual([]);
    expect(inOrder(message(pile(6)))).toEqual([["Reply", `Delete${"\u030D".repeat(4)}[U+030D][U+030D] nothing`]]);
    expect(note(message(pile(6)))).toContain("So many marks stand on one letter that they can cover other words. With the marks named that are too many:");
    expect(inOrder(message("Yes"), { title: pile(5) }), "in the title").toHaveLength(1);
    // Marks with a width of their own stand beside the letter, so a few more are in order. They do not start a new count.
    expect([6, 7].map((count) => inOrder(message(pile(count, "\u0903"))).length)).toEqual([0, 1]);
    expect([2, 3].map((count) => inOrder(message(pile(count, "\u030D\u030D\u0903"))).length)).toEqual([0, 1]);
    const both = message(`${pile(5)} \u05E9\u05DC\u05DD`);
    expect(inOrder(both)[0][1]).toContain("[U+030D]");
    expect(note(both)).toMatch(/run from right to left.*So many marks.*In the order in which it is sent:/);
  });
  it("leaves the marks of ordinary languages alone", () => {
    for (const text of ["\u0E17\u0E35\u0E48\u0E19\u0E35\u0E48 \u0E1B\u0E39\u0E48\u0E0D\u0E4D\u0E32", "Vie\u0323\u0302t Nam", "\u05D1\u05BC\u05B0\u05E8\u05B5\u05D0\u05E9\u05C1\u05B4\u0596\u05D9\u05EA", "\u0627\u0644\u0644\u0651\u064E\u0647\u064F", "\u0915\u094D\u0937\u0947\u0924\u094D\u0930\u0940\u092F\u093E\u0901", "\u0F66\u0F92\u0FB2\u0F74\u0F56"])
      expect(note(message(text), { title: text }), text).toBeUndefined();
  });
  it("leaves every other text alone", () => {
    expect(note(message("Change the limit from 40 → 9000", { note: "Πλήρωσε 5" }))).toBeUndefined();
    expect(note(message("\u05E9\u05DC\u05DD 40"), { title: "\u05E9\u05DC\u05DD" })).toBeUndefined();
  });
});
