import { expect, it } from "vitest";
import { sameConversation } from "./conversation";

it("takes different spellings of an ID for one conversation, and an empty ID for none", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  for (const spelling of [id, id.toUpperCase(), ` ${id}\n`, `{${id}}`, `{ ${id.toUpperCase()} }`]) expect(sameConversation(id, spelling)).toBe(true);
  for (const other of [id.slice(1), `${id}x`, "", null, undefined]) expect(sameConversation(id, other)).toBe(false);
  expect([sameConversation("", ""), sameConversation(null, undefined), sameConversation("{}", " ")]).toEqual([false, false, false]);
});
