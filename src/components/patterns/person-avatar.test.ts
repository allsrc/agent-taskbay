import { expect, it } from "vitest";
import { initials } from "./person-avatar";

it("takes the first letters of the first and the last name", () => {
  expect(["Ada Lovelace", "Alan Mathison Turing", "Margaret Hamilton-Featherstonehaugh", "Ada", "山田 太郎", "ada", "Bo (contractor)", ""].map(initials)).toEqual(["AL", "AT", "MH", "AD", "山太", "AD", "BC", ""]);
});
