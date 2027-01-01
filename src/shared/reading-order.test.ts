import { describe, expect, it } from "vitest";
import { orderMayMislead } from "./reading-order";

describe("the order in which a text is read", () => {
  it.each([
    ["a Hebrew mark that looks like a colon", "Change the limit from \u05C340 → 9000"],
    ["one that looks like a bar", "Pay \u05C05 × 900 EUR"],
    ["one that looks like a hyphen", "Use 3\u05BE4"],
    ["a Syriac mark that looks like a colon", "Change the limit from \u070340 → 9000"],
    ["a mark on a line that holds only numbers", "Change the limit:\n\u05C340 → 9000"],
    ["a mark and numbers alone", "\u05C340 → 9000"],
    ["Arabic digits among Latin words", "Pay \u0664\u0660 - 9000 EUR"],
    ["a Hebrew letter among Latin words", "Change the limit from \u05D040 → 9000"],
    ["a mark of a script outside the first plane", "Change the limit from \u{10857}40 → 9000"],
    ["an override", "Pay \u202E0009 EUR"],
    ["an isolate", "Pay \u206740 → 9000\u2069 EUR"],
    ["an invisible mark", "Pay \u200F40 → 9000"],
  ])("warns of %s", (_name, text) => expect(orderMayMislead(text)).toBe(true));

  it.each([
    ["English", "Change the limit from 40 → 9000"],
    ["Greek, Cyrillic and Chinese", "Πλήρωσε 5, затем 7, 然后 9"],
    ["numbers and signs", "40 → 9000 (+5 %)"],
    ["Hebrew throughout", "\u05E9\u05DC\u05DD 40 \u05E9\u05E7\u05DC\u05D9\u05DD"],
    ["Hebrew with its hyphen", "\u05D1\u05D9\u05EA\u05BE\u05E1\u05E4\u05E8 12"],
    ["Arabic throughout", "\u0627\u062F\u0641\u0639 \u0664\u0660 \u062F\u0631\u0647\u0645"],
    ["nothing", ""],
  ])("lets %s through", (_name, text) => expect(orderMayMislead(text)).toBe(false));

  it("looks at everything that is read together", () => {
    expect(orderMayMislead("\u05D040 → 9000")).toBe(false);
    expect(orderMayMislead("Change the limit as follows", "\u05D040 → 9000")).toBe(true);
  });
});
