import { describe, expect, it } from "vitest";
import { MAX_JSON_DEPTH, cut, notStorable, storable } from "./storable";

const nested = (levels: number): unknown => { let value: unknown = "end"; for (let level = 0; level < levels; level++) value = [value]; return value; };

describe("what the database can hold", () => {
  it.each([["a NUL character", { text: "pay\0" }], ["half a character", { parts: [{ data: { a: "\ud83d" } }] }], ["a key with a NUL character", { metadata: { "a\0": 1 } }],
    ["data nested too deeply", { data: nested(MAX_JSON_DEPTH) }], ["data nested very deeply", nested(50_000)]])("refuses %s from a person and repairs it from an agent", (_name, value) => {
    expect(notStorable(value)).toBeTypeOf("string");
    expect(notStorable(storable(value))).toBeUndefined();
  });

  it("leaves everything else as it is", () => {
    const value = { text: "Grüße 😀\n\t\u0001", list: [1, null, true, { deep: nested(50) }], at: new Date(0) };
    expect(notStorable(value)).toBeUndefined();
    expect(storable(value)).toBe(value);
    expect(storable({ a: "x\0", b: value }).b).toBe(value);
  });

  it("never cuts a character in half", () => {
    expect([cut("abc", 5), cut("abc", 2), cut("ab😀d", 3), cut("ab😀d", 4)]).toEqual(["abc", "ab", "ab", "ab😀"]);
  });
});
