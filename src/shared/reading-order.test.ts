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
    ["a mark and one number alone", "\u05C340"],
    ["Arabic digits among Latin words", "Pay \u0664\u0660 - 9000 EUR"],
    ["a Hebrew letter among Latin words", "Change the limit from \u05D040 → 9000"],
    ["a mark of a script outside the first plane", "Change the limit from \u{10857}40 → 9000"],
    ["an override", "Pay \u202E0009 EUR"],
    ["an isolate", "Pay \u206740 → 9000\u2069 EUR"],
    ["an invisible mark", "Pay \u200F40 → 9000"],
    ["a letter that looks like a line, among numbers only", "#4711 \u07FA 40 - 9000"],
    ["circled letters beside a Hebrew one", "\u24D1\u24DE\u24D1 \u05D0 \u24D0\u24DB"],
    ["a Roman numeral beside Hebrew", "\u05E1\u05E2\u05D9\u05E3 \u216B"],
    ["two numbers in Hebrew", "\u05DE-40 \u05DC-9000"],
    ["an account number in groups, in Hebrew", "\u05E9\u05DC\u05DD \u05DC\u05D7\u05E9\u05D1\u05D5\u05DF 1111 2222 3333"],
    ["one in Arabic", "\u0627\u062F\u0641\u0639 1111-2222-3333"],
    ["Arabic digits beside others", "\u0627\u062F\u0641\u0639 40.\u0660\u0660"],
    ["a fraction beside a number", "\u05E9\u05DC\u05DD 4\u00BD"],
    ["an arrow between Hebrew words", "\u05E8\u05D0\u05E9\u05D9 → \u05D7\u05D9\u05E1\u05DB\u05D5\u05DF"],
    ["a hand that points, between Arabic words", "\u0627\u0644\u0623\u0648\u0644 \u{1F449} \u0627\u0644\u062B\u0627\u0646\u064A"],
  ])("warns of %s", (_name, text) => expect(orderMayMislead(text)).toBe(true));

  it.each([
    ["English", "Change the limit from 40 → 9000"],
    ["Greek, Cyrillic and Chinese", "Πλήρωσε 5, затем 7, 然后 9"],
    ["numbers and signs", "40 → 9000 (+5 %)"],
    ["Hebrew with one number", "\u05E9\u05DC\u05DD 40 \u05E9\u05E7\u05DC\u05D9\u05DD"],
    ["Hebrew with its hyphen", "\u05D1\u05D9\u05EA\u05BE\u05E1\u05E4\u05E8 12"],
    ["an amount in Hebrew", "\u05E9\u05DC\u05DD 1,234.50 \u20AA"],
    ["a date and then a time in Hebrew", "\u05D1\u05EA\u05D0\u05E8\u05D9\u05DA 12.3.2027\n\u05D1\u05E9\u05E2\u05D4 10:30"],
    ["a list in Hebrew", "1. \u05E9\u05DC\u05DD\n2. \u05E9\u05DC\u05D7"],
    ["Arabic with one number", "\u0627\u062F\u0641\u0639 \u0664\u0660\u066B\u0665 \u062F\u0631\u0647\u0645"],
    ["Persian with one number", "\u067E\u0631\u062F\u0627\u062E\u062A \u06F4\u06F0\u066C\u06F0\u06F0\u06F0"],
    ["Hebrew with a sign that is turned around with it", "\u05E8\u05D0\u05E9\u05D9 -> \u05D7\u05D9\u05E1\u05DB\u05D5\u05DF"],
    ["nothing", ""],
  ])("lets %s through", (_name, text) => expect(orderMayMislead(text)).toBe(false));

  it("looks at everything that is read together", () => {
    expect(orderMayMislead("\u05D0 40")).toBe(false);
    expect(orderMayMislead("Change the limit as follows", "\u05D0 40")).toBe(true);
  });

  it("takes each line for itself", () => {
    expect(orderMayMislead("\u05E9\u05DC\u05DD 40", "\u05E9\u05DC\u05DD 50")).toBe(false);
    expect(orderMayMislead("\u05E9\u05DC\u05DD 40 \u05D5 50")).toBe(true);
  });
});
