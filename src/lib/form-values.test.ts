import { expect, it } from "vitest";
import { valueInWords } from "./form-values";

const environment = { key: "env", label: "Environment", required: true, type: "enum" as const, options: [{ value: "prod-eu", label: "Production (Europe)" }] };

it("words a value the way the form words it", () => {
  expect(valueInWords("prod-eu", environment)).toBe("Production (Europe)");
  expect(valueInWords("other", environment), "a value the form does not know stays as it is").toBe("other");
  expect([valueInWords(true), valueInWords(false), valueInWords(0), valueInWords(["a", "b"])]).toEqual(["Yes", "No", "0", "a, b"]);
});
