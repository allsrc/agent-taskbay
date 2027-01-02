import type { FormDefinition, FormField } from "@/shared/structured-form";

type Value = string | number | boolean;
export type Values = Record<string, Value | Value[] | undefined>;

/** One value of a form in words: the name of a chosen option, Yes or No, else the value itself. */
export function valueInWords(value: Value | Value[], field?: FormField): string {
  if (Array.isArray(value)) return value.map((item) => valueInWords(item, field)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return (field?.type === "enum" && field.options.find((option) => option.value === value)?.label) || String(value);
}

/** Two texts that differ only in capital letters, or in a single space, "-" or "_" beside a letter, such as "eu-west" and "EU West". Signs and digits count: "1.5" is not "15". */
const spoken = (text: string) => text.toLowerCase().replace(/(?<=\p{L})[\s_-](?=[\p{L}\p{N}])|(?<=\p{N})[\s_-](?=\p{L})/gu, " ");
/** What is stored and sent for a value, if its words are others. Yes and No are ours, so they need nothing beside them. */
function valueSentAs(value: Value | Value[], field?: FormField): string | undefined {
  if (Array.isArray(value)) return value.some((item) => valueSentAs(item, field)) ? value.join(", ") : undefined;
  return typeof value === "string" && spoken(valueInWords(value, field)) !== spoken(value) ? value : undefined;
}
/** The letters and digits of a label or a key: a key has no spaces and no signs. */
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** A field of a form with its value. `sentAs` is there when the agent gets something else than the words say. */
export interface ValueRow { key: string; label: { words: string; sentAs?: string }; value: { words: string; sentAs?: string } }
/** The values in the order of the form. With `whole`, a field that was left empty is listed too. */
export function valueRows(values: Values, form?: FormDefinition, whole = false): ValueRow[] {
  const keys = form ? form.fields.map((field) => field.key).filter((key) => whole || Object.hasOwn(values, key)) : Object.keys(values);
  return keys.map((key) => {
    const field = form?.fields.find((candidate) => candidate.key === key), label = field?.label ?? key, value = values[key];
    return { key, label: { words: label, ...(letters(label) === letters(key) ? {} : { sentAs: key }) },
      value: value === undefined || value === "" ? { words: "—" } : { words: valueInWords(value, field), sentAs: valueSentAs(value, field) } };
  });
}
/** The same as plain text. */
export const rowText = ({ label, value }: ValueRow) => [label, value].map(({ words, sentAs }) => (sentAs === undefined ? words : `${words} (sent as ${sentAs})`)).join(": ");
