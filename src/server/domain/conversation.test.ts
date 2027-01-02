import { expect, it } from "vitest";
import { sameConversation } from "./conversation";

it("takes different spellings of an ID for one conversation, and an empty ID for none", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  for (const spelling of [id, id.toUpperCase(), ` ${id}\n`, `{${id}}`, `{ ${id.toUpperCase()} }`]) expect(sameConversation(id, spelling)).toBe(true);
  for (const other of [id.slice(1), `${id}x`, "", null, undefined]) expect(sameConversation(id, other)).toBe(false);
  expect([sameConversation("", ""), sameConversation(null, undefined), sameConversation("{}", " ")]).toEqual([false, false, false]);
});

it("ignores at both ends whatever a trim function of an agent's language removes, and nothing else", () => {
  const range = (first: number, last = first) => Array.from({ length: last - first + 1 }, (_, offset) => String.fromCharCode(first + offset));
  const everywhere = [...range(0x1680), ...range(0x2000, 0x200a), ...range(0x2028, 0x2029), ...range(0x202f), ...range(0x205f), ...range(0x3000)];
  const removed = {
    "JavaScript trim()": range(1, 0xffff).filter((character) => character.trim() === ""),
    "Python strip()": [...range(0x09, 0x0d), ...range(0x1c, 0x20), ...range(0x85), ...range(0xa0), ...everywhere],
    "Java trim() and strip()": [...range(0x01, 0x20), ...everywhere],
    "Go TrimSpace and .NET Trim()": [...range(0x09, 0x0d), ...range(0x20), ...range(0x85), ...range(0xa0), ...everywhere],
    "older versions of them": [...range(0x180e), ...range(0x200b), ...range(0xfeff)],
  };
  for (const [name, characters] of Object.entries(removed)) for (const character of characters) {
    const spelling = `${character}{${character}Team Chat${character}}${character}`;
    expect(sameConversation(spelling, "team chat"), `${name}, U+${character.charCodeAt(0).toString(16)}`).toBe(true);
    expect(sameConversation(`team${character}chat`, "teamchat"), "inside an ID it counts").toBe(false);
  }
  for (const other of ["-", ".", "_", "(", "'", "\u007f", "\u200c", "\u2060", "\u00e4", "0"]) expect(sameConversation(`${other}team`, "team"), other).toBe(false);
});
